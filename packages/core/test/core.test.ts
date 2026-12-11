import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { allPackages, combos } from '../src/catalog.ts';
import { defaultConfig, validateConfig } from '../src/config.ts';
import { buildPlan } from '../src/plan.ts';
import { ProjectError, writeProject } from '../src/project.ts';
import { startServer } from '../src/server.ts';
import { compareVersions, stableVersions } from '../src/versions.ts';
import { crc32, createZip } from '../src/zip.ts';

const uiDir = path.join(import.meta.dirname, '../ui');

describe('config', () => {
  for (const combo of combos) {
    it(`default config for ${combo.id} is valid and survives export and import`, () => {
      const config = defaultConfig(combo);
      const exported = JSON.parse(JSON.stringify(config));
      const result = validateConfig(exported, combo.framework);
      assert.deepEqual(result.errors, []);
      assert.deepEqual(result.config, config);
    });
  }

  it('rejects a config for the other framework', () => {
    const config = defaultConfig(combos.find(c => c.id === 'selenium-java')!);
    const result = validateConfig(config, 'playwright');
    assert.match(result.errors.join('\n'), /for selenium/);
  });

  it('rejects an unsupported schema version', () => {
    const config = { ...defaultConfig(combos[0]), schemaVersion: 2 };
    assert.match(validateConfig(config).errors.join('\n'), /schemaVersion/);
  });

  it('rejects unsafe project names', () => {
    for (const projectName of ['', '../x', 'a/b', 'a b', '.hidden', 'x'.repeat(101)]) {
      const config = { ...defaultConfig(combos[0]), projectName };
      assert.match(validateConfig(config).errors.join('\n'), /projectName/, projectName);
    }
  });

  it('rejects versions that could break the generated files', () => {
    const combo = combos.find(c => c.id === 'selenium-java')!;
    const config = defaultConfig(combo);
    config.packages['org.seleniumhq.selenium:selenium-java'] = '4.0</version><x>';
    assert.match(validateConfig(config).errors.join('\n'), /not a valid version/);
  });

  it('rejects unknown packages, extras and browsers', () => {
    const config = defaultConfig(combos[0]);
    const errors = validateConfig({ ...config, packages: { ...config.packages, 'left-pad': '1.0.0' }, extras: ['nope'], browsers: ['netscape'] }).errors.join('\n');
    assert.match(errors, /Unknown package "left-pad"/);
    assert.match(errors, /Unknown extra "nope"/);
    assert.match(errors, /Unknown browser "netscape"/);
  });

  it('fills in missing package versions and drops packages of extras that are off', () => {
    const combo = combos.find(c => c.id === 'playwright-python')!;
    const result = validateConfig({ ...defaultConfig(combo), packages: { 'pytest': '8.0.0', 'pytest-xdist': '3.0.0' }, extras: [] });
    assert.deepEqual(result.errors, []);
    assert.equal(result.config!.packages['pytest'], '8.0.0');
    assert.ok(result.config!.packages['playwright']);
    assert.equal(result.config!.packages['pytest-xdist'], undefined);
  });
});

describe('plan', () => {
  for (const combo of combos) {
    it(`${combo.id}: every option combination gives a clean file list`, () => {
      // Try with no extras, the defaults, and all extras, and with every browser.
      const extraSets = [[], defaultConfig(combo).extras, combo.extras.map(e => e.id)];
      for (const extras of extraSets) {
        const result = validateConfig({ ...defaultConfig(combo), extras, browsers: combo.browsers });
        assert.deepEqual(result.errors, []);
        const plan = buildPlan(result.config!, combo, 'posix');
        const paths = plan.files.map(f => f.path);
        assert.equal(new Set(paths).size, paths.length, 'no duplicate files');
        for (const p of paths)
          assert.ok(!p.startsWith('/') && !p.includes('..') && !p.includes('\\'), p);
        assert.ok(paths.includes('README.md'));
        assert.ok(paths.includes('demo-site/login.html'));
        assert.ok(paths.some(p => p.startsWith('pages/') || p.includes('/pages/')), 'has page objects');
        assert.equal(paths.includes('.github/workflows/tests.yml'), extras.includes('github-actions'));
        assert.equal(paths.includes('azure-pipelines.yml'), extras.includes('azure-pipelines'));
        for (const file of plan.files)
          assert.ok(!file.content.includes('undefined'), `${file.path} has "undefined" in it`);
      }
    });
  }

  it('pins every chosen version in the package file', () => {
    for (const combo of combos) {
      const config = defaultConfig(combo);
      for (const pkg of allPackages(combo)) {
        if (config.packages[pkg.name])
          config.packages[pkg.name] = '9.8.7';
      }
      const plan = buildPlan(config, combo, 'posix');
      const all = plan.files.map(f => f.content).join('\n');
      const count = all.split('9.8.7').length - 1;
      assert.ok(count >= Object.keys(config.packages).length, combo.id);
    }
  });

  it('uses the virtual environment Python on each platform', () => {
    const combo = combos.find(c => c.id === 'selenium-python')!;
    assert.equal(buildPlan(defaultConfig(combo), combo, 'win32').testCommand.command, '.venv\\Scripts\\python.exe');
    assert.equal(buildPlan(defaultConfig(combo), combo, 'posix').testCommand.command, '.venv/bin/python');
  });

  it('installs only the chosen Playwright browsers', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const config = { ...defaultConfig(combo), browsers: ['firefox', 'webkit'] };
    const plan = buildPlan(config, combo, 'posix');
    assert.deepEqual(plan.setupCommands[1].args, ['playwright', 'install', 'firefox', 'webkit']);
    const playwrightConfig = plan.files.find(f => f.path === 'playwright.config.ts')!.content;
    assert.match(playwrightConfig, /name: 'firefox'/);
    assert.doesNotMatch(playwrightConfig, /name: 'chromium'/);
  });
});

