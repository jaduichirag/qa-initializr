import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { combos } from '../../core/src/catalog.ts';
import { defaultConfig } from '../../core/src/config.ts';
import { checkAgainst, isPackageFile, locate, readStandard, updateTo } from '../src/standard.ts';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-standard-'));
after(() => fs.rmSync(work, { recursive: true, force: true }));

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
  fs.writeFileSync(path.join(work, file), content);
};

describe('The team standard in VS Code', () => {
  const combo = combos.find(c => c.id === 'playwright-typescript')!;
  const config = { ...defaultConfig(combo), projectName: 'shop', standard: { name: 'Acme QA', locked: ['packages'], versionRanges: {} } };
  const playwright = config.packages['@playwright/test'];

  it('reads a standard from a file next to the workspace, and puts each finding on the line of its package', async () => {
    write('qa-standard.json', JSON.stringify(config));
    const packages = { ...config.packages, '@playwright/test': '1.0.0' };
    delete (packages as Record<string, string>)['@types/node'];
    write('shop/package.json', `{\n  "name": "shop",\n  "devDependencies": {\n${Object.entries(packages).map(([n, v]) => `    "${n}": "${v}"`).join(',\n')}\n  }\n}\n`);
    const standard = await readStandard('qa-standard.json', work);
    assert.equal(standard.name, 'Acme QA');

    const { findings, problems } = checkAgainst(standard, path.join(work, 'shop'));
    assert.ok(findings.length >= 2);
    const old = problems.find(p => p.message.startsWith('@playwright/test is 1.0.0'))!;
    const lines = fs.readFileSync(path.join(work, 'shop/package.json'), 'utf8').split('\n');
    assert.equal(old.level, 'error');
    assert.equal(old.file, path.join(work, 'shop', 'package.json'));
    assert.equal(lines[old.line].slice(old.start, old.end), '@playwright/test');
    // A missing package: on the line that lists the packages.
    const missing = problems.find(p => p.message.startsWith('@types/node is missing'))!;
    assert.equal(lines[missing.line].trim(), '"devDependencies": {');

    // Update: the versions of the standard, then nothing is left.
    const result = updateTo(standard, path.join(work, 'shop'));
    assert.ok(result.changes.some(c => c.includes(`1.0.0 -> ${playwright}`)), result.changes.join('\n'));
    assert.deepEqual(checkAgainst(standard, path.join(work, 'shop')).findings, []);
  });

  it('finds the line of a package in other package files', () => {
    write('java/pom.xml', '<project>\n  <dependencies>\n    <dependency>\n      <groupId>com.microsoft.playwright</groupId>\n      <artifactId>playwright</artifactId>\n    </dependency>\n  </dependencies>\n</project>\n');
    const at = locate(path.join(work, 'java'), { level: 'error', file: 'pom.xml', pkg: 'com.microsoft.playwright:playwright', message: 'old' });
    assert.deepEqual([at.line, at.start, at.end], [4, 18, 28]);

    write('py/requirements.txt', 'pytest==8.0.0\npytest-playwright==0.5.0\n');
    const py = locate(path.join(work, 'py'), { level: 'warning', file: 'requirements.txt', pkg: 'pytest-playwright', message: 'old' });
    assert.deepEqual([py.line, py.start, py.end], [1, 0, 17]);
    // pytest is not found inside pytest-playwright.
    assert.equal(locate(path.join(work, 'py'), { level: 'warning', file: 'requirements.txt', pkg: 'pytest', message: 'old' }).line, 0);

    assert.equal(locate(work, { level: 'error', file: 'nothing.json', message: 'No package.json' }).line, 0);
  });

  it('says which saved files can change the findings', () => {
    assert.ok(isPackageFile(path.join('a', 'package.json')));
    assert.ok(isPackageFile('Shop.Tests.csproj'));
    assert.ok(isPackageFile('requirements-dev.txt'));
    assert.ok(!isPackageFile('login.spec.ts'));
  });

  it('says what is wrong with a file that is not a standard', async () => {
    write('bad.json', '{"framework":"cypress"}');
    await assert.rejects(readStandard('bad.json', work), /bad\.json is not a valid team standard/);
    await assert.rejects(readStandard('none.json', work), /Could not read the team standard none\.json/);
  });
});
