import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig } from '../src/config.ts';
import { buildPlan } from '../src/plan.ts';
import { parseResults } from '../src/results.ts';
import { addFailedSteps, stepAt } from '../src/steps.ts';
import { expandData, parseCsv, rowsToTestCases, testCaseFiles, validateTestCases } from '../src/testcases.ts';

const login = {
  title: 'Log in',
  steps: [
    { action: 'open', value: 'login.html' },
    { action: 'fill', target: 'label:Username', value: '${username}' },
    { action: 'fill', target: 'label:Password', value: '${password}' },
    { action: 'click', target: 'role:button:Log in' },
    { action: 'expectText', value: 'Hello ${username}' },
  ],
  data: { columns: ['username', 'password'], rows: [['admin', 'a1'], ['guest', 'g1']] },
};

describe('test data', () => {
  it('checks the data of a test case', () => {
    assert.deepEqual(validateTestCases([login]).errors, []);
    const errors = (data: unknown) => validateTestCases([{ ...login, data }]).errors.join('\n');
    assert.match(errors({ columns: ['user name'], rows: [['a']] }), /data column "user name" needs letters/);
    assert.match(errors({ columns: ['username', 'username'], rows: [['a', 'b']] }), /is there twice/);
    assert.match(errors({ columns: ['username', 'password'], rows: [] }), /no rows/);
    assert.match(errors({ columns: ['username', 'password', 'role'], rows: [['a', 'b', 'c']] }), /no step uses the data column \$\{role\}/);
    assert.match(errors({ columns: ['username'], rows: [['a\nb']] }), /row 1 needs a text/);
    assert.match(errors('x'), /data needs columns and rows/);
    // A short row is filled with empty values.
    assert.deepEqual(validateTestCases([{ ...login, data: { columns: ['username', 'password'], rows: [['admin']] } }]).testCases[0].data!.rows, [['admin', '']]);
  });

  it('makes a test case for each row, named by its first value', () => {
    const expanded = expandData(validateTestCases([login]).testCases);
    assert.deepEqual(expanded.map(c => c.title), ['Log in - admin', 'Log in - guest']);
    assert.deepEqual(expanded[1].steps.map(s => s.value), ['login.html', 'guest', 'g1', undefined, 'Hello guest']);
    // Without unique, short first values, rows are numbered.
    assert.deepEqual(expandData(validateTestCases([{ ...login, data: { columns: ['username', 'password'], rows: [['x', '1'], ['x', '2']] } }]).testCases).map(c => c.title), ['Log in - row 1', 'Log in - row 2']);
  });

  it('writes a test for each row in every language', () => {
    for (const combo of combos) {
      const config = { ...defaultConfig(combo), projectName: 'd', testCases: validateTestCases([login]).testCases };
      const plan = buildPlan(config, combo);
      // qa-testcases/ has the test case as it was written, with its columns.
      const all = plan.files.filter(f => !f.path.startsWith('qa-testcases/')).map(f => f.content).join('\n');
      assert.ok(all.includes('guest') && all.includes('g1') && all.includes('admin'), combo.id);
      assert.ok(!all.includes('${username}'), `${combo.id}: no \${username} is left`);
    }
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const files = testCaseFiles({ ...defaultConfig(combo), projectName: 'd' }, combo, validateTestCases([login]).testCases, () => null).files;
    assert.deepEqual(files.map(f => f.path), ['tests/log-in-admin.spec.ts', 'tests/log-in-guest.spec.ts']);
  });
});

describe('test data in CSV and Excel', () => {
  it('reads data rows in the format that Save as CSV writes', () => {
    const csv = 'Title,Action,Target,Value,${username},${password}\r\n'
      + 'Log in,open,,login.html,,\r\nLog in,fill,label:Username,${username},,\r\nLog in,fill,label:Password,${password},,\r\n'
      + 'Log in,Data row,,,admin,a1\r\nLog in,Data row,,,guest,"g,1"\r\nOther,click,#a,,,\r\n';
    const { testCases, errors } = rowsToTestCases(parseCsv(csv));
    assert.deepEqual(errors, []);
    assert.equal(testCases[0].steps.length, 3);
    assert.deepEqual(testCases[0].data, { columns: ['username', 'password'], rows: [['admin', 'a1'], ['guest', 'g,1']] });
    // A test case without data rows has none, and keeps only the columns its rows fill in.
    assert.equal(testCases[1].data, undefined);
    assert.deepEqual(validateTestCases(testCases).errors, []);
  });

  it('reads rows with only data under a test case with written steps', () => {
    const csv = 'Title,Steps,${query}\nSearch,"Open /\nType ${query} into the Search field",\n,,shoes\n,,boots\n';
    const [search] = rowsToTestCases(parseCsv(csv)).testCases;
    assert.equal(search.steps.length, 2);
    assert.deepEqual(search.data, { columns: ['query'], rows: [['shoes'], ['boots']] });
  });
});