describe('versions', () => {
  it('compares release numbers', () => {
    assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
    assert.ok(compareVersions('2.0', '2.0.0') === 0);
    assert.ok(compareVersions('16.7', '16.10') < 0);
  });

  it('keeps stable versions, newest first', () => {
    assert.deepEqual(stableVersions('npm', ['1.0.0', '1.2.0-beta.1', '1.1.0', '1.1.0']), ['1.1.0', '1.0.0']);
    assert.deepEqual(stableVersions('pypi', ['9.0.0', '9.1.0rc1', '8.4.2', '9.1.0.dev3', '9.0.1b2']), ['9.0.0', '8.4.2']);
    assert.deepEqual(stableVersions('maven', ['6.1.3', '6.2.0-M1', '6.0.0-RC2', '5.13.4', '4.0.0-beta-5']), ['6.1.3', '5.13.4']);
  });
});

describe('zip', () => {
  it('computes CRC-32', () => {
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  });

  it('writes entries that can be read back', () => {
    const zip = createZip([{ path: 'a/b.txt', content: 'hello' }, { path: 'c.txt', content: 'é' }]);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    assert.equal(zip.readUInt16LE(end + 10), 2);
    const nameLength = zip.readUInt16LE(26);
    const size = zip.readUInt32LE(18);
    assert.equal(zip.subarray(30, 30 + nameLength).toString(), 'a/b.txt');
    assert.equal(inflateRawSync(zip.subarray(30 + nameLength, 30 + nameLength + size)).toString(), 'hello');
  });
});

describe('writeProject', () => {
  it('writes the files and refuses a folder that is not empty', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-init-'));
    try {
      const combo = combos[0];
      const plan = buildPlan(defaultConfig(combo), combo);
      const dir = writeProject(plan, parent, 'demo');
      assert.ok(fs.existsSync(path.join(dir, 'pages/LoginPage.ts')));
      assert.throws(() => writeProject(plan, parent, 'demo'), ProjectError);
      assert.throws(() => writeProject(plan, path.join(parent, 'missing'), 'demo'), ProjectError);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

function request(url: string, options: { method?: string, headers?: Record<string, string>, body?: unknown } = {}) {
  return new Promise<{ status: number, body: string }>((resolve, reject) => {
    const req = http.request(url, { method: options.method ?? 'GET', headers: options.headers }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

describe('server', () => {
  it('needs the token and the right host, and serves the plan', async () => {
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const token = url.searchParams.get('token')!;
      const base = `${url.origin}`;

      assert.equal((await request(`${base}/`)).status, 200);
      assert.equal((await request(`${base}/../package.json`)).status, 404);
      assert.equal((await request(`${base}/api/catalog`)).status, 403);
      assert.equal((await request(`${base}/api/catalog`, { headers: { 'x-qa-token': 'x'.repeat(48) } })).status, 403);
      assert.equal((await request(`${base}/api/catalog`, { headers: { 'x-qa-token': token, 'host': 'evil.example:80' } })).status, 403);

      const catalog = await request(`${base}/api/catalog`, { headers: { 'x-qa-token': token } });
      assert.equal(catalog.status, 200);
      const { combos: served, defaults } = JSON.parse(catalog.body);
      assert.ok(served.every((c: { framework: string }) => c.framework === 'playwright'));

      const plan = await request(`${base}/api/plan`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: defaults['playwright-typescript'] } });
      assert.equal(plan.status, 200);
      assert.ok(JSON.parse(plan.body).files.length > 5);

      const bad = await request(`${base}/api/plan`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: { ...defaults['playwright-typescript'], projectName: '../x' } } });
      assert.equal(bad.status, 400);

      const run = await request(`${base}/api/run`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: defaults['playwright-typescript'], projectDir: os.tmpdir() } });
      assert.equal(run.status, 400, 'only runs commands in a project it created');
    } finally {
      await server.close();
    }
  });
});
