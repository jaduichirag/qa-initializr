import fs from 'node:fs';
import path from 'node:path';
import { registryOf } from './check.ts';
import { readManifest } from './manifest.ts';
import type { Combo, ProjectConfig } from './types.ts';

/** What a project already has, found by reading its files. Nothing is run. */
export interface ProjectScan {
  tests: {
    /** Test files, relative to the project folder (the first 200). */
    files: string[];
    fileCount: number;
    /** Tests found in those files: test(), it(), @Test, def test_, [Test], Scenario... */
    testCount: number;
    /** Gherkin scenarios, for BDD projects. */
    scenarioCount: number;
  };
  /** Folders of the framework, with the number of files in each: pages, steps, test-data... */
  folders: Array<{ name: string, files: number }>;
  /** Every package the project declares, also those this tool does not know. */
  dependencies: Array<{ name: string, spec: string, file: string }>;
  dependencyFile: string | null;
  /** The base URL the tests open, from the config or .env files. */
  baseUrl: string | null;
  baseUrlFile: string | null;
  browsers: string[];
  /** "browsers" when the names are browsers or devices, "projects" when they are other Playwright project names. */
  browserKind: 'browsers' | 'projects';
  /** Config files of the test runner, such as playwright.config.ts or pytest.ini. */
  configFiles: string[];
  ci: string[];
  reports: string[];
  /** Whether the packages look installed, so the tests can run without installing first. */
  installed: boolean;
  installedHint: string;
  /** Programs the project needs, and whether each one is on the PATH. */
  tools: Array<{ name: string, command: string, found: boolean }>;
}

const skipped = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target', 'bin', 'obj', 'test-results',
  'playwright-report', 'allure-results', 'allure-report', 'dist', 'build', '.gradle', 'vendor', '.idea', '.vs', '.vscode', 'reports', '.features-gen']);

/** All files of a project, relative and with "/", without installed packages and output. */
function walk(root: string, limit = 5000): string[] {
  const files: string[] = [];
  const visit = (dir: string, prefix: string, depth: number) => {
    if (depth > 8 || files.length >= limit)
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped.has(entry.name))
          visit(path.join(dir, entry.name), relative, depth + 1);
      } else if (entry.isFile()) {
        files.push(relative);
        if (files.length >= limit)
          return;
      }
    }
  };
  visit(root, '', 0);
  return files;
}

function readText(dir: string, file: string, max = 500_000): string {
  try {
    const full = path.join(dir, file);
    if (fs.statSync(full).size > max)
      return '';
    return fs.readFileSync(full, 'utf8');
  } catch {
    return '';
  }
}

