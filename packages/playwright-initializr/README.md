# playwright-initializr

Set up a Playwright test project from a visual page in your browser: pick a language and a design pattern, choose package versions, preview every file and command, then create it.

```
npx playwright-initializr
```

Needs Node.js 20 or newer.

## Languages

| Language | Runner |
|---|---|
| TypeScript, JavaScript | Playwright Test |
| Python | pytest |
| Java | JUnit 5 + Maven |
| C# | NUnit + .NET |

## Design patterns

| Pattern | What you get |
|---|---|
| Page Object Model | `pages/` with one class per page, `tests/` that use them |
| Data-driven | `test-data/` with JSON and CSV rows, one test per row |
| Keyword-driven | CSV keyword tables, an object repository and keyword functions |
| Hybrid | page objects + business keywords + test data + CSV test cases |
| BDD (Gherkin) | `features/*.feature` and step definitions: playwright-bdd, pytest-bdd, Cucumber or Reqnroll |

All five patterns are available in every language.

## What else it does

- **Live versions** from npm, PyPI, Maven Central and NuGet, with the newest chosen by default.
- **Empty framework or samples:** start blank, or add a demo site and sample tests that pass right away.
- **Extras,** depending on the language: reports, Allure, parallel runs, retries, `.env` config, a saved login, API tests, remote browsers, Docker, and files for GitHub Actions, Azure Pipelines, Jenkins and GitLab CI.
- **Team standards:** export `qa-standard.json`, lock choices and version ranges, and check projects in CI.
- **Test cases:** write them step by step, import them from CSV or Excel (also exports from Jira Xray, TestRail, Zephyr and Azure Test Plans), or edit the code in the page and run the tests. Each one becomes a test in your language and design pattern.
- **Suites and folders:** tag test cases as smoke, regression or your own, sort them into folders by feature, and run one suite or folder with a click or from CI.
- **Made for teams:** each test case is a file of its own, so there are few git conflicts. Change a shared element or method once, and update every test that uses it with one click.
- **Pick, record and check:** pick elements from a page of your app in Chrome or Edge, or scan the whole page; record a test case by using the page; check that saved elements are still found after the app changes. Elements and methods (steps with a name) are saved in `qa-library.json`, so every test uses the same ones.
- **Test data:** run a test case once for each row of a table, such as several users, with `${username}` in its steps.
- **Results by step:** after a run, each failed test says the step it stopped at, with a link to the line, and shows a screenshot of the page. Run only the failed tests again, or one of them.
- **Change a test case later:** test cases that you write in the page stay listed in the project. Open one in the step editor again, run only that one, or delete it.
- **Your own projects:** add test cases to Playwright projects that this tool did not create; new tests go to the folders of the project and, in TypeScript and JavaScript, use its own `test` with its fixtures.
- **Open an existing project:** from a folder on your computer, or from GitHub, Azure Repos, GitLab or Bitbucket. See which packages are out of date, update them and run the tests.

## Without the browser

```
npx playwright-initializr --example typescript > qa-standard.json
npx playwright-initializr --config qa-standard.json --out . --test
npx playwright-initializr --check --preset qa-standard.json
npx playwright-initializr --import https://github.com/owner/repo --update --test
npx playwright-initializr --help
```

The setup page runs on `127.0.0.1` only, and every request needs a random token from the printed address.

For Selenium projects, use [selenium-initializr](https://www.npmjs.com/package/selenium-initializr).

Full documentation: https://github.com/jaduichirag/qa-initializr

License: MIT
