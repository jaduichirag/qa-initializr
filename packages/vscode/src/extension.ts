/*
 * QA Initializr for VS Code. It runs the same local server as the npm tools, inside the
 * extension host, and shows its page in a VS Code tab. Things a webview cannot do (pop-ups,
 * downloads, the clipboard, opening files and folders) the page asks the extension to do.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { startServer } from '../../core/src/server.ts';
import { fileInProject, isServerPage, pageUrl, readPageMessage, safeFileName, statusText, webviewHtml, type HostMessage } from './page.ts';
import { checkAgainst, isPackageFile, readStandard, updateTo, type Problem } from './standard.ts';

declare const EXTENSION_VERSION: string;

let server: { url: string; close: () => Promise<void> } | null = null;
let starting: Promise<{ url: string; close: () => Promise<void> }> | null = null;
let panel: vscode.WebviewPanel | null = null;
let pageReady = false;
let waiting: HostMessage[] = [];
let status: vscode.StatusBarItem;
let extensionPath = '';
let subscriptions: { dispose(): unknown }[] = [];
/** The Problems panel entries of the team standard check, made on the first check. */
let diagnostics: vscode.DiagnosticCollection | null = null;
/** The last check: the project and the standard, to check again when a package file is saved. */
let lastCheck: { dir: string, source: string } | null = null;

export function activate(context: vscode.ExtensionContext) {
  extensionPath = context.extensionPath;
  subscriptions = context.subscriptions;
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  resetStatus();
  status.show();
  context.subscriptions.push(
      status,
      // The sidebar has no list: while it is empty, VS Code shows the buttons of viewsWelcome in package.json.
      vscode.window.registerTreeDataProvider('qaInitializr.start', { getChildren: () => [], getTreeItem: (item: vscode.TreeItem) => item }),
      vscode.commands.registerCommand('qaInitializr.newProject', (folder?: vscode.Uri) =>
        show({ type: 'new-project', parentDir: folder?.fsPath ?? workspaceDir() ?? os.homedir() })),
      vscode.commands.registerCommand('qaInitializr.projectHome', async (folder?: vscode.Uri | string) => {
        const dir = typeof folder === 'string' ? folder : folder?.fsPath ?? await pickProjectFolder();
        if (dir)
          await show({ type: 'open-home', dir });
      }),
      vscode.commands.registerCommand('qaInitializr.openProject', () => show({ type: 'open-project' })),
      vscode.commands.registerCommand('qaInitializr.stop', stop),
      vscode.commands.registerCommand('qaInitializr.checkStandard', async (folder?: vscode.Uri) => {
        const dir = folder?.fsPath ?? await pickProjectFolder();
        if (dir)
          await checkStandard(dir);
      }),
      vscode.commands.registerCommand('qaInitializr.updateToStandard', async (folder?: vscode.Uri) => {
        const dir = folder?.fsPath ?? await pickProjectFolder();
        if (dir)
          await updateToStandard(dir);
      }),
      { dispose: () => void stop() });
}

export function deactivate() {
  return stop();
}

function workspaceDir(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

async function pickProjectFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 1)
    return folders[0].uri.fsPath;
  if (folders.length > 1) {
    const pick = await vscode.window.showQuickPick(folders.map(f => ({ label: f.name, description: f.uri.fsPath, dir: f.uri.fsPath })), { placeHolder: 'Which test project?' });
    return pick?.dir;
  }
  const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Open project home' });
  return chosen?.[0]?.fsPath;
}

function resetStatus() {
  status.text = '$(beaker) QA';
  status.tooltip = 'QA Initializr: open the project home';
  status.command = 'qaInitializr.projectHome';
}

async function ensureServer() {
  if (server)
    return server;
  starting ??= startServer({
    framework: 'playwright',
    uiDir: path.join(extensionPath, 'dist', 'ui'),
    port: 0,
    toolName: 'QA Initializr',
    toolVersion: typeof EXTENSION_VERSION === 'undefined' ? 'dev' : EXTENSION_VERSION,
    parentDir: workspaceDir() ?? os.homedir(),
  });
  try {
    server = await starting;
    return server;
  } finally {
    starting = null;
  }
}

async function stop() {
  panel?.dispose();
  const running = server;
  server = null;
  await running?.close();
}

