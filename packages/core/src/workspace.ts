import fs from 'node:fs';
import path from 'node:path';
import * as layouts from './layout.ts';
import { libraryComment, libraryFileName, missingSupport, ownCsharpTestFiles, ownJavaTestFiles, ownNodeTestFiles, ownPlaywrightCsharpFiles, ownPlaywrightJavaFiles, ownPlaywrightNodeFiles, ownPlaywrightPythonFiles, ownPythonTestFiles, ownRubyTestFiles, testCaseFiles, validateLibrary, validateTestCases, type GeneratedTests, type NamedElement, type TestCase, type TestMethod } from './testcases.ts';
import type { Combo, ProjectConfig } from './types.ts';

/** Folders that hold installed packages, build output or reports: never listed, read or written. */
const skippedDirs = new Set(['.git', 'node_modules', '.venv', 'venv', 'env', '__pycache__', '.pytest_cache', 'target', 'bin', 'obj',
  'test-results', 'playwright-report', 'allure-results', 'allure-report', '.idea', '.vs', '.vscode', 'build', 'dist', '.gradle', '.bundle', 'vendor', 'reports']);
const maxFiles = 2000;
const maxFileSize = 1_000_000;

export class WorkspaceError extends Error {}

/**
 * The full path of a file inside a project. Refuses anything outside the project,
 * also through a link, and anything in a skipped folder such as .git or node_modules.
 */
export function projectFile(projectDir: string, relative: string): string {
  if (typeof relative !== 'string' || !relative.trim() || relative.length > 500)
    throw new WorkspaceError('Choose a file.');
  if (path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative) || relative.includes('\0'))
    throw new WorkspaceError('Use a path inside the project.');
  const parts = relative.split(/[\\/]+/).filter(Boolean);
  if (parts.some(part => part === '..' || part === '.' ))
    throw new WorkspaceError('Use a path inside the project.');
  if (parts.slice(0, -1).some(part => skippedDirs.has(part)) || parts[0] === '.git')
    throw new WorkspaceError(`Files in ${parts.find(p => skippedDirs.has(p))} cannot be opened here.`);
  if (/[<>:"|?*]/.test(relative))
    throw new WorkspaceError('The file name has characters that are not allowed: < > : " | ? *');
  const root = fs.realpathSync(projectDir);
  const full = path.join(root, ...parts);
  // Follow links in the part of the path that exists: it must still be inside the project.
  let existing = full;
  while (!fs.existsSync(existing))
    existing = path.dirname(existing);
  const real = fs.realpathSync(existing);
  if (real !== root && !real.startsWith(root + path.sep))
    throw new WorkspaceError('Use a path inside the project.');
  return full;
}

export interface ProjectFileInfo {
  path: string;
  size: number;
}

/** The files of a project, sorted by folder, without installed packages and reports. */
export function listProjectFiles(projectDir: string): { files: ProjectFileInfo[], truncated: boolean } {
  const root = fs.realpathSync(projectDir);
  const files: ProjectFileInfo[] = [];
  let truncated = false;
  const walk = (dir: string, prefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name))
          walk(path.join(dir, entry.name), relative);
      } else if (entry.isFile()) {
        files.push({ path: relative, size: fs.statSync(path.join(dir, entry.name)).size });
      }
    }
  };
  walk(root, '');
  return { files, truncated };
}

export function readProjectFile(projectDir: string, relative: string): string {
  const file = projectFile(projectDir, relative);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    throw new WorkspaceError(`${relative} does not exist.`);
  if (fs.statSync(file).size > maxFileSize)
    throw new WorkspaceError(`${relative} is larger than 1 MB, so it cannot be opened here.`);
  const bytes = fs.readFileSync(file);
  if (bytes.includes(0))
    throw new WorkspaceError(`${relative} is not a text file.`);
  return bytes.toString('utf8');
}

