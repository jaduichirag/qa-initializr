import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileInProject, isServerPage, pageUrl, readPageMessage, safeFileName, statusText, webviewHtml } from '../src/page.ts';

const server = 'http://127.0.0.1:4321/?token=abc';

describe('VS Code extension', () => {
  it('opens the page with the first thing to do', () => {
    const home = new URL(pageUrl(server, { type: 'open-home', dir: 'C:\\work\\shop tests' }));
    assert.equal(home.searchParams.get('token'), 'abc');
    assert.equal(home.searchParams.get('embed'), 'vscode');
    assert.equal(home.searchParams.get('home'), 'C:\\work\\shop tests');
    assert.equal(new URL(pageUrl(server, { type: 'new-project', parentDir: '/home/me' })).searchParams.get('parent'), '/home/me');
    assert.equal(new URL(pageUrl(server, { type: 'open-project' })).searchParams.get('open'), '1');
  });

  it('frames only the server page and passes only its messages', () => {
    const html = webviewHtml(pageUrl(server, { type: 'open-home', dir: '"><script>alert(1)</script>' }), 'n0nce');
    assert.match(html, /frame-src http:\/\/127\.0\.0\.1:4321;/);
    assert.match(html, /script-src 'nonce-n0nce'/);
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /event\.source === frame\.contentWindow/);
    assert.match(html, /event\.origin === origin/);
  });

  it('checks the messages of the page', () => {
    assert.equal(readPageMessage(null), null);
    assert.equal(readPageMessage({ type: 'run-command', command: 'calc' }), null);
    assert.equal(readPageMessage({ type: 'copy', text: 42 }), null);
    assert.deepEqual(readPageMessage({ type: 'copy', text: 'npm test' }), { type: 'copy', text: 'npm test' });
    assert.deepEqual(readPageMessage({ type: 'run-finished', dir: '/p', ok: false, results: { passed: 2, failed: 1, skipped: 0, flaky: 0, duration: '3s', extra: 'x' } }),
        { type: 'run-finished', dir: '/p', ok: false, results: { passed: 2, failed: 1, skipped: 0, flaky: 0, duration: '3s' } });
    assert.deepEqual(readPageMessage({ type: 'run-finished', dir: '/p', ok: 'yes', results: { passed: -1 } }), { type: 'run-finished', dir: '/p', ok: false, results: null });
    assert.equal(readPageMessage({ type: 'project-created', dir: '/work/shop' })?.type, 'project-created');
  });

  it('opens only report pages of its own server', () => {
    assert.equal(isServerPage('http://127.0.0.1:4321/report/abc/index.html', server), true);
    assert.equal(isServerPage('http://127.0.0.1:4321/api/catalog', server), false);
    assert.equal(isServerPage('https://example.com/report/x', server), false);
    assert.equal(isServerPage('file:///C:/Windows/System32/calc.exe', server), false);
    assert.equal(isServerPage('not a url', server), false);
  });

  it('opens only files inside the project and saves under a plain name', () => {
    const dir = path.resolve('project');
    assert.equal(fileInProject(dir, 'tests/login.spec.ts'), path.join(dir, 'tests', 'login.spec.ts'));
    for (const bad of ['../secret.txt', 'tests/../../x', '/etc/passwd', 'C:\\Windows\\win.ini', '.'])
      assert.equal(fileInProject(dir, bad), null, bad);
    assert.equal(safeFileName('../../evil/qa-standard.json'), 'qa-standard.json');
    assert.equal(safeFileName('my:tests?.zip'), 'my_tests_.zip');
    assert.equal(safeFileName('..'), 'download');
  });

  it('shows the last run in the status bar', () => {
    assert.equal(statusText('shop', false, { passed: 10, failed: 2, skipped: 1, flaky: 0 }).text, '$(error) 2 failed, 10 passed, 1 skipped');
    assert.equal(statusText('shop', true, { passed: 12, failed: 0, skipped: 0, flaky: 0, duration: '4.2s' }).tooltip, 'shop: 12 passed in 4.2s. Click to open the project home.');
    assert.equal(statusText('shop', true, null).text, '$(pass) Tests passed');
  });
});
