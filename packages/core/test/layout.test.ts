import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig } from '../src/config.ts';
import { readOwnCsharpLayout, readOwnJavaLayout, readOwnNodeLayout, readOwnPythonLayout, readOwnRubyLayout } from '../src/layout.ts';
import { addTestCases, ownLayoutOf } from '../src/workspace.ts';

/** Writes files into a new folder and returns it. */
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-own-'));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

const combo = combos.find(c => c.id === 'selenium-java')!;
const config = { ...defaultConfig(combo), projectName: 'own' };
const testCases = [{ title: 'Log in as admin', steps: [
  { action: 'open', value: 'https://example.test/login' },
  { action: 'click', target: 'Login page > Login button' },
  { action: 'expectUrl', value: 'dashboard' }] }];
const library = { elements: [{ page: 'Login page', name: 'Login button', target: 'role:button:Login' }], methods: [] };

describe('projects of their own', () => {
  it('reads a TestNG project like OrangeHRM, and writes tests in its packages that extend its base test', () => {
    const dir = project({
      'pom.xml': '<project><dependencies><dependency><groupId>org.testng</groupId></dependency></dependencies></project>',
      'src/main/java/pages/LoginPage.java': 'package main.java.pages;\npublic class LoginPage {}\n',
      'src/main/java/pages/DashboardPage.java': 'package main.java.pages;\npublic class DashboardPage {}\n',
      'src/test/java/base/BaseTest.java': 'package test.java.base;\nimport org.openqa.selenium.WebDriver;\npublic class BaseTest {\n\tprotected WebDriver driver;\n}\n',
      'src/test/java/tests/LoginTest.java': 'package test.java.tests;\nimport org.testng.annotations.Test;\nimport test.java.base.BaseTest;\npublic class LoginTest extends BaseTest {\n  @Test public void a() {}\n}\n',
    });
    try {
      assert.deepEqual(readOwnJavaLayout(dir), {
        runner: 'testng', testsDir: 'src/test/java/tests', testsPackage: 'test.java.tests',
        pagesDir: 'src/main/java/pages', pagesPackage: 'main.java.pages',
        base: { name: 'BaseTest', package: 'test.java.base', driver: 'driver' },
      });
      assert.match(ownLayoutOf(dir, config)!.join('\n'), /extend BaseTest and use its driver \(driver\)/);
      const dry = addTestCases(dir, config, combo, testCases, true, library);
      assert.deepEqual(dry.files.map(f => f.path), ['src/main/java/pages/StepsPage.java', 'src/main/java/pages/Elements.java', 'src/test/java/tests/LogInAsAdminTest.java']);
      const test = dry.files.at(-1)!.content;
      assert.match(test, /^package test\.java\.tests;/);
      assert.match(test, /import static org\.testng\.Assert\.assertTrue;/);
      assert.match(test, /import main\.java\.pages\.Elements;\nimport main\.java\.pages\.StepsPage;/);
      assert.match(test, /import test\.java\.base\.BaseTest;/);
      assert.match(test, /public class LogInAsAdminTest extends BaseTest \{\n  @Test\(description = "Log in as admin"\)\n  public void logInAsAdmin\(\) \{\n    StepsPage steps = new StepsPage\(driver\);/);
      assert.match(test, /steps\.clickOn\(Elements\.LoginPage\.LOGIN_BUTTON\);/);
      const steps = dry.files[0].content;
      assert.match(steps, /^package main\.java\.pages;/);
      assert.ok(!/BasePage|Settings/.test(steps), 'StepsPage needs nothing of the tool');
      assert.match(dry.files[1].content, /^package main\.java\.pages;/);

      // Written, then a second test case goes next to it, and StepsPage is written again.
      addTestCases(dir, config, combo, testCases, false, library);
      assert.deepEqual(addTestCases(dir, config, combo, testCases, true, library).files.map(f => [f.path, f.merged]).at(-1), ['src/test/java/tests/LogInAsAdmin2Test.java', false]);
      // A StepsPage of the project's own is never written over.
      fs.writeFileSync(path.join(dir, 'src/main/java/pages/StepsPage.java'), 'package main.java.pages;\npublic class StepsPage {}\n');
      assert.throws(() => addTestCases(dir, config, combo, testCases, true, library), /StepsPage\.java is already in the project and is not from qa-initializr/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('opens a browser itself without a base test, and follows JUnit 5', () => {
    const dir = project({
      'src/test/java/com/acme/SearchTest.java': 'package com.acme;\nimport org.junit.jupiter.api.Test;\nclass SearchTest {\n  @Test void a() {}\n}\n',
    });
    try {
      const layout = readOwnJavaLayout(dir)!;
      assert.deepEqual([layout.runner, layout.base, layout.pagesDir, layout.pagesPackage], ['junit5', null, 'src/test/java/com/pages', 'com.pages']);
      const test = addTestCases(dir, config, combo, testCases, true, library).files.at(-1)!.content;
      assert.match(test, /import static org\.junit\.jupiter\.api\.Assertions\.assertTrue;/);
      assert.match(test, /@BeforeEach\n  void openBrowser\(\) \{\n    driver = new ChromeDriver\(\);/);
      assert.match(test, /@Test\n  @DisplayName\("Log in as admin"\)\n  void logInAsAdmin\(\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses a getter or a ThreadLocal when the base test keeps the driver to itself', () => {
    const base = (body: string) => project({
      'src/test/java/t/BaseTest.java': `package t;\nimport org.openqa.selenium.WebDriver;\npublic class BaseTest {\n${body}\n}\n`,
      'src/test/java/t/ATest.java': 'package t;\nimport org.testng.annotations.Test;\npublic class ATest extends BaseTest {\n  @Test public void a() {}\n}\n',
    });
    for (const [body, driver] of [
      ['  private WebDriver driver;\n  public WebDriver getDriver() { return driver; }', 'getDriver()'],
      ['  protected static ThreadLocal<WebDriver> driver = new ThreadLocal<>();', 'driver.get()'],
      ['  private WebDriver driver;', null],
    ] as const) {
      const dir = base(body);
      try {
        assert.equal(readOwnJavaLayout(dir)!.base?.driver ?? null, driver, body);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('says when the layout of a project of its own cannot be read, such as Java with no Java tests', () => {
    const dir = project({ 'tests/test_a.py': 'def test_a():\n    pass\n' });
    try {
      const java = combos.find(c => c.id === 'playwright-java')!;
      assert.deepEqual(ownLayoutOf(dir, { ...defaultConfig(java), projectName: 'p' }), []);
      assert.throws(() => addTestCases(dir, { ...defaultConfig(java), projectName: 'p' }, java, testCases, true, library), /BrowserFactory\.java/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Python projects of their own', () => {
  const pyCombo = combos.find(c => c.id === 'selenium-python')!;
  const pyConfig = { ...defaultConfig(pyCombo), projectName: 'own' };
  const conftest = 'import pytest\nfrom selenium import webdriver\n\n\n@pytest.fixture\ndef browser():\n    driver = webdriver.Chrome()\n    yield driver\n    driver.quit()\n';
  const dataCase = [{ ...testCases[0], steps: [...testCases[0].steps, { action: 'fill', target: 'label:Username', value: '${user}' }], data: { columns: ['user'], rows: [['admin'], ['guest']] } }];

  it('uses the driver fixture that the tests take, and the page folder they import from', () => {
    const dir = project({
      'conftest.py': conftest,
      'pages/login_page.py': 'class LoginPage:\n    pass\n',
      'tests/test_login.py': 'from pages.login_page import LoginPage\n\n\ndef test_login(browser):\n    LoginPage()\n',
    });
    assert.deepEqual(readOwnPythonLayout(dir), { testsDir: 'tests', pagesDir: 'pages', pagesModule: 'pages', style: { kind: 'fixture', fixture: 'browser' } });
    const result = addTestCases(dir, pyConfig, pyCombo, dataCase, false, library);
    assert.deepEqual(result.files.map(f => f.path), ['pages/steps_page.py', 'pages/elements.py', 'tests/test_log_in_as_admin_admin.py', 'tests/test_log_in_as_admin_guest.py']);
    const test = result.files[2].content;
    assert.match(test, /^def test_log_in_as_admin_admin\(browser\) -> None:$/m);
    assert.match(test, /steps = StepsPage\(browser\)/);
    assert.match(test, /^from pages import elements$/m);
    assert.match(fs.readFileSync(path.join(dir, 'pages/steps_page.py'), 'utf8'), /class StepsPage:/);
    assert.ok(ownLayoutOf(dir, pyConfig)!.some(line => line.includes('browser fixture')));
  });

  it('writes test classes with usefixtures, or with the base class, and self.driver', () => {
    const fixtures = project({
      'tests/conftest.py': 'import pytest\nfrom selenium import webdriver\n\n\n@pytest.fixture(scope="class")\ndef setup(request):\n    request.cls.driver = webdriver.Chrome()\n',
      'src/pageObjects/LoginPage.py': 'class LoginPage:\n    pass\n',
      'tests/test_login.py': 'import pytest\nfrom src.pageObjects.LoginPage import LoginPage\n\n\n@pytest.mark.usefixtures("setup")\nclass TestLogin:\n    def test_login(self):\n        self.driver.get("/")\n',
    });
    const test = addTestCases(fixtures, pyConfig, pyCombo, testCases, false, library).files.find(f => f.path.startsWith('tests/'))!.content;
    assert.match(test, /^@pytest\.mark\.usefixtures\("setup"\)\nclass TestLogInAsAdmin:$/m);
    assert.match(test, /steps = StepsPage\(self\.driver\)/);
    assert.match(test, /^from src\.pageObjects import elements$/m);

    const base = project({
      'utilities/base_class.py': 'import pytest\n\n\n@pytest.mark.usefixtures("setup")\nclass BaseClass:\n    pass\n',
      'conftest.py': 'import pytest\nfrom selenium import webdriver\n\n\n@pytest.fixture(scope="class")\ndef setup(request):\n    request.cls.driver = webdriver.Chrome()\n',
      'tests/test_home.py': 'from utilities.base_class import BaseClass\n\n\nclass TestHome(BaseClass):\n    def test_home(self):\n        self.driver.get("/")\n',
    });
    const baseTest = addTestCases(base, pyConfig, pyCombo, testCases, false, library).files.find(f => f.path.startsWith('tests/'))!.content;
    assert.match(baseTest, /^from utilities\.base_class import BaseClass$/m);
    assert.match(baseTest, /^class TestLogInAsAdmin\(BaseClass\):$/m);
  });

  it('opens Chrome in each test when no fixture is found, and leaves files of the project alone', () => {
    const dir = project({ 'tests/test_a.py': 'def test_a():\n    assert True\n', 'pages/steps_page.py': '# mine\n' });
    assert.throws(() => addTestCases(dir, pyConfig, pyCombo, testCases, false, library), /steps_page\.py is already in the project/);
    fs.rmSync(path.join(dir, 'pages/steps_page.py'));
    const result = addTestCases(dir, pyConfig, pyCombo, testCases, false, library);
    assert.match(result.files.find(f => f.path.startsWith('tests/test_log'))!.content, /def driver\(\):\n    browser = webdriver\.Chrome\(\)/);
    assert.ok(result.notes.some(note => note.includes('opens Chrome itself')));
  });
});

describe('C#, JavaScript, TypeScript and Ruby projects of their own', () => {
  const config = (id: string) => ({ ...defaultConfig(combos.find(c => c.id === id)!), projectName: 'own' });
  const comboOf = (id: string) => combos.find(c => c.id === id)!;

  it('C#: extends the base class with its driver, in the namespaces of the project', () => {
    const dir = project({
      'Base/BaseTest.cs': 'namespace Shop.Tests.Base;\npublic abstract class BaseTest\n{\n    protected IWebDriver Driver { get; private set; } = null!;\n}\n',
      'Pages/LoginPage.cs': 'namespace Shop.Tests.Pages;\npublic class LoginPage\n{\n}\n',
      'Tests/LoginTests.cs': 'using NUnit.Framework;\nusing Shop.Tests.Base;\nnamespace Shop.Tests.Tests;\n[TestFixture]\n[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]\npublic class LoginTests(string browser) : BaseTest(browser)\n{\n    [Test]\n    public void Opens() { }\n}\n',
    });
    assert.deepEqual(readOwnCsharpLayout(dir), {
      testsDir: 'Tests', testsNamespace: 'Shop.Tests.Tests', pagesDir: 'Pages', pagesNamespace: 'Shop.Tests.Pages', runner: 'nunit',
      base: { name: 'BaseTest', namespace: 'Shop.Tests.Base', driver: 'Driver' },
      attributes: ['[TestFixture]', '[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]'],
      ctor: { params: 'string browser', baseArgs: 'browser', primary: true },
    });
    const result = addTestCases(dir, config('selenium-csharp'), comboOf('selenium-csharp'), testCases, false, library);
    const test = result.files.find(f => f.path.startsWith('Tests/'))!.content;
    assert.match(test, /^public class LogInAsAdminTests\(string browser\) : BaseTest\(browser\)$/m);
    assert.match(test, /var steps = new StepsPage\(Driver\);/);
    assert.match(test, /^using Shop\.Tests\.Pages;$/m);
    assert.match(result.files.find(f => f.path === 'Pages/StepsPage.cs')!.content, /^namespace Shop\.Tests\.Pages\n\{/m);
  });

  it('C#: with xUnit and no base class, each test class opens Chrome itself and checks with Assert.True', () => {
    const dir = project({ 'LoginTests.cs': 'using Xunit;\nnamespace Shop;\npublic class LoginTests\n{\n    [Fact]\n    public void Opens() { }\n}\n' });
    const test = addTestCases(dir, config('selenium-csharp'), comboOf('selenium-csharp'), testCases, false, library).files.find(f => f.path.endsWith('LogInAsAdminTests.cs'))!.content;
    assert.match(test, /public class LogInAsAdminTests : IDisposable/);
    assert.match(test, /new ChromeDriver\(\)/);
    assert.match(test, /\[Fact\(DisplayName = "Log in as admin"\)\]/);
    assert.match(test, /Assert\.True\(steps\.UrlContains\("dashboard"\)\);/);
  });

  it('JavaScript: ES modules with .js imports, and a driver helper the tests call', () => {
    const dir = project({
      'package.json': '{ "type": "module" }',
      'support/driver.js': 'export async function getDriver() {}\n',
      'test/login.spec.js': "import { getDriver } from '../support/driver.js';\nimport { By } from 'selenium-webdriver';\nit('opens', async () => { const driver = await getDriver(); });\n",
    });
    assert.deepEqual(readOwnNodeLayout(dir, 'javascript'), { testsDir: 'test', pagesDir: 'pages', suffix: '.spec.js', esm: true, jsExtension: true, driver: { name: 'getDriver', module: 'support/driver' } });
    const result = addTestCases(dir, config('selenium-javascript'), comboOf('selenium-javascript'), testCases, false, library);
    const test = result.files.find(f => f.path.startsWith('test/'))!.content;
    assert.match(test, /^import \{ getDriver \} from '\.\.\/support\/driver\.js';$/m);
    assert.match(test, /^import \{ StepsPage \} from '\.\.\/pages\/StepsPage\.js';$/m);
    assert.match(test, /driver = await getDriver\(\);/);
    const steps = result.files.find(f => f.path === 'pages/StepsPage.js')!.content;
    assert.match(steps, /^import \{ Key, until \} from 'selenium-webdriver';$/m);
    assert.match(steps, /^export \{ StepsPage \};$/m);
    assert.doesNotMatch(result.files.map(f => f.content).join('\n'), /require\(|module\.exports/);
  });

  it('TypeScript: tests next to the project\'s, with a Builder when there is no driver helper', () => {
    const dir = project({ 'e2e/home.test.ts': "import { Builder } from 'selenium-webdriver';\nit('opens', async () => { const driver = await new Builder().build(); });\n" });
    const test = addTestCases(dir, config('selenium-typescript'), comboOf('selenium-typescript'), testCases, false, library).files.find(f => f.path.startsWith('e2e/log'))!;
    assert.equal(test.path, 'e2e/log-in-as-admin.test.ts');
    assert.match(test.content, /import \{ Builder, (By, )?type WebDriver \} from 'selenium-webdriver';/);
    assert.match(test.content, /driver = await new Builder\(\)\.forBrowser\('chrome'\)\.build\(\);/);
  });

  it('Ruby: uses the driver that spec_helper sets up, else opens Chrome in the spec', () => {
    const helper = project({
      'spec/spec_helper.rb': "RSpec.configure { |c| c.before { @driver = Selenium::WebDriver.for(:chrome) } }\n",
      'spec/login_spec.rb': "require 'spec_helper'\nRSpec.describe 'login' do\n  it 'opens' do\n    @driver.navigate.to('/')\n  end\nend\n",
    });
    assert.deepEqual(readOwnRubyLayout(helper), { specDir: 'spec', pagesDir: 'pages', driver: '@driver', requires: ["require 'spec_helper'"] });
    const spec = addTestCases(helper, config('selenium-ruby'), comboOf('selenium-ruby'), testCases, false, library).files.find(f => f.path.startsWith('spec/log'))!.content;
    assert.match(spec, /let\(:steps\) \{ StepsPage\.new\(@driver\) \}/);
    assert.match(spec, /^require_relative '\.\.\/pages\/steps_page'$/m);

    // A driver that only one spec has is not one a new spec can use.
    const alone = project({ 'spec/login_spec.rb': "RSpec.describe 'login' do\n  let(:driver) { Selenium::WebDriver.for(:chrome) }\n  it('opens') { driver.navigate.to('/') }\nend\n" });
    assert.equal(readOwnRubyLayout(alone)!.driver, null);
    assert.match(addTestCases(alone, config('selenium-ruby'), comboOf('selenium-ruby'), testCases, false, library).files.find(f => f.path.startsWith('spec/log'))!.content, /let\(:driver\) \{ Selenium::WebDriver\.for\(:chrome\) \}/);
  });
});

describe('Playwright projects of their own', () => {
  const config = (id: string) => ({ ...defaultConfig(combos.find(c => c.id === id)!), projectName: 'own' });
  const comboOf = (id: string) => combos.find(c => c.id === id)!;
  const add = (dir: string, id: string) => addTestCases(dir, config(id), comboOf(id), testCases, false, library);

  it('TypeScript: tests go to the testDir of playwright.config, and use the project\'s own test with its fixtures', () => {
    const dir = project({
      'playwright.config.ts': "export default defineConfig({ testDir: './e2e' });\n",
      'e2e/fixtures.ts': "export const test = base.extend({});\n",
      'e2e/specs/home.test.ts': "import { test, expect } from '../fixtures';\ntest('opens', async ({ page }) => {});\n",
    });
    assert.match(ownLayoutOf(dir, config('playwright-typescript'))!.join('\n'), /Tests go to e2e\/specs as \*\.test\.ts\.\nThey use your test from e2e\/fixtures/);
    const files = add(dir, 'playwright-typescript').files;
    const test = files.find(f => f.path.startsWith('e2e/specs/log'))!;
    assert.equal(test.path, 'e2e/specs/log-in-as-admin.test.ts');
    assert.match(test.content, /^import \{ test, expect \} from '\.\.\/fixtures';$/m);
    assert.match(test.content, /^import \{ elements \} from '\.\.\/pages\/Elements';$/m);
    assert.ok(files.some(f => f.path === 'e2e/pages/Elements.ts'));
  });

  it('a project that this tool made keeps its tests and pages folders', () => {
    const dir = project({
      'playwright.config.ts': "export default defineConfig({ testDir: './tests' });\n",
      'tests/home.spec.ts': "import { test, expect } from '@playwright/test';\ntest('opens', async ({ page }) => {});\n",
    });
    assert.equal(ownLayoutOf(dir, config('playwright-typescript')), null);
    assert.ok(add(dir, 'playwright-typescript').files.some(f => f.path === 'tests/log-in-as-admin.spec.ts'));
  });

  it('JavaScript ES modules: import, with .js on the files of the project', () => {
    const dir = project({
      'package.json': '{ "type": "module" }',
      'playwright.config.js': "export default defineConfig({ testDir: 'specs' });\n",
      'specs/home.spec.js': "import { test } from '@playwright/test';\ntest('opens', async ({ page }) => {});\n",
    });
    const test = add(dir, 'playwright-javascript').files.find(f => f.path === 'specs/log-in-as-admin.spec.js')!.content;
    assert.match(test, /^import \{ test, expect \} from '@playwright\/test';$/m);
    assert.match(test, /^import \{ elements \} from '\.\.\/pages\/Elements\.js';$/m);
    assert.doesNotMatch(test, /require\(/);
  });

  it('Python: tests and pages go to the project\'s packages', () => {
    const dir = project({
      'ui/pages/home_page.py': 'class HomePage:\n    pass\n',
      'ui/tests/test_home.py': 'from ui.pages.home_page import HomePage\n\n\ndef test_home(page):\n    HomePage()\n',
    });
    const files = add(dir, 'playwright-python').files;
    assert.match(files.find(f => f.path === 'ui/tests/test_log_in_as_admin.py')!.content, /^from ui\.pages import elements$/m);
    assert.ok(files.some(f => f.path === 'ui/pages/elements.py'));
  });

  it('Java with JUnit 5: tests in the project\'s packages, that start Playwright themselves', () => {
    const dir = project({
      'src/test/java/com/acme/pages/LoginPage.java': 'package com.acme.pages;\n\npublic class LoginPage {\n}\n',
      'src/test/java/com/acme/tests/LoginTest.java': 'package com.acme.tests;\n\nimport org.junit.jupiter.api.Test;\n\nclass LoginTest {\n  @Test\n  void opens() {\n  }\n}\n',
    });
    const test = add(dir, 'playwright-java').files.find(f => f.path === 'src/test/java/com/acme/tests/LogInAsAdminTest.java')!.content;
    assert.match(test, /^package com\.acme\.tests;$/m);
    assert.match(test, /^import com\.acme\.pages\.Elements;$/m);
    assert.match(test, /^  @Test\n  void logInAsAdmin\(\) \{$/m);
    assert.match(test, /browser = playwright\.chromium\(\)\.launch\(\);/);
    assert.doesNotMatch(test, /BrowserFactory|Settings|com\.example|ParameterizedTest/);
  });

  it('C#: NUnit tests that start Playwright themselves; other runners are refused', () => {
    const nunit = project({ 'Tests/LoginTests.cs': 'using NUnit.Framework;\nnamespace Shop.Tests;\npublic class LoginTests\n{\n    [Test]\n    public void Opens() { }\n}\n' });
    const test = add(nunit, 'playwright-csharp').files.find(f => f.path === 'Tests/LogInAsAdminTests.cs')!.content;
    assert.match(test, /^namespace Shop\.Tests;$/m);
    assert.match(test, /^public class LogInAsAdminTests$/m);
    assert.match(test, /_playwright = await Microsoft\.Playwright\.Playwright\.CreateAsync\(\);/);
    assert.doesNotMatch(test, /BrowserFactory|Settings\.|QaTests/);

    const xunit = project({ 'LoginTests.cs': 'using Xunit;\nnamespace Shop;\npublic class LoginTests\n{\n    [Fact]\n    public void Opens() { }\n}\n' });
    assert.throws(() => add(xunit, 'playwright-csharp'), /xUnit\. Playwright tests can be added to C# projects with NUnit/);
  });
});
