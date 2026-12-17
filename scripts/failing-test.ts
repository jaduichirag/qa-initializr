// Creates a project of each design pattern with a test that fails on purpose, and checks what Project
// home shows and does then: the screenshot of the page, running only the failed tests, running one
// test, running a suite, and changing the test case so that it passes. For CI:
//   node scripts/failing-test.ts <playwright|selenium> <language> <folder> [pattern]
// With QA_EXTRA=selenide, the projects have that extra too.
import fs from 'node:fs';
import path from 'node:path';
import { combos } from '../packages/core/src/catalog.ts';
import { activePackages, defaultConfig } from '../packages/core/src/config.ts';
import type { TestResults } from '../packages/core/src/results.ts';
import { startServer } from '../packages/core/src/server.ts';
import type { PatternId, TestCase } from '../packages/core/src/types.ts';

const [framework, language, folder, onlyPattern] = process.argv.slice(2);
const combo = combos.find(c => c.framework === framework && c.language === language);
if (!combo || !folder)
  throw new Error('Usage: node scripts/failing-test.ts <playwright|selenium> <language> <folder> [pattern]');
const extra = process.env.QA_EXTRA ? [process.env.QA_EXTRA] : [];
const root = path.resolve(folder);
fs.mkdirSync(root, { recursive: true });
// The generated Selenium projects show the browser without this.
process.env.HEADLESS = 'true';

const good: TestCase = { title: 'Good login', folder: 'sign-in', tags: ['smoke', 'regression'], steps: [
  { action: 'open', value: 'login.html' },
  { action: 'fill', target: 'label:Username', value: 'demo' },
  { action: 'expectVisible', target: 'role:button:Log in' },
] };
const bad: TestCase = { title: 'Bad login', folder: 'sign-in/errors', tags: ['regression', 'own_tag'], steps: [
  { action: 'open', value: 'login.html' },
  { action: 'expectVisible', target: 'role:button:Not there' },
] };
/** A list of three pages, made in the page itself. In tables (keyword-driven, BDD) the loop becomes a note, so the test is skipped. */
const pages: TestCase = { title: 'All pages', steps: [
  { action: 'open', value: 'login.html' },
  { action: 'runScript', value: "document.body.innerHTML = '<h1>Page 1</h1><button>Next</button>'; document.querySelector('button').onclick = e => { const h = document.querySelector('h1'); const n = Number(h.textContent.slice(5)) + 1; setTimeout(() => { h.textContent = 'Page ' + n; e.target.disabled = n === 3; }, 300); }" },
  { action: 'eachPage', target: 'role:button:Next' },
  { action: 'expectVisible', target: 'css:h1' },
  { action: 'end' },
  { action: 'expectText', target: 'css:h1', value: 'Page 3' },
] };

const server = await startServer({
  framework: combo.framework,
  uiDir: path.join(import.meta.dirname, '../packages/core/ui'),
  port: 0,
  toolName: 'failing-test',
  toolVersion: '0.0.0',
  tokenFile: path.join(root, 'token'),
});
const address = new URL(server.url);
const post = (url: string, body: unknown) => fetch(address.origin + url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-qa-token': address.searchParams.get('token')! },
  body: JSON.stringify(body),
});

async function json(url: string, body: unknown): Promise<any> {
  const response = await post(url, body);
  if (!response.ok)
    throw new Error(`${url}: ${response.status} ${await response.text()}`);
  return response.json();
}

let log = '';
async function run(url: string, body: unknown): Promise<TestResults | null> {
  const output = await (await post(url, body)).text();
  log += output;
  const results = /^\[qa-initializr\] results (.+)$/m.exec(output);
  return results ? JSON.parse(results[1]) : null;
}

