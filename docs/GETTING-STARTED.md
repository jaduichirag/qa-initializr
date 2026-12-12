# Getting started

This guide takes you from nothing to a test project with your own test cases, run with test data, in about ten minutes. You need Node.js 20 or newer, and Chrome or Edge.

## 1. Start the tool

Until it is on npm, run it from source:

```
git clone https://github.com/jaduichirag/qa-initializr.git
cd qa-initializr
npm install
npm run build
node packages/playwright-initializr/dist/cli.js
```

Use `packages/selenium-initializr/dist/cli.js` for Selenium. The tool prints an address such as `http://127.0.0.1:4317/?token=...` and opens it in your browser. Keep the terminal open while you use it.

## 2. Create a project

1. Pick a **language** and a **test runner**, such as TypeScript with Playwright Test, or Java with JUnit 5.
2. Pick a **design pattern**. *Page Object Model* is a good start.
3. Leave the package versions as they are (the newest ones), and turn extras such as reports or CI files on or off.
4. Look at the **Files** tab: every file and its content, before anything is written.
5. Choose a folder under **Create it in this folder** and click **Create and install**. Then click **Run tests**. The sample tests run against a small demo page that comes with the project, so they pass with no network.

The page now shows the **Project home** of your project. To use a project you already have, click **Open project** at the top instead.

## 3. Name the elements of your app

In Project home, click **Add test cases**. Under **Named elements**:

1. Type the address of a page of your app, such as its login page, and click **Pick from page**. The page opens in a Chrome or Edge window of its own.
2. Click an element there, such as the Username field. It is added as *Login page > Username field* with a target that finds only that element, such as `label:Username`.
3. Or click **Scan page** to list every element of the page at once, and untick the ones you do not need.

Press Esc in that window to use the page as usual, such as to log in, and Esc again to go on picking.

## 4. Record a test case

With the page open in the picker window, click **Record steps** and use your app: type a user name, click Log in, and so on. Each action becomes a step, and each element gets a name. To check a text, click **Check a text**, then the element whose text the test should find. **Hover** records moving the mouse over an element the same way, and dragging or choosing a file is recorded too. Click **Stop recording** and give the test case a title.

![A test case recorded in the picker window](images/recording.png)

To add steps to a test case or a method you already have, click **Record here** under it.

Steps you do in many tests, such as logging in, can become a **method**: steps with a name and inputs (`user, password`), that test cases call with **+ Call method**. Change a method or an element once, and every test that uses it follows.

## 5. Run it with test data

Click **+ Data** under the test case. Name the columns, such as `username, password`, add a row for each user, and use the columns in the steps as `${username}`:

![A test case with a data table](images/test-data.png)

Each row becomes a test of its own, such as *Log in - admin* and *Log in - guest*.

Click **Add to the project**. The tool writes a test file for each row, in your language and design pattern, and the elements and methods once, shared by every test. Nothing else in the project changes. The **Files** tab shows the code first if you click **Show the files first**.

## 6. Run the tests and read the results

Click **Run tests** in Project home. **Last run** shows how many passed and failed, and for each failed test the step it stopped at, with a link to that line in the editor:

![The step each failed test stopped at](images/failed-step.png)

**Open the HTML report** shows the full report of the framework.

## 7. Keep the elements up to date

When your app changes, open a page in the picker window and click **Check elements**. Each named element is marked *Found* when its target finds exactly one element, *Not found*, *Finds 2* when it finds more than one, or *Not shown* when it is hidden:

![Named elements checked on the open page](images/check-elements.png)

Pick again the ones that are not found, or fix their targets, and add the test cases again.

## 8. Share it with your team

- Your elements and methods are saved in `qa-library.json` in the project. Commit it, so the whole team uses the same names.
- **Export config** saves your setup as `qa-standard.json`. Others start the same project with **Import config**, or with no browser at all:

  ```
  playwright-initializr --config qa-standard.json --out . --test
  ```

- Test cases written in Excel or exported from Jira Xray, TestRail, Zephyr or Azure Test Plans come in with **Import CSV or Excel**.

## Projects you did not create with this tool

**Add test cases** also works in test projects of your own, in every language of both tools. The tool reads how they are laid out (your base test or driver fixture, your packages and folders), shows it in Project home, and writes new tests the same way. Files that are yours are never written over.

## When something goes wrong

- **The picker window does not open:** the tool needs Chrome or Edge. To use another Chromium browser, set `QA_BROWSER` to its path.
- **`spawn UNKNOWN` or "blocked by an Application Control policy" when tests start:** Windows (Smart App Control or a company policy) blocks the browser or driver that the test framework downloaded. Use the Chrome on your computer instead, such as `channel: 'chrome'` in `playwright.config.ts`, or ask your IT team to allow the driver.
- **A test fails at a step:** click the link next to *Failed at step N* to open that line, or **Show the output** for the full log.

More about each part of the tool is in the [README](../README.md).
