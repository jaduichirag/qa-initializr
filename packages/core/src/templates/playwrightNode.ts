import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { azurePipeline, baseUrlNote, demoLoginPage, envExample, fileCollector, githubWorkflow, has, layoutFromFiles, projectReadme, samplesOn, yourAppUrl } from './common.ts';
import { applyOptions } from './options.ts';
import { applyPipelines } from './pipelines.ts';
import { playwrightNodePattern } from './playwrightNodePatterns.ts';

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
  const bdd = config.pattern === 'bdd';
  const { files, add, finish } = fileCollector(config);

  const devDependencies: Record<string, string> = {};
  for (const name of Object.keys(config.packages).sort())
    devDependencies[name] = config.packages[name];
  add('package.json', JSON.stringify({
    name: npmPackageName(config.projectName),
    version: '1.0.0',
    private: true,
    scripts: {
      // BDD projects first turn the feature files into Playwright tests.
      'test': bdd ? 'bddgen && playwright test' : 'playwright test',
      'test:headed': bdd ? 'bddgen && playwright test --headed' : 'playwright test --headed',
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
  testDir: ${bdd ? 'testDir' : "'./tests'"},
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
  const bddLines = bdd ? `
// Turns the scenarios in features/ into Playwright tests, using the steps in steps/.
const testDir = defineBddConfig({
  features: 'features/**/*.feature',
  steps: ['steps/**/*.${ext}', 'fixtures/**/*.${ext}'],
});
` : '';
  const baseUrlLines = samplesOn(config) ? `// Set BASE_URL to test your own app. Without it, the tests open the demo page in demo-site/.
const baseURL = process.env.BASE_URL || pathToFileURL(path.join(__dirname, 'demo-site') + path.sep).href;
` : `// Set BASE_URL to the address of your app.
const baseURL = process.env.BASE_URL || '${yourAppUrl}';
`;
  if (ts) {
    add('playwright.config.ts', `${samplesOn(config) ? "import path from 'node:path';\nimport { pathToFileURL } from 'node:url';\n" : ''}import { defineConfig, devices } from '@playwright/test';
${bdd ? "import { defineBddConfig } from 'playwright-bdd';\n" : ''}${has(config, 'dotenv') ? "import * as dotenv from 'dotenv';\n\ndotenv.config({ quiet: true });\n" : ''}
${baseUrlLines}${bddLines}
${configBody}`);
  } else {
    add('playwright.config.js', `// @ts-check
${samplesOn(config) ? "const path = require('node:path');\nconst { pathToFileURL } = require('node:url');\n" : ''}const { defineConfig, devices } = require('@playwright/test');
${bdd ? "const { defineBddConfig } = require('playwright-bdd');\n" : ''}${has(config, 'dotenv') ? "\nrequire('dotenv').config({ quiet: true });\n" : ''}
${baseUrlLines}${bddLines}
module.exports = ${configBody.replace('export default ', '')}`);
  }

  const pattern = playwrightNodePattern(config.pattern, ts, samplesOn(config));
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);

  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample(config));
  add('.gitignore', `node_modules/
/test-results/
/playwright-report/
/blob-report/
/playwright/.cache/
/allure-results/
${bdd ? '.features-gen/\n' : ''}.env
`);

  const installBrowsers = `npx playwright install --with-deps ${config.browsers.join(' ')}`;
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: ${installBrowsers}
      - run: npm test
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
  - script: npm test
    displayName: Run tests
  - task: PublishPipelineArtifact@1
    condition: succeededOrFailed()
    inputs:
      targetPath: playwright-report
      artifact: playwright-report
`));
  }

  applyOptions(config, files);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: ['npm install', `npx playwright install ${config.browsers.join(' ')}`],
    test: 'npm test\nnpx playwright show-report',
    layout: layoutFromFiles(files.map(f => f.path)),
    pattern: pattern.readme,
    baseUrlNote: baseUrlNote(config, 'goto()').replace(/ Then change the path in `goto\(\)`\./, ''),
  }));
  return files;
}
