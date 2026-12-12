import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { browserName, browserPaths, cleanPick, findBrowser, Picker } from '../src/picker.ts';
import { seleniumLocator } from '../src/testcases.ts';
import { startServer } from '../src/server.ts';

const uiDir = path.join(import.meta.dirname, '../ui');
const script = fs.readFileSync(path.join(uiDir, 'picker-page.js'), 'utf8');

describe('element picker', () => {
  it('finds Chrome or Edge on each system', () => {
    const windows = browserPaths('win32', { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' });
    assert.equal(windows[0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    assert.ok(windows.includes('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'));
    assert.ok(browserPaths('darwin', { HOME: '/Users/a' }).includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
    assert.deepEqual(browserPaths('linux', { PATH: '/usr/bin' }).slice(0, 2), ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']);
    // The first one there wins; QA_BROWSER comes before all of them.
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    assert.equal(findBrowser('win32', { 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' }, f => f === edge), edge);
    assert.equal(findBrowser('linux', { PATH: '/usr/bin', QA_BROWSER: '/opt/chrome' }, f => f === '/opt/chrome'), '/opt/chrome');
    assert.equal(findBrowser('linux', { PATH: '/usr/bin', QA_BROWSER: '/nope' }, f => f !== '/nope'), null);
    assert.equal(findBrowser('linux', { PATH: '/usr/bin' }, () => false), null);
    assert.equal(browserName('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'), 'Edge');
    assert.equal(browserName('/usr/bin/google-chrome-stable'), 'Chrome');
    assert.equal(browserName('/snap/bin/chromium'), 'Chromium');
  });

  it('keeps only plain values from the page', () => {
    assert.deepEqual(cleanPick('{"kind":"pick","target":"role:button:Log in","name":"Log in button","frame":"","url":"https://a.test/","title":"Sign in"}'),
      { kind: 'pick', target: 'role:button:Log in', name: 'Log in button', frame: '', url: 'https://a.test/', title: 'Sign in' });
    // A scan: the elements of a page.
    assert.deepEqual(cleanPick(JSON.stringify({ kind: 'scan', url: 'https://a.test/', title: 'Shop', elements: [{ name: 'Buy button', target: '#buy' }, { name: 'x', target: '' }, 'nope', { name: '<b>', target: '#b' }] })),
      { kind: 'scan', name: '', target: '', frame: '', url: 'https://a.test/', title: 'Shop', elements: [{ name: 'Buy button', target: '#buy' }, { name: 'Element', target: '#b' }] });
    assert.equal(cleanPick(JSON.stringify({ kind: 'scan', elements: 'x' })), null);
    assert.equal(cleanPick(JSON.stringify({ kind: 'scan', elements: Array.from({ length: 400 }, (_, i) => ({ name: 'A', target: `#a${i}` })) }))!.elements!.length, 300);
    assert.equal(cleanPick('not json'), null);
    assert.equal(cleanPick('{"target":""}'), null);
    assert.equal(cleanPick(JSON.stringify({ target: 'x'.repeat(501) })), null);
    assert.equal(cleanPick(JSON.stringify({ target: 'a\nb' })), null);
    assert.equal(cleanPick(JSON.stringify({ target: '#a', name: '<img onerror=x>' }))!.name, 'Element');
    assert.equal(cleanPick(JSON.stringify({ target: '#a', name: 42, frame: {} }))!.frame, '');
  });

  it('opens only web addresses', async () => {
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const post = (route: string, body: unknown) => fetch(`${url.origin}${route}`, { method: 'POST', headers: { 'x-qa-token': url.searchParams.get('token')!, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'example.com', '', 42]) {
        const response = await post('/api/picker/open', { url: bad });
        assert.equal(response.status, 400, String(bad));
        assert.match((await response.json()).error, /http:\/\/ or https:\/\//);
      }
      assert.deepEqual(await (await post('/api/picker/picks', { after: 0 })).json(), { running: false, picks: [] });
      const scan = await post('/api/picker/scan', {});
      assert.equal(scan.status, 400);
      assert.match((await scan.json()).error, /Open a page with Pick from page first/);
      assert.equal((await post('/api/picker/close', {})).status, 200);
      const noToken = await fetch(`${url.origin}/api/picker/open`, { method: 'POST', body: '{"url":"https://a.test"}' });
      assert.equal(noToken.status, 403);
    } finally {
      await server.close();
    }
  });

  // Needs Chrome, Edge or Chromium: CI has Chrome.
  const browser = findBrowser();
  it('picks targets that find only the clicked element, with names', { skip: !browser && 'no Chrome or Edge here', timeout: 60_000 }, async () => {
    const page = `<!doctype html><html><head><meta charset="utf-8"><title>Demo</title></head><body>
      <h1>Demo login</h1>
      <form>
        <label for="u">Username</label><input id="u">
        <label>Password <input type="password" name="password"></label>
        <input placeholder="Search products">
        <label><input type="checkbox"> Remember me</label>
        <button type="submit"><span class="icon">*</span> Log in</button>
        <button type="button" data-testid="cancel-btn">Cancel</button>
        <a href="/help">Help</a> <a href="/help-center">Help center</a>
        <select aria-label="Country"><option>A</option></select>
      </form>
      <p role="status" id="message">You are logged in.</p>
      <ul class="cart"><li>One</li><li>Two</li></ul>
      <div class="css-1x2y3z"><span>Total</span><span>Total</span></div>
      <textarea id="APjFqb" name="q"></textarea>
      <section id="ti6dpd" class="gLFyf"><i class="RNNXgb"></i></section>
      <iframe id="editor" srcdoc="<button>Bold</button>"></iframe>
    </body></html>`;
    const site = http.createServer((_, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page);
    }).listen(0, '127.0.0.1');
    await new Promise(done => site.once('listening', done));
    const picker = new Picker({ script, headless: true, browser: browser! });
    try {
      await picker.open(`http://127.0.0.1:${(site.address() as { port: number }).port}/`);
      // The picker is added to the page and the frame, and the page can send picks to the tool.
      const ready = `!!window.__qaPicker && !!document.querySelector('#editor').contentWindow.__qaPicker
        && Object.getOwnPropertyNames(window).some(k => /^__qaPick_[0-9a-f]+$/.test(k) && typeof window[k] === 'function')`;
      for (let tries = 0; !(await picker.evaluate(ready)); tries++) {
        assert.ok(tries < 100, 'the picker was not added to the page');
        await new Promise(done => setTimeout(done, 100));
      }
      const expected: [string, string, string][] = [
        ['h1', 'Demo login heading', 'role:heading:Demo login'],
        ['#u', 'Username field', 'label:Username'],
        ['input[name=password]', 'Password field', 'label:Password'],
        ['input[placeholder]', 'Search products field', 'placeholder:Search products'],
        // A click on a label means its field.
        ['label:has(input[type=checkbox])', 'Remember me checkbox', 'label:Remember me'],
        // A click on the icon in a button means the button.
        ['button[type=submit] .icon', 'Log in button', 'role:button:* Log in'],
        ['[data-testid]', 'Cancel button', 'testid:cancel-btn'],
        // "Help" is also in "Help center", so the link is found by its address.
        ['a[href="/help"]', 'Help link', 'a[href="/help"]'],
        ['a[href="/help-center"]', 'Help center link', 'role:link:Help center'],
        ['select', 'Country dropdown', 'label:Country'],
        ['#message', 'You are logged in text', 'text:You are logged in.'],
        ['.cart li:nth-child(2)', 'Two text', 'text:Two'],
        // Two of the same text, in a box with a made-up class: a path, never the class.
        ['.css-1x2y3z span:nth-child(2)', 'Total text', 'div > span:nth-of-type(2)'],
        // Ids and classes that a build made up, as on Google's search page, are not used.
        ['#APjFqb', 'Q field', 'textarea[name="q"]'],
        ['#ti6dpd i', 'Text', 'section > i'],
      ];
      for (const [selector] of expected)
        await picker.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      await picker.evaluate(`document.querySelector('#editor').contentDocument.querySelector('button').click()`);
      let picks = await picker.picksAfter(0, 5000);
      for (let tries = 0; picks.length < expected.length + 1 && tries < 50; tries++) {
        await new Promise(done => setTimeout(done, 100));
        picks = await picker.picksAfter(0, 0);
      }
      assert.deepEqual(picks.map(p => [p.name, p.target]), [...expected.map(([, name, target]) => [name, target]), ['Bold button', 'role:button:Bold']]);
      assert.equal(picks.at(-1)!.frame, 'css:iframe#editor');
      assert.ok(picks.every(p => p.frame || p.url.startsWith('http://127.0.0.1:')));

      // Selenium finds the same element with the locator the projects get for the target.
      for (const [selector, , target] of expected) {
        const locator = seleniumLocator(target);
        const found = locator.kind === 'css'
          ? `document.querySelectorAll(${JSON.stringify(locator.value)})`
          : `(r => Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i)))(document.evaluate(${JSON.stringify(locator.value)}, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null))`;
        const clicked = `(el => el.localName === 'label' ? el.control : el.closest('button, a[href], input, select, textarea, [data-testid]') || el)(document.querySelector(${JSON.stringify(selector)}))`;
        assert.equal(await picker.evaluate(`(list => list.length === 1 && list[0] === ${clicked})(Array.from(${found}))`), true, `${target} finds only ${selector}`);
      }

      // A scan lists the elements of the page, each with a target and a name.
      assert.equal(await picker.scan(), true);
      let scans = await picker.picksAfter(picks.at(-1)!.id, 5000);
      for (let tries = 0; !scans.length && tries < 50; tries++) {
        await new Promise(done => setTimeout(done, 100));
        scans = await picker.picksAfter(picks.at(-1)!.id, 0);
      }
      assert.equal(scans.length, 1);
      assert.equal(scans[0].kind, 'scan');
      assert.equal(scans[0].title, 'Demo');
      const found = scans[0].elements!.map(e => `${e.name} = ${e.target}`);
      for (const expect of ['Demo login heading = role:heading:Demo login', 'Username field = label:Username', 'Remember me checkbox = label:Remember me',
        'Log in button = role:button:* Log in', 'Cancel button = testid:cancel-btn', 'Help link = a[href="/help"]', 'Country dropdown = label:Country', 'You are logged in text = text:You are logged in.'])
        assert.ok(found.includes(expect), `${expect} in ${found.join(', ')}`);
      // A label of a field is the field; names are not repeated.
      assert.ok(!found.some(f => /^Username text/.test(f)));
      assert.equal(new Set(scans[0].elements!.map(e => e.name)).size, scans[0].elements!.length);

      // Paused with Esc, clicks reach the page again.
      await picker.evaluate(`dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      await picker.evaluate(`document.querySelector('h1').click()`);
      assert.deepEqual(await picker.picksAfter(scans[0].id, 500), []);
    } finally {
      picker.stop();
      site.close();
    }
  });
});
