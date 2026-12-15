import type { ProjectConfig } from '../types.ts';
import { helpers } from '../testcases.ts';
import { samplesOn } from './common.ts';
import { dataSamples, hybridSamples, keywordSamples, loginFeature, patternReadme, placeholders, sentences, type PatternPaths } from './patternShared.ts';

const r = String.raw;

/** The files of a design pattern for Python, with Playwright or Selenium and pytest. */
export interface LanguagePattern {
  files: Record<string, string>;
  readme: string;
}

const dataReader = r`"""Reads test data: JSON and CSV files, by default from test-data/."""
import csv
import json
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parent.parent / "test-data"


def read_json(file: str, folder: Path = DATA_DIR) -> Any:
    return json.loads((Path(folder) / file).read_text(encoding="utf-8"))


def read_csv(file: str, folder: Path = DATA_DIR) -> list[dict[str, str]]:
    """The rows of a CSV file. The first row has the column names."""
    with (Path(folder) / file).open(newline="", encoding="utf-8-sig") as f:
        return [{key.strip(): (value or "").strip() for key, value in row.items() if key} for row in csv.DictReader(f)]
`;

/** How Playwright finds an element by a target text. */
const playwrightLocate = r`def locate(page: Page, target: str) -> Locator:
    """Finds an element by a target such as label:Username, role:button:Log in, text:Welcome,
    placeholder:Search, testid:submit, xpath://h1 or a CSS selector."""
    match = re.match(r"^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$", target.strip(), re.IGNORECASE)
    if not match:
        return page.locator(target)
    by, rest = match.group(1).lower(), match.group(2).strip()
    if by == "label":
        return page.get_by_label(rest)
    if by == "text":
        return page.get_by_text(rest)
    if by == "placeholder":
        return page.get_by_placeholder(rest)
    if by == "testid":
        return page.get_by_test_id(rest)
    if by == "xpath":
        return page.locator(f"xpath={rest}")
    if by == "role":
        role, _, name = rest.partition(":")
        return page.get_by_role(role.strip().lower(), name=name.strip() or None)  # type: ignore[arg-type]
    return page.locator(rest)
`;

/** How Selenium finds an element by a target text: labels and roles become XPath. */
const seleniumBy = r`FIELD = "self::input or self::select or self::textarea"


def xpath_text(text: str) -> str:
    """An XPath string, also for text with both kinds of quotes."""
    if "'" not in text:
        return f"'{text}'"
    if '"' not in text:
        return f'"{text}"'
    return "concat(" + ", \"'\", ".join(f"'{part}'" for part in text.split("'")) + ")"


def by(target: str) -> Locator:
    """A locator for a target such as label:Username, role:button:Log in, text:Welcome,
    placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
    Selenium has no labels or roles, so they become XPath that finds the same elements."""
    match = re.match(r"^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$", target.strip(), re.IGNORECASE)
    if not match:
        return (By.CSS_SELECTOR, target.strip())
    kind, rest = match.group(1).lower(), match.group(2).strip()
    if kind == "css":
        return (By.CSS_SELECTOR, rest)
    if kind == "xpath":
        return (By.XPATH, rest)
    if kind == "testid":
        return (By.CSS_SELECTOR, f'[data-testid="{rest}"]')
    if kind == "placeholder":
        return (By.CSS_SELECTOR, f'[placeholder="{rest}"]')
    if kind == "role":
        role, _, name = rest.partition(":")
        role, name = role.strip().lower(), name.strip()
        if role in ("textbox", "checkbox", "combobox") and name:
            return by(f"label:{name}")
        paths = {
            "button": "//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']",
            "link": "//*[self::a[@href] or @role='link']",
            "heading": "//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']",
        }
        path = paths.get(role, f"//*[@role='{role}']")
        if name:
            v = xpath_text(name)
            path += f"[normalize-space()={v} or @aria-label={v} or @value={v}]"
        return (By.XPATH, path)
    v = xpath_text(rest)
    if kind == "label":
        return (By.XPATH, f"//*[{FIELD}][@id=//label[normalize-space()={v}]/@for or ancestor::label[normalize-space()={v}] or @aria-label={v}]")
    return (By.XPATH, f"//body//*[not(self::script or self::style)][contains(normalize-space(.), {v})][not(.//*[contains(normalize-space(.), {v})])]")
`;

