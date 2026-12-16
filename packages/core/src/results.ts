import type { Combo } from './types.ts';

/** What a test run reported, read from the output of its test runner. */
export interface TestResults {
  runner: 'playwright' | 'pytest' | 'maven' | 'dotnet' | 'mocha' | 'rspec';
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  /**
   * The failed tests, with the first line of their error when the output has it (the first 50), and
   * the screenshot of the page when the test failed, as a path in the project.
   */
  failures: Array<{ name: string, message: string, step?: import('./steps.ts').FailedStep, screenshot?: string }>;
  /** How long the run took, as the runner says it, such as "3.1s". */
  duration: string | null;
}

export function runnerOf(combo: Combo): TestResults['runner'] {
  switch (combo.language) {
    case 'typescript':
    case 'javascript':
      return combo.framework === 'playwright' ? 'playwright' : 'mocha';
    case 'python':
      return 'pytest';
    case 'java':
      return 'maven';
    case 'csharp':
      return 'dotnet';
    default:
      return 'rspec';
  }
}

const lastMatch = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].at(-1) ?? null;
const clean = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
const firstLine = (text: string | undefined) => (text ?? '').trim().split('\n')[0].trim().slice(0, 300);

function playwright(text: string): Partial<TestResults> {
  const count = (word: string) => Number(lastMatch(text, new RegExp(`^\\s*(\\d+) ${word}\\b`, 'gm'))?.[1] ?? 0);
  const failures: TestResults['failures'] = [];
  // "  1) [chromium] › tests/login.spec.ts:5:7 › Login › logs in ─────" then the error a few lines down.
  // A long title has no ─ line after it, so the header is found by its file:line:column ›.
  // The list at the end has the names only. The headers add the test.step that failed to them.
  const names = [...text.matchAll(/^\s+((?:\[[^\]\n]+\] › )?[^\n]*?:\d+:\d+ › [^\n]+?)\s*─*\s*$/gm)].map(m => m[1].trim()).filter(name => !/^\d+\) /.test(name));
  for (const match of text.matchAll(/^\s*\d+\) ((?:\[[^\]\n]+\] › )?[^\n]*?:\d+:\d+ › [^\n]+?)\s*─*\s*$([\s\S]*?)(?=^\s*\d+\) |^\s*\d+ (?:passed|failed|flaky|skipped)|$(?![\s\S]))/gm)) {
    const header = match[1].trim();
    const name = names.filter(n => header === n || header.startsWith(`${n} › `)).sort((a, b) => b.length - a.length)[0] ?? header;
    if (failures.some(f => f.name === name))
      continue;
    failures.push({ name, message: firstLine(/^\s*(Error:.*|TimeoutError:.*|.*expect\(.*)$/m.exec(match[2])?.[1]) });
  }
  return { passed: count('passed'), failed: count('failed'), skipped: count('skipped') + count('did not run'), flaky: count('flaky'), failures,
    duration: lastMatch(text, /^\s*\d+ passed \(([^)]+)\)/gm)?.[1] ?? lastMatch(text, /^\s*\d+ (?:failed|flaky) \(([^)]+)\)/gm)?.[1] ?? null };
}

function pytest(text: string): Partial<TestResults> {
  const summary = lastMatch(text, /^=+ (.*?) in ([\d.]+s)(?: \([^)]*\))? =+$/gm);
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(summary?.[1] ?? '')?.[1] ?? 0);
  // The part in brackets can have spaces: tests/test_keywords.py::test_keywords[chromium-log in].
  const failures = [...text.matchAll(/^(?:FAILED|ERROR) ([^\s[]+(?:\[.*?\])?)(?: - (.*))?$/gm)].map(m => ({ name: m[1], message: firstLine(m[2]) }));
  return { passed: count('passed'), failed: count('failed') + count('errors?'), skipped: count('skipped') + count('xfailed') + count('deselected'), flaky: count('rerun'), failures, duration: summary?.[2] ?? null };
}

