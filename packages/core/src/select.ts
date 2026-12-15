import fs from 'node:fs';
import path from 'node:path';
import { runnerOf } from './results.ts';
import { isTag, usesXunit } from './suites.ts';
import type { Combo, PlannedCommand } from './types.ts';

/** Which tests to run: those in some files of the project, those that failed in a run, by the name the run gave them, or a suite. */
export interface TestSelection {
  /** The suites to run, such as smoke: the tests with any of these tags. */
  tags?: string[];
  files?: string[];
  failures?: string[];
}

export interface SelectedRun {
  command: PlannedCommand;
  env: Record<string, string>;
}

/** Keeps the command under the limit of the Windows command line. */
const maxLength = 6000;

/**
 * A pattern that finds a test by its name. Everything except letters and digits becomes ".", so
 * the pattern needs no quoting in any shell. It ends with "$": "log in" does not run "log in twice".
 */
function nameFilter(names: string[], end = '$'): string {
  return [...new Set(names)].map(name => `${name.trim().replace(/[^A-Za-z0-9]/g, '.')}${end}`).join('|');
}

const unique = (list: string[]) => [...new Set(list.filter(Boolean))];
const slashes = (file: string) => file.replace(/\\/g, '/').replace(/^\.\//, '');
/** A path that is safe as an argument: the names of this tool's files, and most others. */
const safePath = (file: string) => /^[\w@./+[\]-][\w@./+[\] :-]*$/.test(file);
const stemOf = (file: string) => path.posix.basename(slashes(file)).replace(/\.[^.]+$/, '');
/** The test that the keyword-driven runner makes from a table: log-in.csv is "log in", and checkout/pay.csv is "checkout/pay". */
const tableName = (file: string) => slashes(file).replace(/^.*?\btest-cases\//, '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');

function read(dir: string, file: string): string {
  try {
    return fs.readFileSync(path.join(dir, file), 'utf8');
  } catch {
    return '';
  }
}

/** What "npm test" runs. */
function testScript(dir: string): string {
  try {
    return String(JSON.parse(read(dir, 'package.json')).scripts?.test ?? '');
  } catch {
    return '';
  }
}

const scenariosOf = (text: string) => [...text.matchAll(/^\s*(?:Scenario|Scenario Outline|Example|Scenario Template):\s*(.+?)\s*$/gm)].map(m => m[1]);

/** The titles of the outer describe blocks of a Mocha file, or of its tests, as a pattern for --grep. */
function mochaFilter(text: string): string[] {
  const titles = (call: string) => [...text.matchAll(new RegExp(`^([ \\t]*)(?:${call})(?:\\.\\w+)?\\(\\s*(['"\`])((?:\\\\.|(?!\\2).)*)\\2`, 'gm'))].map(m => ({ indent: m[1].length, title: m[3] }));
  const found = titles('describe|context|suite');
  const list = found.length ? found : titles('it|test|specify');
  const outer = Math.min(...list.map(t => t.indent));
  return unique(list.filter(t => t.indent === outer).map(t =>
    // `log in (${browser})` is "log in (", anything, ")".
    t.title.split(/\$\{[^}]*\}/).map(part => part.replace(/\\(.)/g, '$1').replace(/[^A-Za-z0-9]/g, '.')).join('.*')));
}

/** The words of a name for pytest -k, which has no quotes: "log in" is log and in. */
const pytestWords = (name: string) => unique(name.split(/[^A-Za-z0-9]+/).filter(word => word && !/^(and|or|not|true|false|none)$/i.test(word))).join(' and ');

/**
 * The test command for a part of the tests. `dir` is the project folder, to read the names of the
 * tests in a file where the runner can only choose by name. Null when nothing can be chosen.
 */
export function selectTests(combo: Combo, dir: string, base: PlannedCommand, selection: TestSelection): SelectedRun | null {
  const tags = unique(selection.tags ?? []).filter(isTag);
  if (tags.length)
    return withArgs(base, suiteArgs(combo, dir, base, tags));
  // The data and the locators of a test case are no tests.
  const files = unique((selection.files ?? []).map(slashes)).filter(f => safePath(f) && !/^(.*\/)?(test-data|object-repository)\//.test(f));
  const failures = unique(selection.failures ?? []);
  if (!files.length && !failures.length)
    return null;
  const tables = files.filter(f => /\.csv$/i.test(f));
  const features = files.filter(f => /\.feature$/i.test(f));
  const code = files.filter(f => !tables.includes(f) && !features.includes(f));
  const scenarios = features.flatMap(f => scenariosOf(read(dir, f)));
  const env: Record<string, string> = {};
  const extra: string[] = [];
  const runner = runnerOf(combo);

  if (runner === 'playwright') {
    // "[chromium] › tests/login.spec.ts:5:7 › Login › logs in"
    const names: string[] = [];
    const projects: string[] = [];
    const paths = [...code, ...features];
    for (const failure of failures) {
      const match = /^(?:\[([^\]]+)\] › )?(.+?):\d+:\d+ › (.+)$/.exec(failure);
      if (!match)
        continue;
      if (match[1] && /^[\w .-]+$/.test(match[1]))
        projects.push(match[1]);
      paths.push(slashes(match[2]));
      names.push(match[3].split(' › ').join(' '));
    }
    extra.push(...unique(paths).filter(safePath));
    // Playwright puts the tags behind the name: "log in @smoke". The names of failed tests have them already.
    if (tables.length || names.length)
      extra.push('-g', [...(tables.length ? [nameFilter(tables.map(tableName), '( @|$)')] : []), ...(names.length ? [nameFilter(names)] : [])].join('|'));
    extra.push(...unique(projects).map(p => `--project=${p}`));
  } else if (runner === 'pytest') {
    extra.push(...code);
    const names = [...tables.map(tableName).map(pytestWords),
      // pytest-bdd names the test after the scenario: "Log in!" is test_log_in.
      ...scenarios.map(s => `test_${s.replace(/ /g, '_').replace(/\W/g, '').toLowerCase()}`)].filter(Boolean);
    // "tests/test_login.py::test_login[chromium]". The part in brackets can have any text. When it
    // has signs that a shell reads, the test runs with all its data.
    extra.push(...unique(failures.map(f => {
      const [, test, data] = /^([^\s[]+)(\[.*\])?/.exec(f) ?? ['', '', ''];
      return slashes(test) + (data && /^\[[\w .,:@/+()-]*\]$/.test(data) ? data : '');
    })).filter(f => /^[\w./:-]+(\[.*\])?$/.test(f)));
    if (names.length)
      extra.push('-k', unique(names).join(' or '));
  } else if (runner === 'maven') {
    const byClass = new Map<string, Set<string> | null>();
    // Two folders can have a class with the same name, so a class in a folder goes with its package.
    for (const file of code)
      byClass.set(/^src\/test\/java\/(com\/example\/tests\/.+\/.+)\.java$/.exec(file)?.[1].replace(/\//g, '.') ?? stemOf(file), null);
    if (tables.length) {
      // Projects from older versions always run every table.
      if (!read(dir, 'src/test/java/com/example/keywords/TestCases.java').includes('TEST_CASE'))
        return null;
      byClass.set('KeywordTest', null);
      env.TEST_CASE = tables.map(tableName).join(',');
    }
    if (features.length) {
      if (!read(dir, 'src/test/java/com/example/tests/FeaturesTest.java').includes('"FEATURES"'))
        return null;
      byClass.set('FeaturesTest', null);
      env.FEATURES = features.join(',');
    }
    const runner = read(dir, 'src/test/java/com/example/tests/FeaturesTest.java');
    for (const failure of failures) {
      // "Logs in (features/login.feature:3)": a scenario.
      const scenario = /\(([^()]+\.feature:\d+)\)$/.exec(failure)?.[1];
      if (scenario && runner) {
        byClass.set('FeaturesTest', null);
        if (runner.includes('"FEATURES"') && safePath(scenario))
          env.FEATURES = unique([...(env.FEATURES?.split(',') ?? []), scenario]).join(',');
        continue;
      }
      // "LoginTest.logsIn", or with its package.
      const match = /^((?:[\w$]+\.)*[\w$]+)\.([\w$]+)$/.exec(failure);
      if (!match || byClass.get(match[1]) === null)
        continue;
      byClass.set(match[1], (byClass.get(match[1]) ?? new Set()).add(match[2]));
    }
    if (byClass.size)
      extra.push(`-Dtest=${[...byClass].map(([name, methods]) => methods ? `${name}#${[...methods].join('+')}` : name).join(',')}`);
  } else if (runner === 'dotnet') {
    const text = (value: string) => value.replace(/[^\w ./-]/g, '').trim();
    const pascal = (value: string) => value.split(/[^A-Za-z0-9]+/).map(w => w && w[0].toUpperCase() + w.slice(1)).join('');
    const filters = [
      ...code.map(f => `FullyQualifiedName~${/^\s*namespace\s+([\w.]+)/m.exec(read(dir, f))?.[1] ?? ''}.${text(stemOf(f))}`),
      ...tables.map(f => `Name~${text(tableName(f))}`),
      // Reqnroll makes a class for each feature file: "Log in" is LogInFeature.
      ...features.map(f => /^\s*Feature:\s*(.+?)\s*$/m.exec(read(dir, f))?.[1]).filter(Boolean).map(name => `FullyQualifiedName~.${pascal(name!)}Feature`),
      ...failures.map(f => {
        // Runs(bad login): one table of a keyword project.
        const table = /^(?:.*\.)?Runs\(([\w ./-]*[A-Za-z][\w ./-]*)\)$/.exec(f)?.[1];
        if (table)
          return `Name~${table}`;
        // "LogsIn" or LogsIn("a"): all rows of its data run again.
        const method = text(f.replace(/\(.*$/, ''));
        return method && `FullyQualifiedName~${method}`;
      }).filter(Boolean),
    ];
    if (filters.length)
      extra.push('--filter', unique(filters).join('|'));
  } else if (runner === 'mocha') {
    const scripts = testScript(dir);
    const cucumber = /cucumber/.test(scripts) || features.length > 0;
    if (cucumber) {
      // Cucumber adds paths to the ones in its settings, so the scenarios are chosen by name.
      const names = [...scenarios, ...failures.map(f => f.replace(/ \([^()]*\)$/, ''))];
      if (names.length)
        extra.push('--name', nameFilter(names));
    } else if (/\b(jest|vitest)\b/.test(scripts)) {
      extra.push(...code);
    } else {
      // Mocha also adds files to the ones in .mocharc, so its tests are chosen by name.
      const names = failures.map(f => /hook for "(.+)"/.exec(f)?.[1] ?? f.split(' › ').join(' '));
      const filter = [...code.flatMap(f => mochaFilter(read(dir, f))), ...(tables.length ? [nameFilter(tables.map(tableName), '( @|$)')] : []), ...(names.length ? [nameFilter(names)] : [])];
      if (filter.length)
        extra.push('-g', filter.join('|'));
    }
  } else {
    // RSpec, or Cucumber for Ruby: "logs in (./spec/login_spec.rb:12)".
    extra.push(...code, ...features);
    extra.push(...unique(failures.map(f => slashes(/\(([^()]+:\d+|[^()]+\[[\d:]+\])\)$/.exec(f)?.[1] ?? ''))).filter(safePath));
    if (tables.length)
      extra.push('-E', nameFilter(tables.map(tableName)));
  }
  return withArgs(base, extra, env);
}

function withArgs(base: PlannedCommand, extra: string[], env: Record<string, string> = {}): SelectedRun | null {
  if (!extra.length || extra.join(' ').length > maxLength)
    return null;
  return { command: { ...base, args: [...base.args, ...(base.command === 'npm' ? ['--'] : []), ...extra] }, env };
}

/** The arguments that run the tests with any of these tags, as each runner has them. */
function suiteArgs(combo: Combo, dir: string, base: PlannedCommand, tags: string[]): string[] {
  // The end keeps @smoke from running @smoke_login too.
  const inTitle = `(${tags.map(tag => `@${tag}`).join('|')})( |$)`;
  const expression = tags.map(tag => `@${tag}`).join(' or ');
  switch (runnerOf(combo)) {
    case 'playwright': return ['-g', inTitle];
    case 'pytest': return ['-m', tags.join(' or ')];
    case 'maven': {
      const tables = read(dir, 'src/test/java/com/example/keywords/TestCases.java').includes('getProperty("tags"');
      const features = read(dir, 'src/test/java/com/example/tests/FeaturesTest.java').includes('getProperty("tags"');
      return [`-Dgroups=${[...tags, ...(tables ? ['qa_tables'] : []), ...(features ? ['qa_features'] : [])].join(',')}`, ...(tables || features ? [`-Dtags=${tags.join(',')}`] : [])];
    }
    case 'dotnet': {
      const name = usesXunit(dir) ? 'Category' : 'TestCategory';
      return ['--filter', tags.map(tag => `${name}=${tag}`).join('|')];
    }
    case 'mocha': {
      const scripts = testScript(dir);
      if (/cucumber/.test(scripts))
        return ['--tags', expression];
      return [/\b(jest|vitest)\b/.test(scripts) ? '-t' : '-g', inTitle];
    }
    default: return base.args.includes('cucumber') ? ['--tags', expression] : tags.flatMap(tag => ['--tag', tag]);
  }
}

