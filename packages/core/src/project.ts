import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandLine } from './plan.ts';
import type { PlannedCommand, ProjectPlan } from './types.ts';

export class ProjectError extends Error {}

/** Writes the project into parentDir/projectName. Refuses a folder that is not empty. */
export function writeProject(plan: ProjectPlan, parentDir: string, projectName: string): string {
  const parent = path.resolve(parentDir);
  if (fs.existsSync(parent) && !fs.statSync(parent).isDirectory())
    throw new ProjectError(`${parent} is a file, not a folder.`);
  // A folder that does not exist yet is created, the way "mkdir -p" would.
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (error) {
    throw new ProjectError(`Could not create the folder ${parent}: ${(error as Error).message}`);
  }
  const projectDir = path.join(parent, projectName);
  if (fs.existsSync(projectDir) && fs.readdirSync(projectDir).length)
    throw new ProjectError(`The folder ${projectDir} is not empty. Choose another project name or folder.`);
  for (const file of plan.files) {
    const target = path.resolve(projectDir, file.path);
    // The plan comes from our own templates, but check anyway that no file goes outside the project.
    if (!target.startsWith(projectDir + path.sep))
      throw new ProjectError(`Refusing to write outside the project: ${file.path}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
  return projectDir;
}

/**
 * Runs one command in the project folder and sends its output to `onOutput`.
 * Resolves with the exit code.
 */
export function runCommand(command: PlannedCommand, cwd: string, onOutput: (text: string) => void): Promise<number> {
  return new Promise(resolve => {
    onOutput(`\n$ ${commandLine(command)}\n`);
    // On Windows, npm, npx and mvn are .cmd files, which need a shell. The arguments come
    // from our own plan, never from free text, and none of them contains spaces or quotes.
    const options = { cwd, env: { ...process.env, FORCE_COLOR: '0' } };
    const child = process.platform === 'win32'
      ? spawn(commandLine(command), { ...options, shell: true })
      : spawn(command.command, command.args, options);
    child.stdout.on('data', d => onOutput(String(d)));
    child.stderr.on('data', d => onOutput(String(d)));
    child.on('error', error => {
      onOutput(`Could not start ${command.command}: ${error.message}\n`);
      resolve(127);
    });
    child.on('close', code => resolve(code ?? 1));
  });
}

/** Runs the setup commands, then the tests. Stops at the first command that fails. */
export async function runSetup(plan: ProjectPlan, cwd: string, runTests: boolean, onOutput: (text: string) => void): Promise<boolean> {
  const commands = runTests ? [...plan.setupCommands, plan.testCommand] : plan.setupCommands;
  for (const command of commands) {
    const code = await runCommand(command, cwd, onOutput);
    if (code !== 0) {
      onOutput(`\n"${command.label}" failed with exit code ${code}.\n`);
      return false;
    }
  }
  onOutput('\nDone.\n');
  return true;
}
