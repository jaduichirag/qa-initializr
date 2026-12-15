import type { PatternId } from '../types.ts';
import { demoPassword, demoUser, errorText, successText } from './common.ts';

/** The files of one design pattern for Playwright Test in TypeScript or JavaScript. */
export interface PatternFiles {
  files: Record<string, string>;
  /** Text for the project README that explains how to add tests in this pattern. */
  readme: string;
}

const loginCases = [
  { case: 'valid user logs in', username: demoUser, password: demoPassword, expected: successText },
  { case: 'wrong password is rejected', username: demoUser, password: 'wrong-password', expected: errorText },
  { case: 'unknown user is rejected', username: 'nobody', password: demoPassword, expected: errorText },
];

function csv(rows: Array<Record<string, string>>): string {
  const columns = Object.keys(rows[0]);
  const cell = (value: string) => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return [columns.join(','), ...rows.map(row => columns.map(c => cell(row[c] ?? '')).join(','))].join('\n') + '\n';
}

// ---------- Page objects, shared by POM, data-driven, hybrid and BDD ----------

function pageObjects(ts: boolean, samples = true): Record<string, string> {
  const all = pageObjectFiles(ts);
  return samples ? all : Object.fromEntries(Object.entries(all).filter(([path]) => path.includes('BasePage')));
}

function pageObjectFiles(ts: boolean): Record<string, string> {
  if (ts) {
    return {
      'pages/BasePage.ts': `import type { Page } from '@playwright/test';

/** Code that every page object shares. */
export class BasePage {
  protected readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** Opens a path relative to baseURL from playwright.config.ts. */
  async open(path: string) {
    await this.page.goto(path);
  }
}
`,
      'pages/LoginPage.ts': `import type { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  readonly username: Locator;
  readonly password: Locator;
  readonly submit: Locator;
  readonly message: Locator;

  constructor(page: Page) {
    super(page);
    this.username = page.getByLabel('Username');
    this.password = page.getByLabel('Password');
    this.submit = page.getByRole('button', { name: 'Log in' });
    this.message = page.getByRole('status');
  }

  async goto() {
    await this.open('login.html');
  }

  async login(username: string, password: string) {
    await this.username.fill(username);
    await this.password.fill(password);
    await this.submit.click();
  }
}
`,
    };
  }
  return {
    'pages/BasePage.js': `/** Code that every page object shares. */
class BasePage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
  }

  /**
   * Opens a path relative to baseURL from playwright.config.js.
   * @param {string} path
   */
  async open(path) {
    await this.page.goto(path);
  }
}

module.exports = { BasePage };
`,
    'pages/LoginPage.js': `const { BasePage } = require('./BasePage');

class LoginPage extends BasePage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    super(page);
    this.username = page.getByLabel('Username');
    this.password = page.getByLabel('Password');
    this.submit = page.getByRole('button', { name: 'Log in' });
    this.message = page.getByRole('status');
  }

  async goto() {
    await this.open('login.html');
  }

  /**
   * @param {string} username
   * @param {string} password
   */
  async login(username, password) {
    await this.username.fill(username);
    await this.password.fill(password);
    await this.submit.click();
  }
}

module.exports = { LoginPage };
`,
  };
}

function pageFixtures(ts: boolean, bdd: boolean, samples = true): Record<string, string> {
  const source = bdd ? 'playwright-bdd' : '@playwright/test';
  if (!samples) {
    const bddLines = bdd ? '\n/** Use these in steps/ to write step definitions. */\n' : '';
    return ts ? {
      'fixtures/pages.ts': `import { ${bdd ? 'createBdd, ' : ''}test as base } from '${source}';

/**
 * Add your page objects here, and each ${bdd ? 'step' : 'test'} gets them ready to use. For example:
 *   export const test = base.extend<{ homePage: HomePage }>({
 *     homePage: async ({ page }, use) => { await use(new HomePage(page)); },
 *   });
 */
export const test = base.extend({});
${bdd ? `${bddLines}export const { Given, When, Then } = createBdd(test);\n` : `\nexport { expect } from '@playwright/test';\n`}`,
    } : {
      'fixtures/pages.js': `const base = require('${source}');

/**
 * Add your page objects here, and each ${bdd ? 'step' : 'test'} gets them ready to use. For example:
 *   const test = base.test.extend({
 *     homePage: async ({ page }, use) => { await use(new HomePage(page)); },
 *   });
 */
const test = base.test.extend({});
${bdd ? `${bddLines}const { Given, When, Then } = base.createBdd(test);\n\nmodule.exports = { test, Given, When, Then };\n` : `\nmodule.exports = { test, expect: require('@playwright/test').expect };\n`}`,
    };
  }
  if (ts) {
    return {
      'fixtures/pages.ts': `import { ${bdd ? 'createBdd, ' : ''}test as base } from '${source}';
import { LoginPage } from '../pages/LoginPage';

/** Gives each ${bdd ? 'step' : 'test'} ready page objects, for example: async ({ loginPage }) => {}. */
export const test = base.extend<{ loginPage: LoginPage }>({
  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },
});
${bdd ? `
/** Use these in steps/ to write step definitions. */
export const { Given, When, Then } = createBdd(test);
` : `
export { expect } from '@playwright/test';
`}`,
    };
  }
  return {
    'fixtures/pages.js': `const base = require('${source}');
const { LoginPage } = require('../pages/LoginPage');

/**
 * Gives each ${bdd ? 'step' : 'test'} ready page objects, for example: async ({ loginPage }) => {}.
 * @type {import('@playwright/test').TestType<import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & { loginPage: LoginPage }, import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions>}
 */
const test = base.test.extend({
  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },
});
${bdd ? `
/** Use these in steps/ to write step definitions. */
const { Given, When, Then } = base.createBdd(test);

module.exports = { test, Given, When, Then };
` : `
module.exports = { test, expect: require('@playwright/test').expect };
`}`,
  };
}

