import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { defaultConfig } from '../src/config.ts';
import { buildPlan, commandLine } from '../src/plan.ts';
import { writeProject } from '../src/project.ts';
import { oldCasesFile, savedCasesDir } from '../src/saved.ts';
import { selectTests } from '../src/select.ts';
import { addScreenshots, readScreenshot } from '../src/screenshots.ts';
import type { TestResults } from '../src/results.ts';
import type { Combo, PatternId, ProjectConfig, TestCase } from '../src/types.ts';
import { addTestCases, changeTestCase, listSavedCases } from '../src/workspace.ts';

const logIn: TestCase = {
  title: 'Log in',
  steps: [
    { action: 'open', value: 'login.html' },
    { action: 'fill', target: 'label:Username', value: 'demo' },
    { action: 'click', target: 'role:button:Log in' },
    { action: 'expectText', value: 'Welcome' },
  ],
};
const search: TestCase = { title: 'Search', steps: [{ action: 'open', value: '/' }, { action: 'fill', target: 'label:Username', value: 'shoes' }] };
const longer: TestCase = { ...logIn, steps: [...logIn.steps.slice(0, 2), { action: 'fill', target: 'label:Password', value: 'secret' }, ...logIn.steps.slice(2)] };

function withProject(combo: Combo, pattern: PatternId, testCases: TestCase[], body: (dir: string, config: ProjectConfig) => void) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-saved-'));
  try {
    const config: ProjectConfig = { ...defaultConfig(combo), pattern, projectName: 'p', testCases };
    for (const p of combo.patterns.find(x => x.id === pattern)!.packages)
      config.packages[p.name] ??= p.fallbackVersion;
    body(writeProject(buildPlan(config, combo), parent, 'p'), config);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

function filesOf(dir: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).sort()
      .filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
}

const withoutOrder = (files: Record<string, string>) => {
  const copy = { ...files };
  // A hybrid Playwright project has its own fixture, which tests that are added to it import.
  if (copy['fixtures/pages.ts'] || copy['fixtures/pages.js'])
    return Object.keys(copy);
  const locators = copy['object-repository/locators.json'];
  if (locators)
    copy['object-repository/locators.json'] = JSON.stringify(Object.entries(JSON.parse(locators)).sort(([a], [b]) => a < b ? -1 : 1));
  return copy;
};

