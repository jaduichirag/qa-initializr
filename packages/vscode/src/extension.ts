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

declare const EXTENSION_VERSION: string;

let server: { url: string; close: () => Promise<void> } | null = null;
let starting: Promise<{ url: string; close: () => Promise<void> }> | null = null;
let panel: vscode.WebviewPanel | null = null;
let pageReady = false;
let waiting: HostMessage[] = [];
let status: vscode.StatusBarItem;
let extensionPath = '';

export function activate(context: vscode.ExtensionContext) {
  extensionPath = context.extensionPath;
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  resetStatus();
  status.show();
  context.subscriptions.push(
      status,
      vscode.commands.registerCommand('qaInitializr.newProject', (folder?: vscode.Uri) =>
        show({ type: 'new-project', parentDir: folder?.fsPath ?? workspaceDir() ?? os.homedir() })),
      vscode.commands.registerCommand('qaInitializr.projectHome', async (folder?: vscode.Uri | string) => {
        const dir = typeof folder === 'string' ? folder : folder?.fsPath ?? await pickProjectFolder();
        if (dir)
          await show({ type: 'open-home', dir });
      }),
      vscode.commands.registerCommand('qaInitializr.openProject', () => show({ type: 'open-project' })),
      vscode.commands.registerCommand('qaInitializr.stop', stop),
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
