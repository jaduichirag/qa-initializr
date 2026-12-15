import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig } from '../src/config.ts';
import { buildPlan } from '../src/plan.ts';
import { writeProject } from '../src/project.ts';
import type { Combo, NamedElement, PatternId, ProjectConfig, TestCase, TestMethod } from '../src/types.ts';
import { addTestCases, changeTestCase, listSavedCases, readLibrary, renameInCases, saveLibrary, updateTests } from '../src/workspace.ts';

const elements: NamedElement[] = [{ name: 'User field', target: 'label:Username', page: 'Login page' }, { name: 'Submit', target: 'role:button:Log in', page: 'Login page' }];
const logIn: TestMethod = { name: 'Log in as', params: ['user'], steps: [{ action: 'fill', target: 'Login page > User field', value: '${user}' }, { action: 'click', target: 'Login page > Submit' }] };
const longer: TestMethod = { ...logIn, steps: [{ action: 'fill', target: 'label:Password', value: 'new-secret' }, ...logIn.steps] };
const uses: TestCase = { title: 'Uses the method', steps: [{ action: 'open', value: 'login.html' }, { action: 'callMethod', target: 'Log in as', value: 'demo' }] };
const plain: TestCase = { title: 'Plain', steps: [{ action: 'open', value: 'login.html' }, { action: 'click', target: '#a' }] };
const usesElement: TestCase = { title: 'Uses an element', steps: [{ action: 'open', value: 'login.html' }, { action: 'fill', target: 'Login page > User field', value: 'x' }] };

function withProject(combo: Combo, pattern: PatternId, testCases: TestCase[], methods: TestMethod[], body: (dir: string, config: ProjectConfig) => void) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-library-'));
  try {
    const config: ProjectConfig = { ...defaultConfig(combo), pattern, projectName: 'p', testCases, elements, methods };
    for (const p of combo.patterns.find(x => x.id === pattern)!.packages)
      config.packages[p.name] ??= p.fallbackVersion;
    body(writeProject(buildPlan(config, combo), parent, 'p'), config);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

const filesOf = (dir: string) => Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).sort()
    .filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
const titles = (list: Array<{ title: string }>) => list.map(t => t.title);
const ts = combos.find(c => c.id === 'playwright-typescript')!;

