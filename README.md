# qa-initializr

Set up a Playwright or Selenium test project in your language, from a visual screen in your browser.

[![ci](https://github.com/jaduichirag/qa-initializr/actions/workflows/ci.yml/badge.svg?event=push)](https://github.com/jaduichirag/qa-initializr/actions/workflows/ci.yml)

> **Status:** v0.8. Run it with `npx playwright-initializr` or `npx selenium-initializr` (Node.js 20 or newer), or install [QA Initializr for VS Code](https://marketplace.visualstudio.com/items?itemName=ChiragPanchal.qa-initializr). What changed in each version is in the [changelog](CHANGELOG.md).

![A new Playwright project with its files, then the project home: a test run with the step a failed test stopped at, and a test case with a data table](docs/images/demo.gif)

**New here?** The [getting-started guide](docs/GETTING-STARTED.md) walks through a first project in ten minutes: create it, pick and record test cases, run them with test data, and see the step each failed test stopped at.

Pick a framework, a language and a test runner. Choose the version of each package from a dropdown, and turn extras on or off. See the folder structure and the exact commands before anything runs. Then create the project or download it as a zip.

## Two tools, one engine

| Tool | Run it with | Languages |
|---|---|---|
| `playwright-initializr` | `npx playwright-initializr` | TypeScript, JavaScript, Python, Java, C# |
| `selenium-initializr` | `npx selenium-initializr` | Java, Python, C#, JavaScript, TypeScript, Ruby |

Both tools share the code in `packages/core`, and they use the same config file format. Each tool opens with its own framework, and the **Framework** dropdown at the top of the page (or the "Switch to ..." link) changes to the other one.

### In VS Code

Install [**QA Initializr** from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=ChiragPanchal.qa-initializr), or run `code --install-extension ChiragPanchal.qa-initializr`.

The extension (`packages/vscode`) shows the same page in a VS Code tab, for both frameworks. Click its icon in the Activity Bar for the main actions. All its commands (Command Palette, type **QA Initializr**):

- **New Test Project**: the setup form, creating the project in your workspace folder. When it is created, VS Code offers to open it in a new window or add it to the workspace.
- **Open Project Home**: the [Project home](#project-home) of the project in your workspace (or the folder you right-click in the Explorer).
- **Open a Test Project from Git or a Folder**, and **Stop the Server**.
- **Check Against the Team Standard**: compares the packages of a project with your team standard (the `qa-standard.json` from **Export config**, or an `https://` address) and lists what does not follow it in the **Problems** panel, on the line of each package. Set `qaInitializr.teamStandard` in the settings to skip the question about which standard. When a package file is saved, it checks again. **Update to the Team Standard** sets the versions the standard wants and offers to install them.

The status bar shows the last run (for example `2 failed, 10 passed`); click it to open the project home. Test files listed in the project home open in the VS Code editor; reports open in your browser; downloads and copy go through VS Code.

The extension runs the server inside VS Code on `127.0.0.1`, with a new random key each time, and only in [trusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust), because running tests runs the project's code. It works with VS Code 1.90 or newer, and with editors that use VS Code extensions (Cursor, Windsurf, VSCodium) once it is on Open VSX.

## What it does

| Tool | Languages |
|---|---|
| playwright-initializr | TypeScript, JavaScript (Playwright Test), Python (pytest), Java (JUnit 5 + Maven), C# (NUnit + .NET) |
| selenium-initializr | Java (JUnit 5 + Maven), Python (pytest), C# (NUnit + .NET), JavaScript, TypeScript (Mocha), Ruby (RSpec) |

- **Live versions:** each package has a dropdown with its real versions from npm, PyPI, Maven Central, NuGet or RubyGems. The newest is chosen by default, and an older choice is marked "not latest". Without a network connection, known versions are used.
- **Packages and features on or off:** reports, parallel runs, retries, `.env` config, a saved login, API tests, remote browsers, Docker, and CI files for GitHub Actions, Azure Pipelines, Jenkins and GitLab CI. See [Login, API, Docker and CI](#login-api-docker-and-ci).
- **Page object layout:** a pages folder with a base page and a login page, two sample tests, and a small demo login page, so the tests pass right away with no network.
- **Test cases:** write them step by step, import them from CSV or Excel, or edit the code in the page. Each one becomes a test in your language and design pattern.
- **Preview first:** the file tree with the content of every file, and every command, before anything is written or run.
- **Create, install and test from the page,** with the output shown live. Or download a zip, or copy the commands.
- **Team config:** **Export config** saves `qa-standard.json`; **Import config** loads it, so a whole team starts from the same setup. The same file also works without the browser:

```
playwright-initializr --config qa-standard.json --out . --test
```

## How is this different?

[Selenide](https://selenide.org/) (Java), [Atata](https://atata.io/) (C#) and [Nightwatch](https://nightwatchjs.org/) (JavaScript, TypeScript) are frameworks: your tests are written with their API, and they run the browser for you. qa-initializr is not a framework. It creates and looks after a test project, and the tests in it are plain Playwright or Selenium code. Nothing in the project depends on qa-initializr, so you can stop using it at any time.

Those frameworks, and Playwright itself, have starter projects too. Use this guide to choose:

| You want | Use |
|---|---|
| Shorter Selenium tests in Java, with waits and failure screenshots built in | Selenide, on its own or as the [option for Selenium Java](#selenide-for-java) |
| Fluent page objects and ready-made components in C# | Atata, on its own or as the [option for Selenium C#](#atata-for-c) |
| One framework with its own test runner for JavaScript or TypeScript | Nightwatch |
| Only a basic Playwright project in TypeScript or JavaScript | `npm init playwright@latest` |
| The same choice of design patterns in up to six languages, for Playwright or Selenium | qa-initializr |
| To see every file before it is created, and to write or record test cases that become plain code | qa-initializr |
| One setup for many teams, and a check that each project still follows it | qa-initializr, with a [team standard](#team-standards) |

**What it does not do:** there is no option for Nightwatch. Except for the Selenide and Atata options, new projects use Playwright or Selenium directly.

## Design patterns

Pick how the tests are organized. Each pattern creates its own folders and files, and every generated project runs green out of the box.

| Pattern | What you get |
|---|---|
| Page Object Model | `pages/` with one class per page, `tests/` that use them |
| Data-driven | `test-data/` with JSON and CSV rows, a data reader, one test per row |
| Keyword-driven | `test-cases/` as CSV keyword tables (open, type, click, verifyText), `object-repository/` with the locators, `keywords/` |
| Hybrid | page objects + business keywords + test data + CSV test cases |
| BDD (Gherkin) | `features/*.feature`, step definitions, page objects |

All five are available in every language, for Playwright and Selenium. Each language uses its usual tools:

| Language | Test data | BDD runner |
|---|---|---|
| TypeScript, JavaScript | csv-parse | playwright-bdd (Playwright), Cucumber (Selenium) |
| Python | the standard library | pytest-bdd |
| Java | Jackson | Cucumber, started from JUnit, so `mvn test` runs it |
| C# | System.Text.Json | Reqnroll with NUnit |
| Ruby | the csv gem | Cucumber (`bundle exec cucumber`) |

Keyword-driven tables and BDD steps share one list of keywords in every language, so the same CSV table or feature file runs anywhere. Test cases that you write in the page are added in the project's pattern too: a data file with a test that reads it, a keyword table, or a scenario. In `qa-standard.json` the choice is the `pattern` field, and a team standard can lock it.

## Selenide for Java

*From version 0.8.* Selenium Java projects can use [Selenide](https://selenide.org/). Turn on **com.codeborne:selenide** in the list of packages, or add `"selenide"` to `extras` in `qa-standard.json`. It is off by default, and works with all five design patterns.

- **Page objects** have Selenide elements, such as `$("#username")`, and need no `WebDriver`. **Tests** check them with `shouldHave(text("Welcome"))`.
- **Test cases** that you write or record still call the steps of `StepsPage`, such as `steps.clickOn(...)`. That class uses Selenide, so a failed check says what the page shows.
- **Browsers** still come from `DriverFactory`, so running in several browsers, parallel runs, the saved login and remote browsers work as they do without Selenide.
- **Settings**, such as how long to wait, are in `src/test/resources/selenide.properties`. When a check fails, Selenide saves a screenshot and the HTML of the page in `test-results/selenide/`.

The option is for new projects. To use Selenide in a project that has only Selenium, create a new one and move your tests.

## Atata for C#

*From version 0.8.* Selenium C# projects can use [Atata](https://atata.io/). Turn on **Atata** in the list of packages, or add `"atata"` to `extras` in `qa-standard.json`. It is off by default, and works with all five design patterns.

- **Page objects** are Atata pages with controls, such as `[FindById("username")] public TextInput<_> Username`. **Tests** read as one chain: `Login("demo", "demo123").Message.Should.Contain("Welcome")`.
- **Test cases** that you write or record still call the steps of `StepsPage`, such as `steps.ClickOn(...)`. That class uses Atata, so a failed check says what the page shows.
- **Browsers** still come from `DriverFactory`, and `Support/AtataBrowser.cs` gives them to Atata. So running in several browsers, parallel runs, the saved login and remote browsers work as they do without Atata. How long to wait is in that file too.
- **Steps** that Atata takes are in the output of each test. They show the text that a test types, also in password fields, so use test accounts.

The option is for new projects. To use Atata in a project that has only Selenium, create a new one and move your tests.

## Empty framework or samples

By default you get an empty framework: config, base classes, helpers and the pattern's folders, ready for your own tests. Turn on **Add a demo site and sample tests** (`"samples": true` in `qa-standard.json`) to also get a demo login page and tests for it, so you can see the framework run right away.

## Write test cases

Step 7 of the page, **Test cases**, turns test cases into real tests in the language and design pattern you chose. There are three ways to write them, and they work together.

**Step by step.** Click **+ Test case**, give it a title, and add steps. Each step is an action, the element it works on, and a value:

| Action | Element | Value |
|---|---|---|
| Open page | | `login.html` or `https://...` |
| Fill in | `label:Username` | `demo` |
| Click, Double-click, Right-click, Hover, Scroll to | `role:button:Log in` | |
| Clear field, Tick checkbox, Untick checkbox | `label:Remember me` | |
| Select option, Press key | the field | the option or key |
| Upload file | `label:Photo` | `files/photo.png` |
| Drag to | `css:.card` | the element to drop on, such as `css:#done` |
| Expect text | `role:status` (or nothing for the whole page) | `You are logged in.` |
| Expect visible, Expect not visible, Expect enabled, Expect disabled, Expect ticked | `css:.error` | |
| Expect field value | `label:Username` | `demo` |
| Expect number of elements | `css:.cart li` | `3` |
| Expect URL contains, Expect title contains | | `login.html` |
| Wait until visible, Wait until clickable, Wait until gone | `css:.spinner` | |
| Wait for text | `role:status` (or nothing for the whole page) | `Saved` |
| Wait for URL, Wait for title | | `/dashboard`, `Home` |
| Wait for page load | | |
| Pause (seconds) | | `2` (a fixed wait: use it only when nothing on the page tells you it is ready) |
| Go back, Go forward, Reload page | | |
| Accept alert, Dismiss alert | | for Accept, the text to type in a prompt (optional) |
| Switch to frame ... Switch back to the page | `css:iframe#editor` | |
| Switch to new tab, Switch to first tab | | |
| Run JavaScript | | `localStorage.clear()` |
| Take screenshot | | `checkout`, saved as `screenshots/checkout.png` |
| Save text as | `css:.order-id` | `orderId`, then use `${orderId}` in later values |
| If visible, If not visible, If text, If enabled, If ticked, If URL contains ... Else ... End | the element (or the text) | |
| Repeat times ... End | | `3`, with the count as `${i}` |
| For each ... End | | `red; green; blue`, with the value as `${item}` |
| Repeat while visible ... End | `role:button:Load more` | |
| For each page ... End | `role:button:Next` | `No more orders`, to stop there (optional) |
| Note | | a step in words, for code you write later |

**Waits.** You do not add waits for elements: every step waits for its element. Playwright waits until it can act (visible, enabled, not covered), and its expect steps retry for 5 seconds. The Selenium projects use explicit waits of 10 seconds (`WebDriverWait` in `BasePage`), never `sleep`. The wait steps cover the rest: **Wait until visible**, **Wait until clickable**, **Wait until gone** (a loading spinner), **Wait for text**, **Wait for URL**, **Wait for title** and **Wait for page load**. In Selenium they are explicit waits with `ExpectedConditions` (or the same check in a `wait.until`), and in Playwright `waitFor`, `waitForURL` and retrying expects. **Pause** is a fixed `sleep` or `waitForTimeout`, for the rare case where nothing on the page says it is ready. Every Selenium wait is a method of `StepsPage`, so you can call them in your own tests too. When you add test cases with the newer steps to a project made by an older version, its `StepsPage` (Selenium) or `common.steps` file (BDD) gets the methods for them added.

**Alerts, frames and tabs.** Put **Accept alert** or **Dismiss alert** right after the step that opens the alert. Selenium handles the alert after that step; Playwright needs its handler before, so its code sets the handler one step earlier. After **Switch to frame**, the steps look inside the frame until **Switch back to the page** (`switchTo().frame()` in Selenium, `contentFrame()` in Playwright). **Switch to new tab** waits for the tab that a click opened and goes on there. Keyword-driven and BDD tables have one page for all their steps, so frame and tab steps become notes there.

**Loops, conditions and variables.** **If visible**, **If not visible**, **If text**, **If enabled**, **If ticked** and **If URL contains** run the steps up to **End** only when that is true now (they do not wait), with an optional **Else**. **Repeat while visible** runs its steps again and again while an element is on the page, such as a "Load more" button, and stops after 100 times so a test cannot run for ever. **For each page** runs its steps on every page of a list or table: give it the button that goes to the next page. It clicks the button, waits until the page shows something new, and stops when the button is gone or disabled, when the page has the text you gave, or after 100 pages. **Repeat times** runs its steps a number of times, and **For each** once for each value. **Save text as** keeps the text of an element for later steps. Use the values as `${i}`, `${item}` or `${orderId}` in a later step's value, such as `user${i}@example.com`. In a loop inside a loop, the inner ones are `${i2}` and `${item2}`. These become real `if`, `for` and variables in every language. The editor's **+ If**, **+ Loop** and **+ Pages** buttons add a block with its End, and the steps inside a block are indented. Keyword-driven tables and BDD feature files have no `if` or loops: there Repeat and For each are written out step by step, and If, Repeat while, For each page and Save text become notes that still need code.

**Projects of your own.** Add test cases works in a Selenium Java project that this tool did not create, too. It reads how the project is laid out and shows it in Project home before it writes anything: the package of the tests, the base test they extend and how it gives the driver (a field such as `driver`, a getter such as `getDriver()`, or a `ThreadLocal`), the package of the page objects, and the test runner (TestNG, JUnit 5 or JUnit 4). New tests go next to your tests and extend your base test. `StepsPage`, `Elements` and `Methods` go next to your page objects; they need nothing but Selenium. Without a base test, each new test opens Chrome itself. Files that are yours are never written over.

Selenium Python projects of your own work the same way, with pytest. New tests go next to your tests and take your driver fixture from `conftest.py` (such as `def test_log_in(browser)`), or, when your tests are classes, use `@pytest.mark.usefixtures(...)` or extend your base class, as your tests do, with `self.driver`. `steps_page.py`, `elements.py` and `methods.py` go next to your page objects, imported the way your tests import them (such as `from src.pageObjects import elements`).

Selenium C#, JavaScript, TypeScript and Ruby projects work the same way. **C#:** new test classes go to your tests' folder and namespace, with your runner (NUnit, xUnit or MSTest), and extend your base class with its driver (such as `Driver`), with the class attributes and constructor your tests have. **JavaScript and TypeScript:** new tests use `describe` and `it` (Mocha or Jest) with the file ending of your tests (such as `.spec.js` or `.test.ts`), as ES modules or CommonJS as your tests are, and get the driver from your helper (such as `await createDriver()`). **Ruby:** new specs use RSpec with your `spec_helper` and the driver it sets up (such as `@driver`). In each language, without a base class or helper, each new test opens Chrome itself.

**Playwright projects of your own.** In TypeScript and JavaScript, new tests go to the `testDir` of your `playwright.config`, next to your tests, and use your own `test` with its fixtures when your tests import it from a file of the project (such as `import { test, expect } from '../fixtures'`). In Python they go next to your tests and import from your page package. In Java (JUnit 5 or TestNG) and C# (NUnit), new tests go to your packages or namespaces and start Playwright and Chromium themselves, with the address in the `BASE_URL` variable for relative paths.

**Named elements and methods.** They belong to a project: in **Project home**, open **Elements and methods**. They are also under the test case that you write or change. Every change is saved as you type in `qa-library.json` in the project, so they are there the next time you open it, and they go into git with the tests. The form that creates a project has only test cases (it uses the elements and methods of a config you import, and writes them into `qa-library.json`). Under **Named elements**, give an element a name once, such as *Login button* for `role:button:Log in`, on the page it is on, such as *Login page*. A step uses it as `Login page > Login button`: the element field lists them all, so typing *login* finds the elements of the Login page and every element with login in its name. The field still takes a target of your own, such as `label:Username` or `#id`, for an element you use once. An element without a page is used by its name alone. **Find** above the list finds an element by its name or its page, and renaming a page renames it for all its elements. Under **Methods**, give a group of steps a name, such as *Log in*, with inputs such as `user, password`, and use them in its steps as `${user}`. A test case runs it with a **Call method** step and the values for its inputs, separated by `;` (`demo; demo123`). The code gets each element and method once, and the tests call them:

| Project | Named elements | Methods |
|---|---|---|
| Playwright TypeScript or JavaScript | `pages/Elements.ts`: `elements.loginButton(page)` | `pages/Methods.ts`: `await methods.logIn(page, 'demo', 'demo123')` |
| Playwright Python | `pages/elements.py`: `elements.login_button(page)` | `pages/methods.py`: `methods.log_in(page, "demo", "demo123")` |
| Playwright Java, C# | `Elements.loginButton(page)`, `Elements.LoginButton(_page)` | `Methods.logIn(page, ...)`, `await Methods.LogInAsync(_page, ...)` |
| Selenium (every language) | `Elements.LOGIN_BUTTON` (a `By`) | `Methods.logIn(steps, ...)`, which uses the `StepsPage` waits |

Elements are grouped by page in the code too: `elements.loginPage.loginButton(page)` in TypeScript, `elements.LoginPage.login_button(page)` in Python, `Elements.LoginPage.LOGIN_BUTTON` in Selenium Java, `Elements::LoginPage::LOGIN_BUTTON` in Ruby. The same name, such as *Submit button*, can be on two pages.

**Pick elements from the page.** Under **Named elements**, give the address of a page of your app and click **Pick from page**. It opens in the Chrome or Edge on your computer, in a window of its own with an empty profile. Point at an element to see its name and target, and click it: it is added to **Named elements**, such as *Log in button* for `role:button:Log in`. The picker chooses a target that finds only that element, in Playwright and in Selenium: a test id, then a role and name, a label, a placeholder, a text, then a CSS selector, and an XPath only when nothing else does. Press Esc in that window to pause and use the page as usual, for example to log in, and Esc again to pick. An element inside a frame says which frame, for a **Switch to frame** step. Picked elements go to the page typed next to the address, or, when that is empty, to a page named from the title of the page, such as *Sign in page*. **Scan page** lists every element of the page that is open in that window, each with a name and a target: untick the ones you do not want, check the page name, and click **Add**. Elements the page has already are left out. Nothing is installed: the tool talks to the browser through the DevTools protocol. To use another Chromium browser, set `QA_BROWSER` to its path.

**Record a test case.** With a page open in the picker window, click **Record steps** and use the page as usual: each click, typed text, choice, tick and Enter becomes a step of a new test case, and each element gets a name on its page, as picked elements do. To add a check, click **Check a text** (in the tool or in the window), then the element whose text the test should find. **Hover** works the same way: click it, then the element to move the mouse over, such as a menu. Dragging an element onto another becomes a **Drag to** step, and choosing a file becomes an **Upload** step with the file's name (change it to the path of a test file in the project). Recording goes on in the pages your clicks open, and in frames. Click **Stop recording**, give the test case a title, check its steps, and add it to the project. To add steps to a test case or a method that is there, click **Record here** under it: what you do is added at its end.

**Check elements.** After the app changes, click **Check elements** (or **Check on the open page** next to a page) with the page open in the picker window. Each element gets a mark: *Found* when its target finds exactly one element, *Not found*, *Finds 3* when it finds more than one (a test may use the wrong one), or *Not shown* when it is there but hidden. Elements in a frame say which frame. Pick the ones that are not found again, or fix their targets.

**Test data.** Click **+ Data** under a test case to run it once for each row of a table, such as several users. Name the columns (`username, password`), fill in the rows, and use the columns in the steps as `${username}`. Each row becomes a test of its own, named by its first value (*Log in - admin*), in every language and design pattern. In `qa-standard.json` it is the `data` field of a test case: `{ "columns": [...], "rows": [[...]] }`. **Save as CSV** writes the data as columns named `${username}`, filled on rows whose action is `Data row`, and **Import CSV or Excel** reads it back. In a file with a `Steps` column, rows with only data under a test case are its data rows.

**When an element or a method changes**, change it once, in Project home. The page then says which tests are from before the change, and **Update the tests** writes them again. A new name reaches all test cases that use it. A test whose code you changed by hand is left alone until you click **Replace my changes**, and a test that uses something that is gone is listed, so you can give it other steps. This also finds the tests of a teammate after a `git pull`.

An If or a loop can have a name too, such as *If the cookie banner shows*: it becomes a comment above its code. Keyword-driven and BDD tables write a method out step by step where it is called; named elements go into `object-repository/locators.json` as `elements.loginButton`. In `qa-standard.json` they are the `elements` and `methods` fields.

An element is `label:Username`, `role:button:Log in`, `text:Welcome`, `placeholder:Search`, `testid:submit`, `xpath://h1`, or a CSS selector. Playwright gets its own locators (`getByLabel`, `getByRole`...); Selenium gets the same elements as CSS or XPath. The Files tab shows the generated code as you type.

**Suites and folders.** Every test case has two optional fields. **Suites** are tags such as `smoke, regression`: a test can be in several, and you run one suite from Project home, the command line or CI. **Folder** is the part of your app it tests, such as `checkout` or `checkout/cards` (up to 3 levels), so that the tests are not all in one folder. Each language gets its own kind of tag, which its runner already knows:

| Project | Tag in the code | Run the smoke suite |
|---|---|---|
| Playwright TypeScript and JavaScript | `{ tag: ['@smoke'] }` | `npm test -- --grep @smoke` |
| Selenium TypeScript and JavaScript | `@smoke` in the title | `npm test -- --grep @smoke` |
| Python | `@pytest.mark.smoke`, registered in `pytest.ini` | `pytest -m smoke` |
| Java | `@Tag("smoke")`, or TestNG `groups` | `mvn test -Dgroups=smoke` |
| C# | `[Category]`, `[Trait]` or `[TestCategory]` | `dotnet test --filter TestCategory=smoke` (xUnit: `Category=smoke`) |
| Ruby | `:smoke` | `bundle exec rspec --tag smoke` |
| BDD | `@smoke` above the scenario | see the README of the project |
| Keyword-driven | a `tags` row in the table | see the README of the project |

The README of each new project has its own commands. In `qa-standard.json` the fields are `tags` and `folder`, and in a CSV file the columns `Suites` and `Folder`.

**From a CSV or Excel file.** Click **Import CSV or Excel**. The tool reads:

- one row per test case, with columns such as `Title`, `Steps` and `Expected Result` (click **Template** for an example to fill in),
- one row per step, as Jira Xray, TestRail, Zephyr and Azure Test Plans export them,
- its own format, `Title, Action, Target, Value`, which **Save as CSV** writes.

Written steps such as "Enter demo in the Username field", "Click the Log in button", "Untick the Remember me checkbox", "Hover over Menu", "The error should not be visible", "Wait until the spinner disappears", "Wait 2 seconds", "Accept the alert" or "Switch to the new tab" become actions. A step it cannot read becomes a Note, and a test with a Note is marked to skip (`test.fixme`, `@Disabled`, `[Ignore]`, `pytest.mark.skip`...) until you replace it.

**In the code editor.** The **Editor** tab opens the files of a project you created or opened: change a test, save it (Ctrl+S), and click **Run tests**. Files in `node_modules`, `.git`, build and report folders are not shown, and nothing outside the project folder can be opened.

What each pattern gets:

| Pattern | Generated for each test case |
|---|---|
| Page Object Model, Hybrid | a test file, with a step for each step (`test.step` in Playwright) |
| Data-driven | a test file, and its values in `test-data/<name>.json`: add rows there to run it with more data |
| Keyword-driven | a CSV table in `test-cases/`, and its elements in a file of its own in `object-repository/` |
| BDD | a `.feature` file, run by shared steps in `steps/common.steps` |

Selenium projects also get a `StepsPage` that extends `BasePage`, so the tests wait for elements the same way the page objects do.

To add test cases to an existing project, open it with **Open project** and click **Add test cases**. New files are added next to its tests; existing files are not changed, except the ones that all tests share, such as `Elements` and `Methods`. **Show the files first** lists them before anything is written.

In `qa-standard.json` the test cases are the `testCases` field, so `--config` creates them without the browser too.

## Login, API, Docker and CI

Turn these on under **Features** when you create a project. They work in every language and design pattern, and add nothing until then. Settings with passwords and keys go in `.env`, which git ignores.

| Feature | What you set | What it does |
|---|---|---|
| **Saved login** | `LOGIN_USER`, `LOGIN_PASSWORD`, `LOGIN_PATH` | Each run logs in once, and every test starts logged in. It fills in most login pages by itself; for another kind, such as a login with two steps, change one function. |
| **API tests** | `API_URL`, `API_TOKEN` | An `ApiClient` for tests of the API, and to make the data that a UI test needs. |
| **Remote browsers** | `REMOTE_URL`, `REMOTE_OPTIONS` (Selenium) | Runs the browsers on Selenium Grid, a Playwright server, or a service such as BrowserStack. |
| **Docker** | nothing | `docker compose up --build --exit-code-from tests` runs the tests in containers. |
| **Jenkins**, **GitLab CI** | nothing | A `Jenkinsfile` and a `.gitlab-ci.yml` that run the tests, show the results and keep the reports. |

The saved login is the cookies and local storage after the login. It stays in memory, or in Playwright projects with JavaScript and TypeScript in `playwright/.auth/`, which git ignores. It does not work for logins with a one-time code, or for apps that keep the login in session storage.

## Open an existing project

Click **Open project**. Choose **From this computer** to open a project folder on your PC, or **From Git** to download one.

**From this computer:** click the folder button to browse to the project, or paste its path (in File Explorer, right-click the folder and choose "Copy as path"). The folder browser marks folders that look like test projects. The same button is next to every folder field, and it can make a new folder. Nothing is copied or uploaded; the tool reads the folder where it is, and updating packages changes the package files in that folder.

**From Git:** paste a repository link from GitHub, Azure Repos, GitLab or Bitbucket. A link to a folder works too, such as `https://github.com/owner/repo/tree/main/e2e`. The tool downloads the newest commit and finds the test project in it, up to three folders deep. Then it shows:

- the framework, language and design pattern it found,
- what the project already has: how many tests and in which files (BDD projects: scenarios), the framework folders (pages, steps, test-data...), every package, the base URL and where it is set, the browsers or Playwright projects, config files, CI (GitHub Actions, Azure Pipelines, GitLab, Jenkins...) and reports (Allure, HTML...),
- what it needs on this computer (Node.js, Python, Java and Maven, .NET, Ruby), and whether each one was found. Java and Maven can be installed from there: see below,
- whether it is ready to run: its packages are installed (node_modules, .venv),
- each package's version next to the newest one, with major updates marked.

The scan only reads files; it runs nothing. Click a test file to open it in the editor.

From there you can run the tests straight away (**Run tests**, shown when the packages are installed), install the project and run its tests, update the packages to the newest versions, add test cases, or load its choices into the form to export them as a team standard.

### Project home

After you create a project, or open one (a folder or repository with one project opens straight away; with several, click **Open project home** on the one you want), the left side becomes the home of that project, with four pages: **Overview**, **Test cases**, **Suites**, and **Elements and methods**.

On **Overview**:

- **Open folder** and **Open in VS Code** (shown when the `code` command is installed), and **New project** to go back to the setup form.
- **Run the tests**: shows whether the project is ready to run. For Playwright in TypeScript or JavaScript you can pick one browser (Playwright project) instead of all of them, and for every project you can tick **Show the browser while the tests run** (`--headed`, and `HEADLESS=false` for the generated Selenium projects). **Install and run tests** installs the packages first. **Suite** runs only the tests with one tag; the list has the tags in the project, those you wrote by hand too.
- **Last run**: how many tests passed, failed, were flaky or skipped, how long it took, each failed test with its error and the step it failed at (*Failed at step 3: Click Log in button*, with a link to the line in the editor), the screenshot of the page when it failed, and **Open the HTML report** (Playwright, Allure, Extent or the Maven Surefire report, whichever the project wrote last). Earlier runs from the same browser tab are listed below it. The counts are read from the test output of Playwright, pytest, Maven, dotnet test, Mocha and RSpec. **Run the failed tests again** runs only those, and **Run only this test** one of them.
- **Your app**: the base URL the tests open. Saving writes `BASE_URL` to the project's `.env` file (made from `.env.example` when there is none), which is not committed.
- **Next steps**: edit files, update packages, copy the setup and test commands for your own terminal, or use the project as a team standard.
- **What is in this project**: the scan described above, with the package table.

**Test cases** lists the ones written in the page, by folder. Search in their titles, steps, elements and files, or show one suite or folder, then click **Run these** to run what is listed. Each one has **Run**, **Code** (its test in the editor), **Edit** (its steps again; saving writes its files again) and **Delete**, and **Run folder** runs all tests in a folder. **Add test cases** writes, records or imports new ones. When a file of a test case was changed by hand, the page asks before it replaces it.

**Suites** lists each suite with its number of test cases, to run it, show its tests or remove it. **New suite** and **Change** let you tick the test cases that are in it.

**Elements and methods** has the named elements and methods that the test cases share.

**Working as a team.** Commit `qa-testcases/` and `qa-library.json` with your tests. Each test case is saved in a file of its own in `qa-testcases/`, in the same folders as in Project home, so two people who add or change different test cases get no git conflicts. Versions before 0.7 kept them all in one `qa-testcases.json`; the first change in a newer version splits it, and from then on everybody in the team needs version 0.7 or newer.

The report opens from a private link that only works while the tool runs, in a sandbox, and only files inside the report folder can be read.

From the command line, `--import` takes a link or a folder:

```
npx playwright-initializr --import https://github.com/owner/repo [--branch main] [--update] [--test] [--json]
npx playwright-initializr --import D:\projects\my-tests [--update] [--test] [--json]
```

For a private repository, use a token that can read it. In the page, paste it in the token field. On the command line, set the `QA_GIT_TOKEN` environment variable. Either way the token goes to git for that one download only, and it is never saved in the project, its `.git/config`, the output or the command line. Only `https://` links are accepted.

Installing and running tests runs the project's code on your computer, so do it only for projects you trust.

### Install Java and Maven

Java projects need a Java JDK 17 or newer and Maven. When one of them is missing, the Project home shows **Install Java and Maven** (or **Install Java**, or **Install Maven**), and so does a run that failed because `mvn` or `java` was not found. It:

- downloads Java 21 (Eclipse Temurin, from adoptium.net) and the newest Maven 3 (from Maven Central), only what is missing,
- checks each download against the sha256 or sha512 checksum that the site publishes, and refuses one that does not match,
- unpacks them in `.qa-initializr/tools` in your user folder, so no administrator is needed,
- sets `JAVA_HOME` and puts them first in `PATH` for your account (Windows: your user environment variables; macOS and Linux: `~/.profile`, and `~/.zshrc` or `~/.bashrc`), so terminals you open later find them,
- and the tool uses them straight away, without a restart.

From the command line: `npx selenium-initializr --install-java` (or `playwright-initializr`). To remove them, delete `.qa-initializr/tools` and take them out of `PATH`.

## Team standards

A team lead can turn a config into a standard in section 6 of the page:

- **Lock** the language, the package versions, the packages and features that are on, or the browsers.
- **Allow versions** by policy: exactly the chosen versions, the same minor version (`~`), or the same major version (`^`). Ranges such as `>=1.60.0 <2.0.0` or `1.x` also work when you edit the file.

People who import the file cannot change what is locked, and the version lists show only the allowed versions. To make the rules binding, start the tool from the standard. The file can be local or on an https server:

```
playwright-initializr --preset https://example.com/acme-qa-standard.json
```

The tool then offers only that language, and it refuses to create a project that breaks the standard. `schema/qa-standard.schema.json` describes the file, so editors such as VS Code can check it and suggest values.

## Check and update existing projects

Check that a project follows the standard, for example as a step in CI:

```
playwright-initializr --check --preset https://example.com/acme-qa-standard.json
```

It reads the project's package file (`package.json` and `package-lock.json`, `requirements.txt`, `pom.xml`, the `.csproj` file or `Directory.Packages.props`, `Gemfile` and `Gemfile.lock`). It reports:

- versions outside the allowed ranges, or different from a locked version
- required packages that are missing
- packages whose feature the standard turns off, when features are locked

It exits with 1 when there is an error, so a CI step fails. On GitHub Actions, the findings also appear as annotations on the pull request. Add `--json` for a machine-readable result, and `--dir <folder>` to check another folder.

To fix the versions, use `--update` instead. Add `--dry-run` to see the changes first:

```
playwright-initializr --update --preset acme-qa-standard.json
```

It changes only the versions in the package file and adds missing packages; it keeps your formatting, and it never removes a package. Then run the install command it prints.

## Try it from source

Needs Node.js 20 or newer.

```
git clone https://github.com/jaduichirag/qa-initializr.git
cd qa-initializr
npm install
npm run build
node packages/playwright-initializr/dist/cli.js
node packages/selenium-initializr/dist/cli.js
```

The tool starts a small server on `127.0.0.1` only and opens your browser. Every request needs a random token from the printed address, so other websites cannot use the server. The token is kept in `~/.qa-initializr/token` (readable only by you), so a page that is open still works after you restart the tool; set `QA_INITIALIZR_NEW_TOKEN=1` to get a new token on each start, or delete the file to change it. Your choices on the page (and test cases you are writing) are kept in that browser tab, so a refresh does not lose them; **Start over** clears them.

## Planned features

- **JetBrains IDEs and Visual Studio:** plugins, if people ask for them.

## Release plan

| Version | Scope |
|---|---|
| v0.1 | Playwright (TypeScript, JavaScript, Python) and Selenium (Python, Java); export and import of the config file |
| v0.2 | All other languages; company presets from a URL, locked choices, version ranges |
| v0.3 | Check mode for CI, update to a new standard, Project home, VS Code extension |
| v0.4 | Named elements and methods, element picker, page scan, recorder, element check, test data tables, results by step, projects of your own (Selenium Java and Python) |
| v0.5 | Design patterns in every language; projects of your own in every language, Playwright too; recording hover, drag and upload; the team standard check in the VS Code Problems panel |
| v0.6 | Change saved test cases, run one test or only the failed ones, screenshots of failed tests |
| v0.7 | Project home with pages for test cases and suites, a file for each test case, steps for all pages of a list, saved login, API tests, remote browsers, Docker, Jenkins and GitLab CI |
| v0.8 | Selenide for Selenium Java and Atata for Selenium C#, as options of a new project |

## Development

```
npm run typecheck
npm test
npm run build
```

`npm test` also runs the VS Code extension's code against a stand-in for VS Code. `npm run package -w packages/vscode` builds `packages/vscode/qa-initializr.vsix`; install it with **Extensions: Install from VSIX...** in VS Code.

CI creates every project with the built tool on Linux and Windows and runs its sample tests, on each push and pull request. Once a week, and when started by hand, it does the same on macOS. It also packs both tools as npm would publish them, installs the packages in an empty folder on Node 20, 22 and 24, and creates projects with them.

## Publishing to npm

Both tools are published as separate packages; `packages/core` is bundled into each one and is not published. Each package's README is its npm page, and it changes on npm only with a new version.

A tag publishes both. Raise `version` in both `packages/*-initializr/package.json` files, add the version to `CHANGELOG.md`, commit, then push a tag with the same version:

```
git tag v0.8.0
git push origin v0.8.0
```

The `release` workflow checks that the tag matches both versions, runs the typecheck, build and tests, and stages both packages on npm with trusted publishing, so no npm token is stored in the repository. A staged version goes live only when you approve it: on npmjs.com, or with `npm stage list` and `npm stage approve <stage-id>`, with your 2FA code. Do not reject a version to stage it again: npm does not take the same number twice, so raise the version instead. It needs a one-time setting on npmjs.com for each package: **Settings > Trusted publishing > GitHub Actions**, with the owner `jaduichirag`, the repository `qa-initializr`, the workflow `release.yml` and the environment `npm`.

To publish by hand instead:

```
npm login
npm publish --workspace packages/playwright-initializr
npm publish --workspace packages/selenium-initializr
```

Before each publish by hand, npm builds both tools and runs the tests. To see exactly what would be uploaded, add `--dry-run`.

## Publishing the VS Code extension

The extension goes to the Visual Studio Marketplace (for VS Code) and to Open VSX (for Cursor, Windsurf, VSCodium and Gitpod).

1. Create a publisher at https://marketplace.visualstudio.com/manage, and a personal access token in Azure DevOps with the **Marketplace (Manage)** scope. Put the publisher id in `publisher` in `packages/vscode/package.json` (it is `ChiragPanchal` now).
2. Raise `version` in `packages/vscode/package.json` and add a line to its `CHANGELOG.md`.
3. Publish:

```
npm run package -w packages/vscode
cd packages/vscode
npx vsce login <publisher>
npx vsce publish --packagePath qa-initializr.vsix
npx ovsx publish qa-initializr.vsix -p <Open VSX token>
```

## Repository layout

```
packages/
  core/                    shared engine: UI, version loaders, templates, config file
  playwright-initializr/   Playwright tool
  selenium-initializr/     Selenium tool
  vscode/                  VS Code extension (the same page in a VS Code tab)
```

## Contributing

Bug reports, ideas and code are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE) © 2026 Chirag Panchal
