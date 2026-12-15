import type { PatternId } from '../types.ts';
import { demoPassword, demoUser, errorText, successText } from './common.ts';

/**
 * What the patterns share in every language: the sample data and tables, the keywords that
 * keyword-driven tables use, and the Gherkin sentences of BDD projects. The files that run them
 * are written in each language (patternsPython.ts, patternsJava.ts, ...).
 */

export const loginCases = [
  { case: 'valid user logs in', username: demoUser, password: demoPassword, expected: successText },
  { case: 'wrong password is rejected', username: demoUser, password: 'wrong-password', expected: errorText },
  { case: 'unknown user is rejected', username: 'nobody', password: demoPassword, expected: errorText },
];

export function csv(rows: Array<Record<string, string>>): string {
  const columns = Object.keys(rows[0]);
  const cell = (value: string) => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return [columns.join(','), ...rows.map(row => columns.map(c => cell(row[c] ?? '')).join(','))].join('\n') + '\n';
}

/** The test data of the data-driven samples. */
export function dataSamples(): Record<string, string> {
  return {
    'test-data/login.json': JSON.stringify(loginCases, null, 2) + '\n',
    'test-data/login.csv': csv(loginCases),
  };
}

/** The tables and the object repository of the keyword-driven samples. */
export function keywordSamples(): Record<string, string> {
  return {
    'object-repository/locators.json': JSON.stringify({
      'login.username': { label: 'Username' },
      'login.password': { label: 'Password' },
      'login.submit': { role: 'button', name: 'Log in' },
      'login.message': { role: 'status' },
    }, null, 2) + '\n',
    'test-cases/login_valid_user.csv': csv([
      { keyword: 'open', target: '', value: 'login.html', description: 'Open the login page' },
      { keyword: 'type', target: 'login.username', value: demoUser, description: 'Type the user name' },
      { keyword: 'type', target: 'login.password', value: demoPassword, description: 'Type the password' },
      { keyword: 'click', target: 'login.submit', value: '', description: 'Click Log in' },
      { keyword: 'verifyText', target: 'login.message', value: successText, description: 'Check the welcome message' },
    ]),
    'test-cases/login_wrong_password.csv': csv([
      { keyword: 'open', target: '', value: 'login.html', description: 'Open the login page' },
      { keyword: 'type', target: 'login.username', value: demoUser, description: 'Type the user name' },
      { keyword: 'type', target: 'login.password', value: 'wrong-password', description: 'Type a wrong password' },
      { keyword: 'click', target: 'login.submit', value: '', description: 'Click Log in' },
      { keyword: 'verifyText', target: 'login.message', value: errorText, description: 'Check the error message' },
    ]),
  };
}

/** The users and the test case table of the hybrid samples. */
export function hybridSamples(): Record<string, string> {
  return {
    'test-data/users.json': JSON.stringify({
      valid: { username: demoUser, password: demoPassword },
      wrongPassword: { username: demoUser, password: 'wrong-password' },
      unknown: { username: 'nobody', password: demoPassword },
    }, null, 2) + '\n',
    'test-cases/login.csv': csv([
      { testCase: 'valid user logs in', keyword: 'openLoginPage', data: '' },
      { testCase: 'valid user logs in', keyword: 'loginAs', data: 'valid' },
      { testCase: 'valid user logs in', keyword: 'verifyMessage', data: successText },
      { testCase: 'wrong password is rejected', keyword: 'openLoginPage', data: '' },
      { testCase: 'wrong password is rejected', keyword: 'loginAs', data: 'wrongPassword' },
      { testCase: 'wrong password is rejected', keyword: 'verifyMessage', data: errorText },
      { testCase: 'unknown user is rejected', keyword: 'openLoginPage', data: '' },
      { testCase: 'unknown user is rejected', keyword: 'loginAs', data: 'unknown' },
      { testCase: 'unknown user is rejected', keyword: 'verifyMessage', data: errorText },
    ]),
  };
}

/** The sample feature file of BDD projects. Its sentences are in the login steps of each language. */
export function loginFeature(): string {
  return `Feature: Login
  Users log in with their user name and password.

  Background:
    Given I am on the login page

  Scenario: Log in with the right password
    When I log in as "${demoUser}" with password "${demoPassword}"
    Then I see the message "${successText}"

  Scenario Outline: Wrong details are rejected
    When I log in as "<username>" with password "<password>"
    Then I see the message "${errorText}"

    Examples:
      | username | password       |
      | ${demoUser}     | wrong-password |
      | nobody   | ${demoPassword}        |
`;
}

