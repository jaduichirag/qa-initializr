import fs from 'node:fs';
import path from 'node:path';
import type { TestResults } from './results.ts';

const skipped = new Set(['node_modules', '.git', '.venv', 'venv', 'obj', 'site-packages', 'playwright-report', 'allure-report', 'allure-results', 'demo-site', '.features-gen']);
const isImage = (file: string) => /\.(png|jpe?g)$/i.test(file);
const maxImages = 500;
const maxImageSize = 15_000_000;

/** The images in a project that were written at or after a time, newest last. */
function newImages(dir: string, since: number): string[] {
  const found: Array<{ file: string, time: number }> = [];
  let seen = 0;
  const walk = (folder: string, depth: number) => {
    if (depth > 8 || found.length >= maxImages || seen > 20_000)
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      seen++;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!skipped.has(entry.name))
          walk(full, depth + 1);
      } else if (entry.isFile() && isImage(entry.name)) {
        try {
          const time = fs.statSync(full).mtimeMs;
          if (time >= since)
            found.push({ file: full, time });
        } catch {
          // Gone again.
        }
      }
    }
  };
  walk(dir, 0);
  return found.sort((a, b) => a.time - b.time).map(f => f.file);
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The name that an image has for a test: its own, or its folder's for names like test-failed-1.png. */
function imageName(dir: string, file: string): string {
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  const folder = path.dirname(file);
  return plain(/^(test-(failed|finished)-\d+|screenshot|failure|\d+)$/i.test(stem) && folder !== dir ? path.basename(folder) : stem);
}

/** How well an image's name fits a failure, from 0 to 1. One name has to be in the other. */
function fit(image: string, failure: string): number {
  if (image.length < 4 || failure.length < 4 || !(image.includes(failure) || failure.includes(image)))
    return 0;
  return Math.min(image.length, failure.length) / Math.max(image.length, failure.length);
}

/**
 * Adds to each failure the screenshot of the page when it failed, as a path in the project.
 * Playwright Test prints that path under the failure. For the other runners, the images that the
 * run wrote are matched to the failures by name.
 */
export function addScreenshots(projectDir: string, output: string, results: TestResults, startedAt: number): TestResults {
  // File systems round times, some to two seconds.
  const images = newImages(projectDir, startedAt - 2000);
  if (!images.length)
    return results;
  const relative = (file: string) => path.relative(projectDir, file).split(path.sep).join('/');
  const left = new Set(images);
  const chosen = new Map<number, string>();
  const take = (index: number, file: string) => {
    chosen.set(index, relative(file));
    left.delete(file);
  };

  const text = output.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  if (results.runner === 'playwright') {
    results.failures.forEach((failure, index) => {
      const at = text.indexOf(`) ${failure.name}`);
      if (at < 0)
        return;
      const rest = text.slice(at + failure.name.length + 2);
      const end = rest.search(/^\s*\d+\) (?:\[|\S+:\d+:\d+ )/m);
      const block = end < 0 ? rest : rest.slice(0, end);
      for (const match of block.matchAll(/^\s*(\S.*\.(?:png|jpe?g))\s*$/gim)) {
        const file = path.resolve(projectDir, match[1]);
        if (left.has(file)) {
          take(index, file);
          return;
        }
      }
    });
  }

  // The best fits first, so "log in" does not take the image of "log in twice".
  const fits = results.failures.flatMap((failure, index) => {
    if (chosen.has(index))
      return [];
    // Cucumber and RSpec add the place: "logs in (./spec/login_spec.rb:12)".
    const names = [plain(failure.name), plain(failure.name.replace(/ \([^()]*\)$/, ''))];
    return [...left].map(file => ({ index, file, score: Math.max(...names.map(name => fit(imageName(projectDir, file), name))) }));
  }).filter(f => f.score > 0).sort((a, b) => b.score - a.score);
  for (const { index, file } of fits) {
    if (!chosen.has(index) && left.has(file))
      take(index, file);
  }
  // Java runs all feature files in one test, so its name is not the scenario's.
  const open = results.failures.findIndex((_, index) => !chosen.has(index));
  const saved = [...left].filter(file => /[\\/]test-results[\\/]failures[\\/]/.test(file));
  if (results.failures.length === 1 && open === 0 && saved.length)
    take(0, saved[0]);
  return { ...results, failures: results.failures.map((failure, index) => chosen.has(index) ? { ...failure, screenshot: chosen.get(index)! } : failure) };
}

/** Reads an image inside a project, for the page to show. Null when it is not one. */
export function readScreenshot(projectDir: string, relative: unknown): { type: string, bytes: Buffer } | null {
  if (typeof relative !== 'string' || !isImage(relative) || relative.length > 1000)
    return null;
  try {
    const root = fs.realpathSync(projectDir);
    // The real path, so a link cannot lead outside the project.
    const file = fs.realpathSync(path.resolve(root, relative));
    if (!file.startsWith(root + path.sep) || !isImage(file))
      return null;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > maxImageSize)
      return null;
    return { type: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg', bytes: fs.readFileSync(file) };
  } catch {
    return null;
  }
}