function playwrightActions(): string {
  return r`"""The keywords: what each step does. Add your own here.

Each keyword gets the page, a target (such as label:Username, role:button:Log in or a CSS
selector) and a value.
"""
import re
from typing import Callable

from playwright.sync_api import Locator, Page, expect


` + playwrightLocate + r`

def _contains(text: str) -> "re.Pattern[str]":
    return re.compile(re.escape(text))


def _screenshot(page: Page, name: str) -> None:
    page.screenshot(path=f"screenshots/{name}" + ("" if re.search(r"\.(png|jpe?g)$", name, re.IGNORECASE) else ".png"))


def _accept(page: Page, target: str, text: str) -> None:
    # Playwright handles an alert with a handler set before the step that opens it.
    page.once("dialog", lambda dialog: dialog.accept(text) if text else dialog.accept())


Action = Callable[[Page, str, str], None]

KEYWORDS: dict[str, Action] = {
    "open": lambda page, t, v: page.goto(v),
    "type": lambda page, t, v: locate(page, t).fill(v),
    "click": lambda page, t, v: locate(page, t).click(),
    "select": lambda page, t, v: locate(page, t).select_option(v),
    "check": lambda page, t, v: locate(page, t).check(),
    "press": lambda page, t, v: locate(page, t).press(v) if t else page.keyboard.press(v),
    "verifyText": lambda page, t, v: expect(locate(page, t)).to_have_text(v),
    "verifyContains": lambda page, t, v: expect(locate(page, t)).to_contain_text(v),
    "verifyVisible": lambda page, t, v: expect(locate(page, t)).to_be_visible(),
    "verifyUrl": lambda page, t, v: expect(page).to_have_url(_contains(v)),
    # Waits up to the test's time limit, as a loading spinner can take longer than an expect.
    "waitUntilGone": lambda page, t, v: locate(page, t).wait_for(state="hidden"),
    "waitForPageLoad": lambda page, t, v: page.wait_for_load_state("load"),
    "doubleClick": lambda page, t, v: locate(page, t).dblclick(),
    "rightClick": lambda page, t, v: locate(page, t).click(button="right"),
    "hover": lambda page, t, v: locate(page, t).hover(),
    "clear": lambda page, t, v: locate(page, t).clear(),
    "uncheck": lambda page, t, v: locate(page, t).uncheck(),
    "upload": lambda page, t, v: locate(page, t).set_input_files(v),
    "scrollTo": lambda page, t, v: locate(page, t).scroll_into_view_if_needed(),
    "verifyHidden": lambda page, t, v: expect(locate(page, t)).to_be_hidden(),
    "verifyValue": lambda page, t, v: expect(locate(page, t)).to_have_value(v),
    "verifyTitle": lambda page, t, v: expect(page).to_have_title(_contains(v)),
    "verifyCount": lambda page, t, v: expect(locate(page, t)).to_have_count(int(float(v))),
    "verifyEnabled": lambda page, t, v: expect(locate(page, t)).to_be_enabled(),
    "verifyDisabled": lambda page, t, v: expect(locate(page, t)).to_be_disabled(),
    "verifyChecked": lambda page, t, v: expect(locate(page, t)).to_be_checked(),
    # The value is the element to drop on.
    "dragTo": lambda page, t, v: locate(page, t).drag_to(locate(page, v)),
    "waitUntilVisible": lambda page, t, v: locate(page, t).wait_for(state="visible"),
    "waitUntilClickable": lambda page, t, v: expect(locate(page, t)).to_be_enabled(timeout=30_000),
    "waitForText": lambda page, t, v: locate(page, t).filter(has_text=v).first.wait_for(),
    "waitForUrl": lambda page, t, v: page.wait_for_url(lambda url: v in url),
    "waitForTitle": lambda page, t, v: expect(page).to_have_title(_contains(v), timeout=30_000),
    # A fixed pause in seconds. Prefer a wait for something on the page.
    "pause": lambda page, t, v: page.wait_for_timeout(float(v) * 1000),
    "goBack": lambda page, t, v: page.go_back(),
    "goForward": lambda page, t, v: page.go_forward(),
    "reload": lambda page, t, v: page.reload(),
    # Comes before the step that opens the alert.
    "acceptAlert": _accept,
    "dismissAlert": lambda page, t, v: page.once("dialog", lambda dialog: dialog.dismiss()),
    "runScript": lambda page, t, v: page.evaluate(v),
    "screenshot": lambda page, t, v: _screenshot(page, v),
}


def run(page: Page, keyword: str, target: str = "", value: str = "") -> None:
    action = KEYWORDS.get(keyword)
    if action is None:
        raise KeyError(f'Unknown keyword "{keyword}". Known keywords: {", ".join(KEYWORDS)}.')
    action(page, target, value)
`;
}

