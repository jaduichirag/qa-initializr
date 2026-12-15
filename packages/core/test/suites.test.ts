import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig, validateConfig } from '../src/config.ts';
import { buildPlan, commandLine } from '../src/plan.ts';
import { writeProject } from '../src/project.ts';
import { selectTests } from '../src/select.ts';
import { findTags, folderFor, readFolder, readTags, registerMarkers } from '../src/suites.ts';
import { parseCsv, rowsToTestCases } from '../src/testcases.ts';
import type { Combo, PatternId, ProjectConfig, TestCase } from '../src/types.ts';
import { addTestCases, changeTestCase, listSavedCases } from '../src/workspace.ts';

const steps: TestCase['steps'] = [{ action: 'open', value: 'login.html' }, { action: 'fill', target: 'label:Username', value: 'demo' }, { action: 'expectVisible', target: 'role:button:Log in' }];
const pay: TestCase = { title: 'Pay by card', folder: 'checkout/my-cart', tags: ['smoke', 'own_tag'], steps };

function configOf(combo: Combo, pattern: PatternId, testCases: TestCase[]): ProjectConfig {
  const config: ProjectConfig = { ...defaultConfig(combo), pattern, projectName: 'p', testCases };
  for (const p of combo.patterns.find(x => x.id === pattern)!.packages)
    config.packages[p.name] ??= p.fallbackVersion;
  return config;
}

