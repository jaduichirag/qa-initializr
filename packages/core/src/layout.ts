import fs from 'node:fs';
import path from 'node:path';
import { savedCasesFile } from './saved.ts';
import { folderFor } from './suites.ts';
import type { OwnJavaLayout } from './testcases.ts';
import type { ProjectConfig } from './types.ts';

/** What a Java file says about itself. */
interface JavaFile {
  /** The path from the project folder, with forward slashes. */
  path: string;
  dir: string;
  pkg: string;
  name: string;
  extendsName: string | null;
  isTest: boolean;
  imports: string[];
  source: string;
}

const skippedDirs = new Set(['.git', 'node_modules', 'target', 'build', 'out', 'bin', '.idea', '.gradle', '.mvn']);
const maxFiles = 3000;

function javaFiles(projectDir: string): JavaFile[] {
  const found: JavaFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 12 || found.length >= maxFiles)
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name))
          walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.java') && found.length < maxFiles) {
        let source: string;
        try {
          if (fs.statSync(full).size > 500_000)
            continue;
          source = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const relative = path.relative(projectDir, full).split(path.sep).join('/');
        const name = entry.name.slice(0, -'.java'.length);
        const extendsName = new RegExp(`\\bclass\\s+${name}\\b[^{]*?\\bextends\\s+([A-Za-z_][\\w.]*)`).exec(source)?.[1] ?? null;
        found.push({
          path: relative,
          dir: relative.slice(0, relative.lastIndexOf('/')),
          pkg: /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1] ?? '',
          name,
          extendsName: extendsName ? extendsName.slice(extendsName.lastIndexOf('.') + 1) : null,
          isTest: /@Test\b/.test(source),
          imports: [...source.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)/gm)].map(m => m[1]),
          source,
        });
      }
    }
  };
  walk(projectDir, 0);
  return found;
}