// ---------- Test data, shared by data-driven and hybrid ----------

export function dataReader(ts: boolean): Record<string, string> {
  if (ts) {
    return {
      'utils/dataReader.ts': `import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';

const dataDir = path.join(__dirname, '..', 'test-data');

/** Reads a JSON file from test-data/. */
export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')) as T;
}

/** Reads a CSV file, by default from test-data/. The first row has the column names. */
export function readCsv<T = Record<string, string>>(file: string, dir = dataDir): T[] {
  return parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true }) as T[];
}
`,
    };
  }
  return {
    'utils/dataReader.js': `const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');

const dataDir = path.join(__dirname, '..', 'test-data');

/**
 * Reads a JSON file from test-data/.
 * @param {string} file
 */
function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
}

/**
 * Reads a CSV file, by default from test-data/. The first row has the column names.
 * @param {string} file
 * @returns {Array<Record<string, string>>}
 */
function readCsv(file, dir = dataDir) {
  return parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true });
}

module.exports = { readJson, readCsv };
`,
  };
}

// ---------- The patterns ----------

function pom(ts: boolean, samples: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  if (!samples)
    return { files: { ...pageObjects(ts, false), ...pageFixtures(ts, false, false), 'tests/.gitkeep': '' }, readme: pomReadme(ext) };
  const imports = ts ? `import { test, expect } from '../fixtures/pages';` : `const { test, expect } = require('../fixtures/pages');`;
  return {
    files: {
      ...pageObjects(ts),
      ...pageFixtures(ts, false),
      [`tests/login.spec.${ext}`]: `${imports}

test.describe('login', () => {
  test.beforeEach(async ({ loginPage }) => {
    await loginPage.goto();
  });

  test('logs in with the right password', async ({ loginPage }) => {
    await loginPage.login('${demoUser}', '${demoPassword}');
    await expect(loginPage.message).toHaveText('${successText}');
  });

  test('shows an error for a wrong password', async ({ loginPage }) => {
    await loginPage.login('${demoUser}', 'wrong-password');
    await expect(loginPage.message).toHaveText('${errorText}');
  });
});
`,
    },
    readme: pomReadme(ext),
  };
}

function pomReadme(ext: string): string {
  return `## Page Object Model

Each page of the app is a class in \`pages/\` with its locators and actions. Tests in \`tests/\` use these classes, so a changed locator is fixed in one place.

To add a page: create \`pages/MyPage.${ext}\` that extends \`BasePage\`, then add it as a fixture in \`fixtures/pages.${ext}\`.
`;
}

function dataDriven(ts: boolean, samples: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const readme = `## Data-driven

Test logic goes in \`tests/\`, and test data in \`test-data/\` as JSON or CSV files. A test loops over the rows of a data file, so it runs once for each row:

\`\`\`${ext}
for (const data of readCsv('login.csv'))
  test(data.case, async ({ page }) => { /* use data.username ... */ });
\`\`\`

To add a test case, add a row to a data file; no code changes. \`utils/dataReader.${ext}\` reads JSON and CSV files. You can open the CSV files in Excel.
`;
  if (!samples)
    return { files: { ...pageObjects(ts, false), ...pageFixtures(ts, false, false), ...dataReader(ts), 'test-data/.gitkeep': '', 'tests/.gitkeep': '' }, readme };
  const test = ts
    ? `import { test, expect } from '../fixtures/pages';
import { readCsv, readJson } from '../utils/dataReader';

interface LoginCase {
  case: string;
  username: string;
  password: string;
  expected: string;
}

const jsonCases = readJson<LoginCase[]>('login.json');
const csvCases = readCsv<LoginCase>('login.csv');
`
    : `const { test, expect } = require('../fixtures/pages');
const { readCsv, readJson } = require('../utils/dataReader');

const jsonCases = readJson('login.json');
const csvCases = readCsv('login.csv');
`;
  return {
    files: {
      ...pageObjects(ts),
      ...pageFixtures(ts, false),
      ...dataReader(ts),
      'test-data/login.json': JSON.stringify(loginCases, null, 2) + '\n',
      'test-data/login.csv': csv(loginCases),
      [`tests/login.data.spec.${ext}`]: `${test}
// One test for each row of test data. Add a row to add a test.
for (const [source, cases] of [['JSON', jsonCases], ['CSV', csvCases]]${ts ? ' as const' : ''}) {
  test.describe(\`login with data from \${source}\`, () => {
    for (const data of cases) {
      test(data.case, async ({ loginPage }) => {
        await loginPage.goto();
        await loginPage.login(data.username, data.password);
        await expect(loginPage.message).toHaveText(data.expected);
      });
    }
  });
}
`,
    },
    readme,
  };
}

