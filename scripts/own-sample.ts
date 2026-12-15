// Writes a Selenium project "of its own" (not made by qa-initializr) in a language, then adds test
// cases to it the way Project home does, for CI to compile or load: node scripts/own-sample.ts <language> <folder>
import fs from 'node:fs';
import path from 'node:path';
import { combos } from '../packages/core/src/catalog.ts';
import { defaultConfig } from '../packages/core/src/config.ts';
import { addTestCases } from '../packages/core/src/workspace.ts';

const [language, dir] = process.argv.slice(2);
const samples: Record<string, Record<string, string>> = {
  java: {
    'pom.xml': `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>com.acme</groupId><artifactId>own</artifactId><version>1</version>
<properties><maven.compiler.release>17</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies>
<dependency><groupId>org.seleniumhq.selenium</groupId><artifactId>selenium-java</artifactId><version>4.27.0</version></dependency>
<dependency><groupId>org.testng</groupId><artifactId>testng</artifactId><version>7.10.2</version><scope>test</scope></dependency>
</dependencies></project>
`,
    'src/test/java/com/acme/base/BaseTest.java': 'package com.acme.base;\n\nimport org.openqa.selenium.WebDriver;\nimport org.openqa.selenium.chrome.ChromeDriver;\nimport org.testng.annotations.AfterMethod;\nimport org.testng.annotations.BeforeMethod;\n\npublic class BaseTest {\n  protected WebDriver driver;\n\n  @BeforeMethod\n  public void setUp() {\n    driver = new ChromeDriver();\n  }\n\n  @AfterMethod\n  public void tearDown() {\n    driver.quit();\n  }\n}\n',
    'src/test/java/com/acme/pages/LoginPage.java': 'package com.acme.pages;\n\npublic class LoginPage {\n}\n',
    'src/test/java/com/acme/tests/LoginTest.java': 'package com.acme.tests;\n\nimport com.acme.base.BaseTest;\nimport org.testng.annotations.Test;\n\npublic class LoginTest extends BaseTest {\n  @Test\n  public void opens() {\n    driver.get("about:blank");\n  }\n}\n',
  },
  python: {
    'conftest.py': 'import pytest\nfrom selenium import webdriver\n\n\n@pytest.fixture\ndef browser():\n    driver = webdriver.Chrome()\n    yield driver\n    driver.quit()\n',
    'pages/__init__.py': '',
    'pages/login_page.py': 'class LoginPage:\n    pass\n',
    'tests/test_login.py': 'from pages.login_page import LoginPage\n\n\ndef test_login(browser):\n    LoginPage()\n',
  },
  csharp: {
    'Own.Tests.csproj': '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <IsPackable>false</IsPackable>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />\n    <PackageReference Include="NUnit" Version="4.2.2" />\n    <PackageReference Include="NUnit3TestAdapter" Version="4.6.0" />\n    <PackageReference Include="Selenium.WebDriver" Version="4.27.0" />\n  </ItemGroup>\n</Project>\n',
    'Base/BaseTest.cs': 'using NUnit.Framework;\nusing OpenQA.Selenium;\nusing OpenQA.Selenium.Chrome;\n\nnamespace Own.Tests.Base;\n\npublic abstract class BaseTest\n{\n    protected IWebDriver Driver { get; private set; } = null!;\n\n    [SetUp]\n    public void Start() => Driver = new ChromeDriver();\n\n    [TearDown]\n    public void Stop()\n    {\n        Driver.Quit();\n        Driver.Dispose();\n    }\n}\n',
    'Pages/LoginPage.cs': 'namespace Own.Tests.Pages;\n\npublic class LoginPage\n{\n}\n',
    'Tests/LoginTests.cs': 'using NUnit.Framework;\nusing Own.Tests.Base;\n\nnamespace Own.Tests.Tests;\n\n[TestFixture]\n[Parallelizable]\npublic class LoginTests : BaseTest\n{\n    [Test]\n    public void Opens() => Driver.Navigate().GoToUrl("about:blank");\n}\n',
  },
  javascript: {
    'package.json': '{ "name": "own", "private": true, "scripts": { "test": "mocha" }, "dependencies": { "mocha": "^10.8.2", "selenium-webdriver": "^4.27.0" } }\n',
    'support/driver.js': "const { Builder } = require('selenium-webdriver');\n\nasync function buildDriver() {\n  return new Builder().forBrowser('chrome').build();\n}\n\nmodule.exports = { buildDriver };\n",
    'test/pages/LoginPage.js': 'class LoginPage {}\nmodule.exports = { LoginPage };\n',
    'test/login.spec.js': "const { buildDriver } = require('../support/driver');\n\ndescribe('login', () => {\n  it('opens', async () => {\n    const driver = await buildDriver();\n    await driver.quit();\n  });\n});\n",
  },
  'javascript-esm': {
    'package.json': '{ "name": "own", "private": true, "type": "module", "dependencies": { "mocha": "^10.8.2", "selenium-webdriver": "^4.27.0" } }\n',
    'support/driver.js': "import { Builder } from 'selenium-webdriver';\n\nexport async function getDriver() {\n  return new Builder().forBrowser('chrome').build();\n}\n",
    'test/login.spec.js': "import { getDriver } from '../support/driver.js';\n\nit('opens', async () => {\n  const driver = await getDriver();\n  await driver.quit();\n});\n",
  },
  typescript: {
    'package.json': '{ "name": "own", "private": true, "type": "commonjs", "devDependencies": { "@types/mocha": "^10.0.10", "@types/node": "^22.10.0", "@types/selenium-webdriver": "^4.1.27", "mocha": "^10.8.2", "selenium-webdriver": "^4.27.0", "typescript": "^5.7.2" } }\n',
    'tsconfig.json': '{ "compilerOptions": { "target": "ES2022", "module": "commonjs", "strict": true, "esModuleInterop": true, "skipLibCheck": true, "types": ["mocha", "node"] }, "include": ["**/*.ts"] }\n',
    'e2e/support/driver.ts': "import { Builder, type WebDriver } from 'selenium-webdriver';\n\nexport async function createDriver(): Promise<WebDriver> {\n  return new Builder().forBrowser('chrome').build();\n}\n",
    'e2e/pages/LoginPage.ts': 'export class LoginPage {}\n',
    'e2e/specs/login.test.ts': "import { createDriver } from '../support/driver';\n\ndescribe('login', () => {\n  it('opens', async () => {\n    const driver = await createDriver();\n    await driver.quit();\n  });\n});\n",
  },
  ruby: {
    'Gemfile': "source 'https://rubygems.org'\ngem 'rspec'\ngem 'selenium-webdriver'\n",
    'spec/spec_helper.rb': "require 'selenium-webdriver'\n\nRSpec.configure do |config|\n  config.before { @driver = Selenium::WebDriver.for(:chrome) }\n  config.after { @driver&.quit }\nend\n",
    'lib/pages/login_page.rb': "class LoginPage\nend\n",
    'spec/login_spec.rb': "require 'spec_helper'\n\nRSpec.describe 'login' do\n  it 'opens' do\n    @driver.navigate.to('about:blank')\n  end\nend\n",
  },
};

