import fs from 'node:fs';
import path from 'node:path';
import type { OwnJavaLayout } from './testcases.ts';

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
  const testHome = mostCommon(tests, f => f.dir)!;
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
  const pagesDir = pageHome?.dir ?? testHome.dir.replace(/\/[^/]+$/, '/pages');
  const pagesPackage = pageHome ? pageHome.pkg : testHome.pkg.replace(/(^|\.)[^.]+$/, '$1pages').replace(/^\./, '');

  // The runner: what the tests import.
  const imports = tests.flatMap(t => t.imports);
  const runner = imports.some(i => i.startsWith('org.testng')) ? 'testng'
    : imports.some(i => i.startsWith('org.junit.jupiter')) ? 'junit5'
    : imports.some(i => i.startsWith('org.junit')) ? 'junit4' : 'testng';

  return { runner, testsDir: testHome.dir, testsPackage: testHome.pkg, pagesDir, pagesPackage, base };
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
  const testsDir = mostCommon(tests, f => f.dir)!.dir;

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
  return { testsDir, pagesDir, pagesModule, style };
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