describe('failed steps', () => {
  const java = `package com.example.tests;

class LogInTest {
  @ParameterizedTest(name = "{0}")
  void logIn(String browser) {
    StepsPage steps = new StepsPage(driver);
    // Open login.html
    steps.openPath("login.html");
    // Fill Username with "demo"
    steps.fill(By.id("u"), "demo");
    // Click Log in button
    steps.clickOn(By.id("go"));
    // Expect "Hello" to be shown
    assertTrue(steps.hasText(By.tagName("body"), "Hello"));
  }
}
`;

  it('finds the step above a line of a test', () => {
    assert.deepEqual(stepAt(java, 12), { text: 'Click Log in button', number: 3 });
    assert.deepEqual(stepAt(java, 14), { text: 'Expect "Hello" to be shown', number: 4 });
    assert.equal(stepAt(java, 4), null);
    assert.equal(stepAt(java, 999), null);
    const spec = "test('Log in', async ({ page }) => {\n  await test.step('Open login.html', async () => {\n    await page.goto('login.html');\n  });\n  await test.step('Expect \\'Hi\\' to show', async () => {\n    await expect(page.locator('body')).toContainText('Hi');\n  });\n});\n";
    assert.deepEqual(stepAt(spec, 6), { text: "Expect 'Hi' to show", number: 2 });
  });

  it('adds the failed step to the results of each runner', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-steps-'));
    try {
      fs.mkdirSync(path.join(dir, 'src/test/java/com/example/tests'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/test/java/com/example/tests/LogInTest.java'), java);
      fs.mkdirSync(path.join(dir, 'tests'));
      fs.writeFileSync(path.join(dir, 'tests/test_log_in.py'), 'def test_log_in(driver, base_url) -> None:\n    """Log in"""\n    steps = StepsPage(driver, base_url)\n    # Open login.html\n    steps.open_path("login.html")\n    # Click Log in button\n    steps.click_on((By.ID, "go"))\n');
      fs.writeFileSync(path.join(dir, 'tests/log-in.spec.ts'), "import { test, expect } from '@playwright/test';\n\ntest('Log in', async ({ page }) => {\n  // Open login.html\n  await page.goto('login.html');\n  // Click Log in button\n  await page.getByRole('button', { name: 'Log in' }).click();\n});\n");

      const maven = `[INFO] Running com.example.tests.LogInTest
[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 3.2 s <<< FAILURE! -- in com.example.tests.LogInTest
[ERROR] com.example.tests.LogInTest.logIn(String)[1] -- Time elapsed: 3.1 s <<< FAILURE!
org.openqa.selenium.TimeoutException: Expected condition failed
\tat org.openqa.selenium.support.ui.WebDriverWait.timeoutException(WebDriverWait.java:84)
\tat com.example.pages.StepsPage.clickOn(StepsPage.java:30)
\tat com.example.tests.LogInTest.logIn(LogInTest.java:12)
[ERROR] Failures:
[ERROR]   LogInTest.logIn:12 TimeoutException Expected condition failed
[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0
`;
      const m = addFailedSteps(dir, maven, parseResults(maven, 'maven')!);
      assert.deepEqual(m.failures[0].step, { text: 'Click Log in button', number: 3, file: 'src/test/java/com/example/tests/LogInTest.java', line: 12 });

      // The comments of the code that runs the rows of a table are not steps.
      fs.writeFileSync(path.join(dir, 'src/test/java/com/example/tests/KeywordTest.java'), 'class KeywordTest {\n  void runs() {\n    // dragTo drops on another element.\n    actions.run();\n  }\n}\n');
      const table = '[ERROR] Errors:\n[ERROR]   KeywordTest.runs:4 Timeout\n\tat com.example.tests.KeywordTest.runs(KeywordTest.java:4)\n[INFO]\n[ERROR] Tests run: 1, Failures: 0, Errors: 1, Skipped: 0\n';
      const run = parseResults(table, 'maven')!;
      assert.equal(run.failures.length, 1);
      assert.equal(addFailedSteps(dir, table, run).failures[0].step, undefined);

      const pytest = `tests/test_log_in.py F
=================================== FAILURES ===================================
________________________________ test_log_in ___________________________________
tests/test_log_in.py:7: in test_log_in
    steps.click_on((By.ID, "go"))
E   selenium.common.exceptions.TimeoutException: Message:
=========================== short test summary info ============================
FAILED tests/test_log_in.py::test_log_in - selenium.common.exceptions.TimeoutException
============================== 1 failed in 12.01s ==============================
`;
      assert.deepEqual(addFailedSteps(dir, pytest, parseResults(pytest, 'pytest')!).failures[0].step, { text: 'Click Log in button', number: 2, file: 'tests/test_log_in.py', line: 7 });

      const playwright = `  1) [chromium] › tests/log-in.spec.ts:3:5 › Log in ───────────────────────────────

    TimeoutError: locator.click: Timeout 10000ms exceeded.

       5 |   await page.goto('login.html');
       6 |   // Click Log in button
    >  7 |   await page.getByRole('button', { name: 'Log in' }).click();
         |                                                      ^
        at C:\\\\project\\\\tests\\\\log-in.spec.ts:7:54

  1 failed
    [chromium] › tests/log-in.spec.ts:3:5 › Log in ────────────────────────────────
`;
      assert.deepEqual(addFailedSteps(dir, playwright, parseResults(playwright, 'playwright')!).failures[0].step, { text: 'Click Log in button', number: 2, file: 'tests/log-in.spec.ts', line: 7 });

      // A long title has no ─ line after it in Playwright's output.
      const long = playwright.replace(/ › Log in ─+$/m, ' › Log in › Click Log in button with a very long title that fills the whole line of the terminal');
      const parsed = parseResults(long, 'playwright')!;
      assert.equal(parsed.failures.length, 1);
      assert.equal(addFailedSteps(dir, long, parsed).failures[0].step?.text, 'Click Log in button');

      // An output that points to no test file leaves the failure as it is.
      const other = maven.replace(/LogInTest\.java:12/, 'Other.java:5');
      assert.equal(addFailedSteps(dir, other, parseResults(other, 'maven')!).failures[0].step, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
