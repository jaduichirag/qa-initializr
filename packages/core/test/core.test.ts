import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { allPackages, combos } from '../src/catalog.ts';
import { checkProject, installHint, updateProject } from '../src/check.ts';
import { checkAgainstStandard, defaultConfig, validateConfig } from '../src/config.ts';
import { buildPlan, hasTests } from '../src/plan.ts';
import { blockedBrowserFiles, failedBrowserFolders, failureHint, ProjectError, writeProject } from '../src/project.ts';
import { startServer, loadToken } from '../src/server.ts';
import { versionFromSpec } from '../src/manifest.ts';
import { buildSchema } from '../src/schema.ts';
import { onPath, scanProject } from '../src/scan.ts';
import { compareVersions, isValidRange, satisfies, stableVersions } from '../src/versions.ts';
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
      for (const samples of [true, false])
      for (const extras of extraSets) {
        const result = validateConfig({ ...defaultConfig(combo), samples, extras, browsers: combo.browsers });
        assert.deepEqual(result.errors, []);
        const plan = buildPlan(result.config!, combo, 'posix');
        const paths = plan.files.map(f => f.path);
        assert.equal(new Set(paths).size, paths.length, 'no duplicate files');
        for (const p of paths)
          assert.ok(!p.startsWith('/') && !p.includes('..') && !p.includes('\\'), p);
        assert.ok(paths.includes('README.md'));
        assert.equal(paths.includes('demo-site/login.html'), samples);
        assert.equal(paths.some(p => /login/i.test(p)), samples, 'sample files only with samples');
        assert.ok(paths.some(p => /(^|\/)pages\//i.test(p)), 'has page objects');
        if (!samples) {
          for (const file of plan.files)
            assert.ok(!/demo-site|LoginPage|login_page/.test(file.content), `${file.path} still mentions the samples`);
        }
        assert.equal(paths.includes('.github/workflows/tests.yml'), extras.includes('github-actions'));
        assert.equal(paths.includes('azure-pipelines.yml'), extras.includes('azure-pipelines'));
        for (const file of plan.files) {
          assert.ok(!file.content.includes('[object Object]'), `${file.path} has "[object Object]" in it`);
          if (!/\.(ts|js|cjs)$/.test(file.path))
            assert.ok(!file.content.includes('undefined'), `${file.path} has "undefined" in it`);
        }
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

describe('version ranges', () => {
  const cases: Array<[string, string, boolean]> = [
    ['1.66.0', '^1.60.0', true],
    ['2.0.0', '^1.60.0', false],
    ['1.59.9', '^1.60.0', false],
    ['0.10.5', '^0.10.0', true],
    ['0.11.0', '^0.10.0', false],
    ['4.55.3', '~4.55.0', true],
    ['4.56.0', '~4.55.0', false],
    ['1.65.2', '>=1.60.0 <2.0.0', true],
    ['1.65.2', '>= 1.60.0 < 1.65.0', false],
    ['3.2.0', '3.x', true],
    ['4.0.0', '3.x', false],
    ['4.54.0', '4.54.0 || 4.55.0', true],
    ['4.53.0', '4.54.0 || 4.55.0', false],
    ['16.7', '16.7', true],
    ['9.9.9', '*', true],
  ];
  for (const [version, range, expected] of cases) {
    it(`${version} ${expected ? 'is' : 'is not'} in "${range}"`, () => {
      assert.equal(satisfies(version, range), expected);
    });
  }

  it('rejects ranges it cannot read', () => {
    for (const range of ['', 'latest', '^^1', '>=', '1.2 ||', '1.x.3x', '>1.x'])
      assert.equal(isValidRange(range), false, range);
  });
});

describe('team standard', () => {
  const combo = combos.find(c => c.id === 'playwright-typescript')!;
  const withStandard = (standard: unknown) => ({ ...defaultConfig(combo), standard });

  it('keeps a valid standard through export and import', () => {
    const input = withStandard({ name: 'ACME', locked: ['browsers', 'packages'], versionRanges: { '@playwright/test': '^1.60.0' } });
    const result = validateConfig(JSON.parse(JSON.stringify(input)));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.config!.standard, { name: 'ACME', locked: ['packages', 'browsers'], versionRanges: { '@playwright/test': '^1.60.0' } });
  });

  it('rejects a version outside the allowed range', () => {
    const input = withStandard({ name: '', locked: [], versionRanges: { '@playwright/test': '^2.0.0' } });
    assert.match(validateConfig(input).errors.join('\n'), /outside the range "\^2.0.0"/);
  });

  it('rejects bad locks, unknown packages and unreadable ranges', () => {
    const errors = validateConfig(withStandard({ name: 'x', locked: ['projectName'], versionRanges: { 'left-pad': '^1', 'typescript': 'newest' } })).errors.join('\n');
    assert.match(errors, /locked has "projectName"/);
    assert.match(errors, /unknown package "left-pad"/);
    assert.match(errors, /not a valid version range/);
  });

  it('enforces what a preset locks', () => {
    const preset = validateConfig(withStandard({ name: 'ACME', locked: ['language', 'packages', 'extras', 'browsers'], versionRanges: {} })).config!;
    assert.deepEqual(checkAgainstStandard(preset, preset), []);
    assert.deepEqual(checkAgainstStandard(preset, { ...preset, projectName: 'other-name' }), [], 'the project name is never locked');

    const changed = structuredClone(preset);
    changed.packages['@playwright/test'] = '1.50.0';
    changed.browsers = ['firefox'];
    changed.extras = [];
    const errors = checkAgainstStandard(preset, changed).join('\n');
    assert.match(errors, /locks @playwright\/test/);
    assert.match(errors, /locks the browsers/);
    assert.match(errors, /locks the features/);

    const removed = { ...preset, standard: undefined };
    assert.match(checkAgainstStandard(preset, removed).join('\n'), /cannot be removed/);
  });
});

describe('schema', () => {
  it('schema/qa-standard.schema.json is up to date (run npm run schema)', () => {
    const file = path.join(import.meta.dirname, '../../../schema/qa-standard.schema.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(buildSchema())));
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
      const plan = buildPlan({ ...defaultConfig(combo), samples: true }, combo);
      const dir = writeProject(plan, parent, 'demo');
      assert.ok(fs.existsSync(path.join(dir, 'pages/LoginPage.ts')));
      assert.throws(() => writeProject(plan, parent, 'demo'), ProjectError);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

function request(url: string, options: { method?: string, headers?: Record<string, string>, body?: unknown } = {}) {
  return new Promise<{ status: number, body: string, headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(url, { method: options.method ?? 'GET', headers: options.headers }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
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
      const frameworks = served.map((c: { framework: string }) => c.framework);
      assert.equal(frameworks[0], 'playwright', 'the tool\'s own framework comes first');
      assert.ok(frameworks.includes('selenium'), 'the page can switch to the other framework');
      assert.equal(served.length, combos.length);
      const selenium = await request(`${base}/api/plan`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: defaults['selenium-ruby'] } });
      assert.equal(selenium.status, 200);

      const plan = await request(`${base}/api/plan`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: defaults['playwright-typescript'] } });
      assert.equal(plan.status, 200);
      assert.ok(JSON.parse(plan.body).files.length > 5);

      const bad = await request(`${base}/api/plan`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: { ...defaults['playwright-typescript'], projectName: '../x' } } });
      assert.equal(bad.status, 400);

      const ranged = await request(`${base}/api/versions?combo=playwright-typescript&package=%40playwright%2Ftest&range=${encodeURIComponent('<0.0.1')}`, { headers: { 'x-qa-token': token } });
      assert.equal(ranged.status, 200);
      assert.deepEqual(JSON.parse(ranged.body).versions, [], 'filters versions by range');

      const run = await request(`${base}/api/run`, { method: 'POST', headers: { 'x-qa-token': token }, body: { config: defaults['playwright-typescript'], projectDir: os.tmpdir() } });
      assert.equal(run.status, 400, 'only runs commands in a project it created');
    } finally {
      await server.close();
    }
  });
});

