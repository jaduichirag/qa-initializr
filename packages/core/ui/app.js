'use strict';

const launch = new URLSearchParams(location.search);
const token = launch.get('token') || sessionStorage.getItem('qa-token') || '';
sessionStorage.setItem('qa-token', token);
if (launch.get('embed') === 'vscode')
  sessionStorage.setItem('qa-embed', 'vscode');
history.replaceState(null, '', location.pathname);

/**
 * Inside the VS Code extension the page runs in a webview, which blocks pop-ups, downloads and
 * the clipboard. Those go to VS Code instead, which also hears about created projects and runs.
 */
const host = {
  embedded: sessionStorage.getItem('qa-embed') === 'vscode' && window.parent !== window,
  post(type, data = {}) {
    if (this.embedded)
      window.parent.postMessage({ source: 'qa-initializr', type, ...data }, '*');
  },
};

async function copyText(text) {
  if (host.embedded)
    host.post('copy', { text });
  else
    await navigator.clipboard.writeText(text);
}

function openUrl(url) {
  if (host.embedded)
    host.post('open-external', { url: new URL(url, location.href).href });
  else
    window.open(url, '_blank', 'noopener');
}

/**
 * A question in the page, in place of confirm() and prompt(), which a webview blocks.
 * Resolves to true or false, or with input, to the text or null.
 */
function askDialog(message, { input = null, okLabel = 'OK' } = {}) {
  return new Promise(resolve => {
    const field = input === null ? null : el('input', { type: 'text', value: input, spellcheck: 'false', 'aria-label': message });
    const ok = el('button', { type: 'submit', class: 'primary', value: 'ok' }, okLabel);
    const dialog = el('dialog', { class: 'ask-dialog', 'aria-label': message },
        el('form', { method: 'dialog' },
            el('p', {}, message),
            field,
            el('div', { class: 'ask-actions' },
                el('button', { type: 'button', class: 'ghost', onclick: () => dialog.close('cancel') }, 'Cancel'),
                ok)));
    dialog.addEventListener('close', () => {
      const yes = dialog.returnValue === 'ok';
      dialog.remove();
      resolve(field ? (yes ? field.value : null) : yes);
    });
    document.body.append(dialog);
    dialog.showModal();
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    } else {
      ok.focus();
    }
  });
}

const $ = id => document.getElementById(id);

const state = {
  catalog: null,
  /** The framework whose languages the page shows. */
  framework: null,
  combo: null,
  config: null,
  /** package name -> { versions, latest, live } */
  versions: {},
  plan: null,
  selectedFile: null,
  projectDir: null,
  busy: false,
  /**
   * none: no standard. authored: the user is writing one. imported: loaded from a file, so its
   * locks apply. server: the tool was started with --preset, and the server enforces it.
   */
  standardMode: 'none',
  /** What the user typed in the team standard section. */
  draft: { name: '', locked: [], policy: 'any' },
  /** Ranges of an imported standard, kept when its lead edits it with the "custom" policy. */
  customRanges: {},
  /** "name|range" -> versions in that range, from the server */
  rangedVersions: {},
};

const lockLabels = { language: 'Language', pattern: 'Design pattern', packages: 'Package versions', extras: 'Packages and features on or off', browsers: 'Browsers' };
const policyLabels = {
  any: 'Any version',
  patch: 'Same minor version (~), patch updates allowed',
  minor: 'Same major version (^), minor updates allowed',
  exact: 'Exactly the chosen versions',
  custom: 'Keep the ranges from the imported file',
};

function isLocked(field) {
  const standard = state.config && state.config.standard;
  return !!standard && state.standardMode !== 'authored' && standard.locked.includes(field);
}

function rangeFor(policy, version) {
  return policy === 'exact' ? version : `${policy === 'patch' ? '~' : '^'}${version}`;
}

/** Builds config.standard from what the lead typed. */
function updateStandard() {
  if (state.standardMode !== 'authored')
    return;
  const { name, locked, policy } = state.draft;
  if (!name.trim() && !locked.length && policy === 'any') {
    delete state.config.standard;
    return;
  }
  const versionRanges = {};
  for (const [pkg, version] of Object.entries(state.config.packages)) {
    if (policy === 'custom') {
      if (state.customRanges[pkg])
        versionRanges[pkg] = state.customRanges[pkg];
    } else if (policy !== 'any') {
      versionRanges[pkg] = rangeFor(policy, version);
    }
  }
  state.config.standard = { name: name.trim(), locked: ['language', 'pattern', 'packages', 'extras', 'browsers'].filter(f => locked.includes(f)), versionRanges };
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-qa-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      message = (await response.json()).error || message;
    } catch {}
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined)
      continue;
    if (key === 'class')
      node.className = value;
    else if (key.startsWith('on'))
      node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== 'string')
      node[key] = value;
    else if (value !== false)
      node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false)
      node.append(child);
  }
  return node;
}

/** Like replaceChildren, but leaves out null, undefined and false, as el() does. */
function setChildren(node, ...children) {
  node.replaceChildren(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
}

/** A package name that may wrap after "/", ":" or ".", never in the middle of a word. */
function breakableName(name) {
  return name.split(/(?<=[/:.])/).flatMap((part, i) => i ? [el('wbr'), part] : [part]);
}

function showBanner(message, kind = 'error') {
  const banner = $('banner');
  banner.textContent = message;
  banner.className = `banner ${kind === 'info' ? 'info' : ''}`;
  banner.hidden = !message;
}

function setStatus(message, kind = '') {
  $('status-text').textContent = message;
  $('status').className = kind;
  $('status-spinner').hidden = kind !== 'busy';
}

/** The checklist in the Output tab that shows what is happening while a project is created. */
const progress = {
  steps: [],
  timer: null,
  started: 0,

  start(title, steps) {
    this.steps = steps.map(step => ({ ...step, state: 'pending' }));
    $('progress-hint').hidden = true;
    this.started = Date.now();
    $('progress').hidden = false;
    $('progress').classList.remove('done');
    $('progress-title').textContent = title;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.renderTime(), 1000);
    this.renderTime();
    this.render();
  },

  /** Marks the steps before `index` as done and `index` as running. */
  reach(index) {
    this.steps.forEach((step, i) => {
      if (i < index)
        step.state = 'done';
      else if (i === index)
        step.state = 'active';
    });
    this.render();
    const step = this.steps[index];
    if (step)
      setStatus(`${step.label}...`, 'busy');
  },

  /** Ends the checklist. `hint` explains a failure, when the tool knows the likely cause. */
  finish(ok, title, hint) {
    clearInterval(this.timer);
    // The hint says what went wrong, so the title does not need to point at the output.
    if (hint)
      title = title.replace(' The output below says why.', '');
    $('progress-hint').textContent = hint ?? '';
    $('progress-hint').hidden = !hint;
    // Java and Maven can be installed from here.
    if (hint && /Install Java and Maven/.test(hint))
      $('progress-hint').append(' ', el('button', { type: 'button', class: 'secondary small-button', onclick: installJava }, 'Install Java and Maven'));
    this.renderTime();
    for (const step of this.steps) {
      if (step.state === 'active')
        step.state = ok ? 'done' : 'failed';
      else if (ok && step.state === 'pending')
        step.state = 'done';
    }
    $('progress').classList.add('done');
    $('progress-title').textContent = title;
    this.render();
  },

  renderTime() {
    const seconds = Math.round((Date.now() - this.started) / 1000);
    $('progress-time').textContent = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  },

  render() {
    $('progress-steps').replaceChildren(...this.steps.map(step => el('li', { class: step.state },
        el('span', {}, step.label), step.hint ? el('span', { class: 'step-hint' }, step.hint) : null)));
  },
};

/** A friendly name for a setup command, from its plan label and command line. */
function stepLabel(command) {
  if (/playwright install/.test(command.line))
    return { label: 'Downloading browsers', hint: 'the first time can take a few minutes' };
  if (/venv/.test(command.line))
    return { label: 'Creating a Python virtual environment' };
  if (/npm install|pip install|bundle install|dotnet build|mvn .*test-compile/.test(command.line))
    return { label: 'Installing packages', hint: command.line.split(' ').slice(0, 2).join(' ') };
  return { label: command.label };
}

async function download(name, blob) {
  if (host.embedded) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    host.post('save-file', { name, base64: btoa(binary) });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Rendering the form ----------

function renderLanguages() {
  const root = $('languages');
  root.replaceChildren(...state.catalog.combos.filter(c => c.framework === state.framework).map(combo => el('button', {
    type: 'button',
    class: 'card',
    role: 'radio',
    disabled: isLocked('language') && combo.id !== state.combo.id,
    'aria-checked': String(combo.id === state.combo.id),
    'aria-label': `${combo.languageLabel}, ${combo.runnerLabel}`,
    onclick: () => selectCombo(combo.id),
  }, el('strong', {}, combo.languageLabel), el('span', {}, combo.runnerLabel))));
}

function switchControl(checked, disabled, label, onchange) {
  return el('span', { class: 'switch' },
      el('input', { type: 'checkbox', checked, disabled, 'aria-label': label, onchange }),
      el('span'));
}

/** The versions to offer: only those in the standard's range, when a standard applies. */
function versionInfo(pkg) {
  const standard = state.config.standard;
  const range = standard && state.standardMode !== 'authored' ? standard.versionRanges[pkg.name] : null;
  if (!range)
    return state.versions[pkg.name];
  const key = `${pkg.name}|${range}`;
  if (!(key in state.rangedVersions)) {
    state.rangedVersions[key] = undefined;
    const params = new URLSearchParams({ combo: state.combo.id, package: pkg.name, range });
    api(`/api/versions?${params}`).then(r => r.json()).then(info => {
      state.rangedVersions[key] = info;
      renderPackages();
    }).catch(() => {});
  }
  return state.rangedVersions[key];
}

function versionSelect(pkg, enabled) {
  const current = state.config.packages[pkg.name] || pkg.fallbackVersion;
  const info = versionInfo(pkg);
  const versions = info ? [...info.versions] : [];
  if (!versions.includes(current))
    versions.unshift(current);
  const select = el('select', {
    'aria-label': `Version of ${pkg.name}`,
    disabled: !enabled || isLocked('packages'),
    onchange: event => {
      state.config.packages[pkg.name] = event.target.value;
      refresh();
    },
  }, versions.map(v => el('option', { value: v, selected: v === current }, v + (info && v === info.latest ? '  (latest)' : ''))));
  if (!info)
    select.title = 'Loading versions...';
  else if (!info.live)
    select.title = 'The registry could not be reached, so only the default version is shown.';
  return select;
}

/** The packages that the chosen pattern adds, such as a CSV reader or a BDD library. */
function patternPackages() {
  return state.combo.patterns.find(p => p.id === state.config.pattern)?.packages ?? [];
}

function renderPatterns() {
  const supported = new Map(state.combo.patterns.map(p => [p.id, p]));
  $('patterns').replaceChildren(...state.catalog.patterns.map(pattern => {
    const available = supported.has(pattern.id);
    return el('button', {
      type: 'button',
      class: 'card',
      role: 'radio',
      'aria-checked': String(pattern.id === state.config.pattern),
      'aria-label': available ? pattern.label : `${pattern.label}, coming soon for ${state.combo.languageLabel}`,
      disabled: !available || (isLocked('pattern') && pattern.id !== state.config.pattern),
      title: available ? pattern.description : `Coming soon for ${state.combo.languageLabel}`,
      onclick: () => selectPattern(pattern.id),
    }, el('strong', {}, pattern.label), el('span', {}, pattern.description), available ? null : el('em', {}, 'Coming soon for this language'));
  }));
}

function selectPattern(id) {
  state.config.pattern = id;
  recomputePackages();
  refresh();
}

/** Keeps the versions that were chosen, and gives a newly turned-on package its latest version. */
function recomputePackages() {
  const extras = new Set(state.config.extras);
  const packages = {};
  for (const pkg of [...state.combo.packages, ...patternPackages(), ...state.combo.extras.filter(e => extras.has(e.id)).flatMap(e => e.packages)])
    packages[pkg.name] = state.config.packages[pkg.name] || state.versions[pkg.name]?.latest || pkg.fallbackVersion;
  state.config.packages = packages;
}

function renderPackages() {
  const combo = state.combo;
  const rows = [];
  for (const pkg of combo.packages) {
    rows.push(packageRow(pkg, true, true, null));
  }
  const pattern = combo.patterns.find(p => p.id === state.config.pattern);
  for (const pkg of patternPackages()) {
    if (!combo.packages.some(p => p.name === pkg.name))
      rows.push(packageRow(pkg, true, true, null, pattern.label));
  }
  const shown = new Set([...combo.packages, ...patternPackages()].map(p => p.name));
  // The packages of a feature come and go with its switch under Features.
  const features = combo.extras.filter(e => e.feature && state.config.extras.includes(e.id));
  for (const extra of features) {
    for (const pkg of extra.packages.filter(p => !shown.has(p.name))) {
      shown.add(pkg.name);
      rows.push(packageRow(pkg, true, true, null, extra.label));
    }
  }
  for (const extra of combo.extras.filter(e => !e.feature)) {
    for (const pkg of extra.packages.filter(p => !shown.has(p.name)))
      rows.push(packageRow(pkg, state.config.extras.includes(extra.id), false, extra));
  }
  $('packages').replaceChildren(...rows);
}

function packageRow(pkg, on, required, extra, requiredBy) {
  const info = state.versions[pkg.name];
  const range = state.config.standard && state.config.standard.versionRanges[pkg.name];
  const current = state.config.packages[pkg.name] || pkg.fallbackVersion;
  const outdated = info && info.live && current !== info.latest;
  return el('div', { class: `package ${on ? '' : 'off'}` },
      switchControl(on, required || isLocked('extras'), `Install ${pkg.name}`, () => toggleExtra(extra.id)),
      el('div', {},
          el('div', { class: 'package-name' }, breakableName(pkg.name),
              required ? el('span', { class: 'badge' }, requiredBy ? `needed for ${requiredBy}` : 'required') : el('span', { class: 'badge' }, extra.label),
              on && outdated ? el('span', { class: 'badge warn', title: `Latest is ${info.latest}` }, 'not latest') : null,
              on && range ? el('span', { class: 'badge', title: 'Allowed by the team standard' }, range) : null),
          el('div', { class: 'package-desc' }, pkg.description)),
      versionSelect(pkg, on));
}

function renderFeatures() {
  const features = state.combo.extras.filter(e => e.feature || !e.packages.length);
  $('features').replaceChildren(...features.map(extra => el('label', { class: 'toggle' },
      switchControl(state.config.extras.includes(extra.id), isLocked('extras'), extra.label, () => toggleExtra(extra.id)),
      el('span', {}, el('strong', {}, extra.label), el('small', {}, extra.description)))));
}

function renderSamples() {
  const on = state.config.samples === true;
  $('samples').replaceChildren(el('label', { class: 'toggle' },
      switchControl(on, false, 'Add a demo site and sample tests', () => {
        state.config.samples = !on;
        refresh();
      }),
      el('span', {},
          el('strong', {}, 'Add a demo site and sample tests'),
          el('small', {}, on
            ? 'Adds a demo login page and tests for it, so you can see the framework work right away.'
            : 'Off: you get an empty framework (config, base classes, helpers and empty folders) ready for your own tests.'))));
  updateRunTests();
}

/** Whether the project will have tests: the samples, or test cases written here. */
function hasTests() {
  return state.config.samples === true || cleanTestCases(state.config.testCases ?? []).length > 0;
}

function updateRunTests() {
  // An empty framework without test cases has no tests to run.
  const on = hasTests();
  $('run-tests').disabled = !on;
  $('run-tests').closest('label').title = on ? '' : 'Turn on "Add a demo site and sample tests", or write a test case, to run tests.';
}

function renderBrowsers() {
  $('browsers').replaceChildren(...state.combo.browsers.map(browser => el('label', { class: 'chip' },
      el('input', {
        type: 'checkbox',
        checked: state.config.browsers.includes(browser),
        disabled: isLocked('browsers'),
        onchange: event => {
          const set = new Set(state.config.browsers);
          if (event.target.checked)
            set.add(browser);
          else
            set.delete(browser);
          state.config.browsers = state.combo.browsers.filter(b => set.has(b));
          refresh();
        },
      }),
      browser)));
}

function renderStandard() {
  const root = $('standard');
  const standard = state.config.standard;
  const banner = $('standard-banner');
  if (standard && (state.standardMode === 'imported' || state.standardMode === 'server')) {
    const locked = standard.locked.map(f => lockLabels[f].toLowerCase());
    banner.textContent = `Team standard${standard.name ? ` "${standard.name}"` : ''} is active.` +
        (locked.length ? ` Locked: ${locked.join(', ')}.` : '') +
        (Object.keys(standard.versionRanges).length ? ' Version lists show only the allowed versions.' : '');
    banner.hidden = false;
    $('standard-help').hidden = true;
    const ranges = Object.entries(standard.versionRanges);
    root.replaceChildren(
        el('dl', {},
            el('dt', {}, 'Name'), el('dd', {}, standard.name || '(no name)'),
            el('dt', {}, 'Locked'), el('dd', {}, standard.locked.length ? standard.locked.map(f => lockLabels[f]).join(', ') : 'Nothing'),
            el('dt', {}, 'Versions'), el('dd', {}, ranges.length ? ranges.map(([p, r]) => `${p} ${r}`).join('\n') : 'Any')),
        state.standardMode === 'imported'
          ? el('div', {}, el('button', {
            type: 'button',
            class: 'ghost',
            title: 'For team leads: change this standard, then export it again',
            onclick: () => {
              state.draft = { name: standard.name, locked: [...standard.locked], policy: 'custom' };
              state.customRanges = { ...standard.versionRanges };
              state.standardMode = 'authored';
              refresh();
            },
          }, 'Edit standard'))
          : el('p', { class: 'muted small' }, 'This standard came with the tool (--preset), so it cannot be changed here.'));
    return;
  }
  banner.hidden = true;
  $('standard-help').hidden = false;
  if (document.activeElement && root.contains(document.activeElement) && document.activeElement.id === 'standard-name')
    return;
  const draft = state.draft;
  const onDraftChange = () => {
    state.standardMode = 'authored';
    refresh();
  };
  const policies = ['any', 'patch', 'minor', 'exact', ...(draft.policy === 'custom' ? ['custom'] : [])];
  root.replaceChildren(
      el('label', { class: 'field' }, el('span', {}, 'Name of the standard'),
          el('input', {
            id: 'standard-name',
            value: draft.name,
            placeholder: 'For example: ACME web QA standard',
            maxlength: '100',
            oninput: event => {
              draft.name = event.target.value;
              onDraftChange();
            },
          })),
      el('div', { class: 'field' }, el('span', {}, 'Lock these choices'),
          el('div', { class: 'locks' }, Object.entries(lockLabels).map(([field, label]) => el('label', { class: 'chip' },
              el('input', {
                type: 'checkbox',
                checked: draft.locked.includes(field),
                onchange: event => {
                  draft.locked = event.target.checked ? [...draft.locked, field] : draft.locked.filter(f => f !== field);
                  onDraftChange();
                },
              }), label)))),
      el('label', { class: 'field' }, el('span', {}, 'Allowed versions'),
          el('select', {
            onchange: event => {
              draft.policy = event.target.value;
              onDraftChange();
            },
          }, policies.map(p => el('option', { value: p, selected: p === draft.policy }, policyLabels[p])))));
}

const frameworkLabels = { playwright: 'Playwright', selenium: 'Selenium' };

/** The frameworks that the server offers. With a preset, that is only the preset's. */
function availableFrameworks() {
  return Object.keys(frameworkLabels).filter(f => state.catalog.combos.some(c => c.framework === f));
}

function renderHeader() {
  const label = frameworkLabels[state.framework];
  $('tool-subtitle').textContent = `Set up a ${label} test project · v${state.catalog.tool.version}`;
  const select = $('framework');
  select.value = state.framework;
  // A standard that locks the language also locks the framework.
  const frameworks = isLocked('language') ? [state.framework] : availableFrameworks();
  for (const option of select.options)
    option.disabled = !frameworks.includes(option.value);
  select.disabled = frameworks.length < 2;
  select.title = select.disabled ? 'The team standard is for this framework only.' : '';
  const other = frameworks.find(f => f !== state.framework);
  const link = $('switch-framework');
  link.hidden = !other;
  if (other)
    link.textContent = `Switch to ${frameworkLabels[other]}`;
}

function selectFramework(framework) {
  if (framework === state.framework || !availableFrameworks().includes(framework))
    return;
  showBanner('');
  setStatus('');
  selectCombo(state.catalog.combos.find(c => c.framework === framework).id);
}

function renderForm() {
  updateStandard();
  renderHeader();
  renderLanguages();
  renderPatterns();
  if (document.activeElement !== $('project-name'))
    $('project-name').value = state.config.projectName;
  renderPackages();
  renderSamples();
  renderFeatures();
  renderBrowsers();
  renderStandard();
  renderSectionNav();
  renderSummary();
  restoreRadioFocus();
}

// ---------- Section bar and summary ----------

/** The sections of the form, with what is chosen in each, for the bar at the top of the form. */
function sectionValues() {
  const pattern = state.catalog.patterns.find(p => p.id === state.config.pattern);
  const on = Object.keys(state.config.packages).length;
  const cases = cleanTestCases(state.config.testCases ?? []).length;
  const standard = state.config.standard?.name || (state.standardMode === 'authored' && state.draft.locked.length ? 'draft' : '');
  return [
    ['sec-language', 'Language', state.combo.languageLabel],
    ['sec-pattern', 'Pattern', pattern?.label.replace(/ \(.*\)$/, '') ?? ''],
    ['sec-project', 'Project', state.config.projectName],
    ['sec-packages', 'Packages', String(on)],
    ['sec-features', 'Features', String(state.config.extras.length)],
    ['sec-browsers', 'Browsers', String(state.config.browsers.length)],
    ['sec-testcases', 'Test cases', cases ? String(cases) : ''],
    ['sec-standard', 'Standard', standard],
  ];
}

function renderSectionNav() {
  const nav = $('section-nav');
  const current = nav.dataset.current || 'sec-language';
  setChildren(nav, sectionValues().map(([id, label, value]) => el('a', {
    href: `#${id}`,
    class: id === current ? 'current' : '',
    'aria-current': id === current ? 'true' : null,
    title: value ? `${label}: ${value}` : label,
    onclick: event => {
      event.preventDefault();
      scrollToSection($(id));
      // The scroll that the click causes should not move the mark to another section.
      sectionClickedAt = Date.now();
      $(id).querySelector('h2')?.setAttribute('tabindex', '-1');
      $(id).querySelector('h2')?.focus({ preventScroll: true });
      setCurrentSection(id);
    },
  }, el('span', { class: 'nav-label' }, label), value ? el('span', { class: 'nav-value' }, value) : null)));
}

/** Puts a section just below the section bar: inside the form on wide screens, in the page on narrow ones. */
function scrollToSection(section) {
  const form = $('form');
  const bar = $('section-nav').offsetHeight + 8;
  if (getComputedStyle(form).overflowY === 'auto')
    form.scrollTop += section.getBoundingClientRect().top - form.getBoundingClientRect().top - bar;
  else
    scrollTo({ top: scrollY + section.getBoundingClientRect().top - bar });
}

function setCurrentSection(id) {
  const nav = $('section-nav');
  if (nav.dataset.current === id)
    return;
  nav.dataset.current = id;
  for (const link of nav.querySelectorAll('a')) {
    const active = link.getAttribute('href') === `#${id}`;
    link.classList.toggle('current', active);
    if (active) {
      link.setAttribute('aria-current', 'true');
      // Only the bar scrolls sideways; scrollIntoView would also move the page.
      if (link.offsetLeft < nav.scrollLeft || link.offsetLeft + link.offsetWidth > nav.scrollLeft + nav.clientWidth)
        nav.scrollLeft = link.offsetLeft - 18;
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

let sectionClickedAt = 0;

/** Marks the section that is at the top of the form while it scrolls. */
function setUpSectionSpy() {
  const sections = [...document.querySelectorAll('.form-section')];
  const pick = () => {
    if (Date.now() - sectionClickedAt < 500)
      return;
    const form = $('form');
    const wide = getComputedStyle(form).overflowY === 'auto';
    const top = (wide ? form.getBoundingClientRect().top : 0) + $('section-nav').offsetHeight + 40;
    let current = sections[0].id;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= top)
        current = section.id;
    }
    // At the end of the form the last section is the current one.
    const end = wide ? form.scrollTop + form.clientHeight >= form.scrollHeight - 4 : innerHeight + scrollY >= document.body.scrollHeight - 4;
    setCurrentSection(end ? sections.at(-1).id : current);
  };
  let frame = 0;
  const onScroll = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(pick);
  };
  $('form').addEventListener('scroll', onScroll, { passive: true });
  addEventListener('scroll', onScroll, { passive: true });
}

/** One line in the bottom bar that says what the buttons will make. */
function renderSummary() {
  const pattern = state.catalog.patterns.find(p => p.id === state.config.pattern);
  const dir = $('parent-dir').value.trim();
  const sep = /\\/.test(dir) ? '\\' : '/';
  const target = dir ? `${dir.replace(/[\\/]+$/, '')}${sep}${state.config.projectName}` : state.config.projectName;
  const cases = cleanTestCases(state.config.testCases ?? []).length;
  setChildren($('summary'),
      el('strong', {}, `${frameworkLabels[state.combo.framework]} · ${state.combo.languageLabel} · ${pattern?.label ?? ''}`),
      el('span', { class: 'muted' }, ` · ${state.config.browsers.join(', ') || 'no browser'}${cases ? ` · ${cases} test case${cases === 1 ? '' : 's'}` : ''}`),
      el('span', { class: 'summary-target', title: target }, ' → ', el('code', {}, target)));
}

/** Arrow keys move between the choices of a group of cards, as in other radio groups. */
function setUpRadioKeys() {
  document.addEventListener('keydown', event => {
    const radio = event.target.closest?.('[role=radio]');
    const group = radio?.closest('[role=radiogroup]');
    if (!group || !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key))
      return;
    const radios = [...group.querySelectorAll('[role=radio]')].filter(r => !r.disabled);
    let index = radios.indexOf(radio);
    if (event.key === 'Home')
      index = 0;
    else if (event.key === 'End')
      index = radios.length - 1;
    else
      index = (index + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + radios.length) % radios.length;
    event.preventDefault();
    const next = radios[index];
    pendingRadioFocus = { group: group.id, key: radioKey(next) };
    next.click();
    restoreRadioFocus();
  });
}