function keywordDriven(ts: boolean, samples: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const files: Record<string, string> = !samples ? { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' } : {
    'object-repository/locators.json': JSON.stringify({
      'login.username': { label: 'Username' },
      'login.password': { label: 'Password' },
      'login.submit': { role: 'button', name: 'Log in' },
      'login.message': { role: 'status' },
    }, null, 2) + '\n',
    'test-cases/login_valid_user.csv': csv([
      { keyword: 'open', target: '', value: 'login.html', description: 'Open the login page' },
      { keyword: 'type', target: 'login.username', value: demoUser, description: 'Type the user name' },
      { keyword: 'type', target: 'login.password', value: demoPassword, description: 'Type the password' },
      { keyword: 'click', target: 'login.submit', value: '', description: 'Click Log in' },
      { keyword: 'verifyText', target: 'login.message', value: successText, description: 'Check the welcome message' },
    ]),
    'test-cases/login_wrong_password.csv': csv([
      { keyword: 'open', target: '', value: 'login.html', description: 'Open the login page' },
      { keyword: 'type', target: 'login.username', value: demoUser, description: 'Type the user name' },
      { keyword: 'type', target: 'login.password', value: 'wrong-password', description: 'Type a wrong password' },
      { keyword: 'click', target: 'login.submit', value: '', description: 'Click Log in' },
      { keyword: 'verifyText', target: 'login.message', value: errorText, description: 'Check the error message' },
    ]),
  };
  if (ts) {
    files['keywords/objectRepository.ts'] = `import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';

/** How to find an element. Give one of: label, role (with an optional name), testId, text or css. */
export interface ElementDef {
  label?: string;
  role?: string;
  name?: string;
  testId?: string;
  text?: string;
  css?: string;
}

/** The elements of the tables, by name, from all JSON files in object-repository/. */
function readRepository(): Record<string, ElementDef> {
  const dir = path.join(__dirname, '..', 'object-repository');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json')).sort();
  return Object.assign({}, ...files.map(file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))));
}

const repository = readRepository();

/** Finds an element by its name in object-repository/. */
export function element(page: Page, name: string): Locator {
  const def = repository[name];
  if (!def)
    throw new Error(\`"\${name}" is not in object-repository/.\`);
  if (def.label)
    return page.getByLabel(def.label);
  if (def.role)
    return page.getByRole(def.role as Parameters<Page['getByRole']>[0], def.name ? { name: def.name } : {});
  if (def.testId)
    return page.getByTestId(def.testId);
  if (def.text)
    return page.getByText(def.text);
  if (def.css)
    return page.locator(def.css);
  throw new Error(\`"\${name}" in object-repository/ needs one of: label, role, testId, text, css.\`);
}
`;
    files['keywords/actions.ts'] = `import { expect, test, type Page } from '@playwright/test';
import { element } from './objectRepository';

/** One row of a test case table. */
export interface Step {
  keyword: string;
  target: string;
  value: string;
  description?: string;
}

type Action = (page: Page, target: string, value: string) => Promise<void>;

/** The keywords that test cases can use. Add your own here. */
export const keywords: Record<string, Action> = {
  open: async (page, _target, value) => {
    await page.goto(value);
  },
  type: async (page, target, value) => {
    await element(page, target).fill(value);
  },
  click: async (page, target) => {
    await element(page, target).click();
  },
  verifyText: async (page, target, value) => {
    await expect(element(page, target)).toHaveText(value);
  },
  verifyVisible: async (page, target) => {
    await expect(element(page, target)).toBeVisible();
  },
  select: async (page, target, value) => {
    await element(page, target).selectOption(value);
  },
  check: async (page, target) => {
    await element(page, target).check();
  },
  press: async (page, target, value) => {
    if (target)
      await element(page, target).press(value);
    else
      await page.keyboard.press(value);
  },
  verifyContains: async (page, target, value) => {
    await expect(element(page, target)).toContainText(value);
  },
  verifyUrl: async (page, _target, value) => {
    await expect(page).toHaveURL(new RegExp(value.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
  },
  // Waits up to the test's time limit, as a loading spinner can take longer than an expect.
  waitUntilGone: async (page, target) => {
    await element(page, target).waitFor({ state: 'hidden' });
  },
  waitForPageLoad: async (page) => {
    await page.waitForLoadState('load');
  },
  doubleClick: async (page, target) => {
    await element(page, target).dblclick();
  },
  rightClick: async (page, target) => {
    await element(page, target).click({ button: 'right' });
  },
  hover: async (page, target) => {
    await element(page, target).hover();
  },
  clear: async (page, target) => {
    await element(page, target).clear();
  },
  uncheck: async (page, target) => {
    await element(page, target).uncheck();
  },
  upload: async (page, target, value) => {
    await element(page, target).setInputFiles(value);
  },
  scrollTo: async (page, target) => {
    await element(page, target).scrollIntoViewIfNeeded();
  },
  verifyHidden: async (page, target) => {
    await expect(element(page, target)).toBeHidden();
  },
  verifyValue: async (page, target, value) => {
    await expect(element(page, target)).toHaveValue(value);
  },
  verifyTitle: async (page, _target, value) => {
    await expect(page).toHaveTitle(new RegExp(value.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
  },
  verifyCount: async (page, target, value) => {
    await expect(element(page, target)).toHaveCount(Number(value));
  },
  verifyEnabled: async (page, target) => {
    await expect(element(page, target)).toBeEnabled();
  },
  verifyDisabled: async (page, target) => {
    await expect(element(page, target)).toBeDisabled();
  },
  verifyChecked: async (page, target) => {
    await expect(element(page, target)).toBeChecked();
  },
  // The value is the name of the element to drop on, from the object repository.
  dragTo: async (page, target, value) => {
    await element(page, target).dragTo(element(page, value));
  },
  waitUntilVisible: async (page, target) => {
    await element(page, target).waitFor({ state: 'visible' });
  },
  waitUntilClickable: async (page, target) => {
    await element(page, target).waitFor();
    await expect(element(page, target)).toBeEnabled({ timeout: 30_000 });
  },
  waitForText: async (page, target, value) => {
    await element(page, target).filter({ hasText: value }).first().waitFor();
  },
  waitForUrl: async (page, _target, value) => {
    await page.waitForURL(url => url.href.includes(value));
  },
  waitForTitle: async (page, _target, value) => {
    await expect.poll(() => page.title(), { timeout: 30_000 }).toContain(value);
  },
  // A fixed pause in seconds. Prefer a wait for something on the page.
  pause: async (page, _target, value) => {
    await page.waitForTimeout(Number(value) * 1000);
  },
  goBack: async (page) => {
    await page.goBack();
  },
  goForward: async (page) => {
    await page.goForward();
  },
  reload: async (page) => {
    await page.reload();
  },
  // Playwright handles an alert with a handler set before the step that opens it,
  // so this row comes before the row that opens the alert. That row waits for the alert.
  acceptAlert: async (page, _target, value) => {
    pendingAlert = page.waitForEvent('dialog').then(dialog => value ? dialog.accept(value) : dialog.accept());
  },
  dismissAlert: async (page) => {
    pendingAlert = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  },
  runScript: async (page, _target, value) => {
    await page.evaluate(value);
  },
  screenshot: async (page, _target, value) => {
    await page.screenshot({ path: \`screenshots/\${value}\${/\\.(png|jpe?g)$/i.test(value) ? '' : '.png'}\` });
  },
  // A step that still needs a keyword: the test is skipped until the row is replaced.
  note: async () => {
    test.fixme(true, 'This test case has notes that still need a keyword.');
  },
};

/** The alert that an Accept alert or Dismiss alert row is waiting for. */
let pendingAlert: Promise<unknown> | undefined;

export async function runStep(page: Page, step: Step) {
  const action = keywords[step.keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${step.keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(page, step.target, step.value);
  // The row after an alert row opens the alert: wait until it was handled.
  if (pendingAlert && !/^(accept|dismiss)Alert$/.test(step.keyword)) {
    const alert = pendingAlert;
    pendingAlert = undefined;
    await alert;
  }
}
`;
    files['keywords/testCases.ts'] = `import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import type { Step } from './actions';

export interface TestCase {
  name: string;
  /** The suites it is in, such as @smoke: from a row with the keyword tags. */
  tags: string[];
  steps: Step[];
}

const dir = path.join(__dirname, '..', 'test-cases');

/** Reads every CSV file in test-cases/ and its folders. Each file is one test case, and each row one step. */
export function loadTestCases(): TestCase[] {
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(file => file.replace(/\\\\/g, '/'));
  return files.filter(file => file.endsWith('.csv')).sort().map(file => {
    const rows = parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true }) as Step[];
    return {
      name: file.slice(0, -'.csv'.length).replace(/[_-]+/g, ' '),
      tags: rows.filter(row => row.keyword === 'tags').flatMap(row => row.value.split(/[\\s,;]+/)).filter(Boolean).map(tag => \`@\${tag.replace(/^@/, '')}\`),
      steps: rows.filter(row => row.keyword !== 'tags'),
    };
  });
}
`;
    files['tests/keywords.spec.ts'] = `import { test } from '@playwright/test';
import { runStep } from '../keywords/actions';
import { loadTestCases } from '../keywords/testCases';

// Each CSV file in test-cases/ becomes one test, and each row one step.
for (const testCase of loadTestCases()) {
  test(testCase.name, { tag: testCase.tags }, async ({ page }) => {
    for (const step of testCase.steps) {
      await test.step(step.description || \`\${step.keyword} \${step.target} \${step.value}\`.trim(), async () => {
        await runStep(page, step);
      });
    }
  });
}
`;
  } else {
    files['keywords/objectRepository.js'] = `const fs = require('node:fs');
const path = require('node:path');

/**
 * The elements of the tables, by name, from all JSON files in object-repository/.
 * @returns {Record<string, { label?: string, role?: string, name?: string, testId?: string, text?: string, css?: string }>}
 */
function readRepository() {
  const dir = path.join(__dirname, '..', 'object-repository');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json')).sort();
  return Object.assign({}, ...files.map(file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))));
}

const repository = readRepository();

/**
 * Finds an element by its name in object-repository/.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
function element(page, name) {
  const def = repository[name];
  if (!def)
    throw new Error(\`"\${name}" is not in object-repository/.\`);
  if (def.label)
    return page.getByLabel(def.label);
  if (def.role)
    return page.getByRole(/** @type {any} */ (def.role), def.name ? { name: def.name } : {});
  if (def.testId)
    return page.getByTestId(def.testId);
  if (def.text)
    return page.getByText(def.text);
  if (def.css)
    return page.locator(def.css);
  throw new Error(\`"\${name}" in object-repository/ needs one of: label, role, testId, text, css.\`);
}

module.exports = { element };
`;
    files['keywords/actions.js'] = `const { expect, test } = require('@playwright/test');
const { element } = require('./objectRepository');

/** The keywords that test cases can use. Add your own here. */
const keywords = {
  open: async (page, _target, value) => {
    await page.goto(value);
  },
  type: async (page, target, value) => {
    await element(page, target).fill(value);
  },
  click: async (page, target) => {
    await element(page, target).click();
  },
  verifyText: async (page, target, value) => {
    await expect(element(page, target)).toHaveText(value);
  },
  verifyVisible: async (page, target) => {
    await expect(element(page, target)).toBeVisible();
  },
  select: async (page, target, value) => {
    await element(page, target).selectOption(value);
  },
  check: async (page, target) => {
    await element(page, target).check();
  },
  press: async (page, target, value) => {
    if (target)
      await element(page, target).press(value);
    else
      await page.keyboard.press(value);
  },
  verifyContains: async (page, target, value) => {
    await expect(element(page, target)).toContainText(value);
  },
  verifyUrl: async (page, _target, value) => {
    await expect(page).toHaveURL(new RegExp(value.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
  },
  // Waits up to the test's time limit, as a loading spinner can take longer than an expect.
  waitUntilGone: async (page, target) => {
    await element(page, target).waitFor({ state: 'hidden' });
  },
  waitForPageLoad: async (page) => {
    await page.waitForLoadState('load');
  },
  doubleClick: async (page, target) => {
    await element(page, target).dblclick();
  },
  rightClick: async (page, target) => {
    await element(page, target).click({ button: 'right' });
  },
  hover: async (page, target) => {
    await element(page, target).hover();
  },
  clear: async (page, target) => {
    await element(page, target).clear();
  },
  uncheck: async (page, target) => {
    await element(page, target).uncheck();
  },
  upload: async (page, target, value) => {
    await element(page, target).setInputFiles(value);
  },
  scrollTo: async (page, target) => {
    await element(page, target).scrollIntoViewIfNeeded();
  },
  verifyHidden: async (page, target) => {
    await expect(element(page, target)).toBeHidden();
  },
  verifyValue: async (page, target, value) => {
    await expect(element(page, target)).toHaveValue(value);
  },
  verifyTitle: async (page, _target, value) => {
    await expect(page).toHaveTitle(new RegExp(value.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
  },
  verifyCount: async (page, target, value) => {
    await expect(element(page, target)).toHaveCount(Number(value));
  },
  verifyEnabled: async (page, target) => {
    await expect(element(page, target)).toBeEnabled();
  },
  verifyDisabled: async (page, target) => {
    await expect(element(page, target)).toBeDisabled();
  },
  verifyChecked: async (page, target) => {
    await expect(element(page, target)).toBeChecked();
  },
  // The value is the name of the element to drop on, from the object repository.
  dragTo: async (page, target, value) => {
    await element(page, target).dragTo(element(page, value));
  },
  waitUntilVisible: async (page, target) => {
    await element(page, target).waitFor({ state: 'visible' });
  },
  waitUntilClickable: async (page, target) => {
    await element(page, target).waitFor();
    await expect(element(page, target)).toBeEnabled({ timeout: 30_000 });
  },
  waitForText: async (page, target, value) => {
    await element(page, target).filter({ hasText: value }).first().waitFor();
  },
  waitForUrl: async (page, _target, value) => {
    await page.waitForURL(url => url.href.includes(value));
  },
  waitForTitle: async (page, _target, value) => {
    await expect.poll(() => page.title(), { timeout: 30_000 }).toContain(value);
  },
  // A fixed pause in seconds. Prefer a wait for something on the page.
  pause: async (page, _target, value) => {
    await page.waitForTimeout(Number(value) * 1000);
  },
  goBack: async (page) => {
    await page.goBack();
  },
  goForward: async (page) => {
    await page.goForward();
  },
  reload: async (page) => {
    await page.reload();
  },
  // Playwright handles an alert with a handler set before the step that opens it,
  // so this row comes before the row that opens the alert. That row waits for the alert.
  acceptAlert: async (page, _target, value) => {
    pendingAlert = page.waitForEvent('dialog').then(dialog => value ? dialog.accept(value) : dialog.accept());
  },
  dismissAlert: async (page) => {
    pendingAlert = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  },
  runScript: async (page, _target, value) => {
    await page.evaluate(value);
  },
  screenshot: async (page, _target, value) => {
    await page.screenshot({ path: \`screenshots/\${value}\${/\\.(png|jpe?g)$/i.test(value) ? '' : '.png'}\` });
  },
  // A step that still needs a keyword: the test is skipped until the row is replaced.
  note: async () => {
    test.fixme(true, 'This test case has notes that still need a keyword.');
  },
};

/**
 * Runs one row of a test case table.
 * @param {import('@playwright/test').Page} page
 * @param {{ keyword: string, target: string, value: string }} step
 */
async function runStep(page, step) {
  const action = keywords[step.keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${step.keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(page, step.target, step.value);
  // The row after an alert row opens the alert: wait until it was handled.
  if (pendingAlert && !/^(accept|dismiss)Alert$/.test(step.keyword)) {
    const alert = pendingAlert;
    pendingAlert = undefined;
    await alert;
  }
}

/** The alert that an Accept alert or Dismiss alert row is waiting for. */
let pendingAlert;

module.exports = { keywords, runStep };
`;
    files['keywords/testCases.js'] = `const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');

const dir = path.join(__dirname, '..', 'test-cases');

/** Reads every CSV file in test-cases/ and its folders. Each file is one test case, and each row one step. */
function loadTestCases() {
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(file => file.replace(/\\\\/g, '/'));
  return files.filter(file => file.endsWith('.csv')).sort().map(file => {
    /** @type {Array<{ keyword: string, target: string, value: string, description?: string }>} */
    const rows = parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true });
    return {
      name: file.slice(0, -'.csv'.length).replace(/[_-]+/g, ' '),
      // The suites it is in, such as @smoke: from a row with the keyword tags.
      tags: rows.filter(row => row.keyword === 'tags').flatMap(row => row.value.split(/[\\s,;]+/)).filter(Boolean).map(tag => \`@\${tag.replace(/^@/, '')}\`),
      steps: rows.filter(row => row.keyword !== 'tags'),
    };
  });
}

module.exports = { loadTestCases };
`;
    files['tests/keywords.spec.js'] = `const { test } = require('@playwright/test');
const { runStep } = require('../keywords/actions');
const { loadTestCases } = require('../keywords/testCases');

// Each CSV file in test-cases/ becomes one test, and each row one step.
for (const testCase of loadTestCases()) {
  test(testCase.name, { tag: testCase.tags }, async ({ page }) => {
    for (const step of testCase.steps) {
      await test.step(step.description || \`\${step.keyword} \${step.target} \${step.value}\`.trim(), async () => {
        await runStep(page, step);
      });
    }
  });
}
`;
  }
  return {
    files,
    readme: `## Keyword-driven

Tests are tables, not code. Each CSV file in \`test-cases/\` is one test, and each row is one step with a keyword:

| keyword | target | value |
|---|---|---|
| open | | login.html |
| type | login.username | demo |
| click | login.submit | |
| verifyText | login.message | You are logged in. |

- The JSON files in \`object-repository/\` give each element a name, such as \`login.username\`, and say how to find it. A test case that you write in Project home has its own file there.
- \`keywords/actions.${ext}\` has the keywords: open, type, click, select, check, press, verifyText, verifyContains, verifyVisible, verifyUrl, waitUntilGone, waitForPageLoad, doubleClick, rightClick, hover, clear, uncheck, upload, scrollTo, dragTo, verifyHidden, verifyValue, verifyTitle, verifyCount, verifyEnabled, verifyDisabled, verifyChecked, waitUntilVisible, waitUntilClickable, waitForText, waitForUrl, waitForTitle, pause, goBack, goForward, reload, acceptAlert, dismissAlert, runScript and screenshot. Add your own there.
- \`tests/keywords.spec.${ext}\` runs every table.

To add a test, copy a CSV file in \`test-cases/\` and change the rows. You can edit it in Excel.
`,
  };
}

