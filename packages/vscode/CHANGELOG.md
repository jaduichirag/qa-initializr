# Changelog

## 0.4.0

- **QA Initializr in the sidebar**: click its icon in the Activity Bar for buttons that create a test project, open the project home, get a project from Git or a folder, and check it against the team standard.

## 0.3.0

- **Change a saved test case**: test cases that you write in the page are listed in the project home. **Edit** opens one in the step editor again, and **Delete** removes it with its files. Test cases added with older versions are not listed.
- **Run one test**, or **only the tests that failed** in the last run. In Java keyword-driven projects, all keyword tables run again when one failed.
- **The screenshot of a failed test** is next to its error. New projects save one in every language.
- The last run lists the failed scenarios of newer Cucumber versions with their errors.
- In C# projects, **Run tests** builds first when a test changed.
- When a run fails, the hint no longer blames the network for errors such as `FileNotFoundError`, and it says when Windows Smart App Control blocked a program.

## 0.2.1

- The README shows a demo of the extension.
- On Windows, when Python packages can't be installed because the folder path is too long, the output now says so.
- The setup page: no stray "null" above the test cases, the "ready" count and the red border of a test case change while you type, and a long folder path no longer makes the page scroll sideways.

## 0.2.0

- **Check Against the Team Standard**: what does not follow the team standard shows in the Problems panel, on the line of each package, and is checked again when a package file is saved.
- **Update to the Team Standard**: sets the versions of the standard and offers to install them.
- The setting `qaInitializr.teamStandard`: the standard to check against, a file or an `https://` address.

## 0.1.0

- First version: create Playwright and Selenium test projects, open a project home, run tests with a browser choice and the browser shown, see the results in the page and the status bar, open the HTML report, add test cases and update packages.