/** The group is drawn again after a click (sometimes after the versions load), so focus follows the choice. */
let pendingRadioFocus = null;
const radioKey = radio => radio.getAttribute('aria-label') || radio.textContent;
function restoreRadioFocus() {
  if (!pendingRadioFocus)
    return;
  const radio = [...($(pendingRadioFocus.group)?.querySelectorAll('[role=radio]') ?? [])].find(r => radioKey(r) === pendingRadioFocus.key);
  if (radio && document.activeElement !== radio)
    radio.focus({ preventScroll: true });
  clearTimeout(restoreRadioFocus.timer);
  restoreRadioFocus.timer = setTimeout(() => { pendingRadioFocus = null; }, 1500);
}

// ---------- Rendering the preview ----------

function buildTree(paths) {
  const root = {};
  for (const path of paths) {
    let node = root;
    const parts = path.split('/');
    parts.forEach((part, i) => {
      if (i === parts.length - 1)
        node[part] = path;
      else
        node = node[part + '/'] = node[part + '/'] || {};
    });
  }
  return root;
}

function renderTreeNode(node, current = state.selectedFile, onSelect = path => {
  state.selectedFile = path;
  renderFiles();
}) {
  const entries = Object.entries(node).sort(([a, av], [b, bv]) => {
    const af = typeof av === 'object', bf = typeof bv === 'object';
    if (af !== bf)
      return af ? -1 : 1;
    return a.localeCompare(b);
  });
  return el('ul', {}, entries.map(([name, value]) => typeof value === 'object'
    ? el('li', {}, el('div', { class: 'folder' }, name.slice(0, -1)), renderTreeNode(value, current, onSelect))
    : el('li', {}, el('button', {
      type: 'button',
      title: value,
      'aria-current': String(value === current),
      onclick: () => onSelect(value),
    }, name))));
}

function renderFiles() {
  const files = state.plan ? state.plan.files : [];
  $('file-count').textContent = files.length ? String(files.length) : '';
  if (!files.some(f => f.path === state.selectedFile))
    state.selectedFile = (files.find(f => /(^|\/)(login\.spec\.[tj]s|test_login\.py|LoginTest\.java)$/.test(f.path)) || files[0] || {}).path || null;
  const tree = $('tree');
  const scroll = tree.scrollTop;
  tree.replaceChildren(renderTreeNode(buildTree(files.map(f => f.path))));
  tree.scrollTop = scroll;
  const file = files.find(f => f.path === state.selectedFile);
  $('viewer-path').textContent = file ? `${state.config.projectName}/${file.path}` : '';
  $('viewer').firstElementChild.textContent = file ? file.content : '';
}

function copyButton(text) {
  return el('button', {
    type: 'button',
    class: 'ghost small-button',
    onclick: async event => {
      await copyText(text);
      event.target.textContent = 'Copied';
      setTimeout(() => event.target.textContent = 'Copy', 1200);
    },
  }, 'Copy');
}

function renderCommands() {
  if (!state.plan)
    return;
  const cd = `cd ${state.config.projectName}`;
  const items = [{ label: 'Go to the project folder', line: cd }, ...state.plan.setupCommands, state.plan.testCommand];
  $('commands').replaceChildren(...items.map(c => el('li', {},
      el('div', {}, c.label),
      el('div', { class: 'command' }, el('code', {}, c.line), copyButton(c.line)))));
}

// ---------- Actions ----------

let refreshTimer = 0;
let refreshSeq = 0;
function refresh() {
  renderForm();
  saveDraftSoon();
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const seq = ++refreshSeq;
    try {
      const plan = await (await api('/api/plan', { config: planConfig() })).json();
      if (seq !== refreshSeq)
        return;
      state.plan = plan;
      showBanner('');
      renderFiles();
      renderCommands();
    } catch (error) {
      if (seq === refreshSeq)
        showBanner(error.message);
    }
  }, 120);
}

function toggleExtra(id) {
  const extras = new Set(state.config.extras);
  if (extras.has(id))
    extras.delete(id);
  else
    extras.add(id);
  state.config.extras = state.combo.extras.map(e => e.id).filter(e => extras.has(e));
  recomputePackages();
  refresh();
}

async function loadVersions(combo) {
  const packages = [...combo.packages, ...combo.patterns.flatMap(p => p.packages), ...combo.extras.flatMap(e => e.packages)];
  await Promise.all(packages.map(async pkg => {
    if (state.versions[pkg.name])
      return;
    try {
      const params = new URLSearchParams({ combo: combo.id, package: pkg.name });
      state.versions[pkg.name] = await (await api(`/api/versions?${params}`)).json();
    } catch {
      state.versions[pkg.name] = { versions: [pkg.fallbackVersion], latest: pkg.fallbackVersion, live: false };
    }
    if (state.combo.id === combo.id)
      renderPackages();
  }));
  const offline = packages.filter(p => !state.versions[p.name].live);
  if (offline.length && state.combo.id === combo.id)
    setStatus(`Could not reach the registry for ${offline.length} package(s); using known versions.`);
}

/** Uses the newest versions for a fresh selection, once they are loaded. */
async function useLatest(combo) {
  await loadVersions(combo);
  if (state.combo.id !== combo.id || state.touchedVersions)
    return;
  for (const name of Object.keys(state.config.packages)) {
    const info = state.versions[name];
    if (info && info.live)
      state.config.packages[name] = info.latest;
  }
  refresh();
}

function selectCombo(id, config, mode) {
  const combo = state.catalog.combos.find(c => c.id === id);
  const projectName = state.config ? state.config.projectName : 'my-tests';
  state.combo = combo;
  state.framework = combo.framework;
  const previousPattern = state.config?.pattern;
  const previousSamples = state.config?.samples;
  // Test cases do not depend on the language, so they move along.
  const previousCases = state.config?.testCases;
  const previousElements = state.config?.elements;
  const previousMethods = state.config?.methods;
  state.config = config ? structuredClone(config) : { ...structuredClone(state.catalog.defaults[id]), projectName };
  state.config.pattern ??= 'pom';
  if (!config && previousSamples !== undefined)
    state.config.samples = previousSamples;
  if (!config && previousCases?.length)
    state.config.testCases = previousCases;
  if (!config && previousElements?.length)
    state.config.elements = previousElements;
  if (!config && previousMethods?.length)
    state.config.methods = previousMethods;
  // Keep the design pattern when the new language has it too.
  if (!config && previousPattern && combo.patterns.some(p => p.id === previousPattern) && !isLocked('pattern')) {
    state.config.pattern = previousPattern;
    recomputePackages();
  }
  if (mode)
    state.standardMode = mode;
  else if (state.standardMode === 'imported')
    state.standardMode = 'none';
  else if (state.standardMode === 'authored' && state.draft.policy === 'custom')
    state.draft.policy = 'any'; // The imported ranges were for the other language.
  state.touchedVersions = !!config;
  state.projectDir = null;
  renderTestCases();
  refresh();
  if (config)
    loadVersions(combo);
  else
    useLatest(combo);
}

async function importConfig(file) {
  try {
    const text = await file.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${file.name} is not valid JSON.`);
    }
    const result = await (await api('/api/validate', { config: json })).json();
    if (!result.config)
      throw new Error(`${file.name} cannot be used:\n- ${result.errors.join('\n- ')}`);
    const combo = state.catalog.combos.find(c => c.framework === result.config.framework && c.language === result.config.language && c.runner === result.config.runner);
    if (state.standardMode === 'server')
      throw new Error('This tool was started with a team standard (--preset), so another config cannot be imported.');
    state.draft = { name: '', locked: [], policy: 'any' };
    selectCombo(combo.id, result.config, result.config.standard ? 'imported' : 'none');
    showBanner('');
    setStatus(`Loaded ${file.name}.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  }
}

function exportConfig() {
  if (!checkTestCases(state.config.testCases ?? []))
    return;
  const json = JSON.stringify({ $schema: 'https://raw.githubusercontent.com/jaduichirag/qa-initializr/main/schema/qa-standard.schema.json', ...planConfig() }, null, 2) + '\n';
  download('qa-standard.json', new Blob([json], { type: 'application/json' }));
  setStatus('Saved qa-standard.json. Share it so your team starts from the same setup.', 'ok');
}

/**
 * True, with a banner, while a command is still running. Run buttons that are added later,
 * such as Install and run tests under the test cases, stay clickable, so each run checks this
 * first: a second click would reset the checklist of the run that is still going.
 */
function stillRunning() {
  if (!state.busy)
    return false;
  showBanner('A command is still running. Wait for it to finish, then try again.');
  return true;
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['zip-button', 'create-button', 'install-button', 'import-button', 'git-button', 'editor-run'])
    $(id).disabled = busy;
}

function selectTab(name) {
  state.tab = name;
  saveDraftSoon();
  for (const tab of ['files', 'commands', 'output', 'editor']) {
    $(`tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`pane-${tab}`).hidden = tab !== name;
  }
}

function checkName() {
  if (!checkTestCases(state.config.testCases ?? []))
    return false;
  const input = $('project-name');
  if (!input.checkValidity()) {
    input.focus();
    showBanner('The project name must start with a letter or digit and use only letters, digits, ".", "_" and "-".');
    return false;
  }
  return true;
}

async function downloadZip() {
  if (!checkName())
    return;
  setBusy(true);
  try {
    const blob = await (await api('/api/zip', { config: planConfig() })).blob();
    download(`${state.config.projectName}.zip`, blob);
    setStatus(`Downloaded ${state.config.projectName}.zip.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

async function createProject(install) {
  if (stillRunning() || !checkName())
    return;
  setBusy(true);
  const output = $('output');
  const pattern = state.catalog.patterns.find(p => p.id === (state.config.pattern || 'pom'));
  const frameworkLabel = `${state.combo.languageLabel} ${pattern ? pattern.label : ''} framework`;
  const runTests = install && hasTests() && $('run-tests').checked;
  const commands = install && state.plan ? [...state.plan.setupCommands, ...(runTests ? [state.plan.testCommand] : [])] : [];
  const steps = [
    { label: `Creating the ${frameworkLabel}`, hint: `${state.plan ? state.plan.files.length : ''} files and folders` },
    ...commands.map(c => c === state.plan.testCommand ? { label: 'Running the tests' } : stepLabel(c)),
  ];
  selectTab('output');
  output.textContent = '';
  progress.start(`Setting up ${state.config.projectName}`, steps);
  progress.reach(0);
  try {
    const { projectDir } = await (await api('/api/create', { config: planConfig(), parentDir: $('parent-dir').value })).json();
    state.projectDir = projectDir;
    host.post('project-created', { dir: projectDir, name: state.config.projectName });
    setWorkspace(projectDir, state.config.projectName);
    output.textContent = `Created ${projectDir}\n`;
    if (!install) {
      progress.finish(true, `Created the ${frameworkLabel}`);
      setStatus(`Created ${projectDir}`, 'ok');
      await openHome(projectDir, { quiet: true }).catch(() => {});
      return;
    }
    progress.reach(1);
    const at = Date.now();
    const { ok, hint, results } = await streamCommands('/api/run', { config: planConfig(), projectDir, runTests }, commands, 1);
    if (runTests)
      recordRun(projectDir, { at, ok, results, browser: '', headed: false, install: true });
    await openHome(projectDir, { quiet: true }).catch(() => {});
    if (ok) {
      progress.finish(true, runTests ? 'Your framework is ready, and the tests passed' : 'Your framework is ready');
      setStatus(`Ready: ${projectDir}`, 'ok');
    } else {
      progress.finish(false, 'A step failed. The output below says why.', hint);
      setStatus('A setup command failed. See the output.', 'error');
    }
  } catch (error) {
    progress.finish(false, 'Could not create the project');
    showBanner(error.message);
    setStatus('');
  } finally {
    setBusy(false);
  }
}

// ---------- Importing a project from Git ----------

function showGitPanel(on) {
  // A message from the other view does not apply any more.
  showBanner('');
  if (on && document.body.classList.contains('home-mode'))
    showHome(false);
  if (!on)
    selectTab('files');
  $('form').classList.toggle('importing', on);
  document.body.classList.toggle('importing', on);
  $('git-panel').hidden = !on;
  saveDraftSoon();
  if (on) {
    if (!$('git-dir').value)
      $('git-dir').value = $('parent-dir').value || state.catalog.parentDir;
    selectSource(state.source ?? 'git');
  }
}

/** Switches the panel between a Git link and a folder on this computer. */
function selectSource(source) {
  state.source = source;
  for (const button of document.querySelectorAll('.source-switch button'))
    button.setAttribute('aria-checked', String(button.dataset.source === source));
  $('git-source').hidden = source !== 'git';
  $('local-source').hidden = source !== 'local';
  saveDraftSoon();
  $(source === 'git' ? 'git-url' : 'local-dir').focus();
}

async function openLocalProject() {
  // "Copy as path" in File Explorer adds quotes; the server removes them.
  const dir = $('local-dir').value.trim();
  if (!dir) {
    showBanner('Enter the folder of the project.');
    $('local-dir').focus();
    return;
  }
  showBanner('');
  setBusy(true);
  $('local-open').disabled = true;
  selectTab('output');
  $('output').textContent = '';
  $('git-result').replaceChildren();
  progress.start('Opening the project', [
    { label: 'Finding the framework, language and design pattern' },
    { label: 'Comparing the packages with the newest versions' },
  ]);
  progress.reach(0);
  const slowStep = setTimeout(() => progress.reach(1), 800);
  try {
    const result = await (await api('/api/import/local', { dir })).json();
    if (!result.projects.length) {
      progress.finish(false, 'No Playwright or Selenium test project found');
      $('git-result').replaceChildren(el('p', { class: 'trust' },
          `No folder in ${result.repoDir} has a Playwright or Selenium project. The tool looks for package.json, requirements.txt, pom.xml, a .csproj file or a Gemfile up to three folders deep.`));
      setStatus('');
      return;
    }
    progress.finish(true, `Found ${result.projects.length === 1 ? 'a test project' : `${result.projects.length} test projects`}`);
    setStatus(`Opened ${result.repoDir}`, 'ok');
    $('git-result').replaceChildren(...result.projects.map(renderFound));
    state.openedRepo = result.repoDir;
    saveDraftSoon();
    // One project: go straight to its home. Several: the list stays, each with its own button.
    if (result.projects.length === 1)
      openHome(result.projects[0]);
  } catch (error) {
    progress.finish(false, 'The folder could not be opened');
    showBanner(error.message);
    setStatus('');
  } finally {
    clearTimeout(slowStep);
    $('local-open').disabled = false;
    setBusy(false);
  }
}

/**
 * Runs setup commands on the server and moves the checklist along as each one starts.
 * Resolves with whether they all worked, and the server's hint when one failed.
 */
async function streamCommands(pathname, body, commands, firstStep) {
  const output = $('output');
  const response = await api(pathname, body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let all = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done)
      break;
    all += value;
    output.textContent += value;
    output.parentElement.scrollTop = output.parentElement.scrollHeight;
    for (const match of value.matchAll(/^\$ (.+)$/gm)) {
      const index = commands.findIndex(c => c.line === match[1].trim());
      if (index >= 0)
        progress.reach(index + firstStep);
    }
  }
  let results = null;
  const line = all.match(/^\[qa-initializr\] results (.+)$/m);
  if (line) {
    try {
      results = JSON.parse(line[1]);
    } catch {}
    output.textContent = output.textContent.replace(/\n?\[qa-initializr\] results .+\n/, '\n');
  }
  return { ok: all.includes('[qa-initializr] success'), hint: all.match(/^Hint: (.+)$/m)?.[1], results };
}

async function importFromGit() {
  const url = $('git-url').value.trim();
  if (!url) {
    showBanner('Paste the link of the repository.');
    $('git-url').focus();
    return;
  }
  showBanner('');
  setBusy(true);
  $('git-import').disabled = true;
  selectTab('output');
  $('output').textContent = '';
  $('git-result').replaceChildren();
  progress.start('Importing the project', [
    { label: 'Downloading the repository', hint: 'only the newest commit' },
    { label: 'Finding the framework, language and design pattern' },
    { label: 'Comparing the packages with the newest versions' },
  ]);
  progress.reach(0);
  const slowSteps = setTimeout(() => progress.reach(1), 2500);
  try {
    const result = await (await api('/api/import', {
      url,
      branch: $('git-branch').value.trim(),
      token: $('git-token').value,
      parentDir: $('git-dir').value.trim(),
    })).json();
    $('output').textContent = result.log;
    if (!result.projects.length) {
      progress.finish(false, 'No Playwright or Selenium test project found');
      $('git-result').replaceChildren(el('p', { class: 'trust' },
          `The repository was downloaded to ${result.repoDir}, but no folder in it has a Playwright or Selenium project. The tool looks for package.json, requirements.txt, pom.xml, a .csproj file or a Gemfile up to three folders deep.`));
      setStatus('');
      return;
    }
    progress.finish(true, `Found ${result.projects.length === 1 ? 'a test project' : `${result.projects.length} test projects`}`);
    setStatus(`Imported into ${result.repoDir}`, 'ok');
    $('git-result').replaceChildren(...result.projects.map(renderFound));
    state.openedRepo = result.repoDir;
    saveDraftSoon();
    // One project: go straight to its home. Several: the list stays, each with its own button.
    if (result.projects.length === 1)
      openHome(result.projects[0]);
  } catch (error) {
    progress.finish(false, 'The import did not work');
    showBanner(error.message);
    setStatus('');
  } finally {
    clearTimeout(slowSteps);
    // The token is used once; do not keep it in the page.
    $('git-token').value = '';
    $('git-import').disabled = false;
    setBusy(false);
  }
}

function renderFound(project) {
  const combo = state.catalog.combos.find(c => c.id === project.comboId);
  const pattern = state.catalog.patterns.find(p => p.id === project.config.pattern);
  const card = el('div', { class: 'found' });
  const statusLabel = { 'up-to-date': 'up to date', 'outdated': 'update available', 'updated': 'updated, install next', 'missing': 'missing', 'unknown': 'version unclear' };
  const outdated = project.packages.filter(p => p.status === 'outdated' || (p.status === 'missing' && p.required));
  const render = () => setChildren(card,
      el('h3', {}, `${combo.framework === 'playwright' ? 'Playwright' : 'Selenium'} · ${combo.languageLabel} · ${pattern ? pattern.label : project.config.pattern}`),
      el('p', { class: 'muted small path' }, `Folder: ${project.dir}`),
      project.notes.length ? el('ul', {}, project.notes.map(n => el('li', {}, n))) : null,
      project.scan ? scanSummary(project) : null,
      el('h4', { class: 'found-sub' }, 'Main packages'),
      el('table', { class: 'pkg-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Package'), el('th', {}, 'Project uses'), el('th', {}, 'Newest'), el('th', {}, ''))),
          el('tbody', {}, project.packages.map(p => el('tr', {},
              el('td', {}, breakableName(p.name)),
              el('td', {}, p.current ?? (p.spec || '-')),
              el('td', {}, p.latest ?? '-'),
              el('td', {}, el('span', { class: `state ${p.status}` }, statusLabel[p.status]),
                  p.major ? el('span', { class: 'state major', title: 'A new major version can need changes to your code.' }, 'major') : null))))),
      el('div', { class: 'git-actions' },
          el('button', { type: 'button', class: 'primary', onclick: () => openHome(project) }, 'Open project home'),
          outdated.length ? el('button', { type: 'button', class: 'ghost', onclick: () => updateImported(project, card) },
              `Update ${outdated.length} package${outdated.length === 1 ? '' : 's'} to newest`)
            : project.packages.some(p => p.status === 'updated') ? el('span', { class: 'state updated' }, 'Updated: install to apply')
            : el('span', { class: 'state up-to-date' }, 'All packages are up to date'),
          project.scan?.installed ? el('button', { type: 'button', class: 'ghost', title: `Runs ${project.testCommand.line}, without installing first`, onclick: () => runTestsOnly(project.dir, project.config.projectName, project.testCommand.line) }, 'Run tests') : null,
          el('button', { type: 'button', class: 'ghost', onclick: () => runImported(project) }, 'Install and run tests'),
          el('button', { type: 'button', class: 'ghost', onclick: () => toggleProjectCases(project, card) }, 'Add test cases'),
          el('button', { type: 'button', class: 'ghost', onclick: () => {
            setWorkspace(project.dir, project.config.projectName);
            selectTab('editor');
          } }, 'Edit files'),
          el('button', { type: 'button', class: 'ghost', title: 'Load these choices into the form, for example to export them as a team standard', onclick: () => useInForm(project) }, 'Use these choices in the form')),
      el('p', { class: 'trust' }, 'Install and run tests runs this project\'s code on your computer. Do it only for projects you trust.'),
      card.casesArea ?? null);
  render();
  card.rerender = render;
  return card;
}

/**
 * Says which programs a project needs that are not on this computer. Java and Maven can be
 * installed from here; the others need their own installer.
 */
function toolsNotice(missingTools) {
  if (!missingTools.length)
    return null;
  const java = missingTools.filter(t => ['java', 'mvn'].includes(t.command));
  const others = missingTools.filter(t => !java.includes(t));
  const what = java.length === 2 ? 'Java and Maven' : java[0]?.command === 'mvn' ? 'Maven' : 'Java';
  return el('div', { class: 'tools-notice' },
      java.length ? el('div', { class: 'trust' },
          el('p', {}, `${java.map(t => t.name).join(' and ')} ${java.length === 1 ? 'is' : 'are'} not on this computer. The tool can install ${java.length === 1 ? 'it' : 'them'} for you.`),
          el('p', { class: 'muted small-text' }, `It downloads ${java.length === 2 ? 'Java 21 (Eclipse Temurin) and Maven' : what === 'Maven' ? 'Maven (about 10 MB)' : 'Java 21 (Eclipse Temurin, about 200 MB)'} from the official site, checks the checksum, and unpacks it in your user folder (.qa-initializr/tools), so no administrator is needed. Then it sets ${what === 'Maven' ? '' : 'JAVA_HOME and '}PATH for your account, so terminals you open later find it too.`),
          el('button', { type: 'button', class: 'primary small-button', id: 'install-java', onclick: installJava }, `Install ${what}`)) : null,
      others.length ? el('p', { class: 'trust' }, `Install ${others.map(t => t.name).join(' and ')} first, then open a new terminal and start the tool again, so it finds ${others.length === 1 ? 'it' : 'them'}.`) : null);
}