function hybrid(ts: boolean, samples: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const users = {
    valid: { username: demoUser, password: demoPassword },
    wrongPassword: { username: demoUser, password: 'wrong-password' },
    unknown: { username: 'nobody', password: demoPassword },
  };
  const files: Record<string, string> = !samples ? {
    ...pageObjects(ts, false),
    ...pageFixtures(ts, false, false),
    ...dataReader(ts),
    'test-data/.gitkeep': '',
    'test-cases/.gitkeep': '',
  } : {
    ...pageObjects(ts),
    ...pageFixtures(ts, false),
    ...dataReader(ts),
    'test-data/users.json': JSON.stringify(users, null, 2) + '\n',
    'test-cases/login.csv': csv([
      { testCase: 'valid user logs in', keyword: 'openLoginPage', data: '' },
      { testCase: 'valid user logs in', keyword: 'loginAs', data: 'valid' },
      { testCase: 'valid user logs in', keyword: 'verifyMessage', data: successText },
      { testCase: 'wrong password is rejected', keyword: 'openLoginPage', data: '' },
      { testCase: 'wrong password is rejected', keyword: 'loginAs', data: 'wrongPassword' },
      { testCase: 'wrong password is rejected', keyword: 'verifyMessage', data: errorText },
      { testCase: 'unknown user is rejected', keyword: 'openLoginPage', data: '' },
      { testCase: 'unknown user is rejected', keyword: 'loginAs', data: 'unknown' },
      { testCase: 'unknown user is rejected', keyword: 'verifyMessage', data: errorText },
    ]),
  };
  if (!samples)
    Object.assign(files, hybridBlank(ts));
  else if (ts) {
    files['keywords/businessKeywords.ts'] = `import { expect } from '@playwright/test';
import type { LoginPage } from '../pages/LoginPage';
import { readJson } from '../utils/dataReader';

/** The page objects that keywords can use. Add a page here when you add one to pages/. */
export interface Pages {
  loginPage: LoginPage;
}

interface User {
  username: string;
  password: string;
}

const users = readJson<Record<string, User>>('users.json');

type Keyword = (pages: Pages, data: string) => Promise<void>;

/** Business keywords: each one is a step that a user takes, built on page objects. */
export const keywords: Record<string, Keyword> = {
  openLoginPage: async ({ loginPage }) => {
    await loginPage.goto();
  },
  loginAs: async ({ loginPage }, userName) => {
    const user = users[userName];
    if (!user)
      throw new Error(\`No user "\${userName}" in test-data/users.json.\`);
    await loginPage.login(user.username, user.password);
  },
  verifyMessage: async ({ loginPage }, text) => {
    await expect(loginPage.message).toHaveText(text);
  },
};

export async function runKeyword(pages: Pages, keyword: string, data: string) {
  const action = keywords[keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(pages, data);
}
`;
    files['tests/hybrid.spec.ts'] = `import path from 'node:path';
import { test } from '../fixtures/pages';
import { runKeyword } from '../keywords/businessKeywords';
import { readCsv } from '../utils/dataReader';

interface Row {
  testCase: string;
  keyword: string;
  data: string;
}

// Rows with the same testCase name make one test.
const rows = readCsv<Row>('login.csv', path.join(__dirname, '..', 'test-cases'));
const testCases = new Map<string, Row[]>();
for (const row of rows)
  testCases.set(row.testCase, [...(testCases.get(row.testCase) ?? []), row]);

for (const [name, steps] of testCases) {
  test(name, async ({ loginPage }) => {
    for (const step of steps) {
      await test.step(\`\${step.keyword} \${step.data}\`.trim(), async () => {
        await runKeyword({ loginPage }, step.keyword, step.data);
      });
    }
  });
}
`;
  } else {
    files['keywords/businessKeywords.js'] = `const { expect } = require('@playwright/test');
const { readJson } = require('../utils/dataReader');

/** @type {Record<string, { username: string, password: string }>} */
const users = readJson('users.json');

/**
 * Business keywords: each one is a step that a user takes, built on page objects.
 * Each keyword gets the page objects and the data column of its row.
 */
const keywords = {
  openLoginPage: async ({ loginPage }) => {
    await loginPage.goto();
  },
  loginAs: async ({ loginPage }, userName) => {
    const user = users[userName];
    if (!user)
      throw new Error(\`No user "\${userName}" in test-data/users.json.\`);
    await loginPage.login(user.username, user.password);
  },
  verifyMessage: async ({ loginPage }, text) => {
    await expect(loginPage.message).toHaveText(text);
  },
};

/**
 * @param {{ loginPage: import('../pages/LoginPage').LoginPage }} pages
 * @param {string} keyword
 * @param {string} data
 */
async function runKeyword(pages, keyword, data) {
  const action = keywords[keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(pages, data);
}

module.exports = { keywords, runKeyword };
`;
    files['tests/hybrid.spec.js'] = `const path = require('node:path');
const { test } = require('../fixtures/pages');
const { runKeyword } = require('../keywords/businessKeywords');
const { readCsv } = require('../utils/dataReader');

// Rows with the same testCase name make one test.
const rows = readCsv('login.csv', path.join(__dirname, '..', 'test-cases'));
const testCases = new Map();
for (const row of rows)
  testCases.set(row.testCase, [...(testCases.get(row.testCase) ?? []), row]);

for (const [name, steps] of testCases) {
  test(name, async ({ loginPage }) => {
    for (const step of steps) {
      await test.step(\`\${step.keyword} \${step.data}\`.trim(), async () => {
        await runKeyword({ loginPage }, step.keyword, step.data);
      });
    }
  });
}
`;
  }
  return {
    files,
    readme: `## Hybrid

Three layers work together:

- **Page objects** in \`pages/\` know the locators and actions of each page.
- **Business keywords** in \`keywords/businessKeywords.${ext}\` are user steps, such as \`loginAs\`, built on page objects.
- **Test cases** in \`test-cases/\` are CSV files with the columns \`testCase\`, \`keyword\` and \`data\`. **Test data**, such as users, is in \`test-data/\`.

Rows with the same \`testCase\` name make one test, and \`tests/hybrid.spec.${ext}\` runs every CSV file in \`test-cases/\`. To add a test, add rows to a CSV file. To add a keyword, add it to \`businessKeywords.${ext}\`.
`,
  };
}

