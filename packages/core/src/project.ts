import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandLine } from './plan.ts';
import type { PlannedCommand, ProjectConfig, ProjectPlan } from './types.ts';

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
export function runCommand(command: PlannedCommand, cwd: string, onOutput: (text: string) => void, env: Record<string, string> = {}): Promise<number> {
  return new Promise(resolve => {
    onOutput(`\n$ ${commandLine(command)}\n`);
    // On Windows, npm, npx and mvn are .cmd files, which need a shell. The arguments come
    // from our own plan, never from free text, and none of them contains spaces or quotes.
    const options = { cwd, env: { ...process.env, FORCE_COLOR: '0', ...env } };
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

const toolNames: Record<string, string> = {
  python: 'Python 3', python3: 'Python 3', py: 'Python 3', pip: 'Python 3',
  mvn: 'Maven (and a Java JDK 17 or newer)', java: 'a Java JDK 17 or newer',
  dotnet: 'the .NET SDK', bundle: 'Ruby and Bundler', ruby: 'Ruby', gem: 'Ruby',
  npm: 'Node.js', npx: 'Node.js', node: 'Node.js',
};

/** pip says "No such file" for a path over the 260 characters of Windows. It writes each backslash twice. */
function longPathMissing(output: string): boolean {
  return [...output.matchAll(/No such file or directory: '([^'\n]+)'/g)].some(m => m[1].replace(/\\\\/g, '\\').length >= 259);
}

/** Whether some tests passed, as Playwright and Mocha report it, such as "3 passed" or "3 passing". */
function passedSome(output: string): boolean {
  return /^\s*[1-9]\d* (passed|passing)\b/m.test(output);
}

/**
 * Explains the most common reasons a setup or test command fails, in one line,
 * from the command's output. Returns undefined when the cause is not clear.
 */
export function failureHint(command: PlannedCommand, output: string, platform: string = process.platform): string | undefined {
  const tool = command.command.replace(/\.(cmd|exe)$/i, '').replace(/^.*[\\/]/, '').toLowerCase();
  const toolMissing = new RegExp(`'${tool}' is not recognized|${tool}: (command )?not found|spawn ${tool} ENOENT|Could not start ${tool}`, 'i');
  if (toolMissing.test(output) && (tool === 'mvn' || tool === 'java'))
    return `${toolNames[tool]} is not installed, or it is not on the PATH. Click Install Java and Maven to set them up (or run the tool with --install-java), or install them yourself, open a new terminal, and try again.`;
  if (toolMissing.test(output))
    return `${toolNames[tool] ?? tool} is not installed, or it is not on the PATH. Install it, open a new terminal, and try again.`;
  if (/ENAMETOOLONG|filename or extension is too long|path too long|File name too long/i.test(output) || (platform === 'win32' && longPathMissing(output)))
    return platform === 'win32'
      ? 'A file path is too long for Windows. Create the project in a shorter folder, such as C:\\tests, or turn on long paths in Windows.'
      : 'A file path is too long. Create the project in a shorter folder.';
  if (/Executable doesn't exist at .*ms-playwright|Please run the following command to download new browsers/i.test(output))
    return 'The Playwright browsers are not downloaded. Run "npx playwright install" (or "playwright install" for Python, Java and C#) and try again.';
  if (/was blocked by your organization's Device Guard policy|blocked by (Smart App Control|App Control)|This app has been blocked|Application Control policy has blocked|(WinError |error=)4551\b/i.test(output))
    return 'Windows blocked a program that this step needs (Smart App Control or a Device Guard policy). In Windows Security, check App & browser control and Protection history, or ask your IT team, then try again.';
  const blocked = /browserType\.launch: spawn (UNKNOWN|EPERM|EACCES)|Unable to obtain browser driver|selenium-manager[^\n]*(UNKNOWN|EPERM|EACCES|Access is denied)|SessionNotCreated/i.test(output);
  // Playwright checks the libraries a browser needs before it starts it.
  const missingLibraries = /browserType\.launch: Host system is missing dependencies/i.test(output);
  if (blocked || missingLibraries) {
    const hints = ['The project is set up, but a browser could not start.'];
    if (blocked)
      hints.push(platform === 'win32'
        ? 'Windows or security software stopped it: in Windows Security, check App & browser control (Smart App Control) and Protection history.'
        : 'Check that the browser is installed and that security software allows it.');
    if (missingLibraries)
      hints.push(platform === 'win32'
        ? 'Some files of a Playwright browser are missing (often WebKit): run "npx playwright install --force webkit" (or "playwright install --force webkit"), and check that security software did not remove them.'
        : 'The system is missing libraries that a Playwright browser needs: run "sudo npx playwright install-deps" (or "playwright install-deps").');
    hints.push(passedSome(output) ? 'The tests passed in the other browsers. Then run the tests again.' : 'Then run the tests again.');
    return hints.join(' ');
  }
  // Error codes are upper case: in any case, ENOTFOUND would also be in FileNotFoundError.
  if (/\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED)\b/.test(output)
    || /getaddrinfo|Could not resolve host|Could not transfer artifact|Unable to load the service index|Connection timed out|network is unreachable/i.test(output))
    return 'A download failed because the network could not be reached. Check the internet connection or the proxy settings (HTTPS_PROXY), and try again.';
  return undefined;
}

/**
 * Why the tests of a project cannot run yet, such as packages that were never installed,
 * or undefined when they can. Saves a confusing error from the test command.
 */
export function notReadyReason(config: ProjectConfig, dir: string): string | undefined {
  const node = config.language === 'typescript' || config.language === 'javascript';
  if (node && !fs.existsSync(path.join(dir, 'node_modules')))
    return 'The packages of this project are not installed yet (there is no node_modules folder). Click Create and install, or Install and run tests, first.';
  if (config.language === 'python' && !fs.existsSync(path.join(dir, '.venv')))
    return 'The packages of this project are not installed yet (there is no .venv folder). Click Create and install, or Install and run tests, first.';
  return undefined;
}

/** Runs the setup commands, then the tests. Stops at the first command that fails. */
export async function runSetup(plan: ProjectPlan, cwd: string, runTests: boolean, onOutput: (text: string) => void, env: Record<string, string> = {}): Promise<boolean> {
  const commands = runTests ? [...plan.setupCommands, plan.testCommand] : plan.setupCommands;
  for (const command of commands) {
    // Keep the end of this command's output, to explain a failure.
    let output = '';
    const code = await runCommand(command, cwd, text => {
      output = (output + text).slice(-200_000);
      onOutput(text);
    }, env);
    if (code !== 0) {
      onOutput(`\n"${command.label}" failed with exit code ${code}.\n`);
      const hint = failureHint(command, output);
      if (hint)
        onOutput(`Hint: ${hint}\n`);
      return false;
    }
  }
  onOutput('\nDone.\n');
  return true;
}
