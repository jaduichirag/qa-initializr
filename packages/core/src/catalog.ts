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

const csharpExtras = (): ExtraDef[] => [
  { id: 'parallel', label: 'Parallel runs', description: 'Run test fixtures at the same time with NUnit.', packages: [], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('nuget', 'DotNetEnv', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const seleniumNodeExtras = (): ExtraDef[] => [
  { id: 'retries', label: 'Retries in CI', description: 'Retry a failed test twice when it runs in CI.', packages: [], defaultOn: true },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('npm', 'dotenv', '18.0.10', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const rubyExtras = (): ExtraDef[] => [
  { id: 'junit-report', label: 'JUnit XML report', description: 'Write results as JUnit XML, which CI systems can show.', packages: [pkg('rubygems', 'rspec_junit_formatter', '0.8.0', 'JUnit XML output for RSpec')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('rubygems', 'dotenv', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...ciExtras,
];

const mavenPlugins = () => [
  pkg('maven', 'org.junit.jupiter:junit-jupiter', '6.1.3', 'Test framework', true),
  pkg('maven', 'org.apache.maven.plugins:maven-surefire-plugin', '3.6.1', 'Runs the tests in Maven', true),
  pkg('maven', 'org.apache.maven.plugins:maven-compiler-plugin', '3.16.0', 'Compiles the code in Maven', true),
];

const nunitPackages = () => [
  pkg('nuget', 'NUnit', '4.6.1', 'Test framework', true),
  pkg('nuget', 'NUnit3TestAdapter', '6.4.0', 'Runs NUnit tests in dotnet test', true),
  pkg('nuget', 'Microsoft.NET.Test.Sdk', '18.13.0', 'Test platform for dotnet test', true),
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
    id: 'playwright-java',
    framework: 'playwright',
    language: 'java',
    languageLabel: 'Java',
    runner: 'junit5',
    runnerLabel: 'JUnit 5 + Maven',
    packages: [
      pkg('maven', 'com.microsoft.playwright:playwright', '1.65.2', 'Browser automation; downloads its browsers on first run', true),
      ...mavenPlugins(),
    ],
    extras: javaExtras(),
    browsers: playwrightBrowsers,
    defaultBrowsers: ['chromium'],
  },
  {
    id: 'playwright-csharp',
    framework: 'playwright',
    language: 'csharp',
    languageLabel: 'C#',
    runner: 'nunit',
    runnerLabel: 'NUnit + .NET',
    packages: [
      pkg('nuget', 'Microsoft.Playwright', '1.65.2', 'Browser automation', true),
      ...nunitPackages(),
    ],
    extras: csharpExtras(),
    browsers: playwrightBrowsers,
    defaultBrowsers: ['chromium'],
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
      ...mavenPlugins(),
    ],
    extras: javaExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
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
    id: 'selenium-csharp',
    framework: 'selenium',
    language: 'csharp',
    languageLabel: 'C#',
    runner: 'nunit',
    runnerLabel: 'NUnit + .NET',
    packages: [
      pkg('nuget', 'Selenium.WebDriver', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
      ...nunitPackages(),
    ],
    extras: csharpExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
  },
  {
    id: 'selenium-javascript',
    framework: 'selenium',
    language: 'javascript',
    languageLabel: 'JavaScript',
    runner: 'mocha',
    runnerLabel: 'Mocha',
    packages: [
      pkg('npm', 'selenium-webdriver', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
      pkg('npm', 'mocha', '12.0.3', 'Test runner', true),
    ],
    extras: seleniumNodeExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
  },
  {
    id: 'selenium-typescript',
    framework: 'selenium',
    language: 'typescript',
    languageLabel: 'TypeScript',
    runner: 'mocha',
    runnerLabel: 'Mocha',
    packages: [
      pkg('npm', 'selenium-webdriver', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
      pkg('npm', 'mocha', '12.0.3', 'Test runner', true),
      pkg('npm', 'tsx', '4.23.15', 'Runs TypeScript tests without a build step', true),
      pkg('npm', 'typescript', '7.0.2', 'TypeScript type checking', true),
      pkg('npm', '@types/mocha', '10.0.10', 'Type definitions for Mocha', true),
      pkg('npm', '@types/selenium-webdriver', '4.35.7', 'Type definitions for selenium-webdriver', true),
      pkg('npm', '@types/node', '26.6.12', 'Type definitions for Node.js', true),
    ],
    extras: seleniumNodeExtras(),
    browsers: seleniumBrowsers,
    defaultBrowsers: ['chrome'],
  },
  {
    id: 'selenium-ruby',
    framework: 'selenium',
    language: 'ruby',
    languageLabel: 'Ruby',
    runner: 'rspec',
    runnerLabel: 'RSpec',
    packages: [
      pkg('rubygems', 'selenium-webdriver', '4.55.0', 'Browser automation; Selenium Manager gets the drivers', true),
      pkg('rubygems', 'rspec', '3.13.2', 'Test framework', true),
    ],
    extras: rubyExtras(),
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