/** Installs Java and Maven, then looks at the project again. */
async function installJava() {
  if (stillRunning())
    return;
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  progress.start('Installing Java and Maven', [{ label: 'Downloading Java and Maven, checking and unpacking them' }]);
  progress.reach(0);
  try {
    const { ok, hint } = await streamCommands('/api/tools/install', { tools: 'java' }, [], 0);
    progress.finish(ok, ok ? 'Java and Maven are ready. Run the tests again.' : 'Java and Maven could not be installed. The output below says why.', hint);
    setStatus(ok ? 'Java and Maven are ready. Run the tests again.' : 'Java and Maven could not be installed.', ok ? 'ok' : 'error');
  } catch (error) {
    progress.finish(false, 'Java and Maven could not be installed');
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
  // The scan now finds them.
  if (state.home) {
    await openHome(state.home.project.dir, { quiet: true }).catch(() => {});
    renderHome();
  }
}

/** What the scan found in an opened project: tests, folders, config, CI, reports and what it needs. */
function scanSummary(project) {
  const scan = project.scan;
  const tests = scan.tests.scenarioCount
    ? `${scan.tests.scenarioCount} scenario${scan.tests.scenarioCount === 1 ? '' : 's'} in feature files`
    : `${scan.tests.testCount} test${scan.tests.testCount === 1 ? '' : 's'} in ${scan.tests.fileCount} file${scan.tests.fileCount === 1 ? '' : 's'}`;
  const missingTools = scan.tools.filter(t => !t.found);
  const row = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];
  return el('div', { class: 'scan' },
      el('h4', { class: 'found-sub' }, 'What is in this project'),
      el('dl', { class: 'scan-list' },
          row('Tests', tests),
          scan.folders.length ? row('Folders', scan.folders.map(f => `${f.name} (${f.files})`).join(', ')) : null,
          row('Packages', `${scan.dependencies.length}${scan.dependencyFile ? ` in ${scan.dependencyFile}` : ''}`),
          scan.baseUrl ? row('Base URL', el('code', {}, scan.baseUrl), el('span', { class: 'muted' }, ` from ${scan.baseUrlFile}`)) : null,
          scan.browsers.length ? row(scan.browserKind === 'projects' ? 'Test projects' : 'Browsers', scan.browsers.join(', ')) : null,
          scan.configFiles.length ? row('Config', scan.configFiles.join(', ')) : null,
          row('CI', scan.ci.length ? scan.ci.join(', ') : 'none found'),
          scan.reports.length ? row('Reports', scan.reports.join(', ')) : null,
          row('Needs', scan.tools.map((t, i) => [i ? ', ' : '', t.name, t.found ? '' : el('span', { class: 'state missing' }, 'not found')])),
          row('Ready to run', el('span', { class: `state ${scan.installed ? 'up-to-date' : 'outdated'}` }, scan.installed ? 'yes' : 'install first'), ' ', scan.installedHint)),
      toolsNotice(missingTools),
      scan.tests.fileCount ? el('details', { class: 'scan-more' },
          el('summary', {}, `Test files (${scan.tests.fileCount})`),
          el('ul', {}, scan.tests.files.map(f => el('li', {}, el('button', { type: 'button', class: 'link', onclick: () => {
            if (host.embedded)
              return host.post('open-file', { dir: project.dir, path: f });
            setWorkspace(project.dir, project.config.projectName, f);
            selectTab('editor');
          } }, f)))),
          scan.tests.fileCount > scan.tests.files.length ? el('p', { class: 'muted small-text' }, `and ${scan.tests.fileCount - scan.tests.files.length} more`) : null) : null,
      scan.dependencies.length ? el('details', { class: 'scan-more' },
          el('summary', {}, `All packages (${scan.dependencies.length})`),
          el('table', { class: 'pkg-table' }, el('tbody', {}, scan.dependencies.map(d => el('tr', {}, el('td', {}, breakableName(d.name)), el('td', {}, d.spec || '-')))))) : null);
}

