import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { pythonScreenshots } from './failureScreenshots.ts';
import { pythonPattern } from './patternsPython.ts';
import { azurePipeline, baseUrlNote, fileCollector, layoutFromFiles, samplesOn, yourAppUrl, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';
import { applyOptions } from './options.ts';
import { applyPipelines } from './pipelines.ts';

function addopts(config: ProjectConfig): string[] {
  const opts: string[] = [];
  if (config.framework === 'playwright')
    opts.push(...config.browsers.map(b => `--browser ${b}`), '--screenshot=only-on-failure');
  if (has(config, 'html-report'))
    opts.push('--html=reports/report.html --self-contained-html');
  if (has(config, 'parallel'))
    opts.push('-n auto');
  if (has(config, 'retries'))
    opts.push('--reruns 2');
  if (has(config, 'allure'))
    opts.push('--alluredir=allure-results');
  return opts;
}

const baseUrlFixture = (config: ProjectConfig) => samplesOn(config) ? `@pytest.fixture(scope="session")
def base_url():
    """The app under test. Set BASE_URL${has(config, 'dotenv') ? ' in .env' : ''} to test your own app.

    Without it, the tests open the demo page in demo-site/.
    """
    return os.getenv("BASE_URL") or (Path(__file__).parent / "demo-site").as_uri() + "/"
` : `@pytest.fixture(scope="session")
def base_url():
    """The app under test. Set BASE_URL${has(config, 'dotenv') ? ' in .env' : ''} to the address of your app."""
    return os.getenv("BASE_URL") or "${yourAppUrl}"
`;

function playwrightConftest(config: ProjectConfig): string {
  return `import os
${samplesOn(config) ? 'from pathlib import Path\n' : ''}
import pytest
${has(config, 'dotenv') ? 'from dotenv import load_dotenv\n' : ''}${samplesOn(config) ? 'from playwright.sync_api import Page\n\nfrom pages.login_page import LoginPage\n' : ''}${has(config, 'dotenv') ? '\nload_dotenv()\n' : ''}

${baseUrlFixture(config)}${samplesOn(config) ? `
@pytest.fixture
def login_page(page: Page) -> LoginPage:
    return LoginPage(page)
` : ''}`;
}

function seleniumConftest(config: ProjectConfig): string {
  return `import os
import re
from pathlib import Path

import pytest
${has(config, 'dotenv') ? 'from dotenv import load_dotenv\n' : ''}from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.remote.webdriver import WebDriver
${samplesOn(config) ? '\nfrom pages.login_page import LoginPage\n' : ''}${has(config, 'dotenv') ? '\nload_dotenv()\n' : ''}
# Each test runs once in each of these browsers.
BROWSERS = [${config.browsers.map(b => `"${b}"`).join(', ')}]


def _headless() -> bool:
    # Headless in CI; set HEADLESS=false to watch the browser.
    default = "true" if os.getenv("CI") else "false"
    return os.getenv("HEADLESS", default).lower() == "true"


def _create_driver(name: str) -> WebDriver:
    # Selenium Manager downloads the right driver, so no driver setup is needed.
    if name == "chrome":
        options = webdriver.ChromeOptions()
        if _headless():
            options.add_argument("--headless=new")
        return webdriver.Chrome(options=options)
    if name == "firefox":
        options = webdriver.FirefoxOptions()
        if _headless():
            options.add_argument("-headless")
        return webdriver.Firefox(options=options)
    if name == "edge":
        options = webdriver.EdgeOptions()
        if _headless():
            options.add_argument("--headless=new")
        return webdriver.Edge(options=options)
    raise ValueError(f"Unknown browser: {name}")


${baseUrlFixture(config)}

@pytest.fixture(params=BROWSERS)
def driver(request):
    driver = _create_driver(request.param)
    yield driver
    driver.quit()

${pythonScreenshots.trimEnd()}
${samplesOn(config) ? `

@pytest.fixture
def login_page(driver: WebDriver, base_url: str) -> LoginPage:
    return LoginPage(driver, base_url)
` : ''}`;
}

function playwrightPages(): Record<string, string> {
  return {
    'pages/base_page.py': `from playwright.sync_api import Page


class BasePage:
    """Code that every page object shares."""

    def __init__(self, page: Page) -> None:
        self.page = page

    def open(self, path: str) -> None:
        """Opens a path relative to the base_url fixture."""
        self.page.goto(path)
`,
    'pages/login_page.py': `from playwright.sync_api import Page

from pages.base_page import BasePage


class LoginPage(BasePage):
    def __init__(self, page: Page) -> None:
        super().__init__(page)
        self.username = page.get_by_label("Username")
        self.password = page.get_by_label("Password")
        self.submit = page.get_by_role("button", name="Log in")
        self.message = page.get_by_role("status")

    def goto(self) -> None:
        self.open("login.html")

    def login(self, username: str, password: str) -> None:
        self.username.fill(username)
        self.password.fill(password)
        self.submit.click()
`,
    'tests/test_login.py': `import pytest
from playwright.sync_api import expect

from pages.login_page import LoginPage


@pytest.fixture(autouse=True)
def open_login_page(login_page: LoginPage) -> None:
    login_page.goto()


def test_logs_in_with_the_right_password(login_page: LoginPage) -> None:
    login_page.login("${demoUser}", "${demoPassword}")
    expect(login_page.message).to_have_text("${successText}")


def test_shows_an_error_for_a_wrong_password(login_page: LoginPage) -> None:
    login_page.login("${demoUser}", "wrong-password")
    expect(login_page.message).to_have_text("${errorText}")
`,
  };
}

function seleniumPages(): Record<string, string> {
  return {
    'pages/base_page.py': `from urllib.parse import urljoin

from selenium.webdriver.remote.webdriver import WebDriver
from selenium.webdriver.remote.webelement import WebElement
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

Locator = tuple[str, str]


class BasePage:
    """Code that every page object shares."""

    def __init__(self, driver: WebDriver, base_url: str, timeout: float = 10) -> None:
        self.driver = driver
        self.base_url = base_url
        self.wait = WebDriverWait(driver, timeout)

    def open(self, path: str) -> None:
        """Opens a path relative to the base_url fixture."""
        self.driver.get(urljoin(self.base_url, path))

    def find(self, locator: Locator) -> WebElement:
        return self.wait.until(EC.visibility_of_element_located(locator))

    def type(self, locator: Locator, text: str) -> None:
        element = self.find(locator)
        element.clear()
        element.send_keys(text)

    def click(self, locator: Locator) -> None:
        self.wait.until(EC.element_to_be_clickable(locator)).click()

    def wait_for_text(self, locator: Locator, text: str) -> bool:
        return self.wait.until(EC.text_to_be_present_in_element(locator, text))
`,
    'pages/login_page.py': `from selenium.webdriver.common.by import By

from pages.base_page import BasePage


class LoginPage(BasePage):
    USERNAME = (By.ID, "username")
    PASSWORD = (By.ID, "password")
    SUBMIT = (By.CSS_SELECTOR, "button[type=submit]")
    MESSAGE = (By.ID, "message")

    def goto(self) -> None:
        self.open("login.html")

    def login(self, username: str, password: str) -> None:
        self.type(self.USERNAME, username)
        self.type(self.PASSWORD, password)
        self.click(self.SUBMIT)

    def message_is(self, text: str) -> bool:
        return self.wait_for_text(self.MESSAGE, text)
`,
    'tests/test_login.py': `import pytest

from pages.login_page import LoginPage


@pytest.fixture(autouse=True)
def open_login_page(login_page: LoginPage) -> None:
    login_page.goto()


def test_logs_in_with_the_right_password(login_page: LoginPage) -> None:
    login_page.login("${demoUser}", "${demoPassword}")
    assert login_page.message_is("${successText}")


def test_shows_an_error_for_a_wrong_password(login_page: LoginPage) -> None:
    login_page.login("${demoUser}", "wrong-password")
    assert login_page.message_is("${errorText}")
`,
  };
}

export function pythonFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const playwright = config.framework === 'playwright';
  const { files, add, finish } = fileCollector(config);

  add('requirements.txt', Object.keys(config.packages).sort().map(name => `${name}==${config.packages[name]}`).join('\n') + '\n');
  const opts = addopts(config);
  add('pytest.ini', `[pytest]
testpaths = tests
pythonpath = .
${opts.length ? `addopts = ${opts.join(' ')}\n` : ''}`);
  add('conftest.py', playwright ? playwrightConftest(config) : seleniumConftest(config));
  add('pages/__init__.py', '');
  const pattern = pythonPattern(config);
  for (const [path, content] of Object.entries(playwright ? playwrightPages() : seleniumPages())) {
    // The other patterns have tests of their own.
    if (config.pattern === 'pom' || !path.startsWith('tests/'))
      add(path, content);
  }
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);
  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample(config));
  add('.gitignore', `.venv/
__pycache__/
.pytest_cache/
reports/
allure-results/
test-results/
.env
`);

  const installBrowsers = playwright ? `python -m playwright install --with-deps ${config.browsers.join(' ')}` : '';
  const uploadReport = has(config, 'html-report');
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: python -m pip install -r requirements.txt
${installBrowsers ? `      - run: ${installBrowsers}\n` : ''}      - run: python -m pytest
${uploadReport ? `      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: test-report
          path: reports/
          retention-days: 14
` : ''}`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - task: UsePythonVersion@0
    inputs:
      versionSpec: '3.12'
  - script: python -m pip install -r requirements.txt
    displayName: Install packages
${installBrowsers ? `  - script: ${installBrowsers}\n    displayName: Install browsers\n` : ''}  - script: python -m pytest
    displayName: Run tests
${uploadReport ? `  - task: PublishPipelineArtifact@1
    condition: succeededOrFailed()
    inputs:
      targetPath: reports
      artifact: test-report
` : ''}`));
  }

  applyOptions(config, files);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: [
      'python -m venv .venv',
      '# Windows: .venv\\Scripts\\activate    macOS and Linux: source .venv/bin/activate',
      'python -m pip install -r requirements.txt',
      ...(playwright ? [`python -m playwright install ${config.browsers.join(' ')}`] : []),
    ],
    test: playwright ? 'python -m pytest\npython -m pytest --headed' : 'python -m pytest\n# Set HEADLESS=true to hide the browser.',
    layout: layoutFromFiles(files.map(f => f.path)),
    baseUrlNote: baseUrlNote(config, 'LoginPage.goto()'),
    ...(pattern.readme ? { pattern: pattern.readme } : {}),
  }));
  return files;
}
