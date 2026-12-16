import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { checkProject } from '../src/check.ts';
import { defaultConfig, validateConfig } from '../src/config.ts';
import { detectProject } from '../src/import.ts';
import { buildPlan } from '../src/plan.ts';
import { testCaseFiles } from '../src/testcases.ts';
import type { Combo, PatternId, ProjectConfig } from '../src/types.ts';

const ids = ['saved-login', 'api-tests', 'remote-browsers', 'docker', 'jenkins', 'gitlab-ci'];

function project(combo: Combo, extras: string[], more: Partial<ProjectConfig> = {}) {
  const result = validateConfig({ ...defaultConfig(combo), extras, ...more });
  assert.deepEqual(result.errors, []);
  const config = result.config!;
  const plan = buildPlan(config, combo, 'posix');
  const files = new Map(plan.files.map(f => [f.path, f.content]));
  return { config, files, all: plan.files.map(f => f.content).join('\n') };
}

const find = (files: Map<string, string>, pattern: RegExp) => [...files].find(([p]) => pattern.test(p))?.[1];

describe('saved login, API tests, remote browsers and pipelines', () => {
  for (const combo of combos) {
    it(`${combo.id}: every pattern takes each extra, alone and together`, () => {
      for (const { id: pattern } of combo.patterns) {
        for (const samples of [true, false]) {
          for (const extras of [...ids.map(id => [id]), ids]) {
            const { files } = project(combo, extras, { pattern: pattern as PatternId, samples });
            const has = (id: string) => extras.includes(id);
            const where = `${pattern} ${extras}`;
            assert.equal(!!find(files, /support\/saved_?session\./i), has('saved-login'), where);
            assert.equal(!!find(files, /support\/api_?client\./i), has('api-tests'), where);
            assert.equal(files.has('Dockerfile') && files.has('compose.yaml') && files.has('.dockerignore'), has('docker'), where);
            assert.equal(files.has('Jenkinsfile'), has('jenkins'), where);
            assert.equal(files.has('.gitlab-ci.yml'), has('gitlab-ci'), where);
            // The example of an API test is a sample.
            assert.equal(!!find(files, /(^|\/)(test_api\.py|api\.spec\.[jt]s|api_spec\.rb|ApiTests?\.(java|cs)|api\.feature)$/), has('api-tests') && samples, where);
          }
        }
      }
    });

    it(`${combo.id}: without the extras, nothing of them is in the project`, () => {
      const { all } = project(combo, []);
      assert.doesNotMatch(all, /REMOTE_URL|LOGIN_USER|API_URL|SavedSession|savedSession|saved_session/);
    });

    it(`${combo.id}: passwords and tokens are only names`, () => {
      const { files } = project(combo, [...ids, 'dotenv']);
      const env = files.get('.env.example')!;
      for (const name of ['LOGIN_USER', 'LOGIN_PASSWORD', 'API_TOKEN', 'REMOTE_URL'])
        assert.match(env, new RegExp(`^${name}=$`, 'm'));
      assert.match(files.get('.gitignore')!, /^\.env$/m);
      assert.match(files.get('.dockerignore')!, /^\.env$/m);
    });

    it(`${combo.id}: an opened project has the extras it was created with`, () => {
      for (const extras of ids.map(id => [id])) {
        const { files } = project(combo, extras);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-options-'));
        try {
          for (const [file, content] of files) {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            fs.writeFileSync(path.join(dir, file), content);
          }
          const found = detectProject(dir, 'p')!.config.extras;
          assert.ok(found.includes(extras[0]), `${extras[0]} is not in ${found}`);
          for (const other of ids.filter(id => id !== extras[0])) {
            // Selenium in Docker and GitLab CI uses a browser in another container.
            if (!(other === 'remote-browsers' && combo.framework === 'selenium' && ['docker', 'gitlab-ci'].includes(extras[0])))
              assert.ok(!found.includes(other), `${other} is not in a project with ${extras[0]}`);
          }
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    });
  }

  it('gives later test cases the saved login in Java and C#', () => {
    const testCases = [{ title: 'Later', steps: [{ action: 'open' as const, value: 'x' }] }];
    for (const id of ['playwright-java', 'playwright-csharp']) {
      const combo = combos.find(c => c.id === id)!;
      for (const on of [true, false]) {
        const { config, files } = project(combo, on ? ['saved-login'] : []);
        const test = testCaseFiles(config, combo, testCases, p => files.get(p) ?? null).files.find(f => /Later/.test(f.path))!.content;
        assert.equal(/SavedSession\.[Nn]ewContext/.test(test), on, id);
        assert.equal(/[nN]ewContext(Async)?\(new/.test(test), !on, id);
      }
    }
  });

  it('shows only the reason when the login fails in C#', () => {
    const testCases = [{ title: 'Later', steps: [{ action: 'open' as const, value: 'x' }] }];
    for (const combo of combos.filter(c => c.language === 'csharp')) {
      for (const { id: pattern } of combo.patterns) {
        const { config, files } = project(combo, ['saved-login'], { pattern: pattern as PatternId });
        const later = testCaseFiles(config, combo, testCases, p => files.get(p) ?? null).files.map(f => [f.path, f.content] as const);
        const closing = [...files, ...later].filter(([, content]) => /SaveOnFailure(Async)?\(_/.test(content));
        if (pattern !== 'bdd')
          assert.ok(closing.length, `${combo.id} ${pattern}`);
        for (const [file, content] of closing)
          assert.match(content, /if \(_(context is not|driver is) null\)/, `${combo.id} ${pattern} ${file}`);
      }
    }
  });

  it('runs Selenium in Docker and GitLab CI in a browser container', () => {
    const combo = combos.find(c => c.id === 'selenium-java')!;
    const one = project(combo, ['docker', 'gitlab-ci']).files;
    assert.match(one.get('compose.yaml')!, /image: selenium\/standalone-chrome:4\n/);
    assert.match(one.get('.gitlab-ci.yml')!, /name: selenium\/standalone-chrome:4\n\s+alias: browser/);
    assert.match(find(one, /DriverFactory/)!, /RemoteBrowser\.isOn\(\)/);
    const two = project(combo, ['docker'], { browsers: ['chrome', 'firefox'] }).files;
    assert.match(two.get('compose.yaml')!, /image: selenium\/standalone-all-browsers:4\n/);
  });

  it('adds the library that Playwright for Java needs in its container', () => {
    for (const combo of combos) {
      const { files } = project(combo, ['docker', 'gitlab-ci']);
      for (const file of ['Dockerfile', '.gitlab-ci.yml'])
        assert.equal(files.get(file)!.includes('libatomic1'), combo.id === 'playwright-java', `${combo.id} ${file}`);
    }
  });

  it('a standard without API tests allows the requests package', () => {
    const combo = combos.find(c => c.id === 'selenium-python')!;
    const { files, config } = project(combo, []);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-options-'));
    try {
      for (const [file, content] of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), file === 'requirements.txt' ? `${content}requests==2.34.2\n` : content);
      }
      const standard = { ...config, standard: { name: 'ACME', locked: ['extras' as const], versionRanges: {} } };
      assert.deepEqual(checkProject(standard, combo, dir).findings.filter(f => f.level === 'error'), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
