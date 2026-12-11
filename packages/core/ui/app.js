'use strict';

const token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem('qa-token') || '';
sessionStorage.setItem('qa-token', token);
history.replaceState(null, '', location.pathname);

const $ = id => document.getElementById(id);

const state = {
  catalog: null,
  combo: null,
  config: null,
  /** package name -> { versions, latest, live } */
  versions: {},
  plan: null,
  selectedFile: null,
  projectDir: null,
  busy: false,
};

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

function showBanner(message, kind = 'error') {
  const banner = $('banner');
  banner.textContent = message;
  banner.className = `banner ${kind === 'info' ? 'info' : ''}`;
  banner.hidden = !message;
}

function setStatus(message, kind = '') {
  $('status').textContent = message;
  $('status').className = kind;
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
  root.replaceChildren(...state.catalog.combos.map(combo => el('button', {
    type: 'button',
    class: 'card',
    role: 'radio',
    'aria-checked': String(combo.id === state.combo.id),
    onclick: () => selectCombo(combo.id),
  }, el('strong', {}, combo.languageLabel), el('span', {}, combo.runnerLabel))));
}

function switchControl(checked, disabled, label, onchange) {
  return el('span', { class: 'switch' },
      el('input', { type: 'checkbox', checked, disabled, 'aria-label': label, onchange }),
      el('span'));
}

function versionSelect(pkg, enabled) {
  const current = state.config.packages[pkg.name] || pkg.fallbackVersion;
  const info = state.versions[pkg.name];
  const versions = info ? [...info.versions] : [];
  if (!versions.includes(current))
    versions.unshift(current);
  const select = el('select', {
    'aria-label': `Version of ${pkg.name}`,
    disabled: !enabled,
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

function renderPackages() {
  const combo = state.combo;
  const rows = [];
  for (const pkg of combo.packages) {
    rows.push(packageRow(pkg, true, true, null));
  }
  for (const extra of combo.extras) {
    for (const pkg of extra.packages) {
      const on = state.config.extras.includes(extra.id);
      rows.push(packageRow(pkg, on, false, extra));
    }
  }
  $('packages').replaceChildren(...rows);
}

function packageRow(pkg, on, required, extra) {
  const info = state.versions[pkg.name];
  const current = state.config.packages[pkg.name] || pkg.fallbackVersion;
  const outdated = info && info.live && current !== info.latest;
  return el('div', { class: `package ${on ? '' : 'off'}` },
      switchControl(on, required, `Install ${pkg.name}`, () => toggleExtra(extra.id)),
      el('div', {},
          el('div', { class: 'package-name' }, pkg.name,
              required ? el('span', { class: 'badge' }, 'required') : el('span', { class: 'badge' }, extra.label),
              on && outdated ? el('span', { class: 'badge warn', title: `Latest is ${info.latest}` }, 'not latest') : null),
          el('div', { class: 'package-desc' }, pkg.description)),
      versionSelect(pkg, on));
}

function renderFeatures() {
  const features = state.combo.extras.filter(e => !e.packages.length);
  $('features').replaceChildren(...features.map(extra => el('label', { class: 'toggle' },
      switchControl(state.config.extras.includes(extra.id), false, extra.label, () => toggleExtra(extra.id)),
      el('span', {}, el('strong', {}, extra.label), el('small', {}, extra.description)))));
}

function renderBrowsers() {
  $('browsers').replaceChildren(...state.combo.browsers.map(browser => el('label', { class: 'chip' },
      el('input', {
        type: 'checkbox',
        checked: state.config.browsers.includes(browser),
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

function renderForm() {
  renderLanguages();
  if (document.activeElement !== $('project-name'))
    $('project-name').value = state.config.projectName;
  renderPackages();
  renderFeatures();
  renderBrowsers();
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
  // Keep a version that was chosen, and give a newly turned-on package its latest version.
  const packages = {};
  for (const pkg of [...state.combo.packages, ...state.combo.extras.filter(e => extras.has(e.id)).flatMap(e => e.packages)])
    packages[pkg.name] = state.config.packages[pkg.name] || state.versions[pkg.name]?.latest || pkg.fallbackVersion;
  state.config.packages = packages;
  refresh();
}

async function loadVersions(combo) {
  const packages = [...combo.packages, ...combo.extras.flatMap(e => e.packages)];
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

function selectCombo(id, config) {
  const combo = state.catalog.combos.find(c => c.id === id);
  const projectName = state.config ? state.config.projectName : 'my-tests';
  state.combo = combo;
  state.config = config ? structuredClone(config) : { ...structuredClone(state.catalog.defaults[id]), projectName };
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
    selectCombo(combo.id, result.config);
    showBanner(`Loaded ${file.name}. Versions and features now follow that config.`, 'info');
  } catch (error) {
    showBanner(error.message);
  }
}

function exportConfig() {
  const json = JSON.stringify(state.config, null, 2) + '\n';
  download('qa-standard.json', new Blob([json], { type: 'application/json' }));
  setStatus('Saved qa-standard.json. Share it so your team starts from the same setup.', 'ok');
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['zip-button', 'create-button', 'install-button', 'import-button'])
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
  try {
    const { projectDir } = await (await api('/api/create', { config: state.config, parentDir: $('parent-dir').value })).json();
    state.projectDir = projectDir;
    output.textContent = `Created ${projectDir}\n`;
    setStatus(`Created ${projectDir}`, 'ok');
    if (!install) {
      selectTab('commands');
      return;
    }
    selectTab('output');
    setStatus('Installing... this can take a few minutes.');
    const response = await api('/api/run', { config: state.config, projectDir, runTests: $('run-tests').checked });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let all = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done)
        break;
      all += value;
      output.textContent += value;
      output.parentElement.scrollTop = output.parentElement.scrollHeight;
    }
    if (all.includes('[qa-initializr] success'))
      setStatus(`Ready: ${projectDir}`, 'ok');
    else
      setStatus('A setup command failed. See the output.', 'error');
  } catch (error) {
    showBanner(error.message);
    setStatus('');
  } finally {
    setBusy(false);
  }
}

async function start() {
  try {
    state.catalog = await (await api('/api/catalog')).json();
  } catch (error) {
    showBanner(`${error.message}\nOpen the address that the tool printed in the terminal.`);
    return;
  }
  const frameworkLabel = state.catalog.framework === 'playwright' ? 'Playwright' : 'Selenium';
  document.title = state.catalog.tool.name;
  $('tool-name').textContent = state.catalog.tool.name;
  $('tool-subtitle').textContent = `Set up a ${frameworkLabel} test project · v${state.catalog.tool.version}`;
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

  selectCombo(state.catalog.combos[0].id);
}

start();
