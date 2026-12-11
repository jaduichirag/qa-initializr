/*
 * The parts of the extension that do not need VS Code, so they can be tested with node:test:
 * the address of the page, the webview around it, the status bar text and the checks on the
 * messages the page sends.
 */
import path from 'node:path';

export interface TestResults {
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  duration?: string | null;
}

/** What the extension asks the page to do. */
export type HostMessage =
  | { type: 'open-home'; dir: string }
  | { type: 'new-project'; parentDir?: string }
  | { type: 'open-project' };

/** What the page tells the extension. Anything else is dropped. */
export type PageMessage =
  | { type: 'ready' }
  | { type: 'copy'; text: string }
  | { type: 'open-external'; url: string }
  | { type: 'save-file'; name: string; base64: string }
  | { type: 'open-folder'; dir: string }
  | { type: 'open-file'; dir: string; path: string }
  | { type: 'project-created'; dir: string; name: string }
  | { type: 'run-finished'; dir: string; ok: boolean; results: TestResults | null };

/** The address of the page, with the first thing to do in it (later ones are sent as messages). */
export function pageUrl(serverUrl: string, first?: HostMessage): string {
  const url = new URL(serverUrl);
  url.searchParams.set('embed', 'vscode');
  if (first?.type === 'open-home')
    url.searchParams.set('home', first.dir);
  else if (first?.type === 'new-project' && first.parentDir)
    url.searchParams.set('parent', first.parentDir);
  else if (first?.type === 'open-project')
    url.searchParams.set('open', '1');
  return url.href;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/**
 * The webview: a frame with the page of the local server, and a script that passes messages
 * between the page and the extension. Only messages from that frame and that origin get through.
 */
export function webviewHtml(frameUrl: string, nonce: string): string {
  const origin = new URL(frameUrl).origin;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: #fff; }
  iframe { display: block; border: 0; width: 100%; height: 100vh; }
</style>
</head>
<body>
<iframe id="page" src="${escapeHtml(frameUrl)}" title="QA Initializr" allow="clipboard-read; clipboard-write"></iframe>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const frame = document.getElementById('page');
  const origin = ${JSON.stringify(origin)};
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source === frame.contentWindow) {
      if (event.origin === origin && data && data.source === 'qa-initializr')
        vscode.postMessage(data);
    } else if (data && data.source === 'qa-initializr-vscode') {
      frame.contentWindow.postMessage(data, origin);
    }
  });
</script>
</body>
</html>`;
}

const isText = (value: unknown, max = 4096): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;

/** Checks a message from the page; returns it typed, or null when it is not one we know. */
export function readPageMessage(data: unknown): PageMessage | null {
  if (!data || typeof data !== 'object')
    return null;
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
      return { type: 'ready' };
    case 'copy':
      return isText(m.text, 1_000_000) ? { type: 'copy', text: m.text } : null;
    case 'open-external':
      return isText(m.url) ? { type: 'open-external', url: m.url } : null;
    case 'save-file':
      return isText(m.name, 200) && isText(m.base64, 50_000_000) ? { type: 'save-file', name: m.name, base64: m.base64 } : null;
    case 'open-folder':
      return isText(m.dir) ? { type: 'open-folder', dir: m.dir } : null;
    case 'open-file':
      return isText(m.dir) && isText(m.path) ? { type: 'open-file', dir: m.dir, path: m.path } : null;
    case 'project-created':
      return isText(m.dir) ? { type: 'project-created', dir: m.dir, name: isText(m.name, 200) ? m.name : path.basename(m.dir) } : null;
    case 'run-finished': {
      if (!isText(m.dir))
        return null;
      const r = m.results as Record<string, unknown> | null;
      const results = r && typeof r === 'object' && ['passed', 'failed', 'skipped', 'flaky'].every(k => isCount(r[k]))
        ? { passed: r.passed as number, failed: r.failed as number, skipped: r.skipped as number, flaky: r.flaky as number, duration: typeof r.duration === 'string' ? r.duration : null }
        : null;
      return { type: 'run-finished', dir: m.dir, ok: m.ok === true, results };
    }
    default:
      return null;
  }
}

/** Only pages of the tool's own server (such as a test report) are opened in the browser. */
export function isServerPage(url: string, serverUrl: string): boolean {
  try {
    const target = new URL(url);
    return target.origin === new URL(serverUrl).origin && target.pathname.startsWith('/report/');
  } catch {
    return false;
  }
}

/** The full path of a file of a project, or null when the path leaves the project folder. */
export function fileInProject(dir: string, file: string): string | null {
  if (path.isAbsolute(file) || /^[a-zA-Z]:/.test(file))
    return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, file);
  return full.startsWith(root + path.sep) ? full : null;
}

/** A file name for the save dialog, without folders or characters Windows does not allow. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return clean || 'download';
}

/** The text of the status bar after a run. */
export function statusText(project: string, ok: boolean, results: TestResults | null): { text: string; tooltip: string } {
  if (!results)
    return { text: ok ? '$(pass) Tests passed' : '$(error) Tests failed', tooltip: `${project}: ${ok ? 'the tests passed' : 'the tests did not pass'}. Click to open the project home.` };
  const parts = [results.failed ? `${results.failed} failed` : '', `${results.passed} passed`, results.flaky ? `${results.flaky} flaky` : '', results.skipped ? `${results.skipped} skipped` : ''].filter(Boolean);
  const icon = results.failed || !ok ? '$(error)' : '$(pass)';
  return {
    text: `${icon} ${parts.join(', ')}`,
    tooltip: `${project}: ${parts.join(', ')}${results.duration ? ` in ${results.duration}` : ''}. Click to open the project home.`,
  };
}
