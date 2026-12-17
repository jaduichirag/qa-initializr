import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { combos } from '../src/catalog.ts';
import { checkProject } from '../src/check.ts';
import { activePackages, defaultConfig, validateConfig } from '../src/config.ts';
import { detectProject } from '../src/import.ts';
import { buildPlan } from '../src/plan.ts';
import { writeProject } from '../src/project.ts';
import { helpers, testCaseFiles } from '../src/testcases.ts';
import type { PatternId, ProjectConfig, TestCase } from '../src/types.ts';

const combo = combos.find(c => c.id === 'selenium-java')!;
const demoCases: TestCase[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/demo-test-cases.json'), 'utf8'));
const library = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/demo-library.json'), 'utf8'));
const java = 'src/test/java/com/example';

function configOf(pattern: PatternId, change: Partial<ProjectConfig> = {}): ProjectConfig {
  const extras = [...defaultConfig(combo).extras, 'selenide'];
  const result = validateConfig({ ...defaultConfig(combo), pattern, samples: true, extras, testCases: demoCases, ...library, ...change });
  assert.deepEqual(result.errors, []);
  return result.config!;
}

const filesOf = (config: ProjectConfig) => Object.fromEntries(buildPlan(config, combo, 'posix').files.map(f => [f.path, f.content]));

describe('Selenide', () => {
  it('is an option only for Selenium in Java, and off at first', () => {
    for (const c of combos)
      assert.equal(c.extras.some(e => e.id === 'selenide'), c.id === 'selenium-java', c.id);
    assert.ok(!defaultConfig(combo).extras.includes('selenide'));
    const files = filesOf(configOf('pom', { extras: [] }));
    assert.ok(!Object.values(files).some(content => /selenide/i.test(content)), 'nothing of Selenide without the option');
  });

  for (const pattern of combo.patterns.map(p => p.id)) {
    for (const samples of [true, false]) {
      it(`${pattern}${samples ? '' : ' without samples'}: pages and tests use Selenide, and no WebDriver`, () => {
        const files = filesOf(configOf(pattern, { samples, extras: combo.extras.map(e => e.id) }));
        assert.match(files['pom.xml'], /<artifactId>selenide<\/artifactId>\s*<version>\$\{selenide\.version\}/);
        assert.match(files['src/test/resources/selenide.properties'], /^selenide\.timeout=10000$/m);
        assert.match(files[`${java}/support/DriverFactory.java`], /WebDriverRunner\.setWebDriver\(driver\);/);
        for (const [file, content] of Object.entries(files)) {
          if (!/\/(pages|tests|steps|keywords)\/.*\.java$/.test(file))
            continue;
          assert.ok(!/\bnew \w+\(driver|driver\.quit|messageIs|World\.driver|private (static |final )*WebDriver/.test(content), `${file} still has Selenium code`);
          // Every static import is used, and none is there twice.
          const names = [...content.matchAll(/^import static .+\.([\w$]+);$/gm)].map(m => m[1]);
          assert.equal(new Set(names).size, names.length, file);
          const body = content.replace(/^import .+$/gm, '');
          for (const name of names)
            assert.ok(body.includes(name), `${file} does not use ${name}`);
        }
      });
    }
  }

  it('has every step that the StepsPage for Selenium has', () => {
    const methods = (source: string) => [...source.matchAll(/^  public (?!StepsPage)(\w+ \w+)\(([^)]*)\)/gm)].map(m => `${m[1]}(${m[2].replace(/ \w+(?=,|$)/g, '')})`).sort();
    assert.deepEqual(methods(helpers.selenideJava), methods(helpers.seleniumJava));
  });

  it('is found again in a project, and new test cases there use it', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-selenide-'));
    try {
      const config = configOf('pom', { testCases: [] });
      const dir = writeProject(buildPlan(config, combo, 'posix'), parent, 'shop');
      assert.ok(detectProject(dir)!.config.extras.includes('selenide'));
      const existing = (file: string) => fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : null;
      const { files } = testCaseFiles(config, combo, demoCases.slice(0, 1), existing);
      const steps = files.find(f => f.path.endsWith('/StepsPage.java'))!;
      assert.equal(steps.content, helpers.selenideJava);
      assert.match(files.find(f => f.path.endsWith('Test.java'))!.content, /DriverFactory\.create\(browser\);\n    StepsPage steps = new StepsPage\(\);/);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('follows a team standard that has it, and is reported by one that turns it off', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-selenide-'));
    try {
      const config = configOf('pom', { testCases: [] });
      const dir = writeProject(buildPlan(config, combo, 'posix'), parent, 'shop');
      const check = (standard: ProjectConfig) => JSON.stringify(checkProject({ ...standard, standard: { name: 'Team', locked: ['extras'], versionRanges: {} } }, combo, dir).findings);
      assert.equal(check(config), '[]');
      const without = configOf('pom', { testCases: [], extras: config.extras.filter(e => e !== 'selenide') });
      assert.match(check(without), /com\.codeborne:selenide/);
      assert.ok(activePackages(combo, config.extras).some(p => p.name === 'com.codeborne:selenide'));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});
