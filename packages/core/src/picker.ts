// The element picker: opens a page in the Chrome or Edge that is on this computer, with a profile
// of its own, and sends back each element the user clicks there as a target and a name.
// It talks to the browser with the Chrome DevTools Protocol over Node's own WebSocket, so it needs
// no package and no browser download.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * An element the user clicked (kind pick), or the elements of a whole page (kind scan, in
 * `elements`), with the address and title of the page.
 */
/** What the targets of named elements find on the page in the picker window. */
export interface ElementCheck {
  url: string;
  title: string;
  /** For each target: the elements found, how many are shown, the frames they are in (none: the page), and whether the target is not valid. */
  results: Array<{ target: string, count: number, shown: number, frames: string[], error: boolean }>;
}

export interface PickedElement {
  /** A number that counts up, so the page asks only for newer picks. */
  id: number;
  /** pick: an element was clicked; scan: the elements of a page; step: a recorded step; mode: the window stopped recording. */
  kind: 'pick' | 'scan' | 'step' | 'mode';
  name: string;
  target: string;
  /** The iframe the element is in, as a target, or '' on the page itself. */
  frame: string;
  url: string;
  title: string;
  elements?: { name: string, target: string }[];
  /** A recorded step: its action, and the text typed, the option chosen or the address opened. */
  action?: string;
  value?: string;
  /** dragTo: the element it was dropped on. */
  drop?: { name: string, target: string };
}

/** The steps that the recorder writes. */
export const recordedActions = ['open', 'click', 'fill', 'select', 'check', 'uncheck', 'press', 'expectText', 'hover', 'dragTo', 'upload'];

/** Where Chrome, Edge and Chromium are installed, for each system, in the order the picker tries them. */
export function browserPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean) as string[];
    return [
      ...roots.map(root => path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...roots.map(root => path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ...roots.map(root => path.win32.join(root, 'Chromium', 'Application', 'chrome.exe')),
    ];
  }
  if (platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].flatMap(app => [
      `/Applications/${app}.app/Contents/MacOS/${app}`,
      path.posix.join(env.HOME ?? '', `Applications/${app}.app/Contents/MacOS/${app}`),
    ]);
  }
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
  const dirs = (env.PATH ?? '').split(':').filter(Boolean);
  return [...names.flatMap(name => dirs.map(dir => path.posix.join(dir, name))), '/snap/bin/chromium'];
}

/** Chrome, Edge or Chromium, for messages. */
export function browserName(file: string): string {
  const name = path.basename(file.replace(/\\/g, '/')).toLowerCase();
  return /edge/.test(name) ? 'Edge' : /chromium/.test(name) ? 'Chromium' : /chrome/.test(name) ? 'Chrome' : path.basename(file);
}

/** The browser to open: QA_BROWSER when it is set, else the first Chrome, Edge or Chromium found. */
export function findBrowser(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists = (file: string) => fs.existsSync(file)): string | null {
  if (env.QA_BROWSER)
    return exists(env.QA_BROWSER) ? env.QA_BROWSER : null;
  return browserPaths(platform, env).find(exists) ?? null;
}

const maxPicks = 500;
const namePattern = /^[A-Za-z][A-Za-z0-9 _-]{0,59}$/;

/** Checks what the page sent: it can be any page on the web, so only plain, short values are kept. */
export function cleanPick(payload: string): Omit<PickedElement, 'id'> | null {
  let raw: any;
  try {
    raw = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object')
    return null;
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value) ? value : null;
  const element = (value: any) => {
    const target = text(value?.target, 500)?.trim();
    if (!target)
      return null;
    const name = text(value.name, 60)?.trim() ?? '';
    return { name: namePattern.test(name) ? name : 'Element', target };
  };
  const page = { url: text(raw.url, 500) ?? '', title: text(raw.title, 200)?.trim() ?? '' };
  if (raw.kind === 'mode')
    return raw.mode === 'pick' ? { kind: 'mode', name: '', target: '', frame: '', url: '', title: '' } : null;
  if (raw.kind === 'step') {
    if (!recordedActions.includes(raw.action))
      return null;
    const value = typeof raw.value === 'string' && raw.value.length <= 2000 && !/[\u0000-\u0008\u000b-\u001f]/.test(raw.value) ? raw.value : null;
    if (value === null)
      return null;
    if (raw.action === 'open')
      return /^https?:\/\//i.test(value) ? { kind: 'step', action: 'open', value, name: '', target: '', frame: '', ...page } : null;
    const step = element(raw);
    if (!step)
      return null;
    // A drag says where it was dropped, as an element of its own.
    if (raw.action === 'dragTo') {
      const drop = element(raw.drop);
      return drop ? { kind: 'step', action: 'dragTo', value: drop.target, drop, ...step, frame: text(raw.frame, 300)?.trim() ?? '', ...page } : null;
    }
    return { kind: 'step', action: raw.action, value, ...step, frame: text(raw.frame, 300)?.trim() ?? '', ...page };
  }
  if (raw.kind === 'scan') {
    if (!Array.isArray(raw.elements))
      return null;
    const elements = raw.elements.slice(0, 300).map(element).filter((e: unknown) => e !== null);
    return { kind: 'scan', name: '', target: '', frame: '', ...page, elements };
  }
  const picked = element(raw);
  if (!picked)
    return null;
  return { kind: 'pick', ...picked, frame: text(raw.frame, 300)?.trim() ?? '', ...page };
}