/** The hybrid engine with no sample keywords: keywords get the Playwright page until you add page objects. */
function hybridBlank(ts: boolean): Record<string, string> {
  const runner = (ts: boolean) => `${ts ? `import fs from 'node:fs';
import path from 'node:path';
import { test } from '../fixtures/pages';
import { runKeyword } from '../keywords/businessKeywords';
import { readCsv } from '../utils/dataReader';

interface Row {
  testCase: string;
  keyword: string;
  data: string;
}
` : `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('../fixtures/pages');
const { runKeyword } = require('../keywords/businessKeywords');
const { readCsv } = require('../utils/dataReader');
`}
// Every CSV file in test-cases/ has the columns testCase, keyword and data.
// Rows with the same testCase name make one test.
const dir = path.join(__dirname, '..', 'test-cases');
const testCases = new Map${ts ? '<string, Row[]>' : ''}();
for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.csv')).sort()) {
  for (const row of readCsv${ts ? '<Row>' : ''}(file, dir))
    testCases.set(row.testCase, [...(testCases.get(row.testCase) ?? []), row]);
}

for (const [name, steps] of testCases) {
  test(name, async ({ page }) => {
    for (const step of steps) {
      await test.step(\`\${step.keyword} \${step.data}\`.trim(), async () => {
        await runKeyword({ page }, step.keyword, step.data);
      });
    }
  });
}
`;
  if (ts) {
    return {
      'keywords/businessKeywords.ts': `import type { Page } from '@playwright/test';

/** What keywords can use. Add your page objects here, and create them in tests/hybrid.spec.ts. */
export interface Pages {
  page: Page;
}

type Keyword = (pages: Pages, data: string) => Promise<void>;

/**
 * Business keywords: each one is a step that a user takes, built on page objects. For example:
 *   openHomePage: async ({ page }) => { await page.goto('/'); },
 */
export const keywords: Record<string, Keyword> = {
};

export async function runKeyword(pages: Pages, keyword: string, data: string) {
  const action = keywords[keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(pages, data);
}
`,
      'tests/hybrid.spec.ts': runner(true),
    };
  }
  return {
    'keywords/businessKeywords.js': `/**
 * Business keywords: each one is a step that a user takes, built on page objects.
 * Each keyword gets { page } and the data column of its row. For example:
 *   openHomePage: async ({ page }) => { await page.goto('/'); },
 * @type {Record<string, (pages: { page: import('@playwright/test').Page }, data: string) => Promise<void>>}
 */
const keywords = {
};

/**
 * @param {{ page: import('@playwright/test').Page }} pages
 * @param {string} keyword
 * @param {string} data
 */
async function runKeyword(pages, keyword, data) {
  const action = keywords[keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(pages, data);
}

module.exports = { keywords, runKeyword };
`,
    'tests/hybrid.spec.js': runner(false),
  };
}