/**
 * The keywords of keyword-driven tables, in the order the actions files list them. Each one
 * gets a target (a target text such as label:Username, after the object repository is read)
 * and a value.
 */
export const keywordNames = ['open', 'type', 'click', 'select', 'check', 'press', 'verifyText', 'verifyContains', 'verifyVisible', 'verifyUrl',
  'waitUntilGone', 'waitForPageLoad', 'doubleClick', 'rightClick', 'hover', 'clear', 'uncheck', 'upload', 'scrollTo',
  'verifyHidden', 'verifyValue', 'verifyTitle', 'verifyCount', 'verifyEnabled', 'verifyDisabled', 'verifyChecked',
  'dragTo', 'waitUntilVisible', 'waitUntilClickable', 'waitForText', 'waitForUrl', 'waitForTitle', 'pause',
  'goBack', 'goForward', 'reload', 'acceptAlert', 'dismissAlert', 'runScript', 'screenshot'] as const;

export type Keyword = typeof keywordNames[number];

/**
 * A Gherkin sentence of the common steps, and the keyword that runs it. In the sentence,
 * {t} is the target, {v} the value, {n} a whole number and {f} a number of seconds, all
 * read as the value. A fixed target is used when the sentence has none, such as the page body.
 */
export interface Sentence {
  text: string;
  keyword: Keyword;
  target?: string;
}

/** The sentences that feature files from qa-initializr use (see gherkinStep in testcases.ts). */
export const sentences: Sentence[] = [
  { text: 'I open {v}', keyword: 'open' },
  { text: 'I click {t}', keyword: 'click' },
  { text: 'I fill {t} with {v}', keyword: 'type' },
  { text: 'I select {v} in {t}', keyword: 'select' },
  { text: 'I tick {t}', keyword: 'check' },
  { text: 'I press {v}', keyword: 'press', target: '' },
  { text: 'I press {v} in {t}', keyword: 'press' },
  { text: 'I see {v} in {t}', keyword: 'verifyContains' },
  { text: 'I see the text {v}', keyword: 'verifyContains', target: 'css:body' },
  { text: 'I see {t}', keyword: 'verifyVisible' },
  { text: 'the URL contains {v}', keyword: 'verifyUrl' },
  { text: 'I wait until {t} is gone', keyword: 'waitUntilGone' },
  { text: 'I wait for the page to load', keyword: 'waitForPageLoad' },
  { text: 'I double-click {t}', keyword: 'doubleClick' },
  { text: 'I right-click {t}', keyword: 'rightClick' },
  { text: 'I hover over {t}', keyword: 'hover' },
  { text: 'I clear {t}', keyword: 'clear' },
  { text: 'I untick {t}', keyword: 'uncheck' },
  { text: 'I upload {v} to {t}', keyword: 'upload' },
  { text: 'I scroll to {t}', keyword: 'scrollTo' },
  { text: 'I do not see {t}', keyword: 'verifyHidden' },
  { text: '{t} has the value {v}', keyword: 'verifyValue' },
  { text: 'the title contains {v}', keyword: 'verifyTitle' },
  { text: 'I see {n} elements matching {t}', keyword: 'verifyCount' },
  { text: '{t} is enabled', keyword: 'verifyEnabled' },
  { text: '{t} is disabled', keyword: 'verifyDisabled' },
  { text: '{t} is ticked', keyword: 'verifyChecked' },
  { text: 'I drag {t} to {v}', keyword: 'dragTo' },
  { text: 'I wait until {t} is visible', keyword: 'waitUntilVisible' },
  { text: 'I wait until {t} is clickable', keyword: 'waitUntilClickable' },
  { text: 'I wait for {v} in {t}', keyword: 'waitForText' },
  { text: 'I wait for the text {v}', keyword: 'waitForText', target: 'css:body' },
  { text: 'I wait for the URL to contain {v}', keyword: 'waitForUrl' },
  { text: 'I wait for the title to contain {v}', keyword: 'waitForTitle' },
  { text: 'I pause for {f} seconds', keyword: 'pause' },
  { text: 'I go back', keyword: 'goBack' },
  { text: 'I go forward', keyword: 'goForward' },
  { text: 'I reload the page', keyword: 'reload' },
  { text: 'I accept the next alert', keyword: 'acceptAlert' },
  { text: 'I accept the next alert with {v}', keyword: 'acceptAlert' },
  { text: 'I dismiss the next alert', keyword: 'dismissAlert' },
  { text: 'I run the script {v}', keyword: 'runScript' },
  { text: 'I take a screenshot {v}', keyword: 'screenshot' },
];

