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

const browserNames: Record<string, string> = {
  chromium: 'Chromium', chromium_headless_shell: 'Chromium', 'chromium-headless-shell': 'Chromium', firefox: 'Firefox', webkit: 'WebKit',
};

/**
 * The folders in ms-playwright, such as firefox-1589, of the Playwright browsers that
 * exited as soon as they were started. A browser that Windows blocks fails this way.
 */
export function failedBrowserFolders(output: string): string[] {
  if (!/browserType\.launch: (Failed to launch the browser process|Target page, context or browser has been closed)/i.test(output)
    || !/<process did exit: exitCode=/.test(output))
    return [];
  const folders = [...output.matchAll(/ms-playwright[\\/]([a-z_-]+-\d+)[\\/]/gi)].map(m => m[1].toLowerCase());
  return [...new Set(folders)];
}

/**
 * The files of these browser folders that Windows Code Integrity refused to load, such as
 * "xul.dll in firefox-1589", from the messages of its events 3033 and 3077.
 */
export function blockedBrowserFiles(messages: string, folders: string[]): string[] {
  const files: string[] = [];
  for (const m of messages.matchAll(/attempted to load (.+?) that did not/g)) {
    const parts = m[1].split(/[\\/]/);
    const at = parts.findIndex(p => p.toLowerCase() === 'ms-playwright');
    const folder = parts[at + 1]?.toLowerCase();
    if (at >= 0 && folder && folders.includes(folder))
      files.push(`${parts[parts.length - 1]} in ${folder}`);
  }
  return [...new Set(files)];
}

/**
 * Asks Windows which files of these Playwright browsers Smart App Control or an App Control
 * policy blocked in the last few minutes. Empty when none were, or when the log cannot be read.
 */
export function windowsBlockedBrowserFiles(folders: string[], sinceSeconds: number): Promise<string[]> {
  if (process.platform !== 'win32' || !folders.length)
    return Promise.resolve([]);
  const script = "Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-CodeIntegrity/Operational'; Id=3033,3077; "
    + `StartTime=(Get-Date).AddSeconds(-${Math.ceil(sinceSeconds) + 30})} -ErrorAction SilentlyContinue | ForEach-Object { $_.Message }`;
  return new Promise(resolve => {
    let out = '';
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    } catch {
      return resolve([]);
    }
    const timer = setTimeout(() => child.kill(), 15_000);
    child.stdout.on('data', (data: Buffer) => { out += data.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve([]); });
    child.on('close', () => { clearTimeout(timer); resolve(blockedBrowserFiles(out, folders)); });
  });
}

/**
 * Explains the most common reasons a setup or test command fails, in one line,
 * from the command's output. Returns undefined when the cause is not clear.
 * blockedFiles are the browser files that Windows blocked, from windowsBlockedBrowserFiles.
 */
export function failureHint(command: PlannedCommand, output: string, platform: string = process.platform, blockedFiles: string[] = []): string | undefined {
  if (blockedFiles.length) {
    const names = [...new Set(blockedFiles.map(f => browserNames[f.replace(/^.* in /, '').replace(/-\d+$/, '')] ?? f.replace(/^.* in /, '')))];
    return `Windows Smart App Control blocked ${names.join(' and ')} (${blockedFiles.join(', ')}), so it could not start.`
      + ' This often happens right after Playwright downloads a new browser, until Windows trusts its files.'
      + (passedSome(output) ? ' The tests passed in the other browsers.' : '')
      + ' Run the tests in another browser for now, or try again in a few days.'
      + ' To allow it now, turn off Smart App Control in Windows Security > App & browser control; on many PCs it cannot be turned on again without resetting Windows.';
  }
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
    const started = Date.now();
    const code = await runCommand(command, cwd, text => {
      output = (output + text).slice(-200_000);
      onOutput(text);
    }, env);
    if (code !== 0) {
      onOutput(`\n"${command.label}" failed with exit code ${code}.\n`);
      const blocked = await windowsBlockedBrowserFiles(failedBrowserFolders(output), (Date.now() - started) / 1000);
      const hint = failureHint(command, output, process.platform, blocked);
      if (hint)
        onOutput(`Hint: ${hint}\n`);
      return false;
    }
  }
  onOutput('\nDone.\n');
  return true;
}