function seleniumActions(): string {
  return r`"""The keywords: what each step does. Add your own here.

Each keyword gets the StepsPage, a target (such as label:Username, role:button:Log in or a CSS
selector) and a value. StepsPage waits for each element.
"""
import re
from typing import Callable

from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

from pages.base_page import Locator
from pages.steps_page import StepsPage

` + seleniumBy + r`

def _check(ok: bool, what: str) -> None:
    if not ok:
        raise AssertionError(what)


def _key(name: str) -> str:
    """A key by its Playwright name, such as Enter or ArrowDown, as Selenium has it: ENTER, ARROW_DOWN."""
    return re.sub(r"([a-z])([A-Z])", r"\1_\2", name).upper()


def _press(steps: StepsPage, target: str, key: str) -> None:
    if target:
        steps.press(by(target), _key(key))
    else:
        steps.driver.switch_to.active_element.send_keys(getattr(Keys, _key(key), key))


# Tables put the alert step before the step that opens the alert, so the page answers it.
ALERT_SCRIPT = (
    "var accept = arguments[0], text = arguments[1];"
    "window.alert = function () {};"
    "window.confirm = function () { return accept; };"
    "window.prompt = function () { return accept ? text : null; };"
)

Action = Callable[[StepsPage, str, str], None]

KEYWORDS: dict[str, Action] = {
    "open": lambda s, t, v: s.open(v),
    "type": lambda s, t, v: s.type(by(t), v),
    "click": lambda s, t, v: s.click(by(t)),
    "select": lambda s, t, v: s.select(by(t), v),
    "check": lambda s, t, v: s.check(by(t)),
    "press": _press,
    "verifyText": lambda s, t, v: _check(s.has_text(by(t), v), f"{t} does not show {v!r}"),
    "verifyContains": lambda s, t, v: _check(s.has_text(by(t), v), f"{t} does not show {v!r}"),
    "verifyVisible": lambda s, t, v: _check(s.is_visible(by(t)), f"{t} is not visible"),
    "verifyUrl": lambda s, t, v: _check(s.url_contains(v), f"The URL does not contain {v!r}"),
    "waitUntilGone": lambda s, t, v: s.wait_until_gone(by(t)),
    "waitForPageLoad": lambda s, t, v: s.wait_for_page_load(),
    "doubleClick": lambda s, t, v: s.double_click(by(t)),
    "rightClick": lambda s, t, v: s.right_click(by(t)),
    "hover": lambda s, t, v: s.hover(by(t)),
    "clear": lambda s, t, v: s.clear(by(t)),
    "uncheck": lambda s, t, v: s.uncheck(by(t)),
    "upload": lambda s, t, v: s.upload(by(t), v),
    "scrollTo": lambda s, t, v: s.scroll_to(by(t)),
    "verifyHidden": lambda s, t, v: _check(s.is_hidden(by(t)), f"{t} is visible"),
    "verifyValue": lambda s, t, v: _check(s.has_value(by(t), v), f"{t} does not have the value {v!r}"),
    "verifyTitle": lambda s, t, v: _check(s.title_contains(v), f"The title does not contain {v!r}"),
    "verifyCount": lambda s, t, v: _check(s.count_is(by(t), int(float(v))), f"{t} does not find {v} elements"),
    "verifyEnabled": lambda s, t, v: _check(s.is_enabled(by(t)), f"{t} is not enabled"),
    "verifyDisabled": lambda s, t, v: _check(s.is_disabled(by(t)), f"{t} is not disabled"),
    "verifyChecked": lambda s, t, v: _check(s.is_checked(by(t)), f"{t} is not ticked"),
    # The value is the element to drop on.
    "dragTo": lambda s, t, v: s.drag_to(by(t), by(v)),
    "waitUntilVisible": lambda s, t, v: s.wait_until_visible(by(t)),
    "waitUntilClickable": lambda s, t, v: s.wait_until_clickable(by(t)),
    "waitForText": lambda s, t, v: s.wait_until_text(by(t), v),
    "waitForUrl": lambda s, t, v: s.wait_until_url(v),
    "waitForTitle": lambda s, t, v: s.wait_until_title(v),
    # A fixed pause in seconds. Prefer a wait for something on the page.
    "pause": lambda s, t, v: s.pause(float(v)),
    "goBack": lambda s, t, v: s.go_back(),
    "goForward": lambda s, t, v: s.go_forward(),
    "reload": lambda s, t, v: s.reload(),
    "acceptAlert": lambda s, t, v: s.driver.execute_script(ALERT_SCRIPT, True, v),
    "dismissAlert": lambda s, t, v: s.driver.execute_script(ALERT_SCRIPT, False, ""),
    "runScript": lambda s, t, v: s.run_script(v),
    "screenshot": lambda s, t, v: s.screenshot(v),
}


def run(steps: StepsPage, keyword: str, target: str = "", value: str = "") -> None:
    action = KEYWORDS.get(keyword)
    if action is None:
        raise KeyError(f'Unknown keyword "{keyword}". Known keywords: {", ".join(KEYWORDS)}.')
    action(steps, target, value)
`;
}