/** The placeholders of a sentence, in order: t (target), v (value), n (whole number), f (seconds). */
export function placeholders(sentence: Sentence): Array<'t' | 'v' | 'n' | 'f'> {
  return [...sentence.text.matchAll(/\{([tvnf])\}/g)].map(m => m[1] as 't' | 'v' | 'n' | 'f');
}

/** The sentence as a Cucumber expression: {string}, {int} and {float}. */
export function cucumberExpression(sentence: Sentence): string {
  return sentence.text.replace(/\{[tv]\}/g, '{string}').replace('{n}', '{int}').replace('{f}', '{float}');
}

/** A name for the step method of a sentence, such as iFillWith. */
export function sentenceMethod(sentence: Sentence): string {
  const words = sentence.text.replace(/\{[tvnf]\}/g, ' ').replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean);
  const name = words.map((w, i) => i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join('');
  return /^[a-z]/.test(name) ? name : `step${name}`;
}

/** Sentence methods with a number when two sentences would get the same name. */
export function sentenceMethods(): Map<Sentence, string> {
  const seen = new Map<string, number>();
  const names = new Map<Sentence, string>();
  for (const s of sentences) {
    const base = sentenceMethod(s);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    names.set(s, n === 1 ? base : `${base}${n}`);
  }
  return names;
}

/** Where the files of a pattern go, so the README can name them. */
export interface PatternPaths {
  pages: string;
  tests: string;
  dataReader?: string;
  keywords?: string;
  businessKeywords?: string;
  steps?: string;
  features?: string;
  /** The command that runs BDD scenarios, when it is not the usual test command. */
  run?: string;
}

/** The README section of a pattern, with the paths of the language. */
export function patternReadme(pattern: PatternId, paths: PatternPaths): string {
  switch (pattern) {
    case 'data-driven': return `## Data-driven

Test logic goes in \`${paths.tests}\`, and test data in \`test-data/\` as JSON or CSV files. A test runs once for each row of a data file. To add a test case, add a row to a data file; no code changes. \`${paths.dataReader}\` reads JSON and CSV files, and you can open the CSV files in Excel.
`;
    case 'keyword-driven': return `## Keyword-driven

Each CSV file in \`test-cases/\` is one test, and each row one step, with the columns \`keyword\`, \`target\`, \`value\` and \`description\`. A target is the name of an element in the JSON files of \`object-repository/\`, where each element has one of \`label\`, \`role\` (with an optional \`name\`), \`testId\`, \`text\` or \`css\`. A test case that you write in Project home has its own file there.

The keywords are in \`${paths.keywords}\`: open, type, click, select, check, press, verifyText, verifyContains, verifyVisible, verifyUrl, the waits, and more. To add a keyword, add it there. A row with the keyword \`note\` is a step that still needs a keyword: the test is skipped until it is replaced.
`;
    case 'hybrid': return `## Hybrid

Three layers work together:

- **Page objects** in \`${paths.pages}\` know the locators and actions of each page.
- **Business keywords** in \`${paths.businessKeywords}\` are user steps, such as \`loginAs\`, built on page objects.
- **Test cases** in \`test-cases/\` are CSV files with the columns \`testCase\`, \`keyword\` and \`data\`. **Test data**, such as users, is in \`test-data/\`.

Rows with the same \`testCase\` name make one test, and every CSV file in \`test-cases/\` is run. To add a test, add rows to a CSV file. To add a keyword, add it to the business keywords.
`;
    case 'bdd': return `## BDD (Gherkin)

Scenarios are in \`${paths.features}\`, written in plain English with Given, When and Then. Each line matches a step definition in \`${paths.steps}\`: the common steps (I open, I click, I fill ... with ..., I see ..., and more) take a target such as \`label:Username\`, \`role:button:Log in\` or a CSS selector, and the login steps use the page objects in \`${paths.pages}\`.
${paths.run ? `\nRun the scenarios with \`${paths.run}\`.\n` : ''}
To add a scenario, write it in a feature file; add a step definition only for a new sentence.
`;
    default: return '';
  }
}

/**
 * How an element of the object repository reads as a target text, as in the step editor:
 * label:Username, role:button:Log in, testid:..., text:..., xpath:... or css:...
 * Each language has this as a function; this is the text of its rules for the comments.
 */
export const repositoryRule = 'label, role (and name), testId, text or css; css that starts with xpath= is an XPath';