const problems: string[] = [];
async function checkPattern(pattern: PatternId) {
  const check = (what: string, ok: boolean, found: unknown) => {
    console.log(`  ${ok ? 'ok    ' : 'WRONG '} ${what}${ok ? '' : `: ${JSON.stringify(found)}`}`);
    if (!ok)
      problems.push(`${pattern}: ${what}`);
  };
  const counts = (r: TestResults | null) => r && [r.passed, r.failed];
  const is = (r: TestResults | null, passed: number, failed: number) => r?.passed === passed && r.failed === failed;

  const defaults = defaultConfig(combo!);
  const config = { ...defaults, extras: [...defaults.extras, ...extra], samples: true, pattern, projectName: pattern, browsers: [combo!.framework === 'playwright' ? 'chromium' : 'chrome'], testCases: [good, bad, pages] };
  for (const p of activePackages(combo!, config.extras, pattern))
    config.packages[p.name] ??= p.fallbackVersion;
  const { projectDir } = await json('/api/create', { config, parentDir: root });

  const all = await run('/api/run', { config, projectDir, runTests: true });
  const tables = pattern === 'keyword-driven' || pattern === 'bdd';
  check('one test fails, the others pass', all?.failed === 1 && all.passed > 1, counts(all));
  check('the failed test is listed', all?.failures.length === 1, all?.failures);
  const failure = all?.failures[0];
  if (!failure)
    return;

  check('its screenshot is found', !!failure.screenshot, failure);
  if (failure.screenshot) {
    const image = await post('/api/project/screenshot', { projectDir, path: failure.screenshot });
    const bytes = Buffer.from(await image.arrayBuffer());
    check('the screenshot is an image of a page', image.ok && bytes.subarray(1, 4).toString() === 'PNG' && bytes.length > 3000, [image.status, bytes.length]);
  }

  const again = await run('/api/project/test', { projectDir, only: { files: [], failures: [failure.name] } });
  // The tables of a Java project are one test method, so they run together.
  const together = combo!.language === 'java' && pattern === 'keyword-driven';
  check('only the failed test runs again', together ? again?.failed === 1 : is(again, 0, 1), [failure.name, counts(again)]);

  const saved = async (title: string) => {
    const { cases } = await json('/api/project/saved', { projectDir }) as { cases: { id: string, title: string, files: string[] }[] };
    const found = cases.find(c => c.title === title);
    if (!found)
      throw new Error(`${title} is not in the saved test cases.`);
    return { id: found.id, files: found.files.filter(f => !f.startsWith('test-data/')) };
  };
  const one = await run('/api/project/test', { projectDir, only: { files: (await saved(good.title)).files, failures: [] } });
  check('one test runs on its own', is(one, 1, 0), counts(one));
  if (!tables) {
    const everyPage = await run('/api/project/test', { projectDir, only: { files: (await saved(pages.title)).files, failures: [] } });
    check('a test goes through all pages of a list', is(everyPage, 1, 0), counts(everyPage));
  }

  // Suites: smoke has the good test, regression both.
  const { suites } = await json('/api/project/saved', { projectDir });
  check('the suites are found', ['smoke', 'regression', 'own_tag'].every(tag => suites.includes(tag)), suites);
  const smoke = await run('/api/project/test', { projectDir, only: { tags: ['smoke'] } });
  check('the smoke suite runs one test', is(smoke, 1, 0), counts(smoke));
  const regression = await run('/api/project/test', { projectDir, only: { tags: ['regression'] } });
  check('the regression suite runs both tests', is(regression, 1, 1), counts(regression));
  const two = await run('/api/project/test', { projectDir, only: { tags: ['smoke', 'own_tag'] } });
  check('two suites run together', is(two, 1, 1), counts(two));

  await json('/api/project/saved/change', { projectDir, id: (await saved(bad.title)).id, testCase: { title: 'Now good', folder: 'sign-in', tags: ['own_tag'], steps: good.steps } });
  const changed = await run('/api/project/test', { projectDir, only: { files: (await saved('Now good')).files, failures: [] } });
  check('the changed test passes', is(changed, 1, 0), counts(changed));
  const own = await run('/api/project/test', { projectDir, only: { tags: ['own_tag'] } });
  check('its suite runs it after the change', is(own, 1, 0), counts(own));
  const after = await run('/api/project/test', { projectDir });
  check('all tests pass after the change', is(after, all!.passed + 1, 0), counts(after));
}

for (const { id } of combo.patterns.filter(p => !onlyPattern || p.id === onlyPattern)) {
  console.log(`${combo.id} ${id}`);
  const before = problems.length;
  log = '';
  try {
    await checkPattern(id);
  } catch (error) {
    console.log(`  WRONG  ${(error as Error).message}`);
    problems.push(`${id}: ${(error as Error).message}`);
  }
  // The output helps only when something is wrong.
  if (problems.length > before)
    console.log(`\n--- Output of ${id} ---\n${log}\n--- End of the output of ${id} ---\n`);
}
await server.close();
console.log(problems.length ? `\n${problems.length} wrong:\n${problems.map(p => `- ${p}`).join('\n')}` : '\nAll good.');
process.exit(problems.length ? 1 : 0);