/** Runs only the test command of a project whose packages are installed. */
async function runTestsOnly(dir, label, testCommand) {
  if (stillRunning())
    return;
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  progress.start(`Testing ${label}`, [{ label: 'Running the tests', hint: testCommand }]);
  progress.reach(0);
  try {
    const at = Date.now();
    const { ok, hint, results } = await streamCommands('/api/project/test', { projectDir: dir }, [{ line: testCommand }], 0);
    recordRun(dir, { at, ok, results, browser: '', headed: false, install: false });
    if (state.home?.project.dir === dir)
      renderHome();
    progress.finish(ok, ok ? 'The tests passed' : 'Some tests failed, or the tests could not run. The output below says why.', hint);
    setStatus(ok ? 'The tests passed.' : 'The tests did not pass. See the output.', ok ? 'ok' : 'error');
  } catch (error) {
    progress.finish(false, 'Could not run the tests');
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

async function updateImported(project, card) {
  if (stillRunning())
    return;
  setBusy(true);
  try {
    const result = await (await api('/api/import/update', { projectDir: project.dir })).json();
    selectTab('output');
    $('output').textContent += `\nUpdated ${project.dir}\n${result.changes.map(c => `  ${c}`).join('\n') || '  Nothing to change.'}\n${result.manual.length ? `To do by hand:\n${result.manual.map(m => `  ${m}`).join('\n')}\n` : ''}Then run: ${result.installCommand}\n`;
    card.replaceWith(renderFound(result.project));
    setStatus(`Updated ${result.changes.length} package${result.changes.length === 1 ? '' : 's'}. Install and run tests to try them.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

async function runImported(project) {
  if (stillRunning())
    return;
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  const commands = [...project.setupCommands, project.testCommand];
  progress.start(`Setting up ${project.config.projectName}`, commands.map(c => c === project.testCommand ? { label: 'Running the tests' } : stepLabel(c)));
  progress.reach(0);
  try {
    const at = Date.now();
    const { ok, hint, results } = await streamCommands('/api/import/run', { projectDir: project.dir, runTests: true }, commands, 0);
    recordRun(project.dir, { at, ok, results, browser: '', headed: false, install: true });
    progress.finish(ok, ok ? 'Installed, and the tests passed' : 'A step failed. The output below says why.', hint);
    setStatus(ok ? `Ready: ${project.dir}` : 'A command failed. See the output.', ok ? 'ok' : 'error');
  } catch (error) {
    progress.finish(false, 'Could not run the project');
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

function useInForm(project) {
  showGitPanel(false);
  selectCombo(project.comboId, { ...project.config, standard: undefined });
  setStatus(`Loaded the choices of ${project.config.projectName}. Export config saves them as qa-standard.json.`, 'ok');
}

// ---------- Project home ----------

/*
 * After a project is created or opened, the left side becomes its home: run the tests, see the
 * results and the report, set the address of the app, add test cases and edit files.
 */

/** Test runs of each project in this tab, newest first: { at, ok, results, browser, headed, install }. */
state.runs = {};

function recordRun(dir, run) {
  const list = state.runs[dir] ?? [];
  // Keep it small: the last 15 runs. Only the last one shows its failures, to run them again.
  state.runs[dir] = [run, ...list.map(old => old.results ? { ...old, results: { ...old.results, failures: [] } } : old)].slice(0, 15);
  saveDraftSoon();
  host.post('run-finished', { dir, ok: run.ok, results: run.results });
}

function showHome(on) {
  if (on && document.body.classList.contains('importing'))
    showGitPanel(false);
  $('form').classList.toggle('home-mode', on);
  document.body.classList.toggle('home-mode', on);
  $('home-panel').hidden = !on;
  if (!on)
    state.home = null;
  // Files and Commands are about the project that the setup form would create.
  $('tab-files').hidden = on;
  $('tab-commands').hidden = on;
  if (on && state.tab !== 'output')
    selectTab('editor');
  else if (!on)
    selectTab('files');
  $('form').scrollTop = 0;
  saveDraftSoon();
}

/** Opens the home of a project: from what the server said about it, or from its folder. */
async function openHome(projectOrDir, { quiet = false } = {}) {
  let project = projectOrDir;
  if (typeof projectOrDir === 'string') {
    const result = await (await api('/api/import/local', { dir: projectOrDir })).json();
    project = result.projects.find(p => samePath(p.dir, projectOrDir)) ?? result.projects[0];
    if (!project)
      throw new Error(`No Playwright or Selenium test project was found in ${projectOrDir}.`);
  }
  const keep = state.home?.project.dir === project.dir ? state.home : {};
  state.home = { project, report: null, env: null, saved: keep.saved ?? null,
    view: keep.view ?? state.homeView ?? 'overview', find: keep.find ?? '', inSuite: keep.inSuite ?? '', inFolder: keep.inFolder ?? '', shown: 50, suiteEdit: keep.suiteEdit ?? null,
    browser: keep.browser ?? '', suite: keep.suite ?? '', headed: keep.headed ?? false, card: keep.card ?? { casesArea: null, rerender: renderHome } };
  state.homeView = null;
  showHome(true);
  renderHome();
  if (state.workspace?.dir !== project.dir)
    setWorkspace(project.dir, project.config.projectName, undefined, true);
  if (!quiet)
    setStatus(`Opened the home of ${project.config.projectName}.`, 'ok');
  loadHomeExtras();
  // After a refresh of the page, its elements and methods are read again.
  if (state.home.view === 'library' && state.home.card.mode !== 'library')
    toggleProjectCases(project, state.home.card, null, true);
}

const samePath = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/** The report and the .env file are read after the home is shown, so it opens at once. */
async function loadHomeExtras() {
  const home = state.home;
  try {
    home.report = (await (await api('/api/project/report', { projectDir: home.project.dir })).json()).report;
  } catch {
    home.report = null;
  }
  home.env = await readEnv(home.project);
  await loadSavedCases(home);
  if (state.home === home)
    renderHome();
}

/** The test cases that were written in the page, to change them or run one of them. */
async function loadSavedCases(home) {
  try {
    home.saved = await (await api('/api/project/saved', { projectDir: home.project.dir })).json();
  } catch {
    home.saved = null;
  }
}

/** Reads BASE_URL from .env, or from .env.example when there is no .env yet. */
async function readEnv(project) {
  const read = async path => {
    try {
      return (await (await api('/api/project/file', { projectDir: project.dir, path })).json()).content;
    } catch {
      return null;
    }
  };
  const env = await read('.env');
  const example = env === null ? await read('.env.example') : null;
  const text = env ?? example;
  if (text === null)
    return null;
  const baseUrl = /^\s*BASE_URL\s*=\s*["']?([^"'#\r\n]*)/m.exec(text)?.[1].trim() ?? '';
  return { exists: env !== null, text, baseUrl };
}

async function saveBaseUrl(input, button) {
  const home = state.home;
  const value = input.value.trim();
  if (!/^(https?:\/\/|file:\/\/)\S+$/.test(value)) {
    showBanner('Enter the full address of your app, such as https://staging.example.com/.');
    input.focus();
    return;
  }
  const line = `BASE_URL=${value}`;
  const text = home.env?.text ?? '';
  const content = /^\s*BASE_URL\s*=.*$/m.test(text) ? text.replace(/^\s*BASE_URL\s*=.*$/m, line) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  button.disabled = true;
  try {
    await api('/api/project/save', { projectDir: home.project.dir, path: '.env', content, create: !home.env?.exists });
    home.env = { exists: true, text: content, baseUrl: value };
    showBanner('');
    setStatus(`Saved BASE_URL in ${home.project.dir}${home.project.dir.includes('\\') ? '\\' : '/'}.env. The next run tests ${value}.`, 'ok');
    if (state.workspace?.dir === home.project.dir)
      loadWorkspaceFiles();
    renderHome();
  } catch (error) {
    showBanner(error.message);
  } finally {
    button.disabled = false;
  }
}

/**
 * Runs the tests from the home, with the browser and "show the browser" choices. `only` picks
 * some of them: { label, files } for the tests in those files, or { label, failures } for failed ones.
 */
async function runFromHome(install, only = null) {
  if (stillRunning())
    return;
  const { project } = state.home;
  const { browser, headed } = state.home;
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  const commands = install ? [...project.setupCommands, project.testCommand] : [project.testCommand];
  progress.start(`${install ? 'Installing and testing' : 'Testing'} ${only ? only.label : project.config.projectName}${browser && !only?.failures ? ` in ${browser}` : ''}`,
      commands.map(c => c === project.testCommand ? { label: only ? 'Running the chosen tests' : 'Running the tests', hint: c.line } : stepLabel(c)));
  progress.reach(0);
  const at = Date.now();
  try {
    const { ok, hint, results } = install
      ? await streamCommands('/api/import/run', { projectDir: project.dir, runTests: true }, commands, 0)
      : await streamCommands('/api/project/test', { projectDir: project.dir, browser, headed, only: only ? { files: only.files, failures: only.failures, tags: only.tags } : undefined }, commands, 0);
    progress.finish(ok, resultTitle(ok, results), hint);
    setStatus(resultTitle(ok, results), ok ? 'ok' : 'error');
    recordRun(project.dir, { at, ok, results, browser: only?.failures ? '' : browser, headed, install, only: only?.label, seconds: Math.round((Date.now() - at) / 1000) });
  } catch (error) {
    progress.finish(false, 'Could not run the tests');
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
  // Installing changes what the scan sees; a run can leave a new report.
  if (state.home?.project.dir === project.dir) {
    if (install)
      await openHome(project.dir, { quiet: true }).catch(() => {});
    else
      loadHomeExtras();
    renderHome();
  }
}

function resultTitle(ok, results) {
  if (!results)
    return ok ? 'The tests passed' : 'The tests did not pass, or could not run. The output says why.';
  const parts = [`${results.passed} passed`, results.failed ? `${results.failed} failed` : '', results.flaky ? `${results.flaky} flaky` : '', results.skipped ? `${results.skipped} skipped` : ''].filter(Boolean);
  return `${parts.join(', ')}${results.duration ? ` in ${results.duration}` : ''}`;
}

async function updateFromHome() {
  setBusy(true);
  try {
    const result = await (await api('/api/import/update', { projectDir: state.home.project.dir })).json();
    selectTab('output');
    $('output').textContent = `Updated ${state.home.project.dir}\n${result.changes.map(c => `  ${c}`).join('\n') || '  Nothing to change.'}\n${result.manual.length ? `To do by hand:\n${result.manual.map(m => `  ${m}`).join('\n')}\n` : ''}`;
    state.home.project = result.project;
    renderHome();
    setStatus(`Updated ${result.changes.length} package${result.changes.length === 1 ? '' : 's'}. Click Install and run tests to use them.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

async function openOnComputer(app) {
  try {
    await api('/api/project/open', { projectDir: state.home.project.dir, app });
    setStatus(app === 'code' ? 'Opening the project in VS Code…' : 'Opening the folder…', 'ok');
  } catch (error) {
    showBanner(error.message);
  }
}

async function copyCommands(button) {
  const { project } = state.home;
  const text = [`cd "${project.dir}"`, ...project.setupCommands.map(c => c.line), project.testCommand.line].join('\n');
  await copyText(text);
  button.textContent = 'Copied';
  setTimeout(() => button.textContent = 'Copy the commands', 1200);
}

function packageTable(project) {
  const statusLabel = { 'up-to-date': 'up to date', 'outdated': 'update available', 'updated': 'updated, install next', 'missing': 'missing', 'unknown': 'version unclear' };
  return el('table', { class: 'pkg-table' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Package'), el('th', {}, 'Project uses'), el('th', {}, 'Newest'), el('th', {}, ''))),
      el('tbody', {}, project.packages.map(p => el('tr', {},
          el('td', {}, breakableName(p.name)),
          el('td', {}, p.current ?? (p.spec || '-')),
          el('td', {}, p.latest ?? '-'),
          el('td', {}, el('span', { class: `state ${p.status}` }, statusLabel[p.status]),
              p.major ? el('span', { class: 'state major', title: 'A new major version can need changes to your code.' }, 'major') : null)))));
}

function timeAgo(at) {
  const seconds = Math.round((Date.now() - at) / 1000);
  if (seconds < 60)
    return 'just now';
  if (seconds < 3600)
    return `${Math.round(seconds / 60)} min ago`;
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** The file of a saved test case that people look at: its test, table or feature file, not its data. */
const testFileOf = c => c.files.find(f => !/(^|\/)test-data\//.test(f)) ?? c.files[0];

/** The files that run a saved test case, without its data. */
const runFilesOf = c => c.files.filter(f => !/(^|\/)test-data\//.test(f));

/** Pictures that were loaded, so that drawing the home again does not load them again. */
const shots = new Map();

/** The page when the test failed: a small picture that opens large. */
function failureShot(project, failure, at) {
  const box = el('div', { class: 'failure-shot' });
  const key = `${project.dir}|${failure.screenshot}|${at}`;
  const show = url => {
    const label = `The page when ${failure.name} failed`;
    setChildren(box, el('button', { type: 'button', title: 'Show it large', 'aria-label': `Show the screenshot: ${label}`, onclick: () => {
      const dialog = el('dialog', { class: 'shot-dialog', 'aria-label': label },
          el('form', { method: 'dialog' }, el('span', {}, failure.name), el('button', { class: 'ghost small-button' }, 'Close')),
          el('img', { src: url, alt: label }));
      dialog.addEventListener('close', () => dialog.remove());
      // A click next to the picture closes it.
      dialog.addEventListener('click', event => event.target === dialog && dialog.close());
      document.body.append(dialog);
      dialog.showModal();
    } }, el('img', { src: url, alt: label })));
  };
  if (shots.has(key)) {
    show(shots.get(key));
    return box;
  }
  api('/api/project/screenshot', { projectDir: project.dir, path: failure.screenshot }).then(r => r.blob()).then(blob => {
    // Only the pictures of one run are kept.
    for (const [old, url] of shots) {
      if (!old.endsWith(`|${at}`)) {
        URL.revokeObjectURL(url);
        shots.delete(old);
      }
    }
    shots.set(key, URL.createObjectURL(blob));
    show(shots.get(key));
  }).catch(() => setChildren(box, el('span', { class: 'muted small-text' }, 'The screenshot is not there anymore.')));
  return box;
}

/**
 * Closes the editor that is open, after a question when it has changes that are not in the
 * project. Returns false when it stays open.
 */
async function leaveEditor(project, card) {
  if (!card.casesArea)
    return true;
  if (card.unsaved?.() && !(await askDialog('The editor has test cases or changes that are not in the project yet. Leave them?', { okLabel: 'Leave them' })))
    return false;
  if (card.casesArea)
    await toggleProjectCases(project, card);
  return true;
}

/** Opens a saved test case in the editor of the home. */
async function editSavedCase(project, card, saved) {
  if (card.editing !== saved.id) {
    if (!(await leaveEditor(project, card)))
      return;
    await toggleProjectCases(project, card, saved);
  }
  state.home.view = 'cases';
  renderHome();
  saveDraftSoon();
  $('form').scrollTop = 0;
}

async function deleteSavedCase(project, home, saved) {
  const hand = saved.changedByHand.length ? ` You changed ${saved.changedByHand.join(', ')} by hand; those changes go too.` : '';
  if (!(await askDialog(`Delete the test case "${saved.title}" and its files (${saved.files.join(', ')}) from the project?${hand}`, { okLabel: 'Delete' })))
    return;
  try {
    const result = await (await api('/api/project/saved/change', { projectDir: project.dir, id: saved.id, testCase: null, force: hand !== '' })).json();
    if (!result.written) {
      showBanner(`Nothing was deleted: ${result.changedByHand.join(', ')} changed just now. Try again.`);
    } else {
      showBanner('');
      setStatus(`Deleted "${saved.title}" and ${result.removed.length} file${result.removed.length === 1 ? '' : 's'}.`, 'ok');
      if (home.card.editing === saved.id)
        await toggleProjectCases(project, home.card);
    }
  } catch (error) {
    showBanner(error.message);
  }
  await loadSavedCases(home);
  renderHome();
  if (state.workspace?.dir === project.dir)
    loadWorkspaceFiles();
}

/** The pages of Project home. */
const homeViews = [['overview', 'Overview'], ['cases', 'Test cases'], ['suites', 'Suites'], ['library', 'Elements and methods']];

/** Opens a page of the home. The test case editor has the elements and methods too, so only one of the two is open. */
async function showHomeView(view, changes = {}) {
  const home = state.home;
  const { project, card } = home;
  if (view === 'library' && card.mode !== 'library') {
    if (!(await leaveEditor(project, card)))
      return;
    await toggleProjectCases(project, card, null, true);
    if (!card.casesArea)
      return;
  } else if (view !== 'library' && card.mode === 'library') {
    await toggleProjectCases(project, card);
  }
  if (state.home !== home)
    return;
  Object.assign(home, { view, shown: 50 }, changes);
  renderHome();
  saveDraftSoon();
  // Each page starts at its top, also when the one before it was scrolled down.
  $('form').scrollTop = 0;
  $('home-nav')?.querySelector('[aria-current]')?.focus({ preventScroll: true });
}

/** Opens the editor with nothing in it, to write or import new test cases. */
async function openNewCases() {
  const { project, card } = state.home;
  if (card.mode !== 'add') {
    if (!(await leaveEditor(project, card)))
      return;
    await toggleProjectCases(project, card);
  }
  state.home.view = 'cases';
  renderHome();
  saveDraftSoon();
  $('form').scrollTop = 0;
}

const plural = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The suites of the project: those of the saved test cases, and those in tests that were written by hand. */
function suitesOf(home) {
  const cases = home.saved?.cases ?? [];
  const names = new Set([...(home.saved?.suites ?? []), ...cases.flatMap(c => c.tags ?? [])]);
  return [...names].sort().map(name => ({ name, cases: cases.filter(c => c.tags?.includes(name)) }));
}

/**
 * Whether a saved test case matches a search: all words are in its title, folder and suites, or
 * the text as typed is in a step or in the name of a file.
 */
function caseMatches(c, text) {
  const find = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!find)
    return true;
  const about = [c.title, c.folder, ...(c.tags ?? [])].join(' ').toLowerCase();
  return find.split(' ').every(word => about.includes(word))
    || [...c.files, ...c.steps.flatMap(s => [s.target, s.value])].some(part => part?.toLowerCase().includes(find));
}

const inFolder = (c, folder) => c.folder === folder || !!c.folder?.startsWith(`${folder}/`);

/** The page with the saved test cases: search, filters and the list, or the editor when one is open. */
function casesView(home) {
  const { project, card } = home;
  const saved = home.saved?.cases ?? [];
  if (card.casesArea && card.mode !== 'library') {
    return el('section', { class: 'home-view', 'aria-label': card.editing ? 'Edit a test case' : 'Add test cases' },
        el('div', {}, el('button', { type: 'button', class: 'link-button', onclick: () => leaveEditor(project, card) }, '← All test cases')),
        card.casesArea);
  }
  const runDisabled = !project.scan.installed;
  const runTitle = text => runDisabled ? 'Install the packages first' : text;
  const suites = suitesOf(home).filter(s => s.cases.length);
  // A test in checkout/payment is found under checkout too.
  const folders = [...new Set(saved.flatMap(c => (c.folder ?? '').split('/').filter(Boolean).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))]
    .sort((a, b) => a.localeCompare(b));
  if (home.inSuite && home.inSuite !== '-' && !suites.some(s => s.name === home.inSuite))
    home.inSuite = '';
  if (home.inFolder && home.inFolder !== '-' && !folders.includes(home.inFolder))
    home.inFolder = '';
  const listBox = el('div', { class: 'case-groups' });
  const found = el('div', { class: 'case-found' });

  const caseRow = c => el('li', {},
      el('div', { class: 'home-case-text' },
          el('button', { type: 'button', class: 'case-title', title: 'Opens the test case to change it', onclick: () => editSavedCase(project, card, c) }, c.title),
          el('div', { class: 'case-meta' },
              el('span', { class: 'muted small-text' }, [plural(c.steps.length, 'step'), c.data ? plural(c.data.rows.length, 'row of data', 'rows of data') : '', c.changedByHand.length ? 'changed by hand' : ''].filter(Boolean).join(' · ')),
              (c.tags ?? []).map(tag => el('button', { type: 'button', class: 'suite-tag', title: `Shows only the ${tag} suite`, onclick: () => {
                home.inSuite = tag;
                renderHome();
              } }, tag)))),
      el('div', { class: 'home-case-actions' },
          el('button', { type: 'button', class: 'secondary small-button', disabled: runDisabled, title: runTitle('Runs only this test'), 'aria-label': `Run ${c.title}`,
            onclick: () => runFromHome(false, { label: `"${c.title}"`, files: runFilesOf(c) }) }, 'Run'),
          el('button', { type: 'button', class: 'ghost small-button', title: `Opens ${testFileOf(c)} in the editor`, 'aria-label': `Code of ${c.title}`, onclick: () => {
            setWorkspace(project.dir, project.config.projectName, testFileOf(c));
            selectTab('editor');
          } }, 'Code'),
          el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Edit ${c.title}`, onclick: () => editSavedCase(project, card, c) }, 'Edit'),
          el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Delete ${c.title}`, onclick: () => deleteSavedCase(project, home, c) }, 'Delete')));

  /** Only the list is drawn again while somebody types in the search field. */
  const draw = () => {
    const list = saved.filter(c => caseMatches(c, home.find)
      && (!home.inSuite || (home.inSuite === '-' ? !c.tags?.length : c.tags?.includes(home.inSuite)))
      && (!home.inFolder || (home.inFolder === '-' ? !c.folder : inFolder(c, home.inFolder))));
    const filtered = home.find.trim() || home.inSuite || home.inFolder;
    setChildren(found,
        el('span', { class: 'muted small-text', role: 'status' }, filtered ? `${list.length} of ${plural(saved.length, 'test case')}` : plural(saved.length, 'test case')),
        filtered && list.length ? el('button', { type: 'button', class: 'secondary small-button', disabled: runDisabled, title: runTitle('Runs only the test cases in this list'),
          onclick: () => runFromHome(false, { label: plural(list.length, 'chosen test case'), files: [...new Set(list.flatMap(runFilesOf))] }) }, list.length === 1 ? 'Run this one' : `Run these ${list.length}`) : null,
        filtered ? el('button', { type: 'button', class: 'link-button small-text', onclick: () => {
          Object.assign(home, { find: '', inSuite: '', inFolder: '', shown: 50 });
          renderHome();
          $('case-find')?.focus();
        } }, 'Clear the filters') : null);
    // By folder, those without one first.
    const sorted = [...list].sort((a, b) => (a.folder ?? '').localeCompare(b.folder ?? ''));
    const part = sorted.slice(0, home.shown);
    const groups = [...Map.groupBy(part, c => c.folder ?? '')];
    setChildren(listBox,
        list.length ? null : el('p', { class: 'muted' }, 'No test case matches. Try fewer words, or clear the filters.'),
        groups.map(([folder, cases]) => el('div', { class: 'case-group' },
            folder || folders.length ? el('div', { class: 'home-folder' },
                el('h4', { class: 'found-sub' }, folder || 'Without a folder'),
                folder ? el('button', { type: 'button', class: 'link-button small-text', disabled: runDisabled, 'aria-label': `Run the folder ${folder}`, title: runTitle(`Runs all tests in ${folder}`),
                  onclick: () => runFromHome(false, { label: `the folder ${folder}`, files: [...new Set(saved.filter(c => inFolder(c, folder)).flatMap(runFilesOf))] }) }, 'Run folder') : null) : null,
            el('ul', { class: 'home-cases' }, cases.map(caseRow)))),
        list.length > part.length ? el('button', { type: 'button', class: 'ghost', onclick: () => {
          home.shown += 50;
          draw();
        } }, `Show more (${list.length - part.length} left)`) : null);
  };
  const filter = (id, label, key, none, names) => el('label', { class: 'field' }, el('span', {}, label),
      el('select', { id, onchange: event => set(key, event.target.value) },
          el('option', { value: '' }, 'All'),
          names.map(name => el('option', { value: name, selected: home[key] === name }, name)),
          el('option', { value: '-', selected: home[key] === '-' }, none)));
  const set = (key, value) => {
    home[key] = value;
    home.shown = 50;
    draw();
  };
  if (saved.length)
    draw();
  return el('section', { class: 'home-view', 'aria-labelledby': 'home-cases-title' },
      el('div', { class: 'view-head' },
          el('h3', { id: 'home-cases-title' }, 'Test cases'),
          el('button', { type: 'button', class: 'primary', onclick: openNewCases }, 'Add test cases')),
      home.saved?.errors.length ? el('p', { class: 'banner-note' }, home.saved.errors.join(' ')) : null,
      saved.length ? [
        el('div', { class: 'case-filters' },
            el('label', { class: 'field grow' }, el('span', {}, 'Search'),
                el('input', { type: 'search', id: 'case-find', value: home.find, spellcheck: 'false', placeholder: 'Title, step, element or file', oninput: event => set('find', event.target.value) })),
            suites.length ? filter('case-suite', 'Suite', 'inSuite', 'Not in a suite', suites.map(s => s.name)) : null,
            folders.length ? filter('case-folder', 'Folder', 'inFolder', 'Without a folder', folders) : null),
        found,
        listBox,
      ] : el('div', { class: 'view-empty' },
          el('p', {}, el('strong', {}, home.saved ? 'No test cases yet' : 'Loading the test cases…')),
          home.saved ? el('p', { class: 'muted' }, 'Write one step by step, record it in a browser window, or import a CSV or Excel file. Each one becomes a test in this project, and is listed here to run, change or delete it.') : null));
}

/** Reads the saved test cases again and draws what shows them. */
async function refreshSaved(home) {
  await loadSavedCases(home);
  if (state.home === home)
    renderHome();
  if (state.workspace?.dir === home.project.dir)
    loadWorkspaceFiles();
}

/** Writes new suites of saved test cases: { testCase, tags } for each that changes. Returns false when they were not all written. */
async function saveSuites(home, changes) {
  const { project } = home;
  const hand = changes.filter(c => c.testCase.changedByHand.length);
  if (hand.length && !(await askDialog(`You changed the code of ${hand.map(c => `"${c.testCase.title}"`).join(', ')} by hand. A change of its suites writes the test again from its steps, and those changes are lost. Go on?`, { okLabel: 'Replace my changes' })))
    return false;
  setBusy(true);
  try {
    for (const [i, { testCase, tags }] of changes.entries()) {
      setStatus(`Writing test ${i + 1} of ${changes.length}…`, 'busy');
      const { title, steps, data, folder } = testCase;
      const result = await (await api('/api/project/saved/change', { projectDir: project.dir, id: testCase.id, force: testCase.changedByHand.length > 0,
        testCase: { title, steps, ...(data ? { data } : {}), ...(folder ? { folder } : {}), ...(tags.length ? { tags } : {}) } })).json();
      if (!result.written)
        throw new Error(`The code of "${title}" was changed just now, so its suites stay as they were. Try again.`);
    }
    showBanner('');
    return true;
  } catch (error) {
    showBanner(error.message);
    return false;
  } finally {
    setBusy(false);
    await refreshSaved(home);
  }
}

/** The form of a new suite, or of one that changes: its name and which test cases are in it. */
function suiteForm(home) {
  const edit = home.suiteEdit;
  const saved = home.saved?.cases ?? [];
  const taken = suitesOf(home).map(s => s.name);
  const problem = el('p', { class: 'problem', role: 'status' });
  const count = el('span', { class: 'muted small-text', role: 'status' });
  const box = el('div', { class: 'suite-choose', role: 'group', 'aria-label': 'Test cases' });
  const save = el('button', { type: 'button', class: 'primary', onclick: () => submit() }, 'Save the suite');
  // "Smoke tests" becomes smoke_tests, as suites are tags in the code.
  const names = () => tagsOf({ tagsText: edit.name.trim().replace(/[^\S,;]+/g, '_') });
  const check = () => {
    const [name, second] = names();
    const message = second ? 'Use one name, without a comma.' : !name ? 'Give the suite a name, such as smoke.'
      : suiteProblem({ tagsText: name }) || (name !== edit.old && taken.includes(name) ? `There is a suite ${name} already.` : '');
    problem.textContent = edit.name.trim() ? message : '';
    problem.hidden = !problem.textContent;
    count.textContent = edit.ids.size ? `${plural(edit.ids.size, 'test case')} chosen` : 'Choose at least one test case';
    save.disabled = !!message || !edit.ids.size;
    return !save.disabled;
  };
  const draw = () => {
    const list = saved.filter(c => caseMatches(c, edit.find));
    setChildren(box, list.length ? list.map(c => el('label', { class: 'check' },
        el('input', { type: 'checkbox', checked: edit.ids.has(c.id), onchange: event => {
          edit.ids[event.target.checked ? 'add' : 'delete'](c.id);
          check();
        } }),
        el('span', {}, c.title, c.folder ? el('span', { class: 'muted small-text' }, ` · ${c.folder}`) : null))) : el('p', { class: 'muted' }, 'No test case matches.'));
  };
  const submit = async () => {
    if (!check())
      return;
    const [name] = names();
    const changes = saved.flatMap(testCase => {
      const before = testCase.tags ?? [];
      const tags = before.filter(t => t !== edit.old && t !== name);
      if (edit.ids.has(testCase.id))
        tags.splice(before.includes(edit.old) ? before.indexOf(edit.old) : tags.length, 0, name);
      return tags.join() === before.join() ? [] : [{ testCase, tags }];
    });
    if (changes.length && !(await saveSuites(home, changes)))
      return;
    home.suiteEdit = null;
    renderHome();
    setStatus(`Saved the suite ${name} with ${plural(edit.ids.size, 'test case')}.`, 'ok');
  };
  draw();
  check();
  return el('section', { class: 'home-view', 'aria-labelledby': 'suite-form-title' },
      el('h3', { id: 'suite-form-title' }, edit.old ? `Change the ${edit.old} suite` : 'New suite'),
      el('label', { class: 'field' }, el('span', {}, 'Name'),
          el('input', { type: 'text', id: 'suite-name', value: edit.name, maxlength: '30', spellcheck: 'false', autocapitalize: 'none', placeholder: 'smoke', oninput: event => {
            edit.name = event.target.value;
            check();
          }, onkeydown: event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          } })),
      problem,
      el('label', { class: 'field' }, el('span', {}, 'Test cases in this suite'),
          el('input', { type: 'search', id: 'suite-find', value: edit.find, spellcheck: 'false', placeholder: 'Search the test cases', oninput: event => {
            edit.find = event.target.value;
            draw();
          } })),
      box,
      el('div', { class: 'git-actions' }, save,
          el('button', { type: 'button', class: 'ghost', onclick: () => {
            home.suiteEdit = null;
            renderHome();
          } }, 'Cancel'), count));
}

/** The page with the suites: each with its number of test cases, to run, show or change it. */
function suitesView(home) {
  if (home.suiteEdit)
    return suiteForm(home);
  const { project } = home;
  const suites = suitesOf(home);
  const saved = home.saved?.cases ?? [];
  const runDisabled = !project.scan.installed;
  const open = (old, cases) => {
    home.suiteEdit = { old, name: old, find: '', ids: new Set(cases.map(c => c.id)) };
    renderHome();
    $('suite-name')?.focus();
  };
  const remove = async suite => {
    if (!(await askDialog(`Remove the suite ${suite.name}? ${suite.cases.length === 1 ? 'Its test case stays' : `Its ${suite.cases.length} test cases stay`} in the project, without this suite.`, { okLabel: 'Remove the suite' })))
      return;
    if (await saveSuites(home, suite.cases.map(c => ({ testCase: c, tags: c.tags.filter(t => t !== suite.name) }))))
      setStatus(`Removed the suite ${suite.name}.`, 'ok');
  };
  return el('section', { class: 'home-view', 'aria-labelledby': 'home-suites-title' },
      el('div', { class: 'view-head' },
          el('h3', { id: 'home-suites-title' }, 'Suites'),
          el('button', { type: 'button', class: 'primary', disabled: !saved.length, title: saved.length ? null : 'Add a test case first', onclick: () => open('', []) }, 'New suite')),
      el('p', { class: 'muted small-text' }, 'A suite is a group of tests that you run together, such as smoke before each release. A test can be in several suites.'),
      suites.length ? el('ul', { class: 'home-cases' }, suites.map(suite => el('li', {},
          el('div', { class: 'home-case-text' },
              el('strong', {}, suite.name),
              el('div', { class: 'muted small-text' }, suite.cases.length ? plural(suite.cases.length, 'test case') : 'Set in test files that were written by hand')),
          el('div', { class: 'home-case-actions' },
              el('button', { type: 'button', class: 'secondary small-button', disabled: runDisabled, title: runDisabled ? 'Install the packages first' : `Runs only the tests of the ${suite.name} suite`, 'aria-label': `Run the ${suite.name} suite`,
                onclick: () => runFromHome(false, { label: `the ${suite.name} suite`, tags: [suite.name] }) }, 'Run'),
              suite.cases.length ? [
                el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Show the tests of ${suite.name}`, onclick: () => showHomeView('cases', { inSuite: suite.name, find: '', inFolder: '' }) }, 'Show tests'),
                el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Change the ${suite.name} suite`, onclick: () => open(suite.name, suite.cases) }, 'Change'),
                el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Remove the ${suite.name} suite`, onclick: () => remove(suite) }, 'Remove'),
              ] : null))))
        : el('div', { class: 'view-empty' },
            el('p', {}, el('strong', {}, home.saved ? 'No suites yet' : 'Loading the suites…')),
            home.saved ? el('p', { class: 'muted' }, saved.length ? 'Click New suite, name it, for example smoke or regression, and tick its test cases.' : 'Add a test case first. Then you can group your test cases in suites, such as smoke and regression.') : null));
}

/** Says which tests are from before a change of an element or method, and updates them. Null when there are none. */
function updateNotice(home) {
  const update = home.saved?.update;
  if (!update || !(update.tests.length + update.byHand.length + update.problems.length))
    return null;
  const { project, card } = home;
  const run = async (force, about) => {
    if (stillRunning())
      return;
    setBusy(true);
    try {
      await card.flush?.();
      const result = await (await api('/api/project/saved/update', { projectDir: project.dir, force })).json();
      showBanner('');
      setStatus(result.tests.length ? `Updated ${about ?? plural(result.tests.length, 'test')}.` : 'All tests are up to date.', 'ok');
    } catch (error) {
      showBanner(error.message);
    } finally {
      setBusy(false);
    }
    await refreshSaved(home);
  };
  const caseOf = id => home.saved.cases.find(c => c.id === id);
  return el('section', { class: 'home-card update-notice', 'aria-label': 'Tests to update' },
      update.tests.length ? el('div', { class: 'update-line' },
          el('div', {},
              el('strong', {}, `${plural(update.tests.length, 'test')} ${update.tests.length === 1 ? 'uses' : 'use'} an element or a method that changed.`),
              el('details', {}, el('summary', { class: 'small-text' }, 'Show which'),
                  el('ul', {}, update.tests.map(t => el('li', {}, t.title, t.files.length ? el('span', { class: 'muted small-text' }, ` ${t.files.join(', ')}`) : null))))),
          el('button', { type: 'button', class: 'primary', onclick: () => run([]) }, update.tests.length === 1 ? 'Update the test' : 'Update the tests')) : null,
      update.byHand.map(t => el('div', { class: 'update-line' },
          el('div', {}, el('strong', {}, t.title), ` uses a change too, but you changed ${t.files.join(' and ')} by hand.`),
          el('button', { type: 'button', class: 'ghost small-button', onclick: async () => {
            if (await askDialog(`Update "${t.title}"? The test is written again from its steps, and your changes in ${t.files.join(' and ')} are lost.`, { okLabel: 'Replace my changes' }))
              run([t.id], `"${t.title}"`);
          } }, 'Replace my changes'))),
      update.problems.map(t => el('div', { class: 'update-line' },
          el('div', {}, el('strong', {}, t.title), ` cannot be updated. ${t.problem}`),
          caseOf(t.id) ? el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Edit ${t.title}`, onclick: () => editSavedCase(project, card, caseOf(t.id)) }, 'Edit') : null)));
}

/** Draws only the notice again, so that typing in an editor goes on. */
function redrawUpdateNotice() {
  if (state.home && $('home-update'))
    setChildren($('home-update'), updateNotice(state.home));
}

function renderHome() {
  const home = state.home;
  if (!home)
    return;
  // The home is drawn again when a run ends, for example. What somebody is typing in stays active.
  const active = $('home-panel').contains(document.activeElement) ? document.activeElement : null;
  const at = active && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
  drawHome(home);
  if (!active || document.activeElement === active)
    return;
  const next = active.isConnected ? active : active.id ? $(active.id) : null;
  next?.focus({ preventScroll: true });
  if (next && at && at[0] !== null)
    next.setSelectionRange(...at);
}

function drawHome(home) {
  const { project } = home;
  const combo = state.catalog.combos.find(c => c.id === project.comboId);
  const pattern = state.catalog.patterns.find(p => p.id === project.config.pattern);
  const scan = project.scan;
  const runs = state.runs[project.dir] ?? [];
  const last = runs[0];
  const outdated = project.packages.filter(p => p.status === 'outdated' || (p.status === 'missing' && p.required));
  const node = combo.framework === 'playwright' && ['typescript', 'javascript'].includes(combo.language);
  const canHead = combo.framework === 'selenium' || node || combo.language === 'python' || ['java', 'csharp'].includes(combo.language);
  const missingTools = scan.tools.filter(t => !t.found);
  const tests = scan.tests.scenarioCount ? `${scan.tests.scenarioCount} scenarios` : `${scan.tests.testCount} test${scan.tests.testCount === 1 ? '' : 's'}`;
  const fileName = (path) => path.split(/[\\/]/).pop();

  const head = el('div', { class: 'home-head' },
      el('div', { class: 'home-title' },
          el('p', { class: 'eyebrow' }, 'Project home'),
          el('h2', { id: 'home-title' }, project.config.projectName || fileName(project.dir)),
          el('p', { class: 'muted small-text' }, `${combo.framework === 'playwright' ? 'Playwright' : 'Selenium'} · ${combo.languageLabel} · ${pattern?.label ?? project.config.pattern} · ${tests}`),
          el('p', { class: 'home-path', title: project.dir }, el('code', {}, project.dir))),
      el('div', { class: 'home-head-actions' },
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => openOnComputer('folder') }, 'Open folder'),
          host.embedded ? el('button', { type: 'button', class: 'ghost small-button', title: 'Open this folder in VS Code', onclick: () => host.post('open-folder', { dir: project.dir }) }, 'Open in VS Code')
            : state.catalog.hasCode ? el('button', { type: 'button', class: 'ghost small-button', onclick: () => openOnComputer('code') }, 'Open in VS Code') : null,
          el('button', { type: 'button', class: 'ghost small-button', title: 'Back to the setup form, to create another project', onclick: () => showHome(false) }, 'New project')));

  const browsers = node ? scan.browsers : [];
  const suites = home.saved?.suites ?? [];
  if (home.suite && !suites.includes(home.suite))
    home.suite = '';
  updateSuiteLists();
  const runCard = el('section', { class: 'home-card', 'aria-labelledby': 'home-run-title' },
      el('h3', { id: 'home-run-title' }, 'Run the tests'),
      el('p', { class: 'home-ready' },
          el('span', { class: `state ${scan.installed ? 'up-to-date' : 'outdated'}` }, scan.installed ? 'ready' : 'install first'), ' ', scan.installedHint),
      toolsNotice(missingTools),
      el('div', { class: 'home-run-options' },
          suites.length ? el('label', { class: 'field' }, el('span', {}, 'Suite'),
              el('select', { id: 'home-suite', onchange: event => {
                home.suite = event.target.value;
                renderHome();
                $('home-suite')?.focus();
              } },
                  el('option', { value: '' }, 'All tests'),
                  suites.map(s => el('option', { value: s, selected: home.suite === s }, s)))) : null,
          browsers.length > 1 ? el('label', { class: 'field' }, el('span', {}, scan.browserKind === 'projects' ? 'Test project' : 'Browser'),
              el('select', { id: 'home-browser', onchange: event => home.browser = event.target.value },
                  el('option', { value: '' }, `All (${browsers.join(', ')})`),
                  browsers.map(b => el('option', { value: b, selected: home.browser === b }, b)))) : null,
          canHead ? el('label', { class: 'check' },
              el('input', { type: 'checkbox', id: 'home-headed', checked: !!home.headed, onchange: event => home.headed = event.target.checked }),
              ' Show the browser while the tests run') : null),
      el('div', { class: 'git-actions' },
          el('button', { type: 'button', class: scan.installed ? 'primary' : 'ghost', disabled: !scan.installed, title: !scan.installed ? 'Install the packages first' : home.suite ? `Runs only the tests of the ${home.suite} suite` : `Runs ${project.testCommand.line}`,
            onclick: () => runFromHome(false, home.suite ? { label: `the ${home.suite} suite`, tags: [home.suite] } : null) }, home.suite ? `Run the ${home.suite} suite` : 'Run tests'),
          el('button', { type: 'button', class: scan.installed ? 'ghost' : 'primary', onclick: () => runFromHome(true) }, scan.installed ? `Install again and run${home.suite ? ' all tests' : ''}` : 'Install and run tests')));

  const failures = last?.results?.failures ?? [];
  const runDisabled = !scan.installed;
  const resultsCard = el('section', { class: 'home-card', 'aria-labelledby': 'home-results-title' },
      el('h3', { id: 'home-results-title' }, 'Last run'),
      last ? el('div', { class: `home-result ${last.ok ? 'ok' : 'failed'}` },
          el('span', { class: 'home-result-icon', 'aria-hidden': 'true' }, last.ok ? '✓' : '✕'),
          el('div', {},
              el('strong', {}, resultTitle(last.ok, last.results)),
              el('p', { class: 'muted small-text' }, `${timeAgo(last.at)}${last.only ? ` · only ${last.only}` : ''}${last.browser ? ` · ${last.browser}` : ''}${last.headed ? ' · browser shown' : ''}${last.install ? ' · with install' : ''}`)))
        : el('p', { class: 'muted small-text' }, 'No run yet in this tab. Click Run tests to see the results here.'),
      failures.length ? el('div', { class: 'home-failures' },
          el('div', { class: 'home-failures-head' },
              el('h4', { class: 'found-sub' }, `Failed (${last.results.failed || failures.length})`),
              el('button', { type: 'button', class: 'secondary small-button', disabled: runDisabled, title: 'Runs only the tests that failed in the last run', onclick: () => runFromHome(false, { label: failures.length === 1 ? 'the failed test' : 'the failed tests', failures: failures.map(f => f.name) }) },
                  failures.length === 1 ? 'Run the failed test again' : `Run the ${failures.length} failed tests again`)),
          last.results.failed > failures.length ? el('p', { class: 'muted small-text' }, `The first ${failures.length} are listed.`) : null,
          el('ul', {}, failures.map(f => el('li', {}, el('code', {}, f.name),
              f.step ? el('div', { class: 'failed-step' }, `Failed at step ${f.step.number}: ${f.step.text} `,
                  el('button', { type: 'button', class: 'link-button', title: `Opens ${f.step.file} in the editor`, onclick: () => {
                    setWorkspace(project.dir, project.config.projectName, f.step.file);
                    selectTab('editor');
                  } }, `${f.step.file} line ${f.step.line}`)) : null,
              f.message ? el('span', { class: 'muted' }, f.message) : null,
              failures.length > 1 ? el('div', {}, el('button', { type: 'button', class: 'link-button', disabled: runDisabled, 'aria-label': `Run ${f.name} again`, onclick: () => runFromHome(false, { label: 'one failed test', failures: [f.name] }) }, 'Run only this test')) : null,
              f.screenshot ? failureShot(project, f, last.at) : null)))) : null,
      el('div', { class: 'git-actions' },
          home.report ? el('button', { type: 'button', class: 'secondary', title: `Updated ${timeAgo(home.report.updatedAt)}`, onclick: () => openUrl(home.report.url) }, `Open the ${home.report.label}`) : null,
          last ? el('button', { type: 'button', class: 'ghost', onclick: () => selectTab('output') }, 'Show the output') : null),
      !home.report && last ? el('p', { class: 'muted small-text' }, 'No HTML report found yet. Playwright writes one to playwright-report; for others, turn on the HTML report or Allure feature when you create a project.') : null,
      runs.length > 1 ? el('details', { class: 'scan-more' },
          el('summary', {}, `Earlier runs (${runs.length - 1})`),
          el('ul', { class: 'home-history' }, runs.slice(1).map(run => el('li', {},
              el('span', { class: `state ${run.ok ? 'up-to-date' : 'missing'}` }, run.ok ? 'passed' : 'failed'), ' ',
              resultTitle(run.ok, run.results), el('span', { class: 'muted' }, ` · ${timeAgo(run.at)}${run.only ? ` · only ${run.only}` : ''}${run.browser ? ` · ${run.browser}` : ''}`))))) : null);

  const envCard = home.env || scan.baseUrl ? el('section', { class: 'home-card', 'aria-labelledby': 'home-app-title' },
      el('h3', { id: 'home-app-title' }, 'Your app'),
      home.env ? (() => {
        const input = el('input', { type: 'text', value: home.env.baseUrl, placeholder: 'https://staging.example.com/', spellcheck: 'false', 'aria-label': 'Base URL' });
        const button = el('button', { type: 'button', class: 'secondary', onclick: () => saveBaseUrl(input, button) }, 'Save');
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            saveBaseUrl(input, button);
          }
        });
        return [
          el('p', { class: 'muted small-text' }, 'The address the tests open. It is saved as BASE_URL in the project\'s .env file, which stays on this computer (it is in .gitignore).'),
          el('div', { class: 'path-input' }, input, button),
          home.env.baseUrl ? null : el('p', { class: 'muted small-text' }, /demo-site/.test(home.env.text) ? 'Empty now, so the tests open the demo login page in demo-site/. Enter the address of your app to test it instead.' : 'Not set yet, so the tests use the default in the project settings.'),
          home.env.exists ? null : el('p', { class: 'muted small-text' }, 'There is no .env yet; saving makes one from .env.example.'),
        ];
      })() : el('p', { class: 'small-text' }, 'The tests open ', el('code', {}, scan.baseUrl), el('span', { class: 'muted' }, `, set in ${scan.baseUrlFile}.`))) : null;

  const nextCard = el('section', { class: 'home-card', 'aria-labelledby': 'home-next-title' },
      el('h3', { id: 'home-next-title' }, 'Next steps'),
      el('div', { class: 'home-next' },
          el('button', { type: 'button', class: home.saved && !home.saved.cases.length ? 'primary' : 'ghost', onclick: openNewCases }, 'Add test cases'),
          el('button', { type: 'button', class: 'ghost', onclick: () => {
            setWorkspace(project.dir, project.config.projectName);
            selectTab('editor');
          } }, 'Edit files'),
          outdated.length ? el('button', { type: 'button', class: 'ghost', onclick: updateFromHome }, `Update ${outdated.length} package${outdated.length === 1 ? '' : 's'}`) : null,
          (() => {
            const button = el('button', { type: 'button', class: 'ghost', title: 'To run the project in your own terminal', onclick: () => copyCommands(button) }, 'Copy the commands');
            return button;
          })(),
          el('button', { type: 'button', class: 'ghost', title: 'Load these choices into the setup form, for example to export them as a team standard', onclick: () => useInForm(project) }, 'Use as a team standard')));

  const aboutCard = el('details', { class: 'home-card home-about' },
      el('summary', {}, el('h3', {}, 'What is in this project')),
      scanSummary(project),
      el('h4', { class: 'found-sub' }, 'Main packages'),
      packageTable(project),
      project.notes.length ? el('ul', { class: 'muted small-text' }, project.notes.map(n => el('li', {}, n))) : null);

  const counts = { cases: home.saved?.cases.length, suites: home.saved && suitesOf(home).length };
  const nav = el('nav', { id: 'home-nav', class: 'home-nav', 'aria-label': 'Pages of this project' }, homeViews.map(([id, label]) =>
    el('button', { type: 'button', 'aria-current': home.view === id ? 'page' : null, onclick: () => showHomeView(id) }, label, counts[id] ? el('span', { class: 'count' }, String(counts[id])) : null)));
  const view = home.view === 'cases' ? casesView(home) : home.view === 'suites' ? suitesView(home)
    : home.view === 'library' ? el('section', { class: 'home-view', 'aria-label': 'Elements and methods' }, home.card.mode === 'library' ? home.card.casesArea : el('p', { class: 'muted' }, 'Loading…'))
    : [runCard, resultsCard, envCard, nextCard, aboutCard];
  setChildren($('home-panel'), head, nav, el('div', { id: 'home-update' }, updateNotice(home)), view,
      el('p', { class: 'trust' }, 'Running the tests runs this project\'s code on your computer. Do it only for projects you trust.'));
}

