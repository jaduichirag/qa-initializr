import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { nodeScreenshots } from './failureScreenshots.ts';
import { seleniumNodePattern } from './patternsSeleniumNode.ts';
import { azurePipeline, baseUrlNote, fileCollector, layoutFromFiles, samplesOn, yourAppUrl, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';
import { applyOptions } from './options.ts';
import { applyPipelines } from './pipelines.ts';

function npmPackageName(projectName: string): string {
  return projectName.toLowerCase().replace(/^[._]+/, '') || 'tests';
}

export function seleniumNodeFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  const { files, add, finish } = fileCollector(config);

  const devDependencies: Record<string, string> = {};
  for (const name of Object.keys(config.packages).sort())
    devDependencies[name] = config.packages[name];
  add('package.json', JSON.stringify({
    name: npmPackageName(config.projectName),
    version: '1.0.0',
    private: true,
    scripts: {
      // BDD projects run the feature files with Cucumber; the others run tests/ with Mocha.
      test: config.pattern === 'bdd' ? 'cucumber-js' : 'mocha',
      ...(ts ? { typecheck: 'tsc --noEmit' } : {}),
    },
    devDependencies,
  }, null, 2) + '\n');

  add('.mocharc.cjs', `// Settings for Mocha. See https://mochajs.org/#configuring-mocha-nodejs
module.exports = {
  spec: 'tests/**/*.spec.${ext}',
${ts ? `  extension: ['ts'],\n  // Runs the TypeScript tests without a build step.\n  'node-option': ['import=tsx'],\n` : ''}  // Saves a screenshot when a test fails.
  require: ['./support/failureScreenshots.${ext}'],
  // Browsers take a few seconds to start.
  timeout: 60000,
${has(config, 'retries') ? '  // Retry a failed test twice in CI.\n  retries: process.env.CI ? 2 : 0,\n' : ''}};
`);

  if (ts) {
    add('tsconfig.json', JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node', 'mocha'],
      },
      include: ['**/*.ts'],
      exclude: ['node_modules'],
    }, null, 2) + '\n');
  }

  const dotenv = has(config, 'dotenv');
  add(`support/failureScreenshots.${ext}`, nodeScreenshots(ts));
  if (ts) {
    add('support/settings.ts', `import path from 'node:path';
import { pathToFileURL } from 'node:url';
${dotenv ? "import * as dotenv from 'dotenv';\n\ndotenv.config({ quiet: true });\n" : ''}
/** Each test runs once in each of these browsers. */
export const BROWSERS = [${config.browsers.map(b => `'${b}'`).join(', ')}];

function get(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() ? value : undefined;
}

${samplesOn(config) ? `/** The app under test. Set BASE_URL to test your own app; without it, the demo page in demo-site/ opens. */
export function baseUrl(): string {
  return get('BASE_URL') ?? pathToFileURL(path.join(__dirname, '..', 'demo-site') + path.sep).href;
}` : `/** The app under test. Set BASE_URL to the address of your app. */
export function baseUrl(): string {
  return get('BASE_URL') ?? '${yourAppUrl}';
}`}

/** The browser is hidden in CI. Set HEADLESS=true or false to choose. */
export function headless(): boolean {
  const value = get('HEADLESS');
  return value ? value.toLowerCase() === 'true' : !!get('CI');
}
`);
    add('support/driverFactory.ts', `import { Browser, Builder, type WebDriver } from 'selenium-webdriver';
import * as chrome from 'selenium-webdriver/chrome';
import * as edge from 'selenium-webdriver/edge';
import * as firefox from 'selenium-webdriver/firefox';
import { screenshotOnFailure } from './failureScreenshots';
import { headless } from './settings';

/** Creates a browser. Selenium Manager downloads the right driver, so no driver setup is needed. */
export async function createDriver(name: string): Promise<WebDriver> {
  return screenshotOnFailure(await start(name));
}

async function start(name: string): Promise<WebDriver> {
  const hide = headless();
  switch (name) {
    case 'chrome': {
      const options = new chrome.Options();
      if (hide)
        options.addArguments('--headless=new');
      return new Builder().forBrowser(Browser.CHROME).setChromeOptions(options).build();
    }
    case 'firefox': {
      const options = new firefox.Options();
      if (hide)
        options.addArguments('-headless');
      return new Builder().forBrowser(Browser.FIREFOX).setFirefoxOptions(options).build();
    }
    case 'edge': {
      const options = new edge.Options();
      if (hide)
        options.addArguments('--headless=new');
      return new Builder().forBrowser(Browser.EDGE).setEdgeOptions(options).build();
    }
    default:
      throw new Error(\`Unknown browser: \${name}\`);
  }
}
`);
    add('pages/BasePage.ts', `import { until, type Locator, type WebDriver, type WebElement } from 'selenium-webdriver';
import { baseUrl } from '../support/settings';

/** Code that every page object shares. */
export class BasePage {
  protected readonly driver: WebDriver;
  protected readonly timeout = 10_000;

  constructor(driver: WebDriver) {
    this.driver = driver;
  }

  /** Opens a path relative to the base URL. */
  protected async open(path: string) {
    await this.driver.get(new URL(path, baseUrl()).href);
  }

  protected async find(locator: Locator): Promise<WebElement> {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
    return element;
  }

  protected async type(locator: Locator, text: string) {
    const element = await this.find(locator);
    await element.clear();
    await element.sendKeys(text);
  }

  protected async click(locator: Locator) {
    await (await this.find(locator)).click();
  }

  protected async waitForText(locator: Locator, text: string): Promise<boolean> {
    const element = await this.find(locator);
    await this.driver.wait(until.elementTextContains(element, text), this.timeout);
    return true;
  }
}
`);
    add('pages/LoginPage.ts', `import { By } from 'selenium-webdriver';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  private readonly username = By.id('username');
  private readonly password = By.id('password');
  private readonly submit = By.css('button[type=submit]');
  private readonly message = By.id('message');

  async goto() {
    await this.open('login.html');
  }

  async login(username: string, password: string) {
    await this.type(this.username, username);
    await this.type(this.password, password);
    await this.click(this.submit);
  }

  async messageIs(text: string): Promise<boolean> {
    return await this.waitForText(this.message, text);
  }
}
`);
  } else {
    add('support/settings.js', `const path = require('node:path');
const { pathToFileURL } = require('node:url');
${dotenv ? "\nrequire('dotenv').config({ quiet: true });\n" : ''}
/** Each test runs once in each of these browsers. */
const BROWSERS = [${config.browsers.map(b => `'${b}'`).join(', ')}];

/** @param {string} name */
function get(name) {
  const value = process.env[name];
  return value && value.trim() ? value : undefined;
}

${samplesOn(config) ? `/** The app under test. Set BASE_URL to test your own app; without it, the demo page in demo-site/ opens. */
function baseUrl() {
  return get('BASE_URL') ?? pathToFileURL(path.join(__dirname, '..', 'demo-site') + path.sep).href;
}` : `/** The app under test. Set BASE_URL to the address of your app. */
function baseUrl() {
  return get('BASE_URL') ?? '${yourAppUrl}';
}`}

/** The browser is hidden in CI. Set HEADLESS=true or false to choose. */
function headless() {
  const value = get('HEADLESS');
  return value ? value.toLowerCase() === 'true' : !!get('CI');
}

module.exports = { BROWSERS, baseUrl, headless };
`);
    add('support/driverFactory.js', `const { Browser, Builder } = require('selenium-webdriver');
const chrome = require('selenium-webdriver/chrome');
const edge = require('selenium-webdriver/edge');
const firefox = require('selenium-webdriver/firefox');
const { screenshotOnFailure } = require('./failureScreenshots');
const { headless } = require('./settings');

/**
 * Creates a browser. Selenium Manager downloads the right driver, so no driver setup is needed.
 * @param {string} name
 * @returns {Promise<import('selenium-webdriver').WebDriver>}
 */
async function createDriver(name) {
  return screenshotOnFailure(await start(name));
}

/** @param {string} name */
async function start(name) {
  const hide = headless();
  switch (name) {
    case 'chrome': {
      const options = new chrome.Options();
      if (hide)
        options.addArguments('--headless=new');
      return new Builder().forBrowser(Browser.CHROME).setChromeOptions(options).build();
    }
    case 'firefox': {
      const options = new firefox.Options();
      if (hide)
        options.addArguments('-headless');
      return new Builder().forBrowser(Browser.FIREFOX).setFirefoxOptions(options).build();
    }
    case 'edge': {
      const options = new edge.Options();
      if (hide)
        options.addArguments('--headless=new');
      return new Builder().forBrowser(Browser.EDGE).setEdgeOptions(options).build();
    }
    default:
      throw new Error(\`Unknown browser: \${name}\`);
  }
}

module.exports = { createDriver };
`);
    add('pages/BasePage.js', `const { until } = require('selenium-webdriver');
const { baseUrl } = require('../support/settings');

/** Code that every page object shares. */
class BasePage {
  /** @param {import('selenium-webdriver').WebDriver} driver */
  constructor(driver) {
    this.driver = driver;
    this.timeout = 10000;
  }

  /** Opens a path relative to the base URL. */
  async open(path) {
    await this.driver.get(new URL(path, baseUrl()).href);
  }

  async find(locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
    return element;
  }

  async type(locator, text) {
    const element = await this.find(locator);
    await element.clear();
    await element.sendKeys(text);
  }

  async click(locator) {
    await (await this.find(locator)).click();
  }

  async waitForText(locator, text) {
    const element = await this.find(locator);
    await this.driver.wait(until.elementTextContains(element, text), this.timeout);
    return true;
  }
}

module.exports = { BasePage };
`);
    add('pages/LoginPage.js', `const { By } = require('selenium-webdriver');
const { BasePage } = require('./BasePage');

class LoginPage extends BasePage {
  username = By.id('username');
  password = By.id('password');
  submit = By.css('button[type=submit]');
  message = By.id('message');

  async goto() {
    await this.open('login.html');
  }

  /**
   * @param {string} username
   * @param {string} password
   */
  async login(username, password) {
    await this.type(this.username, username);
    await this.type(this.password, password);
    await this.click(this.submit);
  }

  /** @param {string} text */
  async messageIs(text) {
    return await this.waitForText(this.message, text);
  }
}

module.exports = { LoginPage };
`);
  }

  const imports = ts
    ? `import assert from 'node:assert/strict';
import type { WebDriver } from 'selenium-webdriver';
import { LoginPage } from '../pages/LoginPage';
import { createDriver } from '../support/driverFactory';
import { BROWSERS } from '../support/settings';`
    : `const assert = require('node:assert/strict');
const { LoginPage } = require('../pages/LoginPage');
const { createDriver } = require('../support/driverFactory');
const { BROWSERS } = require('../support/settings');`;
  if (config.pattern === 'pom') add(`tests/login.spec.${ext}`, `${imports}

for (const browser of BROWSERS) {
  describe(\`login (\${browser})\`, () => {
    let driver${ts ? ': WebDriver | undefined' : ''};
    let loginPage${ts ? ': LoginPage' : ''};

    beforeEach(async () => {
      driver = await createDriver(browser);
      loginPage = new LoginPage(driver);
      await loginPage.goto();
    });

    afterEach(async () => {
      await driver?.quit();
    });

    it('logs in with the right password', async () => {
      await loginPage.login('${demoUser}', '${demoPassword}');
      assert.ok(await loginPage.messageIs('${successText}'));
    });

    it('shows an error for a wrong password', async () => {
      await loginPage.login('${demoUser}', 'wrong-password');
      assert.ok(await loginPage.messageIs('${errorText}'));
    });
  });
}
`);

  const pattern = seleniumNodePattern(config);
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);
  add('demo-site/login.html', demoLoginPage());
  if (dotenv)
    add('.env.example', envExample(config));
  add('.gitignore', `node_modules/
test-results/
.env
`);
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: npm test
`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
  - script: npm install
    displayName: Install packages
  - script: npm test
    displayName: Run tests
`));
  }
  applyOptions(config, files);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: ['npm install'],
    test: 'npm test\n# Set HEADLESS=true to hide the browser.',
    layout: layoutFromFiles(files.map(f => f.path)),
    baseUrlNote: baseUrlNote(config, 'LoginPage.goto()'),
    ...(pattern.readme ? { pattern: pattern.readme } : {}),
  }));
  return files;
}
