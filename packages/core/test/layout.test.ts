import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig } from '../src/config.ts';
import { readOwnJavaLayout, readOwnPythonLayout } from '../src/layout.ts';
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

  it('says when a project of its own is not Selenium Java yet', () => {
    const dir = project({ 'tests/test_a.py': 'def test_a():\n    pass\n' });
    try {
      const python = combos.find(c => c.id === 'selenium-csharp')!;
      assert.deepEqual(ownLayoutOf(dir, { ...defaultConfig(python), projectName: 'p' }), []);
      assert.throws(() => addTestCases(dir, { ...defaultConfig(python), projectName: 'p' }, python, testCases, true, library), /BasePage\.cs/);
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