// Playwright projects of their own, named playwright-<language>.
Object.assign(samples, {
  'playwright-java': {
    'pom.xml': `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>com.acme</groupId><artifactId>own</artifactId><version>1</version>
<properties><maven.compiler.release>17</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies>
<dependency><groupId>com.microsoft.playwright</groupId><artifactId>playwright</artifactId><version>1.49.0</version></dependency>
<dependency><groupId>org.testng</groupId><artifactId>testng</artifactId><version>7.10.2</version><scope>test</scope></dependency>
</dependencies></project>
`,
    'src/test/java/com/acme/pages/LoginPage.java': 'package com.acme.pages;\n\npublic class LoginPage {\n}\n',
    'src/test/java/com/acme/tests/LoginTest.java': 'package com.acme.tests;\n\nimport com.microsoft.playwright.Playwright;\nimport org.testng.annotations.Test;\n\npublic class LoginTest {\n  @Test\n  public void opens() {\n    try (Playwright playwright = Playwright.create()) {\n    }\n  }\n}\n',
  },
  'playwright-csharp': {
    'Own.Tests.csproj': '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <IsPackable>false</IsPackable>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />\n    <PackageReference Include="Microsoft.Playwright" Version="1.49.0" />\n    <PackageReference Include="NUnit" Version="4.2.2" />\n    <PackageReference Include="NUnit3TestAdapter" Version="4.6.0" />\n  </ItemGroup>\n</Project>\n',
    'Pages/LoginPage.cs': 'namespace Own.Tests.Pages;\n\npublic class LoginPage\n{\n}\n',
    'Specs/LoginTests.cs': 'using NUnit.Framework;\n\nnamespace Own.Tests.Specs;\n\npublic class LoginTests\n{\n    [Test]\n    public void Opens() { }\n}\n',
  },
  'playwright-typescript': {
    'package.json': '{ "name": "own", "private": true, "devDependencies": { "@playwright/test": "^1.49.0", "@types/node": "^22.10.0", "typescript": "^5.7.2" } }\n',
    'tsconfig.json': '{ "compilerOptions": { "target": "ES2022", "module": "commonjs", "strict": true, "esModuleInterop": true, "skipLibCheck": true }, "include": ["**/*.ts"] }\n',
    'playwright.config.ts': "import { defineConfig } from '@playwright/test';\n\nexport default defineConfig({\n  testDir: './e2e',\n});\n",
    'e2e/fixtures.ts': "import { test as base } from '@playwright/test';\n\nexport const test = base.extend<{ user: string }>({\n  user: async ({}, use) => use('admin'),\n});\nexport { expect } from '@playwright/test';\n",
    'e2e/specs/home.test.ts': "import { test, expect } from '../fixtures';\n\ntest('opens', async ({ page, user }) => {\n  await page.goto('about:blank');\n  expect(user).toBe('admin');\n});\n",
    'e2e/pages/HomePage.ts': 'export class HomePage {}\n',
  },
  'playwright-javascript': {
    'package.json': '{ "name": "own", "private": true, "type": "module", "devDependencies": { "@playwright/test": "^1.49.0" } }\n',
    'playwright.config.js': "import { defineConfig } from '@playwright/test';\n\nexport default defineConfig({ testDir: 'specs' });\n",
    'specs/home.spec.js': "import { test, expect } from '@playwright/test';\n\ntest('opens', async ({ page }) => {\n  await page.goto('about:blank');\n});\n",
  },
  'playwright-python': {
    'requirements.txt': 'pytest-playwright\n',
    'conftest.py': '',
    'ui/pages/__init__.py': '',
    'ui/pages/home_page.py': 'class HomePage:\n    pass\n',
    'ui/tests/test_home.py': 'from playwright.sync_api import Page\n\nfrom ui.pages.home_page import HomePage\n\n\ndef test_home(page: Page) -> None:\n    HomePage()\n',
  },
});