describe('saved test cases', () => {
  for (const combo of combos) {
    for (const { id: pattern } of combo.patterns) {
      it(`${combo.id} ${pattern}: a changed test case gives the same project as one written that way`, () => {
        withProject(combo, pattern, [logIn, search], (dir, config) => {
          const { cases, errors } = listSavedCases(dir);
          assert.deepEqual(errors, []);
          assert.deepEqual(cases.map(c => [c.title, c.changedByHand]), [['Log in', []], ['Search', []]]);
          const result = changeTestCase(dir, config, combo, cases[0].id, longer, {});
          assert.equal(result.written, true);
          assert.deepEqual(result.removed, []);
          withProject(combo, pattern, [longer, search], fresh => assert.deepEqual(withoutOrder(filesOf(dir)), withoutOrder(filesOf(fresh))));

          // A new title moves the files.
          const renamed = { ...longer, title: 'Sign in' };
          const moved = changeTestCase(dir, config, combo, result.id, renamed, {});
          assert.equal(moved.removed.length, cases[0].files.length);
          withProject(combo, pattern, [renamed, search], fresh => assert.deepEqual(withoutOrder(filesOf(dir)), withoutOrder(filesOf(fresh))));

          changeTestCase(dir, config, combo, moved.id, null, {});
          assert.deepEqual(listSavedCases(dir).cases.map(c => c.title), ['Search']);
          withProject(combo, pattern, [search], fresh => assert.deepEqual(withoutOrder(filesOf(dir)), withoutOrder(filesOf(fresh))));
        });
      });
    }
  }

  const ts = combos.find(c => c.id === 'playwright-typescript')!;

  it('keeps changes by hand until it is told to replace them', () => {
    withProject(ts, 'pom', [logIn], (dir, config) => {
      const file = path.join(dir, 'tests/log-in.spec.ts');
      // Other line ends are not a change.
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
      assert.deepEqual(listSavedCases(dir).cases[0].changedByHand, []);
      fs.appendFileSync(file, '// mine\n');
      const before = filesOf(dir);
      const asked = changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', longer, {});
      assert.deepEqual([asked.written, asked.changedByHand], [false, ['tests/log-in.spec.ts']]);
      assert.equal(changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', null, {}).written, false);
      assert.deepEqual(filesOf(dir), before);
      assert.equal(changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', longer, { force: true }).written, true);
      assert.match(fs.readFileSync(file, 'utf8'), /secret/);
      assert.deepEqual(listSavedCases(dir).cases[0].changedByHand, []);
    });
  });

  it('keeps the rows that people add to the data of a test', () => {
    withProject(ts, 'data-driven', [logIn], (dir, config) => {
      const file = path.join(dir, 'test-data/log-in.json');
      const [row] = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify([row, { ...row, username: 'guest' }], null, 2));
      const id = listSavedCases(dir).cases[0].id;
      assert.equal(changeTestCase(dir, config, ts, id, longer, {}).written, true);
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(rows.map((r: any) => [r.username, r.password]), [['demo', 'secret'], ['guest', 'secret']]);
      // Again, as the file is still not as the tool wrote it.
      assert.equal(changeTestCase(dir, config, ts, id, logIn, {}).written, true);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 2);
    });
  });

  it('asks before it replaces a locator that was changed by hand', () => {
    withProject(ts, 'keyword-driven', [logIn], (dir, config) => {
      const file = path.join(dir, 'object-repository/log-in.json');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Username"', '"User"'));
      const asked = changeTestCase(dir, config, ts, 'test-cases/log-in.csv', longer, {});
      assert.deepEqual([asked.written, asked.changedByHand], [false, ['object-repository/log-in.json']]);
    });
  });

  it('keeps the locators of an older keyword-driven project in its one file', () => {
    withProject(ts, 'keyword-driven', [], (dir, config) => {
      const reader = path.join(dir, 'keywords/objectRepository.ts');
      fs.writeFileSync(reader, fs.readFileSync(reader, 'utf8').replace('all JSON files', 'locators.json'));
      const file = path.join(dir, 'object-repository/locators.json');
      const start = fs.readFileSync(file, 'utf8');
      addTestCases(dir, config, ts, [logIn, search], false);
      assert.deepEqual(fs.readdirSync(path.join(dir, 'object-repository')), ['locators.json']);
      assert.ok(JSON.parse(fs.readFileSync(file, 'utf8'))['log-in.username']);
      const mine = JSON.parse(fs.readFileSync(file, 'utf8'));
      mine['log-in.username'] = { css: '#mine' };
      fs.writeFileSync(file, JSON.stringify(mine, null, 2));
      const asked = changeTestCase(dir, config, ts, 'test-cases/log-in.csv', longer, {});
      assert.deepEqual([asked.written, asked.changedByHand], [false, ['object-repository/locators.json']]);
      changeTestCase(dir, config, ts, 'test-cases/log-in.csv', null, { force: true });
      changeTestCase(dir, config, ts, 'test-cases/search.csv', null, {});
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(start));
    });
  });

  it('gives a table called "Locators" its own file too', () => {
    withProject(ts, 'keyword-driven', [{ ...logIn, title: 'Locators' }], dir =>
      assert.deepEqual(listSavedCases(dir).cases[0].files, ['test-cases/locators-2.csv', 'object-repository/locators-2.json']));
  });

  it('adds new test cases to the list, and writes nothing in a dry run', () => {
    withProject(ts, 'pom', [], (dir, config) => {
      assert.ok(!fs.existsSync(path.join(dir, savedCasesDir)));
      addTestCases(dir, config, ts, [logIn], true);
      assert.ok(!fs.existsSync(path.join(dir, savedCasesDir)));
      addTestCases(dir, config, ts, [logIn], false);
      addTestCases(dir, config, ts, [logIn], false);
      assert.deepEqual(listSavedCases(dir).cases.map(c => c.files), [['tests/log-in.spec.ts'], ['tests/log-in-2.spec.ts']]);
      const before = filesOf(dir);
      assert.equal(changeTestCase(dir, config, ts, 'tests/log-in-2.spec.ts', longer, { dryRun: true }).written, false);
      assert.deepEqual(filesOf(dir), before);
      assert.throws(() => changeTestCase(dir, config, ts, 'tests/login.spec.ts', longer, {}), /not in the project anymore/);
    });
  });

  it('does not delete files outside the project', () => {
    withProject(ts, 'pom', [logIn], (dir, config) => {
      const outside = path.join(dir, '..', 'outside.txt');
      fs.writeFileSync(outside, 'keep');
      fs.rmSync(path.join(dir, savedCasesDir), { recursive: true });
      fs.writeFileSync(path.join(dir, oldCasesFile), JSON.stringify({ testCases: [{ ...logIn, files: [{ path: '../outside.txt', hash: 'x' }] }] }));
      assert.deepEqual(listSavedCases(dir).cases, []);
      changeTestCase(dir, config, ts, '../outside.txt', null, { force: true });
      assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
    });
  });
});