describe('server with a preset', () => {
  it('offers only the preset language and rejects configs that break its locks', async () => {
    const combo = combos.find(c => c.id === 'selenium-python')!;
    const preset = validateConfig({ ...defaultConfig(combo), standard: { name: 'ACME', locked: ['browsers'], versionRanges: {} } }).config!;
    const server = await startServer({ framework: 'selenium', uiDir, port: 0, toolName: 'test', toolVersion: '0', preset });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const catalog = JSON.parse((await request(`${url.origin}/api/catalog`, { headers })).body);
      assert.deepEqual(catalog.combos.map((c: { id: string }) => c.id), ['selenium-python']);
      assert.deepEqual(catalog.preset, preset);

      const ok = await request(`${url.origin}/api/plan`, { method: 'POST', headers, body: { config: preset } });
      assert.equal(ok.status, 200);
      const broken = await request(`${url.origin}/api/plan`, { method: 'POST', headers, body: { config: { ...preset, browsers: ['firefox'] } } });
      assert.equal(broken.status, 400);
      assert.match(JSON.parse(broken.body).error, /locks the browsers/);
    } finally {
      await server.close();
    }
  });
});

describe('check and update existing projects', () => {
  function withProject(combo: (typeof combos)[number], config: ReturnType<typeof defaultConfig>, body: (dir: string) => void) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-check-'));
    try {
      body(writeProject(buildPlan(config, combo), parent, 'p'));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  }

  for (const combo of combos) {
    it(`${combo.id}: a new project passes, and --update fixes a locked version`, () => {
      const config = defaultConfig(combo);
      withProject(combo, config, dir => {
        assert.deepEqual(checkProject(config, combo, dir).findings, [], 'a new project matches its own config');

        // A standard that wants another version of the main package.
        const main = combo.packages[0].name;
        const standard = structuredClone(config);
        standard.packages[main] = '1.2.3';
        standard.standard = { name: 'test', locked: ['packages'], versionRanges: {} };
        const before = checkProject(standard, combo, dir).findings;
        assert.equal(before.length, 1);
        assert.equal(before[0].level, 'error');
        assert.match(before[0].message, /locks it to 1\.2\.3/);

        const dry = updateProject(standard, combo, dir, true);
        assert.equal(dry.changes.length, 1);
        assert.equal(checkProject(standard, combo, dir).findings.length, 1, 'a dry run writes nothing');

        const result = updateProject(standard, combo, dir);
        assert.deepEqual(result.manual, []);
        assert.match(result.changes[0], /-> 1\.2\.3$/);
        assert.deepEqual(checkProject(standard, combo, dir).findings, [], 'fixed after --update');
      });
    });
  }

  it('reports a version outside the allowed range', () => {
    const combo = combos.find(c => c.id === 'selenium-java')!;
    const config = defaultConfig(combo);
    withProject(combo, config, dir => {
      const standard = { ...config, standard: { name: 'ACME', locked: [], versionRanges: { 'org.seleniumhq.selenium:selenium-java': '>=5.0.0' } } };
      const findings = checkProject(standard, combo, dir).findings;
      assert.match(findings[0].message, /outside the allowed range ">=5\.0\.0"/);
    });
  });

  it('adds missing packages, except in Maven', () => {
    for (const id of ['selenium-python', 'playwright-csharp', 'selenium-ruby', 'playwright-typescript']) {
      const combo = combos.find(c => c.id === id)!;
      const config = defaultConfig(combo);
      withProject(combo, validateConfig({ ...config, extras: [] }).config!, dir => {
        const standard = { ...config, standard: { name: 'ACME', locked: ['extras' as const], versionRanges: {} } };
        assert.ok(checkProject(standard, combo, dir).findings.some(f => /is missing/.test(f.message)), id);
        const result = updateProject(standard, combo, dir);
        assert.deepEqual(result.manual, [], id);
        assert.deepEqual(checkProject(standard, combo, dir).findings, [], id);
      });
    }
    const maven = combos.find(c => c.id === 'playwright-java')!;
    const config = defaultConfig(maven);
    withProject(maven, validateConfig({ ...config, extras: [] }).config!, dir => {
      const standard = { ...config, standard: { name: 'ACME', locked: ['extras' as const], versionRanges: {} } };
      assert.match(updateProject(standard, maven, dir).manual.join('\n'), /Add io\.github\.cdimascio:dotenv-java/);
    });
  });

  it('asks to remove packages of features that the standard turns off', () => {
    const combo = combos.find(c => c.id === 'playwright-python')!;
    const config = defaultConfig(combo);
    withProject(combo, validateConfig({ ...config, extras: [...config.extras, 'allure'] }).config!, dir => {
      const standard = { ...config, standard: { name: 'ACME', locked: ['extras' as const], versionRanges: {} } };
      const findings = checkProject(standard, combo, dir).findings;
      assert.match(findings.map(f => f.message).join('\n'), /allure-pytest is not part of the standard/);
      assert.match(updateProject(standard, combo, dir).manual.join('\n'), /allure-pytest/);
    });
  });

  it('reads the installed version from package-lock.json and warns about unpinned versions', () => {
    const combo = combos.find(c => c.id === 'playwright-javascript')!;
    const config = defaultConfig(combo);
    withProject(combo, config, dir => {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      pkg.devDependencies['@playwright/test'] = '^1.50.0';
      pkg.devDependencies['dotenv'] = 'latest';
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
      fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/@playwright/test': { version: '1.51.1' } } }));
      const standard = { ...config, standard: { name: 'ACME', locked: [], versionRanges: { '@playwright/test': '^1.60.0' } } };
      const messages = checkProject(standard, combo, dir).findings.map(f => `${f.level}: ${f.message}`).join('\n');
      assert.match(messages, /error: @playwright\/test 1\.51\.1 is outside/);
      assert.doesNotMatch(messages, /dotenv/, 'no range and no lock for dotenv, so nothing to report');
    });
  });

  it('says when the project is not in the expected language', () => {
    const combo = combos.find(c => c.id === 'selenium-ruby')!;
    const result = checkProject(defaultConfig(combo), combo, os.tmpdir());
    assert.equal(result.found, false);
    assert.match(result.findings[0].message, /No Gemfile/);
  });

  it('takes versions out of specs', () => {
    assert.equal(versionFromSpec('^1.60.0'), '1.60.0');
    assert.equal(versionFromSpec('==9.2.0'), '9.2.0');
    assert.equal(versionFromSpec('~> 3.13'), '3.13');
    assert.equal(versionFromSpec('[4.6.1]'), '4.6.1');
    assert.equal(versionFromSpec('1.0.0-beta.2'), '1.0.0-beta.2');
    assert.equal(versionFromSpec('>=1.0 <2'), null);
    assert.equal(versionFromSpec('latest'), null);
    assert.equal(versionFromSpec('4.*'), null);
  });
});