const files = samples[language];
if (!files)
  throw new Error(`No sample for ${language}.`);
fs.rmSync(dir, { recursive: true, force: true });
for (const [file, content] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
}
const combo = combos.find(c => c.id === (language.startsWith('playwright-') ? language : `selenium-${language.replace(/-esm$/, '')}`))!;
const library = JSON.parse(fs.readFileSync(new URL('../packages/core/test/fixtures/demo-library.json', import.meta.url), 'utf8'));
const testCases = JSON.parse(fs.readFileSync(new URL('../packages/core/test/fixtures/demo-test-cases.json', import.meta.url), 'utf8'));
// A test case with a data table, a hover, a drag and an upload, too.
testCases.push({
  title: 'Log in as each user',
  steps: [
    { action: 'open', value: '/login' },
    { action: 'fill', target: 'label:Username', value: '${username}' },
    { action: 'hover', target: 'role:button:Log in' },
    { action: 'dragTo', target: 'css:#a', value: 'css:#b' },
    { action: 'upload', target: 'label:Photo', value: 'test-data/photo.png' },
    { action: 'expectText', target: 'role:status', value: 'Welcome' },
  ],
  data: { columns: ['username'], rows: [['admin'], ['guest']] },
});
// Suites and folders, with the same title in two folders.
for (const folder of ['sign-in', 'sign-in/each user'])
  testCases.push({ ...testCases.at(-1), folder, tags: ['smoke', 'own_tag'] });
const result = addTestCases(dir, { ...defaultConfig(combo), projectName: 'own' }, combo, testCases, false, library);
console.log(result.notes.join('\n'));
console.log(result.files.map(f => f.path).join('\n'));
