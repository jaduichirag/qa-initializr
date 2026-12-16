import fs from 'node:fs';
import path from 'node:path';
import type { Combo, ProjectConfig } from './types.ts';

/*
 * Suites and folders. A suite, such as smoke or regression, is a tag on a test: one test can be in
 * several. A folder is the feature that a test belongs to, such as login or checkout/payment. The
 * tags are those of each framework (tag in Playwright, markers in pytest, @Tag in JUnit, Category in
 * NUnit, @smoke in a feature file), so they also work in the terminal, in CI and in other tools.
 */

const maxTags = 10;
const maxDepth = 3;

/** Names that mean something else to a test runner, or that are words of a language. */
const reservedTags = new Set([
  'skip', 'skipif', 'xfail', 'parametrize', 'usefixtures', 'filterwarnings', 'flaky', 'fixme', 'only', 'order', 'timeout', 'asyncio', 'browser_context_args',
  'skip_browser', 'only_browser', 'pending', 'focus', 'aggregate_failures', 'type', 'js', 'ignore', 'qa_tables', 'qa_features',
  'and', 'or', 'not', 'if', 'else', 'elif', 'unless', 'none', 'any', 'true', 'false', 'class', 'def', 'del', 'for', 'from', 'global', 'import', 'in', 'is', 'lambda', 'nonlocal',
  'pass', 'raise', 'return', 'try', 'while', 'with', 'yield', 'as', 'assert', 'async', 'await', 'break', 'continue', 'except', 'finally']);

/** Folders that hold reports, packages or build output: they are ignored by git, and the editor does not open them. */
const reservedFolders = new Set(['venv', 'env', 'target', 'bin', 'obj', 'test-results', 'playwright-report', 'allure-results', 'allure-report',
  'build', 'dist', 'vendor', 'reports', 'screenshots', 'step-definitions', 'support', 'con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'lpt1', 'lpt2', 'lpt3']);

const wordsOf = (text: string) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w\s-]/g, ' ').split(/[\s_-]+/).filter(Boolean).map(w => w.toLowerCase());

/** The tags of a test case: "@Smoke, sign-up" becomes smoke and sign_up, which every language can use. */
export function readTags(raw: unknown, where: string, errors: string[]): string[] {
  if (raw === undefined || raw === null || raw === '')
    return [];
  const list = typeof raw === 'string' ? raw.split(/[,;\s]+/) : raw;
  if (!Array.isArray(list) || list.some(t => typeof t !== 'string')) {
    errors.push(`${where}: tags must be a list of names, such as smoke and regression.`);
    return [];
  }
  const tags: string[] = [];
  for (const entry of list as string[]) {
    const text = entry.trim().replace(/^@/, '');
    if (!text)
      continue;
    const tag = text.toLowerCase().replace(/[\s-]+/g, '_');
    if (!/^[a-z][a-z0-9_]{0,29}$/.test(tag))
      errors.push(`${where}: the tag "${text.slice(0, 60)}" needs letters, digits and _, starting with a letter, with at most 30 characters, such as smoke.`);
    else if (reservedTags.has(tag))
      errors.push(`${where}: the tag "${tag}" already has a meaning for a test runner. Use another name, such as ${tag}_tests.`);
    else if (!tags.includes(tag))
      tags.push(tag);
  }
  if (tags.length > maxTags)
    errors.push(`${where}: a test case can have at most ${maxTags} tags.`);
  return tags.slice(0, maxTags);
}

/** The folder of a test case: "Checkout / Pay by card" becomes checkout/pay-by-card. */
export function readFolder(raw: unknown, where: string, errors: string[]): string {
  if (raw === undefined || raw === null || raw === '')
    return '';
  if (typeof raw !== 'string') {
    errors.push(`${where}: the folder must be a text, such as checkout.`);
    return '';
  }
  const before = errors.length;
  const parts = raw.split(/[\\/>]+/).map(part => part.trim()).filter(Boolean);
  if (parts.length > maxDepth)
    errors.push(`${where}: a folder can be at most ${maxDepth} levels deep.`);
  const names: string[] = [];
  for (const part of parts.slice(0, maxDepth)) {
    const name = wordsOf(part).join('-');
    if (!name || name.length > 40)
      errors.push(`${where}: the folder "${part.slice(0, 60)}" needs letters or digits from a to z, with at most 40 characters, such as checkout.`);
    else if (reservedFolders.has(name))
      errors.push(`${where}: the folder "${name}" is a name that projects use for something else. Use another name, such as ${name}-page.`);
    else
      names.push(name);
  }
  return errors.length > before ? '' : names.join('/');
}