describe('a file for each test case', () => {
  const ts = combos.find(c => c.id === 'playwright-typescript')!;
  const caseFilesOf = (dir: string) => Object.keys(filesOf(dir)).filter(f => f.startsWith('qa-testcases'));
  /** Puts the test cases in the one file that older versions wrote. */
  const makeOld = (dir: string) => {
    const testCases = caseFilesOf(dir).map(f => {
      const { $comment, ...rest } = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      return rest;
    });
    fs.rmSync(path.join(dir, savedCasesDir), { recursive: true });
    fs.writeFileSync(path.join(dir, oldCasesFile), JSON.stringify({ testCases }, null, 2));
  };

  it('is named after its folder and title, and moves with them', () => {
    withProject(ts, 'pom', [logIn, { ...search, folder: 'shop/find' }, { ...logIn, folder: 'shop' }], (dir, config) => {
      assert.deepEqual(caseFilesOf(dir), ['qa-testcases/log-in.json', 'qa-testcases/shop/find/search.json', 'qa-testcases/shop/log-in.json']);
      const moved = changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', { ...logIn, folder: 'shop' }, {});
      assert.deepEqual(caseFilesOf(dir), ['qa-testcases/shop/find/search.json', 'qa-testcases/shop/log-in-2.json', 'qa-testcases/shop/log-in.json']);
      changeTestCase(dir, config, ts, moved.id, longer, {});
      assert.ok(caseFilesOf(dir).includes('qa-testcases/log-in.json'));
      changeTestCase(dir, config, ts, 'tests/shop/find/search.spec.ts', null, {});
      assert.deepEqual(caseFilesOf(dir), ['qa-testcases/log-in.json', 'qa-testcases/shop/log-in.json']);
    });
  });

  it('a change touches only the file of that test case', () => {
    withProject(ts, 'pom', [logIn, search], (dir, config) => {
      const before = filesOf(dir);
      changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', longer, {});
      const after = filesOf(dir);
      assert.deepEqual(Object.keys(after).filter(f => after[f] !== before[f]), ['qa-testcases/log-in.json', 'tests/log-in.spec.ts']);
    });
  });

  it('splits the file of an older version at the first change, and not before', () => {
    for (const change of ['add', 'edit', 'delete']) {
      withProject(ts, 'pom', [logIn, search], (dir, config) => {
        makeOld(dir);
        assert.deepEqual(listSavedCases(dir).cases.map(c => c.title), ['Log in', 'Search']);
        assert.deepEqual(caseFilesOf(dir), [oldCasesFile]);
        const { notes } = change === 'add' ? addTestCases(dir, config, ts, [{ ...search, title: 'Pay' }], false)
          : changeTestCase(dir, config, ts, 'tests/log-in.spec.ts', change === 'edit' ? longer : null, {});
        assert.match(notes.join('\n'), /has its own file in qa-testcases\/ now/);
        assert.deepEqual(caseFilesOf(dir), { add: ['log-in', 'pay', 'search'], edit: ['log-in', 'search'], delete: ['search'] }[change]!.map(n => `qa-testcases/${n}.json`));
        assert.deepEqual(listSavedCases(dir).errors, []);
        if (change === 'edit')
          assert.equal(listSavedCases(dir).cases[0].steps.length, 5);
      });
    }
  });

  it('works while a teammate still adds to the old file', () => {
    withProject(ts, 'pom', [logIn, search], (dir, config) => {
      const own = fs.readFileSync(path.join(dir, 'qa-testcases/log-in.json'), 'utf8');
      makeOld(dir);
      fs.mkdirSync(path.join(dir, savedCasesDir));
      fs.writeFileSync(path.join(dir, 'qa-testcases/log-in.json'), own);
      const { cases, errors } = listSavedCases(dir);
      assert.deepEqual([cases.map(c => c.title), errors], [['Log in', 'Search'], []]);
      changeTestCase(dir, config, ts, 'tests/search.spec.ts', null, {});
      assert.deepEqual(caseFilesOf(dir), ['qa-testcases/log-in.json']);
    });
  });

  it('a broken file is named, and the other test cases still work', () => {
    withProject(ts, 'pom', [logIn, search], (dir, config) => {
      const file = path.join(dir, 'qa-testcases/log-in.json');
      const good = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
      assert.match(listSavedCases(dir).errors.join(), /^qa-testcases\/log-in\.json has a git merge conflict/);
      assert.equal(changeTestCase(dir, config, ts, 'tests/search.spec.ts', { ...search, title: 'Find' }, {}).written, true);
      fs.writeFileSync(file, '{');
      assert.match(listSavedCases(dir).errors.join(), /not valid JSON/);
      fs.writeFileSync(file, good);
      fs.writeFileSync(path.join(dir, 'qa-testcases/copy.json'), good);
      const { cases, errors } = listSavedCases(dir);
      assert.deepEqual([cases.map(c => c.title), errors.length], [['Find', 'Log in'], 1]);
      assert.match(errors[0], /are for the same test/);
    });
    withProject(ts, 'pom', [logIn], (dir, config) => {
      makeOld(dir);
      fs.writeFileSync(path.join(dir, oldCasesFile), '{');
      addTestCases(dir, config, ts, [search], false);
      assert.equal(fs.readFileSync(path.join(dir, oldCasesFile), 'utf8'), '{', 'an old file that cannot be read stays');
      assert.deepEqual(listSavedCases(dir).cases.map(c => c.title), ['Search']);
    });
  });

  it('two people can add, change and delete test cases, and git merges it', () => {
    const conflicts: string[] = [];
    for (const combo of combos) {
      for (const { id: pattern } of combo.patterns) {
        withProject(combo, pattern, [logIn, search], (dir, config) => {
          const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' }).toString();
          const idOf = (title: string) => listSavedCases(dir).cases.find(c => c.title === title)!.id;
          git('init', '-q', '-b', 'main');
          git('add', '-A');
          git('commit', '-qm', 'start');
          git('checkout', '-qb', 'one');
          addTestCases(dir, config, combo, [{ ...logIn, title: 'Pay by card', tags: ['smoke'], folder: 'cart' }], false);
          changeTestCase(dir, config, combo, idOf('Log in'), longer, {});
          git('add', '-A');
          git('commit', '-qm', 'one');
          git('checkout', '-q', 'main');
          addTestCases(dir, config, combo, [{ ...logIn, title: 'Refund', tags: ['smoke'], folder: 'cart' }], false);
          changeTestCase(dir, config, combo, idOf('Search'), null, {});
          git('add', '-A');
          git('commit', '-qm', 'two');
          try {
            git('merge', '-q', 'one');
          } catch {
            conflicts.push(`${combo.id} ${pattern}: ${git('diff', '--name-only', '--diff-filter=U').trim()}`);
            return;
          }
          const { cases, errors } = listSavedCases(dir);
          assert.deepEqual([cases.map(c => c.title), errors, cases.flatMap(c => c.changedByHand)], [['Log in', 'Pay by card', 'Refund'], [], []]);
        });
      }
    }
    assert.deepEqual(conflicts, []);
  });
});