function maven(text: string): Partial<TestResults> {
  // The summary line has no "Time elapsed", unlike the line for each class.
  const summary = lastMatch(text, /Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm);
  const [run, failed, errors, skipped] = summary ? summary.slice(1, 5).map(Number) : [0, 0, 0, 0];
  const failures: TestResults['failures'] = [];
  const section = /^\[ERROR\] (?:Failures|Errors):\s*$([\s\S]*?)(?=^\[(?:ERROR|INFO|WARNING)\] (?:Tests run|Errors:|Failures:)|^\[INFO\]|$(?![\s\S]))/gm;
  for (const block of text.matchAll(section)) {
    for (const line of block[1].matchAll(/^\[ERROR\]\s+(?:Run \d+: )?([\w$.]+(?:\.[\w$]+)+)(?::\d+)?\s*(.*)$/gm))
      failures.push({ name: line[1], message: firstLine(line[2]) });
  }
  const result = { passed: Math.max(0, run - failed - errors - skipped), failed: failed + errors, skipped, flaky: 0, failures };
  // FeaturesTest is one test in each browser. Its scenarios say more, so they are counted instead.
  const runs = [...text.matchAll(/^\d+ scenarios? \([^)]*\)/gm)].map(m => cucumber(m[0]));
  const failedRuns = failures.filter(f => /(^|\.)FeaturesTest\.scenarios$/.test(f.name)).length;
  if (runs.length && failedRuns <= runs.length) {
    const sum = (key: 'passed' | 'failed' | 'skipped') => runs.reduce((total, r) => total + (r[key] ?? 0), 0);
    result.passed = Math.max(0, result.passed - (runs.length - failedRuns)) + sum('passed');
    result.failed = Math.max(0, result.failed - failedRuns) + sum('failed');
    result.skipped += sum('skipped');
    const scenarios = failedScenarios(text);
    if (scenarios.length)
      result.failures = [...failures.filter(f => !/(^|\.)FeaturesTest\.scenarios$/.test(f.name)), ...scenarios];
  }
  return { ...result,
    duration: lastMatch(text, /Total time:\s+(.+)$/gm)?.[1].trim() ?? null };
}

function dotnet(text: string): Partial<TestResults> {
  const failures = [...text.matchAll(/^\s*Failed (\S.*?) \[[^\]]*\]\s*$(?:\s*Error Message:\s*$\s*(.*)$)?/gm)].map(m => ({ name: m[1], message: firstLine(m[2]) }));
  const vstest = lastMatch(text, /(?:Passed|Failed|Skipped)!\s*-\s*Failed:\s*(\d+), Passed:\s*(\d+), Skipped:\s*(\d+), Total:\s*(\d+)(?:, Duration:\s*(.+?))?(?:\s+-|$)/gm);
  if (vstest)
    return { failed: Number(vstest[1]), passed: Number(vstest[2]), skipped: Number(vstest[3]), flaky: 0, failures, duration: vstest[5]?.trim() ?? null };
  // Microsoft.Testing.Platform: "Test summary: total: 5, failed: 1, succeeded: 4, skipped: 0, duration: 2s"
  const mtp = lastMatch(text, /total:\s*(\d+),\s*failed:\s*(\d+),\s*succeeded:\s*(\d+),\s*skipped:\s*(\d+)(?:,\s*duration:\s*(\S+))?/gim);
  return { failed: Number(mtp?.[2] ?? 0), passed: Number(mtp?.[3] ?? 0), skipped: Number(mtp?.[4] ?? 0), flaky: 0, failures, duration: mtp?.[5] ?? null };
}

function mocha(text: string): Partial<TestResults> {
  const count = (word: string) => Number(lastMatch(text, new RegExp(`^\\s*(\\d+) ${word}\\b`, 'gm'))?.[1] ?? 0);
  const failures: TestResults['failures'] = [];
  const after = text.slice(text.search(/^\s*\d+ failing\s*$/m) + 1 || text.length);
  // "  1) Suite\n       test name:\n     Error: message"
  for (const block of after.matchAll(/^\s*\d+\) ([\s\S]*?):\s*$\s*^(.*)$/gm))
    failures.push({ name: block[1].split('\n').map(l => l.trim()).filter(Boolean).join(' › '), message: firstLine(block[2]) });
  return { passed: count('passing'), failed: count('failing'), skipped: count('pending'), flaky: 0, failures,
    duration: lastMatch(text, /^\s*\d+ passing \(([^)]+)\)/gm)?.[1] ?? null };
}