describe('install hint after an update', () => {
  it('reinstalls the browsers for Playwright in Node.js and Python only', () => {
    const hint = (id: string) => {
      const combo = combos.find(c => c.id === id)!;
      return installHint(combo, { ...defaultConfig(combo), browsers: combo.id.startsWith('playwright') ? ['chromium', 'webkit'] : ['chrome'] });
    };
    assert.equal(hint('playwright-typescript'), 'npm install && npx playwright install chromium webkit');
    assert.equal(hint('playwright-python'), 'python -m pip install -r requirements.txt && python -m playwright install chromium webkit');
    assert.equal(hint('playwright-java'), 'mvn -B test-compile');
    assert.equal(hint('selenium-javascript'), 'npm install');
  });
});

describe('design patterns', () => {
  const ts = combos.find(c => c.id === 'playwright-typescript')!;
  const withPattern = (combo: typeof ts, pattern: string, extra: object = {}) =>
    validateConfig({ ...defaultConfig(combo), samples: true, packages: {}, pattern, ...extra });
  const paths = (pattern: string, combo = ts) => buildPlan(withPattern(combo, pattern).config!, combo).files.map(f => f.path);

  it('uses page objects when a config has no pattern', () => {
    const { pattern, ...old } = defaultConfig(ts);
    const result = validateConfig(old);
    assert.deepEqual(result.errors, []);
    assert.equal(result.config!.pattern, 'pom');
  });

  it('rejects unknown patterns', () => {
    assert.match(withPattern(ts, 'screenplay').errors.join(), /not available/);
  });

  it('offers all five patterns for every language, with their packages', () => {
    const bddPackage: Record<string, string> = {
      'playwright-typescript': 'playwright-bdd', 'playwright-javascript': 'playwright-bdd', 'playwright-python': 'pytest-bdd', 'selenium-python': 'pytest-bdd',
      'playwright-java': 'io.cucumber:cucumber-java', 'selenium-java': 'io.cucumber:cucumber-java', 'playwright-csharp': 'Reqnroll.NUnit', 'selenium-csharp': 'Reqnroll.NUnit',
      'selenium-javascript': '@cucumber/cucumber', 'selenium-typescript': '@cucumber/cucumber', 'selenium-ruby': 'cucumber',
    };
    for (const combo of combos) {
      assert.deepEqual(combo.patterns.map(p => p.id), ['pom', 'data-driven', 'keyword-driven', 'hybrid', 'bdd'], combo.id);
      const bdd = withPattern(combo, 'bdd');
      assert.deepEqual(bdd.errors, [], combo.id);
      assert.ok(bdd.config!.packages[bddPackage[combo.id]], `${combo.id} BDD package`);
    }
    const java = combos.find(c => c.id === 'selenium-java')!;
    assert.ok(withPattern(java, 'data-driven').config!.packages['com.fasterxml.jackson.core:jackson-databind']);
    assert.equal(withPattern(java, 'pom').config!.packages['com.fasterxml.jackson.core:jackson-databind'], undefined);
  });

  it('writes the files of each pattern in every language, and BDD runs with Cucumber', () => {
    const marker: Record<string, RegExp> = {
      'data-driven': /^test-data\/login\.json$/, 'keyword-driven': /^object-repository\/locators\.json$/,
      hybrid: /^test-data\/users\.json$/, bdd: /^features\/login\.feature$/,
    };
    for (const combo of combos) {
      for (const pattern of ['data-driven', 'keyword-driven', 'hybrid', 'bdd']) {
        const config = withPattern(combo, pattern).config!;
        const plan = buildPlan(config, combo, 'posix');
        const paths = plan.files.map(f => f.path);
        assert.ok(paths.some(p => marker[pattern].test(p)), `${combo.id} ${pattern}: ${paths.join(', ')}`);
        // The page objects stay; the POM login test is replaced by the pattern's tests.
        // Playwright TypeScript and JavaScript keyword-driven projects have no page objects.
        if (!(pattern === 'keyword-driven' && ['playwright-typescript', 'playwright-javascript'].includes(combo.id)))
          assert.ok(paths.some(p => /pages?\/(login_page|LoginPage|login)\.\w+$/i.test(p)), `${combo.id} ${pattern} keeps page objects`);
        assert.ok(!paths.some(p => /(^|\/)(test_login\.py|LoginTest\.java|LoginTests\.cs|login_spec\.rb|login\.spec\.[jt]s)$/.test(p)), `${combo.id} ${pattern} drops the POM test`);
        assert.match(plan.files.find(f => f.path === 'README.md')!.content, /## (Data-driven|Keyword-driven|Hybrid|BDD)/, `${combo.id} ${pattern} README`);
      }
    }
    const ruby = combos.find(c => c.id === 'selenium-ruby')!;
    assert.deepEqual(buildPlan(withPattern(ruby, 'bdd').config!, ruby, 'posix').testCommand.args, ['exec', 'cucumber']);
    const node = combos.find(c => c.id === 'selenium-typescript')!;
    assert.match(buildPlan(withPattern(node, 'bdd').config!, node, 'posix').files.find(f => f.path === 'package.json')!.content, /"test": "cucumber-js"/);
    const cs = combos.find(c => c.id === 'playwright-csharp')!;
    assert.match(buildPlan(withPattern(cs, 'keyword-driven').config!, cs, 'posix').files.find(f => f.path.endsWith('.csproj'))!.content,
      /<None Include="test-cases\/\*\*" CopyToOutputDirectory="PreserveNewest" \/>/);
  });

  it('adds the packages that a pattern needs', () => {
    assert.ok(withPattern(ts, 'data-driven').config!.packages['csv-parse']);
    assert.ok(withPattern(ts, 'bdd').config!.packages['playwright-bdd']);
    assert.equal(withPattern(ts, 'pom').config!.packages['csv-parse'], undefined);
  });

  it('creates the folders of each pattern', () => {
    assert.ok(paths('pom').includes('pages/LoginPage.ts'));
    assert.ok(paths('data-driven').includes('test-data/login.csv'));
    assert.ok(paths('data-driven').includes('utils/dataReader.ts'));
    const keyword = paths('keyword-driven');
    assert.ok(keyword.includes('object-repository/locators.json'));
    assert.ok(keyword.includes('keywords/actions.ts'));
    assert.ok(keyword.some(p => p.startsWith('test-cases/')));
    assert.ok(!keyword.some(p => p.startsWith('pages/')));
    const hybrid = paths('hybrid');
    for (const p of ['pages/LoginPage.ts', 'keywords/businessKeywords.ts', 'test-data/users.json', 'test-cases/login.csv'])
      assert.ok(hybrid.includes(p), p);
    const bdd = paths('bdd');
    assert.ok(bdd.includes('features/login.feature'));
    assert.ok(bdd.includes('steps/login.steps.ts'));
  });

  it('runs bddgen before the tests in BDD projects', () => {
    const files = buildPlan(withPattern(ts, 'bdd').config!, ts).files;
    const pkg = JSON.parse(files.find(f => f.path === 'package.json')!.content);
    assert.equal(pkg.scripts.test, 'bddgen && playwright test');
    assert.match(files.find(f => f.path === 'playwright.config.ts')!.content, /defineBddConfig/);
    assert.match(files.find(f => f.path === 'README.md')!.content, /features\/\n/);
  });

  it('can lock the pattern in a team standard', () => {
    const preset = withPattern(ts, 'bdd', { standard: { name: 'Team', locked: ['pattern'], versionRanges: {} } }).config!;
    assert.deepEqual(checkAgainstStandard(preset, { ...preset, pattern: 'bdd' }), []);
    assert.match(checkAgainstStandard(preset, { ...preset, pattern: 'pom' }).join(), /design pattern/);
  });
});

describe('project folder', () => {
  it('creates a parent folder that does not exist yet', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const plan = buildPlan(defaultConfig(combo), combo);
    const parent = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')), 'new', 'folder');
    const dir = writeProject(plan, parent, 'my-tests');
    assert.ok(fs.existsSync(path.join(dir, 'package.json')));
  });

  it('refuses a parent path that is a file', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')), 'a-file');
    fs.writeFileSync(file, '');
    assert.throws(() => writeProject(buildPlan(defaultConfig(combo), combo), file, 'x'), /is a file/);
  });
});

