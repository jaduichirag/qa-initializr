import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, Module } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildSync } from 'esbuild';

/*
 * Runs the real extension code with a small stand-in for the vscode module: the commands start
 * the real server, and messages from the page are played back to the extension.
 */
const here = import.meta.dirname;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-vscode-'));
const workspace = path.join(work, 'workspace');
fs.mkdirSync(workspace);
fs.cpSync(path.join(here, '../../core/ui'), path.join(work, 'dist', 'ui'), { recursive: true });
buildSync({ entryPoints: [path.join(here, '../src/extension.ts')], outfile: path.join(work, 'extension.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], logLevel: 'error' });

const calls: { name: string; args: unknown[] }[] = [];
const record = (name: string, result?: unknown) => (...args: unknown[]) => {
  calls.push({ name, args });
  return Promise.resolve(result);
};
const commands = new Map<string, (...args: unknown[]) => unknown>();
let receive: (data: unknown) => Promise<void> = async () => {};
const posted: unknown[] = [];
let panel: { webview: { html: string } } | null = null;
const status = { text: '', tooltip: '', command: undefined as unknown, show() {}, dispose() {} };
const uri = (fsPath: string) => ({ fsPath, toString: () => fsPath });

const vscode = {
  StatusBarAlignment: { Left: 1 },
  ViewColumn: { Active: -1, Beside: -2 },
  Uri: { file: uri, parse: (value: string) => uri(value) },
  window: {
    createStatusBarItem: () => status,
    createWebviewPanel: () => {
      panel = {
        webview: {
          html: '',
          onDidReceiveMessage: (callback: (data: unknown) => Promise<void>) => receive = callback,
          postMessage: (message: unknown) => posted.push(message),
        },
        reveal() {},
        onDidDispose() {},
        dispose() {},
      } as never;
      return panel;
    },
    showInformationMessage: record('showInformationMessage'),
    showErrorMessage: record('showErrorMessage'),
    showTextDocument: record('showTextDocument'),
    showSaveDialog: record('showSaveDialog', uri(path.join(workspace, 'saved.json'))),
    showQuickPick: record('showQuickPick'),
    showOpenDialog: record('showOpenDialog'),
  },
  commands: {
    registerCommand: (id: string, run: (...args: unknown[]) => unknown) => {
      commands.set(id, run);
      return { dispose() {} };
    },
    executeCommand: record('executeCommand'),
  },
  workspace: {
    workspaceFolders: [{ name: 'workspace', uri: uri(workspace) }],
    fs: { writeFile: (target: { fsPath: string }, bytes: Uint8Array) => fs.promises.writeFile(target.fsPath, bytes) },
    updateWorkspaceFolders: record('updateWorkspaceFolders'),
  },
  env: {
    asExternalUri: (value: unknown) => Promise.resolve(value),
    clipboard: { writeText: record('clipboard') },
    openExternal: record('openExternal'),
  },
};

const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (request: string, ...rest: unknown[]) => request === 'vscode' ? vscode : load(request, ...rest);
const extension = createRequire(import.meta.url)(path.join(work, 'extension.cjs'));

const frameUrl = () => new URL(/<iframe id="page" src="([^"]+)"/.exec(panel!.webview.html)![1].replace(/&#38;/g, '&'));
const fromPage = (message: object) => receive({ source: 'qa-initializr', ...message });
const called = (name: string) => calls.filter(c => c.name === name);

describe('VS Code extension in a stand-in VS Code', () => {
  before(() => extension.activate({ extensionPath: work, subscriptions: [] }));
  after(async () => {
    await extension.deactivate();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('starts the server and shows the project home of the workspace', async () => {
    assert.equal(status.text, '$(beaker) QA');
    await commands.get('qaInitializr.projectHome')!();
    const url = frameUrl();
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.searchParams.get('home'), workspace);
    assert.equal(url.searchParams.get('embed'), 'vscode');
    const page = await fetch(new URL('/', url));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'self' vscode-webview: vscode-file:/);
    const catalog = await (await fetch(new URL('/api/catalog', url), { headers: { 'x-qa-token': url.searchParams.get('token')! } })).json();
    assert.equal(catalog.parentDir, workspace);
  });

  it('sends later requests once the page is ready', async () => {
    await commands.get('qaInitializr.newProject')!(uri(path.join(workspace, 'sub')));
    assert.equal(posted.length, 0);
    await fromPage({ type: 'ready' });
    assert.deepEqual(posted, [{ source: 'qa-initializr-vscode', type: 'new-project', parentDir: path.join(workspace, 'sub') }]);
  });

  it('does what the page asks, within limits', async () => {
    const report = new URL('/report/0123/index.html', frameUrl()).href;
    await fromPage({ type: 'open-external', url: 'https://example.com/' });
    await fromPage({ type: 'open-external', url: report });
    assert.deepEqual(called('openExternal').map(c => (c.args[0] as { fsPath: string }).fsPath), [report]);

    fs.writeFileSync(path.join(workspace, 'login.spec.ts'), '');
    await fromPage({ type: 'open-file', dir: workspace, path: '../secret.txt' });
    await fromPage({ type: 'open-file', dir: workspace, path: 'login.spec.ts' });
    assert.deepEqual(called('showTextDocument').map(c => (c.args[0] as { fsPath: string }).fsPath), [path.join(workspace, 'login.spec.ts')]);

    await fromPage({ type: 'copy', text: 'npm test' });
    assert.deepEqual(called('clipboard')[0].args, ['npm test']);

    await fromPage({ type: 'save-file', name: '../qa-standard.json', base64: Buffer.from('{"a":1}').toString('base64') });
    assert.equal(fs.readFileSync(path.join(workspace, 'saved.json'), 'utf8'), '{"a":1}');
    assert.equal((called('showSaveDialog')[0].args[0] as { defaultUri: { fsPath: string } }).defaultUri.fsPath, path.join(workspace, 'qa-standard.json'));

    await fromPage({ type: 'run-command', command: 'calc' });
    await fromPage({ type: 'run-finished', dir: path.join(workspace, 'shop'), ok: false, results: { passed: 10, failed: 2, skipped: 0, flaky: 0, duration: '5s' } });
    assert.equal(status.text, '$(error) 2 failed, 10 passed');
    assert.deepEqual((status.command as { arguments: unknown[] }).arguments, [path.join(workspace, 'shop')]);
    assert.equal(called('showErrorMessage').length, 0);
  });

  it('stops the server', async () => {
    const url = frameUrl();
    await commands.get('qaInitializr.stop')!();
    await assert.rejects(fetch(new URL('/', url)));
  });
});