/** Opens the tab (starting the server the first time) and asks the page to do something. */
async function show(message: HostMessage) {
  let running;
  try {
    running = await ensureServer();
  } catch (error) {
    vscode.window.showErrorMessage(`QA Initializr could not start: ${(error as Error).message}`);
    return;
  }
  if (panel) {
    panel.reveal();
    send(message);
    return;
  }
  const external = (await vscode.env.asExternalUri(vscode.Uri.parse(running.url))).toString(true);
  const port = Number(new URL(running.url).port);
  panel = vscode.window.createWebviewPanel('qaInitializr', 'QA Initializr', vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [],
    portMapping: [{ webviewPort: port, extensionHostPort: port }],
  });
  panel.iconPath = vscode.Uri.file(path.join(extensionPath, 'media', 'icon.png'));
  pageReady = false;
  waiting = [];
  panel.webview.html = webviewHtml(pageUrl(external, message), crypto.randomBytes(16).toString('base64'));
  panel.webview.onDidReceiveMessage(data => handle(data, running.url));
  panel.onDidDispose(() => {
    panel = null;
    pageReady = false;
  });
}

function send(message: HostMessage) {
  if (!panel)
    return;
  if (!pageReady) {
    waiting.push(message);
    return;
  }
  panel.webview.postMessage({ source: 'qa-initializr-vscode', ...message });
}

async function handle(data: unknown, serverUrl: string) {
  const message = readPageMessage(data);
  if (!message)
    return;
  try {
    switch (message.type) {
      case 'ready': {
        pageReady = true;
        const queued = waiting;
        waiting = [];
        queued.forEach(send);
        break;
      }
      case 'copy':
        await vscode.env.clipboard.writeText(message.text);
        break;
      case 'open-external':
        if (isServerPage(message.url, serverUrl))
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        break;
      case 'save-file': {
        const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(workspaceDir() ?? os.homedir(), safeFileName(message.name))) });
        if (target) {
          await vscode.workspace.fs.writeFile(target, Buffer.from(message.base64, 'base64'));
          vscode.window.showInformationMessage(`Saved ${target.fsPath}`);
        }
        break;
      }
      case 'open-folder':
        await openFolder(message.dir);
        break;
      case 'open-file': {
        const file = fileInProject(message.dir, message.path);
        if (file && fs.existsSync(file))
          await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false, viewColumn: vscode.ViewColumn.Beside });
        break;
      }
      case 'project-created': {
        const choice = await vscode.window.showInformationMessage(`Created ${message.name} in ${message.dir}`, 'Open in New Window', 'Add to Workspace');
        if (choice === 'Open in New Window')
          await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(message.dir), { forceNewWindow: true });
        else if (choice === 'Add to Workspace')
          vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(message.dir) });
        break;
      }
      case 'run-finished': {
        const { text, tooltip } = statusText(path.basename(message.dir), message.ok, message.results);
        status.text = text;
        status.tooltip = tooltip;
        status.command = { title: 'Open project home', command: 'qaInitializr.projectHome', arguments: [message.dir] };
        break;
      }
    }
  } catch (error) {
    vscode.window.showErrorMessage((error as Error).message);
  }
}

async function openFolder(dir: string) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
    return;
  const open = vscode.workspace.workspaceFolders?.some(f => path.relative(f.uri.fsPath, dir) === '');
  if (open) {
    vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(dir));
    return;
  }
  const choice = await vscode.window.showInformationMessage(`Open ${path.basename(dir)} in VS Code?`, 'Open in New Window', 'Add to Workspace');
  if (choice === 'Open in New Window')
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: true });
  else if (choice === 'Add to Workspace')
    vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(dir) });
}

// ---------- The team standard, in the Problems panel ----------

