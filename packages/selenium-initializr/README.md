# selenium-initializr

Set up a Selenium WebDriver test project from a visual page in your browser: pick a language, choose package versions, preview every file and command, then create it.

```
npx selenium-initializr
```

Needs Node.js 20 or newer.

## Languages

| Language | Runner |
|---|---|
| Java | JUnit 5 + Maven |
| Python | pytest |
| C# | NUnit + .NET |
| JavaScript, TypeScript | Mocha |
| Ruby | RSpec |

Every project has a `pages/` folder with a base page and a driver setup for Chrome, Firefox and Edge. Pick a design pattern for the tests: Page Object Model, Data-driven (JSON and CSV rows), Keyword-driven (CSV keyword tables and an object repository), Hybrid, or BDD with Gherkin feature files (Cucumber, pytest-bdd or Reqnroll).

## What else it does

- **Live versions** from Maven Central, PyPI, NuGet, npm and RubyGems, with the newest chosen by default.
- **Empty framework or samples:** start blank, or add a demo site and sample tests that pass right away.
- **Extras,** depending on the language: reports, Allure, parallel runs, retries, `.env` config, a saved login, API tests, remote browsers, Docker, and files for GitHub Actions, Azure Pipelines, Jenkins and GitLab CI.
- **Team standards:** export `qa-standard.json`, lock choices and version ranges, and check projects in CI.
- **Test cases:** write them step by step, import them from CSV or Excel (also exports from Jira Xray, TestRail, Zephyr and Azure Test Plans), or edit the code in the page and run the tests. Each one becomes a test in your language and design pattern.
- **Suites and folders:** tag test cases as smoke, regression or your own, sort them into folders by feature, and run one suite or folder with a click or from CI.
- **Made for teams:** each test case is a file of its own, so there are few git conflicts. Change a shared element or method once, and update every test that uses it with one click.
- **Pick, record and check:** pick elements from a page of your app in Chrome or Edge, or scan the whole page; record a test case by using the page; check that saved elements are still found after the app changes. Elements and methods (steps with a name) are saved in `qa-library.json`, so every test uses the same ones.
- **Test data:** run a test case once for each row of a table, such as several users, with `${username}` in its steps.
- **Results by step:** after a run, each failed test shows a screenshot of the page and, except in JavaScript and TypeScript, the step it stopped at, with a link to the line. Run only the failed tests again, or one of them.
- **Change a test case later:** test cases that you write in the page stay listed in the project. Open one in the step editor again, run only that one, or delete it.
- **Your own projects:** add test cases to projects that this tool did not create, in every language; new tests follow their base class, driver fixture or helper, their test runner and their folders.
- **Open an existing project:** from a folder on your computer, or from GitHub, Azure Repos, GitLab or Bitbucket. See which packages are out of date, update them and run the tests.

## Without the browser

```
npx selenium-initializr --example java > qa-standard.json
npx selenium-initializr --config qa-standard.json --out . --test
npx selenium-initializr --check --preset qa-standard.json
npx selenium-initializr --import https://github.com/owner/repo --update --test
npx selenium-initializr --help
```

The setup page runs on `127.0.0.1` only, and every request needs a random token from the printed address.

For Playwright projects, use [playwright-initializr](https://www.npmjs.com/package/playwright-initializr).

Full documentation: https://github.com/jaduichirag/qa-initializr

License: MIT