describe('updating tests after a method or an element changed', () => {
  for (const combo of combos) {
    for (const { id: pattern } of combo.patterns) {
      it(`${combo.id} ${pattern}: gives the same project as one made with the new method`, () => {
        withProject(combo, pattern, [plain, uses, usesElement], [logIn], (dir, config) => {
          const start = filesOf(dir);
          assert.deepEqual(updateTests(dir, config, combo), { tests: [], byHand: [], problems: [] });
          saveLibrary(dir, elements, [longer]);
          const before = filesOf(dir);
          assert.deepEqual(titles(updateTests(dir, config, combo, { dryRun: true }).tests), ['Uses the method']);
          assert.deepEqual(filesOf(dir), before, 'a dry run writes nothing');
          const { tests } = updateTests(dir, config, combo);
          assert.ok(tests[0].files.length, 'a file changed');
          const after = filesOf(dir);
          assert.ok(Object.values(after).some(text => text.includes('new-secret') && text !== after['qa-library.json']));
          assert.deepEqual(updateTests(dir, config, combo, { dryRun: true }).tests, []);
          assert.ok(listSavedCases(dir).cases.every(c => !c.changedByHand.length));
          // A hybrid Playwright project has its own fixture, which tests that are written later import.
          const same = (a: Record<string, string>, b: Record<string, string>) => pattern === 'hybrid' && combo.framework === 'playwright'
            ? assert.deepEqual(Object.keys(a), Object.keys(b)) : assert.deepEqual(a, b);
          withProject(combo, pattern, [plain, uses, usesElement], [longer], fresh => same(after, filesOf(fresh)));
          // And back again.
          saveLibrary(dir, elements, [logIn]);
          updateTests(dir, config, combo);
          same(filesOf(dir), start);

          // An element: both tests that use it, also through the method.
          saveLibrary(dir, [{ ...elements[0], target: '#user' }, elements[1]], [logIn]);
          assert.deepEqual(titles(updateTests(dir, config, combo).tests), ['Uses an element', 'Uses the method']);
          assert.ok(Object.entries(filesOf(dir)).some(([f, text]) => f !== 'qa-library.json' && text.includes('#user')));
        });
      });

      it(`${combo.id} ${pattern}: new names reach the tests`, () => {
        withProject(combo, pattern, [plain, uses, usesElement], [logIn], (dir, config) => {
          const renamed = { ...logIn, name: 'Sign in as', steps: [{ ...logIn.steps[0], target: 'Login page > Name box' }, logIn.steps[1]] };
          saveLibrary(dir, [{ ...elements[0], name: 'Name box' }, elements[1]], [renamed]);
          renameInCases(dir, { elements: [['Login page > User field', 'Login page > Name box']], methods: [['Log in as', 'Sign in as']] });
          const { tests, problems } = updateTests(dir, config, combo);
          assert.deepEqual([titles(tests), problems], [['Uses an element', 'Uses the method'], []]);
          // The old entry stays in the shared locators.json: a table that somebody wrote may use it.
          const code = Object.entries(filesOf(dir)).filter(([f]) => !/^(README|qa-library|object-repository\/locators)/.test(f)).map(([, text]) => text).join('\n');
          assert.doesNotMatch(code, /user.?field|log.?in.?as\b/i);
        });
      });
    }
  }

  it('keeps changes by hand until it is told to replace them', () => {
    withProject(ts, 'bdd', [uses], [logIn], (dir, config) => {
      const file = path.join(dir, 'features/uses-the-method.feature');
      fs.appendFileSync(file, '# mine\n');
      saveLibrary(dir, elements, [longer]);
      const asked = updateTests(dir, config, ts);
      assert.deepEqual([asked.tests, asked.byHand], [[], [{ id: 'features/uses-the-method.feature', title: 'Uses the method', files: ['features/uses-the-method.feature'] }]]);
      assert.match(fs.readFileSync(file, 'utf8'), /# mine/);
      assert.equal(updateTests(dir, config, ts, { force: ['features/uses-the-method.feature'] }).tests.length, 1);
      assert.match(fs.readFileSync(file, 'utf8'), /new-secret/);
    });
    // The test itself does not change here, only Methods.ts: what people added to the test stays.
    withProject(ts, 'pom', [uses], [logIn], (dir, config) => {
      const file = path.join(dir, 'tests/uses-the-method.spec.ts');
      fs.appendFileSync(file, '// mine\n');
      saveLibrary(dir, elements, [longer]);
      assert.deepEqual(updateTests(dir, config, ts).tests[0].files, ['pages/Methods.ts']);
      assert.match(fs.readFileSync(file, 'utf8'), /\/\/ mine/);
      assert.match(fs.readFileSync(path.join(dir, 'pages/Methods.ts'), 'utf8'), /new-secret/);
    });
  });

  it('says which tests call a method that is gone, and updates the others', () => {
    withProject(ts, 'pom', [uses, usesElement], [logIn], (dir, config) => {
      saveLibrary(dir, [{ ...elements[0], target: '#user' }, elements[1]], []);
      const { tests, problems } = updateTests(dir, config, ts);
      assert.deepEqual([titles(tests), titles(problems)], [['Uses an element'], ['Uses the method']]);
      assert.match(problems[0].problem, /calls "Log in as", which is not there anymore/);
    });
  });

  it('says which tests use an element that is gone', () => {
    const css: TestCase = { title: 'Plain CSS', steps: [{ action: 'click', target: 'div > button' }, { action: 'click', target: 'my-menu' }, { action: 'fill', target: 'Login page > User field', value: 'x' }] };
    withProject(ts, 'pom', [usesElement, css], [], (dir, config) => {
      saveLibrary(dir, [elements[1]], []);
      const before = filesOf(dir);
      const { tests, problems } = updateTests(dir, config, ts);
      assert.deepEqual(tests, []);
      assert.deepEqual(problems.map(p => p.problem), Array(2).fill('It uses the element "Login page > User field", which is not there anymore.'));
      assert.deepEqual(filesOf(dir), before);
    });
  });

  it('finds a test that a teammate added with the older method, and other line ends are no change', () => {
    withProject(ts, 'keyword-driven', [uses], [logIn], (dir, config) => {
      addTestCases(dir, config, ts, [{ ...uses, title: 'From a teammate' }], false, readLibrary(dir));
      const theirs = ['qa-testcases/from-a-teammate.json', 'test-cases/from-a-teammate.csv', 'object-repository/locators.json'].map(f => [path.join(dir, f), fs.readFileSync(path.join(dir, f), 'utf8')]);
      saveLibrary(dir, elements, [longer]);
      updateTests(dir, config, ts);
      for (const [file, text] of theirs.slice(0, 2))
        fs.writeFileSync(file, text);
      assert.deepEqual(titles(updateTests(dir, config, ts, { dryRun: true }).tests), ['From a teammate']);
      updateTests(dir, config, ts);
      for (const file of Object.keys(filesOf(dir)))
        fs.writeFileSync(path.join(dir, file), fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r?\n/g, '\r\n'));
      assert.deepEqual(updateTests(dir, config, ts, { dryRun: true }), { tests: [], byHand: [], problems: [] });
    });
  });

  it('finds outdated tests from before version 0.7, which do not say what they used', () => {
    for (const pattern of ['pom', 'bdd', 'keyword-driven'] as const) {
      withProject(ts, pattern, [plain, uses], [logIn], (dir, config) => {
        const file = path.join(dir, 'qa-testcases/uses-the-method.json');
        const { library, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.ok(library);
        fs.writeFileSync(file, JSON.stringify(old));
        assert.deepEqual(updateTests(dir, config, ts, { dryRun: true }).tests, [], pattern);
        saveLibrary(dir, elements, [longer]);
        assert.deepEqual(titles(updateTests(dir, config, ts).tests), ['Uses the method'], pattern);
      });
    }
  });

  it('changing a test case with the new method makes the others outdated, not that one', () => {
    withProject(ts, 'bdd', [uses, { ...uses, title: 'Another' }], [logIn], (dir, config) => {
      saveLibrary(dir, elements, [longer]);
      changeTestCase(dir, config, ts, 'features/another.feature', { ...uses, title: 'Another' }, {});
      assert.deepEqual(titles(updateTests(dir, config, ts, { dryRun: true }).tests), ['Uses the method']);
    });
  });
});