// ---------- Test cases ----------

const targetHelp = [
  ['label:Username', 'the field with this label'],
  ['role:button:Log in', 'a button, link, heading, checkbox... by its name'],
  ['text:Welcome', 'the element that shows this text'],
  ['placeholder:Search', 'the field with this placeholder'],
  ['testid:submit', 'the element with data-testid="submit"'],
  ['xpath://h1', 'an XPath'],
  ['#login .submit', 'anything else is a CSS selector'],
  ['Login button', 'a named element: give it a name once under Named elements, then pick it in any step'],
];

const stepActionInfo = () => state.catalog.stepActions;

/** What is missing in a step, or '' when it can become code. The server checks it again. */
function stepProblem(step, inMethod = false) {
  const info = stepActionInfo()[step.action];
  if (!info)
    return 'Choose an action.';
  const target = (step.target ?? '').trim();
  const value = step.value ?? '';
  if (step.action === 'callMethod') {
    if (inMethod)
      return 'A method cannot call another method. Copy its steps here instead.';
    if (!target)
      return 'Pick the method to call.';
    const method = readyMethods().find(m => m.name === target);
    if (!method)
      return (lib.methods ?? []).some(m => m.name.trim() === target) ? `The method "${target}" is not finished yet.` : `There is no method "${target}". Add it under Methods.`;
    const wanted = method.params?.length ?? 0;
    const given = value.trim() ? value.split(';').length : 0;
    if (wanted === given)
      return '';
    if (!wanted)
      return 'This method has no inputs: leave the value empty.';
    return wanted === 1 ? `Give the value of its input ${method.params[0]}.` : `Give ${wanted} values, separated by ;, for ${method.params.join('; ')}.`;
  }
  if (info.target === 'required' && !target)
    return 'Say which element, for example label:Username or role:button:Log in.';
  if (target && info.target !== 'none') {
    const role = /^role:([^:]*)/i.exec(target);
    if (role && !/^[a-z]+$/i.test(role[1].trim()))
      return 'Add the role, for example role:button:Log in.';
    if (/^(label|text|placeholder|testid|css|xpath):\s*$/i.test(target))
      return 'Add the text after the colon.';
  }
  if (step.action === 'press')
    return /^[A-Za-z0-9+]+$/.test(value.trim()) ? '' : 'Name a key, such as Enter, Tab or ArrowDown.';
  if (step.action === 'repeat')
    return /^\d{1,4}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 1000 ? '' : 'Say how many times, from 1 to 1000.';
  if (step.action === 'expectCount')
    return /^\d{1,6}$/.test(value.trim()) ? '' : 'Say how many, as a whole number such as 3.';
  if (step.action === 'store') {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value.trim()))
      return 'Name it with letters, digits and _, starting with a letter, such as orderId. Use it later as ${orderId}.';
    if (/^(i|item)\d*$/.test(value.trim()))
      return `${value.trim()} is the name of a loop value. Choose another name.`;
  }
  if (step.action === 'waitSeconds')
    return /^\d{1,3}(\.\d{1,3})?$/.test(value.trim()) && Number(value) > 0 && Number(value) <= 300 ? '' : 'Say how many seconds, from 0.1 to 300.';
  if (step.action === 'eachPage')
    return '';
  if (step.action === 'forEach' && !value.split(/[;\n]/).some(item => item.trim()))
    return 'Add the values, separated by ;, such as red; green; blue.';
  if (info.value && !value.trim() && step.action !== 'expectValue' && step.action !== 'acceptAlert')
    return `Add the ${info.value.toLowerCase()}.`;
  return '';
}

const opensBlock = action => ['ifVisible', 'ifNotVisible', 'ifText', 'ifEnabled', 'ifChecked', 'ifUrl', 'repeat', 'forEach', 'whileVisible', 'eachPage'].includes(action);

/**
 * How far each step is indented: the steps inside an If, Repeat or For each are one level in.
 * `problem` says what is wrong with If, Else and End, or is ''. The server checks it again.
 */
function blockLayout(steps) {
  const open = [];
  let problem = '';
  const depths = steps.map((step, i) => {
    if (opensBlock(step.action)) {
      open.push({ action: step.action, hasElse: false });
      return open.length - 1;
    }
    if (step.action === 'else') {
      const top = open[open.length - 1];
      if (!top || !top.action.startsWith('if'))
        problem ||= `Step ${i + 1}: Else needs an If before it.`;
      else if (top.hasElse)
        problem ||= `Step ${i + 1}: an If can have only one Else.`;
      else
        top.hasElse = true;
      return Math.max(0, open.length - 1);
    }
    if (step.action === 'end') {
      if (!open.pop())
        problem ||= `Step ${i + 1}: End needs an If or a loop before it.`;
      return open.length;
    }
    return open.length;
  });
  if (open.length && !problem)
    problem = `Add an End after the steps of each If and loop (${open.length} still open).`;
  return { depths, problem };
}

/** The test cases that can become code: with a title and at least one step, all steps complete. */
function cleanTestCases(list, inMethod = false) {
  return list
    .filter(tc => tc.title.trim() && tc.steps.length && tc.steps.every(step => !stepProblem(step, inMethod)) && !blockLayout(tc.steps).problem && !(tc.data && dataProblem(tc)) && !suiteProblem(tc))
    .map(tc => ({
      title: tc.title.trim(),
      steps: tc.steps.map(step => {
        const info = stepActionInfo()[step.action];
        const out = { action: step.action };
        if (info.target !== 'none' && (step.target ?? '').trim())
          out.target = step.target.trim();
        if (info.value && (step.action !== 'callMethod' || (step.value ?? '').trim()))
          out.value = step.value ?? '';
        if (opensBlock(step.action) && (step.name ?? '').trim())
          out.name = step.name.trim();
        return out;
      }),
      ...(dataOf(tc) ? { data: dataOf(tc) } : {}),
      ...(tagsOf(tc).length ? { tags: tagsOf(tc) } : {}),
      ...((tc.folder ?? '').trim() ? { folder: tc.folder.trim() } : {}),
    }));
}

/** The suites of a test case, as typed: "smoke, regression" or "@smoke @regression". */
const tagsOf = tc => [...new Set((tc.tagsText ?? (tc.tags ?? []).join(', ')).split(/[,;\s]+/).map(tag => tag.replace(/^@/, '').toLowerCase().replace(/-/g, '_')).filter(Boolean))];

/** What is wrong with the suites or the folder of a test case, or ''. The server checks them again. */
function suiteProblem(tc) {
  const bad = tagsOf(tc).find(tag => !/^[a-z][a-z0-9_]{0,29}$/.test(tag));
  if (bad)
    return `The suite "${bad}" needs letters, digits and _, starting with a letter, such as smoke.`;
  const parts = (tc.folder ?? '').split(/[\\/>]+/).map(part => part.trim()).filter(Boolean);
  if (parts.length > 3)
    return 'A folder can be at most 3 levels deep, such as checkout/payment.';
  const odd = parts.find(part => !/[a-z0-9]/i.test(part) || part.length > 40);
  return odd ? `The folder "${odd}" needs letters or digits from a to z, with at most 40 characters, such as checkout.` : '';
}

/** A test case from a file or from the project, with the empty fields that the editor needs. */
const editable = tc => ({
  title: tc.title,
  steps: tc.steps.map(step => ({ target: '', value: '', ...step })),
  ...(tc.data ? { data: { ...structuredClone(tc.data), columnsText: tc.data.columns.join(', ') } } : {}),
  ...(tc.tags?.length ? { tagsText: tc.tags.join(', ') } : {}),
  ...(tc.folder ? { folder: tc.folder } : {}),
});

/** The suites and folders to pick from: the usual ones, and those of the open project. */
function updateSuiteLists() {
  if (!$('suite-names'))
    document.body.append(el('datalist', { id: 'suite-names' }), el('datalist', { id: 'folder-names' }));
  const suites = [...new Set(['smoke', 'regression', 'sanity', ...(state.home?.saved?.suites ?? []).map(s => s.toLowerCase())])];
  const folders = [...new Set((state.home?.saved?.cases ?? []).map(c => c.folder).filter(Boolean))].sort();
  setChildren($('suite-names'), suites.map(s => el('option', { value: s })), el('option', { value: 'smoke, regression' }));
  setChildren($('folder-names'), folders.map(f => el('option', { value: f })));
}

/** The test data of a test case, without empty rows; null without columns or rows. */
function dataOf(tc) {
  if (!tc.data)
    return null;
  const columns = paramsOf(tc.data.columnsText ?? tc.data.columns.join(', '));
  const rows = tc.data.rows.map(row => columns.map((_, k) => (row[k] ?? '').trim())).filter(row => row.some(Boolean));
  return columns.length && rows.length ? { columns, rows } : null;
}

/** The problem of a test case's data, or ''. */
function dataProblem(tc) {
  if (!tc.data)
    return '';
  const columns = paramsOf(tc.data.columnsText ?? tc.data.columns.join(', '));
  if (!columns.length)
    return 'Give the data columns, such as username, password.';
  const bad = columns.find(c => !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(c));
  if (bad)
    return `The column "${bad}" needs letters, digits and _, starting with a letter.`;
  if (new Set(columns).size !== columns.length)
    return 'A data column is there twice.';
  if (!dataOf(tc))
    return 'Add a row of data.';
  const used = tc.steps.map(s => `${s.target ?? ''} ${s.value ?? ''}`).join(' ');
  const unused = columns.filter(c => !used.includes(`\${${c}}`));
  return unused.length ? `No step uses ${unused.map(c => `\${${c}}`).join(', ')} yet. Use it in a step, such as Fill Username with \${${unused[0]}}.` : '';
}

