import fs from 'node:fs';
import path from 'node:path';
import type { TestResults } from './results.ts';

/** Where in a test a failure happened: the step, from the comment above each generated step. */
export interface FailedStep {
  /** The step as the comment says it, such as "Click Login button on Login page". */
  text: string;
  /** Its number in the test, counting the step comments from the start of the test. */
  number: number;
  /** The file and line of the failure, from the project folder. */
  file: string;
  line: number;
}

/** A file and a line in the output of a run: Java and Python stacks, Node and Ruby traces, .NET "in X.cs:line 5". */
const location = /([\w.\/\\:-]*?[\w-]+\.(?:java|py|ts|js|mjs|cjs|cs|rb))(?::|", line |:line |\()(\d+)/g;
const skipped = new Set(['node_modules', '.git', 'target', 'bin', 'obj', '.venv', 'venv', 'build', 'out']);
/** The line that starts a test or a method: steps before it belong to something else. */
const start = /^\s*(?:@Test|\[Test|\[Fact|def |it\(|test\(|it ['"]|test ['"]|(?:public |private |protected |internal )?(?:static )?(?:async )?(?:void|Task|function)\b)/;
const stepComment = /^\s*(?:\/\/|#)\s*(.+?)\s*$/;
/** Playwright for JavaScript and TypeScript writes each step as test.step('...'). */
const testStep = /^\s*await test\.step\((['"`])((?:\\.|(?!\1).)*)\1/;
/** Comments that are not steps: notes the generator writes, and code that people comment out. */
const notStep = /^(?:TODO|NOTE|Written by|The |This |A |An |Steps? |-+|=+|\w+\(|.*[;{}]$)/;

/** Code that runs the steps of tables and feature files, or that tests share. Its comments are not steps. */
const runsSteps = /(?:^|\/)(?:(?:keywords|steps|step_definitions|pages|support|utils)\/|(?:test_)?(?:keywords?|features?|hybrid)(?:Tests?|[._](?:spec|test))?\.\w+$)/i;

/** Finds files by name in the project, once per run. */
function finder(projectDir: string): (file: string) => string | null {
  let byName: Map<string, string[]> | null = null;
  const index = () => {
    byName = new Map();
    let count = 0;
    const walk = (dir: string, depth: number) => {
      if (depth > 10 || count > 5000)
        return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!skipped.has(entry.name) && !entry.name.startsWith('.'))
            walk(path.join(dir, entry.name), depth + 1);
        } else if (entry.isFile()) {
          count++;
          const list = byName!.get(entry.name) ?? [];
          list.push(path.join(dir, entry.name));
          byName!.set(entry.name, list);
        }
      }
    };
    walk(projectDir, 0);
    return byName;
  };
  return file => {
    const normal = file.replace(/\\/g, '/');
    const name = normal.slice(normal.lastIndexOf('/') + 1);
    const candidates = (byName ?? index()).get(name) ?? [];
    // The one whose path ends like the path in the output, else the only one.
    const tail = normal.replace(/^.*?([^/]+\/[^/]+)$/, '$1');
    return candidates.find(c => c.replace(/\\/g, '/').endsWith(tail)) ?? (candidates.length === 1 ? candidates[0] : null);
  };
}

/** The step that a line names: a step comment or a test.step, or null. */
function stepOn(line: string): string | null {
  const step = testStep.exec(line);
  if (step)
    return step[2].replace(/\\(.)/g, '$1');
  const comment = stepComment.exec(line);
  return comment && !notStep.test(comment[1]) ? comment[1] : null;
}

/** The step of a line in a generated test file: the nearest step comment above it, in the same test. */
export function stepAt(source: string, line: number): { text: string, number: number } | null {
  const lines = source.split(/\r?\n/);
  if (line < 1 || line > lines.length)
    return null;
  let found: string | null = null;
  let top = 0;
  for (let i = line - 1; i >= 0; i--) {
    if (start.test(lines[i])) {
      top = i;
      break;
    }
    found ??= stepOn(lines[i]);
  }
  if (!found)
    return null;
  // Counts the step comments from the start of the test to the step.
  let number = 0;
  for (let i = top; i < line; i++) {
    if (stepOn(lines[i]))
      number++;
  }
  return { text: found, number };
}

/**
 * Adds the failed step to each failure that the output of the run points to a line of a generated
 * test for: the output after the failure's name is searched for the first file and line in the
 * project that is under a step comment.
 */
export function addFailedSteps(projectDir: string, output: string, results: TestResults): TestResults {
  const find = finder(projectDir);
  const sources = new Map<string, string | null>();
  const read = (file: string) => {
    if (!sources.has(file)) {
      try {
        sources.set(file, fs.statSync(file).size < 1_000_000 ? fs.readFileSync(file, 'utf8') : null);
      } catch {
        sources.set(file, null);
      }
    }
    return sources.get(file)!;
  };
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const failures = results.failures.map(failure => {
    // The output after the test's full name, else after the last word of it, such as logInAsAdmin.
    const word = failure.name.split(/[\s.:›#/\\()[\]]+/).filter(w => /^\w{3,}$/.test(w)).at(-1);
    const keys = [failure.name, ...(word ? [word] : [])];
    // A file named in the failure, such as tests/login.spec.ts, is the one to look in first.
    const named = (file: string) => failure.name.replace(/\\/g, '/').includes(file.replace(/\\/g, '/').replace(/^.*\//, ''));
    for (const strict of [true, false]) {
      for (const key of keys) {
        for (let from = text.indexOf(key); from >= 0; from = text.indexOf(key, from + key.length)) {
          for (const match of text.slice(from, from + 6000).matchAll(location)) {
            if (strict && !named(match[1]))
              continue;
            const file = find(match[1]);
            if (file && runsSteps.test(path.relative(projectDir, file).replace(/\\/g, '/')))
              continue;
            const source = file ? read(file) : null;
            if (!file || source === null)
              continue;
            const line = Number(match[2]);
            const step = stepAt(source, line);
            if (step)
              return { ...failure, step: { ...step, file: path.relative(projectDir, file).split(path.sep).join('/'), line } };
          }
        }
      }
    }
    return failure;
  });
  return { ...results, failures };
}