const objectRepository = r`"""The elements of the tables, by name, from all JSON files in object-repository/."""
import json
from pathlib import Path

REPOSITORY_DIR = Path(__file__).resolve().parent.parent / "object-repository"
REPOSITORY: dict[str, dict[str, str]] = {}
for _file in sorted(REPOSITORY_DIR.glob("**/*.json")):
    REPOSITORY.update(json.loads(_file.read_text(encoding="utf-8")))


def target_of(name: str) -> str:
    """The target of an element, such as label:Username. Each element has one of:
    label, role (with an optional name), testId, text or css (css that starts with xpath= is an XPath)."""
    if not name:
        return ""
    element = REPOSITORY.get(name)
    if element is None:
        raise KeyError(f'"{name}" is not in object-repository/.')
    if element.get("label"):
        return f"label:{element['label']}"
    if element.get("role"):
        return f"role:{element['role']}:{element['name']}" if element.get("name") else f"role:{element['role']}"
    if element.get("testId"):
        return f"testid:{element['testId']}"
    if element.get("text"):
        return f"text:{element['text']}"
    css = element.get("css", "")
    if css.startswith("xpath="):
        return f"xpath:{css[len('xpath='):]}"
    if css:
        return f"css:{css}"
    raise ValueError(f'"{name}" in object-repository/ needs one of: label, role, testId, text, css.')
`;

const testCasesModule = r`"""Reads test-cases/ and its folders: each CSV file is one test case, and each row one step."""
import csv
import re
from pathlib import Path

TEST_CASES_DIR = Path(__file__).resolve().parent.parent / "test-cases"

Step = dict[str, str]


def load_test_cases() -> list[tuple[str, list[str], list[Step]]]:
    """The name, the tags and the steps of each test case."""
    cases = []
    for file in sorted(TEST_CASES_DIR.glob("**/*.csv")):
        with file.open(newline="", encoding="utf-8-sig") as f:
            rows = [{key.strip(): (value or "").strip() for key, value in row.items() if key} for row in csv.DictReader(f)]
        name = re.sub(r"[_-]+", " ", file.relative_to(TEST_CASES_DIR).with_suffix("").as_posix())
        # The suites it is in, such as smoke, are in a row with the keyword tags.
        tags = [tag.lstrip("@") for row in rows if row.get("keyword") == "tags" for tag in re.split(r"[\s,;]+", row.get("value", "")) if tag]
        cases.append((name, tags, [row for row in rows if row.get("keyword") not in (None, "", "tags")]))
    return cases
`;