function withFolder(body: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-suites-'));
  try {
    body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function project(dir: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
}

const combo = (id: string) => combos.find(c => c.id === id)!;

describe('tags and folders', () => {
  const read = <T>(body: (errors: string[]) => T) => {
    const errors: string[] = [];
    return { value: body(errors), errors };
  };

  it('reads tags in the ways that people write them', () => {
    assert.deepEqual(read(e => readTags('@Smoke, sign-up  regression;smoke', 'T', e)), { value: ['smoke', 'sign_up', 'regression'], errors: [] });
    assert.deepEqual(read(e => readTags(['Nightly run'], 'T', e)), { value: ['nightly_run'], errors: [] });
    assert.deepEqual(read(e => readTags(undefined, 'T', e)), { value: [], errors: [] });
  });

  it('refuses tags that would break the code, or mean something to a runner', () => {
    for (const bad of ['9lives', 'a"b', 'x;y$(id)', 'ünicode', 'a'.repeat(31)])
      assert.equal(read(e => readTags([bad], 'T', e)).errors.length, 1, bad);
    assert.match(read(e => readTags(['skip'], 'T', e)).errors[0], /"skip" already has a meaning/);
    assert.equal(read(e => readTags(Array.from({ length: 11 }, (_, i) => `t${i}`), 'T', e)).errors.length, 1);
    assert.equal(read(e => readTags([1], 'T', e)).errors.length, 1);
  });

  it('reads folders, and never leaves the tests folder', () => {
    assert.deepEqual(read(e => readFolder(' Check out / Pay by card ', 'T', e)), { value: 'check-out/pay-by-card', errors: [] });
    assert.deepEqual(read(e => readFolder('a\\b > c', 'T', e)), { value: 'a/b/c', errors: [] });
    for (const bad of ['../up', '..', 'a/b/c/d', 'build', 'Reports', 'con', '日本', 'x'.repeat(41)])
      assert.ok(read(e => readFolder(bad, 'T', e)).errors.length, bad);
  });

  it('writes a folder as each language does', () => {
    assert.equal(folderFor('typescript', 'sign-up/2fa'), 'sign-up/2fa');
    assert.equal(folderFor('python', 'sign-up/2fa'), 'sign_up/case_2fa');
    assert.equal(folderFor('java', 'sign-up/2fa/new'), 'signup/case2fa/newtests');
    // A namespace called Settings would hide the Settings class from the tests in it.
    assert.equal(folderFor('csharp', 'sign-up/settings/2fa'), 'SignUp/SettingsFolder/Case2fa');
    assert.equal(folderFor('java', undefined), '');
  });

  it('adds markers to pytest.ini once, and keeps the rest', () => {
    const ini = '[pytest]\ntestpaths = tests\naddopts = -q\n';
    const once = registerMarkers(ini, ['smoke'])!;
    assert.equal(once, '[pytest]\nmarkers =\n    smoke: tests of the smoke suite\ntestpaths = tests\naddopts = -q\n');
    assert.equal(registerMarkers(once, ['smoke']), null);
    assert.match(registerMarkers(once, ['smoke', 'slow'])!, /smoke suite\n    slow: tests of the slow suite\ntestpaths/);
    assert.match(registerMarkers('[pytest]\r\nmarkers = slow: takes long\r\naddopts = -q\r\n', ['slow', 'smoke'])!, /takes long\r\n    smoke: .*\r\naddopts = -q\r\n$/);
  });

  it('are part of a config, with clear errors', () => {
    const config = { ...defaultConfig(combo('playwright-typescript')), testCases: [{ ...pay, folder: 'My Cart', tags: ['@Smoke'] }] };
    assert.deepEqual(validateConfig(config, 'playwright').config!.testCases![0], { title: pay.title, steps, tags: ['smoke'], folder: 'my-cart' });
    assert.match(validateConfig({ ...config, testCases: [{ ...pay, tags: ['a b!'] }] }, 'playwright').errors.join(), /the tag "a b!" needs letters/);
  });

  it('come from a CSV file, and a name that does not fit is left out', () => {
    const { testCases, errors } = rowsToTestCases(parseCsv('Title,Module,Suite,Steps\nPay,My Cart,"Smoke, skip, Sign-up",Open /cart\nSearch,,,Open /\nOld,../x/..,@a @b,Open /\n'));
    assert.deepEqual(errors, []);
    assert.deepEqual(testCases.map(c => [c.folder, c.tags]), [['my-cart', ['smoke', 'sign_up']], [undefined, undefined], [undefined, ['a', 'b']]]);
  });
});

describe('tests with tags in a folder', () => {
  const places: Record<string, [string, RegExp]> = {
    'playwright-typescript': ['tests/checkout/my-cart/pay-by-card.spec.ts', /test\('Pay by card', \{ tag: \['@smoke', '@own_tag'\] \}, async/],
    'playwright-javascript': ['tests/checkout/my-cart/pay-by-card.spec.js', /test\('Pay by card', \{ tag: \['@smoke', '@own_tag'\] \}, async/],
    'playwright-python': ['tests/checkout/my_cart/test_pay_by_card.py', /\n@pytest\.mark\.smoke\n@pytest\.mark\.own_tag\n(@pytest.mark.parametrize.*\n)?def test_pay_by_card/],
    'selenium-python': ['tests/checkout/my_cart/test_pay_by_card.py', /\n@pytest\.mark\.smoke\n@pytest\.mark\.own_tag\n(@pytest.mark.parametrize.*\n)?def test_pay_by_card/],
    'playwright-java': ['src/test/java/com/example/tests/checkout/mycart/PayByCardTest.java', /^package com\.example\.tests\.checkout\.mycart;[^]*import org\.junit\.jupiter\.api\.Tag;[^]*@Tag\("smoke"\)\n@Tag\("own_tag"\)\n@DisplayName/],
    'selenium-java': ['src/test/java/com/example/tests/checkout/mycart/PayByCardTest.java', /^package com\.example\.tests\.checkout\.mycart;[^]*import org\.junit\.jupiter\.api\.Tag;[^]*@Tag\("smoke"\)\n@Tag\("own_tag"\)\n@DisplayName/],
    'playwright-csharp': ['Tests/Checkout/MyCart/PayByCardTests.cs', /namespace QaTests\.Tests\.Checkout\.MyCart;[^]*\n\[Category\("smoke"\)\]\n\[Category\("own_tag"\)\]\npublic class PayByCardTests/],
    'selenium-csharp': ['Tests/Checkout/MyCart/PayByCardTests.cs', /namespace QaTests\.Tests\.Checkout\.MyCart;[^]*\n\[Category\("smoke"\)\]\n\[Category\("own_tag"\)\]\npublic class PayByCardTests/],
    'selenium-javascript': ['tests/checkout/my-cart/pay-by-card.spec.js', /require\('\.\.\/\.\.\/\.\.\/pages\/StepsPage'\)[^]*describe\(`Pay by card @smoke @own_tag \(\$\{browser\}\)`/],
    'selenium-typescript': ['tests/checkout/my-cart/pay-by-card.spec.ts', /from '\.\.\/\.\.\/\.\.\/pages\/StepsPage'[^]*describe\(`Pay by card @smoke @own_tag \(\$\{browser\}\)`/],
    'selenium-ruby': ['spec/checkout/my_cart/pay_by_card_spec.rb', /^(require_relative '\.\.\/\.\.\/\.\.\/.*'\n)+[^]*RSpec\.describe 'Pay by card', :smoke, :own_tag do/],
  };

  for (const c of combos) {
    for (const { id: pattern } of c.patterns) {
      it(`${c.id} ${pattern}`, () => {
        const plan = buildPlan(configOf(c, pattern, [pay]), c);
        const content = (file: string) => plan.files.find(f => f.path === file)?.content;
        if (pattern === 'bdd') {
          assert.match(content('features/checkout/my-cart/pay-by-card.feature')!, /\n  @smoke @own_tag\n  Scenario: Pay by card\n/);
        } else if (pattern === 'keyword-driven') {
          assert.match(content('test-cases/checkout/my-cart/pay-by-card.csv')!, /^keyword,target,value,description\ntags,,smoke own_tag,\nopen,/);
        } else {
          const [file, code] = places[c.id];
          assert.match(content(pattern === 'data-driven' && c.framework === 'playwright' && /script$/.test(c.language) ? file.replace('.spec.', '.data.spec.') : file)!.replace(/' \+ \(rows.*? : ''\)/, "'"), code);
        }
        if (c.language === 'python')
          assert.match(content('pytest.ini')!, /\nmarkers =\n    smoke: .*\n    own_tag: /);
        assert.match(content('README.md')!, /## Suites and folders/);
      });

      it(`${c.id} ${pattern}: without tags and folders, nothing is different`, () => {
        const plain = buildPlan(configOf(c, pattern, [{ title: pay.title, steps }]), c);
        const empty = buildPlan(configOf(c, pattern, [{ title: pay.title, steps, tags: [], folder: '' }]), c);
        assert.deepEqual(plain.files.map(f => f.path), empty.files.map(f => f.path));
        assert.ok(!plain.files.some(f => /pay.?by.?card/i.test(f.path) && /@smoke|tags|Category\(|@Tag|pytest\.mark\.(?!parametrize)/.test(f.content)));
      });

      it(`${c.id} ${pattern}: moves to another folder, and new tests stay in the tests folder`, () => withFolder(parent => {
        const config = configOf(c, pattern, [pay]);
        const dir = writeProject(buildPlan(config, c), parent, 'p');
        const [old] = listSavedCases(dir).cases;
        assert.deepEqual([old.folder, old.tags, old.changedByHand], [pay.folder, pay.tags, []]);
        const moved = changeTestCase(dir, config, c, old.id, { ...pay, folder: 'orders', tags: ['slow'] }, {});
        assert.ok(moved.written);
        for (const file of old.files.filter(f => !f.startsWith('test-data/')))
          assert.ok(!fs.existsSync(path.join(dir, file)), `${file} is gone`);
        const [now] = listSavedCases(dir).cases;
        const plan = buildPlan(configOf(c, pattern, [{ ...pay, folder: 'orders', tags: ['slow'] }]), c);
        // A hybrid Playwright project has its own fixture, which tests that are added to it import.
        for (const file of pattern === 'hybrid' && c.framework === 'playwright' ? [] : now.files)
          assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), plan.files.find(f => f.path === file)?.content, file);
        // All tests are in tests/orders now, which is still not the tests folder.
        addTestCases(dir, config, c, [{ title: 'Refund', steps }, { title: 'Return', folder: 'returns', steps }], false);
        const byTitle = Object.fromEntries(listSavedCases(dir).cases.map(x => [x.title, x]));
        const files = [byTitle[pay.title], byTitle.Refund, byTitle.Return].map(x => x.files.find(f => !f.startsWith('test-data/'))!);
        const [orders, refund, returned] = files.map(f => path.posix.dirname(f));
        assert.equal(path.posix.dirname(orders), refund);
        assert.equal(path.posix.dirname(returned), refund);
        assert.deepEqual(findTags(dir, c), ['slow']);
      }));
    }
  }

  it('two tests with the same title in two folders both have their own file', () => {
    for (const c of combos) {
      const plan = buildPlan(configOf(c, 'pom', [pay, { ...pay, folder: 'orders' }]), c);
      assert.equal(new Set(plan.files.map(f => f.path.toLowerCase())).size, plan.files.length, c.id);
      assert.equal(plan.files.filter(f => /pay.?by.?card/i.test(f.path) && !f.path.startsWith('qa-testcases/')).length, 2, c.id);
    }
  });

  it('keeps the tables of a project from an older version where its runner finds them', () => withFolder(parent => {
    const c = combo('playwright-typescript');
    const config = configOf(c, 'keyword-driven', []);
    const dir = writeProject(buildPlan(config, c), parent, 'p');
    fs.writeFileSync(path.join(dir, 'keywords/testCases.ts'), 'export function loadTestCases() { return []; }\n');
    const added = addTestCases(dir, config, c, [pay], false);
    assert.ok(added.files.some(f => f.path === 'test-cases/pay-by-card.csv' && !/tags/.test(f.content)));
    assert.match(added.notes.join('\n'), /keywords\/testCases\.ts is from an older version/);
  }));
});

describe('running a suite', () => {
  const line = (id: string, pattern: PatternId, tags: string[], change: (dir: string) => void = () => {}) => {
    let result: string | null = null;
    withFolder(parent => {
      const config = configOf(combo(id), pattern, [pay]);
      const plan = buildPlan(config, combo(id), 'win32');
      const dir = writeProject(plan, parent, 'p');
      change(dir);
      const run = selectTests(combo(id), dir, plan.testCommand, { tags });
      result = run && commandLine(run.command);
    });
    return result as string | null;
  };

  it('uses the option of each runner', () => {
    assert.equal(line('playwright-typescript', 'pom', ['smoke']), 'npm test -- -g "(@smoke)( |$)"');
    assert.equal(line('playwright-javascript', 'bdd', ['smoke', 'slow']), 'npm test -- -g "(@smoke|@slow)( |$)"');
    assert.match(line('playwright-python', 'pom', ['smoke', 'slow'])!, / -m pytest -m "smoke or slow"$/);
    assert.equal(line('playwright-java', 'pom', ['smoke', 'slow']), 'mvn -B test "-Dgroups=smoke,slow"');
    assert.equal(line('selenium-java', 'keyword-driven', ['smoke']), 'mvn -B test "-Dgroups=smoke,qa_tables" -Dtags=smoke');
    assert.equal(line('selenium-java', 'bdd', ['smoke']), 'mvn -B test "-Dgroups=smoke,qa_features" -Dtags=smoke');
    assert.equal(line('playwright-csharp', 'pom', ['smoke', 'slow']), 'dotnet test --no-build --filter "TestCategory=smoke|TestCategory=slow"');
    assert.equal(line('selenium-javascript', 'pom', ['smoke']), 'npm test -- -g "(@smoke)( |$)"');
    assert.equal(line('selenium-typescript', 'bdd', ['smoke', 'slow']), 'npm test -- --tags "@smoke or @slow"');
    assert.equal(line('selenium-ruby', 'pom', ['smoke', 'slow']), 'bundle exec rspec --tag smoke --tag slow');
    assert.equal(line('selenium-ruby', 'bdd', ['smoke']), 'bundle exec cucumber --tags @smoke');
  });

  it('runs one keyword table, whose name has its tags after it', () => withFolder(parent => {
    for (const id of ['playwright-javascript', 'selenium-javascript', 'selenium-typescript']) {
      const plan = buildPlan(configOf(combo(id), 'keyword-driven', [pay]), combo(id));
      const run = selectTests(combo(id), writeProject(plan, parent, id), plan.testCommand, { files: ['test-cases/checkout/my-cart/pay-by-card.csv'] })!;
      const filter = new RegExp(run.command.args.at(-1)!, 'i');
      assert.ok(filter.test('checkout/my cart/pay by card @smoke @own_tag'), id);
      assert.ok(filter.test('checkout/my cart/pay by card'), id);
      assert.ok(!filter.test('checkout/my cart/pay by card twice @smoke'), id);
    }
  }));

  it('follows Jest and xUnit in projects of their own', () => {
    assert.equal(line('selenium-javascript', 'pom', ['smoke'], dir => fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test":"jest"}}')), 'npm test -- -t "(@smoke)( |$)"');
    assert.match(line('selenium-csharp', 'pom', ['smoke'], dir => fs.writeFileSync(path.join(dir, 'x.csproj'), '<PackageReference Include="xunit" />'))!, / --filter Category=smoke$/);
  });

  it('never passes on text that a shell could run', () => {
    for (const c of combos)
      assert.equal(line(c.id, 'pom', ['x" & calc', '$(id)', '`id`', '-x']), null);
  });
});

describe('tags that people wrote by hand', () => {
  const tagsIn = (id: string, files: Record<string, string>) => {
    let found: string[] = [];
    withFolder(dir => {
      project(dir, files);
      found = findTags(dir, combo(id));
    });
    return found;
  };

  it('finds them in every language, the usual suites first', () => {
    assert.deepEqual(tagsIn('playwright-typescript', { 'e2e/a.spec.ts': "test('a', { tag: '@fast' }, f);\ntest.describe('b', { tag: ['@regression', '@vrt'] }, f);\ntest('c @smoke', f); // mail@example.com\n", 'node_modules/x/a.spec.ts': "test('a @no', f)" }), ['smoke', 'regression', 'fast', 'vrt']);
    assert.deepEqual(tagsIn('selenium-python', { 'tests/test_a.py': '@pytest.mark.parametrize("a", [1])\n@pytest.mark.smoke\ndef test_a(): pass\n', 'tests/test_b.py': 'pytestmark = pytest.mark.slow\n' }), ['smoke', 'slow']);
    assert.deepEqual(tagsIn('selenium-java', { 'src/test/java/ATest.java': '@Tag("smoke")\nclass ATest {}', 'src/test/java/BTest.java': '@Test(groups = {"Sanity", "cart"}, priority = 1)\nvoid b() {}' }), ['smoke', 'Sanity', 'cart']);
    assert.deepEqual(tagsIn('selenium-csharp', { 'A.cs': '[Test, Category("smoke")]\n[Trait("Category", "x1")]\n[TestCategory("slow")]' }), ['smoke', 'slow', 'x1']);
    assert.deepEqual(tagsIn('selenium-ruby', { 'spec/a_spec.rb': "RSpec.describe 'A', :smoke, type: :feature do\n  it 'b', :slow do\n" }), ['smoke', 'slow']);
    assert.deepEqual(tagsIn('selenium-ruby', { 'features/a.feature': '@smoke @fixme\nFeature: A\n\n  @slow # later\n  Scenario: me@example.com\n' }), ['smoke', 'slow']);
  });
});

describe('projects of their own, with tags and folders', () => {
  const added = (id: string, files: Record<string, string>, testCases: TestCase[] = [pay]) => {
    let result = { files: [] as Array<{ path: string, content: string }>, notes: [] as string[] };
    withFolder(dir => {
      project(dir, files);
      result = addTestCases(dir, { ...defaultConfig(combo(id)), projectName: 'own' }, combo(id), testCases, true);
    });
    return { test: result.files.at(-1)!, notes: result.notes.join('\n') };
  };
  const testng = 'import org.testng.annotations.Test;\n';

  it('TestNG: groups, in a package next to the other features', () => {
    const { test, notes } = added('selenium-java', {
      'src/test/java/com/shop/base/BaseTest.java': 'package com.shop.base;\npublic class BaseTest {\n  protected WebDriver driver;\n}\n',
      'src/test/java/com/shop/pages/LoginPage.java': 'package com.shop.pages;\npublic class LoginPage {}\n',
      'src/test/java/com/shop/tests/login/LoginTest.java': `package com.shop.tests.login;\n${testng}import com.shop.base.BaseTest;\npublic class LoginTest extends BaseTest {\n  @Test public void a() {}\n}\n`,
      'src/test/java/com/shop/tests/cart/CartTest.java': `package com.shop.tests.cart;\n${testng}import com.shop.base.BaseTest;\npublic class CartTest extends BaseTest {\n  @Test public void a() {}\n}\n`,
    });
    assert.equal(test.path, 'src/test/java/com/shop/tests/checkout/mycart/PayByCardTest.java');
    assert.match(test.content, /^package com\.shop\.tests\.checkout\.mycart;/);
    assert.match(test.content, /@Test\(description = "Pay by card", groups = \{"smoke", "own_tag"\}\)/);
    assert.match(notes, /alwaysRun = true/);
  });

  it('Java: stays next to a base class that another package cannot use', () => {
    const { test, notes } = added('selenium-java', {
      'src/test/java/com/shop/BaseTest.java': 'package com.shop;\npublic class BaseTest {\n  WebDriver driver;\n}\n',
      'src/test/java/com/shop/LoginTest.java': 'package com.shop;\nimport org.junit.jupiter.api.Test;\nclass LoginTest extends BaseTest {\n  @Test void a() {}\n}\n',
    });
    assert.equal(test.path, 'src/test/java/com/shop/PayByCardTest.java');
    assert.match(test.content, /@Tag\("smoke"\)\n@Tag\("own_tag"\)\npublic class PayByCardTest extends BaseTest/);
    assert.match(notes, /BaseTest or its driver is not public or protected/);
  });

  it('Python: markers, and a file name that is free in every folder', () => {
    const { test, notes } = added('selenium-python', { 'conftest.py': '@pytest.fixture\ndef browser():\n    driver = webdriver.Chrome()\n    yield driver\n', 'tests/test_login.py': 'def test_login(browser):\n    pass\n' });
    assert.equal(test.path, 'tests/checkout/my_cart/test_checkout_my_cart_pay_by_card.py');
    assert.match(test.content, /import pytest[^]*@pytest\.mark\.smoke\n@pytest\.mark\.own_tag\ndef test_pay_by_card\(browser\)/);
    assert.match(notes, /Add the tags to the markers/);
  });

  it('xUnit: traits, and not the categories of the other tests', () => {
    const { test } = added('selenium-csharp', { 'Ui.Tests/LoginTests.cs': 'using Xunit;\nnamespace Ui.Tests;\n[Trait("Category", "slow")]\npublic class LoginTests\n{\n    [Fact]\n    public void A() { }\n}\n' });
    assert.equal(test.path, 'Ui.Tests/Checkout/MyCart/PayByCardTests.cs');
    assert.match(test.content, /namespace Ui\.Tests\.Checkout\.MyCart[^]*\[Trait\("Category", "smoke"\)\]\n[^]*class PayByCardTests/);
    assert.ok(!/"slow"/.test(test.content));
  });

  it('JavaScript and Ruby: imports that go up one more folder', () => {
    const node = added('selenium-javascript', { 'test/login.test.js': "const { Builder } = require('selenium-webdriver');\ndescribe('login', () => { it('a', () => {}); });\n" }).test;
    assert.equal(node.path, 'test/checkout/my-cart/pay-by-card.test.js');
    assert.match(node.content, /require\('\.\.\/\.\.\/\.\.\/pages\/StepsPage'\)[^]*describe\('Pay by card @smoke @own_tag'/);
    const ruby = added('selenium-ruby', { 'spec/login_spec.rb': "RSpec.describe 'login' do\n  let(:driver) { Selenium::WebDriver.for(:chrome) }\n  it('opens') { driver.navigate.to('/') }\nend\n" }).test;
    assert.equal(ruby.path, 'spec/checkout/my_cart/pay_by_card_spec.rb');
    assert.match(ruby.content, /require_relative '\.\.\/\.\.\/\.\.\/pages\/steps_page'[^]*RSpec\.describe 'Pay by card', :smoke, :own_tag do/);
  });

  it('Playwright with TestNG and NUnit', () => {
    const java = added('playwright-java', { 'src/test/java/shop/tests/LoginTest.java': `package shop.tests;\n${testng}public class LoginTest {\n  @Test public void a() {}\n}\n`, 'src/test/java/shop/pages/LoginPage.java': 'package shop.pages;\npublic class LoginPage {}\n' }).test;
    assert.equal(java.path, 'src/test/java/shop/tests/checkout/mycart/PayByCardTest.java');
    assert.match(java.content, /^package shop\.tests\.checkout\.mycart;/);
    assert.match(java.content, /@Test\(description = "Pay by card", groups = \{"smoke", "own_tag"\}\)/);
    assert.ok(!/@Tag|jupiter/.test(java.content), java.content);
    const cs = added('playwright-csharp', { 'Shop/LoginTests.cs': 'using NUnit.Framework;\nnamespace Shop;\npublic class LoginTests\n{\n    [Test]\n    public void A() { }\n}\n' }).test;
    assert.match(cs.content, /namespace Shop\.Checkout\.MyCart;[^]*\n\[Category\("smoke"\)\]\n\[Category\("own_tag"\)\]\npublic class PayByCardTests\n/);
  });
});