/** The value seen most often, the first one on a tie. */
function mostCommon<T>(values: T[], key: (value: T) => string): T | null {
  const counts = new Map<string, { value: T, count: number }>();
  for (const value of values) {
    const k = key(value);
    const entry = counts.get(k) ?? { value, count: 0 };
    entry.count++;
    counts.set(k, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.value ?? null;
}

/**
 * Where the tests of a project are. The folders of the saved test cases, such as tests/sign-in, do not
 * count: their tests belong to tests. When the project itself has a folder for each feature, such as
 * tests/login and tests/cart, `foldersDir` is the one above them, for a new folder next to those.
 */
function testHome(projectDir: string, language: ProjectConfig['language'], dirs: string[]): { testsDir: string, foldersDir?: string } {
  const above = new Map<string, string>();
  try {
    for (const { folder, files } of JSON.parse(fs.readFileSync(path.join(projectDir, savedCasesFile), 'utf8')).testCases) {
      const end = `/${folderFor(language, folder)}`;
      for (const file of files) {
        const dir = path.posix.dirname(file.path);
        if (end !== '/' && dir.endsWith(end))
          above.set(dir, dir.slice(0, -end.length));
      }
    }
  } catch {
    // No saved test cases, or a file that cannot be read: only the tests themselves count.
  }
  const homes = dirs.map(dir => above.get(dir) ?? dir);
  const testsDir = mostCommon(homes, dir => dir)!;
  const parent = testsDir.includes('/') ? testsDir.slice(0, testsDir.lastIndexOf('/')) : '';
  const features = parent !== '' && new Set(homes).size > 1 && homes.every(dir => dir.startsWith(`${parent}/`));
  return { testsDir, ...(features ? { foldersDir: parent } : {}) };
}

/** A package or namespace without its last parts, one for each folder between the two. */
const packageAbove = (name: string, from: string, to: string) => name.split('.').slice(0, Math.max(0, name.split('.').length - (from.split('/').length - to.split('/').length))).join('.');

/** How the base test gives its driver: a field the tests can read, or a getter. */
function driverOf(source: string): string | null {
  const field = /^\s*(?:(public|protected|private)\s+)?(?:static\s+)?(?:final\s+)?(ThreadLocal\s*<\s*(?:Remote)?WebDriver\s*>|(?:Remote)?WebDriver)\s+(\w+)\s*[;=]/m.exec(source);
  if (field && field[1] !== 'private')
    return field[2].startsWith('ThreadLocal') ? `${field[3]}.get()` : field[3];
  const getter = /(?:public|protected)\s+(?:static\s+)?(?:Remote)?WebDriver\s+(\w+)\s*\(\s*\)/.exec(source);
  return getter ? `${getter[1]}()` : null;
}

/**
 * Reads how a Selenium Java project that this tool did not create is laid out: where its tests
 * and page objects are, which class the tests extend and how it gives the driver, and the test
 * runner. Null when it has no Java tests to learn from.
 */
export function readOwnJavaLayout(projectDir: string): OwnJavaLayout | null {
  const files = javaFiles(projectDir);
  const tests = files.filter(f => f.isTest);
  if (!tests.length)
    return null;
  const home = testHome(projectDir, 'java', tests.map(t => t.dir));
  const sample = tests.find(t => t.dir === home.testsDir) ?? tests.find(t => t.dir.startsWith(`${home.testsDir}/`))!;
  const testsPackage = packageAbove(sample.pkg, sample.dir, home.testsDir);
  const byName = new Map(files.map(f => [f.name, f]));

  // The base test: the class that most tests extend, if it is in the project and gives a driver.
  let base: OwnJavaLayout['base'] = null;
  const parent = mostCommon(tests.filter(t => t.extendsName && byName.has(t.extendsName)), t => t.extendsName!);
  for (let cls = parent ? byName.get(parent.extendsName!) : undefined, depth = 0; cls && depth < 4; cls = cls.extendsName ? byName.get(cls.extendsName) : undefined, depth++) {
    const driver = driverOf(cls.source);
    if (driver) {
      const top = byName.get(parent!.extendsName!)!;
      base = { name: top.name, package: top.pkg, driver };
      break;
    }
  }

  // Page objects: classes named ...Page that are not tests, else a pages folder next to the tests.
  const pages = files.filter(f => /Page$/.test(f.name) && !f.isTest && f.name !== 'StepsPage');
  const pageHome = mostCommon(pages, f => f.dir);
  const pagesDir = pageHome?.dir ?? home.testsDir.replace(/\/[^/]+$/, '/pages');
  const pagesPackage = pageHome ? pageHome.pkg : testsPackage.replace(/(^|\.)[^.]+$/, '$1pages').replace(/^\./, '');

  // The runner: what the tests import.
  const imports = tests.flatMap(t => t.imports);
  const runner = imports.some(i => i.startsWith('org.testng')) ? 'testng'
    : imports.some(i => i.startsWith('org.junit.jupiter')) ? 'junit5'
    : imports.some(i => i.startsWith('org.junit')) ? 'junit4' : 'testng';

  return { runner, ...home, testsPackage, pagesDir, pagesPackage, base };
}

/** Says in words what was found, for Project home. */
export function describeOwnJavaLayout(layout: OwnJavaLayout): string[] {
  const runner = { testng: 'TestNG', junit5: 'JUnit 5', junit4: 'JUnit 4' }[layout.runner];
  return [
    `Tests go to ${layout.testsDir}${layout.testsPackage ? ` (package ${layout.testsPackage})` : ''}, with ${runner}.`,
    layout.base
      ? `They extend ${layout.base.name} and use its driver (${layout.base.driver}).`
      : 'No base test class with a driver was found, so each test opens Chrome itself.',
    `StepsPage, Elements and Methods go to ${layout.pagesDir}${layout.pagesPackage ? ` (package ${layout.pagesPackage})` : ''}.`,
  ];
}

// ---------- Python ----------

/** How a Selenium Python project of its own is laid out, as read from its files. */
export interface OwnPythonLayout {
  /** The folder of the tests, such as tests. */
  testsDir: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  /** The folder of the page objects, and how the tests import from it, such as pages. */
  pagesDir: string;
  pagesModule: string;
  /**
   * How the tests get the driver: a fixture they take, such as driver; a class that a fixture
   * sets up (usefixtures) or a base class gives self.driver; or nothing, and the test makes one.
   */
  style:
    | { kind: 'fixture', fixture: string }
    | { kind: 'class', decorators: string[], base: { name: string, module: string } | null, driver: string }
    | { kind: 'none' };
}

const pySkipped = new Set(['.git', 'node_modules', '.venv', 'venv', 'env', '__pycache__', 'site-packages', 'build', 'dist', '.tox', '.pytest_cache', '.idea']);

function pythonFiles(projectDir: string): Array<{ path: string, dir: string, name: string, source: string }> {
  const found: Array<{ path: string, dir: string, name: string, source: string }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 10 || found.length >= maxFiles)
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!pySkipped.has(entry.name))
          walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.py')) {
        try {
          if (fs.statSync(full).size > 500_000)
            continue;
          const relative = path.relative(projectDir, full).split(path.sep).join('/');
          found.push({ path: relative, dir: relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '', name: entry.name.slice(0, -3), source: fs.readFileSync(full, 'utf8') });
        } catch {
          // Unreadable: skipped.
        }
      }
    }
  };
  walk(projectDir, 0);
  return found;
}

