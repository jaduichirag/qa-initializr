import type { Combo, ExtraDef, Framework, PackageDef, PatternDef, PatternId, Registry } from './types.ts';

function pkg(registry: Registry, name: string, fallbackVersion: string, description: string, required = false): PackageDef {
  return { registry, name, fallbackVersion, description, required };
}

/** Every pattern, with a description that fits all languages. */
export const patternInfo: Record<PatternId, { label: string, description: string }> = {
  'pom': { label: 'Page Object Model', description: 'Each page of the app is a class with its locators and actions. Tests call these classes.' },
  'data-driven': { label: 'Data-driven', description: 'One test runs once for each row of test data in JSON and CSV files.' },
  'keyword-driven': { label: 'Keyword-driven', description: 'Tests are tables of keywords (open, type, click, verify) in CSV files, so people who do not code can write them.' },
  'hybrid': { label: 'Hybrid', description: 'Page objects, test data and business keywords together, as in many company frameworks.' },
  'bdd': { label: 'BDD (Gherkin)', description: 'Scenarios in plain English with Given, When and Then, backed by step code and page objects.' },
};

export const patternOrder: PatternId[] = ['pom', 'data-driven', 'keyword-driven', 'hybrid', 'bdd'];

function pattern(id: PatternId, packages: PackageDef[] = []): PatternDef {
  return { id, ...patternInfo[id], packages };
}

const playwrightNodePatterns = (): PatternDef[] => {
  const csv = () => [pkg('npm', 'csv-parse', '7.0.3', 'Reads CSV files of test data or keywords', true)];
  return [
    pattern('pom'),
    pattern('data-driven', csv()),
    pattern('keyword-driven', csv()),
    pattern('hybrid', csv()),
    pattern('bdd', [pkg('npm', 'playwright-bdd', '9.2.1', 'Runs Gherkin feature files with Playwright Test', true)]),
  ];
};

/** Every pattern. Data-driven, keyword-driven and hybrid may need a package that reads files; BDD needs its runner. */
const allPatterns = (files: PackageDef[], bdd: PackageDef[]): PatternDef[] => [
  pattern('pom'),
  pattern('data-driven', files),
  pattern('keyword-driven', files),
  pattern('hybrid', files),
  pattern('bdd', bdd),
];

const pythonPatterns = () => allPatterns([], [pkg('pypi', 'pytest-bdd', '9.0.1', 'Runs Gherkin feature files with pytest', true)]);

const javaPatterns = () => allPatterns(
  [pkg('maven', 'com.fasterxml.jackson.core:jackson-databind', '2.23.1', 'Reads JSON test data and the object repository', true)],
  [pkg('maven', 'io.cucumber:cucumber-java', '8.1.0', 'Runs Gherkin feature files; FeaturesTest starts it from JUnit', true)]);

const dotnetPatterns = () => allPatterns(
  [],
  [pkg('nuget', 'Reqnroll.NUnit', '3.3.4', 'Runs Gherkin feature files as NUnit tests', true)]);

const rubyPatterns = () => allPatterns(
  [pkg('rubygems', 'csv', '3.3.7', 'Reads CSV test data; a bundled gem since Ruby 3.4', true)],
  [pkg('rubygems', 'cucumber', '12.0.1', 'Runs Gherkin feature files', true)]);

const seleniumNodePatterns = () => allPatterns(
  [pkg('npm', 'csv-parse', '7.0.3', 'Reads CSV files of test data or keywords', true)],
  [pkg('npm', '@cucumber/cucumber', '13.3.0', 'Runs Gherkin feature files', true)]);

/** Extras that every combination has. The packages are those that an extra needs in that language. */
const commonExtras = (needs: { junit?: PackageDef[], api?: PackageDef[], selenium?: boolean } = {}): ExtraDef[] => [
  { id: 'saved-login', label: 'Saved login', description: 'Log in once in each run, and start every test logged in.', packages: [], defaultOn: false, feature: true },
  { id: 'api-tests', label: 'API tests', description: 'Call the API of your app: to test it, or to make the data that a test needs.', packages: needs.api ?? [], defaultOn: false, feature: true },
  { id: 'remote-browsers', label: 'Remote browsers', description: needs.selenium
    ? 'Run the browsers on Selenium Grid or a service such as BrowserStack, with REMOTE_URL.'
    : 'Run the browsers on a Playwright server or a service such as BrowserStack, with REMOTE_URL.', packages: [], defaultOn: false, feature: true },
  { id: 'docker', label: 'Docker', description: 'Run the tests in containers, with docker compose and nothing else to install.', packages: [], defaultOn: false, feature: true },
  ...ciExtras,
  { id: 'jenkins', label: 'Jenkins', description: 'A Jenkinsfile that runs the tests and shows their results.', packages: needs.junit ?? [], defaultOn: false, feature: true },
  { id: 'gitlab-ci', label: 'GitLab CI', description: 'A .gitlab-ci.yml file that runs the tests on every push.', packages: needs.junit ?? [], defaultOn: false, feature: true },
];

const ciExtras: ExtraDef[] = [
  { id: 'github-actions', label: 'GitHub Actions', description: 'A workflow that runs the tests on every push and pull request.', packages: [], defaultOn: true },
  { id: 'azure-pipelines', label: 'Azure Pipelines', description: 'An azure-pipelines.yml file that runs the tests in Azure DevOps.', packages: [], defaultOn: false },
];