describe('samples', () => {
  it('has tests to run with samples or with test cases of its own', () => {
    const config = defaultConfig(combos[0], 'p');
    assert.equal(hasTests({ ...config, samples: true }), true);
    assert.equal(hasTests({ ...config, samples: false }), false);
    assert.equal(hasTests({ ...config, samples: false, testCases: [{ title: 'T', steps: [{ action: 'open', value: '/' }] }] }), true);
  });
  it('makes an empty framework by default, and keeps samples for older configs', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    assert.equal(defaultConfig(combo).samples, false);
    const { samples, ...old } = defaultConfig(combo);
    assert.equal(validateConfig(old).config!.samples, true);
    assert.match(validateConfig({ ...old, samples: 'yes' }).errors.join(), /samples must be true or false/);
  });

  it('keeps each pattern\'s folders in an empty framework', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const paths = (pattern: string) => buildPlan(validateConfig({ ...defaultConfig(combo), pattern }).config!, combo).files.map(f => f.path);
    assert.ok(paths('pom').includes('tests/.gitkeep'));
    assert.ok(paths('data-driven').includes('test-data/.gitkeep'));
    assert.ok(paths('keyword-driven').includes('keywords/actions.ts'));
    assert.ok(paths('hybrid').includes('keywords/businessKeywords.ts'));
    assert.ok(paths('bdd').includes('features/.gitkeep'));
  });
});

