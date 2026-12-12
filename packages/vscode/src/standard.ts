/*
 * Checks a project against a team standard, the same check as --check on the command line, and
 * finds the line of each finding in the project's files, for the Problems panel of VS Code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findCombo } from '../../core/src/catalog.ts';
import { checkProject, updateProject, type Finding, type UpdateResult } from '../../core/src/check.ts';
import { validateConfig } from '../../core/src/config.ts';
import { loadConfigSource } from '../../core/src/source.ts';
import type { Combo, ProjectConfig } from '../../core/src/types.ts';

export interface Standard {
  config: ProjectConfig;
  combo: Combo;
  /** Its name, such as "Acme QA standard", or the file or address it came from. */
  name: string;
}

/** A finding with where it is: the file and line, and the columns of the package name (0 and 0 for the whole line). */
export interface Problem {
  file: string;
  line: number;
  start: number;
  end: number;
  level: Finding['level'];
  message: string;
}

/** Reads a team standard from a file (relative to the workspace folder) or an https address. */
export async function readStandard(source: string, workspaceDir: string | undefined): Promise<Standard> {
  const remote = /^https?:\/\//i.test(source);
  const where = remote || !workspaceDir ? source : path.resolve(workspaceDir, source);
  let input: unknown;
  try {
    input = await loadConfigSource(where);
  } catch (error) {
    throw new Error(`Could not read the team standard ${source}: ${(error as Error).message}`);
  }
  const { config, combo, errors } = validateConfig(input);
  if (!config || !combo)
    throw new Error(`${source} is not a valid team standard:\n- ${errors.join('\n- ')}`);
  return { config, combo: findCombo(config.framework, config.language, config.runner) ?? combo, name: config.standard?.name ?? path.basename(source) };
}

export function checkAgainst(standard: Standard, dir: string): { findings: Finding[], problems: Problem[] } {
  const { findings } = checkProject(standard.config, standard.combo, dir);
  return { findings, problems: findings.map(finding => locate(dir, finding)) };
}

export function updateTo(standard: Standard, dir: string): UpdateResult {
  return updateProject(standard.config, standard.combo, dir);
}

/** Where a finding is: the line that names its package, else the list of packages, else the first line. */
export function locate(dir: string, finding: Finding): Problem {
  const problem: Problem = { file: path.join(dir, finding.file), line: 0, start: 0, end: 0, level: finding.level, message: finding.message };
  let lines: string[];
  try {
    lines = fs.readFileSync(problem.file, 'utf8').split(/\r?\n/);
  } catch {
    return problem;
  }
  if (finding.pkg) {
    // Maven names are group:artifact, and the file has the artifact in its own tag.
    const name = finding.pkg.includes(':') ? finding.pkg.slice(finding.pkg.indexOf(':') + 1) : finding.pkg;
    const pattern = new RegExp(`(^|[\\s"'<>=/\\[(])(${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$|[\\s"'<>=~!,;\\])\\[])`, 'i');
    for (let i = 0; i < lines.length; i++) {
      const match = pattern.exec(lines[i]);
      if (match) {
        const start = match.index + match[1].length;
        return { ...problem, line: i, start, end: start + match[2].length };
      }
    }
  }
  // A missing package: the line where packages are listed.
  const list = lines.findIndex(line => /"(dev)?[dD]ependencies"\s*:|<dependencies>|<ItemGroup>|^\s*source\s/.test(line));
  return list >= 0 ? { ...problem, line: list } : problem;
}

/** The files whose change can change the findings. */
export function isPackageFile(file: string): boolean {
  return /^(package\.json|requirements[\w.-]*\.txt|pom\.xml|Gemfile|[^/\\]+\.csproj)$/i.test(path.basename(file));
}
