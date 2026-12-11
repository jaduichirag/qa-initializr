'use strict';

const token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem('qa-token') || '';
sessionStorage.setItem('qa-token', token);
history.replaceState(null, '', location.pathname);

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
    throw new Error(message);
  }
  return response;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class')
      node.className = value;
    else if (key.startsWith('on'))
      node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== 'string')
      node[key] = value;
    else if (value !== false && value !== undefined && value !== null)
      node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false)
      node.append(child);
  }
  return node;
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

function download(name, blob) {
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
  for (const extra of combo.extras) {
    for (const pkg of extra.packages) {
      const on = state.config.extras.includes(extra.id);
      rows.push(packageRow(pkg, on, false, extra));
    }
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
  const features = state.combo.extras.filter(e => !e.packages.length);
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
  // An empty framework has no tests to run.
  $('run-tests').disabled = !on;
  $('run-tests').closest('label').title = on ? '' : 'Turn on "Add a demo site and sample tests" to run sample tests.';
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

function renderTreeNode(node) {
  const entries = Object.entries(node).sort(([a, av], [b, bv]) => {
    const af = typeof av === 'object', bf = typeof bv === 'object';
    if (af !== bf)
      return af ? -1 : 1;
    return a.localeCompare(b);
  });
  return el('ul', {}, entries.map(([name, value]) => typeof value === 'object'
    ? el('li', {}, el('div', { class: 'folder' }, name.slice(0, -1)), renderTreeNode(value))
    : el('li', {}, el('button', {
      type: 'button',
      'aria-current': String(value === state.selectedFile),
      onclick: () => {
        state.selectedFile = value;
        renderFiles();
      },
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
      await navigator.clipboard.writeText(text);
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
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const seq = ++refreshSeq;
    try {
      const plan = await (await api('/api/plan', { config: state.config })).json();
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
  state.config = config ? structuredClone(config) : { ...structuredClone(state.catalog.defaults[id]), projectName };
  state.config.pattern ??= 'pom';
  if (!config && previousSamples !== undefined)
    state.config.samples = previousSamples;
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
  const json = JSON.stringify({ $schema: 'https://raw.githubusercontent.com/jaduichirag/qa-initializr/main/schema/qa-standard.schema.json', ...state.config }, null, 2) + '\n';
  download('qa-standard.json', new Blob([json], { type: 'application/json' }));
  setStatus('Saved qa-standard.json. Share it so your team starts from the same setup.', 'ok');
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['zip-button', 'create-button', 'install-button', 'import-button', 'git-button'])
    $(id).disabled = busy;
}

function selectTab(name) {
  for (const tab of ['files', 'commands', 'output']) {
    $(`tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`pane-${tab}`).hidden = tab !== name;
  }
}

function checkName() {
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
    const blob = await (await api('/api/zip', { config: state.config })).blob();
    download(`${state.config.projectName}.zip`, blob);
    setStatus(`Downloaded ${state.config.projectName}.zip.`, 'ok');
  } catch (error) {
    showBanner(error.message);
  } finally {
    setBusy(false);
  }
}

async function createProject(install) {
  if (!checkName())
    return;
  setBusy(true);
  const output = $('output');
  const pattern = state.catalog.patterns.find(p => p.id === (state.config.pattern || 'pom'));
  const frameworkLabel = `${state.combo.languageLabel} ${pattern ? pattern.label : ''} framework`;
  const runTests = install && state.config.samples === true && $('run-tests').checked;
  const commands = install && state.plan ? [...state.plan.setupCommands, ...(runTests ? [state.plan.testCommand] : [])] : [];
  const steps = [
    { label: `Creating the ${frameworkLabel}`, hint: `${state.plan ? state.plan.files.length : ''} files and folders` },
    ...commands.map(c => c === state.plan.testCommand ? { label: 'Running the sample tests' } : stepLabel(c)),
  ];
  selectTab('output');
  output.textContent = '';
  progress.start(`Setting up ${state.config.projectName}`, steps);
  progress.reach(0);
  try {
    const { projectDir } = await (await api('/api/create', { config: state.config, parentDir: $('parent-dir').value })).json();
    state.projectDir = projectDir;
    output.textContent = `Created ${projectDir}\n`;
    if (!install) {
      progress.finish(true, `Created the ${frameworkLabel}`);
      setStatus(`Created ${projectDir}`, 'ok');
      return;
    }
    progress.reach(1);
    const { ok, hint } = await streamCommands('/api/run', { config: state.config, projectDir, runTests }, commands, 1);
    if (ok) {
      progress.finish(true, runTests ? 'Your framework is ready, and the sample tests passed' : 'Your framework is ready');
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
  if (!on)
    selectTab('files');
  $('form').classList.toggle('importing', on);
  document.body.classList.toggle('importing', on);
  $('git-panel').hidden = !on;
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
  return { ok: all.includes('[qa-initializr] success'), hint: all.match(/^Hint: (.+)$/m)?.[1] };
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
  const render = () => card.replaceChildren(
      el('h3', {}, `${combo.framework === 'playwright' ? 'Playwright' : 'Selenium'} · ${combo.languageLabel} · ${pattern ? pattern.label : project.config.pattern}`),
      el('p', { class: 'muted small path' }, `Folder: ${project.dir}`),
      project.notes.length ? el('ul', {}, project.notes.map(n => el('li', {}, n))) : null,
      el('table', { class: 'pkg-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Package'), el('th', {}, 'Project uses'), el('th', {}, 'Newest'), el('th', {}, ''))),
          el('tbody', {}, project.packages.map(p => el('tr', {},
              el('td', {}, breakableName(p.name)),
              el('td', {}, p.current ?? (p.spec || '-')),
              el('td', {}, p.latest ?? '-'),
              el('td', {}, el('span', { class: `state ${p.status}` }, statusLabel[p.status]),
                  p.major ? el('span', { class: 'state major', title: 'A new major version can need changes to your code.' }, 'major') : null))))),
      el('div', { class: 'git-actions' },
          outdated.length ? el('button', { type: 'button', class: 'primary', onclick: () => updateImported(project, card) },
              `Update ${outdated.length} package${outdated.length === 1 ? '' : 's'} to newest`)
            : project.packages.some(p => p.status === 'updated') ? el('span', { class: 'state updated' }, 'Updated: install to apply')
            : el('span', { class: 'state up-to-date' }, 'All packages are up to date'),
          el('button', { type: 'button', class: 'ghost', onclick: () => runImported(project) }, 'Install and run tests'),
          el('button', { type: 'button', class: 'ghost', title: 'Load these choices into the form, for example to export them as a team standard', onclick: () => useInForm(project) }, 'Use these choices in the form')),
      el('p', { class: 'trust' }, 'Install and run tests runs this project\'s code on your computer. Do it only for projects you trust.'));
  render();
  return card;
}

async function updateImported(project, card) {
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
  setBusy(true);
  selectTab('output');
  $('output').textContent = '';
  const commands = [...project.setupCommands, project.testCommand];
  progress.start(`Setting up ${project.config.projectName}`, commands.map(c => c === project.testCommand ? { label: 'Running the tests' } : stepLabel(c)));
  progress.reach(0);
  try {
    const { ok, hint } = await streamCommands('/api/import/run', { projectDir: project.dir, runTests: true }, commands, 0);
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

async function start() {
  try {
    state.catalog = await (await api('/api/catalog')).json();
  } catch (error) {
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
    await navigator.clipboard.writeText($('viewer').textContent);
    event.target.textContent = 'Copied';
    setTimeout(() => event.target.textContent = 'Copy', 1200);
  });
  for (const tab of ['files', 'commands', 'output'])
    $(`tab-${tab}`).addEventListener('click', () => selectTab(tab));
  // A version picked by hand is kept, even after the live versions arrive.
  $('packages').addEventListener('change', event => {
    if (event.target.tagName === 'SELECT')
      state.touchedVersions = true;
  }, true);

  if (state.catalog.preset)
    selectCombo(state.catalog.combos[0].id, state.catalog.preset, state.catalog.preset.standard ? 'server' : 'none');
  else
    selectCombo(state.catalog.combos[0].id);
}

start();
