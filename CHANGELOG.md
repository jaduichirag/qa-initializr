# Changelog

`playwright-initializr` and `selenium-initializr` share one version. The VS Code extension has its own.

## Unreleased

### Fixed

- **The Playwright HTML report was a blank page** when opened from Project home with Playwright 1.66. The report keeps its settings in the browser's storage, which the report's sandbox does not have. Reports now get storage of their own, and they still cannot reach this tool.
- **When Windows Smart App Control blocks a Playwright browser**, the hint after the run says so, and names the browser and the file that was blocked, such as `xul.dll in firefox-1589`. Before, it gave no hint, and Firefox only showed "Couldn't load XPCOM". This often happens just after Playwright downloads a new browser.

## 0.8.0

### Atata for Selenium C#

- A new option for Selenium C#: turn on **Atata** in the list of packages, and the page objects, checks and steps of the new project use [Atata](https://atata.io/). It works with the same patterns and options as Selenide for Java below, and it is off by default.

### Selenide for Selenium Java

- A new option for Selenium Java: turn on **com.codeborne:selenide** in the list of packages, and the page objects, checks and steps of the new project use [Selenide](https://selenide.org/). It works with all five design patterns, parallel runs, the saved login, API tests and remote browsers, and it is off by default.
- Test cases that you write or record, and those that you add or change later, use it too.
- The README says how this tool differs from Selenide, Atata and Nightwatch, and when each of them is the better choice.

## 0.7.0

### Login, API, Docker and CI in new projects

Six new features for every language and design pattern. They are off until you turn them on under **Features**, and the README of the project says how to use each one.

- **Saved login**: each run logs in once, with `LOGIN_USER` and `LOGIN_PASSWORD` from `.env`, and every test starts logged in. It fills in most login pages by itself. Test cases that you add later start logged in too.
- **API tests**: an `ApiClient` that calls the API of your app, to test it or to make the data that a test needs.
- **Remote browsers**: set `REMOTE_URL` to run the browsers on Selenium Grid, a Playwright server, or a service such as BrowserStack.
- **Docker**: a `Dockerfile` and `compose.yaml`, so `docker compose up --build --exit-code-from tests` runs the tests with nothing else to install. Selenium gets its browser in a container of its own.
- **Jenkins** and **GitLab CI**: a `Jenkinsfile` and a `.gitlab-ci.yml` that run the tests, show the results and keep the reports.

### A clearer Project home

- Project home has four pages now: **Overview**, **Test cases**, **Suites**, and **Elements and methods**.
- **Test cases** has a search (title, step, element or file) and filters for suite and folder, and **Run these** runs what is listed.
- **Suites** shows each suite with its number of test cases. Make, rename or remove a suite, and tick the test cases that are in it.

### Test cases of a team

- **A file for each test case**: they are saved in `qa-testcases/`, in their folders, and not in one `qa-testcases.json` anymore. Two people who add or change different test cases get no git conflicts. The first change in an older project splits its file; after that, everybody in the team needs this version or newer.
- New keyword-driven projects have a locators file for each table in `object-repository/`, for the same reason. Older ones go on with one `locators.json`.
- **Update the tests** when a named element or a method changed: the page says which tests are from before the change, and writes them again. New names reach all test cases that use them. Code that you changed by hand stays until you say so.
- The page asks before it deletes an element or a method that something still uses.

### Go through all pages of a list

- The new step **For each page** (**+ Pages** in the editor) runs its steps on each page of a list or table. Give it the button for the next page; it stops when the button is gone or disabled, or when the page has a text that you choose. It works in every language. Keyword-driven and BDD tables have no loops, so it becomes a note there.

### Suites and folders

- **Suites**: give a test case tags such as `smoke, regression`, and run one suite with **Suite** in Project home. The tests get the tags of their own framework (Playwright tags, pytest markers, JUnit tags, TestNG groups, NUnit, xUnit and MSTest categories, RSpec and Cucumber tags), so the command line and CI can run a suite too. The list also has tags that you wrote by hand.
- **Folders**: give a test case a folder such as `checkout/cards`, and its test goes there, in every language and design pattern. Project home lists the test cases by folder, and **Run folder** runs one.
- Both work in projects of your own, and in CSV files as the columns `Folder` and `Suites`. The README of a new project says how to run a suite.
- Keyword tables can be in subfolders and have a `tags` row. A keyword-driven project from an older version keeps its tables in one folder without tags, because its reader does not know them; the page says so.

### Fixed

- Closing the test case editor right after a change of an element or a method keeps that change.
- The editor shows a file again when the tool wrote it, such as after **Edit** of its test case.
- **Import CSV or Excel** keeps the data rows of a test case. They were lost before.
- In your own C# projects, a new test no longer copies the categories of the other tests.
- In C# projects, **Last run** shows a run in which every test was skipped. It showed no result before.
- The hint after a failed run no longer blames the network when the output only has an error such as `FileNotFoundError` or `ModuleNotFoundError`. When Windows Smart App Control blocked a program, such as Selenium Manager, the hint says so.

## 0.6.1

The first 0.6 version on npm; 0.6.0 was not published.

### Project home

- **Change a saved test case**: test cases that you write in the page are listed in Project home, and **Edit** opens one in the step editor again. Saving writes its files again; a new title renames them. If you changed a file by hand, the page asks before it replaces it, and rows you added to a data file stay. **Delete** removes a test case with its files. The test cases are in `qa-testcases.json` in the project. Test cases added with older versions are not in that file, so they are not listed.
- **Run one test**, or **only the tests that failed** in the last run, in every language. In Java keyword-driven projects, all keyword tables run again when one failed.
- **The screenshot of a failed test** is next to its error. Click it to see it large.

### New projects

- A failed test saves a screenshot of the page in every language, in `test-results/`. It was only in Playwright JavaScript and TypeScript before.

### Fixed

- In C# projects, **Run tests** builds first when a test changed.
- **Last run** lists the failed scenarios of newer Cucumber versions with their errors. It showed only the count. Java BDD projects count their scenarios, not the one test that runs them.
- The names of failed Playwright tests have no step in them anymore, and names of pytest tests with spaces in their data are complete.
- *Failed at step* does not show comments of the code that runs keywords and BDD steps anymore.
- `--test` now runs your own test cases when the sample tests are off. It used to only install the project.
- On Windows, when Python packages can't be installed because the folder path is too long, the tool now says so.
- The setup page: no stray "null" above the test cases, the "ready" count and the red border of a test case change while you type, and a long folder path no longer makes the page scroll sideways.

## 0.5.1

### Fixed

- **Run buttons** that the page adds later, such as **Install and run tests** under the test cases, no longer start a second run while one is going. A second click used to reset the checklist and mark its first step as failed while the first run went on.
- When browsers cannot start, the hint now names every reason (blocked by security software, missing WebKit files or system libraries) and says when the tests passed in the other browsers.

### Releases

- Releases are staged on npm from a version tag by a GitHub Actions workflow with trusted publishing, and go live once approved with 2FA.

## 0.5.0

### Design patterns in every language

- **Data-driven, Keyword-driven, Hybrid and BDD** now work in Python, Java, C# and Ruby, and in Selenium JavaScript and TypeScript, as they did in Playwright TypeScript and JavaScript. Each language uses its usual tools: pytest-bdd, Cucumber (run from JUnit in Java), Reqnroll, Jackson, System.Text.Json and the csv gem.
- Keyword tables and BDD steps share one list of 40 keywords in every language, so a CSV table or a feature file runs the same anywhere. In Selenium, labels and roles become XPath.
- **Test cases** that you write in the page are added in the project's pattern in every language: a data file and a test that reads it, a keyword table, or a scenario.
- Run results read Cucumber's summary in Ruby, JavaScript and TypeScript BDD projects.

### Projects of your own, in every language

- **Add test cases** now works in Selenium C#, JavaScript, TypeScript and Ruby projects that the tool did not create, as it did for Java and Python. New tests follow the project: its folders and namespaces, its test runner (NUnit, xUnit, MSTest, Mocha or Jest, RSpec), its base class, driver helper or `spec_helper` driver, and ES modules or CommonJS.
- **Playwright projects of your own** too: in TypeScript and JavaScript, tests go to the `testDir` of `playwright.config` and use the project's own `test` with its fixtures; in Python they go next to its tests; in Java (JUnit 5, TestNG) and C# (NUnit) they start Playwright themselves.
- CI adds test cases to a sample project of each kind and compiles it, or loads its tests.

### Recording

- **Hover**: click it, then the element to move the mouse over.
- Dragging an element onto another records a **Drag to** step, with HTML drag and drop or with the mouse.
- Choosing a file records an **Upload** step with the file's name.

### VS Code extension

- **Check Against the Team Standard** lists what does not follow the standard in the **Problems** panel, on the line of each package, and checks again when a package file is saved. **Update to the Team Standard** sets the versions and offers to install them. The setting `qaInitializr.teamStandard` names the standard: a file or an `https://` address.

### Docs

- A short demo GIF at the top of the README.

## 0.4.0

The first version for npm. The VS Code extension is 0.1.0.

### Test cases that stay maintainable

- **Named elements**, grouped by page, such as *Login page > Username field*. Steps use the name, and the code gets one locator for each. Change it once, and every test follows.
- **Methods**: steps with a name and inputs, such as *Log in (user, password)*, that test cases call. The code gets one method that every test calls.
- Both are saved with the project, in `qa-library.json`, and edited in Project home.

### Pick, scan, record, check

- **Pick from page** opens your app in Chrome or Edge. Click an element to add it, with a target that finds only it, in Playwright and in Selenium. Ids and classes that a build made up are not used. This works in frames too.
- **Scan page** lists every element of a page to choose from.
- **Record steps** turns what you do in the page into a test case: clicks, typed text, choices, ticks and Enter. **Check a text** adds a check. Recording goes on in the pages your clicks open, and in frames. **Record here** adds steps to a test case or a method you already have.
- **Check elements** marks each saved element *Found*, *Not found*, *Finds 2* or *Not shown* on the page open in the picker window, so you know which locators to fix after the app changes.

### Test data

- **+ Data** gives a test case a table, such as users and passwords. Each row becomes a test of its own, in every language and design pattern, with `${column}` in the steps.
- CSV and Excel files keep the data: **Save as CSV** writes it, and **Import CSV or Excel** reads it back.

### Results by step

- After a run, each failed test says the step it stopped at, such as *Failed at step 3: Click Log in button*, with a link to the line in the editor. This works for Java, Python, JavaScript and TypeScript, C# and Ruby output.

### Projects of your own

- **Add test cases** works in Selenium Java and Selenium Python projects that this tool did not create.
  - Java: the tests extend your base test and use its driver (a field, a getter or a `ThreadLocal`), with TestNG, JUnit 5 or JUnit 4.
  - Python: the tests take your driver fixture, or use `usefixtures` or your base class, as your tests do.
- Project home shows what was found before anything is written. Files that are yours are never written over.

### Fixed

- Playwright failures with a long test name are listed in Last run.
- A test case title that ends with a quote or a backslash no longer breaks the Python code.
- In the narrow Project home column, step elements show their full name.

## 0.3.0

- Check mode for CI (`--check`), and update a project to a new team standard.
- Project home: run the tests, see the last run, open reports, set the base URL, update packages.
- Open a project from a folder, or from GitHub, Azure Repos, GitLab or Bitbucket.
- Write test cases in the page, step by step, with loops, conditions, variables and waits, or import them from CSV and Excel (Jira Xray, TestRail, Zephyr and Azure Test Plans exports).
- A code editor in the page.
- Install Java and Maven from the page when they are missing.
- The VS Code extension.

## 0.2.0

- All languages: Playwright for TypeScript, JavaScript, Python, Java and C#; Selenium for Java, Python, C#, JavaScript, TypeScript and Ruby.
- Design patterns: data-driven, keyword-driven, hybrid and BDD.
- Team standards: company presets from a URL, locked choices and version ranges.

## 0.1.0

- The setup page, with live package versions, a preview of every file and command, and templates.
- Export and import of the config file, `qa-standard.json`.