/** The data table of a test case: its columns, and a row for each run of the test. */
function dataTable(tc, caseIndex, changed) {
  const data = tc.data;
  const columns = () => paramsOf(data.columnsText ?? data.columns.join(', '));
  const problem = el('div', { class: 'problem block-problem', role: 'status' });
  const recheck = () => {
    problem.textContent = dataProblem(tc);
    problem.hidden = !problem.textContent;
  };
  const grid = el('div', { class: 'data-grid' });
  const drawGrid = () => {
    const cols = columns();
    grid.style.gridTemplateColumns = `repeat(${Math.max(cols.length, 1)}, minmax(90px, 1fr)) auto`;
    setChildren(grid,
        ...cols.map(c => el('span', { class: 'data-col' }, `\${${c}}`)), el('span'),
        ...data.rows.flatMap((row, r) => [
          ...cols.map((c, k) => el('input', { type: 'text', value: row[k] ?? '', maxlength: '500', 'aria-label': `${c} in row ${r + 1}`, oninput: event => {
            row[k] = event.target.value;
            recheck();
            changed();
          } })),
          el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Delete row ${r + 1}`, onclick: () => {
            data.rows.splice(r, 1);
            drawGrid();
            recheck();
            changed();
          } }, '×'),
        ]));
  };
  drawGrid();
  recheck();
  return el('div', { class: 'tc-data' },
      el('div', { class: 'data-head' },
          el('strong', {}, 'Data'),
          el('input', { type: 'text', value: data.columnsText ?? data.columns.join(', '), spellcheck: 'false', placeholder: 'Columns, such as username, password', 'aria-label': `Data columns of test case ${caseIndex + 1}`,
            title: 'Use each column in the steps as ${username}. The test runs once for each row.',
            oninput: event => {
              data.columnsText = event.target.value;
              data.columns = paramsOf(event.target.value);
              drawGrid();
              recheck();
              changed();
            } }),
          el('span', { class: 'muted small-text' }, `Runs once for each row: ${dataOf(tc)?.rows.length ?? 0}`),
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
            data.rows.push(columns().map(() => ''));
            changed(true);
            focusLater(`[data-case="${caseIndex}"] .data-grid input:nth-last-of-type(1)`);
          } }, '+ Row'),
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
            delete tc.data;
            changed(true);
          } }, 'Remove data')),
      grid,
      problem);
}

// ---------- Named elements and methods ----------

/**
 * The named elements and methods that the open test case editor uses: the ones of the project
 * in Project home, or the ones of a loaded config in the create form.
 */
let lib = { elements: [], methods: [] };
/** The folder of the project whose test case editor is open in Project home, or null. */
let libOwner = null;

const libraryName = /^[A-Za-z][A-Za-z0-9 _-]{0,59}$/;
/** The name of an element or method as the server compares them: login_button. */
const libraryKey = name => name.normalize('NFKD').replace(/[^\w\s-]/g, ' ').split(/[\s_-]+/).filter(Boolean).join('_').toLowerCase();

/** What is wrong with a name of an element or method, or ''. `others` are the other names. */
function libraryNameProblem(name, others) {
  name = name.trim();
  if (!name)
    return 'Give it a name, such as Login button.';
  if (!libraryName.test(name))
    return 'Use letters, digits, spaces, _ or -, starting with a letter.';
  if (others.some(o => libraryKey(o) === libraryKey(name)))
    return 'Another element or method has this name.';
  return '';
}

/** Gives elements and methods their new names in these steps: { elements, methods }, each a list of [old, new]. */
function renameSteps(steps, { elements, methods }) {
  const spaced = text => (text ?? '').trim().replace(/\s*>\s*/g, ' > ');
  const elementNames = new Map(elements);
  const methodNames = new Map(methods);
  for (const step of steps) {
    step.target = (step.action === 'callMethod' ? methodNames.get((step.target ?? '').trim()) : elementNames.get(spaced(step.target))) ?? step.target;
    if (step.action === 'dragTo')
      step.value = elementNames.get(spaced(step.value)) ?? step.value;
  }
}

/**
 * A question to add before an element or a method is deleted, when something in the project uses
 * it, or ''. Other test cases still have its name in their steps.
 */
function usedBy(name, method = false) {
  if (!libOwner || state.home?.project.dir !== libOwner || !name)
    return '';
  const uses = item => item.steps.some(s => method ? s.action === 'callMethod' && s.target === name
    : s.action !== 'callMethod' && [s.target, s.action === 'dragTo' ? s.value : ''].some(t => (t ?? '').trim().replace(/\s*>\s*/g, ' > ') === name));
  const users = [...(home => home.saved?.cases ?? [])(state.home).filter(uses).map(c => `"${c.title}"`), ...(method ? [] : lib.methods.filter(uses).map(m => `the method "${m.name}"`))];
  if (!users.length)
    return '';
  const text = `${users.slice(0, 5).join(', ')}${users.length > 5 ? ` and ${users.length - 5} more` : ''} ${users.length === 1 ? 'uses' : 'use'} it and will need other steps.`;
  return ` ${text[0].toUpperCase()}${text.slice(1)}`;
}

/** How steps refer to an element: Login page > Log in button, or the name alone without a page. */
const elementRefOf = element => (element.page ?? '').trim() ? `${element.page.trim()} > ${element.name.trim()}` : element.name.trim();
/** The names of the pages, as typed. */
const pageNames = () => [...new Set((lib.elements ?? []).map(e => (e.page ?? '').trim()).filter(Boolean))];
/** The names that a method, a page or an element without a page cannot have: they are one name in code. */
const topNames = (skip = null) => [...(lib.elements ?? []).filter(e => e !== skip && !(e.page ?? '').trim()).map(e => e.name), ...(lib.methods ?? []).filter(m => m !== skip).map(m => m.name)];

/** What is wrong with the name of a page, or ''. */
function pageProblem(page) {
  page = (page ?? '').trim();
  if (!page)
    return 'Give the page a name, such as Login page.';
  const problem = libraryNameProblem(page, topNames());
  if (problem)
    return problem.replace('Another element or method has this name.', 'An element without a page, or a method, has this name.');
  const twin = pageNames().find(p => p !== page && libraryKey(p) === libraryKey(page));
  return twin ? `This is the page "${twin}" written another way. Write it the same way.` : '';
}

function elementProblem(element, index) {
  const page = (element.page ?? '').trim();
  const names = page
    ? (lib.elements ?? []).filter((e, i) => i !== index && (e.page ?? '').trim() === page).map(e => e.name)
    : [...topNames(element), ...pageNames()];
  const problem = libraryNameProblem(element.name, names);
  if (problem)
    return page ? problem.replace('Another element or method has this name.', `Another element of ${page} has this name.`) : problem;
  if (page && libraryKey(element.name) === libraryKey(page))
    return 'An element cannot have the name of its page. Choose a name such as Login title.';
  if (page && pageProblem(page))
    return `The page: ${pageProblem(page)}`;
  const target = element.target.trim();
  if (!target)
    return 'Say which element, for example role:button:Log in.';
  if ((lib.elements ?? []).some(e => e !== element && elementRefOf(e) === target.replace(/\s*>\s*/g, ' > ')))
    return 'Give the target itself, not the name of another element.';
  const role = /^role:([^:]*)/i.exec(target);
  if (role && !/^[a-z]+$/i.test(role[1].trim()))
    return 'Add the role, for example role:button:Log in.';
  if (/^(label|text|placeholder|testid|css|xpath):\s*$/i.test(target))
    return 'Add the text after the colon.';
  return '';
}

/** The inputs of a method, from what was typed: "user, secret". */
const paramsOf = text => (text ?? '').split(/[,;\s]+/).map(p => p.trim()).filter(Boolean);

function methodProblem(method, index) {
  const names = [...topNames(lib.methods?.[index]), ...pageNames()];
  const problem = libraryNameProblem(method.name, names);
  if (problem)
    return problem;
  const params = paramsOf(method.paramsText ?? (method.params ?? []).join(', '));
  if (params.length > 10)
    return 'A method can have at most 10 inputs.';
  const bad = params.find(p => !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(p));
  if (bad)
    return `The input "${bad}" needs letters, digits and _, starting with a letter.`;
  if (new Set(params).size !== params.length)
    return 'An input is there twice.';
  if (!method.steps.length)
    return 'Add at least one step.';
  return '';
}

/** The named elements that are finished. */
function readyElements() {
  return (lib.elements ?? []).filter((e, i) => !elementProblem(e, i)).map(e => ({ ...((e.page ?? '').trim() ? { page: e.page.trim() } : {}), name: e.name.trim(), target: e.target.trim() }));
}

/** The methods that are finished: a name, inputs, and steps that can become code. */
function readyMethods() {
  return (lib.methods ?? [])
    .filter((m, i) => !methodProblem(m, i) && m.steps.every(step => !stepProblem(step, true)) && !blockLayout(m.steps).problem)
    .map(m => {
      const params = paramsOf(m.paramsText ?? (m.params ?? []).join(', '));
      const [clean] = cleanTestCases([{ title: m.name, steps: m.steps }], true);
      return { name: m.name.trim(), ...(params.length ? { params } : {}), steps: clean.steps };
    });
}

/** The lists that the target fields suggest: the names of the elements and methods. */
function updateLibraryLists() {
  let elementList = $('element-names');
  if (!elementList) {
    elementList = el('datalist', { id: 'element-names' });
    document.body.append(elementList, el('datalist', { id: 'method-names' }), el('datalist', { id: 'page-names' }));
  }
  // Login page > Log in button: typing "login" finds the elements of the page and the ones with the word.
  elementList.replaceChildren(...(lib.elements ?? []).filter(e => e.name.trim()).map(e => el('option', { value: elementRefOf(e) }, e.target)));
  $('page-names').replaceChildren(...pageNames().map(p => el('option', { value: p })));
  $('method-names').replaceChildren(...(lib.methods ?? []).filter(m => m.name.trim()).map(m => el('option', { value: m.name.trim() })));
}

// ---------- Element picker ----------

/** The picker's browser window. It outlives a re-render of the editor, so it is kept here. */
const picker = { running: false, opening: false, scanning: false, after: 0, status: '', browser: '', polling: false, url: '', page: '', scan: null,
  recording: false, recordCase: null, recordTarget: null, recordFrame: '' };
/** The test cases of the project open in Project home, that the recorder adds a test case to. */
let recordInto = null;
let pickerChanged = () => {};
/** What the Find field of the named elements holds. */
let elementFilter = '';

/** A page address to start from: the last one used, or the first full address in an Open page step. */
function pickerStartUrl() {
  if (picker.url)
    return picker.url;
  const steps = [...state.config.testCases, ...lib.methods].flatMap(tc => tc.steps);
  return steps.find(s => s.action === 'open' && /^https?:\/\//i.test(s.value ?? ''))?.value ?? 'https://';
}

/** A page name from the title of a page, or its address: "Sign in - Shop" becomes Sign in page. */
function pageNameFrom(title, url) {
  let words = (title ?? '').split(/\s[-|–—:·]\s/)[0];
  if (!/[A-Za-z]/.test(words)) {
    try {
      words = new URL(url).pathname.split('/').filter(Boolean).pop()?.replace(/\.\w+$/, '') ?? '';
    } catch {
      words = '';
    }
  }
  words = words.replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/[_-]+/g, ' ').trim().replace(/^[^A-Za-z]+/, '').split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
  if (!words)
    return 'Home page';
  const name = /\bpage$/i.test(words) ? words : `${words} page`;
  return (name[0].toUpperCase() + name.slice(1)).slice(0, 60);
}

/** The page that picks go to: the one typed in the picker, or one from the page's title. */
const pickPage = pick => picker.page.trim() || pageNameFrom(pick.title, pick.url);

/** A name for an element of `page` that is not taken there, such as Delete button 2. */
function freeElementName(name, page) {
  const taken = new Set(lib.elements.filter(e => (e.page ?? '').trim() === page).map(e => libraryKey(e.name)));
  taken.add(libraryKey(page));
  let free = name;
  for (let n = 2; taken.has(libraryKey(free)); n++)
    free = `${name.slice(0, 55)} ${n}`;
  return free;
}

/** Adds a picked element to its page, with a name no other element of the page has. */
function addPicked(pick) {
  const list = lib.elements;
  const page = pickPage(pick);
  const same = list.find(e => (e.page ?? '').trim() === page && e.target.trim() === pick.target);
  if (same) {
    picker.status = `${elementRefOf(same)} is in the list already.`;
    return;
  }
  const name = freeElementName(pick.name, page);
  list.push({ page, name, target: pick.target });
  picker.status = pick.frame
    ? `Added ${name} to ${page}. It is inside a frame: before a step uses it, add a Switch to frame step with ${pick.frame}.`
    : `Added ${name} to ${page}.`;
}

/** The elements of a scan, to choose from. Ones the page has already are not ticked. */
function showScan(scan) {
  const page = pickPage(scan);
  const have = new Set(lib.elements.filter(e => (e.page ?? '').trim() === page).map(e => e.target.trim()));
  picker.scan = {
    page,
    elements: scan.elements.map(e => ({ ...e, have: have.has(e.target), add: !have.has(e.target) })),
  };
  picker.status = '';
}

function addScanned() {
  const scan = picker.scan;
  const page = scan.page.trim();
  const problem = libraryName.test(page) ? '' : 'Give the page a name with letters, digits, spaces, _ or -, such as Login page.';
  if (problem) {
    picker.status = problem;
    return;
  }
  let added = 0;
  for (const e of scan.elements.filter(e => e.add && !e.have)) {
    lib.elements.push({ page, name: freeElementName(e.name.trim() || 'Element', page), target: e.target });
    added++;
  }
  picker.scan = null;
  picker.status = `Added ${added} element${added === 1 ? '' : 's'} to ${page}.`;
}

async function pollPicker() {
  if (picker.polling)
    return;
  picker.polling = true;
  try {
    while (picker.running) {
      let answer;
      try {
        answer = await (await api('/api/picker/picks', { after: picker.after })).json();
      } catch (error) {
        picker.running = false;
        picker.status = error.message;
        break;
      }
      for (const pick of answer.picks) {
        picker.after = Math.max(picker.after, pick.id);
        if (pick.kind === 'scan')
          showScan(pick);
        else if (pick.kind === 'step')
          addRecorded(pick);
        else if (pick.kind === 'mode')
          stopRecording(false);
        else
          addPicked(pick);
      }
      if (!answer.running) {
        picker.running = false;
        picker.recording = false;
        picker.status = `The ${picker.browser || 'browser'} window was closed.`;
      }
      if (answer.picks.length || !answer.running)
        pickerChanged(answer.picks.some(p => p.kind !== 'scan'));
    }
  } finally {
    picker.polling = false;
  }
}

async function openPicker(address) {
  picker.url = address.trim();
  picker.opening = true;
  picker.status = '';
  pickerChanged(false);
  try {
    const answer = await (await api('/api/picker/open', { url: picker.url })).json();
    picker.running = true;
    picker.browser = answer.browser;
    picker.after = Math.max(picker.after, answer.last);
    picker.status = `Opened in ${answer.browser}. Click the elements you want there, or click Scan page to list them all. Press Esc there to pause and use the page, such as to log in first.`;
    void pollPicker();
  } catch (error) {
    picker.status = error.message;
  } finally {
    picker.opening = false;
    pickerChanged(false);
  }
}

/** Starts recording a new test case from what is done in the picker window. */
/**
 * Records steps: into a new test case, or, with `into`, at the end of a test case or a method
 * that is there, with the render and change functions of its editor.
 */
async function startRecording(into = null) {
  if (picker.recording) {
    showBanner(`Already recording "${recordName(picker.recordCase)}". Stop it first.`);
    return;
  }
  if (!picker.running) {
    picker.status = 'Open a page of your app with Pick from page first, then record.';
    pickerChanged(false);
    if (into)
      showBanner(picker.status);
    return;
  }
  if (!into && !recordInto) {
    picker.status = 'Click Add test cases in Project home first.';
    pickerChanged(false);
    return;
  }
  let testCase = into?.item;
  if (!testCase) {
    const taken = new Set(recordInto.list.map(c => c.title));
    let title = 'Recorded test';
    for (let n = 2; taken.has(title); n++)
      title = `Recorded test ${n}`;
    testCase = { title, steps: [] };
  }
  const target = into ?? { render: recordInto.render, changed: recordInto.changed };
  // Ready before the window starts: its first step, which opens the page, comes at once.
  Object.assign(picker, { recording: true, recordCase: testCase, recordTarget: target, recordFrame: '' });
  try {
    await api('/api/picker/record', { record: true });
  } catch (error) {
    Object.assign(picker, { recording: false, recordCase: null, recordTarget: null, status: error.message });
    pickerChanged(false);
    return;
  }
  if (!into)
    recordInto.list.splice(recordInto.list.length, 0, testCase);
  const name = recordName(testCase);
  picker.status = into
    ? `Recording more steps into "${name}". Use the page in the picker window: each click, typed text and choice is added at the end. Click Check a text there to add a check.`
    : `Recording "${name}". Use the page in the picker window: each click, typed text and choice becomes a step, and each element gets a name on its page. Click Check a text there to add a check.`;
  redrawCaseEditors();
  pickerChanged(false);
}

/** The editors of test cases and methods on the page, drawn again when recording starts or stops. */
const caseEditorRedraws = new Set();
function redrawCaseEditors() {
  for (const redraw of [...caseEditorRedraws])
    redraw();
}

/** The title of a test case, or the name of a method. */
const recordName = item => item.title ?? item.name ?? '';

/** Stops recording; `tell` asks the picker window to stop too. */
async function stopRecording(tell = true) {
  const testCase = picker.recordCase;
  const target = picker.recordTarget;
  Object.assign(picker, { recording: false, recordCase: null, recordTarget: null });
  picker.status = testCase ? `Recorded "${recordName(testCase)}" with ${testCase.steps.length} step${testCase.steps.length === 1 ? '' : 's'}. Check its steps${testCase.title?.startsWith('Recorded test') ? ', give it a better title' : ''}, then add it to the project.` : '';
  redrawCaseEditors();
  pickerChanged(false);
  if (tell)
    await api('/api/picker/record', { record: false }).catch(() => {});
}

/** A step that the recorder sent: its element gets a name on its page, and the step goes to the recorded test case. */
function addRecorded(step) {
  const testCase = picker.recordCase;
  const target = picker.recordTarget;
  if (!testCase || !target)
    return;
  if (step.action === 'open') {
    // Each tab of the picker window says where it is: the test starts at the first one.
    if (testCase.steps.length)
      return;
    testCase.steps.push({ action: 'open', target: '', value: step.value });
  } else {
    if (step.frame !== picker.recordFrame) {
      testCase.steps.push(step.frame ? { action: 'switchFrame', target: step.frame, value: '' } : { action: 'switchPage', target: '', value: '' });
      picker.recordFrame = step.frame;
    }
    const page = pickPage(step);
    const named = picked => {
      let element = lib.elements.find(e => (e.page ?? '').trim() === page && e.target.trim() === picked.target);
      if (!element) {
        element = { page, name: freeElementName(picked.name, page), target: picked.target };
        lib.elements.push(element);
      }
      return elementRefOf(element);
    };
    // A text typed twice into the same field keeps the last one.
    const last = testCase.steps.at(-1);
    const ref = named(step);
    if (step.action === 'fill' && last?.action === 'fill' && last.target === ref)
      testCase.steps.pop();
    // A drag drops on an element of its own; a hover before a click on the same element is not needed.
    const value = step.action === 'dragTo' && step.drop ? named(step.drop)
      : ['click', 'check', 'uncheck', 'hover'].includes(step.action) ? '' : step.value;
    testCase.steps.push({ action: step.action, target: ref, value });
    if (step.action === 'upload')
      showBanner(`Recorded an upload of "${step.value}". The browser gives only the name of the file: change it to its path, such as test-data/${step.value}.`, 'info');
  }
  picker.status = `Recording "${recordName(testCase)}": ${testCase.steps.length} step${testCase.steps.length === 1 ? '' : 's'}.`;
  target.render();
  target.changed();
}

async function scanPicker() {
  picker.scanning = true;
  picker.status = '';
  pickerChanged(false);
  try {
    await api('/api/picker/scan', {});
  } catch (error) {
    picker.status = error.message;
  } finally {
    picker.scanning = false;
    pickerChanged(false);
  }
}

function pickerBar() {
  const address = el('input', { type: 'url', value: pickerStartUrl(), spellcheck: 'false', placeholder: 'https://your-app.example.com/login', 'aria-label': 'Address of the page to pick elements from',
    oninput: event => { picker.url = event.target.value; },
    onkeydown: event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void openPicker(address.value);
      }
    } });
  const page = el('input', { type: 'text', value: picker.page, maxlength: '60', list: 'page-names', class: 'picker-page', placeholder: 'Page: from its title', 'aria-label': 'Page that picked elements are added to. Empty: a name from the title of the page.',
    title: 'The page that picked elements go to, such as Login page. Leave it empty to name each page from its title.',
    oninput: event => { picker.page = event.target.value; } });
  return el('div', { class: 'picker-bar' },
      el('div', { class: 'picker-row' },
          address,
          page,
          el('button', { type: 'button', class: 'small-button', disabled: picker.opening, title: 'Opens the page in Chrome or Edge. Click an element there to add it here.', onclick: () => openPicker(address.value) },
              picker.opening ? 'Opening...' : picker.running ? 'Open in a new tab' : 'Pick from page'),
          picker.running && !picker.recording ? el('button', { type: 'button', class: 'small-button', disabled: picker.scanning, title: 'Lists the elements of the page that is open in the picker window, to choose which to add.', onclick: scanPicker }, 'Scan page') : null,
          picker.running && !picker.recording && checkList?.length ? el('button', { type: 'button', class: 'small-button', title: 'Checks that each named element is found, once, on the page that is open in the picker window.', onclick: () => checkElements(checkList) }, 'Check elements') : null,
          picker.running ? el('button', { type: 'button', class: picker.recording ? 'primary small-button' : 'small-button', title: picker.recording ? 'Stops recording.' : 'Records a new test case: what you do in the picker window becomes its steps.',
            onclick: () => picker.recording ? stopRecording() : startRecording() }, picker.recording ? 'Stop recording' : 'Record steps') : null,
          picker.recording ? el('button', { type: 'button', class: 'small-button', title: 'The next element you click in the picker window adds a check that its text is shown.', onclick: async () => {
            try {
              await api('/api/picker/check', {});
              picker.status = 'Click the element whose text to check in the picker window.';
            } catch (error) {
              picker.status = error.message;
            }
            pickerChanged(false);
          } }, 'Check a text') : null,
          picker.recording ? el('button', { type: 'button', class: 'small-button', title: 'The next element you click in the picker window adds a step that moves the mouse over it, such as to open a menu.', onclick: async () => {
            try {
              await api('/api/picker/check', { mode: 'hover' });
              picker.status = 'Click the element to move the mouse over in the picker window, such as a menu.';
            } catch (error) {
              picker.status = error.message;
            }
            pickerChanged(false);
          } }, 'Hover') : null,
          picker.running ? el('button', { type: 'button', class: 'ghost small-button', onclick: async () => {
            picker.running = false;
            picker.recording = false;
            picker.recordCase = null;
            picker.status = 'Closed the browser window.';
            pickerChanged(false);
            await api('/api/picker/close', {}).catch(() => {});
          } }, 'Close browser') : null),
      picker.status ? el('p', { class: 'picker-status small-text', role: 'status' }, picker.status) : null,
      picker.scan ? scanList() : null);
}

/** The elements a scan found, to tick and name before they are added. */
function scanList() {
  const scan = picker.scan;
  const count = el('span');
  const addButton = el('button', { type: 'button', class: 'small-button' });
  const update = () => {
    const n = scan.elements.filter(e => e.add && !e.have).length;
    count.textContent = `Found ${scan.elements.length} elements. ${n} ticked.`;
    addButton.textContent = `Add ${n} to the page`;
    addButton.disabled = n === 0;
  };
  addButton.onclick = () => {
    addScanned();
    pickerChanged(true);
  };
  const rows = scan.elements.map(e => {
    const box = el('input', { type: 'checkbox', checked: e.add && !e.have, disabled: e.have, 'aria-label': `Add ${e.name}`, onchange: event => {
      e.add = event.target.checked;
      update();
    } });
    return el('label', { class: `scan-row${e.have ? ' have' : ''}` },
        box,
        el('input', { type: 'text', value: e.name, maxlength: '60', disabled: e.have, 'aria-label': 'Name of the element', oninput: event => { e.name = event.target.value; } }),
        el('code', { title: e.target }, e.have ? `${e.target} (added already)` : e.target));
  });
  const all = on => {
    for (const e of scan.elements)
      e.add = on;
    pickerChanged(false);
  };
  update();
  return el('div', { class: 'scan-list' },
      el('div', { class: 'scan-head' },
          el('label', {}, 'Page ', el('input', { type: 'text', value: scan.page, maxlength: '60', list: 'page-names', 'aria-label': 'Page the elements are added to', oninput: event => { scan.page = event.target.value; } })),
          count,
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => all(true) }, 'Tick all'),
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => all(false) }, 'Untick all')),
      el('div', { class: 'scan-rows' }, rows),
      el('div', { class: 'scan-foot' }, addButton, el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
        picker.scan = null;
        pickerChanged(false);
      } }, 'Cancel')));
}

/** What the last check found for each element, by its page, name and target: a change of target drops it. */
const elementChecks = new Map();
/** The elements of the editor that is open, for Check elements. */
let checkList = null;
const checkKey = element => `${libraryKey(element.page ?? '')}>${libraryKey(element.name)}|${element.target.trim()}`;

/** Checks the elements on the page that is open in the picker window, and says what each target finds. */
async function checkElements(elements, where) {
  const checked = elements.filter(e => e.target.trim());
  if (!checked.length) {
    picker.status = 'There are no elements with a target to check.';
    pickerChanged(false);
    return;
  }
  picker.status = 'Checking...';
  pickerChanged(false);
  try {
    const answer = await (await api('/api/picker/count', { targets: checked.map(e => e.target.trim()) })).json();
    const tally = { found: 0, none: 0, several: 0, hidden: 0, bad: 0 };
    answer.results.forEach((result, i) => {
      elementChecks.set(checkKey(checked[i]), result);
      if (result.error)
        tally.bad++;
      else if (!result.count)
        tally.none++;
      else if (result.count > 1)
        tally.several++;
      else if (!result.shown)
        tally.hidden++;
      else
        tally.found++;
    });
    const parts = [`${tally.found} found`, tally.none && `${tally.none} not found`, tally.several && `${tally.several} found more than once`,
      tally.hidden && `${tally.hidden} not shown`, tally.bad && `${tally.bad} not valid`].filter(Boolean);
    picker.status = `Checked ${checked.length} element${checked.length === 1 ? '' : 's'}${where ? ` of ${where}` : ''} on "${answer.title || answer.url}": ${parts.join(', ')}.`;
  } catch (error) {
    picker.status = error.message;
  }
  pickerChanged(false);
}

/** A mark of what the last check found for an element. */
function checkMark(element) {
  const result = elementChecks.get(checkKey(element));
  if (!result)
    return null;
  const frames = result.frames.length ? ` (in ${[...new Set(result.frames)].join(', ')})` : '';
  const [kind, text, title] = result.error ? ['bad', 'Not valid', 'The target is not a valid CSS selector or XPath.']
    : !result.count ? ['bad', 'Not found', 'No element on the page in the picker window matches this target. Pick the element again, or fix the target.']
    : result.count > 1 ? ['warn', `Finds ${result.count}`, 'More than one element matches, so a test may use the wrong one. Pick the element again for a target that finds only it.']
    : !result.shown ? ['warn', 'Not shown', 'One element matches, but it is hidden now. It may show later, such as after a click.']
    : ['ok', 'Found', 'Exactly one element matches.'];
  return el('span', { class: `check-mark ${kind}`, title: `${title}${frames ? ` It is in a frame${frames}.` : ''}` }, `${text}${frames}`);
}

/** The editor of the named elements: a group for each page, with a name and a target on each row. */
function elementsEditor(list, onChange) {
  const root = el('div', { class: 'lib-editor' });
  checkList = list;
  pickerChanged = added => {
    render();
    if (added)
      onChange();
  };
  const filterInput = el('input', { type: 'search', value: elementFilter, class: 'element-find', placeholder: 'Find an element or a page, such as login button', 'aria-label': 'Find an element by its name or its page',
    oninput: event => {
      elementFilter = event.target.value;
      renderGroups();
    } });
  const groupsBox = el('div', { class: 'page-groups' });

  /** A row: the name and the target of an element. */
  function elementRow(element) {
    const index = list.indexOf(element);
    const problem = el('div', { class: 'problem', role: 'status' });
    const mark = () => {
      const message = elementProblem(element, list.indexOf(element));
      const show = message && (element.name || element.target);
      problem.textContent = show ? message : '';
      problem.hidden = !show;
    };
    const row = el('div', { class: 'lib-row' },
        el('input', { type: 'text', value: element.name, maxlength: '60', placeholder: 'Name, such as Login button', 'aria-label': `Name of element ${index + 1}`, oninput: event => {
          element.name = event.target.value;
          mark();
          onChange();
        } }),
        el('input', { type: 'text', value: element.target, spellcheck: 'false', placeholder: 'role:button:Log in, label:Username, #id...', 'aria-label': `Target of element ${index + 1}`, oninput: event => {
          element.target = event.target.value;
          mark();
          onChange();
        } }),
        el('button', { type: 'button', class: 'ghost', title: 'Delete element', 'aria-label': `Delete element ${index + 1}`, onclick: async () => {
          const used = usedBy(elementRefOf(element));
          if (used && !(await askDialog(`Delete the element "${elementRefOf(element)}"?${used}`, { okLabel: 'Delete' })))
            return;
          list.splice(list.indexOf(element), 1);
          render();
          onChange();
        } }, '✕'),
        checkMark(element),
        problem);
    row.mark = mark;
    mark();
    return row;
  }

  /** The elements of each page, in the order the pages first come; elements without a page first. */
  function groups() {
    const map = new Map([['', []]]);
    for (const element of list) {
      const page = (element.page ?? '').trim();
      if (!map.has(page))
        map.set(page, []);
      map.get(page).push(element);
    }
    // Elements without a page get a group while there are some, or while there are no pages yet.
    return [...map].filter(([page, elements]) => page || elements.length || map.size === 1);
  }

  function renderGroups() {
    const find = elementFilter.trim().toLowerCase();
    const matches = element => !find || `${element.page ?? ''} > ${element.name} ${element.target}`.toLowerCase().includes(find);
    const shown = groups().map(([page, elements]) => {
      const pageMatches = find && page.toLowerCase().includes(find);
      const visible = pageMatches ? elements : elements.filter(matches);
      if (find && !visible.length)
        return null;
      const rows = el('div', { class: 'lib-rows' }, visible.map(elementRow));
      const addHere = el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
        list.push({ page: elements[0]?.page ?? page, name: '', target: '' });
        render();
        onChange();
        root.querySelector(`.page-group[data-page="${CSS.escape(page)}"] .lib-row:last-child input`)?.focus();
      } }, page ? `+ Element on ${page}` : '+ Element');
      const head = page
        ? el('div', { class: 'page-head' },
            el('input', { type: 'text', value: elements[0]?.page ?? page, maxlength: '60', class: 'page-name', list: 'page-names', 'aria-label': `Name of the page ${page}`, title: 'The name of the page. A change renames it for all its elements.',
              oninput: event => {
                for (const element of elements)
                  element.page = event.target.value;
                pageProblemLine.textContent = pageProblem(event.target.value);
                for (const row of rows.children)
                  row.mark?.();
                onChange();
              } }),
            el('span', { class: 'count' }, String(elements.length)),
            picker.running && !picker.recording ? el('button', { type: 'button', class: 'ghost small-button', title: `Checks that each element of ${page} is found, once, on the page that is open in the picker window.`,
              onclick: () => checkElements(elements, page) }, 'Check on the open page') : null)
        : el('div', { class: 'page-head' }, el('span', { class: 'muted small-text' }, list.some(e => (e.page ?? '').trim()) ? 'Without a page' : ''));
      const pageProblemLine = el('div', { class: 'problem', role: 'status' }, page ? pageProblem(page) : '');
      return el('div', { class: 'page-group', 'data-page': page }, head, pageProblemLine, rows, addHere);
    }).filter(Boolean);
    setChildren(groupsBox, shown.length ? shown : el('p', { class: 'muted small-text' }, find ? `No element or page matches "${elementFilter.trim()}".` : ''));
  }

  function render() {
    renderGroups();
    setChildren(root,
        pickerBar(),
        list.length ? filterInput : el('p', { class: 'muted small-text' }, 'No named elements yet. Pick them from a page of your app, scan a page for all of them, or add them by hand. Each one has a name, such as Login button, on a page, such as Login page. Steps use them as Login page > Login button, and the code gets one locator for each, grouped by page.'),
        groupsBox,
        el('div', { class: 'lib-foot' },
            el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
              const taken = new Set(list.map(e => libraryKey(e.page ?? '')));
              let page = 'New page';
              for (let n = 2; taken.has(libraryKey(page)); n++)
                page = `New page ${n}`;
              list.push({ page, name: '', target: '' });
              elementFilter = '';
              render();
              onChange();
              root.querySelector(`.page-group[data-page="${CSS.escape(page)}"] .page-name`)?.select();
            } }, '+ Page')));
  }
  render();
  return root;
}

/** The config with only the complete test cases, for the preview. */
function planConfig() {
  const config = { ...state.config };
  const cases = cleanTestCases(state.config.testCases ?? []);
  if (cases.length)
    config.testCases = cases;
  else
    delete config.testCases;
  // Named elements and methods are made in Project home; a loaded config may have some.
  if (!state.config.elements?.length)
    delete config.elements;
  if (!state.config.methods?.length)
    delete config.methods;
  return config;
}

/** Stops with a message when a test case is not finished, so that nothing is left out by surprise. */
function checkTestCases(list) {
  const elements = lib.elements ?? [];
  const methods = lib.methods ?? [];
  const brokenElements = elements.filter((e, i) => (e.name || e.target) && elementProblem(e, i));
  const brokenMethods = methods.filter((m, i) => methodProblem(m, i) || m.steps.some(step => stepProblem(step, true)) || blockLayout(m.steps).problem);
  if (brokenElements.length || brokenMethods.length) {
    showBanner(`Not finished: ${[...brokenElements.map(e => `the element "${elementRefOf(e) || 'no name'}"`), ...brokenMethods.map(m => `the method "${m.name.trim() || 'no name'}"`)].join(', ')}. Finish what is marked in red, or delete it.`);
    return false;
  }
  const unfinished = list.filter(tc => !tc.title.trim() || !tc.steps.length || tc.steps.some(stepProblem) || blockLayout(tc.steps).problem || (tc.data && dataProblem(tc)) || suiteProblem(tc));
  if (!unfinished.length)
    return true;
  showBanner(`${unfinished.length === 1 ? 'A test case is' : `${unfinished.length} test cases are`} not finished: ${unfinished.map(tc => `"${tc.title.trim() || 'no title'}"`).join(', ')}. Finish the steps marked in red, or delete them.`);
  return false;
}

const newStep = (action = 'click') => ({ action, target: '', value: '' });

/**
 * An editor for a list of test cases. `onChange` runs after every change; `options.compact`
 * leaves out the help, for the smaller editor of an opened project.
 */
function testCaseEditor(list, onChange, options = {}) {
  const root = el('div', { class: 'tc-editor' });
  updateSuiteLists();
  // Drawn again when recording starts or stops, while it is on the page.
  const redraw = () => root.isConnected ? render() : caseEditorRedraws.delete(redraw);
  caseEditorRedraws.add(redraw);
  // Methods use the same editor: a name and inputs instead of a title.
  const methods = options.kind === 'method';
  const titleOf = tc => (methods ? tc.name : tc.title) ?? '';
  const changed = (structure = false) => {
    if (structure)
      render();
    else
      updateState();
    onChange();
  };
  /** Whether a test case that has some content still has a problem, which its border shows. */
  const unfinished = (tc, index) => (!!titleOf(tc) || tc.steps.some(s => s.target || s.value))
    && (tc.steps.some(step => stepProblem(step, methods)) || !!blockLayout(tc.steps).problem || (methods ? !!methodProblem(tc, index) : !!suiteProblem(tc)));
  /** Typing does not draw the list again, so the borders and the count are updated in place. */
  const updateState = () => {
    for (const card of root.querySelectorAll('.tc[data-case]'))
      card.classList.toggle('invalid', !!list[card.dataset.case] && unfinished(list[card.dataset.case], Number(card.dataset.case)));
    const count = root.querySelector('.tc-toolbar .tc-count');
    if (count)
      count.textContent = summary(list);
  };
  // The list is rendered again on each change, so the focus moves to the new element.
  const focusLater = selector => root.querySelector(selector)?.focus();

  function stepRow(tc, step, index, caseIndex, depth = 0) {
    const actions = Object.fromEntries(Object.entries(stepActionInfo()).filter(([id]) => !methods || id !== 'callMethod' || step.action === id));
    const info = actions[step.action];
    const problem = el('div', { class: 'problem', role: 'status' });
    const call = step.action === 'callMethod';
    const calledParams = call ? (lib.methods ?? []).find(m => m.name.trim() === (step.target ?? '').trim()) : null;
    const targetInput = el('input', {
      type: 'text',
      value: step.target ?? '',
      spellcheck: 'false',
      list: call ? 'method-names' : 'element-names',
      'aria-label': `Step ${index + 1} ${call ? 'method' : 'element'}`,
      placeholder: call ? 'Method, such as Log in' : step.action === 'eachPage' ? 'Button for the next page, such as role:button:Next' : info.target === 'optional' ? 'element (optional)'
        : (lib.elements ?? []).some(e => e.name.trim()) ? 'Pick a named element (Login page > Login button), or type your own: label:Username, #id...'
        : 'Login button, label:Username, role:button:Log in, #id...',
      // Says what the step points at: a named element and its target, or the target typed here.
      title: call ? null : (() => {
        const named = (lib.elements ?? []).find(e => e.name.trim() && elementRefOf(e) === (step.target ?? '').trim().replace(/\s*>\s*/g, ' > '));
        return named ? `Named element: ${elementRefOf(named)} = ${named.target.trim()}` : (step.target ?? '').trim() ? 'Your own target, used as it is' : 'Pick a named element from the list, or type a target';
      })(),
      class: info.target === 'none' ? 'hidden-field' : '',
      tabindex: info.target === 'none' ? '-1' : null,
      oninput: event => {
        step.target = event.target.value;
        mark();
        changed();
      },
      onchange: () => {
        // The value of a Call method step shows the inputs of the method picked.
        if (call)
          changed(true);
      },
    });
    const valueInput = el('input', {
      type: 'text',
      value: step.value ?? '',
      'aria-label': `Step ${index + 1} ${info.value ? info.value.toLowerCase() : 'value'}`,
      placeholder: call ? (calledParams ? (paramsOf(calledParams.paramsText ?? (calledParams.params ?? []).join(', ')).join('; ') || 'no inputs') : 'values, separated by ;') : info.value ?? '',
      ...(step.action === 'dragTo' ? { list: 'element-names' } : {}),
      class: info.value ? '' : 'hidden-field',
      tabindex: info.value ? null : '-1',
      oninput: event => {
        step.value = event.target.value;
        mark();
        changed();
      },
      onkeydown: event => {
        // Enter in the last step adds the next one.
        if (event.key === 'Enter' && index === tc.steps.length - 1) {
          event.preventDefault();
          tc.steps.push(newStep(step.action.startsWith('expect') ? step.action : 'click'));
          changed(true);
          focusLater(`[data-case="${caseIndex}"] .tc-step:last-child select`);
        }
      },
    });
    function mark() {
      const message = stepProblem(step, methods);
      // Only point at a problem once the step has some content, not while it is new and empty.
      const show = message && (step.target || step.value || row.dataset.touched);
      problem.textContent = show ? message : '';
      problem.hidden = !show;
      const needsTarget = /element|role|colon/.test(message);
      targetInput.setAttribute('aria-invalid', String(!!show && needsTarget));
      valueInput.setAttribute('aria-invalid', String(!!show && !needsTarget));
    }
    const move = delta => {
      const to = index + delta;
      if (to < 0 || to >= tc.steps.length)
        return;
      [tc.steps[index], tc.steps[to]] = [tc.steps[to], tc.steps[index]];
      changed(true);
      focusLater(`[data-case="${caseIndex}"] .tc-step:nth-child(${to + 1}) [data-move="${delta}"]`);
    };
    const row = el('div', { class: 'tc-step' },
        el('span', { class: 'num' }, `${index + 1}`),
        el('select', {
          'aria-label': `Step ${index + 1} action`,
          onchange: event => {
            step.action = event.target.value;
            changed(true);
            focusLater(`[data-case="${caseIndex}"] .tc-step:nth-child(${index + 1}) select`);
          },
        }, [...new Set(Object.values(actions).map(a => a.group ?? ''))].map(group => el('optgroup', { label: group || 'Steps' },
            Object.entries(actions).filter(([, a]) => (a.group ?? '') === group).map(([id, a]) => el('option', { value: id, selected: id === step.action }, a.label))))),
        targetInput,
        valueInput,
        el('span', { class: 'row-buttons' },
            el('button', { type: 'button', class: 'ghost', title: 'Move up', 'aria-label': `Move step ${index + 1} up`, 'data-move': '-1', disabled: index === 0, onclick: () => move(-1) }, '↑'),
            el('button', { type: 'button', class: 'ghost', title: 'Move down', 'aria-label': `Move step ${index + 1} down`, 'data-move': '1', disabled: index === tc.steps.length - 1, onclick: () => move(1) }, '↓'),
            el('button', { type: 'button', class: 'ghost', title: 'Delete step', 'aria-label': `Delete step ${index + 1}`, onclick: () => {
              tc.steps.splice(index, 1);
              changed(true);
            } }, '✕')),
        opensBlock(step.action) ? el('input', {
          type: 'text',
          class: 'block-name',
          value: step.name ?? '',
          maxlength: '200',
          'aria-label': `Step ${index + 1} name`,
          placeholder: `Name (optional): what this ${step.action.startsWith('if') ? 'If' : 'loop'} is for, such as ${step.action.startsWith('if') ? 'If the cookie banner shows' : step.action === 'eachPage' ? 'For each page of orders' : 'For each user'}`,
          oninput: event => {
            step.name = event.target.value;
            changed();
          },
        }) : null,
        problem);
    if (depth)
      row.style.setProperty('--depth', String(Math.min(depth, 6)));
    if (opensBlock(step.action) || step.action === 'else' || step.action === 'end')
      row.classList.add('block-step');
    row.addEventListener('focusout', () => {
      row.dataset.touched = '1';
      mark();
    });
    mark();
    return row;
  }

  /** The suites that a test case is in, and the folder of its feature. */
  function suiteFields(tc, caseIndex) {
    const problem = el('div', { class: 'problem', role: 'status' });
    const check = () => {
      problem.textContent = suiteProblem(tc);
      problem.hidden = !problem.textContent;
    };
    const field = (label, key, value, placeholder, names, help) => el('label', { title: help }, el('span', {}, label),
        el('input', { type: 'text', value, placeholder, list: names, spellcheck: 'false', autocapitalize: 'none', 'aria-label': `${label} of test case ${caseIndex + 1}`, oninput: event => {
          tc[key] = event.target.value;
          check();
          changed();
        } }));
    check();
    return el('div', { class: 'tc-suites' },
        field('Suites', 'tagsText', tc.tagsText ?? (tc.tags ?? []).join(', '), 'smoke, regression (optional)', 'suite-names', 'Run the tests of one suite together, such as smoke before each release. A test can be in several suites, separated by commas.'),
        field('Folder', 'folder', tc.folder ?? '', 'checkout (optional)', 'folder-names', 'The feature that the test belongs to. Its files go to a folder with this name. Use / for a folder in a folder, such as checkout/payment.'),
        problem);
  }

  function caseCard(tc, caseIndex) {
    const layout = blockLayout(tc.steps);
    const headProblem = methods ? methodProblem(tc, caseIndex) : '';
    /** Adds a block with one empty step in it and its End, after the last step. */
    const addBlock = opener => {
      tc.steps.push(opener, newStep(), newStep('end'));
      changed(true);
      focusLater(`[data-case="${caseIndex}"] .tc-step:nth-last-child(3) input:not(.hidden-field)`);
    };
    const what = methods ? 'method' : 'test case';
    const headStatus = el('div', { class: 'problem block-problem', role: 'status', hidden: !(headProblem && (titleOf(tc) || tc.steps.some(s => s.target || s.value))) }, headProblem);
    const recheck = () => {
      const message = methods ? methodProblem(tc, caseIndex) : '';
      headStatus.textContent = message;
      headStatus.hidden = !message;
    };
    return el('div', { class: `tc${unfinished(tc, caseIndex) ? ' invalid' : ''}${methods ? ' method' : ''}`, 'data-case': String(caseIndex) },
        el('div', { class: 'tc-head' },
            el('input', {
              type: 'text',
              value: titleOf(tc),
              maxlength: methods ? '60' : '200',
              placeholder: methods ? 'Name, for example: Log in' : 'Title, for example: Log in with a valid password',
              'aria-label': `${methods ? 'Name' : 'Title'} of ${what} ${caseIndex + 1}`,
              'aria-invalid': String(!titleOf(tc).trim() && tc.steps.some(s => s.target || s.value)),
              oninput: event => {
                if (methods)
                  tc.name = event.target.value;
                else
                  tc.title = event.target.value;
                recheck();
                changed();
              },
            }),
            methods ? el('input', {
              type: 'text',
              class: 'tc-params',
              value: tc.paramsText ?? (tc.params ?? []).join(', '),
              spellcheck: 'false',
              placeholder: 'Inputs, such as user, password',
              title: 'The values a test gives when it calls this method. Use them in the steps as ${user}.',
              'aria-label': `Inputs of method ${caseIndex + 1}`,
              oninput: event => {
                tc.paramsText = event.target.value;
                tc.params = paramsOf(event.target.value);
                recheck();
                changed();
              },
            }) : null,
            el('span', { class: 'tc-count' }, `${tc.steps.length} step${tc.steps.length === 1 ? '' : 's'}`),
            options.single ? null : el('button', { type: 'button', class: 'ghost small-button', title: `Make a copy of this ${what}`, onclick: () => {
              list.splice(caseIndex + 1, 0, methods ? { ...structuredClone(tc), name: `${tc.name} copy` } : { ...structuredClone(tc), title: `${tc.title} (copy)` });
              changed(true);
            } }, 'Copy'),
            options.single ? null : el('button', { type: 'button', class: 'ghost small-button', 'aria-label': `Delete ${what} ${caseIndex + 1}`, onclick: async () => {
              if ((titleOf(tc) || tc.steps.some(s => s.target || s.value)) && !(await askDialog(`Delete the ${what} "${titleOf(tc) || 'no name'}"?${methods ? usedBy(titleOf(tc).trim(), true) : ''}`, { okLabel: 'Delete' })))
                return;
              list.splice(caseIndex, 1);
              changed(true);
            } }, 'Delete')),
        headStatus,
        methods ? null : suiteFields(tc, caseIndex),
        el('div', { class: 'tc-steps' }, tc.steps.map((step, i) => stepRow(tc, step, i, caseIndex, layout.depths[i]))),
        layout.problem ? el('div', { class: 'problem block-problem', role: 'status' }, layout.problem) : null,
        !methods && tc.data ? dataTable(tc, caseIndex, changed) : null,
        el('div', { class: 'tc-foot' },
            el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
              tc.steps.push(newStep());
              changed(true);
              focusLater(`[data-case="${caseIndex}"] .tc-step:last-child select`);
            } }, '+ Step'),
            el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
              tc.steps.push(newStep('expectText'));
              changed(true);
              focusLater(`[data-case="${caseIndex}"] .tc-step:last-child input:not(.hidden-field)`);
            } }, '+ Check'),
            el('button', { type: 'button', class: 'ghost small-button', title: 'Steps that run only when an element is visible', onclick: () => addBlock(newStep('ifVisible')) }, '+ If'),
            el('button', { type: 'button', class: 'ghost small-button', title: 'Steps that run once for each value. Use the value as ${item}.', onclick: () => addBlock({ action: 'forEach', target: '', value: '' }) }, '+ Loop'),
            el('button', { type: 'button', class: 'ghost small-button', title: 'Steps that run on each page of a list or table: give the button that goes to the next page.', onclick: () => addBlock(newStep('eachPage')) }, '+ Pages'),
            picker.recording && picker.recordCase === tc
              ? el('button', { type: 'button', class: 'primary small-button', title: 'Stops recording.', onclick: () => stopRecording() }, 'Stop recording')
              : !picker.recording && recordInto ? el('button', { type: 'button', class: 'ghost small-button', title: `Records more steps at the end of this ${what}: what you do in the picker window is added here.`,
                onclick: () => startRecording({ item: tc, render, changed: onChange }) }, 'Record here') : null,
            !methods && !tc.data ? el('button', { type: 'button', class: 'ghost small-button', title: 'Run this test once for each row of data, such as several users. Use each column in the steps as ${username}.', onclick: () => {
              tc.data = { columns: ['username', 'password'], columnsText: 'username, password', rows: [['', '']] };
              changed(true);
              focusLater(`[data-case="${caseIndex}"] .data-head input`);
            } }, '+ Data') : null,
            !methods && (lib.methods ?? []).length ? el('button', { type: 'button', class: 'ghost small-button', title: 'Run the steps of a method', onclick: () => {
              const only = lib.methods.length === 1 ? lib.methods[0].name.trim() : '';
              tc.steps.push({ action: 'callMethod', target: only, value: '' });
              changed(true);
              // With one method, it is already picked: go to its values.
              focusLater(`[data-case="${caseIndex}"] .tc-step:last-child input:nth-of-type(${only ? 2 : 1})`);
            } }, '+ Call method') : null));
  }

  function render() {
    if (methods) {
      setChildren(root,
          list.length ? el('div', { class: 'tc-list' }, list.map(caseCard))
            : el('p', { class: 'muted small-text' }, 'No methods yet. A method is steps with a name, such as Log in, that test cases run with a Call method step, as many times as they need. Give it inputs, such as user, password, and use them in its steps as ${user}. The code gets one method that every test calls.'),
          el('button', { type: 'button', class: 'ghost small-button', onclick: () => {
            list.push({ name: '', params: [], paramsText: '', steps: [newStep('fill'), newStep()] });
            changed(true);
            root.querySelector('.tc:last-child .tc-head input')?.focus();
          } }, '+ Method'));
      return;
    }
    const addCase = () => {
      list.push({ title: '', steps: [{ action: 'open', target: '', value: '' }, newStep()] });
      changed(true);
      focusLater('.tc:last-child .tc-head input');
    };
    setChildren(root,
        // One saved test case is open: there is nothing to add or import.
        options.single ? null : el('div', { class: 'tc-toolbar' },
            el('button', { type: 'button', class: 'secondary small-button', onclick: addCase }, '+ Test case'),
            el('button', { type: 'button', class: 'ghost small-button', title: 'Read test cases from a CSV or Excel file, as written by hand or exported from Jira Xray, TestRail, Zephyr or Azure Test Plans', onclick: () => pickTestCaseFile(result => {
              if (result.errors.length && !result.testCases.length) {
                showBanner(result.errors.join('\n'));
                return;
              }
              list.push(...result.testCases.map(editable));
              changed(true);
              const notes = result.testCases.reduce((n, tc) => n + tc.steps.filter(s => s.action === 'note').length, 0);
              showBanner(result.errors.length ? result.errors.join('\n') : '');
              setStatus(`Imported ${result.testCases.length} test case${result.testCases.length === 1 ? '' : 's'}.${notes ? ` ${notes === 1 ? 'One step was not clear and became a note' : `${notes} steps were not clear and became notes`}: change ${notes === 1 ? 'it' : 'them'} to actions.` : ''}`, 'ok');
            }) }, 'Import CSV or Excel'),
            el('button', { type: 'button', class: 'ghost small-button', title: 'A CSV file to fill in with Excel, then import', onclick: downloadTemplate }, 'Template'),
            list.length ? el('button', { type: 'button', class: 'ghost small-button', title: 'Save the test cases as a CSV file that you can edit in Excel and import again', onclick: () => exportCasesCsv(list) }, 'Save as CSV') : null,
            el('span', { class: 'spacer' }),
            list.length ? el('span', { class: 'muted small-text tc-count' }, summary(list)) : null),
        list.length
          ? el('div', { class: 'tc-list' }, list.map(caseCard))
          : el('div', { class: 'tc-empty' }, 'No test cases yet. Click ', el('strong', {}, '+ Test case'), ' to write one, or import a file with columns such as Title, Steps and Expected Result.'),
        options.compact ? null : el('details', { class: 'tc-help' },
            el('summary', {}, 'How to point at an element'),
            el('table', {}, el('tbody', {}, targetHelp.map(([example, meaning]) => el('tr', {}, el('td', {}, el('code', {}, example)), el('td', {}, meaning))))),
            el('p', {}, 'Open page takes a path such as login.html, which is read from the base URL of the project, or a full https:// link. A Note is a step you describe in words: the test is skipped until you replace it with actions.')));
  }
  render();
  root.render = render;
  return root;
}

function summary(list) {
  const done = cleanTestCases(list).length;
  return done === list.length ? `${done} test case${done === 1 ? '' : 's'}` : `${done} of ${list.length} ready`;
}

let testCaseEditorForm = null;
function renderTestCases() {
  state.config.testCases ??= [];
  // The create form uses the named elements and methods of a loaded config, if it has any,
  // unless the test cases of a project are open in Project home.
  if (!libOwner) {
    lib = { elements: state.config.elements ?? [], methods: state.config.methods ?? [] };
    updateLibraryLists();
  }
  const list = state.config.testCases;
  testCaseEditorForm = testCaseEditor(list, () => {
    updateRunTests();
    refresh();
  });
  const count = lib.elements.length + lib.methods.length;
  setChildren($('testcases'),
      count ? el('p', { class: 'muted small-text' }, `This config has ${lib.elements.length} named elements and ${lib.methods.length} methods, which its test cases can use. To change them, create the project, then open Add test cases in Project home.`) : null,
      testCaseEditorForm);
}

/**
 * The editors of the named elements and the methods, for Project home. `caseEditor` is the test
 * case editor below them, drawn again when a name changes; `saved` is called after each change.
 */
function libraryEditors(caseEditor, saved) {
  // Steps from a file have no empty fields; the editor needs them.
  for (const m of lib.methods)
    m.steps = m.steps.map(step => ({ target: '', value: '', ...step }));
  const elementCount = el('span', { class: 'count' });
  const methodCount = el('span', { class: 'count' });
  const libraryChanged = () => {
    updateLibraryLists();
    elementCount.textContent = String(lib.elements.filter(e => e.name.trim()).length);
    methodCount.textContent = String(lib.methods.filter(m => m.name.trim()).length);
    saved();
  };
  const methodEditor = testCaseEditor(lib.methods, () => {
    libraryChanged();
    caseEditor().render();
  }, { kind: 'method' });
  const elementEditor = elementsEditor(lib.elements, () => {
    libraryChanged();
    clearTimeout(libraryEditors.timer);
    // Re-render the steps when typing pauses, so the focus stays in the field.
    libraryEditors.timer = setTimeout(() => {
      methodEditor.render();
      caseEditor().render();
    }, 600);
  });
  updateLibraryLists();
  elementCount.textContent = String(lib.elements.filter(e => e.name.trim()).length);
  methodCount.textContent = String(lib.methods.filter(m => m.name.trim()).length);
  return [
    el('details', { class: 'lib-section', open: true },
        el('summary', {}, 'Named elements ', elementCount),
        elementEditor),
    el('details', { class: 'lib-section', open: lib.methods.length > 0 },
        el('summary', {}, 'Methods ', methodCount),
        methodEditor),
  ];
}

let testCaseFileTarget = null;
function pickTestCaseFile(onResult) {
  testCaseFileTarget = onResult;
  $('testcase-file').click();
}

async function readTestCaseFile(file) {
  if (file.size > 10_000_000)
    return { testCases: [], errors: ['The file is larger than 10 MB.'] };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  try {
    return await (await api('/api/testcases/parse', { fileName: file.name, data: btoa(binary) })).json();
  } catch (error) {
    return { testCases: [], errors: [error.message] };
  }
}

function csvCell(value) {
  return /[",\n\r]/.test(value) || /^[=+\-@]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function downloadTemplate() {
  const rows = [
    ['Title', 'Folder', 'Suites', 'Steps', 'Expected Result'],
    ['Log in with a valid password', 'login', 'smoke, regression', '1. Open login.html\n2. Enter demo in the Username field\n3. Enter demo123 in the Password field\n4. Click the Log in button', '"You are logged in." is shown'],
    ['Log in with a wrong password', 'login', 'regression', '1. Open login.html\n2. Enter demo in the Username field\n3. Enter wrong in the Password field\n4. Press Enter', '"Wrong username or password." is shown'],
  ];
  download('test-cases-template.csv', new Blob(['\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
  setStatus('Saved test-cases-template.csv. Fill it in with Excel, one test case per row, then import it.', 'ok');
}

function exportCasesCsv(list) {
  // Test data: a column for each data column, such as ${username}, filled on "Data row" rows.
  const dataColumns = [...new Set(list.flatMap(tc => dataOf(tc)?.columns ?? []))];
  const suites = list.some(tc => tagsOf(tc).length || (tc.folder ?? '').trim());
  const rows = [['Title', ...(suites ? ['Folder', 'Suites'] : []), 'Action', 'Target', 'Value', ...dataColumns.map(c => `\${${c}}`)]];
  const blank = dataColumns.map(() => '');
  for (const tc of list) {
    const first = [tc.title, ...(suites ? [(tc.folder ?? '').trim(), tagsOf(tc).join(', ')] : [])];
    for (const step of tc.steps)
      rows.push([...first, step.action, step.target ?? '', step.value ?? '', ...blank]);
    const data = dataOf(tc);
    for (const row of data?.rows ?? [])
      rows.push([...first, 'Data row', '', '', ...dataColumns.map(c => row[data.columns.indexOf(c)] ?? '')]);
  }
  download('test-cases.csv', new Blob(['\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
  setStatus('Saved test-cases.csv. Edit it in Excel and import it again, or keep it with your project.', 'ok');
}

/** The test case editor of an opened project: its named elements and methods, then test cases to write or import, preview, and add. */
/** Opens or closes the test case editor of a project: for new test cases, or for a saved one (`edit`). */
/**
 * Opens the editor of a project, or closes it: for new test cases, for the saved one in `edit`, or
 * with `onlyLibrary` for the named elements and methods alone.
 */
async function toggleProjectCases(project, card, edit = null, onlyLibrary = false) {
  if (card.casesArea) {
    // Before the elements and methods of the project are gone from the page.
    card.saving = card.flush?.();
    card.flush = null;
    card.casesArea = null;
    card.editing = null;
    card.mode = null;
    card.unsaved = null;
    if (libOwner === project.dir) {
      libOwner = null;
      recordInto = null;
      if (picker.recording)
        void stopRecording();
      lib = { elements: state.config.elements ?? [], methods: state.config.methods ?? [] };
      updateLibraryLists();
    }
    card.rerender();
    return;
  }
  // The project's named elements and methods, from its qa-library.json, with the last changes in it.
  let saved;
  try {
    await card.saving;
    saved = await (await api('/api/project/library', { projectDir: project.dir })).json();
  } catch (error) {
    showBanner(error.message);
    return;
  }
  if (saved.errors.length)
    showBanner(saved.errors.join(' '));
  lib = { elements: saved.elements, methods: saved.methods };
  libOwner = project.dir;
  const saveState = el('span', { class: 'muted small-text', role: 'status' });
  let saveTimer = null;
  let saving = Promise.resolve();
  /** The names in the project, to tell it which ones change: the test cases there use them. */
  const savedNames = new Map([...lib.elements.map(e => [e, elementRefOf(e)]), ...lib.methods.map(m => [m, m.name.trim()])]);
  /** The elements or methods with a new name, as [item, old name, new name]. */
  const renamed = (items, nameOf, problemOf) => items.filter((item, i) => !problemOf(item, i)).flatMap(item => {
    const old = savedNames.get(item);
    const now = nameOf(item);
    savedNames.set(item, now);
    return old && old !== now ? [[item, old, now]] : [];
  });
  /** Saves the finished elements and methods in the project now. */
  const saveNow = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    const renames = { elements: renamed(lib.elements, elementRefOf, elementProblem), methods: renamed(lib.methods, m => m.name.trim(), methodProblem) };
    const names = { elements: renames.elements.map(r => r.slice(1)), methods: renames.methods.map(r => r.slice(1)) };
    const home = state.home;
    if (names.elements.length || names.methods.length) {
      // The steps on the page use the new names too.
      for (const steps of [...lib.methods, ...list, ...before, ...(home?.project.dir === project.dir ? home.saved?.cases ?? [] : [])].map(item => item.steps))
        renameSteps(steps, names);
      if (names.elements.length)
        redrawCaseEditors();
      else
        editor?.render();
    }
    const body = { projectDir: project.dir, elements: readyElements(), methods: readyMethods(), renames: names };
    saving = saving.then(async () => {
      try {
        const { update } = await (await api('/api/project/library/save', body)).json();
        saveState.textContent = 'Saved in qa-library.json.';
        if (state.home === home && home?.saved) {
          home.saved.update = update;
          redrawUpdateNotice();
        }
      } catch (error) {
        saveState.textContent = `Not saved: ${error.message}`;
        // The next save tells the new names again.
        for (const [item, old] of [...renames.elements, ...renames.methods])
          savedNames.set(item, old);
      }
    });
    return saving;
  };
  /** Saves when typing pauses. */
  const saveLibrary = () => {
    clearTimeout(saveTimer);
    saveState.textContent = '';
    saveTimer = setTimeout(saveNow, 800);
  };
  card.flush = () => saveTimer ? saveNow() : saving;
  // The editor needs the empty fields that the file leaves out.
  const list = edit ? [editable(edit)] : [];
  const before = cleanTestCases(list);
  card.unsaved = () => !onlyLibrary && (edit ? JSON.stringify(cleanTestCases(list)) !== JSON.stringify(before) : list.some(tc => tc.title.trim() || tc.steps.some(s => s.target || s.value)));
  let editor = null;
  const result = el('div');
  const addButton = el('button', { type: 'button', class: 'primary', disabled: true, onclick: () => edit ? saveCase(false) : addCases(false) }, edit ? 'Save the changes' : 'Add to the project');
  const previewButton = el('button', { type: 'button', class: 'ghost', disabled: true, onclick: () => edit ? saveCase(true) : addCases(true) }, 'Show the files first');
  const update = () => {
    const ready = cleanTestCases(list).length > 0;
    addButton.disabled = !ready;
    previewButton.disabled = !ready;
    result.replaceChildren();
  };
  /** Writes the test of a saved test case again. Changes by hand in it are only replaced after a question. */
  async function saveCase(dryRun) {
    if (!checkTestCases(list))
      return;
    setBusy(true);
    try {
      const send = async force => (await api('/api/project/saved/change', { projectDir: project.dir, id: edit.id, testCase: cleanTestCases(list)[0], elements: readyElements(), methods: readyMethods(), dryRun, force })).json();
      let response = await send(false);
      showBanner('');
      if (!dryRun && !response.written) {
        if (!(await askDialog(`You changed ${response.changedByHand.join(' and ')} by hand. Saving writes the test again from its steps, and those changes are lost. Save anyway?`, { okLabel: 'Replace my changes' })))
          return;
        response = await send(true);
      }
      if (dryRun) {
        setChildren(result,
            el('p', { class: 'small-text' }, 'Saving writes these files:'),
            el('ul', { class: 'tc-files' }, response.files.map(f => el('li', {}, el('code', {}, f.path), f.merged ? ' (written again)' : ' (new)')),
                response.removed.map(f => el('li', {}, el('code', {}, f), ' (deleted, the test has a new name)'))),
            response.changedByHand.length ? el('p', { class: 'small-text' }, `You changed ${response.changedByHand.join(' and ')} by hand. Saving replaces those changes.`) : null,
            response.notes.length ? el('ul', {}, response.notes.map(n => el('li', {}, n))) : null);
        return;
      }
      setStatus(`Saved "${list[0].title.trim()}". Click Run next to it to try it.`, 'ok');
      await toggleProjectCases(project, card);
      if (state.home?.project.dir === project.dir)
        await refreshSaved(state.home);
      if (response.notes.length)
        showBanner(response.notes.join('\n'), 'info');
    } catch (error) {
      showBanner(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function addCases(dryRun) {
    if (!checkTestCases(list))
      return;
    setBusy(true);
    try {
      const response = await (await api('/api/project/testcases', { projectDir: project.dir, testCases: cleanTestCases(list), elements: readyElements(), methods: readyMethods(), dryRun })).json();
      showBanner('');
      if (dryRun) {
        setChildren(result,
            el('p', { class: 'small-text' }, 'These files will be added:'),
            el('ul', { class: 'tc-files' }, response.files.map(f => el('li', {},
                el('code', {}, f.path), f.merged ? ' (existing file, new entries added)' : ' (new)'))),
            response.notes.length ? el('ul', {}, response.notes.map(n => el('li', {}, n))) : null);
        return;
      }
      // The list shows the new test cases, without the filters of before.
      const added = plural(list.length, 'test case');
      list.length = 0;
      await toggleProjectCases(project, card);
      if (state.home?.project.dir === project.dir) {
        Object.assign(state.home, { find: '', inSuite: '', inFolder: '' });
        await refreshSaved(state.home);
      }
      setStatus(`Added ${added} in ${plural(response.files.length, 'file')}. Click Run next to a test case to try it.`, 'ok');
      if (response.notes.length)
        showBanner(response.notes.join('\n'), 'info');
    } catch (error) {
      showBanner(error.message);
    } finally {
      setBusy(false);
    }
  }
  const ownLayout = saved.layout && !edit && !onlyLibrary ? (saved.layout.length
    ? el('div', { class: 'own-layout' }, el('p', {}, el('strong', {}, 'Your own project. '), 'New tests follow its layout:'), el('ul', {}, saved.layout.map(line => el('li', {}, line))))
    : el('p', { class: 'banner-note' }, 'This project was not created by this tool, and no tests were found that show where new tests go. Add one test of your own first, then open the project again. Named elements and methods are still saved here.')) : null;
  if (onlyLibrary) {
    recordInto = null;
    card.casesArea = el('div', { class: 'tc-area' },
        el('div', { class: 'view-head' }, el('h3', {}, 'Elements and methods'), saveState),
        el('p', { class: 'muted small-text' }, 'Name the elements of each page once, and the steps that you repeat as methods. Every test case uses them by name. When one changes, change it here, then update the tests that use it. They are saved in qa-library.json in the project.'),
        libraryEditors(() => ({ render() {} }), saveLibrary));
  } else {
    // Set before the editor draws its cards, which have Record here buttons.
    recordInto = { list, render: () => editor.render(), changed: update };
    editor = testCaseEditor(list, update, { compact: true, single: !!edit });
    const library = libraryEditors(() => editor, saveLibrary);
    // With nothing named yet, new test cases start there: pick from the page, scan it or record.
    const first = !edit && !lib.elements.length && !lib.methods.length;
    const below = el('details', { class: 'lib-all', open: first },
        el('summary', {}, 'Elements and methods, and recording'),
        el('p', { class: 'muted small-text' }, 'Pick elements from a page of your app, scan it, or record a test. Elements and methods are for all test cases of this project, and are saved in qa-library.json. ', saveState),
        library);
    const steps = [editor, el('div', { class: 'git-actions' }, addButton, previewButton), result];
    card.casesArea = el('div', { class: 'tc-area' },
        el('h3', {}, edit ? `Edit "${edit.title}"` : 'Add test cases'),
        el('p', { class: 'muted small-text' }, edit ? 'Saving writes the files of this test case again. A new title gives them a new name. Rows that you added to its data file stay.' : 'Each test case becomes a new test file next to the existing tests, in the language and design pattern of this project. Existing files are not changed, except shared ones such as Elements and Methods.'),
        ownLayout,
        first ? [below, steps] : [steps, below]);
  }
  card.editing = edit?.id ?? null;
  card.mode = onlyLibrary ? 'library' : edit ? 'edit' : 'add';
  if (!onlyLibrary)
    update();
  card.rerender();
  if (!onlyLibrary)
    card.casesArea.querySelector(edit ? '.tc-head input' : '.tc-toolbar button')?.focus();
}

// ---------- Editor ----------

async function setWorkspace(dir, label, openPath, quiet = false) {
  if (state.workspace?.dir !== dir && state.workspace?.dirty && !(await askDialog(`${state.workspace.path} has changes that are not saved. Leave them?`, { okLabel: 'Leave them' })))
    return;
  state.workspace = { dir, label, files: [], path: null, original: '', dirty: false, truncated: false };
  $('editor-empty').hidden = true;
  $('editor').hidden = false;
  $('editor-project').textContent = dir;
  $('editor-project').title = dir;
  loadWorkspaceFiles(openPath, quiet);
  saveDraftSoon();
}

async function loadWorkspaceFiles(openPath, quiet = false) {
  const ws = state.workspace;
  try {
    const result = await (await api('/api/project/files', { projectDir: ws.dir })).json();
    ws.files = result.files;
    ws.truncated = result.truncated;
    ws.testCommand = result.testCommand;
    $('editor-run').title = `Saves, then runs: ${result.testCommand}`;
    renderEditorTree();
    // The open file may be deleted or written again, such as the test of a changed test case.
    if (ws.path && !ws.dirty && !ws.truncated && !ws.files.some(f => f.path === ws.path))
      ws.path = null;
    const first = openPath ?? ws.path ?? ws.files.find(f => /(^|\/)(tests?|spec|Tests|features|test-cases)\//.test(f.path) && /\.(ts|js|py|java|cs|rb|feature|csv)$/.test(f.path))?.path ?? ws.files[0]?.path;
    if (first && (first !== ws.path || !ws.dirty))
      openEditorFile(first);
  } catch (error) {
    if (!quiet) {
      showBanner(error.message);
      return;
    }
    // After a restart the tool no longer knows the project: open its folder again, once.
    if (!ws.reopened) {
      ws.reopened = true;
      try {
        await api('/api/import/local', { dir: ws.dir });
        return loadWorkspaceFiles(openPath, true);
      } catch {
        // Not a test project any more, or the folder is gone.
      }
    }
    state.workspace = null;
    $('editor').hidden = true;
    $('editor-empty').hidden = false;
    saveDraftSoon();
  }
}

function renderEditorTree() {
  const ws = state.workspace;
  const filter = $('editor-filter').value.trim().toLowerCase();
  const tree = $('editor-tree');
  const scroll = tree.scrollTop;
  const files = ws.files.filter(f => !filter || f.path.toLowerCase().includes(filter));
  setChildren(tree,
      filter
        ? el('ul', {}, files.map(f => el('li', {}, el('button', { type: 'button', title: f.path, 'aria-current': String(f.path === ws.path), onclick: () => openEditorFile(f.path) }, f.path))))
        : renderTreeNode(buildTree(files.map(f => f.path)), ws.path, openEditorFile),
      ws.truncated ? el('p', { class: 'muted small-text' }, 'Only the first 2000 files are listed.') : null,
      !files.length ? el('p', { class: 'muted small-text' }, 'No file matches.') : null);
  tree.scrollTop = scroll;
}

async function openEditorFile(path) {
  const ws = state.workspace;
  if (ws.dirty && path !== ws.path && !(await askDialog(`${ws.path} has changes that are not saved. Leave them?`, { okLabel: 'Leave them' })))
    return;
  try {
    const { content } = await (await api('/api/project/file', { projectDir: ws.dir, path })).json();
    if (path === ws.path && content === ws.original)
      return;
    ws.path = path;
    saveDraftSoon();
    ws.original = content;
    $('editor-text').value = content;
    $('editor-text').disabled = false;
    $('editor-path').textContent = path;
    setDirty(false);
    renderEditorTree();
  } catch (error) {
    showBanner(error.message);
  }
}

function setDirty(dirty) {
  const ws = state.workspace;
  ws.dirty = dirty;
  $('editor-dirty').hidden = !dirty;
  $('editor-save').disabled = !dirty;
  $('editor-revert').disabled = !dirty;
  $('editor-path').textContent = ws.path ? `${ws.path}${dirty ? ' (not saved)' : ''}` : '';
}

async function saveEditorFile() {
  const ws = state.workspace;
  if (!ws?.path || !ws.dirty)
    return true;
  const content = $('editor-text').value;
  try {
    await api('/api/project/save', { projectDir: ws.dir, path: ws.path, content });
    ws.original = content;
    setDirty(false);
    setStatus(`Saved ${ws.path}.`, 'ok');
    return true;
  } catch (error) {
    showBanner(error.message);
    return false;
  }
}

async function newEditorFile() {
  const ws = state.workspace;
  const folder = ws.path?.includes('/') ? ws.path.slice(0, ws.path.lastIndexOf('/') + 1) : '';
  const path = (await askDialog('Path of the new file, inside the project:', { input: folder, okLabel: 'Create' }))?.trim().replace(/\\/g, '/');
  if (!path)
    return;
  try {
    await api('/api/project/save', { projectDir: ws.dir, path, content: '', create: true });
    if (ws.dirty && !(await saveEditorFile()))
      return;
    await loadWorkspaceFiles(path);
    setStatus(`Created ${path}.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  }
}

async function runWorkspaceTests() {
  const ws = state.workspace;
  if (!ws || !(await saveEditorFile()))
    return;
  await runTestsOnly(ws.dir, ws.label, ws.testCommand);
}

function setUpEditor() {
  const text = $('editor-text');
  text.addEventListener('input', () => setDirty(text.value !== state.workspace.original));
  text.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveEditorFile();
    } else if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      // Tab indents, as in a code editor. Esc, then Tab, moves the focus on.
      if (text.dataset.escaped) {
        delete text.dataset.escaped;
        return;
      }
      event.preventDefault();
      document.execCommand('insertText', false, '  ');
    } else if (event.key === 'Escape') {
      text.dataset.escaped = '1';
    }
  });
  $('editor-save').addEventListener('click', saveEditorFile);
  $('editor-revert').addEventListener('click', () => {
    text.value = state.workspace.original;
    setDirty(false);
  });
  $('editor-run').addEventListener('click', runWorkspaceTests);
  $('editor-new').addEventListener('click', newEditorFile);
  $('editor-reload').addEventListener('click', () => loadWorkspaceFiles());
  $('editor-filter').addEventListener('input', renderEditorTree);
  window.addEventListener('beforeunload', event => {
    if (state.workspace?.dirty)
      event.preventDefault();
  });
}

