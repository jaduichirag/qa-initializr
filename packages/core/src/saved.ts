import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inFolder, readFolder } from './suites.ts';
import { expandData, libraryPart, parseCsv, slugOf, validateLibrary, validateTestCases, type GeneratedTests, type ProjectLibrary, type TestCase } from './testcases.ts';
import type { PlannedFile } from './types.ts';

/**
 * The test cases of a project as they were written in the page, so that they can be changed there.
 * Each has its own file, so that people who add or change different ones do not get git conflicts.
 */
export const savedCasesDir = 'qa-testcases';
/** Where versions before 0.7 kept them all. It is read, and split up at the next change. */
export const oldCasesFile = 'qa-testcases.json';
const maxCaseSize = 5_000_000;
const repository = 'object-repository/locators.json';
const comment = 'A test case of qa-initializr, and the test files made from it. Change it in Project home. Commit this file, so that your team can change it too.';

/** A file made from a test case, with a hash of its content, to see whether it was changed by hand. */
export interface SavedFile {
  path: string;
  hash: string;
}

export interface SavedCase extends TestCase {
  files: SavedFile[];
  /**
   * A hash of the named elements and methods that it used when its files were written. When they are
   * different now, its files are from before that change. Not there when it uses none.
   */
  library?: string;
  /** The file that it was read from. */
  source?: string;
}

export type Writer = (cases: TestCase[], existing: (path: string) => string | null) => GeneratedTests;

/** Git can change the line ends of a file, which is not a change by hand. */
export const hashOf = (content: string) => createHash('sha256').update(content.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);

/** Files that all test cases share: they do not belong to one of them. */
export function isShared(file: string): boolean {
  const name = file.slice(file.lastIndexOf('/') + 1);
  return /^(Elements|Methods|StepsPage|steps_page|elements|methods|common\.steps|screenshots|Screenshots)\.(ts|js|mjs|cjs|mts|cts|py|java|cs|rb)$/.test(name)
    || file === repository || name === '__init__.py' || file === 'pytest.ini';
}

/**
 * Which files each test case makes. The writers take all test cases at once, so this writes them
 * one after the other, in the same order, and each gets the same file names.
 */
export function filesByCase(write: Writer, cases: TestCase[], existing: (path: string) => string | null): string[][] {
  const made = new Map<string, string>();
  const seen = (file: string) => made.get(file.toLowerCase()) ?? existing(file);
  return cases.map(testCase => {
    const { files } = write([testCase], seen);
    for (const file of files)
      made.set(file.path.toLowerCase(), file.content);
    return files.map(f => f.path).filter(f => !isShared(f));
  });
}

export function libraryHash(testCase: TestCase, library: ProjectLibrary): { library?: string } {
  const { text } = libraryPart(testCase, library);
  return text ? { library: hashOf(text) } : {};
}

export function toSaved(cases: TestCase[], paths: string[][], files: PlannedFile[], library: ProjectLibrary): SavedCase[] {
  const content = new Map(files.map(f => [f.path.toLowerCase(), f.content]));
  return cases.map((testCase, i) => ({
    ...testCase,
    ...libraryHash(testCase, library),
    files: paths[i].filter(p => content.has(p.toLowerCase())).map(p => ({ path: p, hash: hashOf(content.get(p.toLowerCase())!) })),
  }));
}

/** The content of the file of one test case. */
export function caseContent({ source: _source, files, title, folder, tags, ...rest }: SavedCase): string {
  return JSON.stringify({ $comment: comment, title, ...(folder ? { folder } : {}), ...(tags?.length ? { tags } : {}), ...rest, files }, null, 2) + '\n';
}

/** A free file name for a test case: its folder and its title, such as qa-testcases/checkout/pay-by-card.json. */
export function casePath(testCase: TestCase, taken: (path: string) => boolean): string {
  const base = inFolder(savedCasesDir, readFolder(testCase.folder, '', []), slugOf(testCase.title));
  let path = `${base}.json`;
  for (let n = 2; taken(path); n++)
    path = `${base}-${n}.json`;
  return path;
}

/** The files of new test cases, each with its own. */
export function caseFiles(cases: SavedCase[], exists: (path: string) => boolean): PlannedFile[] {
  const made = new Set<string>();
  return cases.map(testCase => {
    const path = casePath(testCase, p => made.has(p) || exists(p));
    made.add(path);
    return { path, content: caseContent(testCase) };
  });
}

/** A saved test case as it is in its file, not checked yet. `raw` is undefined when the file is not valid JSON. */
interface RawCase {
  source: string;
  raw: any;
  conflict: boolean;
}