describe('import', async () => {
  const { detectProjects, detectPattern, parseGitUrl, gitEnvironment, ImportError, looksLikeUrl, localProjectDir, packageReport } = await import('../src/import.ts');

  it('reports the package file version when the lock file is out of date', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-lock-'));
    try {
      const combo = combos.find(c => c.id === 'playwright-typescript')!;
      const dir = writeProject(buildPlan({ ...defaultConfig(combo), projectName: 'p' }, combo), parent, 'p');
      const setVersions = (spec: string, locked: string) => {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        pkg.devDependencies['@playwright/test'] = spec;
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
        fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@playwright/test': { version: locked } } }));
      };
      const current = async () => (await packageReport(detectProjects(dir)[0], dir)).find(r => r.name === '@playwright/test')!.current;
      // Someone set an older version in package.json; the next install brings it back.
      setVersions('1.60.0', '1.66.0');
      assert.equal(await current(), '1.60.0');
      // Updating to 1.66.0 changes package.json, even though the lock file already says 1.66.0.
      const standard = { ...defaultConfig(combo), packages: { ...defaultConfig(combo).packages, '@playwright/test': '1.66.0' }, standard: { name: 't', locked: ['packages' as const], versionRanges: {} } };
      const update = updateProject(standard, combo, dir, true);
      assert.ok(update.changes.some(c => c.includes('@playwright/test 1.60.0 -> 1.66.0')), update.changes.join('\n'));
      // The lock file matches the range: it says what is installed.
      setVersions('^1.60.0', '1.66.0');
      assert.equal(await current(), '1.66.0');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('accepts a known host link without https://', () => {
    assert.equal(parseGitUrl('github.com/owner/repo').cloneUrl, 'https://github.com/owner/repo.git');
    assert.equal(parseGitUrl(' gitlab.com/group/repo ').repoName, 'repo');
    assert.throws(() => parseGitUrl('example.com/owner/repo'), ImportError);
  });

  it('tells links from local folders', () => {
    for (const link of ['https://github.com/o/r', 'HTTP://x', 'ssh://git@host/r', 'file:///C:/x', 'github.com/o/r', 'dev.azure.com/org/p/_git/r'])
      assert.equal(looksLikeUrl(link), true, link);
    for (const folder of ['D:\\projects\\tests', 'C:/tests', './tests', '/home/me/tests', 'tests', '"D:\\my tests"'])
      assert.equal(looksLikeUrl(folder), false, folder);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-dir-'));
    try {
      assert.equal(localProjectDir(` "${dir}" `), path.resolve(dir));
      assert.throws(() => localProjectDir('  '), ImportError);
      assert.throws(() => localProjectDir(path.join(dir, 'nope')), /does not exist/);
      fs.writeFileSync(path.join(dir, 'file.txt'), '');
      assert.throws(() => localProjectDir(path.join(dir, 'file.txt')), /is a file, not a folder/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds the framework, language and pattern of every generated project', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-detect-'));
    try {
      for (const combo of combos) {
        for (const pattern of combo.patterns.map(p => p.id)) {
          for (const samples of [true, false]) {
            const config = validateConfig({ ...defaultConfig(combo), projectName: 'p', pattern, samples, extras: ['github-actions'] }).config!;
            const dir = writeProject(buildPlan(config, combo), path.join(root, `${combo.id}-${pattern}-${samples}`), 'p');
            const [found] = detectProjects(dir);
            assert.ok(found, `${combo.id} ${pattern}: nothing found`);
            assert.equal(found.combo.id, combo.id, `${combo.id} ${pattern}`);
            assert.equal(found.config.pattern, pattern, `${combo.id} ${pattern} ${samples}`);
            assert.equal(found.config.samples, samples);
            assert.ok(found.config.extras.includes('github-actions'), `${combo.id}: CI not found`);
            for (const pkg of combo.packages)
              assert.equal(found.config.packages[pkg.name], config.packages[pkg.name], `${combo.id} ${pkg.name}`);
          }
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('finds a test project in a subfolder of a repository', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-detect-'));
    try {
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', dependencies: { express: '5.0.0' } }));
      const combo = combos.find(c => c.id === 'selenium-python')!;
      writeProject(buildPlan(defaultConfig(combo), combo), path.join(root, 'qa'), 'e2e');
      const found = detectProjects(root);
      assert.equal(found.length, 1);
      assert.equal(found[0].path, 'qa/e2e');
      assert.equal(found[0].combo.id, 'selenium-python');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('guesses patterns from folders', () => {
    assert.equal(detectPattern(['features/a.feature', 'steps/a.ts']).pattern, 'bdd');
    assert.equal(detectPattern(['src/test/resources/features/login.feature']).pattern, 'bdd');
    assert.equal(detectPattern(['pages/A.ts', 'keywords/k.ts', 'test-cases/a.csv']).pattern, 'hybrid');
    assert.equal(detectPattern(['keywords/k.ts', 'test-cases/a.csv']).pattern, 'keyword-driven');
    assert.equal(detectPattern(['testdata/users.json', 'tests/a.spec.ts']).pattern, 'data-driven');
    assert.equal(detectPattern(['pages/A.ts', 'tests/a.spec.ts']).pattern, 'pom');
  });

  it('reads GitHub, GitLab, Azure Repos and Bitbucket links', () => {
    assert.deepEqual(parseGitUrl('https://github.com/owner/repo'), { cloneUrl: 'https://github.com/owner/repo.git', provider: 'github', repoName: 'repo' });
    assert.deepEqual(parseGitUrl('https://github.com/owner/repo.git'), { cloneUrl: 'https://github.com/owner/repo.git', provider: 'github', repoName: 'repo' });
    assert.deepEqual(parseGitUrl('https://github.com/owner/repo/tree/develop/tests/e2e?x=1'),
        { cloneUrl: 'https://github.com/owner/repo.git', provider: 'github', repoName: 'repo', branch: 'develop', subdir: 'tests/e2e' });
    assert.deepEqual(parseGitUrl('https://gitlab.com/group/sub/repo/-/tree/main/qa'),
        { cloneUrl: 'https://gitlab.com/group/sub/repo.git', provider: 'gitlab', repoName: 'repo', branch: 'main', subdir: 'qa' });
    assert.deepEqual(parseGitUrl('https://org@dev.azure.com/org/My%20Project/_git/web-tests'),
        { cloneUrl: 'https://dev.azure.com/org/My%20Project/_git/web-tests', provider: 'azure-devops', repoName: 'web-tests' });
    assert.equal(parseGitUrl('https://org.visualstudio.com/Proj/_git/repo').provider, 'azure-devops');
    assert.equal(parseGitUrl('https://bitbucket.org/team/repo/src/main/').cloneUrl, 'https://bitbucket.org/team/repo.git');
  });

  it('refuses links that are not plain https', () => {
    for (const bad of ['git@github.com:o/r.git', 'ssh://github.com/o/r', 'file:///etc', 'http://github.com/o/r', 'ext::sh -c x', '--upload-pack=x', 'https://user:secret@github.com/o/r', 'https://github.com/o'])
      assert.throws(() => parseGitUrl(bad), ImportError, bad);
  });

  it('passes the token to git only through the environment', () => {
    const source = parseGitUrl('https://dev.azure.com/org/p/_git/r');
    const env = gitEnvironment(source, 'secret-pat');
    const header = Object.entries(env).find(([k, v]) => k.startsWith('GIT_CONFIG_VALUE') && v.startsWith('Authorization'))!;
    assert.equal(Buffer.from(header[1].replace('Authorization: Basic ', ''), 'base64').toString(), 'token:secret-pat');
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.ok(Object.values(env).includes('never'));
    assert.ok(!Object.values(gitEnvironment(source)).some(v => v.startsWith('Authorization')));
  });
});

describe('import endpoints', () => {
  it('refuse bad links and folders the server did not clone', async () => {
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = (pathname: string, body: object) => request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
      for (const link of ['ssh://github.com/o/r', 'file:///C:/', 'https://user:pass@github.com/o/r', '--upload-pack=x']) {
        const response = await post('/api/import', { url: link, parentDir: os.tmpdir() });
        assert.equal(response.status, 400, link);
      }
      assert.equal((await post('/api/import', { url: 'https://github.com/o/r', parentDir: os.tmpdir(), folderName: '../x' })).status, 400);
      assert.equal((await post('/api/import/run', { projectDir: os.tmpdir(), runTests: true })).status, 400);
      assert.equal((await post('/api/import/update', { projectDir: os.tmpdir() })).status, 400);
      assert.equal((await request(`${url.origin}/api/import`, { method: 'POST', body: { url: 'https://github.com/o/r' } })).status, 403);
    } finally {
      await server.close();
    }
  });

  it('open a project from a folder on this computer', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-local-'));
    const combo = combos.find(c => c.id === 'selenium-python')!;
    const config = { ...defaultConfig(combo), projectName: 'local-tests', samples: true };
    const projectDir = writeProject(buildPlan(config, combo), parent, config.projectName);
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = (pathname: string, body: object) => request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
      // The quotes that "Copy as path" adds are fine.
      const response = await post('/api/import/local', { dir: `"${parent}"` });
      assert.equal(response.status, 200);
      const result = JSON.parse(response.body);
      assert.equal(result.repoDir, path.resolve(parent));
      assert.deepEqual(result.projects.map((p: any) => [p.path, p.comboId, p.dir]), [['local-tests', 'selenium-python', projectDir]]);
      assert.equal(typeof result.projects[0].scan.tests.testCount, 'number');
      assert.equal(result.projects[0].scan.installed, false);
      // Nothing was copied.
      assert.deepEqual(fs.readdirSync(parent), ['local-tests']);

      for (const dir of ['', path.join(parent, 'missing'), path.join(projectDir, 'requirements.txt')])
        assert.equal((await post('/api/import/local', { dir })).status, 400, dir);
      assert.match(JSON.parse((await post('/api/import/local', { dir: path.join(parent, 'missing') })).body).error, /does not exist/);
      assert.equal((await request(`${url.origin}/api/import/local`, { method: 'POST', body: { dir: parent } })).status, 403);
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('runs that outlive the page', () => {
  it('refuses a second run in the same folder and lets a page attach again', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-jobs-'));
    const dir = path.join(parent, 'slow-tests');
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default {};');
    fs.writeFileSync(path.join(dir, 'tests', 'a.spec.ts'), '');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { test: 'node -e "console.log(\'started\');setTimeout(()=>console.log(\'finished\'),1500)"' },
      devDependencies: { '@playwright/test': '1.50.0' },
    }));
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = (pathname: string, body: object) => request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
      assert.equal((await post('/api/import/local', { dir })).status, 200);
      const first = post('/api/project/test', { projectDir: dir });
      // Wait until the run is listed.
      let jobs: any[] = [];
      for (let i = 0; i < 50 && !jobs.length; i++) {
        await new Promise(r => setTimeout(r, 100));
        jobs = JSON.parse((await request(`${url.origin}/api/jobs`, { headers })).body).jobs;
      }
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].done, false);
      assert.equal(jobs[0].dir, dir);
      const second = await post('/api/project/test', { projectDir: dir });
      assert.equal(second.status, 409);
      assert.match(JSON.parse(second.body).error, /still running/);
      // A page that was refreshed attaches and gets the output from the start, then the end.
      const attached = await post('/api/jobs/attach', { id: jobs[0].id });
      assert.match(attached.body, /started[\s\S]*finished[\s\S]*\[qa-initializr\] success/);
      assert.match((await first).body, /\[qa-initializr\] success/);
      const after = JSON.parse((await request(`${url.origin}/api/jobs`, { headers })).body).jobs;
      assert.equal(after[0].done, true);
      assert.equal(after[0].ok, true);
      assert.equal((await post('/api/jobs/attach', { id: 'nope' })).status, 404);
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('project home', () => {
  it('runs tests with the chosen options, reads the results and serves the report', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-home-'));
    const dir = path.join(parent, 'home-tests');
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.mkdirSync(path.join(dir, 'playwright-report', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'playwright-report', 'index.html'), '<h1>report</h1>');
    fs.writeFileSync(path.join(dir, 'playwright-report', 'data', 'shot.png'), 'png');
    fs.writeFileSync(path.join(parent, 'secret.txt'), 'secret');
    fs.writeFileSync(path.join(dir, 'playwright.config.ts'), "export default { projects: [{ name: 'chromium' }, { name: 'firefox' }] };");
    fs.writeFileSync(path.join(dir, 'tests', 'a.spec.ts'), '');
    fs.writeFileSync(path.join(dir, 'print.js'), "console.log('HEADLESS=' + process.env.HEADLESS, 'ARGS=' + process.argv.slice(2).join(' ')); console.log('  2 passed (1.0s)');");
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node print.js' }, devDependencies: { '@playwright/test': '1.50.0' } }));
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = (pathname: string, body: object) => request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
      assert.equal((await post('/api/import/local', { dir })).status, 200);

      const run = await post('/api/project/test', { projectDir: dir, browser: 'firefox', headed: true });
      assert.match(run.body, /HEADLESS=false ARGS=--project=firefox --headed/);
      const results = JSON.parse(/\[qa-initializr\] results (.+)/.exec(run.body)![1]);
      assert.equal(results.passed, 2);
      assert.equal(results.duration, '1.0s');
      // A browser name that could carry shell text is left out.
      const odd = await post('/api/project/test', { projectDir: dir, browser: 'x & calc' });
      assert.match(odd.body, /HEADLESS=undefined ARGS=\s/);

      const { report } = JSON.parse((await post('/api/project/report', { projectDir: dir })).body);
      assert.equal(report.label, 'Playwright HTML report');
      const page = await request(`${url.origin}${report.url}`);
      assert.equal(page.status, 200);
      // The report gets storage of its own before its scripts, because the sandbox has no localStorage.
      assert.match(page.body, /^<script>[\s\S]*localStorage[\s\S]*<\/script><h1>report<\/h1>$/);
      const csp = String(page.headers['content-security-policy'] ?? '');
      assert.match(csp, /^sandbox /);
      assert.doesNotMatch(csp, /allow-same-origin/);
      const base = report.url.replace(/index\.html$/, '');
      assert.equal((await request(`${url.origin}${base}data/shot.png`)).status, 200);
      for (const bad of ['..%2F..%2Fsecret.txt', '%2E%2E/%2E%2E/secret.txt', 'missing.html'])
        assert.equal((await request(`${url.origin}${base}${bad}`)).status, 404, bad);
      assert.equal((await request(`${url.origin}/report/${'0'.repeat(32)}/index.html`)).status, 404);
      assert.equal((await post('/api/project/report', { projectDir: parent })).status, 400);
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('project files and test cases', () => {
  it('lets the page edit files and add test cases only in opened projects', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-files-'));
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const config = { ...defaultConfig(combo), projectName: 'edit-tests', samples: true };
    const projectDir = writeProject(buildPlan(config, combo), parent, config.projectName);
    fs.mkdirSync(path.join(projectDir, 'node_modules/x'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'node_modules/x/index.js'), '');
    fs.writeFileSync(path.join(parent, 'secret.txt'), 'secret');
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = async (pathname: string, body: object) => {
        const response = await request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
        return { status: response.status, json: response.body.startsWith('{') ? JSON.parse(response.body) : response.body };
      };
      // Not opened yet.
      assert.equal((await post('/api/project/files', { projectDir })).status, 400);
      assert.equal((await post('/api/import/local', { dir: projectDir })).status, 200);

      const list = await post('/api/project/files', { projectDir });
      assert.equal(list.status, 200);
      const paths = list.json.files.map((f: any) => f.path);
      assert.ok(paths.includes('tests/login.spec.ts'));
      assert.ok(!paths.some((p: string) => p.startsWith('node_modules')));
      assert.equal(list.json.testCommand, 'npm test');

      const read = await post('/api/project/file', { projectDir, path: 'tests/login.spec.ts' });
      assert.match(read.json.content, /test\(/);
      assert.equal((await post('/api/project/save', { projectDir, path: 'tests/login.spec.ts', content: '// changed\n' })).status, 200);
      assert.equal(fs.readFileSync(path.join(projectDir, 'tests/login.spec.ts'), 'utf8'), '// changed\n');
      // New files only on purpose, and never over another file.
      assert.equal((await post('/api/project/save', { projectDir, path: 'tests/new.spec.ts', content: 'x' })).status, 400);
      assert.equal((await post('/api/project/save', { projectDir, path: 'tests/new.spec.ts', content: 'x', create: true })).status, 200);
      assert.equal((await post('/api/project/save', { projectDir, path: 'tests/new.spec.ts', content: 'y', create: true })).status, 400);
      // Nothing outside the project, and nothing in installed packages or .git.
      for (const bad of ['../secret.txt', '..\\secret.txt', path.join(parent, 'secret.txt'), 'C:/x.txt', 'node_modules/x/index.js', '.git/config', 'a/../../secret.txt', ''])
        assert.equal((await post('/api/project/file', { projectDir, path: bad })).status, 400, bad);
      assert.equal((await post('/api/project/save', { projectDir, path: '../secret.txt', content: 'x', create: true })).status, 400);
      assert.equal(fs.readFileSync(path.join(parent, 'secret.txt'), 'utf8'), 'secret');

      // Test cases: a dry run shows the files, then they are written next to the existing tests.
      const testCases = [{ title: 'Login', steps: [{ action: 'open', value: 'login.html' }, { action: 'click', target: 'role:button:Log in' }] }];
      const dry = await post('/api/project/testcases', { projectDir, testCases, dryRun: true });
      assert.equal(dry.status, 200);
      assert.deepEqual(dry.json.files.map((f: any) => f.path), ['tests/login-2.spec.ts']);
      assert.ok(!fs.existsSync(path.join(projectDir, 'tests/login-2.spec.ts')));
      assert.equal((await post('/api/project/testcases', { projectDir, testCases })).status, 200);
      assert.match(fs.readFileSync(path.join(projectDir, 'tests/login-2.spec.ts'), 'utf8'), /getByRole\('button', \{ name: 'Log in' \}\)/);
      assert.equal(fs.readFileSync(path.join(projectDir, 'tests/login.spec.ts'), 'utf8'), '// changed\n');
      assert.match((await post('/api/project/testcases', { projectDir, testCases: [{ title: 'x', steps: [] }] })).json.error, /at least one step/);

      // Named elements and methods are kept in the project's qa-library.json.
      assert.deepEqual((await post("/api/project/library", { projectDir })).json, { elements: [], methods: [], errors: [], layout: null });
      const elements = [{ page: 'Login page', name: 'Log in button', target: 'role:button:Log in' }];
      const methods = [{ name: 'Log in', steps: [{ action: 'click', target: 'Login page > Log in button' }] }];
      assert.equal((await post('/api/project/library/save', { projectDir, elements, methods })).status, 200);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(projectDir, 'qa-library.json'), 'utf8')).elements, elements);
      const library = (await post('/api/project/library', { projectDir })).json;
      assert.deepEqual([library.elements, library.methods.map((m: any) => m.name), library.errors], [elements, ['Log in'], []]);
      assert.match((await post('/api/project/library/save', { projectDir, elements: [...elements, { page: 'Login page', name: 'Log in button', target: '#login' }] })).json.error, /another element of Login page/);
      fs.writeFileSync(path.join(projectDir, 'qa-library.json'), '{ broken');
      assert.match((await post('/api/project/library', { projectDir })).json.errors[0], /not valid JSON/);
      assert.equal((await post('/api/project/library/save', { projectDir, elements: [], methods: [] })).status, 200);
      assert.ok(!fs.existsSync(path.join(projectDir, 'qa-library.json')), 'an empty library removes the file');

      // The tests cannot run before the packages are installed, and the page is told why.
      fs.rmSync(path.join(projectDir, 'node_modules'), { recursive: true });
      const notInstalled = await post('/api/project/test', { projectDir });
      assert.match(notInstalled.json, /^Hint: The packages of this project are not installed yet/m);
      assert.match(notInstalled.json, /\[qa-initializr\] failed/);

      // Test cases from a CSV file.
      const csv = Buffer.from('Title,Steps\nLogin,"Open /login.html\nClick the Log in button"').toString('base64');
      const parsed = await post('/api/testcases/parse', { fileName: 'cases.csv', data: csv });
      assert.deepEqual(parsed.json.testCases[0].steps[1], { action: 'click', target: 'role:button:Log in' });
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('keeps the named elements and methods of a config in the new project', () => {
    const combo = combos.find(c => c.id === 'playwright-typescript')!;
    const elements = [{ page: 'Login page', name: 'Username', target: 'label:Username' }];
    const plan = buildPlan({ ...defaultConfig(combo), projectName: 'x', elements, methods: [] }, combo);
    assert.deepEqual(JSON.parse(plan.files.find(f => f.path === 'qa-library.json')!.content).elements, elements);
    assert.ok(!buildPlan({ ...defaultConfig(combo), projectName: 'x' }, combo).files.some(f => f.path === 'qa-library.json'));
  });

  it('refuses test cases for a project without the files they need', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-files-'));
    const combo = combos.find(c => c.id === 'selenium-python')!;
    const config = { ...defaultConfig(combo), projectName: 'bare', samples: true };
    const projectDir = writeProject(buildPlan(config, combo), parent, config.projectName);
    fs.rmSync(path.join(projectDir, 'pages/base_page.py'));
    // With its tests, it would be read as a project of its own (see layout.test.ts).
    fs.rmSync(path.join(projectDir, 'tests'), { recursive: true, force: true });
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = (pathname: string, body: object) => request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
      assert.equal((await post('/api/import/local', { dir: projectDir })).status, 200);
      const response = await post('/api/project/testcases', { projectDir, testCases: [{ title: 'x', steps: [{ action: 'open', value: '/' }] }] });
      assert.equal(response.status, 400);
      assert.match(JSON.parse(response.body).error, /pages\/base_page\.py/);
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('project scan', () => {
  it('finds the tests, folders, packages, config and what is needed', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-scan-'));
    try {
      for (const id of ['playwright-typescript', 'selenium-python', 'selenium-java', 'playwright-csharp', 'selenium-ruby']) {
        const combo = combos.find(c => c.id === id)!;
        const config = { ...defaultConfig(combo), projectName: id, samples: true };
        const dir = writeProject(buildPlan(config, combo), parent, config.projectName);
        const scan = scanProject(dir, combo, config);
        assert.equal(scan.tests.testCount, 2, id);
        assert.ok(scan.tests.fileCount >= 1, id);
        assert.ok(scan.dependencies.length >= 2, id);
        assert.ok(scan.folders.some(f => /pages/i.test(f.name)), id);
        assert.deepEqual(scan.ci, ['GitHub Actions'], id);
        assert.ok(scan.tools.length >= 1, id);
      }
      const dir = path.join(parent, 'playwright-typescript');
      let scan = scanProject(dir, combos.find(c => c.id === 'playwright-typescript')!, defaultConfig(combos.find(c => c.id === 'playwright-typescript')!));
      assert.equal(scan.installed, false);
      assert.deepEqual(scan.browsers, ['chromium']);
      assert.ok(scan.configFiles.includes('playwright.config.ts'));
      fs.mkdirSync(path.join(dir, 'node_modules'));
      fs.writeFileSync(path.join(dir, '.env'), 'BASE_URL=https://staging.example.test/\n');
      fs.writeFileSync(path.join(dir, 'playwright.config.ts'), "export default { use: { baseURL: process.env.BASE_URL ?? 'https://app.example.test' }, projects: [{ name: 'chromium' }, { name: 'setup' }, { name: 'Mobile Safari' }] };");
      fs.writeFileSync(path.join(dir, 'tests/more.spec.ts'), "test.describe('x', () => { test('a', () => {}); test.skip('b', () => {}); test.step('no', () => {}); it(\"c\", () => {}); });");
      scan = scanProject(dir, combos.find(c => c.id === 'playwright-typescript')!, defaultConfig(combos.find(c => c.id === 'playwright-typescript')!));
      assert.equal(scan.installed, true);
      assert.equal(scan.baseUrl, 'https://app.example.test');
      assert.deepEqual(scan.browsers, ['chromium', 'Mobile Safari']);
      assert.equal(scan.tests.testCount, 5);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('finds programs on the PATH without running them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-path-'));
    try {
      fs.writeFileSync(path.join(dir, 'mytool.exe'), '');
      fs.writeFileSync(path.join(dir, 'other'), '');
      assert.equal(onPath('mytool', { PATH: dir, PATHEXT: '.EXE;.CMD' }, 'win32'), true);
      assert.equal(onPath('other', { PATH: dir }, 'linux'), true);
      assert.equal(onPath('missing', { PATH: dir }, 'linux'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('token file', () => {
  it('keeps the token between starts, and makes a new one when the file is bad', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-token-'));
    try {
      const file = path.join(dir, 'sub', 'token');
      const first = loadToken(file);
      assert.match(first, /^[0-9a-f]{48}$/);
      assert.equal(loadToken(file), first);
      fs.writeFileSync(file, 'not a token');
      const second = loadToken(file);
      assert.notEqual(second, first);
      assert.equal(fs.readFileSync(file, 'utf8').trim(), second);
      assert.notEqual(loadToken(), loadToken());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('folder picker', () => {
  it('lists folders, marks projects and makes new folders', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-folders-'));
    fs.mkdirSync(path.join(parent, 'b-tests'));
    fs.writeFileSync(path.join(parent, 'b-tests', 'package.json'), '{}');
    fs.mkdirSync(path.join(parent, 'a-docs'));
    fs.mkdirSync(path.join(parent, '.hidden'));
    fs.mkdirSync(path.join(parent, 'node_modules'));
    fs.writeFileSync(path.join(parent, 'file.txt'), '');
    const server = await startServer({ framework: 'playwright', uiDir, port: 0, toolName: 'test', toolVersion: '0' });
    try {
      const url = new URL(server.url);
      const headers = { 'x-qa-token': url.searchParams.get('token')! };
      const post = async (pathname: string, body: object) => {
        const response = await request(`${url.origin}${pathname}`, { method: 'POST', headers, body });
        return { status: response.status, json: JSON.parse(response.body) };
      };
      const listing = await post('/api/folders', { dir: `"${parent}"` });
      assert.equal(listing.status, 200);
      assert.equal(listing.json.dir, path.resolve(parent));
      assert.equal(listing.json.parent, path.dirname(path.resolve(parent)));
      assert.deepEqual(listing.json.folders.map((f: any) => [f.name, f.project]), [['a-docs', false], ['b-tests', true]]);
      assert.ok(listing.json.places.some((p: any) => p.label === 'Home'));

      const made = await post('/api/folders/new', { dir: parent, name: 'new tests' });
      assert.equal(made.json.dir, path.join(parent, 'new tests'));
      assert.ok(fs.statSync(path.join(parent, 'new tests')).isDirectory());
      for (const name of ['', '..', 'a/b', 'a\\b', 'x:', 'new tests'])
        assert.equal((await post('/api/folders/new', { dir: parent, name })).status, 400, name);
      assert.match((await post('/api/folders', { dir: path.join(parent, 'missing') })).json.error, /does not exist/);
      assert.match((await post('/api/folders', { dir: path.join(parent, 'file.txt') })).json.error, /is a file/);
      assert.equal((await request(`${url.origin}/api/folders`, { method: 'POST', body: { dir: parent } })).status, 403);
    } finally {
      await server.close();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('failure hints', () => {
  const cmd = (command: string) => ({ label: 'x', command, args: [] });
  it('explain the common reasons a step fails', () => {
    const cases: [string, string, string, RegExp][] = [
      ['npx', 'Error: browserType.launch: spawn UNKNOWN\nCall log:', 'win32', /Smart App Control/],
      ['npx', 'Error: browserType.launch: Host system is missing dependencies!\n  brotlidec.dll', 'win32', /install --force webkit/],
      ['npx', 'Error: browserType.launch: Host system is missing dependencies!', 'linux', /install-deps/],
      ['npm', 'Error: Unable to obtain browser driver.', 'linux', /browser could not start/],
      ['npx', "Error: browserType.launch: Executable doesn't exist at C:\\Users\\me\\AppData\\Local\\ms-playwright\\chromium-1/chrome.exe", 'win32', /npx playwright install/],
      ['mvn', "'mvn' is not recognized as an internal or external command,", 'win32', /Maven .*Install Java and Maven/],
      ['python', 'Could not start python: spawn python ENOENT', 'linux', /Python 3 is not installed/],
      ['dotnet', 'bash: dotnet: command not found', 'linux', /\.NET SDK/],
      ['npm', 'npm error code ENOTFOUND\nnpm error network request failed', 'linux', /network could not be reached/],
      ['python', "raise FileNotFoundError('shell not found')\nOSError: [WinError 4551] An Application Control policy has blocked this file", 'win32', /Windows blocked a program/],
      ['mvn', 'java.io.IOException: Cannot run program "selenium-manager.exe": CreateProcess error=4551', 'win32', /Windows blocked a program/],
      ['pip', 'OSError: [Errno 2] ... ENAMETOOLONG', 'win32', /shorter folder/],
      ['python.exe', `ERROR: Could not install packages due to an OSError: [Errno 2] No such file or directory: 'C:\\\\${'a'.repeat(250)}\\\\Button.story.tsx'`, 'win32', /shorter folder/],
      ['npm', "'C:\\x\\playwright.exe' was blocked by your organization's Device Guard policy.", 'win32', /Device Guard/],
    ];
    for (const [command, output, platform, expected] of cases)
      assert.match(failureHint(cmd(command), output, platform) ?? '', expected, output);
  });
  it('name every reason when browsers fail for different reasons, and say when others passed', () => {
    const output = 'Error: browserType.launch: spawn UNKNOWN\nError: browserType.launch: Host system is missing dependencies!\n  2 failed\n  1 passed (4.4s)';
    const hint = failureHint(cmd('npx'), output, 'win32') ?? '';
    assert.match(hint, /Smart App Control/);
    assert.match(hint, /install --force webkit/);
    assert.match(hint, /passed in the other browsers/);
    assert.doesNotMatch(failureHint(cmd('npx'), 'Error: browserType.launch: spawn UNKNOWN\n  1 failed', 'win32') ?? '', /other browsers/);
  });
  it('say when Windows Smart App Control blocked a Playwright browser', () => {
    const output = [
      'Error: browserType.launch: Failed to launch the browser process.',
      'Browser logs:',
      '<launching> C:\\Users\\Jo Smith\\AppData\\Local\\ms-playwright\\firefox-1589\\firefox\\firefox.exe -no-remote -juggler-pipe',
      '[pid=8180] <process did exit: exitCode=255, signal=null>',
      '  1 failed',
      '  1 passed (3.1s)',
    ].join('\n');
    const folders = failedBrowserFolders(output);
    assert.deepEqual(folders, ['firefox-1589']);
    const messages = [
      'Code Integrity determined that a process (\\Device\\HarddiskVolume3\\Users\\Jo Smith\\AppData\\Local\\ms-playwright\\firefox-1589\\firefox\\firefox.exe) attempted to load \\Device\\HarddiskVolume3\\Users\\Jo Smith\\AppData\\Local\\ms-playwright\\firefox-1589\\firefox\\xul.dll that did not meet the Enterprise signing level requirements or violated code integrity policy (Policy ID:{0283ac0f-fff1-49ae-ada1-8a933130cad6}).',
      // The same file again, and a browser that did not fail in this run.
      'Code Integrity determined that a process (x) attempted to load \\Device\\HarddiskVolume3\\Users\\Jo Smith\\AppData\\Local\\ms-playwright\\firefox-1589\\firefox\\xul.dll that did not meet the Enterprise signing level requirements.',
      'Code Integrity determined that a process (x) attempted to load C:\\Users\\Jo Smith\\AppData\\Local\\ms-playwright\\webkit-2413\\Playwright.exe that did not meet the Enterprise signing level requirements.',
    ].join('\r\n');
    const blocked = blockedBrowserFiles(messages, folders);
    assert.deepEqual(blocked, ['xul.dll in firefox-1589']);
    const hint = failureHint(cmd('npx'), output, 'win32', blocked) ?? '';
    assert.match(hint, /Smart App Control blocked Firefox \(xul\.dll in firefox-1589\)/);
    assert.match(hint, /passed in the other browsers/);
    assert.match(hint, /another browser/);
    // Without a block in the Windows log, the same output gets no Smart App Control hint.
    assert.doesNotMatch(failureHint(cmd('npx'), output, 'win32') ?? '', /Smart App Control/);
    // A browser that did not exit at once is not looked up at all.
    assert.deepEqual(failedBrowserFolders('Error: browserType.launch: Timeout 180000ms exceeded.\nms-playwright\\firefox-1589\\firefox.exe'), []);
  });
  it('say nothing when the cause is not clear', () => {
    assert.equal(failureHint(cmd('python'), "ModuleNotFoundError: No module named 'pages'\nFileNotFoundError: users.json", 'linux'), undefined);
    assert.equal(failureHint(cmd('npm'), '  1 failed\n    expect(received).toBe(expected)', 'win32'), undefined);
    assert.equal(failureHint(cmd('python'), "[Errno 2] No such file or directory: 'C:\\\\tests\\\\requirements.txt'", 'win32'), undefined);
    // Another tool's name in the output is not this tool missing.
    assert.equal(failureHint(cmd('npm'), "'mvn' is not recognized", 'win32'), undefined);
  });
});
