import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { azurePipeline, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';

const deviceNames: Record<string, string> = {
  chromium: 'Desktop Chrome',
  firefox: 'Desktop Firefox',
  webkit: 'Desktop Safari',
};

function npmPackageName(projectName: string): string {
  return projectName.toLowerCase().replace(/^[._]+/, '') || 'tests';
}

export function playwrightNodeFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  const files: PlannedFile[] = [];
  const add = (path: string, content: string) => files.push({ path, content });

  const devDependencies: Record<string, string> = {};
  for (const name of Object.keys(config.packages).sort())
    devDependencies[name] = config.packages[name];
  add('package.json', JSON.stringify({
    name: npmPackageName(config.projectName),
    version: '1.0.0',
    private: true,
    scripts: {
      'test': 'playwright test',
      'test:headed': 'playwright test --headed',
      'report': 'playwright show-report',
      ...(ts ? { typecheck: 'tsc --noEmit' } : {}),
    },
    devDependencies,
  }, null, 2) + '\n');

  if (ts) {
    add('tsconfig.json', JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      },
      include: ['**/*.ts'],
      exclude: ['node_modules'],
    }, null, 2) + '\n');
  }

  const reporters = [`['html', { open: 'never' }]`, `['list']`];
  if (has(config, 'allure'))
    reporters.push(`['allure-playwright']`);
  const projects = config.browsers.map(b => `    { name: '${b}', use: { ...devices['${deviceNames[b]}'] } },`).join('\n');
  const configBody = `export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  // Fail in CI when a test.only was left in the code.
  forbidOnly: !!process.env.CI,
  retries: ${has(config, 'retries') ? 'process.env.CI ? 2 : 0' : '0'},
  reporter: [${reporters.join(', ')}],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
${projects}
  ],
});
`;
  const baseUrlLines = `// Set BASE_URL to test your own app. Without it, the tests open the demo page in demo-site/.
const baseURL = process.env.BASE_URL || pathToFileURL(path.join(__dirname, 'demo-site') + path.sep).href;
`;
  if (ts) {
    add('playwright.config.ts', `import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
${has(config, 'dotenv') ? "import * as dotenv from 'dotenv';\n\ndotenv.config({ quiet: true });\n" : ''}
${baseUrlLines}
${configBody}`);
  } else {
    add('playwright.config.js', `// @ts-check
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { defineConfig, devices } = require('@playwright/test');
${has(config, 'dotenv') ? "\nrequire('dotenv').config({ quiet: true });\n" : ''}
${baseUrlLines}
module.exports = ${configBody.replace('export default ', '')}`);
  }

  if (ts) {
    add('pages/BasePage.ts', `import type { Page } from '@playwright/test';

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
`);
    add('pages/LoginPage.ts', `import type { Locator, Page } from '@playwright/test';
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
`);
    add('fixtures/pages.ts', `import { test as base } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';

/** Gives each test ready page objects, for example: test('...', async ({ loginPage }) => {}). */
export const test = base.extend<{ loginPage: LoginPage }>({
  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },
});

export { expect } from '@playwright/test';
`);
  } else {
    add('pages/BasePage.js', `/** Code that every page object shares. */
class BasePage {
  /** @param {import('@playwright/test').Page} page */
  constructor(page) {
    this.page = page;
  }

  /** Opens a path relative to baseURL from playwright.config.js. */
  async open(path) {
    await this.page.goto(path);
  }
}

module.exports = { BasePage };
`);
    add('pages/LoginPage.js', `const { BasePage } = require('./BasePage');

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
`);
    add('fixtures/pages.js', `const base = require('@playwright/test');
const { LoginPage } = require('../pages/LoginPage');

/**
 * Gives each test ready page objects, for example: test('...', async ({ loginPage }) => {}).
 * @type {import('@playwright/test').TestType<import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions & { loginPage: LoginPage }, import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions>}
 */
const test = base.test.extend({
  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },
});

module.exports = { test, expect: base.expect };
`);
  }

  const importLine = ts
    ? `import { test, expect } from '../fixtures/pages';`
    : `const { test, expect } = require('../fixtures/pages');`;
  add(`tests/login.spec.${ext}`, `${importLine}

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
`);

  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample());
  add('.gitignore', `node_modules/
/test-results/
/playwright-report/
/blob-report/
/playwright/.cache/
/allure-results/
.env
`);

  const installBrowsers = `npx playwright install --with-deps ${config.browsers.join(' ')}`;
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: ${installBrowsers}
      - run: npx playwright test
      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: playwright-report
          path: playwright-report/
          retention-days: 14
`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
  - script: npm install
    displayName: Install packages
  - script: ${installBrowsers}
    displayName: Install browsers
  - script: npx playwright test
    displayName: Run tests
  - task: PublishPipelineArtifact@1
    condition: succeededOrFailed()
    inputs:
      targetPath: playwright-report
      artifact: playwright-report
`));
  }

  add('README.md', projectReadme(config, combo, {
    setup: ['npm install', `npx playwright install ${config.browsers.join(' ')}`],
    test: 'npx playwright test\nnpx playwright show-report',
    layout: `
playwright.config.${ext}
pages/
  BasePage.${ext}
  LoginPage.${ext}
fixtures/
  pages.${ext}
tests/
  login.spec.${ext}
demo-site/
  login.html`,
    baseUrlNote: has(config, 'dotenv')
      ? 'To test your own app, copy `.env.example` to `.env` and set `BASE_URL`. Then change the path in `LoginPage.goto()`.'
      : 'To test your own app, set the `BASE_URL` environment variable. Then change the path in `LoginPage.goto()`.',
  }));
  return files;
}