/** Reads the files of the saved test cases, and the one file that older versions kept them all in. */
export function readRawCases(projectDir: string): RawCase[] {
  const found: RawCase[] = [];
  const read = (source: string): RawCase | null => {
    const full = path.join(projectDir, source);
    try {
      // Not through a link, which could lead out of the project.
      const stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size > maxCaseSize)
        return null;
    } catch {
      return null;
    }
    const text = fs.readFileSync(full, 'utf8');
    try {
      return { source, raw: JSON.parse(text), conflict: false };
    } catch {
      return { source, raw: undefined, conflict: /^<{7} /m.test(text) };
    }
  };
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      if (!fs.lstatSync(path.join(projectDir, dir)).isDirectory())
        return;
      entries = fs.readdirSync(path.join(projectDir, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && depth < 5)
        walk(`${dir}/${entry.name}`, depth + 1);
      else if (entry.isFile() && entry.name.endsWith('.json')) {
        const one = read(`${dir}/${entry.name}`);
        if (one)
          found.push(one);
      }
    }
  };
  walk(savedCasesDir, 0);
  const old = read(oldCasesFile);
  if (old)
    found.push(...(old.raw === undefined ? [old] : (Array.isArray(old.raw?.testCases) ? old.raw.testCases : []).map((raw: any) => ({ ...old, raw }))));
  return found;
}

/**
 * The saved test cases of a project, by folder and title. A file that cannot be read is an error
 * of its own, and the others still work. Methods are needed to check the steps that call them.
 */
export function readSavedCases(projectDir: string, methods: unknown, elements: unknown): { cases: SavedCase[], errors: string[] } {
  const lib = validateLibrary(elements, methods);
  const cases: SavedCase[] = [];
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const { source, raw: entry, conflict } of readRawCases(projectDir)) {
    if (entry === undefined) {
      errors.push(conflict ? `${source} has a git merge conflict. Solve it in the editor, then open the project again.`
        : `${source} is not valid JSON. Fix it in the editor, or delete it.`);
      continue;
    }
    const files = (Array.isArray(entry?.files) ? entry.files : [])
      .filter((f: any) => typeof f?.path === 'string' && typeof f?.hash === 'string')
      .map((f: any) => ({ path: f.path, hash: f.hash }));
    const checked = validateTestCases([entry], lib.methods);
    // A step can call a method that is gone by now. The test case still opens, to fix it there.
    const testCase = checked.testCases[0] ?? (typeof entry?.title === 'string' && Array.isArray(entry?.steps) ? { title: entry.title, steps: entry.steps, ...(entry.data ? { data: entry.data } : {}), ...(Array.isArray(entry.tags) ? { tags: entry.tags } : {}), ...(typeof entry.folder === 'string' ? { folder: entry.folder } : {}) } : null);
    if (!testCase || !files.length) {
      errors.push(`${source}: a test case could not be read.`);
      continue;
    }
    const id = files[0].path.toLowerCase();
    const other = seen.get(id);
    if (other === undefined) {
      seen.set(id, source);
      cases.push({ ...testCase, ...(typeof entry.library === 'string' ? { library: entry.library } : {}), files, source });
    } else if (source !== oldCasesFile || other === oldCasesFile) {
      errors.push(`${source} and ${other} are for the same test, ${files[0].path}. Delete one of them.`);
    }
    // Else the test case was moved to its own file already, which is the one that counts.
  }
  const key = (c: SavedCase) => c.folder ?? '';
  cases.sort((a, b) => key(a).localeCompare(key(b)) || a.title.localeCompare(b.title, undefined, { numeric: true }) 
    || a.files[0].path.length - b.files[0].path.length || (a.files[0].path < b.files[0].path ? -1 : 1));
  return { cases, errors };
}

export interface SavedChange {
  /** Files to write, with "merged" for those that were there. */
  files: Array<PlannedFile & { merged: boolean }>;
  removed: string[];
  /** Files of the test case that were changed by hand, so this would undo those changes. */
  changedByHand: string[];
  notes: string[];
  /** The test case as it is saved now, or null when it was removed. */
  saved: SavedCase | null;
}

/** The files of a test case that are not as the tool wrote them. A file that is gone is not one. */
export function changedFiles(entry: { files: SavedFile[] }, existing: (path: string) => string | null): string[] {
  return entry.files.filter(f => {
    const content = existing(f.path);
    return content !== null && hashOf(content) !== f.hash;
  }).map(f => f.path);
}

