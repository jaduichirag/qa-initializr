// The element picker, as it runs in the page that the picker opened in Chrome or Edge.
// The tool adds it to every page and frame, and calls it with the name of the binding that sends
// each picked element back to the tool. It never runs in the tool's own page.
(function (binding) {
  'use strict';
  if (window.__qaPicker)
    return;
  window.__qaPicker = true;

  const top = window === window.top;
  // The binding is looked up at each click. The browser may not add it to a frame that loaded
  // early, so a frame sends through the page it is in when it can.
  const send = payload => {
    for (const w of [window, window.parent, window.top]) {
      try {
        if (typeof w[binding] === 'function') {
          w[binding](payload);
          return;
        }
      } catch {
        // A frame from another site.
      }
    }
  };

  // ---------- What the element is called ----------

  const norm = text => String(text ?? '').replace(/\s+/g, ' ').trim();
  const lower = text => norm(text).toLowerCase();
  const visibleText = el => norm(el.innerText ?? el.textContent);

  /** The role that the picker uses for a target, when Playwright and Selenium both find the element by it. */
  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').trim().split(/\s+/)[0].toLowerCase();
    if (explicit)
      return explicit;
    const tag = el.localName;
    if (tag === 'button')
      return 'button';
    if (tag === 'input' && ['submit', 'button', 'reset'].includes(el.type))
      return 'button';
    if (tag === 'a' && el.hasAttribute('href'))
      return 'link';
    if (/^h[1-6]$/.test(tag))
      return 'heading';
    return '';
  }

  /** The name of a button, link or heading: its aria-label, its text or its value. */
  function roleName(el) {
    const label = norm(el.getAttribute('aria-label'));
    if (label)
      return label;
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && document.getElementById(id)).filter(Boolean);
    if (labelledBy.length)
      return norm(labelledBy.map(visibleText).join(' '));
    if (el.localName === 'input')
      return norm(el.value);
    return visibleText(el);
  }

  const fieldTags = ['input', 'select', 'textarea'];
  /** The text of each label of a field. */
  function labelsOf(el) {
    const texts = [];
    if (el.labels)
      for (const label of el.labels)
        texts.push(visibleText(label));
    const aria = norm(el.getAttribute('aria-label'));
    if (aria)
      texts.push(aria);
    return texts.filter(Boolean);
  }

  // ---------- Targets that find only this element ----------

  const all = selector => Array.from(document.querySelectorAll(selector));
  const only = (list, el) => list.length === 1 && list[0] === el;
  const cssString = text => `"${String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

  // Playwright matches a name or label that contains the text, in any case; Selenium needs it
  // all, in the same case. A target is used only when both find just this element.
  function byTestId(el) {
    const id = el.getAttribute('data-testid');
    if (id && only(all(`[data-testid=${cssString(id)}]`), el))
      return `testid:${id}`;
    return null;
  }

  function byRole(el) {
    // Roles that every language has (Java and C# have them as AriaRole values). Fields are found
    // by their label instead, as Selenium has no role for them.
    const role = roleOf(el);
    if (!['button', 'link', 'heading', 'tab', 'menuitem', 'option'].includes(role))
      return null;
    const name = roleName(el);
    if (!name || name.length > 80)
      return null;
    const same = all('button, input, a[href], h1, h2, h3, h4, h5, h6, [role]').filter(other => roleOf(other) === role && lower(roleName(other)).includes(lower(name)));
    if (!only(same, el))
      return null;
    // Selenium compares the whole text, the aria-label or the value.
    const exact = [visibleText(el), norm(el.getAttribute('aria-label')), el.localName === 'input' ? norm(el.value) : ''];
    if (!exact.includes(name))
      return null;
    return `role:${role}:${name}`;
  }

  function byLabel(el) {
    if (!fieldTags.includes(el.localName))
      return null;
    for (const label of labelsOf(el)) {
      if (label.length > 80)
        continue;
      const same = all('input, select, textarea, [aria-label]').filter(other => labelsOf(other).some(text => text.toLowerCase().includes(label.toLowerCase())));
      if (only(same, el))
        return `label:${label}`;
    }
    return null;
  }

  function byPlaceholder(el) {
    const text = norm(el.getAttribute('placeholder'));
    if (!text || text !== el.getAttribute('placeholder'))
      return null;
    const same = all('[placeholder]').filter(other => lower(other.getAttribute('placeholder')).includes(text.toLowerCase()));
    return only(same, el) ? `placeholder:${text}` : null;
  }

  /** Text, for elements that are only text, such as a message or a title. */
  function byText(el) {
    if (el.children.length || fieldTags.includes(el.localName))
      return null;
    const text = visibleText(el);
    if (!text || text.length > 60)
      return null;
    // The smallest elements that contain the text, as both tools find them.
    const holders = all('body *').filter(other => !['script', 'style', 'noscript', 'template'].includes(other.localName)
      && lower(other.textContent).includes(text.toLowerCase())
      && !Array.from(other.children).some(child => lower(child.textContent).includes(text.toLowerCase())));
    return only(holders, el) ? `text:${text}` : null;
  }

  /**
   * A part of a name that a build made up, such as ti6dpd, APjFqb or gLFyf: a digit between letters,
   * or almost no vowels. Words that people write, such as loginButton or nav, have vowels.
   */
  const randomPart = part => {
    if (/[a-z]\d+[a-z]/i.test(part))
      return true;
    const letters = part.replace(/[^A-Za-z]/g, '');
    return letters.length >= 4 && letters.replace(/[^aeiouAEIOU]/g, '').length / letters.length < 0.2;
  };
  /** An id or class that a build made, such as css-1x2y3z, ember123 or ti6dpd, changes from one build to the next. */
  const madeUp = name => /\d{3,}|^[a-z]{1,3}-[a-z0-9]{5,}$|[A-Z0-9]{6,}|__|^(ng|css|sc|jsx|svelte|emotion)-|:/.test(name) || name.length > 40
    || name.split(/[-_.\s]+/).some(randomPart);
  const stateClass = /^(is-|has-)|^(active|hover|focus|focused|selected|open|disabled|visible|hidden|show|ng-.*)$/;

  function byCss(el) {
    if (el.id && !madeUp(el.id) && /^[A-Za-z][\w-]*$/.test(el.id) && only(all(`#${el.id}`), el))
      return `#${el.id}`;
    for (const attribute of ['name', 'href', 'title', 'alt', 'aria-label']) {
      const value = el.getAttribute(attribute);
      if (value && value.length <= 80 && !madeUp(value.replace(/[/.?=&#-]/g, ' ').replace(/\s+/g, '')) && only(all(`${el.localName}[${attribute}=${cssString(value)}]`), el))
        return `${el.localName}[${attribute}=${cssString(value)}]`;
    }
    const parts = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && node !== document.documentElement && depth < 6; depth++) {
      let part = node.localName;
      if (node.id && !madeUp(node.id) && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        const selector = parts.join(' > ');
        if (only(all(selector), el))
          return selector;
        node = node.parentElement;
        continue;
      }
      const classes = Array.from(node.classList).filter(c => /^[A-Za-z][\w-]*$/.test(c) && !madeUp(c) && !stateClass.test(c)).slice(0, 2);
      part += classes.map(c => `.${c}`).join('');
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(child => child.localName === node.localName);
        if (siblings.length > 1 && !classes.length)
          part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const selector = parts.join(' > ');
      // Only a tag and a count, such as span:nth-of-type(2), breaks at the first change to the page.
      if ((parts.length > 1 || /[#.[]/.test(selector)) && only(all(selector), el))
        return selector;
      node = parent;
    }
    return null;
  }

  function byXpath(el) {
    const steps = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const same = node.parentElement ? Array.from(node.parentElement.children).filter(child => child.localName === node.localName) : [node];
      steps.unshift(same.length > 1 ? `${node.localName}[${same.indexOf(node) + 1}]` : node.localName);
    }
    return `xpath://${steps.join('/')}`;
  }

  // ---------- A name such as "Log in button" ----------

  function kindOf(el) {
    const role = roleOf(el);
    if (el.localName === 'select' || role === 'combobox' || role === 'listbox')
      return 'dropdown';
    if (el.localName === 'input' && el.type === 'checkbox' || role === 'checkbox' || role === 'switch')
      return 'checkbox';
    if (el.localName === 'input' && el.type === 'radio' || role === 'radio')
      return 'option';
    if (el.localName === 'input' && el.type === 'file')
      return 'upload';
    if (fieldTags.includes(el.localName) && !['submit', 'button', 'reset', 'image'].includes(el.type) || role === 'textbox' || el.isContentEditable)
      return 'field';
    if (role === 'button' || el.localName === 'input')
      return 'button';
    if (role === 'link')
      return 'link';
    if (role === 'heading')
      return 'heading';
    if (role === 'tab')
      return 'tab';
    if (el.localName === 'img' || role === 'img')
      return 'image';
    if (el.localName === 'iframe')
      return 'frame';
    if (['ul', 'ol', 'table', 'tbody'].includes(el.localName) || role === 'list' || role === 'table' || role === 'grid')
      return 'list';
    return 'text';
  }

  function nameFor(el) {
    const kind = kindOf(el);
    const base = (fieldTags.includes(el.localName) ? labelsOf(el)[0] || el.getAttribute('placeholder') || el.name : '')
      || norm(el.getAttribute('aria-label')) || (el.localName === 'img' ? el.alt : '') || roleName(el) || el.getAttribute('data-testid') || el.title || el.id || '';
    let words = norm(String(base).replace(/[^A-Za-z0-9 _-]+/g, ' ')).split(' ').filter(Boolean).slice(0, 5).join(' ');
    words = words.replace(/^[^A-Za-z]+/, '');
    if (words.length > 45)
      words = words.slice(0, 45).trim();
    if (!words)
      return kind[0].toUpperCase() + kind.slice(1);
    const name = new RegExp(`\\b${kind}$`, 'i').test(words) ? words : `${words} ${kind}`;
    return name[0].toUpperCase() + name.slice(1);
  }

  /** The element that a click means: the button around an icon, or the field of a label. */
  function intended(el) {
    if (el.localName === 'label' && el.control)
      return el.control;
    return el.closest('button, a[href], input, select, textarea, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [data-testid]') || el;
  }

  function describe(el) {
    const target = byTestId(el) || byRole(el) || byLabel(el) || byPlaceholder(el) || byText(el) || byCss(el) || byXpath(el);
    return { target, name: nameFor(el) };
  }

  /** The iframe that this page is in, as a target, when its parent page can be read. */
  function frameTarget() {
    if (top)
      return '';
    try {
      const frame = window.frameElement;
      if (!frame)
        return 'iframe';
      const id = frame.id && !madeUp(frame.id) ? `#${frame.id}` : '';
      if (id)
        return `css:iframe${id}`;
      const name = frame.getAttribute('name');
      if (name)
        return `css:iframe[name=${cssString(name)}]`;
      const title = frame.getAttribute('title');
      return title ? `css:iframe[title=${cssString(title)}]` : 'iframe';
    } catch {
      return 'iframe';
    }
  }

  /** The title of the page, also from inside a frame. */
  function pageTitle() {
    try {
      return norm(window.top.document.title).slice(0, 200);
    } catch {
      return norm(document.title).slice(0, 200);
    }
  }

  // ---------- Scan: every element that a test may use ----------

  const scanned = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [role=menuitem], [role=option], [role=radio], [role=textbox], [role=combobox], [contenteditable=true], [data-testid], h1, h2, h3, [role=heading], [role=status], [role=alert], label:not(:has(input, select, textarea)), img[alt]';

  function shown(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1)
      return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  }

  /** The elements of this page, each with a target and a name. Names are made different, such as Delete button 2. */
  function scan() {
    const found = [];
    const targets = new Set();
    const names = new Map();
    for (const el of all(scanned)) {
      if (found.length >= 200)
        break;
      if (host.contains(el) || !shown(el))
        continue;
      // A label of a field is found as the field.
      if (el.localName === 'label' && el.control)
        continue;
      const { target, name } = describe(el);
      if (targets.has(target))
        continue;
      targets.add(target);
      const key = name.toLowerCase();
      const count = (names.get(key) ?? 0) + 1;
      names.set(key, count);
      found.push({ target, name: count > 1 ? `${name.slice(0, 55)} ${count}` : name });
    }
    send(JSON.stringify({ kind: 'scan', elements: found, url: location.href.slice(0, 500), title: pageTitle() }));
    return found.length;
  }
  if (top)
    window[`${binding}Scan`] = scan;

  // ---------- Check: what each target finds on this page ----------

  /** The role of an element as Playwright sees it, also for fields, such as checkbox or textbox. */
  function anyRoleOf(el) {
    const role = roleOf(el);
    if (role)
      return role;
    const tag = el.localName;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (tag === 'input')
      return { checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox' }[type] ?? (['hidden', 'file', 'image', 'color', 'date'].includes(type) ? '' : 'textbox');
    return { textarea: 'textbox', select: el.multiple || el.size > 1 ? 'listbox' : 'combobox', option: 'option', img: el.getAttribute('alt') === '' ? '' : 'img',
      li: 'listitem', ul: 'list', ol: 'list', nav: 'navigation', table: 'table', tr: 'row', td: 'cell', th: 'columnheader', dialog: 'dialog', form: 'form', main: 'main' }[tag] ?? '';
  }

  /** The elements that a target finds, as the generated tests find them. Throws when the target is not valid. */
  function matches(target) {
    const text = String(target).trim();
    const match = /^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$/i.exec(text);
    const by = match ? match[1].toLowerCase() : 'css';
    const value = (match ? match[2] : text).trim();
    const mine = el => !host.contains(el);
    const has = (haystack, needle) => lower(haystack).includes(needle.toLowerCase());
    if (by === 'css')
      return all(value).filter(mine);
    if (by === 'xpath') {
      const result = document.evaluate(value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const found = [];
      for (let i = 0; i < result.snapshotLength; i++)
        if (result.snapshotItem(i).nodeType === 1)
          found.push(result.snapshotItem(i));
      return found.filter(mine);
    }
    if (by === 'testid')
      return all(`[data-testid=${cssString(value)}]`).filter(mine);
    if (by === 'placeholder')
      return all('[placeholder]').filter(el => has(el.getAttribute('placeholder'), value));
    if (by === 'label')
      return all('input, select, textarea, [aria-label], [aria-labelledby]').filter(el => labelsOf(el).some(label => has(label, value)));
    if (by === 'text')
      return all('body *').filter(el => mine(el) && !['script', 'style', 'noscript', 'template'].includes(el.localName)
        && has(el.textContent, value) && !Array.from(el.children).some(child => has(child.textContent, value)));
    // role:button:Log in, or role:navigation with no name.
    const [role, ...rest] = value.split(':');
    const name = rest.join(':').trim();
    return all('*').filter(el => mine(el) && anyRoleOf(el) === role.trim().toLowerCase()
      && (!name || [roleName(el), ...labelsOf(el), norm(el.getAttribute('alt')), norm(el.getAttribute('title'))].some(candidate => has(candidate, name))));
  }

  window[`${binding}Count`] = targets => ({
    top, frame: frameTarget(), url: location.href.slice(0, 500), title: pageTitle(),
    counts: targets.map(target => {
      try {
        const found = matches(target);
        return { count: found.length, shown: found.filter(shown).length };
      } catch {
        return { count: -1, shown: 0 };
      }
    }),
  });

  // ---------- The highlight and the bar on the page ----------

  let picking = true;
  // Recording: the page works as usual, and each click, typed text and choice becomes a step.
  let recording = false;
  // The next click adds a check of the element's text (expectText), or a hover over it (hover), instead of a click.
  let nextClick = '';
  const fromTop = (name, fallback) => {
    try {
      return window.top[name] ?? fallback;
    } catch {
      return fallback;
    }
  };
  const isRecording = () => top ? recording : fromTop('__qaRecording', false) === true;
  const nextClickMode = () => top ? nextClick : String(fromTop('__qaNextClick', '') || '');
  const isPicking = () => {
    if (top)
      return picking && !recording;
    try {
      return window.top.__qaPicking !== false;
    } catch {
      return true;
    }
  };

  const host = document.createElement('qa-initializr-picker');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `<style>
    .box { position: fixed; z-index: 2147483646; pointer-events: none; border: 2px solid #2563eb; background: rgba(37, 99, 235, .12); border-radius: 3px; display: none; }
    .tip { position: fixed; z-index: 2147483647; pointer-events: none; font: 12px/1.4 system-ui, sans-serif; background: #111827; color: #fff; padding: 4px 8px; border-radius: 4px; max-width: 420px; display: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .tip b { font-weight: 600; }
    .bar { position: fixed; z-index: 2147483647; right: 12px; bottom: 12px; font: 13px/1.4 system-ui, sans-serif; background: #111827; color: #fff; padding: 8px 10px; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.3); display: flex; gap: 8px; align-items: center; max-width: 520px; }
    .bar button { font: inherit; border: 0; border-radius: 5px; padding: 3px 9px; cursor: pointer; background: #2563eb; color: #fff; }
    .bar button.off { background: #4b5563; }
    .bar .last { color: #a7f3d0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style><div class="box"></div><div class="tip"></div>${top ? '<div class="bar"><span class="state"></span><button type="button" class="toggle"></button><button type="button" class="scan">Scan page</button><button type="button" class="check" hidden>Check a text</button><button type="button" class="hover" hidden>Hover</button><button type="button" class="stop" hidden>Stop recording</button><span class="last"></span></div>' : ''}`;
  const box = shadow.querySelector('.box');
  const tip = shadow.querySelector('.tip');
  const bar = shadow.querySelector('.bar');

  function showBar() {
    if (!bar)
      return;
    window.__qaPicking = picking && !recording;
    window.__qaRecording = recording;
    window.__qaNextClick = nextClick;
    for (const [selector, show] of [['.toggle', !recording], ['.scan', !recording], ['.check', recording], ['.hover', recording], ['.stop', recording]])
      bar.querySelector(selector).hidden = !show;
    if (recording) {
      bar.querySelector('.state').textContent = nextClick === 'expectText' ? 'Click the element whose text to check.'
        : nextClick === 'hover' ? 'Click the element to move the mouse over, such as a menu.' : 'Recording: use the page. Each step is added.';
      bar.querySelector('.check').classList.toggle('off', nextClick === 'expectText');
      bar.querySelector('.hover').classList.toggle('off', nextClick === 'hover');
      hide();
      return;
    }
    bar.querySelector('.state').textContent = picking ? 'Click an element to pick it.' : 'Paused: use the page as usual.';
    const button = bar.querySelector('.toggle');
    button.textContent = picking ? 'Pause (Esc)' : 'Pick (Esc)';
    button.classList.toggle('off', !picking);
    if (!picking)
      hide();
  }

  function mount() {
    if (!host.isConnected && document.documentElement)
      document.documentElement.appendChild(host);
  }
  mount();
  document.addEventListener('DOMContentLoaded', mount);
  // A page that replaces its whole body takes the picker out: put it back.
  setInterval(mount, 1000);

  const ours = event => event.composedPath().includes(host);
  let hovered = null;

  function hide() {
    box.style.display = 'none';
    tip.style.display = 'none';
    hovered = null;
  }

  function highlight(el) {
    const rect = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    if (hovered !== el) {
      hovered = el;
      const { target, name } = describe(el);
      tip.innerHTML = '';
      const b = document.createElement('b');
      b.textContent = name;
      tip.append(b, ` · ${target}`);
    }
    tip.style.display = 'block';
    const below = rect.bottom + 6 + 24 < window.innerHeight;
    Object.assign(tip.style, { left: `${Math.max(4, Math.min(rect.left, window.innerWidth - 430))}px`, top: `${below ? rect.bottom + 6 : Math.max(4, rect.top - 30)}px` });
  }

  addEventListener('mousemove', event => {
    if (!isPicking() || ours(event)) {
      if (hovered)
        hide();
      return;
    }
    const el = event.target instanceof Element ? intended(event.target) : null;
    if (el && el !== document.documentElement && el !== document.body)
      highlight(el);
  }, true);
  addEventListener('scroll', () => hovered && highlight(hovered), true);

  // While picking, the page does not see the clicks.
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'contextmenu', 'auxclick']) {
    addEventListener(type, event => {
      if (isPicking() && !ours(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  addEventListener('click', event => {
    if (!isPicking() || ours(event))
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const el = event.target instanceof Element ? intended(event.target) : null;
    if (!el || el === document.documentElement || el === document.body)
      return;
    const picked = describe(el);
    send(JSON.stringify({ kind: 'pick', ...picked, frame: frameTarget(), url: location.href.slice(0, 500), title: pageTitle() }));
    box.style.borderColor = '#16a34a';
    setTimeout(() => { box.style.borderColor = ''; }, 400);
    try {
      const last = window.top.__qaLast;
      if (typeof last === 'function')
        last(picked.name);
    } catch {}
  }, true);

  // ---------- Recording ----------

  const where = () => ({ frame: frameTarget(), url: location.href.slice(0, 500), title: pageTitle() });
  const textField = el => el instanceof HTMLTextAreaElement
    || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden', 'range', 'color'].includes(el.type));
  /** The value of each field when it was last recorded, so a change is recorded once. */
  const recorded = new WeakMap();
  /** The form that Enter was last pressed in, and when. */
  let lastEnter = null;
  const record = (action, el, value, drop) => {
    const step = { kind: 'step', action, ...(el ? describe(el) : { target: '', name: '' }), value: value ?? '', ...(drop ? { drop: describe(drop) } : {}), ...where() };
    if (drop)
      step.value = step.drop.target;
    send(JSON.stringify(step));
    try {
      const last = window.top.__qaLast;
      const label = { expectText: 'Check', dragTo: 'Drag', upload: 'Upload' }[action] ?? action[0].toUpperCase() + action.slice(1);
      if (typeof last === 'function')
        last(`${label} ${step.name}${drop ? ` to ${step.drop.name}` : ''}`.trim());
    } catch {}
  };
  /** A drag: where the mouse went down, and whether the page started a drag of its own (HTML drag and drop). */
  let press = null;
  let dragged = null;
  /** The click that the browser sends at the end of a mouse drag, on an element around both ends. */
  let dragEnd = null;
  const recordFill = el => {
    if (recorded.get(el) === el.value)
      return;
    recorded.set(el, el.value);
    record('fill', el, el.value);
  };
  addEventListener('click', event => {
    if (!isRecording() || ours(event) || !(event.target instanceof Element))
      return;
    const el = intended(event.target);
    if (!el || el === document.documentElement || el === document.body)
      return;
    const mode = nextClickMode();
    if (mode === 'expectText' || mode === 'hover') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (mode === 'hover')
        record('hover', el);
      else
        record('expectText', el, (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 200));
      try {
        window.top.__qaChecked?.();
      } catch {}
      return;
    }
    // The click at the end of a mouse drag is part of the drag.
    const end = dragEnd;
    dragEnd = null;
    if (end && Date.now() - end.time < 400 && event.target.contains(end.el))
      return;
    // Enter in a field submits its form with a click on its submit button: Press Enter says it already.
    if (lastEnter && el.form === lastEnter.form && el.type === 'submit' && Date.now() - lastEnter.time < 1000)
      return;
    // Fields, choices and boxes are recorded when they change.
    if (textField(el) || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) || el instanceof HTMLOptionElement)
      return;
    record('click', el);
  }, true);
  addEventListener('change', event => {
    const el = event.target;
    if (!isRecording() || !(el instanceof Element) || ours(event))
      return;
    if (textField(el))
      recordFill(el);
    else if (el instanceof HTMLSelectElement)
      record('select', el, el.selectedOptions[0]?.text.trim() ?? el.value);
    else if (el instanceof HTMLInputElement && el.type === 'checkbox')
      record(el.checked ? 'check' : 'uncheck', el);
    else if (el instanceof HTMLInputElement && el.type === 'radio')
      record('check', el);
    else if (el instanceof HTMLInputElement && el.type === 'file' && el.files?.length)
      // The page knows only the name of the file, not where it is: the step says the name, to change to a path.
      record('upload', el, el.files[0].name);
  }, true);
  // Drag and drop: HTML drag and drop, or a mouse that goes down on one element and up on another.
  addEventListener('dragstart', event => {
    if (isRecording() && event.target instanceof Element && !ours(event))
      dragged = intended(event.target) ?? event.target;
  }, true);
  addEventListener('drop', event => {
    if (!isRecording() || !dragged || !(event.target instanceof Element) || ours(event))
      return;
    const drop = intended(event.target) ?? event.target;
    if (drop !== dragged && !dragged.contains(drop))
      record('dragTo', dragged, '', drop);
    dragged = null;
  }, true);
  addEventListener('dragend', () => {
    dragged = null;
  }, true);
  addEventListener('pointerdown', event => {
    press = isRecording() && event.button === 0 && event.target instanceof Element && !ours(event) && !nextClickMode()
      ? { el: intended(event.target) ?? event.target, x: event.clientX, y: event.clientY } : null;
  }, true);
  addEventListener('pointerup', event => {
    const start = press;
    press = null;
    if (!start || !isRecording() || !(event.target instanceof Element) || ours(event) || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 30)
      return;
    // A text that was selected with the mouse is not a drag.
    if (String(getSelection?.() ?? '').trim() || ['input', 'select', 'textarea', 'option'].includes(start.el.localName) || start.el.isContentEditable)
      return;
    // The element under the mouse, below the one that moved with it.
    const under = document.elementsFromPoint(event.clientX, event.clientY).find(node => node !== start.el && !start.el.contains(node) && !host.contains(node) && node !== document.documentElement && node !== document.body);
    const drop = under ? intended(under) ?? under : null;
    if (!drop || drop.contains(start.el))
      return;
    record('dragTo', start.el, '', drop);
    dragEnd = { el: start.el, time: Date.now() };
  }, true);
  addEventListener('keydown', event => {
    if (!isRecording() || event.key !== 'Enter' || !textField(event.target) || event.target instanceof HTMLTextAreaElement)
      return;
    recordFill(event.target);
    record('press', event.target, 'Enter');
    lastEnter = event.target.form ? { form: event.target.form, time: Date.now() } : null;
  }, true);

  if (top) {
    /**
     * Called by the tool: 'record' starts recording, with a step that opens this page; 'pick' stops it.
     * `again` is set on a page that the recording went on to, which needs no step to open it.
     */
    window[`${binding}Mode`] = (next, again = false) => {
      const start = next === 'record' && !recording && !again;
      recording = next === 'record';
      nextClick = '';
      showBar();
      if (start)
        send(JSON.stringify({ kind: 'step', action: 'open', target: '', name: '', value: location.href.slice(0, 2000), ...where() }));
    };
    /** The next click checks a text (expectText) or hovers (hover). */
    window[`${binding}Check`] = (mode = 'expectText') => {
      if (!recording)
        return false;
      nextClick = mode === 'hover' ? 'hover' : 'expectText';
      showBar();
      return true;
    };
    window.__qaChecked = () => {
      nextClick = '';
      showBar();
    };
    for (const [selector, mode] of [['.check', 'expectText'], ['.hover', 'hover']])
      bar.querySelector(selector).addEventListener('click', () => {
        nextClick = nextClick === mode ? '' : mode;
        showBar();
      });
    bar.querySelector('.stop').addEventListener('click', () => {
      recording = false;
      nextClick = '';
      showBar();
      send(JSON.stringify({ kind: 'mode', mode: 'pick' }));
    });
    window.__qaLast = name => {
      bar.querySelector('.last').textContent = `Added: ${name}`;
    };
    bar.querySelector('.toggle').addEventListener('click', () => {
      picking = !picking;
      showBar();
    });
    bar.querySelector('.scan').addEventListener('click', () => {
      const count = scan();
      bar.querySelector('.last').textContent = `Found ${count} elements: choose them in the tool.`;
    });
    addEventListener('keydown', event => {
      if (event.key === 'Escape' && !recording) {
        picking = !picking;
        showBar();
      }
    }, true);
    showBar();
  }
})