function keywordTest(playwright: boolean): string {
  const fixture = playwright ? 'page: Page' : 'driver: WebDriver, base_url: str';
  return `import pytest
${playwright ? 'from playwright.sync_api import Page\n' : 'from selenium.webdriver.remote.webdriver import WebDriver\n'}
from keywords.actions import run
from keywords.object_repository import target_of
from keywords.test_cases import load_test_cases
${playwright ? '' : 'from pages.steps_page import StepsPage\n'}
CASES = load_test_cases()


# Each CSV file in test-cases/ becomes one test, and each row one step.
@pytest.mark.parametrize("steps", [pytest.param(steps, id=name, marks=[getattr(pytest.mark, tag) for tag in tags]) for name, tags, steps in CASES])
def test_keywords(${fixture}, steps: list[dict[str, str]]) -> None:
    if any(step["keyword"] == "note" for step in steps):
        pytest.skip("This test case has notes that still need a keyword.")
${playwright ? '' : '    page = StepsPage(driver, base_url)\n'}    for step in steps:
        value = step.get("value", "")
        # dragTo drops on another element of the object repository.
        if step["keyword"] == "dragTo":
            value = target_of(value)
        run(page, step["keyword"], target_of(step.get("target", "")), value)
`;
}

function hybridFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const keywords = samples
    ? `"""Business keywords: each one is a step that a user takes, built on page objects.

Each keyword gets the page objects and the data column of its row.
"""
from dataclasses import dataclass
from typing import Callable

${playwright ? 'from playwright.sync_api import expect\n\n' : ''}from pages.login_page import LoginPage
from utils.data_reader import read_json

USERS: dict[str, dict[str, str]] = read_json("users.json")


@dataclass
class Pages:
    """The page objects that keywords can use. Add a page here when you add one to pages/."""

    login_page: LoginPage


def open_login_page(pages: Pages, data: str) -> None:
    pages.login_page.goto()


def login_as(pages: Pages, user_name: str) -> None:
    user = USERS.get(user_name)
    if user is None:
        raise KeyError(f'No user "{user_name}" in test-data/users.json.')
    pages.login_page.login(user["username"], user["password"])


def verify_message(pages: Pages, text: str) -> None:
    ${playwright ? 'expect(pages.login_page.message).to_have_text(text)' : 'assert pages.login_page.message_is(text)'}


KEYWORDS: dict[str, Callable[[Pages, str], None]] = {
    "openLoginPage": open_login_page,
    "loginAs": login_as,
    "verifyMessage": verify_message,
}
`
    : `"""Business keywords: each one is a step that a user takes, built on page objects.

Each keyword gets the page objects and the data column of its row. For example:

    def open_home_page(pages: Pages, data: str) -> None:
        HomePage(${playwright ? 'pages.page' : 'pages.driver, pages.base_url'}).goto()

    KEYWORDS = {"openHomePage": open_home_page}
"""
from dataclasses import dataclass
from typing import Callable

${playwright ? 'from playwright.sync_api import Page' : 'from selenium.webdriver.remote.webdriver import WebDriver'}


@dataclass
class Pages:
    """What keywords can use. Add your page objects here."""

${playwright ? '    page: Page' : '    driver: WebDriver\n    base_url: str'}


KEYWORDS: dict[str, Callable[[Pages, str], None]] = {
}
`;
  const runKeyword = `

def run_keyword(pages: Pages, keyword: str, data: str) -> None:
    action = KEYWORDS.get(keyword)
    if action is None:
        raise KeyError(f'Unknown keyword "{keyword}". Known keywords: {", ".join(KEYWORDS)}.')
    action(pages, data)
`;
  const fixture = playwright ? 'page: Page' : 'driver: WebDriver, base_url: str';
  const pages = samples
    ? (playwright ? 'Pages(LoginPage(page))' : 'Pages(LoginPage(driver, base_url))')
    : (playwright ? 'Pages(page)' : 'Pages(driver, base_url)');
  return {
    'keywords/__init__.py': '',
    'keywords/business_keywords.py': keywords + runKeyword,
    'tests/test_hybrid.py': `from pathlib import Path

import pytest
${playwright ? 'from playwright.sync_api import Page\n' : 'from selenium.webdriver.remote.webdriver import WebDriver\n'}
from keywords.business_keywords import Pages, run_keyword
${samples ? 'from pages.login_page import LoginPage\n' : ''}from utils.data_reader import read_csv

TEST_CASES_DIR = Path(__file__).resolve().parent.parent / "test-cases"


def load_test_cases() -> dict[str, list[dict[str, str]]]:
    """Every CSV file in test-cases/ has the columns testCase, keyword and data.
    Rows with the same testCase name make one test."""
    cases: dict[str, list[dict[str, str]]] = {}
    for file in sorted(TEST_CASES_DIR.glob("*.csv")):
        for row in read_csv(file.name, TEST_CASES_DIR):
            cases.setdefault(row["testCase"], []).append(row)
    return cases


CASES = load_test_cases()


@pytest.mark.parametrize("steps", list(CASES.values()), ids=list(CASES))
def test_hybrid(${fixture}, steps: list[dict[str, str]]) -> None:
    pages = ${pages}
    for step in steps:
        run_keyword(pages, step["keyword"], step.get("data", ""))
`,
  };
}