/** A WebSocket to the browser, with a request for each CDP command and its answer. */
class Cdp {
  private next = 1;
  private waiting = new Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>();
  private handlers: ((method: string, params: any, sessionId?: string) => void)[] = [];
  private socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const waiter = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error)
          waiter?.reject(new Error(message.error.message));
        else
          waiter?.resolve(message.result);
      } else {
        for (const handler of this.handlers)
          handler(message.method, message.params, message.sessionId);
      }
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.waiting.values())
        waiter.reject(new Error('The browser closed.'));
      this.waiting.clear();
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not connect to the browser.')), { once: true });
    });
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(handler: (method: string, params: any, sessionId?: string) => void) {
    this.handlers.push(handler);
  }

  close() {
    this.socket.close();
  }
}

export interface PickerOptions {
  /** The in-page script, from ui/picker-page.js. */
  script: string;
  browser?: string;
  /** For tests: no window. */
  headless?: boolean;
}

/** One picker session: a browser window and the elements picked in it. */
export class Picker {
  readonly picks: PickedElement[] = [];
  running = false;
  browser = '';
  private child: ChildProcess | null = null;
  private cdp: Cdp | null = null;
  private profile = '';
  private listeners = new Set<() => void>();
  private attached = new Set<string>();
  private sessions: string[] = [];
  /** The pages and frames of each tab, as the browser numbers them. */
  private contexts = new Map<string, Set<number>>();
  private binding = `__qaPick_${randomBytes(6).toString('hex')}`;
  /** Recording goes on in the pages that a recorded click opens. */
  private mode: 'pick' | 'record' = 'pick';
  private nextId = 1;

  private options: PickerOptions;

  constructor(options: PickerOptions) {
    this.options = options;
  }

