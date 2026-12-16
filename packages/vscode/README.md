# QA Initializr for VS Code

Create Playwright and Selenium test projects, run their tests and see the results without leaving VS Code.

It is the same tool as [`npx playwright-initializr`](https://www.npmjs.com/package/playwright-initializr) and [`npx selenium-initializr`](https://www.npmjs.com/package/selenium-initializr), shown in a VS Code tab.

![New Test Project from the Command Palette: choose a language, preview the files, create and install the project, and see 2 tests pass in the project home and the status bar](https://raw.githubusercontent.com/jaduichirag/qa-initializr/main/docs/images/vscode-demo.gif)

*The install is sped up in this recording.*

## Start

Click the **QA Initializr** icon (a tick in a square) in the Activity Bar, the column of icons at the side of VS Code, then **New Test Project** or **Open Project Home**.

## Commands

The same and more are in the Command Palette (Ctrl+Shift+P, or Cmd+Shift+P on a Mac). Type **QA Initializr**:

- **New Test Project**: choose Playwright or Selenium; TypeScript, JavaScript, Python, Java, C# or Ruby (Ruby with Selenium only); and a design pattern (Page Object Model, data-driven, keyword-driven, hybrid or BDD). Write test cases in a table, see every file before it is created, then create the project in your workspace folder. VS Code offers to open it.
- **Open Project Home**: the home of the test project in your workspace. Run the tests (in one browser, or with the browser shown), see how many passed and failed, each error with a screenshot of the page, run only the failed tests again, open the HTML report, set the base URL of your app, add test cases, and update packages.
- **Open a Test Project from Git or a Folder**: download a project from GitHub, Azure Repos, GitLab or Bitbucket, or open a folder, and see what it has.
- **Check Against the Team Standard**: compare the packages of a project with your team's `qa-standard.json` (from **Export config**) or an `https://` address. What does not follow it shows in the **Problems** panel, on the line of each package, as an error or a warning, and is checked again when you save a package file. Set `qaInitializr.teamStandard` in the settings so it does not ask which standard.
- **Update to the Team Standard**: set the versions that the standard wants (it never removes a package), then install them in a terminal.
- **Stop the Server**

Right-click a folder in the Explorer for **Open Project Home**, **New Test Project** and **Check Against the Team Standard** there.

The status bar shows the result of the last run, such as `2 failed, 10 passed`. Click it to open the project home.

Test files in the project home open in the VS Code editor.

In **Add test cases**, pick elements from a page of your app, record test cases by using the page, give a test case rows of test data, and check that saved elements are still found. The test cases you write stay listed in the project home, where you can search them, run one, a suite or a folder, edit the steps or delete a test case. After a run, each failed test says the step it stopped at (not in Selenium JavaScript and TypeScript).

## Good to know

- Everything runs on your computer. The tool starts a small server on `127.0.0.1` with a random key, only while VS Code runs.
- Running tests runs the project's code, so the extension works only in [trusted workspaces](https://code.visualstudio.com/docs/editor/workspace-trust).
- It needs the tools of the language you pick on this computer, such as Node.js, Python, Java with Maven, .NET or Ruby.
- To debug a test, use the test extension of your framework, such as Playwright Test for VS Code.

## License

MIT