function rspec(text: string): Partial<TestResults> {
  const summary = lastMatch(text, /(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/g);
  const [examples, failed, pending] = summary ? [Number(summary[1]), Number(summary[2]), Number(summary[3] ?? 0)] : [0, 0, 0];
  const messages = [...text.matchAll(/^\s*Failure\/Error:\s*(.*)$/gm)].map(m => m[1]);
  const failures = [...text.matchAll(/^rspec (\S+) # (.+)$/gm)].map((m, i) => ({ name: `${m[2]} (${m[1]})`, message: firstLine(messages[i]) }));
  return { passed: Math.max(0, examples - failed - pending), failed, skipped: pending, flaky: 0, failures,
    duration: /Finished in ([\d.]+ \w+)/.exec(text)?.[1] ?? null };
}

/**
 * The scenarios that failed, from cucumber-js and Cucumber for Java:
 * "1) Logs in # features/login.feature:3", or "1) Scenario: Logs in # ..." in older versions.
 * Then come the step that failed and its error.
 */
function failedScenarios(text: string): TestResults['failures'] {
  const failures: TestResults['failures'] = [];
  for (const section of text.matchAll(/^(?:Failures|(?:Failed|Undefined|Ambiguous) scenarios):\s*$([\s\S]*?)(?=^\S[^\n]*scenarios:\s*$|^\d+ scenarios? \(|$(?![\s\S]))/gm)) {
    for (const m of section[1].matchAll(/^\s*\d+\) (?:Scenario: )?(.+?)(?: \(attempt \d+[^)]*\))? # (\S.*?:\d+)[ \t]*$(?:\n[ \t]+[^\n]* # [^\n]*\n[ \t]+([^\n]+)$)?/gm)) {
      const file = m[2].replace(/\\/g, '/').replace(/^file:.*?\/(?=features\/)/, '');
      // Older versions list all the steps with a mark here, not the error.
      failures.push({ name: `${m[1]} (${file})`, message: /^[✔✖?-] /.test(m[3] ?? '') ? '' : firstLine(m[3]) });
    }
  }
  return failures;
}

/** Cucumber, which BDD projects in JavaScript, TypeScript and Ruby run: "5 scenarios (4 passed, 1 failed)". */
function cucumber(text: string): Partial<TestResults> {
  const summary = lastMatch(text, /^(\d+) scenarios? \(([^)]*)\)/gm);
  const count = (...words: string[]) => words.reduce((sum, word) => sum + Number(new RegExp(`(\\d+) ${word}`).exec(summary?.[2] ?? '')?.[1] ?? 0), 0);
  // Ruby: "cucumber features/login.feature:3 # Scenario: Logs in".
  const failures = [
    ...failedScenarios(text),
    ...[...text.matchAll(/^cucumber (\S+) # Scenario: (.+)$/gm)].map(m => ({ name: `${m[2]} (${m[1]})`, message: '' })),
  ];
  return { passed: count('passed'), failed: count('failed', 'undefined', 'ambiguous'), skipped: count('skipped', 'pending'), flaky: 0, failures,
    duration: lastMatch(text, /^(\d+m ?[\d.]+s)/gm)?.[1] ?? null };
}

/** Reads the counts and the failed tests from a test run. Null when the output has no summary. */
export function parseResults(output: string, runner: TestResults['runner']): TestResults | null {
  const text = clean(output);
  // BDD projects in JavaScript, TypeScript and Ruby run Cucumber instead of Mocha or RSpec.
  const bdd = (runner === 'mocha' || runner === 'rspec') && /^\d+ scenarios? \(/m.test(text);
  const read = bdd ? cucumber : { playwright, pytest, maven, dotnet, mocha, rspec }[runner];
  const result = { runner, passed: 0, failed: 0, skipped: 0, flaky: 0, failures: [], duration: null, ...read(text) } as TestResults;
  result.failures = result.failures.slice(0, 50);
  if (!result.passed && !result.failed && !result.skipped && !result.flaky)
    return null;
  return result;
}