  /** Opens the page: in a new browser window, or in a new tab of the window that is open. */
  async open(url: string): Promise<void> {
    if (this.running && this.cdp) {
      await this.cdp.send('Target.createTarget', { url });
      return;
    }
    const browser = this.options.browser ?? findBrowser();
    if (!browser)
      throw new Error('Chrome or Edge was not found on this computer. Install Google Chrome, or set QA_BROWSER to the path of a Chrome, Edge or Chromium.');
    this.browser = browser;
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-picker-'));
    const args = [
      `--user-data-dir=${this.profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
      '--disable-sync', '--disable-features=Translate,msEdgeSidebarV2,msHubApps', '--window-size=1280,900',
      // QA_PICKER_HEADLESS=1: no window, for checks of the tool itself.
      ...(this.options.headless ?? process.env.QA_PICKER_HEADLESS === '1' ? ['--headless=new'] : []),
      ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : []),
      url,
    ];
    const child = spawn(browser, args, { stdio: 'ignore' });
    this.child = child;
    this.running = true;
    // The window closes with the tool.
    const kill = () => child.kill();
    process.once('exit', kill);
    child.on('exit', () => {
      process.off('exit', kill);
      this.ended();
    });
    child.on('error', () => this.ended());
    try {
      const port = await this.debuggingPort();
      this.cdp = await Cdp.connect(`ws://127.0.0.1:${port.port}${port.path}`);
      await this.watch();
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  /** The browser writes its port to the profile once it listens. */
  private async debuggingPort(): Promise<{ port: string, path: string }> {
    const file = path.join(this.profile, 'DevToolsActivePort');
    for (let waited = 0; waited < 20_000; waited += 100) {
      if (!this.running)
        throw new Error(`${path.basename(this.browser)} closed before it opened the page.`);
      if (fs.existsSync(file)) {
        const [port, wsPath] = fs.readFileSync(file, 'utf8').split('\n').map(line => line.trim());
        if (port && wsPath)
          return { port, path: wsPath };
      }
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`${path.basename(this.browser)} did not open. Close it if it is stuck, and try again.`);
  }

  /** Adds the picker to each tab, now and when one opens. */
  private async watch() {
    const cdp = this.cdp!;
    cdp.on((method, params, sessionId) => {
      if (method === 'Target.targetCreated' && params.targetInfo.type === 'page')
        void this.attach(params.targetInfo.targetId);
      if (method === 'Runtime.bindingCalled' && params.name === this.binding && sessionId)
        this.received(params.payload);
      // Each page and frame, also the ones that loaded before the picker was added.
      // The browser can miss the binding in a page that loads while the picker is added, so each
      // page and frame gets it here too.
      if (method === 'Runtime.executionContextDestroyed' && sessionId)
        this.contexts.get(sessionId)?.delete(params.executionContextId);
      if (method === 'Runtime.executionContextsCleared' && sessionId)
        this.contexts.get(sessionId)?.clear();
      if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault && sessionId) {
        const contextId = params.context.id;
        if (!this.contexts.has(sessionId))
          this.contexts.set(sessionId, new Set());
        this.contexts.get(sessionId)!.add(contextId);
        void cdp.send('Runtime.addBinding', { name: this.binding, executionContextId: contextId }, sessionId).catch(() => {})
          .then(() => cdp.send('Runtime.evaluate', { expression: this.source(), contextId }, sessionId))
          .then(() => this.mode === 'record' ? cdp.send('Runtime.evaluate', { expression: `window[${JSON.stringify(`${this.binding}Mode`)}]?.('record', true)`, contextId }, sessionId) : null)
          .catch(() => {});
      }
    });
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    const { targetInfos } = await cdp.send('Target.getTargets');
    await Promise.all(targetInfos.filter((t: any) => t.type === 'page').map((t: any) => this.attach(t.targetId)));
  }

  private source() {
    return `${this.options.script}(${JSON.stringify(this.binding)});`;
  }

  private async attach(targetId: string) {
    if (this.attached.has(targetId) || !this.cdp)
      return;
    this.attached.add(targetId);
    const cdp = this.cdp;
    try {
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      this.sessions.push(sessionId);
      await cdp.send('Runtime.addBinding', { name: this.binding }, sessionId);
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: this.source() }, sessionId);
      // Lists the pages and frames that are there now (see watch).
      await cdp.send('Runtime.enable', {}, sessionId);
    } catch {
      // The tab closed while the picker was added.
    }
  }

  private received(payload: string) {
    const pick = cleanPick(payload);
    if (!pick)
      return;
    if (pick.kind === 'mode')
      this.mode = 'pick';
    this.picks.push({ id: this.nextId++, ...pick });
    if (this.picks.length > maxPicks)
      this.picks.splice(0, this.picks.length - maxPicks);
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners)
      listener();
    this.listeners.clear();
  }

  /** The picks after `after`; waits up to `wait` ms for one when there is none yet. */
  async picksAfter(after: number, wait = 25_000): Promise<PickedElement[]> {
    const newer = () => this.picks.filter(p => p.id > after);
    if (newer().length || !this.running || wait <= 0)
      return newer();
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      this.listeners.add(done);
    });
    return newer();
  }

  private ended() {
    if (!this.running)
      return;
    this.running = false;
    this.cdp?.close();
    this.cdp = null;
    this.child = null;
    this.attached.clear();
    this.sessions = [];
    this.removeProfile();
    this.notify();
  }

  private removeProfile() {
    const profile = this.profile;
    if (!profile)
      return;
    this.profile = '';
    // The browser may hold its files a moment after it exits.
    const remove = (tries: number) => {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
      } catch {
        if (tries > 0)
          setTimeout(() => remove(tries - 1), 500).unref();
      }
    };
    setTimeout(() => remove(10), 300).unref();
  }

  /** Scans the tab that is in front: its elements come as a pick of kind scan. False when no tab can be scanned. */
  /** Starts recording in every tab, each with a step that opens its page (the page keeps the first), or stops it. */
  async setMode(mode: 'pick' | 'record'): Promise<boolean> {
    if (!this.cdp)
      return false;
    this.mode = mode;
    const call = `window[${JSON.stringify(`${this.binding}Mode`)}]`;
    let any = false;
    for (const sessionId of [...this.sessions].reverse()) {
      try {
        const { result } = await this.cdp.send('Runtime.evaluate', {
          expression: `typeof ${call} === 'function' ? (${call}(${JSON.stringify(mode)}), true) : false`, returnByValue: true,
        }, sessionId);
        any ||= result.value === true;
      } catch {
        // A closed tab.
      }
    }
    return any;
  }

  /** While recording: the next click in the window adds a check of the element's text, or a hover over it. */
  async checkNext(mode: 'expectText' | 'hover' = 'expectText'): Promise<boolean> {
    if (!this.cdp)
      return false;
    const call = `window[${JSON.stringify(`${this.binding}Check`)}]`;
    for (const sessionId of [...this.sessions].reverse()) {
      try {
        const { result } = await this.cdp.send('Runtime.evaluate', { expression: `typeof ${call} === 'function' && ${call}(${JSON.stringify(mode)}) === true`, returnByValue: true }, sessionId);
        if (result.value === true)
          return true;
      } catch {
        // A closed tab.
      }
    }
    return false;
  }

  async scan(): Promise<boolean> {
    if (!this.cdp)
      return false;
    const call = `window[${JSON.stringify(`${this.binding}Scan`)}]`;
    // The tab in front is visible; the others are not.
    for (const sessionId of [...this.sessions].reverse()) {
      try {
        const { result } = await this.cdp.send('Runtime.evaluate', {
          expression: `document.visibilityState === 'visible' && typeof ${call} === 'function' ? (${call}(), true) : false`, returnByValue: true,
        }, sessionId);
        if (result.value === true)
          return true;
      } catch {
        // A closed tab.
      }
    }
    return false;
  }

  /**
   * What each target finds in the tab in front, in the page and its frames: how many elements,
   * how many of them are shown, and the frames they are in. Null when no page can be checked.
   */
  async count(targets: string[]): Promise<ElementCheck | null> {
    if (!this.cdp)
      return null;
    const call = `window[${JSON.stringify(`${this.binding}Count`)}]`;
    const expression = `typeof ${call} === 'function' ? ${call}(${JSON.stringify(targets)}) : null`;
    // The tab in front is visible; else the newest tab.
    const sessions = [...this.sessions].reverse();
    let front = sessions[0];
    for (const sessionId of sessions) {
      try {
        const { result } = await this.cdp.send('Runtime.evaluate', { expression: 'document.visibilityState', returnByValue: true }, sessionId);
        if (result.value === 'visible') {
          front = sessionId;
          break;
        }
      } catch {
        // A closed tab.
      }
    }
    if (!front)
      return null;
    const check: ElementCheck = { url: '', title: '', results: targets.map(target => ({ target, count: 0, shown: 0, frames: [], error: false })) };
    let any = false;
    for (const contextId of this.contexts.get(front) ?? []) {
      let found: any;
      try {
        found = (await this.cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true }, front)).result.value;
      } catch {
        continue;
      }
      if (!found || !Array.isArray(found.counts))
        continue;
      any = true;
      if (found.top) {
        check.url = String(found.url ?? '');
        check.title = String(found.title ?? '');
      }
      found.counts.forEach((counted: any, i: number) => {
        const result = check.results[i];
        if (!result)
          return;
        if (counted.count < 0) {
          result.error = true;
          return;
        }
        result.count += counted.count;
        result.shown += counted.shown;
        if (counted.count > 0 && !found.top)
          result.frames.push(String(found.frame || 'iframe'));
      });
    }
    return any ? check : null;
  }

  /** For tests: runs JavaScript in the first tab and returns its value. */
  async evaluate(expression: string): Promise<unknown> {
    if (!this.cdp || !this.sessions.length)
      throw new Error('No page is open.');
    const { result, exceptionDetails } = await this.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.sessions[0]);
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** Closes the browser window. */
  stop() {
    const child = this.child;
    const cdp = this.cdp;
    if (cdp)
      void cdp.send('Browser.close').catch(() => {});
    if (child)
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, 2000).unref();
    this.ended();
  }
}