/** One sentence of the common steps as a pytest-bdd step for Given, When and Then. */
function bddStep(sentence: typeof sentences[number], index: number, playwright: boolean): string {
  const names = { t: 'target', v: 'value', n: 'value', f: 'value' };
  const quoted = (name: string) => `"(?P<${name}>(?:[^"\\\\]|\\\\.)*)"`;
  const pattern = '^' + sentence.text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{([tvnf])\}/g, (_, p: 't' | 'v' | 'n' | 'f') =>
    p === 't' || p === 'v' ? quoted(names[p]) : `(?P<value>-?\\d+(?:\\.\\d+)?)`) + '$';
  const ps = placeholders(sentence);
  const params = [playwright ? 'page: Page' : 'steps: StepsPage', ...ps.map(p => `${names[p]}: str`)];
  const target = sentence.target !== undefined ? JSON.stringify(sentence.target) : ps.includes('t') ? 'text(target)' : '""';
  const value = ps.includes('v') ? 'text(value)' : ps.some(p => p === 'n' || p === 'f') ? 'value' : '""';
  const decorator = (kind: string) => `@${kind}(parsers.re(r'${pattern}'))`;
  return `${decorator('given')}
${decorator('when')}
${decorator('then')}
def step_${index + 1}(${params.join(', ')}) -> None:
    """${sentence.text.replace(/\{t\}/g, '<target>').replace(/\{v\}/g, '<text>').replace(/\{[nf]\}/g, '<number>')}"""
    run(${playwright ? 'page' : 'steps'}, "${sentence.keyword}", ${target}, ${value})
`;
}

function bddFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const files: Record<string, string> = {
    'steps/__init__.py': '',
    'steps/actions.py': playwright ? playwrightActions() : seleniumActions(),
    'steps/common_steps.py': `"""Steps for the feature files. A target is text such as label:Username,
role:button:Log in, text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.

Each step works after Given, When and Then.
"""
import re

${playwright ? 'from playwright.sync_api import Page\n' : ''}from pytest_bdd import given, parsers, then, when

${playwright ? '' : 'from pages.steps_page import StepsPage\n'}from steps.actions import run


def text(quoted: str) -> str:
    """The text of a Gherkin string, with \\\\" read as a quote."""
    return re.sub(r"\\\\(.)", r"\\1", quoted)


${sentences.map((s, i) => bddStep(s, i, playwright)).join('\n\n')}`,
    'tests/conftest.py': `import pytest
${playwright ? '' : 'from selenium.webdriver.remote.webdriver import WebDriver\n\nfrom pages.steps_page import StepsPage\n'}
# The steps of the feature files.
from steps.common_steps import *  # noqa: E402,F401,F403
${samples ? 'from steps.login_steps import *  # noqa: E402,F401,F403\n' : ''}

def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "fixme: a scenario with steps that still need a step definition")


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    # Scenarios tagged @fixme have notes instead of some steps, so they are skipped.
    for item in items:
        if item.get_closest_marker("fixme"):
            item.add_marker(pytest.mark.skip(reason="Some steps are notes that still need a step definition."))
${playwright ? '' : `

@pytest.fixture
def steps(driver: WebDriver, base_url: str) -> StepsPage:
    return StepsPage(driver, base_url)
`}`,
    'tests/test_features.py': `"""Runs each scenario of the feature files in features/ as a test."""
from pathlib import Path

${playwright ? '' : 'import pytest\n'}from pytest_bdd import scenarios
${playwright ? '' : `
from pages.steps_page import StepsPage


@pytest.fixture(autouse=True)
def _browser(steps: StepsPage) -> None:
    """Asks for the browser before the steps run, so each scenario runs in every browser of BROWSERS."""

`}
if any((Path(__file__).resolve().parent.parent / "features").glob("**/*.feature")):
    scenarios("../features")
`,
    'features/.gitkeep': '',
  };
  if (!playwright)
    files['pages/steps_page.py'] = helpers.seleniumPython;
  if (samples) {
    delete files['features/.gitkeep'];
    files['features/login.feature'] = loginFeature();
    files['steps/login_steps.py'] = `"""The steps of features/login.feature. They use the page objects."""
${playwright ? 'from playwright.sync_api import expect\n' : ''}from pytest_bdd import given, parsers, then, when

from pages.login_page import LoginPage


@given("I am on the login page")
def i_am_on_the_login_page(login_page: LoginPage) -> None:
    login_page.goto()


@when(parsers.parse('I log in as "{username}" with password "{password}"'))
def i_log_in(login_page: LoginPage, username: str, password: str) -> None:
    login_page.login(username, password)


@then(parsers.parse('I see the message "{message}"'))
def i_see_the_message(login_page: LoginPage, message: str) -> None:
    ${playwright ? 'expect(login_page.message).to_have_text(message)' : 'assert login_page.message_is(message)'}
`;
  }
  return files;
}

