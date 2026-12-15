import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, Module } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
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
const views = new Map<string, { getChildren: () => unknown[] }>();
let panel: { webview: { html: string } } | null = null;
const status = { text: '', tooltip: '', command: undefined as unknown, show() {}, dispose() {} };
const uri = (fsPath: string) => ({ fsPath, toString: () => fsPath });
// The Problems panel: the entries of each file, as the extension last set them.
const problems = new Map<string, { range: { start: { line: number, character: number } }, message: string, severity: number, source?: string }[]>();
let teamStandard = '';
let onSave: (document: { uri: { fsPath: string } }) => void = () => {};
class Range {
  start: { line: number, character: number };
  end: { line: number, character: number };
  constructor(line: number, character: number, endLine: number, endCharacter: number) {
    this.start = { line, character };
    this.end = { line: endLine, character: endCharacter };
  }
}
class Diagnostic {
  source?: string;
  range: Range;
  message: string;
  severity: number;
  constructor(range: Range, message: string, severity: number) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

const vscode = {
  StatusBarAlignment: { Left: 1 },
  Range,
  Diagnostic,
  DiagnosticSeverity: { Error: 0, Warning: 1 },
  languages: {
    createDiagnosticCollection: () => ({
      set: (target: { fsPath: string }, list: never[]) => problems.set(target.fsPath, list),
      clear: () => problems.clear(),
      dispose() {},
    }),
  },
  ViewColumn: { Active: -1, Beside: -2 },
  Uri: { file: uri, parse: (value: string) => uri(value) },
  window: {
    createStatusBarItem: () => status,
    registerTreeDataProvider: (id: string, provider: { getChildren: () => unknown[] }) => {
      views.set(id, provider);
      return { dispose() {} };
    },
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
    showWarningMessage: record('showWarningMessage'),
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
    getConfiguration: () => ({ get: (key: string) => key === 'teamStandard' ? teamStandard : undefined }),
    onDidSaveTextDocument: (listener: typeof onSave) => {
      onSave = listener;
      return { dispose() {} };
    },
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

  it('has a sidebar with a button for each main command', () => {
    const { contributes } = JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8'));
    const [container] = contributes.viewsContainers.activitybar;
    assert.ok(fs.existsSync(path.join(here, '..', container.icon)));
    const [view] = contributes.views[container.id];
    // VS Code shows the buttons only while the view is empty.
    assert.deepEqual(views.get(view.id)!.getChildren(), []);
    const [welcome] = contributes.viewsWelcome;
    assert.equal(welcome.view, view.id);
    const buttons = [...welcome.contents.matchAll(/^\[.+\]\(command:(.+)\)$/gm)].map(m => m[1]);
    assert.deepEqual(buttons, ['newProject', 'projectHome', 'openProject', 'checkStandard'].map(c => `qaInitializr.${c}`));
    for (const command of buttons)
      assert.ok(commands.has(command) && contributes.commands.some((c: { command: string }) => c.command === command), command);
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

  it('checks a project against the team standard, and shows what is wrong in the Problems panel', async () => {
    const config = JSON.parse(execFileSync(process.execPath, [path.join(here, '../../playwright-initializr/src/cli.ts'), '--example', 'typescript'], { encoding: 'utf8' }));
    config.standard = { name: 'Acme QA', locked: ['packages'], versionRanges: {} };
    fs.writeFileSync(path.join(workspace, 'qa-standard.json'), JSON.stringify(config));
    const shop = path.join(workspace, 'shop');
    fs.mkdirSync(shop, { recursive: true });
    const manifest = (playwright: string) => JSON.stringify({ name: 'shop', devDependencies: { ...config.packages, '@playwright/test': playwright } }, null, 2);
    fs.writeFileSync(path.join(shop, 'package.json'), manifest('1.0.0'));
    teamStandard = 'qa-standard.json';

    await commands.get('qaInitializr.checkStandard')!(uri(shop));
    const entries = problems.get(path.join(shop, 'package.json'))!;
    assert.equal(entries.length, 1);
    assert.match(entries[0].message, /^@playwright\/test is 1\.0\.0, but the standard locks it to /);
    assert.equal(entries[0].severity, 0);
    assert.equal(entries[0].source, 'QA Initializr');
    assert.equal(fs.readFileSync(path.join(shop, 'package.json'), 'utf8').split('\n')[entries[0].range.start.line].trim().slice(1, 17), '@playwright/test');
    assert.match(String(called('showErrorMessage').at(-1)!.args[0]), /^1 error\(s\) and 0 warning\(s\) against Acme QA\./);

    // Saving the package file checks again.
    fs.writeFileSync(path.join(shop, 'package.json'), manifest(config.packages['@playwright/test']));
    onSave({ uri: uri(path.join(shop, 'package.json')) });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(problems.size, 0);
  });

  it('stops the server', async () => {
    const url = frameUrl();
    await commands.get('qaInitializr.stop')!();
    await assert.rejects(fetch(new URL('/', url)));
  });
});
