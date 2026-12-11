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

function pageObjects(ts: boolean): Record<string, string> {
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

function pageFixtures(ts: boolean, bdd: boolean): Record<string, string> {
  const source = bdd ? 'playwright-bdd' : '@playwright/test';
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

function dataReader(ts: boolean): Record<string, string> {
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

function pom(ts: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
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
    readme: `## Page Object Model

Each page of the app is a class in \`pages/\` with its locators and actions. Tests in \`tests/\` use these classes, so a changed locator is fixed in one place.

To add a page: create \`pages/MyPage.${ext}\` that extends \`BasePage\`, then add it as a fixture in \`fixtures/pages.${ext}\`.
`,
  };
}

function dataDriven(ts: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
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
    readme: `## Data-driven

The test logic is in \`tests/login.data.spec.${ext}\`, and the test data is in \`test-data/\`. The test runs once for each row of \`login.json\` and once for each row of \`login.csv\`.

To add a test case, add a row to a data file; no code changes. \`utils/dataReader.${ext}\` reads JSON and CSV files. You can open the CSV file in Excel.
`,
  };
}

function keywordDriven(ts: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const files: Record<string, string> = {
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

const repository: Record<string, ElementDef> = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'object-repository', 'locators.json'), 'utf8'));

/** Finds an element by its name in object-repository/locators.json. */
export function element(page: Page, name: string): Locator {
  const def = repository[name];
  if (!def)
    throw new Error(\`"\${name}" is not in object-repository/locators.json.\`);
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
  throw new Error(\`"\${name}" in locators.json needs one of: label, role, testId, text, css.\`);
}
`;
    files['keywords/actions.ts'] = `import { expect, type Page } from '@playwright/test';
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
};

export async function runStep(page: Page, step: Step) {
  const action = keywords[step.keyword];
  if (!action)
    throw new Error(\`Unknown keyword "\${step.keyword}". Known keywords: \${Object.keys(keywords).join(', ')}.\`);
  await action(page, step.target, step.value);
}
`;
    files['keywords/testCases.ts'] = `import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import type { Step } from './actions';

export interface TestCase {
  name: string;
  steps: Step[];
}

const dir = path.join(__dirname, '..', 'test-cases');

/** Reads every CSV file in test-cases/. Each file is one test case, and each row one step. */
export function loadTestCases(): TestCase[] {
  return fs.readdirSync(dir).filter(file => file.endsWith('.csv')).sort().map(file => ({
    name: path.basename(file, '.csv').replace(/[_-]+/g, ' '),
    steps: parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true }) as Step[],
  }));
}
`;
    files['tests/keywords.spec.ts'] = `import { test } from '@playwright/test';
import { runStep } from '../keywords/actions';
import { loadTestCases } from '../keywords/testCases';

// Each CSV file in test-cases/ becomes one test, and each row one step.
for (const testCase of loadTestCases()) {
  test(testCase.name, async ({ page }) => {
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

/** @type {Record<string, { label?: string, role?: string, name?: string, testId?: string, text?: string, css?: string }>} */
const repository = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'object-repository', 'locators.json'), 'utf8'));

/**
 * Finds an element by its name in object-repository/locators.json.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
function element(page, name) {
  const def = repository[name];
  if (!def)
    throw new Error(\`"\${name}" is not in object-repository/locators.json.\`);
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
  throw new Error(\`"\${name}" in locators.json needs one of: label, role, testId, text, css.\`);
}

module.exports = { element };
`;
    files['keywords/actions.js'] = `const { expect } = require('@playwright/test');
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
}

module.exports = { keywords, runStep };
`;
    files['keywords/testCases.js'] = `const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');

const dir = path.join(__dirname, '..', 'test-cases');

/** Reads every CSV file in test-cases/. Each file is one test case, and each row one step. */
function loadTestCases() {
  return fs.readdirSync(dir).filter(file => file.endsWith('.csv')).sort().map(file => ({
    name: path.basename(file, '.csv').replace(/[_-]+/g, ' '),
    steps: parse(fs.readFileSync(path.join(dir, file), 'utf8'), { columns: true, skip_empty_lines: true, trim: true }),
  }));
}

module.exports = { loadTestCases };
`;
    files['tests/keywords.spec.js'] = `const { test } = require('@playwright/test');
const { runStep } = require('../keywords/actions');
const { loadTestCases } = require('../keywords/testCases');

// Each CSV file in test-cases/ becomes one test, and each row one step.
for (const testCase of loadTestCases()) {
  test(testCase.name, async ({ page }) => {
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

- \`object-repository/locators.json\` gives each element a name, such as \`login.username\`, and says how to find it.
- \`keywords/actions.${ext}\` has the keywords: open, type, click, verifyText and verifyVisible. Add your own there.
- \`tests/keywords.spec.${ext}\` runs every table.

To add a test, copy a CSV file in \`test-cases/\` and change the rows. You can edit it in Excel.
`,
  };
}

function hybrid(ts: boolean): PatternFiles {
  const ext = ts ? 'ts' : 'js';
  const users = {
    valid: { username: demoUser, password: demoPassword },
    wrongPassword: { username: demoUser, password: 'wrong-password' },
    unknown: { username: 'nobody', password: demoPassword },
  };
  const files: Record<string, string> = {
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
  if (ts) {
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
- **Test cases** in \`test-cases/login.csv\` are rows of keywords, and **test data** in \`test-data/users.json\` holds the users.

Rows with the same \`testCase\` name make one test. To add a test, add rows to the CSV file. To add a user, add it to \`users.json\`. To add a keyword, add it to \`businessKeywords.${ext}\`.
`,
  };
}

function bdd(ts: boolean): PatternFiles {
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
    readme: `## BDD (Gherkin)

Scenarios are in \`features/\`, written in plain English with Given, When and Then. Each line matches a step definition in \`steps/\`, and the steps use the page objects in \`pages/\`.

\`npm test\` first runs \`bddgen\`, which turns the feature files into Playwright tests in \`.features-gen/\`, and then runs them. To add a scenario, write it in a feature file; add a step definition only for a new sentence.
`,
  };
}

export function playwrightNodePattern(pattern: PatternId, ts: boolean): PatternFiles {
  switch (pattern) {
    case 'data-driven': return dataDriven(ts);
    case 'keyword-driven': return keywordDriven(ts);
    case 'hybrid': return hybrid(ts);
    case 'bdd': return bdd(ts);
    default: return pom(ts);
  }
}