describe('running some tests', () => {
  const line = (id: string, pattern: PatternId, selection: { files?: string[], failures?: string[] }) => {
    const combo = combos.find(c => c.id === id)!;
    let result: { line: string, env: Record<string, string> } | null = null;
    withProject(combo, pattern, [logIn], (dir, config) => {
      const run = selectTests(combo, dir, buildPlan(config, combo, 'win32').testCommand, selection);
      result = run && { line: commandLine(run.command), env: run.env };
    });
    return result as { line: string, env: Record<string, string> } | null;
  };

  it('by file', () => {
    assert.equal(line('playwright-typescript', 'pom', { files: ['tests/log-in.spec.ts'] })!.line, 'npm test -- tests/log-in.spec.ts');
    assert.equal(line('playwright-typescript', 'keyword-driven', { files: ['test-cases/log-in.csv'] })!.line, 'npm test -- -g "log.in( @|$)"');
    assert.equal(line('playwright-javascript', 'bdd', { files: ['features/log-in.feature'] })!.line, 'npm test -- features/log-in.feature');
    assert.equal(line('selenium-javascript', 'pom', { files: ['tests/log-in.spec.js'] })!.line, 'npm test -- -g "Log.in...*."');
    assert.equal(line('selenium-javascript', 'bdd', { files: ['features/log-in.feature'] })!.line, 'npm test -- --name "Log.in$"');
    assert.match(line('selenium-python', 'pom', { files: ['tests/test_log_in.py'] })!.line, / -m pytest tests\/test_log_in\.py$/);
    assert.match(line('selenium-python', 'keyword-driven', { files: ['test-cases/log-in.csv'] })!.line, / -k "log and in"$/);
    assert.match(line('playwright-python', 'bdd', { files: ['features/log-in.feature'] })!.line, / -k test_log_in$/);
    assert.equal(line('playwright-java', 'pom', { files: ['src/test/java/com/example/tests/LogInTest.java'] })!.line, 'mvn -B test -Dtest=LogInTest');
    assert.deepEqual(line('selenium-java', 'keyword-driven', { files: ['test-cases/log-in.csv'] }), { line: 'mvn -B test -Dtest=KeywordTest', env: { TEST_CASE: 'log in' } });
    assert.deepEqual(line('selenium-java', 'bdd', { files: ['features/log-in.feature'] }), { line: 'mvn -B test -Dtest=FeaturesTest', env: { FEATURES: 'features/log-in.feature' } });
    assert.match(line('selenium-csharp', 'pom', { files: ['Tests/LogInTests.cs'] })!.line, / --filter FullyQualifiedName~QaTests\.Tests\.LogInTests$/);
    assert.match(line('selenium-csharp', 'bdd', { files: ['features/log-in.feature'] })!.line, / --filter FullyQualifiedName~\.LogInFeature$/);
    assert.equal(line('selenium-ruby', 'pom', { files: ['spec/log_in_spec.rb'] })!.line, 'bundle exec rspec spec/log_in_spec.rb');
    assert.equal(line('selenium-ruby', 'keyword-driven', { files: ['test-cases/log-in.csv'] })!.line, 'bundle exec rspec -E "log.in$"');
  });

  it('by the failures of a run', () => {
    assert.equal(line('playwright-typescript', 'pom', { failures: ['[chromium] › tests\\a.spec.ts:5:7 › Login › logs in', '[firefox] › tests\\b.spec.ts:1:2 › pays'] })!.line,
        'npm test -- tests/a.spec.ts tests/b.spec.ts -g "Login.logs.in$|pays$" --project=chromium --project=firefox');
    assert.match(line('selenium-python', 'pom', { failures: ['tests/test_a.py::test_a[chrome]', 'tests/test_a.py::test_a[edge]', 'tests/test_b.py::test_b'] })!.line, / pytest tests\/test_a\.py::test_a\[chrome\] tests\/test_a\.py::test_a\[edge\] tests\/test_b\.py::test_b$/);
    assert.equal(line('selenium-java', 'pom', { failures: ['LoginTest.logsIn', 'LoginTest.logsOut', 'CartTest.adds'] })!.line, 'mvn -B test "-Dtest=LoginTest#logsIn+logsOut,CartTest#adds"');
    assert.deepEqual(line('selenium-java', 'bdd', { failures: ['Pays (features/pay.feature:3)', 'Pays (features/pay.feature:9)', 'Pays (features/pay.feature:3)'] }),
        { line: 'mvn -B test -Dtest=FeaturesTest', env: { FEATURES: 'features/pay.feature:3,features/pay.feature:9' } });
    assert.equal(line('selenium-javascript', 'bdd', { failures: ['Pays (features/pay.feature:3)'] })!.line, 'npm test -- --name "Pays$"');
    assert.equal(line('selenium-javascript', 'pom', { failures: ['login (chrome) › logs in', 'cart › "before each" hook for "adds"'] })!.line, 'npm test -- -g "login..chrome..logs.in$|adds$"');
    assert.match(line('selenium-csharp', 'data-driven', { failures: ['LogsIn("a & b")', 'Pays'] })!.line, / --filter "FullyQualifiedName~LogsIn\|FullyQualifiedName~Pays"$/);
    assert.match(line('selenium-csharp', 'keyword-driven', { failures: ['Runs(bad login)', 'Pays'] })!.line, / --filter "Name~bad login\|FullyQualifiedName~Pays"$/);
    assert.match(line('selenium-csharp', 'pom', { failures: ['Runs("a", 1)'] })!.line, / --filter FullyQualifiedName~Runs$/);
    assert.equal(line('selenium-ruby', 'pom', { failures: ['logs in (./spec/login_spec.rb:12)'] })!.line, 'bundle exec rspec spec/login_spec.rb:12');
  });

  it('never passes on text that a shell could run', () => {
    const bad = 'x" & calc & %PATH% `id` $(id) ; "';
    for (const combo of combos) {
      for (const selection of [{ files: [`tests/${bad}.py`] }, { failures: [bad, `[a] › ${bad}:1:2 › ${bad}`, `${bad} (./${bad}:3)`, `tests/a.py::t[${bad}]`] }]) {
        const run = line(combo.id, 'pom', selection);
        // Inside quotes, as commandLine writes them, only these have a meaning.
        assert.doesNotMatch(run?.line.replace(/"[^"%`]*"/g, '') ?? '', /["&%`;|]|\$\(/, combo.id);
      }
    }
    assert.equal(line('playwright-typescript', 'pom', {}), null);
  });
});

describe('failure screenshots', () => {
  const results = (runner: TestResults['runner'], names: string[]): TestResults => ({ runner, passed: 0, failed: names.length, skipped: 0, flaky: 0, failures: names.map(name => ({ name, message: '' })), duration: null });
  const withImages = (files: string[], body: (dir: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-shots-'));
    try {
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), 'png');
      }
      body(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const shots = (r: TestResults) => r.failures.map(f => f.screenshot);

  it('reads the path that Playwright Test prints', () => {
    const files = ['test-results/a-logs-in-chromium/test-failed-1.png', 'test-results/b-pays-chromium/test-failed-1.png'];
    withImages(files, dir => {
      const names = ['[chromium] › tests/a.spec.ts:5:7 › logs in', '[chromium] › tests/b.spec.ts:5:7 › pays'];
      const output = `  1) ${names[0]} ───\n\n    Error: x\n\n    attachment #1: screenshot (image/png) ───\n    ${files[0]}\n    ───\n\n  2) ${names[1]} ───\n\n    attachment #1: screenshot (image/png) ───\n    ${files[1]}\n`;
      assert.deepEqual(shots(addScreenshots(dir, output, results('playwright', names), 0)), files);
    });
  });

  it('finds the image by the name of the test, the closest name first', () => {
    const files = ['test-results/failures/LogInTest-logsIn-chrome.png', 'test-results/failures/LogInTest-logsIn-edge.png', 'test-results/failures/LogInTest-logsInTwice-chrome.png', 'screenshots/home.png'];
    withImages(files, dir => {
      const found = shots(addScreenshots(dir, '', results('maven', ['LogInTest.logsIn', 'LogInTest.logsInTwice', 'LogInTest.logsIn', 'CartTest.adds']), 0));
      assert.deepEqual([found[1], found[3]], [files[2], undefined]);
      assert.deepEqual([found[0], found[2]].sort(), files.slice(0, 2));
    });
    withImages(['test-results/tests-test-login-py-test-login-chromium/test-failed-1.png'], dir =>
      assert.equal(shots(addScreenshots(dir, '', results('pytest', ['tests/test_login.py::test_login[chromium]']), 0))[0], 'test-results/tests-test-login-py-test-login-chromium/test-failed-1.png'));
    withImages(['test-results/failures/Log-in.png'], dir => {
      assert.equal(shots(addScreenshots(dir, '', results('mocha', ['Log in (features/log-in.feature:3)']), 0))[0], 'test-results/failures/Log-in.png');
      assert.equal(shots(addScreenshots(dir, '', results('maven', ['FeaturesTest.scenarios']), 0))[0], 'test-results/failures/Log-in.png');
      assert.deepEqual(shots(addScreenshots(dir, '', results('mocha', ['Log in']), Date.now() + 60_000)), [undefined], 'an image of an older run is not shown');
    });
  });

  it('reads only images inside the project', () => {
    withImages(['p/a.png', 'p/secret.txt', 'outside.png'], dir => {
      const project = path.join(dir, 'p');
      assert.equal(readScreenshot(project, 'a.png')!.type, 'image/png');
      for (const file of ['../outside.png', 'secret.txt', path.join(dir, 'outside.png'), 'missing.png', 5, null])
        assert.equal(readScreenshot(project, file), null, String(file));
    });
  });
});
