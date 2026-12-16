import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { parseResults, runnerOf } from '../src/results.ts';

describe('test results', () => {
  it('knows the runner of each combo', () => {
    const runner = (id: string) => runnerOf(combos.find(c => c.id === id)!);
    assert.equal(runner('playwright-typescript'), 'playwright');
    assert.equal(runner('selenium-typescript'), 'mocha');
    assert.equal(runner('selenium-python'), 'pytest');
    assert.equal(runner('playwright-java'), 'maven');
    assert.equal(runner('selenium-csharp'), 'dotnet');
    assert.equal(runner('selenium-ruby'), 'rspec');
  });

  it('reads Playwright Test', () => {
    const output = `
Running 4 tests using 2 workers

  1) [chromium] › tests/login.spec.ts:5:7 › Login › logs in ────────────────────────

    Error: expect(locator).toHaveText(expected) failed

    Locator: getByRole('status')
    Expected: "Welcome"

  1 failed
    [chromium] › tests/login.spec.ts:5:7 › Login › logs in ─────────────────────────
  1 skipped
  2 passed (3.1s)
`;
    const r = parseResults(output, 'playwright')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [2, 1, 1, '3.1s']);
    assert.deepEqual(r.failures, [{ name: '[chromium] › tests/login.spec.ts:5:7 › Login › logs in', message: 'Error: expect(locator).toHaveText(expected) failed' }]);
    assert.equal(parseResults('\x1b[32m  3 passed\x1b[39m (2.0s)\n', 'playwright')!.passed, 3);
  });

  const failed = (feature: string) => `
Failed scenarios:
  1) Bad login # ${feature}:3
       Then I see "x" # steps
           TimeoutError: waiting for x
           Wait timed out

5 scenarios (4 passed, 1 failed)
24 steps (23 passed, 1 failed)
0m 36.211s (0m 36.176s executing your code)
`;

  it('reads the failed scenarios of newer Cucumber versions', () => {
    assert.deepEqual(parseResults(failed('features\\bad.feature'), 'mocha')!.failures, [{ name: 'Bad login (features/bad.feature:3)', message: 'TimeoutError: waiting for x' }]);
  });

  it('counts the scenarios of a Java project instead of the test that runs them', () => {
    const java = (tests: string) => `${failed('file:///C:/My%20work/p/features/bad.feature')}
[ERROR] Failures: 
[ERROR]   FeaturesTest.scenarios:18 Some scenarios failed
[INFO] 
[ERROR] ${tests}
`;
    const one = parseResults(java('Tests run: 1, Failures: 1, Errors: 0, Skipped: 0'), 'maven')!;
    assert.deepEqual([one.passed, one.failed, one.failures], [4, 1, [{ name: 'Bad login (features/bad.feature:3)', message: 'TimeoutError: waiting for x' }]]);
    // A second browser where all passed, and one more test.
    const more = parseResults(`5 scenarios (5 passed)\n${java('Tests run: 3, Failures: 1, Errors: 0, Skipped: 0')}`, 'maven')!;
    assert.deepEqual([more.passed, more.failed], [10, 1]);
  });

  it('leaves the step that failed out of the name of a Playwright test', () => {
    const output = `
  1) [chromium] › tests\\bad.spec.ts:3:1 › Bad login › Click "Not there" ─────

    Error: no

  1 failed
    [chromium] › tests\\bad.spec.ts:3:1 › Bad login ─────────────
`;
    assert.deepEqual(parseResults(output, 'playwright')!.failures, [{ name: '[chromium] › tests\\bad.spec.ts:3:1 › Bad login', message: 'Error: no' }]);
  });

  it('reads pytest', () => {
    const output = `
FAILED tests/test_login.py::test_login[chromium] - AssertionError: assert 'a' == 'b'
ERROR tests/test_cart.py::test_add - fixture 'shop' not found
=========== 1 failed, 3 passed, 1 skipped, 1 error in 4.21s ===========
`;
    const r = parseResults(output, 'pytest')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [3, 2, 1, '4.21s']);
    assert.equal(r.failures[0].name, 'tests/test_login.py::test_login[chromium]');
    assert.equal(r.failures[0].message, "AssertionError: assert 'a' == 'b'");
    assert.equal(r.failures.length, 2);
    assert.equal(parseResults('==== 5 passed in 1.00s ====', 'pytest')!.passed, 5);
    assert.deepEqual(parseResults('FAILED tests/t.py::test_k[chrome-log in] - KeyError: [x]\nFAILED tests/t.py::test_k[a] - b] - c\n=== 2 failed in 1.00s ===', 'pytest')!.failures,
        [{ name: 'tests/t.py::test_k[chrome-log in]', message: 'KeyError: [x]' }, { name: 'tests/t.py::test_k[a]', message: 'b] - c' }]);
  });

  it('reads Maven Surefire', () => {
    const output = `
[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 19.62 s <<< FAILURE! -- in Log in
[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.633 s -- in com.example.tests.LoginTest
[ERROR] Failures:
[ERROR]   LogInWithTheRightPasswordTest.logInWithTheRightPassword:63 Page URL expected to match regex
       - unexpected value "file:///login.html"
[ERROR] Tests run: 5, Failures: 1, Errors: 0, Skipped: 1
[INFO] BUILD FAILURE
[INFO] Total time:  41.2 s
`;
    const r = parseResults(output, 'maven')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [3, 1, 1, '41.2 s']);
    assert.deepEqual(r.failures, [{ name: 'LogInWithTheRightPasswordTest.logInWithTheRightPassword', message: 'Page URL expected to match regex' }]);
  });

  it('reads dotnet test, old and new output', () => {
    const vstest = `
  Failed LogInWithTheRightPassword [2 s]
  Error Message:
   Expected: True
  But was:  False
Failed!  - Failed:     1, Passed:     3, Skipped:     1, Total:     5, Duration: 4 s - my-tests.dll (net10.0)
`;
    const r = parseResults(vstest, 'dotnet')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [3, 1, 1, '4 s']);
    assert.deepEqual(r.failures, [{ name: 'LogInWithTheRightPassword', message: 'Expected: True' }]);
    const skipped = parseResults('Skipped! - Failed:     0, Passed:     0, Skipped:     1, Total:     1, Duration: 11 ms - my-tests.dll (net10.0)', 'dotnet')!;
    assert.deepEqual([skipped.passed, skipped.failed, skipped.skipped], [0, 0, 1]);
    const mtp = parseResults('Test summary: total: 6, failed: 0, succeeded: 6, skipped: 0, duration: 3s', 'dotnet')!;
    assert.deepEqual([mtp.passed, mtp.failed, mtp.duration], [6, 0, '3s']);
  });

  it('reads mocha', () => {
    const output = `
  Login
    ✔ opens the page
    1) logs in

  1 passing (2s)
  1 failing
  1 pending

  1) Login
       logs in:
     AssertionError: expected 'a' to equal 'b'
      at Context.<anonymous> (test/login.spec.js:10:5)
`;
    const r = parseResults(output, 'mocha')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [1, 1, 1, '2s']);
    assert.deepEqual(r.failures, [{ name: 'Login › logs in', message: "AssertionError: expected 'a' to equal 'b'" }]);
  });

  it('reads RSpec', () => {
    const output = `
Failures:

  1) Login logs in
     Failure/Error: expect(page.status).to eq('Welcome')

Finished in 3.2 seconds (files took 0.4 seconds to load)
4 examples, 1 failure, 1 pending

Failed examples:

rspec ./spec/login_spec.rb:12 # Login logs in
`;
    const r = parseResults(output, 'rspec')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [2, 1, 1, '3.2 seconds']);
    assert.deepEqual(r.failures, [{ name: 'Login logs in (./spec/login_spec.rb:12)', message: "expect(page.status).to eq('Welcome')" }]);
  });

  it('reads cucumber in BDD projects, from cucumber-js and Ruby', () => {
    const js = `Failures:

1) Scenario: Wrong password is rejected # features/login.feature:9
   ✔ Before # steps/world.ts:15
   ✖ Then I see the message "Wrong" # steps/loginSteps.ts:16

5 scenarios (1 failed, 1 undefined, 3 passed)
34 steps (1 failed, 1 undefined, 2 skipped, 30 passed)
0m12.345s (executing steps: 0m12.001s)
`;
    const r = parseResults(js, 'mocha')!;
    assert.deepEqual([r.passed, r.failed, r.skipped, r.duration], [3, 2, 0, '0m12.345s']);
    assert.deepEqual(r.failures.map(f => f.name), ['Wrong password is rejected (features/login.feature:9)']);
    const rb = `Failing Scenarios:
cucumber features/login.feature:9 # Scenario: Wrong password is rejected

5 scenarios (1 failed, 4 passed)
34 steps (1 failed, 33 passed)
0m4.210s
`;
    const r2 = parseResults(rb, 'rspec')!;
    assert.deepEqual([r2.passed, r2.failed, r2.duration], [4, 1, '0m4.210s']);
    assert.deepEqual(r2.failures.map(f => f.name), ['Wrong password is rejected (features/login.feature:9)']);
  });

  it('says nothing when there is no summary', () => {
    assert.equal(parseResults('npm ERR! missing script: test', 'playwright'), null);
    assert.equal(parseResults('', 'maven'), null);
  });
});