function dataFiles(playwright: boolean): Record<string, string> {
  const check = playwright ? 'expect(login_page.message).to_have_text(data["expected"])' : 'assert login_page.message_is(data["expected"])';
  return {
    'utils/__init__.py': '',
    'utils/data_reader.py': dataReader,
    ...dataSamples(),
    'tests/test_login_data.py': `import pytest
${playwright ? 'from playwright.sync_api import expect\n' : ''}
from pages.login_page import LoginPage
from utils.data_reader import read_csv, read_json

# One test for each row of test data. Add a row to add a test.


@pytest.mark.parametrize("data", read_json("login.json"), ids=lambda data: data["case"])
def test_login_with_json_data(login_page: LoginPage, data: dict[str, str]) -> None:
    login_page.goto()
    login_page.login(data["username"], data["password"])
    ${check}


@pytest.mark.parametrize("data", read_csv("login.csv"), ids=lambda data: data["case"])
def test_login_with_csv_data(login_page: LoginPage, data: dict[str, str]) -> None:
    login_page.goto()
    login_page.login(data["username"], data["password"])
    ${check}
`,
  };
}

/** The files of the pattern, except page objects and conftest.py, which every pattern has. */
export function pythonPattern(config: ProjectConfig): LanguagePattern {
  const playwright = config.framework === 'playwright';
  const samples = samplesOn(config);
  const paths: PatternPaths = {
    pages: 'pages/', tests: 'tests/', dataReader: 'utils/data_reader.py', keywords: 'keywords/actions.py',
    businessKeywords: 'keywords/business_keywords.py', steps: 'steps/', features: 'features/',
  };
  let files: Record<string, string> = {};
  switch (config.pattern) {
    case 'data-driven':
      files = dataFiles(playwright);
      break;
    case 'keyword-driven':
      files = {
        'keywords/__init__.py': '',
        'keywords/actions.py': playwright ? playwrightActions() : seleniumActions(),
        'keywords/object_repository.py': objectRepository,
        'keywords/test_cases.py': testCasesModule,
        'tests/test_keywords.py': keywordTest(playwright),
        ...(samples ? keywordSamples() : { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' }),
        ...(playwright ? {} : { 'pages/steps_page.py': helpers.seleniumPython }),
      };
      break;
    case 'hybrid':
      files = {
        'utils/__init__.py': '',
        'utils/data_reader.py': dataReader,
        ...hybridFiles(playwright, samples),
        ...(samples ? hybridSamples() : { 'test-data/.gitkeep': '', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'bdd':
      files = bddFiles(playwright, samples);
      break;
  }
  return { files, readme: patternReadme(config.pattern, paths) };
}