/** Saves a text file. A new file needs `create`, so that a typo does not make a stray file. */
export function writeProjectFile(projectDir: string, relative: string, content: string, create = false): void {
  if (typeof content !== 'string')
    throw new WorkspaceError('The file content must be text.');
  if (Buffer.byteLength(content) > maxFileSize)
    throw new WorkspaceError('The file is larger than 1 MB.');
  const file = projectFile(projectDir, relative);
  const exists = fs.existsSync(file);
  if (exists && !fs.statSync(file).isFile())
    throw new WorkspaceError(`${relative} is a folder.`);
  if (!exists && !create)
    throw new WorkspaceError(`${relative} does not exist.`);
  if (exists && create)
    throw new WorkspaceError(`${relative} already exists.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export interface AddedTestCases {
  /** Files that are new, or that were merged, such as the keyword-driven locators.json. */
  files: Array<{ path: string, content: string, merged: boolean }>;
  notes: string[];
}

/**
 * Writes test cases into a project on disk as test files in its language and design pattern.
 * Existing files are kept: new files get a free name, and shared files are merged.
 * With `dryRun`, nothing is written.
 */

/** The named elements and methods saved in a project, or none. */
export function readLibrary(projectDir: string): { elements: NamedElement[], methods: TestMethod[], errors: string[] } {
  const file = projectFile(projectDir, libraryFileName);
  if (!fs.existsSync(file))
    return { elements: [], methods: [], errors: [] };
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { elements: [], methods: [], errors: [`${libraryFileName} is not valid JSON. Fix it in the editor, or delete it to start again.`] };
  }
  const lib = validateLibrary(raw?.elements, raw?.methods);
  return { elements: lib.elements, methods: lib.methods, errors: lib.errors.map(e => `${libraryFileName}: ${e}`) };
}

/** Saves the named elements and methods in the project, in a file people can read and commit. */
export function saveLibrary(projectDir: string, elements: unknown, methods: unknown): void {
  const lib = validateLibrary(elements, methods);
  if (lib.errors.length)
    throw new WorkspaceError(lib.errors.join('\n'));
  const file = projectFile(projectDir, libraryFileName);
  if (!lib.elements.length && !lib.methods.length) {
    if (fs.existsSync(file))
      fs.rmSync(file);
    return;
  }
  fs.writeFileSync(file, JSON.stringify({
    $comment: libraryComment,
    elements: lib.elements,
    methods: lib.methods,
  }, null, 2) + '\n');
}

/** For a project that this tool did not create: where its new tests will go, in words; null for the tool's own projects. */
export function ownLayoutOf(projectDir: string, config: ProjectConfig): string[] | null {
  const existing = (relative: string) => {
    try {
      const file = projectFile(projectDir, relative);
      return fs.existsSync(file) ? '' : null;
    } catch {
      return null;
    }
  };
  const missing = missingSupport(config, existing).length > 0;
  return ownProject(projectDir, config, missing)?.lines ?? (missing ? [] : null);
}

/**
 * A Selenium project that this tool did not create, in a language it can add tests to: what was
 * found, in words, and how to write the tests in its layout. Null when its layout cannot be read.
 */
function ownProject(projectDir: string, config: ProjectConfig, missing: boolean): { lines: string[], write: (config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null) => GeneratedTests } | null {
  type Write<L> = (layout: L, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null) => GeneratedTests;
  type WriteWithCombo<L> = (layout: L, config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null) => GeneratedTests;
  const pick = <L>(layout: L | null, describe: (layout: L) => string[], write: Write<L>) =>
    pickWith(layout, describe, (l, c, _combo, cases, existing) => write(l, c, cases, existing));
  const pickWith = <L>(layout: L | null, describe: (layout: L) => string[], write: WriteWithCombo<L>) =>
    layout ? { lines: describe(layout), write: (c: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null) => write(layout, c, combo, cases, existing) } : null;
  if (config.framework === 'playwright') {
    switch (config.language) {
      // Java and C#: tests that start Playwright themselves, as the project has no BrowserFactory of this tool.
      case 'java': return missing ? pickWith(layouts.readOwnJavaLayout(projectDir), playwrightLines(layouts.describeOwnJavaLayout), ownPlaywrightJavaFiles) : null;
      case 'csharp': return missing ? pickWith(layouts.readOwnCsharpLayout(projectDir), playwrightLines(layouts.describeOwnCsharpLayout), ownPlaywrightCsharpFiles) : null;
      // JavaScript, TypeScript and Python: the tests of this tool run anywhere, so they move only to the project's folders.
      case 'javascript':
      case 'typescript': {
        const layout = layouts.readOwnPlaywrightNodeLayout(projectDir, config.language);
        const moved = layout && (missing || layout.testsDir !== 'tests' || layout.pagesDir !== 'pages' || layout.fixture || (config.language === 'javascript' && layout.esm));
        return moved ? pickWith(layout, layouts.describeOwnPlaywrightNodeLayout, ownPlaywrightNodeFiles) : null;
      }
      case 'python': {
        const layout = layouts.readOwnPythonLayout(projectDir);
        const moved = layout && (layout.testsDir !== 'tests' || layout.pagesModule !== 'pages');
        return moved ? pickWith(layout, l => [`Tests go to ${l.testsDir || 'the project folder'}, with pytest and its page fixture.`, `Elements and methods go to ${l.pagesDir} (from ${l.pagesModule} import ...).`], ownPlaywrightPythonFiles) : null;
      }
      default: return null;
    }
  }
  if (config.framework !== 'selenium' || !missing)
    return null;
  switch (config.language) {
    case 'java': return pick(layouts.readOwnJavaLayout(projectDir), layouts.describeOwnJavaLayout, ownJavaTestFiles);
    case 'python': return pick(layouts.readOwnPythonLayout(projectDir), layouts.describeOwnPythonLayout, ownPythonTestFiles);
    case 'csharp': return pick(layouts.readOwnCsharpLayout(projectDir), layouts.describeOwnCsharpLayout, ownCsharpTestFiles);
    case 'javascript':
    case 'typescript': return pick(layouts.readOwnNodeLayout(projectDir, config.language), layouts.describeOwnNodeLayout, ownNodeTestFiles);
    case 'ruby': return pick(layouts.readOwnRubyLayout(projectDir), layouts.describeOwnRubyLayout, ownRubyTestFiles);
    default: return null;
  }
}

/** The lines of a Selenium layout, for Playwright: where tests and pages go, not how they get a driver. */
const playwrightLines = <L>(describe: (layout: L) => string[]) => (layout: L) =>
  [...describe(layout).filter(line => !/driver/i.test(line)).map(line => line.replace('StepsPage, Elements and Methods', 'Elements and Methods'))];

export function addTestCases(projectDir: string, config: ProjectConfig, combo: Combo, input: unknown, dryRun: boolean, library: { elements?: unknown, methods?: unknown } = {}): AddedTestCases {
  const lib = validateLibrary(library.elements, library.methods);
  const { testCases, errors } = validateTestCases(input, lib.methods);
  errors.unshift(...lib.errors);
  if (errors.length)
    throw new WorkspaceError(errors.join('\n'));
  if (!testCases.length)
    throw new WorkspaceError('Write or import at least one test case.');
  const existing = (relative: string) => {
    try {
      const file = projectFile(projectDir, relative);
      return fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null;
    } catch {
      return null;
    }
  };
  const missing = missingSupport(config, existing);
  // A Selenium project of its own: the tests follow its folders, base class or driver, and runner.
  const own = ownProject(projectDir, config, missing.length > 0);
  if (own) {
    let generated;
    try {
      generated = own.write({ ...config, elements: lib.elements, methods: lib.methods }, combo, testCases, existing);
    } catch (error) {
      throw new WorkspaceError((error as Error).message);
    }
    return write(generated, own.lines);
  }
  if (missing.length)
    throw new WorkspaceError(`The generated tests need files that this project does not have: ${missing.join(', ')}. They are in projects that this tool creates. Copy the test steps into your own tests instead, or create a new project with these test cases.`);
  return write(testCaseFiles({ ...config, elements: lib.elements, methods: lib.methods }, combo, testCases, existing), []);

  function write(generated: { files: Array<{ path: string, content: string }>, notes: string[] }, layout: string[]): AddedTestCases {
    const files = generated.files.map(f => ({ ...f, merged: existing(f.path) !== null }));
    if (!dryRun) {
      for (const f of files) {
        const full = projectFile(projectDir, f.path);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, f.content);
      }
    }
    return { files, notes: [...layout, ...generated.notes] };
  }
}