const pascal = (name: string) => wordsOf(name).map(w => w[0].toUpperCase() + w.slice(1)).join('');

/** Names that the generated C# tests use: a namespace with the same name would hide them. */
const csharpNames = new Set(['Settings', 'Screenshots', 'BrowserFactory', 'DriverFactory', 'PlaywrightSetup', 'Playwright', 'Elements', 'Methods', 'StepsPage', 'DataReader', 'SavedSession', 'RemoteBrowser', 'ApiClient',
  'System', 'Microsoft', 'OpenQA', 'Reqnroll', 'NUnit', 'Test', 'Category', 'Ignore', 'Description', 'Trait', 'Fact', 'Assert', 'Expect', 'Regex', 'By', 'Keys', 'Task', 'Dictionary', 'Exception', 'Environment']);
const javaWords = new Set(['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends',
  'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'null', 'package', 'private', 'protected', 'public',
  'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'false', 'try', 'void', 'volatile', 'while']);

/**
 * The folder of a test case as its language writes folders: sign-up for JavaScript, feature files and
 * tables, sign_up for Python and Ruby, signup for Java packages and SignUp for C# namespaces.
 */
export function folderFor(language: ProjectConfig['language'], folder: string | undefined): string {
  if (!folder)
    return '';
  return folder.split('/').map(name => {
    switch (language) {
      case 'python':
      case 'ruby': {
        const snake = name.replace(/-/g, '_');
        return /^\d/.test(snake) ? `case_${snake}` : snake;
      }
      case 'java': {
        const joined = name.replace(/-/g, '');
        return /^\d/.test(joined) ? `case${joined}` : javaWords.has(joined) ? `${joined}tests` : joined;
      }
      case 'csharp': {
        const cased = pascal(name);
        return /^\d/.test(cased) ? `Case${cased}` : csharpNames.has(cased) || cased.endsWith('Tests') ? `${cased}Folder` : cased;
      }
      default: return name;
    }
  }).join('/');
}

/** A file name with the folder in front of it: tests/ and login.spec.ts become tests/checkout/login.spec.ts. */
export const inFolder = (base: string, folder: string, name: string) => [base, folder, name].filter(Boolean).join('/');

/**
 * A generated test in a folder below the tests folder: its package or namespace gets the folder, and
 * imports of other files of the project get one ../ more for each folder. The test was written for
 * the tests folder itself. Doing it twice changes nothing.
 */
export function fitFolder(language: ProjectConfig['language'], file: string, content: string): string {
  const java = /^src\/test\/java\/com\/example\/tests\/(.+)\/[^/]+$/.exec(file);
  if (java)
    return content.replace(/^package com\.example\.tests(\.[\w.]+)?;/m, `package com.example.tests.${java[1].replace(/\//g, '.')};`);
  const csharp = language === 'csharp' && /^Tests\/(.+)\/[^/]+$/.exec(file);
  if (csharp)
    return content.replace(/^namespace QaTests\.Tests(\.[\w.]+)?;/m, `namespace QaTests.Tests.${csharp[1].replace(/\//g, '.')};`);
  const nested = /^(?:tests|spec)\/(.+)\/[^/]+$/.exec(file);
  if (!nested)
    return content;
  const up = '../'.repeat(nested[1].split('/').length + 1);
  return content
    .replace(/^((?:import|const) [^'\n]*')(?:\.\.\/)+/gm, (_, start) => `${start}${up}`)
    .replace(/^(require_relative ')(?:\.\.\/)+/gm, (_, start) => `${start}${up}`);
}

/** Adds the tags to the markers of pytest.ini, so that pytest knows them. Null when they are all there. */
export function registerMarkers(ini: string, tags: string[]): string | null {
  const eol = ini.includes('\r\n') ? '\r\n' : '\n';
  const lines = ini.split(/\r?\n/);
  const at = lines.findIndex(line => /^markers\s*=/.test(line));
  const known = new Set<string>();
  let end = at;
  if (at >= 0) {
    const first = /^markers\s*=\s*(\w+)/.exec(lines[at]);
    if (first)
      known.add(first[1]);
    for (end = at + 1; end < lines.length && /^\s+\S/.test(lines[end]); end++)
      known.add(/^\s+(\w+)/.exec(lines[end])?.[1] ?? '');
  }
  const missing = tags.filter(tag => !known.has(tag)).map(tag => `    ${tag}: tests of the ${tag} suite`);
  if (!missing.length)
    return null;
  if (at >= 0) {
    lines.splice(end, 0, ...missing);
  } else {
    const section = lines.findIndex(line => /^\[pytest\]/.test(line));
    if (section < 0)
      return null;
    lines.splice(section + 1, 0, 'markers =', ...missing);
  }
  return lines.join(eol);
}

/** Tags that can be used in a command: those of this tool, and the ones of other tests, such as Smoke or sign-up. */
export const isTag = (tag: string) => /^[A-Za-z][\w-]{0,59}$/.test(tag);

const skippedDirs = new Set(['.git', 'node_modules', '.venv', 'venv', 'env', '__pycache__', 'target', 'bin', 'obj', 'test-results', 'playwright-report', 'allure-results',
  'allure-report', 'build', 'dist', 'vendor', 'reports', '.features-gen', 'pages']);

/** The files of a project that can have tests with tags, as text. */
function* testFiles(dir: string): Generator<{ file: string, text: string }> {
  const folders = [dir];
  let read = 0;
  while (folders.length) {
    const folder = folders.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name) && !entry.name.startsWith('.'))
          folders.push(full);
      } else if (entry.isFile() && /\.(ts|js|mjs|cjs|mts|cts|py|java|cs|rb|feature|csv)$/.test(entry.name)) {
        if (++read > 1500)
          return;
        try {
          if (fs.statSync(full).size < 300_000)
            yield { file: entry.name, text: fs.readFileSync(full, 'utf8') };
        } catch {
          // A file that cannot be read has no tags to show.
        }
      }
    }
  }
}

/** The tags that the tests of a project have, also those that people wrote by hand, to run them as a suite. */
export function findTags(dir: string, combo: Combo): string[] {
  const found = new Set<string>();
  const add = (text: string) => {
    const tag = text.trim().replace(/^@/, '');
    if (isTag(tag) && !reservedTags.has(tag.toLowerCase()))
      found.add(tag);
  };
  const quoted = (text: string) => [...text.matchAll(/["'`]([^"'`]+)["'`]/g)].map(m => m[1]);
  for (const { file, text } of testFiles(dir)) {
    if (file.endsWith('.feature')) {
      for (const line of text.matchAll(/^[ \t]*(@\S.*)$/gm))
        line[1].replace(/\s#.*$/, '').split(/\s+/).filter(t => t.startsWith('@')).forEach(add);
    } else if (file.endsWith('.csv')) {
      for (const row of text.matchAll(/^tags,[^,\n]*,"?([^",\n]*)/gm))
        row[1].split(/[\s,;]+/).forEach(add);
    } else if (combo.language === 'python' && file.endsWith('.py')) {
      for (const mark of text.matchAll(/^[ \t]*(?:@|pytestmark\s*=\s*\[?\s*)pytest\.mark\.(\w+)/gm))
        add(mark[1]);
    } else if (combo.language === 'java' && file.endsWith('.java')) {
      for (const tag of text.matchAll(/^\s*@Tag\(\s*"([^"]+)"\s*\)/gm))
        add(tag[1]);
      for (const groups of text.matchAll(/@Test\([^)]*\bgroups\s*=\s*(\{[^}]*\}|"[^"]*")/g))
        quoted(groups[1]).forEach(add);
    } else if (combo.language === 'csharp' && file.endsWith('.cs')) {
      for (const tag of text.matchAll(/\b(?:TestCategory|Category|Trait\(\s*"Category"\s*,)\s*\(?\s*"([^"]+)"/g))
        add(tag[1]);
    } else if (combo.language === 'ruby' && file.endsWith('_spec.rb')) {
      for (const line of text.matchAll(/^\s*(?:RSpec\.)?(?:describe|context|it|feature|scenario)\b(.*)\bdo\b/gm))
        [...line[1].matchAll(/,\s*:(\w+)(?=\s*(?:,|$))/g)].forEach(m => add(m[1]));
    } else if ((combo.language === 'typescript' || combo.language === 'javascript') && /\.(spec|test|e2e|cy)\.\w+$|[._-]test\.\w+$/.test(file)) {
      for (const tag of text.matchAll(/\btag:\s*(\[[^\]]*\]|['"`][^'"`]*['"`])/g))
        quoted(tag[1]).filter(t => t.startsWith('@')).forEach(add);
      for (const title of text.matchAll(/\b(?:describe|context|it|test|specify)(?:\.\w+)*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g))
        [...title[2].matchAll(/(?:^|\s)(@[A-Za-z][\w-]*)/g)].forEach(m => add(m[1]));
    }
  }
  // The suites that most teams have come first.
  const usual = ['smoke', 'sanity', 'regression'];
  const rank = (tag: string) => (usual.indexOf(tag.toLowerCase()) + 1) || usual.length + 1;
  return [...found].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 100);
}

/** Whether the C# tests of a project run with xUnit, which names its categories in another way. */
export function usesXunit(dir: string): boolean {
  const folders: Array<[string, number]> = [[dir, 0]];
  while (folders.length) {
    const [folder, depth] = folders.pop()!;
    try {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory() && depth < 3 && !skippedDirs.has(entry.name) && !entry.name.startsWith('.'))
          folders.push([full, depth + 1]);
        else if (entry.isFile() && /\.(csproj|props)$/.test(entry.name) && /Include="xunit/i.test(fs.readFileSync(full, 'utf8')))
          return true;
      }
    } catch {
      // A folder that cannot be read does not decide it.
    }
  }
  return false;
}