/** The fixtures of conftest files that give a driver: their name, and the attribute they set on a class, if any. */
function driverFixtures(conftests: string[]): Array<{ name: string, classAttribute: string | null }> {
  const fixtures: Array<{ name: string, classAttribute: string | null }> = [];
  for (const source of conftests) {
    for (const match of source.matchAll(/^@pytest\.fixture[^\n]*\n(?:@[^\n]*\n)*def (\w+)\([^)]*\)[^\n]*:\n((?:[ \t]+[^\n]*\n|\s*\n)*)/gm)) {
      const body = match[2];
      if (!/webdriver\.|WebDriver|driver/i.test(body))
        continue;
      fixtures.push({ name: match[1], classAttribute: /request\.cls\.(\w+)\s*=/.exec(body)?.[1] ?? null });
    }
  }
  return fixtures;
}

/**
 * Reads how a Selenium Python project that this tool did not create is laid out: where its
 * tests and page objects are, and how the tests get the driver. Null without pytest tests.
 */
export function readOwnPythonLayout(projectDir: string): OwnPythonLayout | null {
  const files = pythonFiles(projectDir);
  const tests = files.filter(f => /^(test_\w+|\w+_test)$/.test(f.name) && /^\s*def test_\w+/m.test(f.source));
  if (!tests.length)
    return null;
  const home = testHome(projectDir, 'python', tests.map(t => t.dir));
  const { testsDir } = home;

  // Page objects: files named ..._page or ...page, else a pages folder next to the tests.
  const pageFiles = files.filter(f => /page$/i.test(f.name) && f.name !== 'steps_page' && !tests.includes(f));
  const pagesDir = mostCommon(pageFiles, f => f.dir)?.dir ?? (testsDir.includes('/') ? `${testsDir.slice(0, testsDir.lastIndexOf('/'))}/pages` : 'pages');
  // How the tests import page objects, such as "from pages.login_page import LoginPage".
  const imports = tests.flatMap(t => [...t.source.matchAll(/^from ([\w.]+)\.(\w+) import \w+/gm)])
    .filter(m => pageFiles.some(p => p.name === m[2])).map(m => m[1]);
  const pagesModule = mostCommon(imports, m => m) ?? pagesDir.replace(/^src\//, '').replace(/\//g, '.');

  const fixtures = driverFixtures(files.filter(f => f.name === 'conftest').map(f => f.source));
  // Tests that take the driver fixture.
  const taken = tests.flatMap(t => [...t.source.matchAll(/^\s*def test_\w+\(([^)]*)\)/gm)].flatMap(m => m[1].split(',').map(p => p.split(':')[0].trim())))
    .filter(p => fixtures.some(f => f.name === p && !f.classAttribute));
  const usedFixture = mostCommon(taken, p => p);
  // Test classes: their decorators and base class, and the attribute that holds the driver.
  const classes = tests.flatMap(t => [...t.source.matchAll(/((?:^@[^\n]+\n)*)^class (Test\w*)(?:\((\w+)\))?:/gm)].map(m => ({ file: t, decorators: m[1].trim().split('\n').filter(Boolean), base: m[3] ?? null })));
  const driverAttribute = mostCommon(tests.flatMap(t => [...t.source.matchAll(/self\.(\w*driver\w*)\b/gi)].map(m => m[1])), a => a);

  let style: OwnPythonLayout['style'] = { kind: 'none' };
  if (usedFixture && (!classes.length || taken.length >= classes.length)) {
    style = { kind: 'fixture', fixture: usedFixture };
  } else if (classes.length && driverAttribute) {
    const common = mostCommon(classes, c => `${c.decorators.join('\n')}|${c.base ?? ''}`)!;
    let base: { name: string, module: string } | null = null;
    if (common.base && common.base !== 'object') {
      // Where the base class comes from, as the test file imports it.
      const from = new RegExp(`^from ([\\w.]+) import [^\\n]*\\b${common.base}\\b`, 'm').exec(common.file.source)?.[1];
      if (from)
        base = { name: common.base, module: from };
    }
    style = { kind: 'class', decorators: common.decorators.filter(d => /^@pytest\.mark\.usefixtures\(/.test(d)), base, driver: `self.${driverAttribute}` };
    if (!style.decorators.length && !style.base)
      style = { kind: 'none' };
  } else if (fixtures.length === 1 && !fixtures[0].classAttribute) {
    style = { kind: 'fixture', fixture: fixtures[0].name };
  }
  return { ...home, pagesDir, pagesModule, style };
}

/** Says in words what was found in a Python project, for Project home. */
export function describeOwnPythonLayout(layout: OwnPythonLayout): string[] {
  const style = layout.style;
  return [
    `Tests go to ${layout.testsDir || 'the project folder'}, with pytest.`,
    style.kind === 'fixture' ? `They take your ${style.fixture} fixture as the driver.`
      : style.kind === 'class' ? `They are classes${style.base ? ` that extend ${style.base.name}` : ''}${style.decorators.length ? ` with ${style.decorators.join(' ')}` : ''}, and use ${style.driver}.`
      : 'No driver fixture or test class was found, so each test opens Chrome itself.',
    `StepsPage, elements and methods go to ${layout.pagesDir} (from ${layout.pagesModule} import ...).`,
  ];
}

// ---------- Any language: the source files of a project ----------

interface SourceFile { path: string, dir: string, name: string, source: string }

const otherSkipped = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', 'build', 'out', 'coverage', 'vendor', '.bundle', 'TestResults', 'playwright-report', 'test-results', 'allure-results', '.idea', '.vs', '.vscode']);

/** The files of a project with these extensions, such as .cs, without build and package folders. */
function sourceFiles(projectDir: string, extensions: string[]): SourceFile[] {
  const found: SourceFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 10 || found.length >= maxFiles)
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!otherSkipped.has(entry.name) && !entry.name.startsWith('.'))
          walk(full, depth + 1);
        continue;
      }
      const ext = extensions.find(e => entry.name.endsWith(e) && !entry.name.endsWith(`.d${e}`));
      if (!entry.isFile() || !ext)
        continue;
      try {
        if (fs.statSync(full).size > 500_000)
          continue;
        const relative = path.relative(projectDir, full).split(path.sep).join('/');
        found.push({ path: relative, dir: relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '', name: entry.name.slice(0, -ext.length), source: fs.readFileSync(full, 'utf8') });
      } catch {
        // Unreadable: skipped.
      }
    }
  };
  walk(projectDir, 0);
  return found;
}