// ---------- Folder picker ----------

/**
 * A browser cannot tell the page the full path of a folder from its own file dialog,
 * so the tool lists the folders on this computer, and the page shows them.
 */
const folderPicker = {
  input: null,
  listing: null,

  async open(input, title) {
    this.input = input;
    $('folder-title').textContent = title;
    $('folder-hint').textContent = input.id === 'local-dir' ? 'Folders marked "project" have a package.json, pom.xml, .csproj, requirements.txt or Gemfile.' : '';
    $('folder-dialog').showModal();
    await this.go(input.value.trim() || '');
  },

  async go(dir, newName) {
    $('folder-error').hidden = true;
    try {
      const listing = newName === undefined
        ? await (await api('/api/folders', { dir })).json()
        : await (await api('/api/folders/new', { dir, name: newName })).json();
      this.listing = listing;
      this.render();
    } catch (error) {
      // A typed folder that does not exist: keep showing the last good one.
      $('folder-error').textContent = error.message;
      $('folder-error').hidden = false;
      if (!this.listing && dir)
        await this.go('');
    }
  },

  render() {
    const { dir, parent, folders, places, truncated } = this.listing;
    $('folder-path').value = dir;
    $('folder-up').disabled = !parent;
    setChildren($('folder-places'), places.map(place => el('button', {
      type: 'button',
      class: 'ghost',
      title: place.path,
      onclick: () => this.go(place.path),
    }, place.label)));
    setChildren($('folder-list'),
        folders.map(folder => el('li', {}, el('button', {
          type: 'button',
          title: folder.path,
          onclick: () => this.go(folder.path),
          ondblclick: () => this.choose(folder.path),
        }, el('span', { 'aria-hidden': 'true' }, '📁'), folder.name, folder.project ? el('span', { class: 'badge' }, 'project') : null))),
        folders.length ? null : el('li', { class: 'empty' }, 'No folders here. Choose this folder, or make a new one.'),
        truncated ? el('li', { class: 'empty' }, 'Only the first 1000 folders are shown. Type the path above to go further.') : null);
    $('folder-list').scrollTop = 0;
  },

  choose(dir = this.listing?.dir) {
    if (!dir)
      return;
    $('folder-dialog').close();
    this.input.value = dir;
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.focus();
    // Choosing the folder of a project is the same as clicking Open.
    if (this.input.id === 'local-dir')
      openLocalProject();
  },
};