/** The part of the README of a new project about suites and folders, with the commands of its runner. */
export function suitesReadme(config: ProjectConfig): string {
  const { framework, language, pattern } = config;
  const node = language === 'typescript' || language === 'javascript';
  const table = pattern === 'keyword-driven';
  const bdd = pattern === 'bdd';
  let mark: string;
  let run: string;
  let more: string;
  if (framework === 'playwright' && node) {
    mark = "`test('Log in', { tag: ['@smoke', '@regression'] }, ...)`";
    run = 'npm test -- --grep @smoke';
    more = 'npm test -- --grep "@smoke|@regression"';
  } else if (node) {
    mark = '`@smoke` in the title of the test';
    run = bdd ? 'npm test -- --tags @smoke' : 'npm test -- --grep @smoke';
    more = bdd ? 'npm test -- --tags "@smoke or @regression"' : 'npm test -- --grep "@smoke|@regression"';
  } else if (language === 'python') {
    mark = '`@pytest.mark.smoke` above the test; list your own tags below `markers` in `pytest.ini`';
    run = 'pytest -m smoke';
    more = 'pytest -m "smoke or regression"';
  } else if (language === 'java') {
    mark = '`@Tag("smoke")` above the class or the test';
    const option = table || bdd ? '-Dtags' : '-Dgroups';
    run = `mvn test ${option}=smoke`;
    more = `mvn test ${option}=smoke,regression`;
  } else if (language === 'csharp') {
    mark = '`[Category("smoke")]` above the class or the test';
    run = 'dotnet test --filter TestCategory=smoke';
    more = 'dotnet test --filter "TestCategory=smoke|TestCategory=regression"';
  } else {
    mark = '`:smoke` after the name, as in `RSpec.describe \'Log in\', :smoke do`';
    run = bdd ? 'bundle exec cucumber --tags @smoke' : 'bundle exec rspec --tag smoke';
    more = bdd ? 'bundle exec cucumber --tags "@smoke or @regression"' : 'bundle exec rspec --tag smoke --tag regression';
  }
  if (bdd)
    mark = '`@smoke` on the line above `Scenario:`';
  else if (table)
    mark = 'a row with the keyword `tags` and the tags as its value, such as `tags,,smoke regression,`';
  const folder = bdd ? 'features/checkout/' : table ? 'test-cases/checkout/' : language === 'java' ? 'src/test/java/com/example/tests/checkout/' : language === 'csharp' ? 'Tests/Checkout/' : language === 'ruby' ? 'spec/checkout/' : 'tests/checkout/';
  return `## Suites and folders

A suite, such as smoke or regression, is a tag. A test can have several tags: ${mark}.

\`\`\`
# One suite
${run}
# Two suites
${more}
\`\`\`

Use the same command in your CI, such as smoke for each pull request and regression every night.

Put the tests of one feature in a folder of their own, such as \`${folder}\`.
`;
}