function bdd(ts: boolean, samples: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const steps = ts
    ? `import { expect } from '@playwright/test';
import { Given, Then, When } from '../fixtures/pages';

Given('I am on the login page', async ({ loginPage }) => {
  await loginPage.goto();
});

When('I log in as {string} with password {string}', async ({ loginPage }, username: string, password: string) => {
  await loginPage.login(username, password);
});

Then('I see the message {string}', async ({ loginPage }, text: string) => {
  await expect(loginPage.message).toHaveText(text);
});
`
    : `const { expect } = require('@playwright/test');
const { Given, Then, When } = require('../fixtures/pages');

Given('I am on the login page', async ({ loginPage }) => {
  await loginPage.goto();
});

When('I log in as {string} with password {string}', async ({ loginPage }, username, password) => {
  await loginPage.login(username, password);
});

Then('I see the message {string}', async ({ loginPage }, text) => {
  await expect(loginPage.message).toHaveText(text);
});
`;
  if (!samples)
    return { files: { ...pageObjects(ts, false), ...pageFixtures(ts, true, false), 'features/.gitkeep': '', 'steps/.gitkeep': '' }, readme: bddReadme };
  return {
    files: {
      ...pageObjects(ts),
      ...pageFixtures(ts, true),
      'features/login.feature': `Feature: Login
  Users log in with their user name and password.

  Background:
    Given I am on the login page

  Scenario: Log in with the right password
    When I log in as "${demoUser}" with password "${demoPassword}"
    Then I see the message "${successText}"

  Scenario Outline: Wrong details are rejected
    When I log in as "<username>" with password "<password>"
    Then I see the message "${errorText}"

    Examples:
      | username | password       |
      | ${demoUser}     | wrong-password |
      | nobody   | ${demoPassword}        |
`,
      [`steps/login.steps.${ext}`]: steps,
    },
    readme: bddReadme,
  };
}

const bddReadme = `## BDD (Gherkin)

Scenarios are in \`features/\`, written in plain English with Given, When and Then. Each line matches a step definition in \`steps/\`, and the steps use the page objects in \`pages/\`.

\`npm test\` first runs \`bddgen\`, which turns the feature files into Playwright tests in \`.features-gen/\`, and then runs them. To add a scenario, write it in a feature file; add a step definition only for a new sentence.
`;

export function playwrightNodePattern(pattern: PatternId, ts: boolean, samples = true): PatternFiles {
  switch (pattern) {
    case 'data-driven': return dataDriven(ts, samples);
    case 'keyword-driven': return keywordDriven(ts, samples);
    case 'hybrid': return hybrid(ts, samples);
    case 'bdd': return bdd(ts, samples);
    default: return pom(ts, samples);
  }
}