/** Rows that were added by hand to the data of a test case stay: only its own first row is written again. */
function keepRows(current: string, savedHash: string, next: string): string | null {
  try {
    const rows = JSON.parse(current);
    const [own] = JSON.parse(next);
    if (!Array.isArray(rows) || rows.length < 2 || hashOf(JSON.stringify([rows[0]], null, 2) + '\n') !== savedHash)
      return null;
    const keys = Object.keys(own);
    return JSON.stringify([own, ...rows.slice(1).map((row: any) => Object.fromEntries(keys.map(k => [k, k in row ? row[k] : own[k]])))], null, 2) + '\n';
  } catch {
    return null;
  }
}

/**
 * locators.json without the locators that only this test case uses, for keyword-driven projects.
 * Their names start with the test case's, such as log-in.username. Null when there is nothing to do.
 */
function withoutOldLocators(old: SavedCase, write: Writer, hidden: (path: string) => string | null, existing: (path: string) => string | null, otherTables: () => string):
    { content: string | null, changedByHand: boolean } {
  const nothing = { content: null, changedByHand: false };
  const current = existing(repository);
  const tables = old.files.filter(f => f.path.endsWith('.csv')).map(f => existing(f.path)).filter(t => t !== null);
  if (current === null || !tables.length)
    return nothing;
  let locators: Record<string, unknown>;
  try {
    locators = JSON.parse(current);
  } catch {
    return nothing;
  }
  const starts = expandData([old]).map(c => `${slugOf(c.title)}.`);
  const names = new Set(tables.flatMap(table => parseCsv(table).flatMap(row => row))
    .filter(cell => cell in locators && starts.some(s => cell.startsWith(s))));
  const others = names.size ? otherTables() : '';
  for (const name of names) {
    if (others.includes(name))
      names.delete(name);
  }
  if (!names.size)
    return nothing;
  // What the tool wrote for them, to see whether somebody changed one by hand.
  const written = write([old], file => file === repository ? '{}' : hidden(file)).files.find(f => f.path === repository);
  const own = new Set(Object.values(JSON.parse(written?.content ?? '{}')).map(v => JSON.stringify(v)));
  const changedByHand = [...names].some(name => !own.has(JSON.stringify(locators[name])));
  return { content: JSON.stringify(Object.fromEntries(Object.entries(locators).filter(([name]) => !names.has(name))), null, 2) + '\n', changedByHand };
}

/**
 * What changes when a saved test case is written again, or removed (`next` is null). Its files get
 * the same names when the title is the same. Nothing is written here. `otherTables` is the text of
 * the other keyword tables of the project, whose locators stay.
 */
export function changeSaved(write: Writer, old: SavedCase, next: TestCase | null, existing: (path: string) => string | null, library: ProjectLibrary, otherTables = () => ''): SavedChange {
  const own = new Set(old.files.map(f => f.path.toLowerCase()));
  let changedByHand = changedFiles(old, existing);
  // As if this test case was never added: its files are not there, and its locators neither.
  const hidden = (file: string) => own.has(file.toLowerCase()) ? null : existing(file);
  const locators = withoutOldLocators(old, write, hidden, existing, otherTables);
  if (locators.changedByHand)
    changedByHand.push(repository);
  const before = (file: string) => file === repository && locators.content !== null ? locators.content : hidden(file);

  if (!next) {
    const files = locators.content !== null && locators.content !== existing(repository)
      ? [{ path: repository, content: locators.content, merged: true }] : [];
    return { files, removed: old.files.map(f => f.path).filter(f => existing(f) !== null), changedByHand, notes: [], saved: null };
  }
  const generated = write([next], before);
  const files = generated.files.map(file => {
    const current = existing(file.path);
    return { ...file, merged: current !== null };
  });
  const saved = toSaved([next], [files.map(f => f.path).filter(f => !isShared(f))], files, library)[0];
  // The data file of a data-driven test: keep the rows that people added.
  const oldData = old.files.filter(f => /(^|\/)test-data\/[^/]+\.json$/.test(f.path));
  const newData = files.filter(f => /(^|\/)test-data\/[^/]+\.json$/.test(f.path));
  oldData.forEach((data, i) => {
    const current = existing(data.path);
    if (!newData[i] || current === null || hashOf(current) === data.hash)
      return;
    const merged = keepRows(current, data.hash, newData[i].content);
    if (merged !== null) {
      newData[i].content = merged;
      changedByHand = changedByHand.filter(f => f !== data.path);
    }
  });
  const kept = new Set(files.map(f => f.path.toLowerCase()));
  return {
    files,
    removed: old.files.map(f => f.path).filter(f => !kept.has(f.toLowerCase()) && existing(f) !== null),
    changedByHand,
    notes: generated.notes,
    saved,
  };
}