/** Which files hold tests, by the naming rules of each runner. */
function isTestFile(file: string, combo: Combo): boolean {
  const name = file.slice(file.lastIndexOf('/') + 1);
  switch (combo.language) {
    case 'typescript':
    case 'javascript':
      return /\.(spec|test)\.[cm]?[jt]sx?$/.test(name) || (combo.framework === 'selenium' && /^tests?\//.test(file) && /\.[cm]?[jt]s$/.test(name));
    case 'python':
      return /^test_.*\.py$|_test\.py$/.test(name);
    case 'java':
      return /(^Test.*|.*Tests?|.*IT)\.java$/.test(name) && file.includes('src/test/');
    case 'csharp':
      return /Tests?\.cs$/.test(name);
    case 'ruby':
      return /_spec\.rb$/.test(name);
    default:
      return false;
  }
}

/** How many tests a file holds, by the way each language marks a test. */
function countTests(text: string, combo: Combo): number {
  const count = (pattern: RegExp) => (text.match(pattern) ?? []).length;
  switch (combo.language) {
    case 'typescript':
    case 'javascript':
      // test('...'), test.only, it('...'), but not test.describe, test.step or test.beforeEach.
      return count(/(?<![\w.])(?:test|it)(?:\.(?:only|skip|fixme|fail|slow))?\s*\(\s*[`'"]/g);
    case 'python':
      return count(/^\s*(?:async\s+)?def\s+test_\w*\s*\(/gm);
    case 'java':
      return count(/@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/g);
    case 'csharp':
      return count(/\[(?:Test|TestCase|Fact|Theory|TestMethod)\b/g);
    case 'ruby':
      return count(/^\s*(?:it|specify|scenario)\s*(?:\(|['"]|do\b)/gm);
    default:
      return 0;
  }
}

const frameworkFolders = ['pages', 'page-objects', 'tests', 'specs', 'spec', 'features', 'steps', 'step-definitions', 'test-data', 'data', 'keywords',
  'test-cases', 'object-repository', 'fixtures', 'utils', 'helpers', 'support', 'components', 'flows', 'Pages', 'Tests', 'Support'];

/** Is a program on the PATH? Looked up in the folders of PATH, without running it. */
export function onPath(command: string, env = process.env, platform = process.platform): boolean {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const extensions = platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map(e => e.toLowerCase()) : [''];
  return dirs.some(dir => extensions.some(ext => {
    try {
      return fs.statSync(path.join(dir, command + ext)).isFile();
    } catch {
      return false;
    }
  }));
}

function neededTools(combo: Combo, files: string[]): Array<{ name: string, command: string }> {
  switch (combo.language) {
    case 'typescript':
    case 'javascript':
      return [{ name: 'Node.js', command: 'node' }, { name: 'npm', command: 'npm' }];
    case 'python':
      return [{ name: 'Python 3', command: process.platform === 'win32' ? 'python' : 'python3' }];
    case 'java':
      return [{ name: 'Java (JDK)', command: 'java' }, files.includes('mvnw') || files.includes('mvnw.cmd') ? { name: 'Maven wrapper', command: 'mvnw' } : { name: 'Maven', command: 'mvn' }];
    case 'csharp':
      return [{ name: '.NET SDK', command: 'dotnet' }];
    case 'ruby':
      return [{ name: 'Ruby', command: 'ruby' }, { name: 'Bundler', command: 'bundle' }];
    default:
      return [];
  }
}

/** Reads a project folder and says what it already has: tests, packages, config, CI and reports. */
export function scanProject(dir: string, combo: Combo, config: ProjectConfig): ProjectScan {
  const files = walk(dir);
  const lower = new Set(files.map(f => f.toLowerCase()));
  const has = (file: string) => lower.has(file.toLowerCase());

  const testFiles = files.filter(f => isTestFile(f, combo));
  let testCount = 0;
  for (const file of testFiles.slice(0, 1000))
    testCount += countTests(readText(dir, file), combo);
  const featureFiles = files.filter(f => f.endsWith('.feature'));
  let scenarioCount = 0;
  for (const file of featureFiles.slice(0, 1000))
    scenarioCount += (readText(dir, file).match(/^\s*Scenario(?: Outline| Template)?:/gm) ?? []).length;

  const folders: ProjectScan['folders'] = [];
  for (const name of frameworkFolders) {
    const inside = files.filter(f => f.startsWith(`${name}/`) || f.includes(`/${name}/`) && f.startsWith('src/'));
    if (inside.length && !folders.some(f => f.name.toLowerCase() === name.toLowerCase()))
      folders.push({ name, files: inside.length });
  }

  let dependencies: ProjectScan['dependencies'] = [];
  let dependencyFile: string | null = null;
  try {
    const manifest = readManifest(dir, registryOf(combo));
    if (manifest) {
      dependencyFile = manifest.file;
      dependencies = [...manifest.packages.values()].map(p => ({ name: p.name, spec: p.spec, file: p.file })).sort((a, b) => a.name.localeCompare(b.name));
    }
  } catch {
    // A broken package file is reported when the packages are installed.
  }

  const configFiles = files.filter(f => /(^|\/)(playwright\.config\.[cm]?[jt]s|pytest\.ini|pyproject\.toml|setup\.cfg|conftest\.py|tox\.ini|pom\.xml|build\.gradle(\.kts)?|testng\.xml|junit-platform\.properties|[^/]+\.csproj|[^/]+\.runsettings|appsettings[^/]*\.json|\.rspec|Gemfile|\.mocharc\.[a-z]+|wdio\.conf\.[jt]s|tsconfig\.json|\.env(\.[a-z]+)?|\.env\.example|cucumber\.(js|json|yml))$/i.test(f) && f.split('/').length <= 3);

  // The base URL: from the runner config first, then .env files.
  let baseUrl: string | null = null;
  let baseUrlFile: string | null = null;
  const urlPatterns = [
    /baseURL\s*[:=]\s*(?:process\.env\.\w+\s*(?:\?\?|\|\|)\s*)?[`'"]([^`'"]+)[`'"]/,
    /^\s*(?:BASE_URL|BASEURL|APP_URL|base_url)\s*[=:]\s*["']?([^\s"'#]+)/im,
    /--base-url[= ]["']?([^\s"']+)/,
    /["'](?:BaseUrl|baseUrl|base_url)["']\s*:\s*["']([^"']+)["']/,
    /<baseUrl>([^<]+)<\/baseUrl>/,
  ];
  for (const file of [...configFiles.filter(f => !/\.env/.test(f)), ...configFiles.filter(f => /\.env/.test(f)), ...files.filter(f => /(^|\/)(settings|config|Settings)\.[a-z]+$/i.test(f)).slice(0, 10)]) {
    const text = readText(dir, file, 200_000);
    for (const pattern of urlPatterns) {
      const match = pattern.exec(text);
      if (match && /^(https?:\/\/|file:|\$\{|localhost)/.test(match[1])) {
        baseUrl = match[1];
        baseUrlFile = file;
        break;
      }
    }
    if (baseUrl)
      break;
  }

  // Browsers: Playwright projects in the config, or browser names that the project mentions.
  const browsers = new Set<string>();
  const pwConfig = configFiles.find(f => /playwright\.config/.test(f));
  if (pwConfig) {
    const text = readText(dir, pwConfig);
    // The names of the projects, such as chromium or "Mobile Safari"; devices only when there are none.
    for (const match of text.matchAll(/\{\s*name:\s*['"]([^'"]{1,40})['"]/g)) {
      if (!/setup|teardown|auth/i.test(match[1]))
        browsers.add(match[1]);
    }
    if (!browsers.size) {
      for (const match of text.matchAll(/devices\[\s*['"]([^'"]+)['"]\s*\]/g))
        browsers.add(match[1]);
    }
  }
  if (!browsers.size)
    config.browsers.forEach(b => browsers.add(b));

  const ci = [
    files.some(f => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) && 'GitHub Actions',
    files.some(f => /(^|\/)azure-pipelines[^/]*\.ya?ml$/.test(f)) && 'Azure Pipelines',
    has('.gitlab-ci.yml') && 'GitLab CI',
    has('Jenkinsfile') && 'Jenkins',
    has('bitbucket-pipelines.yml') && 'Bitbucket Pipelines',
    files.some(f => /^\.circleci\//.test(f)) && 'CircleCI',
  ].filter((x): x is string => !!x);

  const dependencyNames = dependencies.map(d => d.name.toLowerCase()).join(' ');
  const pwText = pwConfig ? readText(dir, pwConfig) : '';
  const reports = [
    /allure/.test(dependencyNames) && 'Allure',
    (/reporter[\s\S]{0,200}html/.test(pwText) || (combo.framework === 'playwright' && /typescript|javascript/.test(combo.language) && !/reporter/.test(pwText))) && 'Playwright HTML report',
    /pytest-html/.test(dependencyNames) && 'pytest-html',
    /mochawesome/.test(dependencyNames) && 'Mochawesome',
    /extentreports|extent/.test(dependencyNames) && 'Extent Reports',
    /junit/.test(pwText) && 'JUnit XML',
  ].filter((x): x is string => !!x);

  let installed = true;
  let installedHint = 'The packages are installed, so the tests can run right away.';
  switch (combo.language) {
    case 'typescript':
    case 'javascript':
      installed = fs.existsSync(path.join(dir, 'node_modules'));
      if (!installed)
        installedHint = 'The packages are not installed yet (no node_modules folder). Install and run tests installs them first.';
      break;
    case 'python':
      installed = fs.existsSync(path.join(dir, '.venv'));
      if (!installed)
        installedHint = 'There is no .venv folder yet. Install and run tests makes one and installs the packages.';
      break;
    default:
      // Maven, .NET and Bundler fetch what is missing when the tests run.
      installedHint = combo.language === 'java' ? 'Maven downloads what is missing when the tests run.'
        : combo.language === 'csharp' ? 'dotnet test restores what is missing when the tests run.'
        : 'Install and run tests runs bundle install first.';
      installed = combo.language !== 'ruby' || fs.existsSync(path.join(dir, 'Gemfile.lock'));
  }

  return {
    tests: { files: testFiles.slice(0, 200), fileCount: testFiles.length, testCount, scenarioCount },
    folders,
    dependencies,
    dependencyFile,
    baseUrl,
    baseUrlFile,
    browsers: [...browsers],
    browserKind: [...browsers].every(b => /chrom|firefox|webkit|safari|edge|msedge|mobile|desktop|pixel|iphone|ipad|galaxy/i.test(b)) ? 'browsers' : 'projects',
    configFiles,
    ci,
    reports,
    installed,
    installedHint,
    tools: neededTools(combo, files).map(t => ({ ...t, found: t.command === 'mvnw' ? true : onPath(t.command) })),
  };
}