const playwrightNodeExtras = (): ExtraDef[] => [
  { id: 'retries', label: 'Retries in CI', description: 'Retry a failed test twice when it runs in CI.', packages: [], defaultOn: true },
  { id: 'allure', label: 'Allure report', description: 'Write results for an Allure report.', packages: [pkg('npm', 'allure-playwright', '3.16.0', 'Allure reporter for Playwright Test')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('npm', 'dotenv', '18.0.10', 'Loads a .env file')], defaultOn: true },
  ...commonExtras(),
];

const pythonExtras = (selenium: boolean): ExtraDef[] => [
  { id: 'html-report', label: 'HTML report', description: 'Write a single-file HTML report.', packages: [pkg('pypi', 'pytest-html', '4.2.0', 'HTML report for pytest')], defaultOn: true },
  { id: 'parallel', label: 'Parallel runs', description: 'Run tests on several CPU cores with -n auto.', packages: [pkg('pypi', 'pytest-xdist', '3.8.0', 'Parallel test runs for pytest')], defaultOn: false },
  { id: 'retries', label: 'Retries', description: 'Rerun a failed test with --reruns 2.', packages: [pkg('pypi', 'pytest-rerunfailures', '16.7', 'Reruns failed tests')], defaultOn: false },
  { id: 'allure', label: 'Allure report', description: 'Write results for an Allure report.', packages: [pkg('pypi', 'allure-pytest', '2.16.2', 'Allure plugin for pytest')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('pypi', 'python-dotenv', '1.2.4', 'Loads a .env file')], defaultOn: true },
  ...commonExtras({ selenium, api: [pkg('pypi', 'requests', '2.34.2', 'Calls the API of the app')] }),
];

const javaExtras = (selenium: boolean): ExtraDef[] => [
  ...(selenium ? [{ id: 'selenide', label: 'Selenide', description: 'Write page objects and checks with Selenide, which waits for elements by itself.', packages: [pkg('maven', 'com.codeborne:selenide', '7.19.3', 'Shorter Selenium code in Java: waits by itself, and saves the page when a check fails')], defaultOn: false }] : []),
  { id: 'parallel', label: 'Parallel runs', description: 'Run test classes at the same time with JUnit.', packages: [], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('maven', 'io.github.cdimascio:dotenv-java', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...commonExtras({ selenium, api: [pkg('maven', 'com.fasterxml.jackson.core:jackson-databind', '2.23.1', 'Reads the JSON answers of the API')] }),
];

const csharpExtras = (selenium: boolean): ExtraDef[] => [
  ...(selenium ? [{ id: 'atata', label: 'Atata', description: 'Write page objects and checks with Atata, which waits for elements by itself.', packages: [pkg('nuget', 'Atata', '4.1.0', 'Fluent page objects in C#: waits by itself, and logs each step of a test')], defaultOn: false }] : []),
  { id: 'parallel', label: 'Parallel runs', description: 'Run test fixtures at the same time with NUnit.', packages: [], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('nuget', 'DotNetEnv', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...commonExtras({ selenium, junit: [pkg('nuget', 'JunitXml.TestLogger', '8.1.0', 'Writes results as JUnit XML, which Jenkins and GitLab show')] }),
];

const seleniumNodeExtras = (): ExtraDef[] => [
  { id: 'retries', label: 'Retries in CI', description: 'Retry a failed test twice when it runs in CI.', packages: [], defaultOn: true },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('npm', 'dotenv', '18.0.10', 'Loads a .env file')], defaultOn: true },
  ...commonExtras({ selenium: true }),
];

const rubyExtras = (): ExtraDef[] => [
  { id: 'junit-report', label: 'JUnit XML report', description: 'Write results as JUnit XML, which CI systems can show.', packages: [pkg('rubygems', 'rspec_junit_formatter', '0.8.0', 'JUnit XML output for RSpec')], defaultOn: false },
  { id: 'dotenv', label: '.env config', description: 'Read BASE_URL and other settings from a .env file.', packages: [pkg('rubygems', 'dotenv', '3.2.0', 'Loads a .env file')], defaultOn: true },
  ...commonExtras({ selenium: true, junit: [pkg('rubygems', 'rspec_junit_formatter', '0.8.0', 'JUnit XML output for RSpec')] }),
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
    patterns: playwrightNodePatterns(),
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
    patterns: playwrightNodePatterns(),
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
    patterns: pythonPatterns(),
    extras: pythonExtras(false),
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
    patterns: javaPatterns(),
    extras: javaExtras(false),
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
    patterns: dotnetPatterns(),
    extras: csharpExtras(false),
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
    patterns: javaPatterns(),
    extras: javaExtras(true),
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
    patterns: pythonPatterns(),
    extras: pythonExtras(true),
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
    patterns: dotnetPatterns(),
    extras: csharpExtras(true),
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
    patterns: seleniumNodePatterns(),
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
    patterns: seleniumNodePatterns(),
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
    patterns: rubyPatterns(),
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

/** Every package that the combo can install: the required ones and those of all patterns and extras. */
export function allPackages(combo: Combo): PackageDef[] {
  const all = [...combo.packages, ...combo.patterns.flatMap(p => p.packages), ...combo.extras.flatMap(e => e.packages)];
  return all.filter((p, i) => all.findIndex(q => q.name === p.name) === i);
}

/** The packages that are always on for a pattern: the combo's own and the pattern's. */
export function basePackages(combo: Combo, pattern: PatternId): PackageDef[] {
  return [...combo.packages, ...(combo.patterns.find(p => p.id === pattern)?.packages ?? [])];
}