/** A folder next to another, such as Pages next to Tests. */
const sibling = (dir: string, name: string) => dir.includes('/') ? `${dir.slice(0, dir.lastIndexOf('/'))}/${name}` : name;

// ---------- C# ----------

/** How a Selenium C# project of its own is laid out, as read from its files. */
export interface OwnCsharpLayout {
  testsDir: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  testsNamespace: string;
  pagesDir: string;
  pagesNamespace: string;
  runner: 'nunit' | 'xunit' | 'mstest';
  /** What the test classes look like: their attributes, base class and constructor. Null base: each test opens Chrome itself. */
  base: { name: string, namespace: string, driver: string } | null;
  attributes: string[];
  /** A constructor, as the tests have one: its parameters and what it gives the base class. */
  ctor: { params: string, baseArgs: string, primary: boolean } | null;
}

const namespaceOf = (source: string) => /^\s*namespace\s+([\w.]+)/m.exec(source)?.[1] ?? '';

/** Reads a Selenium C# project that this tool did not create. Null without NUnit, xUnit or MSTest tests. */
export function readOwnCsharpLayout(projectDir: string): OwnCsharpLayout | null {
  const files = sourceFiles(projectDir, ['.cs']);
  const tests = files.filter(f => /\[\s*(Test|TestCase|Fact|Theory|TestMethod)\b/.test(f.source) && /\bclass\s+\w+/.test(f.source));
  if (!tests.length)
    return null;
  const usings = tests.map(t => t.source).join('\n');
  const runner = /using\s+Xunit\s*;/.test(usings) ? 'xunit' : /using\s+Microsoft\.VisualStudio\.TestTools\.UnitTesting\s*;/.test(usings) ? 'mstest' : 'nunit';
  const home = testHome(projectDir, 'csharp', tests.map(t => t.dir));
  const { testsDir } = home;
  // All tests in folders below: the namespace is that of one of them, without its folders.
  const here = tests.some(t => t.dir === testsDir) ? testsDir : tests.find(t => t.dir.startsWith(`${testsDir}/`))!.dir;
  const namespaced = mostCommon(tests.filter(t => t.dir === here), t => namespaceOf(t.source));
  const testsNamespace = namespaced ? packageAbove(namespaceOf(namespaced.source), here, testsDir) : '';

  // The test classes: their attributes, base class and constructor.
  const classes = tests.flatMap(t => [...t.source.matchAll(/((?:^[ \t]*\[[^\n]*\][ \t]*\r?\n)*)^[ \t]*(?:public\s+|internal\s+)?(?:sealed\s+|partial\s+)*class\s+(\w+)(?:\s*\(([^)]*)\))?(?:\s*:\s*([\w.]+)(?:\s*\(([^)]*)\))?)?/gm)]
    .filter(m => /\[\s*(Test|TestCase|Fact|Theory|TestMethod)\b/.test(t.source.slice(m.index)))
    .map(m => ({ file: t, attributes: m[1].split(/\r?\n/).map(a => a.trim()).filter(Boolean), name: m[2], primary: m[3] ?? null, base: m[4] && !/^I[A-Z]/.test(m[4]) ? m[4] : null, baseArgs: m[5] ?? null })));
  const common = mostCommon(classes, c => c.base ?? '');
  let base: OwnCsharpLayout['base'] = null;
  let ctor: OwnCsharpLayout['ctor'] = null;
  if (common?.base) {
    const baseName = common.base.split('.').at(-1)!;
    const baseFile = files.find(f => new RegExp(`\\bclass\\s+${baseName}\\b`).test(f.source));
    // The driver of the base class: a field or property of type IWebDriver that tests can use.
    const driver = baseFile ? /(?:protected|public|internal)\s+(?:static\s+)?(?:readonly\s+)?(?:IWebDriver|WebDriver|RemoteWebDriver|ChromeDriver)\??\s+(\w+)/.exec(baseFile.source)?.[1] : null;
    if (baseFile && driver) {
      base = { name: baseName, namespace: namespaceOf(baseFile.source), driver };
      if (common.primary !== null)
        ctor = { params: common.primary, baseArgs: common.baseArgs ?? '', primary: true };
      else {
        const explicit = new RegExp(`public\\s+${common.name}\\s*\\(([^)]*)\\)\\s*:\\s*base\\s*\\(([^)]*)\\)\\s*\\{\\s*\\}`).exec(common.file.source);
        if (explicit)
          ctor = { params: explicit[1].trim(), baseArgs: explicit[2].trim(), primary: false };
      }
    }
  }
  // Attributes of the test classes that set them up, such as [TestFixture], [Parallelizable] or [Collection("Browser")].
  // Not their categories: those are the suites of these tests, and a new test has its own.
  const attributes = (base ? (common?.attributes ?? []) : (common?.attributes ?? []).filter(a => /^\[\s*(TestFixture|TestClass|Parallelizable|Collection)\b/.test(a) && !/TestFixtureSource/.test(a)))
    .filter(a => !/^\[\s*(Category|TestCategory|Trait)\b/.test(a));

  const pageFiles = files.filter(f => /Page$/.test(f.name) && f.name !== 'StepsPage' && !tests.includes(f) && /\bclass\s+\w*Page\b/.test(f.source));
  const pages = mostCommon(pageFiles, f => f.dir);
  const root = testsNamespace.split('.')[0] || 'Tests';
  return {
    ...home, testsNamespace: testsNamespace || root,
    pagesDir: pages?.dir ?? sibling(testsDir, 'Pages'),
    pagesNamespace: pages ? namespaceOf(pages.source) || root : `${root}.Pages`,
    runner, base, attributes, ctor,
  };
}

export function describeOwnCsharpLayout(layout: OwnCsharpLayout): string[] {
  return [
    `Tests go to ${layout.testsDir || 'the project folder'} (namespace ${layout.testsNamespace}), with ${{ nunit: 'NUnit', xunit: 'xUnit', mstest: 'MSTest' }[layout.runner]}.`,
    layout.base ? `They extend ${layout.base.name} and use its ${layout.base.driver}.` : 'No base class with a driver was found, so each test opens Chrome itself.',
    `StepsPage, Elements and Methods go to ${layout.pagesDir} (namespace ${layout.pagesNamespace}).`,
  ];
}

// ---------- JavaScript and TypeScript ----------

/** How a Selenium JavaScript or TypeScript project of its own is laid out. */
export interface OwnNodeLayout {
  testsDir: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  pagesDir: string;
  /** The end of test file names, such as .spec.js or .test.ts. */
  suffix: string;
  /** ES modules (import) or CommonJS (require), and whether relative imports end with .js. */
  esm: boolean;
  jsExtension: boolean;
  /** A function of the project that makes a driver, and the module it comes from, relative to the project. Null: the test makes one. */
  driver: { name: string, module: string } | null;
}

/** Reads a Selenium JavaScript or TypeScript project that this tool did not create. Null without describe/it tests. */
export function readOwnNodeLayout(projectDir: string, language: 'javascript' | 'typescript'): OwnNodeLayout | null {
  const ext = language === 'typescript' ? '.ts' : '.js';
  const files = sourceFiles(projectDir, language === 'typescript' ? ['.ts'] : ['.js', '.mjs', '.cjs']);
  const tests = files.filter(f => /\.(spec|test)$/.test(f.name) && /\b(it|test)\s*\(/.test(f.source) && /selenium-webdriver|driver/i.test(f.source));
  if (!tests.length)
    return null;
  const home = testHome(projectDir, language, tests.map(t => t.dir));
  const { testsDir } = home;
  const suffix = `.${mostCommon(tests, t => t.name.endsWith('.test') ? 'test' : 'spec')!.name.endsWith('.test') ? 'test' : 'spec'}${ext}`;
  let packageType = '';
  try {
    packageType = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')).type ?? '';
  } catch {}
  const sources = tests.map(t => t.source).join('\n');
  const esm = language === 'typescript' || packageType === 'module' || /^\s*import\s.+from\s+['"]/m.test(sources);
  const jsExtension = /from\s+['"]\.{1,2}\/[^'"]+\.js['"]/.test(sources);
  const pageFiles = files.filter(f => /Page$/i.test(f.name) && f.name !== 'StepsPage' && !tests.includes(f));
  const pagesDir = mostCommon(pageFiles, f => f.dir)?.dir ?? sibling(testsDir, 'pages');
  // A driver helper that the tests call with no arguments, such as const driver = await createDriver().
  let driver: OwnNodeLayout['driver'] = null;
  for (const test of tests) {
    for (const m of test.source.matchAll(/(?:import\s*\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]|const\s*\{([^}]*)\}\s*=\s*require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\))/g)) {
      const names = (m[1] ?? m[3]).split(',').map(n => n.trim().split(/\s+as\s+|\s*:\s*/).at(-1)!).filter(Boolean);
      const spec = m[2] ?? m[4];
      const name = names.find(n => /driver/i.test(n) && new RegExp(`await\\s+${n}\\s*\\(\\s*\\)`).test(test.source));
      if (name) {
        const resolved = path.posix.normalize(path.posix.join(test.dir, spec)).replace(/\.(js|ts|mjs|cjs)$/, '');
        driver = { name, module: resolved };
        break;
      }
    }
    if (driver)
      break;
  }
  return { ...home, pagesDir, suffix, esm, jsExtension, driver };
}

export function describeOwnNodeLayout(layout: OwnNodeLayout): string[] {
  return [
    `Tests go to ${layout.testsDir || 'the project folder'} as *${layout.suffix}, with describe and it (Mocha or Jest)${layout.suffix.endsWith('.ts') ? '' : `, as ${layout.esm ? 'ES modules' : 'CommonJS modules'}`}.`,
    layout.driver ? `They get the driver from your ${layout.driver.name}() in ${layout.driver.module}.` : 'No driver helper was found, so each test opens Chrome itself.',
    `StepsPage, Elements and Methods go to ${layout.pagesDir}.`,
  ];
}

// ---------- Ruby ----------

/** How a Selenium Ruby project of its own (RSpec) is laid out. */
export interface OwnRubyLayout {
  specDir: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  pagesDir: string;
  /** How the specs reach the driver: a let(:name) or an @variable set by the project; null: the spec makes one. */
  driver: string | null;
  /** require lines the specs share, such as require 'spec_helper'. */
  requires: string[];
}

/** Reads a Selenium Ruby project that this tool did not create. Null without RSpec specs. */
export function readOwnRubyLayout(projectDir: string): OwnRubyLayout | null {
  const files = sourceFiles(projectDir, ['.rb']);
  const specs = files.filter(f => /_spec$/.test(f.name) && /\b(describe|it)\b/.test(f.source));
  if (!specs.length)
    return null;
  const { testsDir: specDir, foldersDir } = testHome(projectDir, 'ruby', specs.map(s => s.dir));
  // The driver: @driver or a let(:driver) that spec_helper or a support file sets up, so a new spec has it too.
  const shared = files.filter(f => !specs.includes(f)).map(f => f.source).join('\n');
  const ivar = mostCommon(specs.flatMap(s => [...s.source.matchAll(/@(\w*driver\w*)\b/gi)].map(m => m[1])), n => n);
  const letName = mostCommon([...shared.matchAll(/\blet!?\(:(\w*driver\w*)\)/gi)].map(m => m[1]), n => n);
  const driver = ivar && new RegExp(`@${ivar}\\s*=`).test(shared) ? `@${ivar}` : letName ?? null;
  const requires = [...new Set(specs.flatMap(s => [...s.source.matchAll(/^require\s+['"](spec_helper|rails_helper)['"]/gm)].map(m => `require '${m[1]}'`)))];
  const pageFiles = files.filter(f => /_page$/.test(f.name) && f.name !== 'steps_page' && !specs.includes(f));
  const pagesDir = mostCommon(pageFiles, f => f.dir)?.dir ?? sibling(specDir, 'pages');
  return { specDir, ...(foldersDir ? { foldersDir } : {}), pagesDir, driver, requires };
}

export function describeOwnRubyLayout(layout: OwnRubyLayout): string[] {
  return [
    `Specs go to ${layout.specDir || 'the project folder'}, with RSpec${layout.requires.length ? ` (${layout.requires.join(', ')})` : ''}.`,
    layout.driver ? `They use your ${layout.driver} as the driver.` : 'No driver was found in the specs, so each spec opens Chrome itself.',
    `steps_page.rb, elements.rb and methods.rb go to ${layout.pagesDir}.`,
  ];
}

// ---------- Playwright for JavaScript and TypeScript ----------

/** How a Playwright Test project of its own is laid out: from playwright.config and its tests. */
export interface OwnPlaywrightNodeLayout {
  testsDir: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  pagesDir: string;
  /** Such as .spec.ts. */
  suffix: string;
  esm: boolean;
  jsExtension: boolean;
  /** The project's own test with its fixtures, such as import { test } from '../fixtures', relative to the project; and whether expect comes from there too. */
  fixture: { module: string, expect: boolean } | null;
}

/** Reads a Playwright Test project that this tool did not create. Null without a playwright.config and tests. */
export function readOwnPlaywrightNodeLayout(projectDir: string, language: 'javascript' | 'typescript'): OwnPlaywrightNodeLayout | null {
  const configName = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs'].find(n => fs.existsSync(path.join(projectDir, n)));
  if (!configName)
    return null;
  const config = fs.readFileSync(path.join(projectDir, configName), 'utf8');
  // The folder of the tests; Playwright takes the folder of the config when it is not set.
  const testDir = path.posix.normalize(/\btestDir\s*:\s*['"`]([^'"`]+)['"`]/.exec(config)?.[1] ?? '.').replace(/^\.\/?|\/$/g, '').replace(/^\.$/, '');
  const ext = language === 'typescript' ? '.ts' : '.js';
  const files = sourceFiles(projectDir, language === 'typescript' ? ['.ts'] : ['.js', '.mjs', '.cjs']);
  const inside = (dir: string) => !testDir || dir === testDir || dir.startsWith(`${testDir}/`);
  const tests = files.filter(f => inside(f.dir) && /\.(spec|test)$/.test(f.name) && /\btest\s*(\.\w+\s*)?\(/.test(f.source));
  if (!tests.length)
    return null;
  const home = testHome(projectDir, language, tests.map(t => t.dir));
  const { testsDir } = home;
  const suffix = `.${mostCommon(tests, t => t.name.endsWith('.test') ? 'test' : 'spec')!.name.endsWith('.test') ? 'test' : 'spec'}${ext}`;
  let packageType = '';
  try {
    packageType = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')).type ?? '';
  } catch {}
  const sources = tests.map(t => t.source).join('\n');
  const esm = language === 'typescript' || packageType === 'module' || /^\s*import\s.+from\s+['"]/m.test(sources);
  const jsExtension = /from\s+['"]\.{1,2}\/[^'"]+\.js['"]/.test(sources);
  const pageFiles = files.filter(f => /Page$/i.test(f.name) && f.name !== 'StepsPage' && !tests.includes(f));
  const pagesDir = mostCommon(pageFiles, f => f.dir)?.dir ?? sibling(testsDir, 'pages');
  // The project's test, with its fixtures: the relative module that most tests take test from.
  const fixtures = tests.flatMap(t => [...t.source.matchAll(/(?:import\s*\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]|const\s*\{([^}]*)\}\s*=\s*require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\))/g)]
    .map(m => ({ names: (m[1] ?? m[3]).split(',').map(n => n.trim().split(/\s+as\s+|\s*:\s*/)[0]), spec: m[2] ?? m[4], dir: t.dir }))
    .filter(m => m.names.includes('test'))
    .map(m => ({ module: path.posix.normalize(path.posix.join(m.dir, m.spec)).replace(/\.(js|ts|mjs|cjs)$/, ''), expect: m.names.includes('expect') })));
  const fixture = mostCommon(fixtures, f => f.module);
  return { ...home, pagesDir, suffix, esm, jsExtension, fixture };
}

export function describeOwnPlaywrightNodeLayout(layout: OwnPlaywrightNodeLayout): string[] {
  return [
    `Tests go to ${layout.testsDir || 'the project folder'} as *${layout.suffix}${layout.suffix.endsWith('.ts') ? '' : `, as ${layout.esm ? 'ES modules' : 'CommonJS modules'}`}.`,
    layout.fixture ? `They use your test from ${layout.fixture.module}, with its fixtures.` : 'They use test and expect from @playwright/test.',
    `Elements and Methods go to ${layout.pagesDir}.`,
  ];
}
