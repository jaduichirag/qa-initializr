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
