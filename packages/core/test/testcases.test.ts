import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { combos } from '../src/catalog.ts';
import { defaultConfig, validateConfig } from '../src/config.ts';
import { buildPlan } from '../src/plan.ts';
import {
  missingSupport, parseCsv, parseStepText, parseTarget, readTestCaseFile, rowsToTestCases, seleniumLocator,
  dialogsFirst, slugOf, tableSteps, testCaseFiles, validateTestCases, type TestCase,
} from '../src/testcases.ts';
import { createZip } from '../src/zip.ts';

const demo: TestCase[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/demo-test-cases.json'), 'utf8'));
const combo = (id: string) => combos.find(c => c.id === id)!;

function planWith(id: string, pattern: string, testCases: unknown = demo) {
  const c = combo(id);
  const { config, errors } = validateConfig({ ...defaultConfig(c), pattern, samples: true, testCases });
  assert.deepEqual(errors, []);
  return buildPlan(config!, c, 'posix');
}
const file = (plan: ReturnType<typeof buildPlan>, p: string) => plan.files.find(f => f.path === p)?.content;

describe('test cases', () => {
  it('writes code that works where CI found it broken', () => {
    const cases = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'demo-test-cases.json'), 'utf8'));
    const source = (id: string) => {
      const combo = combos.find(c => c.id === id)!;
      const plan = buildPlan({ ...defaultConfig(combo), testCases: cases }, combo);
      return plan.files.map(f => f.content).join('\n');
    };
    // Playwright for Java and .NET sends the pattern text to JavaScript, which has no \Q...\E.
    const java = source('playwright-java');
    assert.doesNotMatch(java, /Pattern\.quote/);
    assert.match(java, /hasURL\(Pattern\.compile\("login\\\\\.html"\)\)/);
    assert.doesNotMatch(source('playwright-csharp'), /Regex\.Escape/);
    // SelectElement is in Selenium.Support, a package the project does not have.
    assert.doesNotMatch(source('selenium-csharp'), /SelectElement/);
  });

  it('keeps Windows paths in comments from breaking Java', () => {
    const combo = combos.find(c => c.id === 'selenium-java')!;
    const cases = [{ title: 'Upload', steps: [{ action: 'fill' as const, target: '#file', value: 'C:\\users\\new\\\\unit' }] }];
    const java = buildPlan({ ...defaultConfig(combo), testCases: cases }, combo).files.find(f => f.path.endsWith('UploadTest.java'))!.content;
    // Java reads \u as a Unicode escape anywhere; in front of a u there must be an even number of backslashes.
    for (const line of java.split('\n').filter(l => l.trim().startsWith('//')))
      for (const match of line.matchAll(/(\\+)u/g))
        assert.equal(match[1].length % 2, 0, line);
  });

  it('reads targets', () => {
    assert.deepEqual(parseTarget('label:Username'), { by: 'label', value: 'Username' });
    assert.deepEqual(parseTarget('role:button:Log in: now'), { by: 'role', role: 'button', value: 'Log in: now' });
    assert.deepEqual(parseTarget('#id > .x'), { by: 'css', value: '#id > .x' });
    assert.deepEqual(parseTarget('XPath://h1'), { by: 'xpath', value: '//h1' });
  });

  it('checks test cases and says what is wrong', () => {
    assert.deepEqual(validateTestCases(demo).errors, []);
    const { errors } = validateTestCases([
      { title: '', steps: [{ action: 'open', value: 'x' }] },
      { title: 'a', steps: [] },
      { title: 'b', steps: [{ action: 'click' }, { action: 'fly' }, { action: 'fill', target: 'label:Name' }, { action: 'press', value: 'Enter; rm' }] },
    ]);
    assert.match(errors.join('\n'), /Test case 1 needs a title/);
    assert.match(errors.join('\n'), /Test case 2 \(a\) needs at least one step/);
    assert.match(errors.join('\n'), /step 1: "Click" needs a target/);
    assert.match(errors.join('\n'), /step 2: unknown action "fly"/);
    assert.match(errors.join('\n'), /step 3: "Fill in" needs a value/);
    assert.match(errors.join('\n'), /step 4: "Press key" needs a key name/);
    assert.match(validateTestCases('x').errors[0], /must be a list/);
    assert.match(validateTestCases(Array(101).fill(demo[0])).errors[0], /at most 100/);
  });

  it('drops fields that an action does not use', () => {
    const { testCases } = validateTestCases([{ title: 't', steps: [{ action: 'open', target: 'css:x', value: '/' }, { action: 'click', target: 'text:Go', value: 'x' }] }]);
    assert.deepEqual(testCases[0].steps, [{ action: 'open', value: '/' }, { action: 'click', target: 'text:Go' }]);
  });

  it('is part of the config and the schema', () => {
    const c = combo('playwright-typescript');
    const { config } = validateConfig({ ...defaultConfig(c), testCases: demo });
    assert.equal(config!.testCases!.length, 5);
    assert.equal(validateConfig(defaultConfig(c)).config!.testCases, undefined);
    assert.match(validateConfig({ ...defaultConfig(c), testCases: [{ title: 'x', steps: [{ action: 'nope' }] }] }).errors.join(), /unknown action/);
  });

  it('makes file names that are safe and do not clash', () => {
    assert.equal(slugOf('Log in: with "quotes" & émojis 🎉!'), 'log-in-with-quotes-emojis');
    assert.equal(slugOf('!!!'), 'test-case');
    const plan = planWith('playwright-typescript', 'pom', [demo[0], demo[0]]);
    assert.ok(file(plan, 'tests/log-in-with-the-right-password.spec.ts'));
    assert.ok(file(plan, 'tests/log-in-with-the-right-password-2.spec.ts'));
    // A file that is already in the project is never replaced.
    const files = testCaseFiles(defaultConfigFor('playwright-typescript', 'pom'), combo('playwright-typescript'), [demo[0]],
      p => p === 'tests/log-in-with-the-right-password.spec.ts' ? 'old' : null).files;
    assert.deepEqual(files.map(f => f.path), ['tests/log-in-with-the-right-password-2.spec.ts']);
  });

  it('writes Playwright tests with a step for each step', () => {
    const spec = file(planWith('playwright-typescript', 'pom'), 'tests/log-in-with-the-right-password.spec.ts')!;
    assert.match(spec, /test\('Log in with the right password', async \(\{ page \}\) => \{/);
    assert.match(spec, /await test\.step\('Fill the "Username" field with "demo"', async \(\) => \{\n {4}await page\.getByLabel\('Username'\)\.fill\('demo'\);/);
    assert.match(spec, /page\.getByRole\('button', \{ name: 'Log in' \}\)\.click\(\)/);
    assert.match(spec, /toHaveURL\(new RegExp\('login\\\\.html'\)\)/);
    const wrong = file(planWith('playwright-typescript', 'pom'), 'tests/wrong-password-is-rejected.spec.ts')!;
    assert.match(wrong, /page\.locator\("xpath=\/\/input\[@name='password'\]"\)/);
    assert.match(wrong, /fill\('wrong "password" it\\'s'\)/);
    const skipped = file(planWith('playwright-javascript', 'hybrid'), 'tests/remember-me-keeps-the-user-logged-in.spec.js')!;
    assert.match(skipped, /require\('@playwright\/test'\)/);
    assert.match(skipped, /test\.fixme\(true, 'Some steps are notes that still need code\.'\);/);
    assert.match(skipped, /\/\/ TODO: Tick Remember me/);
  });

  it('puts the data of data-driven tests in test-data', () => {
    const plan = planWith('playwright-typescript', 'data-driven');
    assert.deepEqual(JSON.parse(file(plan, 'test-data/log-in-with-the-right-password.json')!), [{ username: 'demo', password: 'demo123', status: 'You are logged in.' }]);
    const spec = file(plan, 'tests/log-in-with-the-right-password.data.spec.ts')!;
    assert.match(spec, /readJson<Row\[\]>\('log-in-with-the-right-password\.json'\)/);
    assert.match(spec, /getByLabel\('Username'\)\.fill\(row\.username\)/);
    assert.match(spec, /test\.step\(`Fill the "Username" field with "\$\{row\.username\}"`/);
  });

  it('writes keyword-driven rows and merges the locators', () => {
    const plan = planWith('playwright-typescript', 'keyword-driven');
    const repo = JSON.parse(file(plan, 'object-repository/locators.json')!);
    assert.ok(repo['login.username'], 'keeps the template locators');
    assert.deepEqual(repo['log-in-with-the-right-password.logIn'], { role: 'button', name: 'Log in' });
    assert.deepEqual(repo['wrong-password-is-rejected.inputNamePassword'], { css: "xpath=//input[@name='password']" });
    const rows = file(plan, 'test-cases/log-in-with-the-right-password.csv')!.split('\n');
    assert.equal(rows[0], 'keyword,target,value,description');
    assert.equal(rows[2], 'waitForPageLoad,,,Wait for the page to load');
    assert.equal(rows[3], 'type,log-in-with-the-right-password.username,demo,"Fill the ""Username"" field with ""demo"""');
    assert.match(file(plan, 'test-cases/remember-me-keeps-the-user-logged-in.csv')!, /^note,,,"TODO: Tick/m);
    const actions = file(plan, 'keywords/actions.ts')!;
    for (const keyword of ['select', 'check', 'press', 'verifyContains', 'verifyUrl', 'note'])
      assert.match(actions, new RegExp(`\\b${keyword}: async`));
    // Formulas are not run when the CSV is opened in Excel.
    const formula = testCaseFiles(defaultConfigFor('playwright-typescript', 'keyword-driven'), combo('playwright-typescript'),
      [{ title: 'f', steps: [{ action: 'fill', target: 'label:A', value: '=HYPERLINK("x")' }] }], () => null).files;
    assert.match(formula.find(f => f.path.endsWith('.csv'))!.content, /,"=HYPERLINK\(""x""\)",/);
  });

  it('tells an older keyword-driven project which keywords it lacks', () => {
    const { notes } = testCaseFiles(defaultConfigFor('playwright-typescript', 'keyword-driven'), combo('playwright-typescript'), demo,
      p => p === 'keywords/actions.ts' ? 'open: async, type: async, click: async' : null);
    assert.match(notes.join('\n'), /does not have these keywords yet: waitForPageLoad, waitUntilGone, verifyContains, verifyVisible, verifyUrl, press/);
  });

  it('writes Gherkin features with shared steps', () => {
    const plan = planWith('playwright-typescript', 'bdd');
    assert.equal(file(plan, 'features/log-in-with-the-right-password.feature'), `Feature: Log in with the right password

  Scenario: Log in with the right password
    Given I open "login.html"
    And I wait for the page to load
    When I fill "label:Username" with "demo"
    And I fill "label:Password" with "demo123"
    And I click "role:button:Log in"
    And I wait until "css:.loading-spinner" is gone
    Then I see "You are logged in." in "role:status"
    And I see "role:heading:Demo login"
    And the URL contains "login.html"
`);
    assert.match(file(plan, 'features/wrong-password-is-rejected.feature')!, /And I fill "xpath:\/\/input\[@name='password'\]" with "wrong \\"password\\" it's"/);
    assert.match(file(plan, 'features/remember-me-keeps-the-user-logged-in.feature')!, /@fixme\n {2}Scenario:/);
    assert.match(file(plan, 'steps/common.steps.ts')!, /When\('I fill \{string\} with \{string\}'/);
    assert.ok(!plan.files.some(f => f.path === 'features/.gitkeep'));
  });

  it('writes tests for the other languages', () => {
    const py = file(planWith('playwright-python', 'pom'), 'tests/test_log_in_with_the_right_password.py')!;
    assert.match(py, /^import re\n/);
    assert.match(py, /page\.get_by_role\("button", name="Log in"\)\.click\(\)/);
    const java = file(planWith('playwright-java', 'pom'), 'src/test/java/com/example/tests/LogInWithTheRightPasswordTest.java')!;
    assert.match(java, /class LogInWithTheRightPasswordTest \{/);
    assert.match(java, /page\.getByRole\(AriaRole\.BUTTON, new Page\.GetByRoleOptions\(\)\.setName\("Log in"\)\)\.click\(\);/);
    assert.match(java, /import com\.microsoft\.playwright\.options\.AriaRole;/);
    const cs = file(planWith('playwright-csharp', 'pom'), 'Tests/RememberMeKeepsTheUserLoggedInTests.cs')!;
    assert.match(cs, /\[Ignore\("Some steps are notes that still need code\."\)\]/);
    const seJava = planWith('selenium-java', 'pom');
    assert.ok(file(seJava, 'src/test/java/com/example/pages/StepsPage.java'));
    assert.match(file(seJava, 'src/test/java/com/example/tests/LogInWithTheRightPasswordTest.java')!, /assertTrue\(steps\.urlContains\("login\.html"\)\);/);
    const rb = file(planWith('selenium-ruby', 'pom'), 'spec/wrong_password_is_rejected_spec.rb')!;
    assert.match(rb, /steps\.type\(\[:xpath, '\/\/input\[@name=\\'password\\'\]'\], 'wrong "password" it\\'s'\)/);
    assert.match(rb, /steps\.press\(.*, :enter\)/);
    const ts = file(planWith('selenium-typescript', 'pom'), 'tests/remember-me-keeps-the-user-logged-in.spec.ts')!;
    assert.match(ts, /it\.skip\(/);
    assert.ok(!ts.includes('By'), 'no unused import');
  });

  it('writes the wait steps in every language', () => {
    const source = (id: string, pattern = 'pom') => planWith(id, pattern).files.map(f => f.content).join('\n');
    const expected: Record<string, RegExp[]> = {
      'playwright-typescript': [/await page\.locator\('\.loading-spinner'\)\.waitFor\(\{ state: 'hidden' \}\);/, /await page\.waitForLoadState\('load'\);/],
      'playwright-python': [/page\.locator\("\.loading-spinner"\)\.wait_for\(state="hidden"\)/, /page\.wait_for_load_state\("load"\)/],
      'playwright-java': [/\.waitFor\(new Locator\.WaitForOptions\(\)\.setState\(WaitForSelectorState\.HIDDEN\)\);/, /page\.waitForLoadState\(LoadState\.LOAD\);/,
        /import com\.microsoft\.playwright\.Locator;/, /import com\.microsoft\.playwright\.options\.LoadState;/, /import com\.microsoft\.playwright\.options\.WaitForSelectorState;/],
      'playwright-csharp': [/\.WaitForAsync\(new\(\) \{ State = WaitForSelectorState\.Hidden \}\);/, /await _page\.WaitForLoadStateAsync\(LoadState\.Load\);/],
      'selenium-java': [/steps\.waitUntilGone\(By\.cssSelector\("\.loading-spinner"\)\);/, /steps\.waitForPageLoad\(\);/, /invisibilityOfElementLocated/],
      'selenium-python': [/steps\.wait_until_gone\(\(By\.CSS_SELECTOR, "\.loading-spinner"\)\)/, /steps\.wait_for_page_load\(\)/, /def wait_until_gone/],
      'selenium-csharp': [/steps\.WaitUntilGone\(By\.CssSelector\("\.loading-spinner"\)\);/, /steps\.WaitForPageLoad\(\);/, /public void WaitUntilGone/],
      'selenium-javascript': [/await steps\.waitUntilGone\(By\.css\('\.loading-spinner'\)\);/, /await steps\.waitForPageLoad\(\);/, /async waitUntilGone\(locator\)/],
      'selenium-typescript': [/async waitUntilGone\(locator: Locator\)/],
      'selenium-ruby': [/steps\.wait_until_gone\(\[:css, '\.loading-spinner'\]\)/, /steps\.wait_for_page_load/, /def wait_until_gone/],
    };
    for (const [id, patterns] of Object.entries(expected)) {
      const code = source(id);
      for (const pattern of patterns)
        assert.match(code, pattern, `${id}: ${pattern}`);
    }
    const keywords = planWith('playwright-typescript', 'keyword-driven');
    assert.match(file(keywords, 'test-cases/log-in-with-the-right-password.csv')!, /^waitForPageLoad,,,/m);
    assert.match(file(keywords, 'test-cases/log-in-with-the-right-password.csv')!, /^waitUntilGone,log-in-with-the-right-password\.loadingSpinner,,/m);
    assert.match(file(keywords, 'keywords/actions.ts')!, /waitUntilGone: async/);
    assert.match(file(planWith('playwright-javascript', 'bdd'), 'steps/common.steps.js')!, /When\('I wait until \{string\} is gone'/);
  });

  it('adds the newer steps to helpers from an older version', () => {
    const cases: TestCase[] = [{ title: 'Spinner', steps: [{ action: 'open', value: 'x.html' }, { action: 'waitGone', target: '#spinner' }] }];
    const older: Record<string, [string, string, RegExp]> = {
      'selenium-java': ['src/test/java/com/example/pages/StepsPage.java', 'package x;\n\npublic class StepsPage extends BasePage {\n  public void a() {\n  }\n}\n', /public void a\(\) \{\n  \}\n\n  \/\*\* Waits until[\s\S]*waitForPageLoad[\s\S]*\n  \}\n\}\n$/],
      'selenium-python': ['pages/steps_page.py', 'class StepsPage(BasePage):\n    def a(self):\n        pass\n', /pass\n\n    def wait_until_gone[\s\S]*def current_text[\s\S]*def switch_to_first_tab[\s\S]*return self\.driver\.current_url\n$/],
      'selenium-ruby': ['pages/steps_page.rb', "class StepsPage < BasePage\n  def a\n  end\nend\n", /  def a\n  end\n\n  # Waits until[\s\S]*def switch_to_first_tab[\s\S]*def current_url\n    @driver\.current_url\n  end\nend\n$/],
      'selenium-javascript': ['pages/StepsPage.js', 'class StepsPage extends BasePage {\n  async a() {}\n}\n\nmodule.exports = { StepsPage };\n', /async a\(\) \{\}\n\n  \/\*\* Waits until[\s\S]*async switchToFirstTab[\s\S]*async currentUrl\(\) \{\n    return this\.driver\.getCurrentUrl\(\);\n  \}\n\}\n\nmodule\.exports = \{ StepsPage \};\n$/],
    };
    for (const [id, [helperPath, content, after]] of Object.entries(older)) {
      const { files, notes } = testCaseFiles(defaultConfigFor(id, 'pom'), combo(id), cases, p => p === helperPath ? content : null);
      assert.match(files.find(f => f.path === helperPath)?.content ?? '', after, id);
      assert.deepEqual(notes, [], id);
    }
    // Test cases without waits leave an older helper alone, and one that has them is not changed again.
    const plain: TestCase[] = [{ title: 'Plain', steps: [{ action: 'open', value: 'x.html' }] }];
    assert.ok(!testCaseFiles(defaultConfigFor('selenium-python', 'pom'), combo('selenium-python'), plain, p => p === 'pages/steps_page.py' ? 'class StepsPage: pass\n' : null).files.some(f => f.path === 'pages/steps_page.py'));
    const current = planWith('selenium-python', 'pom').files.find(f => f.path === 'pages/steps_page.py')!.content;
    assert.ok(!testCaseFiles(defaultConfigFor('selenium-python', 'pom'), combo('selenium-python'), cases, p => p === 'pages/steps_page.py' ? current : null).files.some(f => f.path === 'pages/steps_page.py'));
    // A helper with no place to add them gets a note instead.
    const { notes } = testCaseFiles(defaultConfigFor('selenium-csharp', 'pom'), combo('selenium-csharp'), cases, p => p === 'Pages/StepsPage.cs' ? 'class StepsPage {}' : null);
    assert.match(notes.join('\n'), /Pages\/StepsPage\.cs is from an older version[\s\S]*WaitUntilGone/);
    const bdd = testCaseFiles(defaultConfigFor('playwright-typescript', 'bdd'), combo('playwright-typescript'), cases, p => p === 'steps/common.steps.ts' ? "Given('x', () => {});\n" : null);
    assert.match(bdd.files.find(f => f.path === 'steps/common.steps.ts')!.content, /^Given\('x', \(\) => \{\}\);\n\nWhen\('I wait until \{string\} is gone'/);
  });

  it('checks If, Else, End, Repeat and For each', () => {
    const c = combo('playwright-typescript');
    const errors = (steps: unknown[]) => validateConfig({ ...defaultConfig(c), testCases: [{ title: 'x', steps }] }).errors.join('\n');
    assert.equal(errors([{ action: 'repeat', value: '2' }, { action: 'click', target: '#a' }, { action: 'end' }]), '');
    assert.match(errors([{ action: 'ifVisible', target: '#a' }, { action: 'click', target: '#a' }]), /If visible needs an End/);
    assert.match(errors([{ action: 'else' }]), /Else needs an If/);
    assert.match(errors([{ action: 'repeat', value: '2' }, { action: 'else' }, { action: 'end' }]), /Else needs an If/);
    assert.match(errors([{ action: 'ifVisible', target: '#a' }, { action: 'else' }, { action: 'else' }, { action: 'end' }]), /only one Else/);
    assert.match(errors([{ action: 'end' }]), /End needs/);
    assert.match(errors([{ action: 'repeat', value: 'many' }, { action: 'end' }]), /1 to 1000/);
    assert.match(errors([{ action: 'expectCount', target: '#a', value: '2.5' }]), /whole number/);
    assert.match(errors([{ action: 'store', target: '#a', value: 'my name' }]), /letters, digits/);
    assert.match(errors([{ action: 'store', target: '#a', value: 'item' }]), /loop value/);
    assert.equal(errors([{ action: 'expectValue', target: '#a', value: '' }]), '');
  });

  it('writes loops, conditions and saved text as real code in every language', () => {
    const flow = demo[3];
    const expected: Record<string, RegExp[]> = {
      'playwright-typescript': [/let savedHeading = '';/, /for \(const item of \['first', 'it\\'s "second"'\]\) \{/, /for \(let i = 1; i <= 2; i\+\+\) \{/, /\.fill\('pw' \+ String\(i\)\)/,
        /if \(await page\.locator\('#not-on-the-page'\)\.first\(\)\.isVisible\(\)\) \{[\s\S]*\} else \{/, /\(await page\.getByRole\('status'\)\.first\(\)\.innerText\(\)\)\.includes\('You are logged in\.'\)/,
        /toHaveTitle\(new RegExp\('Demo login'\)\)/, /toHaveCount\(3\)/, /\.dblclick\(\)/, /click\(\{ button: 'right' \}\)/, /toHaveValue\(''\)/, /test\.step\('Fill the "Username" field with "' \+ item \+ '"'/],
      'playwright-python': [/saved_heading = ""/, /for item in \["first", "it's \\"second\\""\]:/, /for i in range\(1, 2 \+ 1\):/, /fill\("pw" \+ str\(i\)\)/, /    else:\n/, /import re/],
      'playwright-java': [/String savedHeading = "";/, /for \(String item : java\.util\.List\.of\(/, /for \(int i = 1; i <= 2; i\+\+\) \{/, /"pw" \+ String\.valueOf\(i\)/, /import com\.microsoft\.playwright\.options\.MouseButton;/, /import java\.util\.regex\.Pattern;/],
      'playwright-csharp': [/var savedHeading = "";/, /foreach \(var item in new\[\] \{/, /for \(var i = 1; i <= 2; i\+\+\)\n\s*\{/, /"pw" \+ i\.ToString\(\)/, /\}\n\s*else\n\s*\{/, /MouseButton\.Right/, /using System\.Text\.RegularExpressions;/],
      'selenium-java': [/savedHeading = steps\.textOf\(/, /if \(steps\.isShown\(/, /steps\.currentText\(.*\)\.contains\("You are logged in\."\)/, /assertTrue\(steps\.countIs\(By\.cssSelector\("input"\), 3\)\);/],
      'selenium-python': [/saved_heading = steps\.text_of\(/, /if steps\.is_shown\(/, /"You are logged in\." in steps\.current_text\(/, /steps\.uncheck\(/],
      'selenium-csharp': [/savedHeading = steps\.TextOf\(/, /if \(steps\.IsShown\(/, /Assert\.That\(steps\.IsChecked\(/],
      'selenium-typescript': [/let savedHeading = '';/, /if \(await steps\.isShown\(/, /\(await steps\.currentText\(.*\)\)\.includes\('You are logged in\.'\)/, /assert\.ok\(await steps\.hasValue\(/],
      'selenium-ruby': [/saved_heading = ''/, /\['first', 'it\\'s "second"'\]\.each do \|item\|/, /\(1\.\.2\)\.each do \|i\|/, /'pw' \+ i\.to_s/, /if steps\.shown\?\(/, /steps\.current_text\(.*\)\.include\?\('You are logged in\.'\)/],
    };
    for (const [id, patterns] of Object.entries(expected)) {
      const { files } = testCaseFiles(defaultConfigFor(id, 'pom'), combo(id), [flow], () => null);
      const test = files.find(f => /more.?steps|MoreSteps/i.test(f.path))!.content;
      for (const pattern of patterns)
        assert.match(test, pattern, `${id}: ${pattern}`);
      // Every block that opens is closed.
      if (!/python/.test(id))
        assert.equal((test.match(/\{/g) ?? []).length, (test.match(/\}/g) ?? []).length, id);
    }
  });

  it('writes loops out step by step for tables, and If as notes', () => {
    const flow = demo[3];
    const steps = tableSteps(flow.steps);
    assert.ok(!steps.some(s => ['repeat', 'forEach', 'end', 'else', 'ifVisible', 'ifText', 'store'].includes(s.action)));
    assert.deepEqual(steps.filter(s => s.action === 'fill' && s.target === 'label:Password').map(s => s.value), ['pw1', 'pw2', 'demo123']);
    assert.deepEqual(steps.filter(s => s.action === 'expectValue' && s.target === 'label:Username').map(s => s.value), ['Demo login', 'first', `it's "second"`, '']);
    const rows = file(planWith('playwright-typescript', 'keyword-driven'), 'test-cases/more-steps-checks-loops-and-conditions.csv')!;
    assert.match(rows, /^verifyTitle,,Demo login,/m);
    assert.match(rows, /^verifyCount,more-steps-checks-loops-and-conditions\.input,3,/m);
    assert.match(rows, /^note,,,"TODO: If .*not-on-the-page/m);
    const feature = file(planWith('playwright-javascript', 'bdd'), 'features/more-steps-checks-loops-and-conditions.feature')!;
    assert.match(feature, /@fixme/);
    assert.match(feature, /I fill "label:Password" with "pw1"\n\s*And I fill "label:Password" with "pw2"/);
    assert.match(feature, /Then the title contains "Demo login"/);
    assert.match(file(planWith('playwright-javascript', 'bdd'), 'steps/common.steps.js')!, /Then\('I see \{int\} elements matching \{string\}'/);
    // A long loop is cut short with a note, so the table stays readable.
    const long = tableSteps([{ action: 'repeat', value: '1000' }, { action: 'click', target: '#a' }, { action: 'end' }]);
    assert.ok(long.length <= 302);
    assert.equal(long[long.length - 1].action, 'note');
  });

  it('writes the waits, browser steps and other conditions in every language', () => {
    const more = demo[4];
    const expected: Record<string, RegExp[]> = {
      'playwright-typescript': [/waitFor\(\{ state: 'visible' \}\)/, /toBeEnabled\(\{ timeout: 30_000 \}\)/, /page\.locator\('body'\)\.filter\(\{ hasText: 'Demo login' \}\)\.first\(\)\.waitFor\(\)/,
        /page\.waitForURL\(new RegExp\('login\\\\.html'\)\)/, /page\.waitForTimeout\(200\)/, /const alert2 = page\.waitForEvent\('dialog'\)\.then\(dialog => dialog\.accept\('Ann'\)\);[\s\S]*document\.title = prompt[\s\S]*?\n\s*await alert2;/,
        /page\.waitForEvent\('dialog'\)\.then\(dialog => dialog\.dismiss\(\)\)/, /page\.locator\('#frame'\)\.contentFrame\(\)\.getByRole\('button', \{ name: 'Inside' \}\)\.click\(\)/,
        /page = page\.context\(\)\.pages\(\)\[page\.context\(\)\.pages\(\)\.length - 1\]/, /page = page\.context\(\)\.pages\(\)\[0\]/, /page\.goBack\(\)/, /page\.goForward\(\)/, /page\.reload\(\)/,
        /page\.screenshot\(\{ path: 'screenshots\/after-reload\.png' \}\)/, /getByLabel\('Username'\)\.dragTo\(page\.getByRole\('button', \{ name: 'Log in' \}\)\)/,
        /if \(!\(await page\.locator\('\.loading-spinner'\)\.first\(\)\.isVisible\(\)\)\)/, /if \(page\.url\(\)\.includes\('step=2'\)\)/,
        /for \(let tries = 1; tries <= 100 && \(await page\.getByRole\('button', \{ name: 'More' \}\)\.first\(\)\.isVisible\(\)\); tries\+\+\)/],
      'playwright-python': [/wait_for\(state="visible"\)/, /alert2 = \[\]\n\s*page\.once\("dialog", lambda dialog: alert2\.append\(dialog\.accept\("Ann"\)\)\)/, /assert alert2, "The alert did not open"/, /content_frame\.get_by_role/, /page = page\.context\.pages\[-1\]/,
        /for _ in range\(100\):\n\s+if not \(page\.get_by_role\("button", name="More"\)\.first\.is_visible\(\)\):\n\s+break/, /if "step=2" in page\.url:/, /import re/],
      'playwright-java': [/boolean\[\] alert2 = \{ false \};\n\s*page\.onceDialog\(dialog -> \{\n\s*dialog\.accept\("Ann"\);\n\s*alert2\[0\] = true;/, /waited < 300 && !alert2\[0\]/, /contentFrame\(\)\.getByRole\(AriaRole\.BUTTON, new FrameLocator\.GetByRoleOptions\(\)/,
        /import com\.microsoft\.playwright\.FrameLocator;/, /for \(int tries = 1; tries <= 100 && /, /page\.waitForURL\(Pattern\.compile/],
      'playwright-csharp': [/void HandleAlert\d+\(object\? sender, IDialog dialog\)\n\s*\{\n\s*_page\.Dialog -= HandleAlert\d+;/, /var alert2 = false;/, /waited < 300 && !alert2;/, /_page = _page\.Context\.Pages\[\^1\];/, /\.ContentFrame\.GetByRole/,
        /for \(var tries = 1; tries <= 100 && /],
      'selenium-java': [/steps\.waitUntilVisible\(/, /steps\.waitUntilClickable\(/, /steps\.waitUntilText\(By\.cssSelector\("body"\), "Demo login"\);/, /steps\.pause\(0\.2\);/,
        /runScript\("setTimeout\(\(\) => \{ document\.title = prompt[\s\S]*\n\s*steps\.acceptAlert\("Ann"\);/, /steps\.switchToFrame\(By\.cssSelector\("#frame"\)\);/, /steps\.switchToNewTab\(\);/,
        /steps\.dragTo\(/, /if \(!steps\.isShown\(/, /if \(steps\.isEnabledNow\(/, /if \(steps\.isCheckedNow\(/, /if \(steps\.currentUrl\(\)\.contains\("step=2"\)\)/],
      'selenium-python': [/steps\.accept_alert\("Ann"\)/, /steps\.switch_to_first_tab\(\)/, /if not steps\.is_shown\(/, /if "step=2" in steps\.current_url\(\):/],
      'selenium-csharp': [/steps\.DismissAlert\(\);/, /if \(steps\.IsCheckedNow\(/],
      'selenium-javascript': [/await steps\.acceptAlert\(\);/, /if \(!\(await steps\.isShown\(/, /\(await steps\.currentUrl\(\)\)\.includes\('step=2'\)/],
      'selenium-ruby': [/steps\.accept_alert\('Ann'\)/, /if !steps\.shown\?\(/, /if steps\.enabled_now\?\(/, /100\.times do\n\s+break unless steps\.shown\?\(/],
    };
    for (const [id, patterns] of Object.entries(expected)) {
      const { files } = testCaseFiles(defaultConfigFor(id, 'pom'), combo(id), [more], () => null);
      const test = files.find(f => /waits.?alerts|WaitsAlerts/i.test(f.path))!.content;
      for (const pattern of patterns)
        assert.match(test, pattern, `${id}: ${pattern}`);
      if (!/python|ruby/.test(id))
        assert.equal((test.match(/\{/g) ?? []).length, (test.match(/\}/g) ?? []).length, id);
    }
    // Selenium's StepsPage has a method for each.
    const helper = file(planWith('selenium-java', 'pom', [more]), 'src/test/java/com/example/pages/StepsPage.java')!;
    for (const method of ['waitUntilVisible', 'waitUntilClickable', 'waitUntilText', 'waitUntilUrl', 'waitUntilTitle', 'pause', 'goBack', 'goForward', 'reload', 'acceptAlert', 'dismissAlert',
      'switchToFrame', 'switchToPage', 'switchToNewTab', 'switchToFirstTab', 'runScript', 'screenshot', 'dragTo', 'isEnabledNow', 'isCheckedNow', 'currentUrl'])
      assert.match(helper, new RegExp(`public \\w+ ${method}\\(`), method);
  });

  it('sets Playwright alert handlers before the step that opens the alert', () => {
    const click = { action: 'click', target: '#a' } as const;
    const accept = { action: 'acceptAlert' } as const;
    const dismiss = { action: 'dismissAlert' } as const;
    assert.deepEqual(dialogsFirst([click, accept]), [accept, click]);
    // A second alert step is for a later alert.
    assert.deepEqual(dialogsFirst([click, accept, dismiss]), [accept, click, dismiss]);
    // An alert step first, or right after an If, stays where it is.
    assert.deepEqual(dialogsFirst([accept, click]), [accept, click]);
    const ifStep = { action: 'ifVisible', target: '#a' } as const;
    assert.deepEqual(dialogsFirst([ifStep, accept, { action: 'end' }]), [ifStep, accept, { action: 'end' }]);
    const rows = file(planWith('playwright-typescript', 'keyword-driven', [demo[4]]), 'test-cases/waits-alerts-frames-tabs-and-more-conditions.csv')!;
    assert.match(rows, /^acceptAlert,,Ann,.*\nrunScript,/m);
    assert.match(rows, /^note,,,"?TODO: Switch to the frame/m);
    assert.match(rows, /^dragTo,waits-alerts-frames-tabs-and-more-conditions\.username,waits-alerts-frames-tabs-and-more-conditions\.logIn,/m);
    const feature = file(planWith('playwright-typescript', 'bdd', [demo[4]]), 'features/waits-alerts-frames-tabs-and-more-conditions.feature')!;
    assert.match(feature, /I accept the next alert with "Ann"\n\s*(When|And) I run the script/);
    assert.match(feature, /I pause for 0\.2 seconds/);
  });

  it('keeps loop values and saved text out of the data file', () => {
    const plan = planWith('playwright-typescript', 'data-driven', [demo[3]]);
    const data = JSON.parse(file(plan, 'test-data/more-steps-checks-loops-and-conditions.json')!)[0];
    assert.ok(!Object.values(data).some(v => String(v).includes('${')));
  });

  it('every combo and pattern gets a test file for each test case', () => {
    for (const c of combos) {
      for (const p of c.patterns) {
        const plan = planWith(c.id, p.id);
        const names = plan.files.map(f => f.path).filter(f => /log.?in.?with|LogInWith/i.test(f));
        assert.ok(names.length >= 1, `${c.id} ${p.id}`);
      }
    }
  });

  it('turns targets into Selenium locators', () => {
    assert.deepEqual(seleniumLocator('testid:save'), { kind: 'css', value: '[data-testid="save"]' });
    assert.deepEqual(seleniumLocator('placeholder:Say "hi"'), { kind: 'css', value: '[placeholder="Say \\"hi\\""]' });
    assert.equal(seleniumLocator("text:it's \"x\"").value.includes(`concat('it', "'", 's "x"')`), true);
    assert.match(seleniumLocator('role:link:Home').value, /self::a\[@href\]/);
    assert.match(seleniumLocator('role:textbox:Email').value, /label\[normalize-space\(\)='Email'\]/);
  });

  it('says which files an opened project lacks', () => {
    const config = defaultConfigFor('selenium-python', 'pom');
    assert.deepEqual(missingSupport(config, () => null), ['pages/base_page.py', 'conftest.py']);
    assert.deepEqual(missingSupport(config, () => ''), []);
  });
});

describe('importing test cases', () => {
  it('reads CSV with quotes, new lines and semicolons', () => {
    assert.deepEqual(parseCsv('﻿a,b\r\n"x, ""y""","1\n2"\n\n'), [['a', 'b'], ['x, "y"', '1\n2']]);
    assert.deepEqual(parseCsv('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
    assert.deepEqual(parseCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  });

  it('understands written wait steps', () => {
    assert.deepEqual(parseStepText('Wait until the "Loading" spinner disappears'), { action: 'waitGone', target: 'text:"Loading" spinner' });
    assert.deepEqual(parseStepText('Wait for "Please wait" to disappear'), { action: 'waitGone', target: 'text:Please wait' });
    assert.deepEqual(parseStepText('3. Wait for the page to load.'), { action: 'waitLoad' });
    assert.deepEqual(parseStepText('Wait 5 seconds'), { action: 'waitSeconds', value: '5' });
    assert.deepEqual(parseStepText('Wait until the Save button is clickable'), { action: 'waitClickable', target: 'role:button:Save' });
    assert.deepEqual(parseStepText('Wait for the URL to contain /home'), { action: 'waitUrl', value: '/home' });
    assert.deepEqual(parseStepText('Wait until the page title is Home'), { action: 'waitTitle', value: 'Home' });
    assert.deepEqual(parseStepText('Refresh the page'), { action: 'reload' });
    assert.deepEqual(parseStepText('Accept the alert'), { action: 'acceptAlert' });
    assert.deepEqual(parseStepText('Switch to the new tab'), { action: 'switchTab' });
    assert.deepEqual(parseStepText('Take a screenshot named home'), { action: 'screenshot', value: 'home' });
  });

  it('understands written steps', () => {
    assert.deepEqual(parseStepText('1. Open https://example.com/login'), { action: 'open', value: 'https://example.com/login' });
    assert.deepEqual(parseStepText('Navigate to /login'), { action: 'open', value: '/login' });
    assert.deepEqual(parseStepText('Enter "demo" in the Username field'), { action: 'fill', target: 'label:Username', value: 'demo' });
    assert.deepEqual(parseStepText('Type demo123 into Password'), { action: 'fill', target: 'label:Password', value: 'demo123' });
    assert.deepEqual(parseStepText('Click the Log in button'), { action: 'click', target: 'role:button:Log in' });
    assert.deepEqual(parseStepText('Click on "Forgot password" link'), { action: 'click', target: 'role:link:Forgot password' });
    assert.deepEqual(parseStepText('Click Save'), { action: 'click', target: 'text:Save' });
    assert.deepEqual(parseStepText('Select "India" from the Country dropdown'), { action: 'select', target: 'label:Country', value: 'India' });
    assert.deepEqual(parseStepText('Tick the Remember me checkbox'), { action: 'check', target: 'label:Remember me' });
    assert.deepEqual(parseStepText('Press Enter'), { action: 'press', value: 'Enter' });
    assert.deepEqual(parseStepText('"You are logged in." message is displayed', true), { action: 'expectText', value: 'You are logged in.' });
    assert.deepEqual(parseStepText('User should see "Welcome"', true), { action: 'expectText', value: 'Welcome' });
    assert.deepEqual(parseStepText('URL contains /dashboard', true), { action: 'expectUrl', value: '/dashboard' });
    assert.deepEqual(parseStepText('Wait for the report to load'), { action: 'note', value: 'Wait for the report to load' });
    assert.deepEqual(parseStepText('The user is logged in', true), { action: 'note', value: 'Expected: The user is logged in' });
  });

  it('reads one row per test case', () => {
    const rows = parseCsv('ID,Title,Steps,Expected Result\nTC-1,Login works,"1. Open /login.html\n2. Enter demo in Username\n3. Click the Log in button","""You are logged in."" is shown"');
    assert.deepEqual(rowsToTestCases(rows), { errors: [], testCases: [{ title: 'Login works', steps: [
      { action: 'open', value: '/login.html' },
      { action: 'fill', target: 'label:Username', value: 'demo' },
      { action: 'click', target: 'role:button:Log in' },
      { action: 'expectText', value: 'You are logged in.' },
    ] }] });
  });

  it('reads one row per step, as test management tools export them', () => {
    const rows = parseCsv('Test Case,Step Action,Step Expected Result\nLogin,Open /login.html,\n,Click Save,"""Saved"" is displayed"\nLogout,Click Log out,');
    const { testCases } = rowsToTestCases(rows);
    assert.equal(testCases.length, 2);
    assert.deepEqual(testCases[0].steps.map(s => s.action), ['open', 'click', 'expectText']);
    assert.equal(testCases[1].title, 'Logout');
  });

  it('reads the step editor format', () => {
    const rows = parseCsv('title,action,target,value\nA,open,,login.html\nA,fill,label:User,demo\nA,verifyText,role:status,ok\nA,dance,x,y');
    assert.deepEqual(rowsToTestCases(rows).testCases[0].steps, [
      { action: 'open', value: 'login.html' },
      { action: 'fill', target: 'label:User', value: 'demo' },
      { action: 'expectText', target: 'role:status', value: 'ok' },
      { action: 'note', value: 'dance x y' },
    ]);
  });

  it('says which columns it needs', () => {
    assert.match(rowsToTestCases([['Foo', 'Steps'], ['a', 'b']]).errors[0], /No title column/);
    assert.match(rowsToTestCases([['Title', 'Foo'], ['a', 'b']]).errors[0], /No steps column/);
    assert.match(rowsToTestCases([['Title']]).errors[0], /header row/);
  });

  it('reads Excel files', async () => {
    const xml = (rows: string[][]) => `<?xml version="1.0"?><worksheet><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => v
      ? `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="s"><v>${shared.indexOf(v)}</v></c>` : '').join('')}</row>`).join('')}</sheetData></worksheet>`;
    const shared = ['Title', 'Steps', 'Login & out', 'Open /login.html\nClick the Log in button'];
    const sheet = xml([['Title', 'Steps'], ['Login & out', 'Open /login.html\nClick the Log in button']]);
    const strings = `<sst>${shared.map(s => `<si><t xml:space="preserve">${s.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`;
    const bytes = createZip([
      { path: '[Content_Types].xml', content: '<Types/>' },
      { path: 'xl/sharedStrings.xml', content: strings },
      { path: 'xl/worksheets/sheet1.xml', content: sheet },
    ]);
    const { testCases, errors } = await readTestCaseFile('cases.xlsx', bytes);
    assert.deepEqual(errors, []);
    assert.deepEqual(testCases, [{ title: 'Login & out', steps: [{ action: 'open', value: '/login.html' }, { action: 'click', target: 'role:button:Log in' }] }]);
    assert.match((await readTestCaseFile('old.xls', Buffer.from('ÐÏ'))).errors[0], /Old \.xls files/);
    assert.match((await readTestCaseFile('bad.xlsx', Buffer.from('PK not a zip'))).errors[0], /not an Excel/);
    assert.ok(deflateRawSync);
  });
});

function defaultConfigFor(id: string, pattern: string) {
  return validateConfig({ ...defaultConfig(combo(id)), pattern }).config!;
}
