import type { Combo, ExtraDef, Framework, PackageDef, Registry } from './types.ts';

function pkg(registry: Registry, name: string, fallbackVersion: string, description: string, required = false): PackageDef {
  return { registry, name, fallbackVersion, description, required };
}

const ciExtras: ExtraDef[] = [
  { id: 'github-actions', label: 'GitHub Actions', description: 'A workflow that runs the tests on every push and pull request.', packages: [], defaultOn: true },
  { id: 'azure-pipelines', label: 'Azure Pipelines', description: 'An azure-pipelines.yml file that runs the tests in Azure DevOps.', packages: [], defaultOn: false },
];

const playwrightNodeExtras = (): ExtraDef[] => [
  { id: 'retries', label: 'Retries in CI', description: 'Retry a failed test twice when it runs in CI.', packages: [], defaultOn: true },
  { id: 'allure', label: 'Allure report', description: 'Write results for an Allure report.', packages: [pkg('npm', 'allure-playwright', '3.16.0', 'Allure reporter for Playwright Test')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('npm', 'dotenv', '18.0.10', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const pythonExtras = (): ExtraDef[] => [
  { id: 'html-report', label: 'HTML report', description: 'Write a single-file HTML report.', packages: [pkg('pypi', 'pytest-html', '4.2.0', 'HTML report for pytest')], defaultOn: true },
  { id: 'parallel', label: 'Parallel runs', description: 'Run tests on several CPU cores with -n auto.', packages: [pkg('pypi', 'pytest-xdist', '3.8.0', 'Parallel test runs for pytest')], defaultOn: false },
  { id: 'retries', label: 'Retries', description: 'Rerun a failed test with --reruns 2.', packages: [pkg('pypi', 'pytest-rerunfailures', '16.7', 'Reruns failed tests')], defaultOn: false },
  { id: 'allure', label: 'Allure report', description: 'Write results for an Allure report.', packages: [pkg('pypi', 'allure-pytest', '2.16.2', 'Allure plugin for pytest')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('pypi', 'python-dotenv', '1.2.4', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const javaExtras = (): ExtraDef[] => [
  { id: 'parallel', label: 'Parallel runs', description: 'Run test classes at the same time with JUnit.', packages: [], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('maven', 'io.github.cdimascio:dotenv-java', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const playwrightBrowsers = ['chromium', 'firefox', 'webkit'];
const seleniumBrowsers = ['chrome', 'firefox', 'edge'];

export const combos: Combo[] = [
  {
    id: 'playwright-typescript',
    framework: 'playwright',
    language: 'typescript',
    languageLabel: 'TypeScript',
    runner: 'playwright-test',
    runnerLabel: 'Playwright Test',
    packages: [
      pkg('npm', '@playwright/test', '1.66.0', 'Playwright Test runner and browser automation', true),
      pkg('npm', 'typescript', '7.0.2', 'TypeScript type checking', true),
      pkg('npm', '@types/node', '26.6.12', 'Type definitions for Node.js', true),
    ],
    extras: playwrightNodeExtras(),
    browsers: playwrightBrowsers,
    defaultBrowsers: ['chromium'],
  },
  {
    id: 'playwright-javascript',
    framework: 'playwright',
    language: 'javascript',
    languageLabel: 'JavaScript',
    runner: 'playwright-test',
    runnerLabel: 'Playwright Test',
    packages: [
      pkg('npm', '@playwright/test', '1.66.0', 'Playwright Test runner and browser automation', true),
    ],
    extras: playwrightNodeExtras(),
    browsers: playwrightBrowsers,
    defaultBrowsers: ['chromium'],
  },
  {
    id: 'playwright-python',
    framework: 'playwright',
    language: 'python',
    languageLabel: 'Python',
    runner: 'pytest',
    runnerLabel: 'pytest',
    packages: [
      pkg('pypi', 'pytest', '9.2.0', 'Test runner', true),
      pkg('pypi', 'pytest-playwright', '0.10.0', 'pytest plugin with page and browser fixtures', true),
      pkg('pypi', 'playwright', '1.66.0', 'Browser automation', true),
    ],
    extras: pythonExtras(),
    browsers: playwrightBrowsers,
    defaultBrowsers: ['chromium'],
  },
  {
    id: 'selenium-python',
    framework: 'selenium',
    language: 'python',
    languageLabel: 'Python',
    runner: 'pytest',
    runnerLabel: 'pytest',
    packages: [
      pkg('pypi', 'pytest', '9.2.0', 'Test runner', true),
      pkg('pypi', 'selenium', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
    ],
    extras: pythonExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
  },
  {
    id: 'selenium-java',
    framework: 'selenium',
    language: 'java',
    languageLabel: 'Java',
    runner: 'junit5',
    runnerLabel: 'JUnit 5 + Maven',
    packages: [
      pkg('maven', 'org.seleniumhq.selenium:selenium-java', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
      pkg('maven', 'org.junit.jupiter:junit-jupiter', '6.1.3', 'Test framework', true),
      pkg('maven', 'org.apache.maven.plugins:maven-surefire-plugin', '3.6.1', 'Runs the tests in Maven', true),
      pkg('maven', 'org.apache.maven.plugins:maven-compiler-plugin', '3.16.0', 'Compiles the code in Maven', true),
    ],
    extras: javaExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
  },
];

export function combosFor(framework: Framework): Combo[] {
  return combos.filter(c => c.framework === framework);
}

export function findCombo(framework: string, language: string, runner: string): Combo | undefined {
  return combos.find(c => c.framework === framework && c.language === language && c.runner === runner);
}

/** Every package that the combo can install: the required ones and those of all extras. */
export function allPackages(combo: Combo): PackageDef[] {
  return [...combo.packages, ...combo.extras.flatMap(e => e.packages)];
}
