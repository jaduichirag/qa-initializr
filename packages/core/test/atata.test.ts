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
import { writeProject } from '../src/project.ts';
import { helpers, testCaseFiles } from '../src/testcases.ts';
import type { PatternId, ProjectConfig, TestCase } from '../src/types.ts';

const combo = combos.find(c => c.id === 'selenium-csharp')!;
const demoCases: TestCase[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/demo-test-cases.json'), 'utf8'));
const library = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/demo-library.json'), 'utf8'));

function configOf(pattern: PatternId, change: Partial<ProjectConfig> = {}): ProjectConfig {
  const extras = [...defaultConfig(combo).extras, 'atata'];
  const result = validateConfig({ ...defaultConfig(combo), pattern, samples: true, extras, testCases: demoCases, ...library, ...change });
  assert.deepEqual(result.errors, []);
  return result.config!;
}

const filesOf = (config: ProjectConfig) => Object.fromEntries(buildPlan(config, combo, 'posix').files.map(f => [f.path, f.content]));

describe('Atata', () => {
  it('is an option only for Selenium in C#, and off at first', () => {
    for (const c of combos)
      assert.equal(c.extras.some(e => e.id === 'atata'), c.id === 'selenium-csharp', c.id);
    assert.ok(!defaultConfig(combo).extras.includes('atata'));
    const files = filesOf(configOf('pom', { extras: [] }));
    assert.ok(!Object.values(files).some(content => /atata/i.test(content)), 'nothing of Atata without the option');
  });

  for (const pattern of combo.patterns.map(p => p.id)) {
    for (const samples of [true, false]) {
      it(`${pattern}${samples ? '' : ' without samples'}: pages and tests use Atata, and open no browser themselves`, () => {
        const files = filesOf(configOf(pattern, { samples, extras: combo.extras.map(e => e.id) }));
        assert.match(Object.entries(files).find(([file]) => file.endsWith('.csproj'))![1], /<PackageReference Include="Atata" Version="\d/);
        assert.match(files['Support/AtataBrowser.cs'], /session\.UseDriver\(driver\)/);
        for (const [file, content] of Object.entries(files)) {
          if (!/^(Pages|Tests|Steps|Keywords)\/.*\.cs$/.test(file))
            continue;
          assert.ok(!/\b_driver\b|IWebDriver driver|world\.Driver|MessageIs|\.Goto\(/.test(content), `${file} still has Selenium code`);
          const code = content.replace(/^using .*$/gm, '');
          // Types of Atata need the using, and Selenium has a type with this name too.
          if (/\b(WebDriverSession|OrdinaryPage|Should)\b/.test(code))
            assert.match(content, /^using Atata;$/m, file);
          if (/\bBy\./.test(code))
            assert.match(content, /^using OpenQA\.Selenium;$/m, file);
          assert.doesNotMatch(code, /(?<!Atata\.)\bLogLevel\b/, file);
        }
      });
    }
  }

  it('has every step that the StepsPage for Selenium has', () => {
    const methods = (source: string) => [...source.matchAll(/^    public ((?!class)[\w?]+ \w+)\(([^)]*)\)/gm)].map(m => `${m[1]}(${m[2]})`).sort();
    assert.deepEqual(methods(helpers.atataCsharp), methods(helpers.seleniumCsharp));
  });

  it('is found again in a project, and new test cases there use it', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-atata-'));
    try {
      const config = configOf('pom', { testCases: [] });
      const dir = writeProject(buildPlan(config, combo, 'posix'), parent, 'shop');
      assert.ok(detectProject(dir)!.config.extras.includes('atata'));
      const existing = (file: string) => fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : null;
      const { files } = testCaseFiles(config, combo, demoCases.slice(0, 1), existing);
      assert.equal(files.find(f => f.path === 'Pages/StepsPage.cs')!.content, helpers.atataCsharp);
      assert.match(files.find(f => f.path.startsWith('Tests/'))!.content, /AtataBrowser\.Start\(DriverFactory\.Create\(browser\)\);[\s\S]+new StepsPage\(_browser\);/);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('follows a team standard that has it, and is reported by one that turns it off', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-atata-'));
    try {
      const config = configOf('pom', { testCases: [] });
      const dir = writeProject(buildPlan(config, combo, 'posix'), parent, 'shop');
      const check = (standard: ProjectConfig) => JSON.stringify(checkProject({ ...standard, standard: { name: 'Team', locked: ['extras'], versionRanges: {} } }, combo, dir).findings);
      assert.equal(check(config), '[]');
      assert.match(check(configOf('pom', { testCases: [], extras: config.extras.filter(e => e !== 'atata') })), /Atata/);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});