function setUpFolderPicker() {
  for (const button of document.querySelectorAll('[data-folder-for]'))
    button.addEventListener('click', () => folderPicker.open($(button.dataset.folderFor), button.title));
  $('folder-cancel').addEventListener('click', () => $('folder-dialog').close());
  $('folder-up').addEventListener('click', () => folderPicker.listing?.parent && folderPicker.go(folderPicker.listing.parent));
  $('folder-go').addEventListener('click', () => folderPicker.go($('folder-path').value));
  $('folder-path').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      folderPicker.go($('folder-path').value);
    }
  });
  $('folder-choose').addEventListener('click', () => folderPicker.choose());
  $('folder-new').addEventListener('click', async () => {
    const name = (await askDialog(`Name of the new folder in ${folderPicker.listing.dir}:`, { input: '', okLabel: 'Create' }))?.trim();
    if (name)
      folderPicker.go(folderPicker.listing.dir, name);
  });
}

/**
 * The page was opened without its key, or with the key of an earlier run of the tool.
 * The key keeps other web pages from using this local server, so it cannot be looked up here.
 */
function showNeedsToken() {
  sessionStorage.removeItem('qa-token');
  document.body.classList.add('no-token');
  $('banner').hidden = true;
  $('needs-token-url').textContent = `http://127.0.0.1:${location.port}/?token=...`;
  $('needs-token').hidden = false;
}

// ---------- Keeping the form across a refresh ----------

/*
 * The choices are kept in this tab's session storage (like the token), so a refresh or a new
 * address after a restart of the tool keeps them. They are not sent anywhere, and closing the
 * tab forgets them.
 */
const draftKey = 'qa-draft';
let draftTimer = 0;

function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 300);
}

function saveDraft() {
  clearTimeout(draftTimer);
  if (!state.config || !state.combo || state.standardMode === 'server')
    return;
  const ws = state.workspace;
  const draft = {
    version: 1,
    tool: state.catalog.tool.name,
    comboId: state.combo.id,
    config: state.config,
    standardMode: state.standardMode,
    standardDraft: state.draft,
    customRanges: state.customRanges,
    parentDir: $('parent-dir').value,
    tab: state.tab,
    workspace: ws ? { dir: ws.dir, label: ws.label, path: ws.path } : null,
    homeDir: state.home?.project.dir ?? null,
    homeView: state.home?.view ?? null,
    runs: state.runs,
    // The Open project view. The access token is never kept.
    open: document.body.classList.contains('importing') ? {
      source: state.source,
      localDir: $('local-dir').value,
      gitUrl: $('git-url').value,
      gitBranch: $('git-branch').value,
      gitDir: $('git-dir').value,
      repoDir: state.openedRepo ?? null,
    } : null,
  };
  try {
    sessionStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    // Storage full or turned off: the page still works, it only forgets on refresh.
  }
}

/** Puts back the choices from before a refresh. Returns false when there is nothing to put back. */
function restoreDraft() {
  let draft;
  try {
    draft = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null');
  } catch {
    draft = null;
  }
  if (!draft || draft.version !== 1 || draft.tool !== state.catalog.tool.name)
    return false;
  const combo = state.catalog.combos.find(c => c.id === draft.comboId);
  if (!combo || !draft.config || typeof draft.config !== 'object')
    return false;
  try {
    state.draft = { name: '', locked: [], policy: 'any', ...draft.standardDraft };
    state.customRanges = draft.customRanges ?? {};
    const mode = ['none', 'authored', 'imported'].includes(draft.standardMode) ? draft.standardMode : 'none';
    selectCombo(combo.id, draft.config, mode);
    if (draft.parentDir)
      $('parent-dir').value = draft.parentDir;
    if (draft.workspace?.dir)
      setWorkspace(draft.workspace.dir, draft.workspace.label, draft.workspace.path ?? undefined, true);
    if (['files', 'commands', 'output', 'editor'].includes(draft.tab))
      selectTab(draft.workspace?.dir || draft.tab !== 'editor' ? draft.tab : 'files');
    if (draft.runs && typeof draft.runs === 'object')
      state.runs = draft.runs;
    if (draft.open)
      restoreOpenView(draft.open);
    if (homeViews.some(([id]) => id === draft.homeView))
      state.homeView = draft.homeView;
    if (draft.homeDir)
      openHome(draft.homeDir, { quiet: true }).catch(() => showHome(false));
    renderSummary();
    setStatus('Your choices from before the refresh are back.', 'ok');
    return true;
  } catch {
    sessionStorage.removeItem(draftKey);
    return false;
  }
}

/**
 * A run (install or tests) keeps going on the computer when the page is refreshed. Show its
 * output again, so nobody starts the same run a second time.
 */
async function attachRunningJob() {
  let jobs;
  try {
    ({ jobs } = await (await api('/api/jobs')).json());
  } catch {
    return;
  }
  const job = jobs.filter(j => !j.done).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!job)
    return;
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  progress.start(`Still running: ${job.title}`, [{ label: job.title, hint: job.dir }]);
  progress.reach(0);
  setStatus(`${job.title} was still running, so its output is shown again.`, 'busy');
  try {
    const { ok, hint } = await streamCommands('/api/jobs/attach', { id: job.id }, [], 0);
    progress.finish(ok, ok ? `${job.title}: done` : `${job.title}: failed. The output below says why.`, hint);
    setStatus(ok ? `${job.title}: done.` : `${job.title}: failed. See the output.`, ok ? 'ok' : 'error');
  } catch (error) {
    progress.finish(false, 'Could not show the run');
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

/** Shows the Open project view again, with the project that was open (read again from its folder). */
async function restoreOpenView(open) {
  $('local-dir').value = open.localDir ?? '';
  $('git-url').value = open.gitUrl ?? '';
  $('git-branch').value = open.gitBranch ?? '';
  $('git-dir').value = open.gitDir ?? '';
  state.source = open.source === 'local' ? 'local' : 'git';
  showGitPanel(true);
  if (!open.repoDir)
    return;
  try {
    // The repository was downloaded already, so it is opened from its folder, not downloaded again.
    const result = await (await api('/api/import/local', { dir: open.repoDir })).json();
    if (result.projects.length) {
      $('git-result').replaceChildren(...result.projects.map(renderFound));
      state.openedRepo = result.repoDir;
    }
  } catch {
    // The folder was moved or deleted: the empty view is shown.
  }
}

/** Starts again from the defaults, for the Start over button. */
async function startOver() {
  if (!(await askDialog('Start over? Your choices and test cases on this page are cleared. Files you already created are not touched.', { okLabel: 'Start over' })))
    return;
  sessionStorage.removeItem(draftKey);
  addEventListener('pagehide', () => sessionStorage.removeItem(draftKey));
  location.reload();
}

async function start() {
  try {
    state.catalog = await (await api('/api/catalog')).json();
  } catch (error) {
    if (error.status === 403) {
      showNeedsToken();
      return;
    }
    showBanner(error.message);
    return;
  }
  document.title = state.catalog.tool.name;
  $('tool-name').textContent = state.catalog.tool.name;
  $('framework').addEventListener('change', event => selectFramework(event.target.value));
  $('switch-framework').addEventListener('click', () => selectFramework(availableFrameworks().find(f => f !== state.framework)));
  $('parent-dir').value = state.catalog.parentDir;

  $('project-name').addEventListener('input', event => {
    state.config.projectName = event.target.value.trim();
    if (event.target.checkValidity())
      refresh();
  });
  $('form').addEventListener('submit', event => event.preventDefault());
  $('import-button').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file)
      importConfig(file);
  });
  $('export-button').addEventListener('click', exportConfig);
  $('git-button').addEventListener('click', () => showGitPanel(true));
  $('git-close').addEventListener('click', () => showGitPanel(false));
  $('git-import').addEventListener('click', importFromGit);
  $('local-open').addEventListener('click', openLocalProject);
  for (const button of document.querySelectorAll('.source-switch button'))
    button.addEventListener('click', () => selectSource(button.dataset.source));
  $('local-dir').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      openLocalProject();
    }
  });
  $('git-url').addEventListener('keydown', event => {
    if (event.key === 'Enter')
      importFromGit();
  });
  $('zip-button').addEventListener('click', downloadZip);
  $('create-button').addEventListener('click', () => createProject(false));
  $('install-button').addEventListener('click', () => createProject(true));
  $('copy-file').addEventListener('click', async event => {
    await copyText($('viewer').textContent);
    event.target.textContent = 'Copied';
    setTimeout(() => event.target.textContent = 'Copy', 1200);
  });
  for (const tab of ['files', 'commands', 'output', 'editor'])
    $(`tab-${tab}`).addEventListener('click', () => selectTab(tab));
  setUpEditor();
  setUpFolderPicker();
  setUpSectionSpy();
  $('parent-dir').addEventListener('input', renderSummary);
  setUpRadioKeys();
  $('testcase-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file && testCaseFileTarget)
      testCaseFileTarget(await readTestCaseFile(file));
  });
  // A version picked by hand is kept, even after the live versions arrive.
  $('packages').addEventListener('change', event => {
    if (event.target.tagName === 'SELECT')
      state.touchedVersions = true;
  }, true);

  addEventListener('pagehide', saveDraft);
  for (const id of ['local-dir', 'git-url', 'git-branch', 'git-dir'])
    $(id).addEventListener('input', saveDraftSoon);
  $('start-over').addEventListener('click', startOver);
  if (state.catalog.preset)
    selectCombo(state.catalog.combos[0].id, state.catalog.preset, state.catalog.preset.standard ? 'server' : 'none');
  else if (!restoreDraft())
    selectCombo(state.catalog.combos[0].id);
  attachRunningJob();
  if (host.embedded) {
    addEventListener('message', event => {
      if (event.source === window.parent && event.data?.source === 'qa-initializr-vscode')
        followHost(event.data);
    });
  }
  // The extension (or a link) can open a project's home, or the form with a parent folder.
  host.post('ready');
  if (launch.get('home'))
    followHost({ type: 'open-home', dir: launch.get('home') });
  else if (launch.get('open'))
    followHost({ type: 'open-project' });
  else if (launch.get('parent'))
    followHost({ type: 'new-project', parentDir: launch.get('parent') });
}

/** Does what VS Code asked: open the home of a folder, or start a new project in a folder. */
function followHost(message) {
  if (message.type === 'open-home' && typeof message.dir === 'string') {
    openHome(message.dir).catch(error => {
      showHome(false);
      showBanner(error.message);
    });
  } else if (message.type === 'new-project') {
    showHome(false);
    if (document.body.classList.contains('importing'))
      showGitPanel(false);
    if (typeof message.parentDir === 'string' && message.parentDir) {
      $('parent-dir').value = message.parentDir;
      renderSummary();
      saveDraftSoon();
    }
    $('form').scrollTop = 0;
  } else if (message.type === 'open-project') {
    showGitPanel(true);
  }
}

start();