/** Where the team standard is: the qaInitializr.teamStandard setting, the one picked before, or one the user picks now. */
async function standardSource(dir: string): Promise<string | undefined> {
  const configured = vscode.workspace.getConfiguration('qaInitializr', vscode.Uri.file(dir)).get<string>('teamStandard')?.trim();
  if (configured)
    return configured;
  if (lastCheck)
    return lastCheck.source;
  const pick = await vscode.window.showQuickPick([
    { label: '$(file) Choose a JSON file', id: 'file' },
    { label: '$(link) Enter an https:// address', id: 'url' },
  ], { placeHolder: 'Which team standard? Set "qaInitializr.teamStandard" in the settings to skip this question.' });
  if (pick?.id === 'file') {
    const chosen = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, filters: { 'Team standard': ['json'] }, openLabel: 'Use this standard' });
    return chosen?.[0]?.fsPath;
  }
  if (pick?.id === 'url') {
    const url = await vscode.window.showInputBox({
      prompt: 'The address of the team standard',
      placeHolder: 'https://example.com/qa-standard.json',
      validateInput: value => /^https:\/\/\S+$/i.test(value.trim()) ? null : 'Use an https:// address.',
    });
    return url?.trim() || undefined;
  }
  return undefined;
}

/** Checks a project against the team standard and puts what is wrong in the Problems panel. Quiet: no messages, for a check after a save. */
async function checkStandard(dir: string, quiet = false) {
  const source = quiet && lastCheck ? lastCheck.source : await standardSource(dir);
  if (!source)
    return;
  let standard;
  try {
    standard = await readStandard(source, vscode.workspace.workspaceFolders?.find(f => !path.relative(f.uri.fsPath, dir).startsWith('..'))?.uri.fsPath ?? workspaceDir());
  } catch (error) {
    if (!quiet)
      vscode.window.showErrorMessage((error as Error).message);
    return;
  }
  const { findings, problems } = checkAgainst(standard, dir);
  lastCheck = { dir, source };
  showProblems(problems);
  if (quiet)
    return;
  const errors = findings.filter(f => f.level === 'error').length;
  if (!findings.length) {
    vscode.window.showInformationMessage(`${path.basename(dir)} follows ${standard.name}.`);
    return;
  }
  const text = `${errors} error(s) and ${findings.length - errors} warning(s) against ${standard.name}. They are in the Problems panel.`;
  const choice = await (errors ? vscode.window.showErrorMessage : vscode.window.showWarningMessage)(text, 'Update the Project', 'Show Problems');
  if (choice === 'Update the Project')
    await updateToStandard(dir);
  else if (choice === 'Show Problems')
    await vscode.commands.executeCommand('workbench.actions.view.problems');
}

function showProblems(problems: Problem[]) {
  if (!diagnostics) {
    diagnostics = vscode.languages.createDiagnosticCollection('qa-initializr');
    subscriptions.push(diagnostics, vscode.workspace.onDidSaveTextDocument(document => {
      const file = document.uri.fsPath;
      if (lastCheck && isPackageFile(file) && !path.relative(lastCheck.dir, file).startsWith('..'))
        void checkStandard(lastCheck.dir, true);
    }));
  }
  diagnostics.clear();
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const problem of problems) {
    const range = new vscode.Range(problem.line, problem.start, problem.line, problem.end || Number.MAX_SAFE_INTEGER);
    const diagnostic = new vscode.Diagnostic(range, problem.message, problem.level === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
    diagnostic.source = 'QA Initializr';
    byFile.set(problem.file, [...byFile.get(problem.file) ?? [], diagnostic]);
  }
  for (const [file, list] of byFile)
    diagnostics.set(vscode.Uri.file(file), list);
}

/** Sets the versions that the standard wants (it never removes a package), then offers to install them. */
async function updateToStandard(dir: string) {
  const source = await standardSource(dir);
  if (!source)
    return;
  let standard;
  try {
    standard = await readStandard(source, workspaceDir());
  } catch (error) {
    vscode.window.showErrorMessage((error as Error).message);
    return;
  }
  const result = updateTo(standard, dir);
  lastCheck = { dir, source };
  if (result.manual.length)
    vscode.window.showWarningMessage(`Change these by hand: ${result.manual.join(' ')}`);
  if (!result.changes.length) {
    if (!result.manual.length)
      vscode.window.showInformationMessage(`${path.basename(dir)} already has the versions of ${standard.name}.`);
  } else {
    const choice = await vscode.window.showInformationMessage(`Updated: ${result.changes.join('; ')}. Install the new versions with: ${result.installCommand}`, 'Install Now');
    if (choice === 'Install Now') {
      const terminal = vscode.window.createTerminal({ name: 'QA Initializr', cwd: dir });
      terminal.show();
      terminal.sendText(result.installCommand);
    }
  }
  await checkStandard(dir, true);
}
