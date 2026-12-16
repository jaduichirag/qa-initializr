import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { allPackages, combos } from './catalog.ts';
import { registryOf } from './check.ts';
import { validateConfig } from './config.ts';
import { normalizeName, readManifest, versionFromSpec } from './manifest.ts';
import { buildPlan } from './plan.ts';
import type { Combo, PatternId, ProjectConfig, ProjectPlan } from './types.ts';
import { getVersions } from './versions.ts';

// ---------- Git URLs ----------

export type GitProvider = 'github' | 'azure-devops' | 'gitlab' | 'bitbucket' | 'other';

export interface GitSource {
  /** The URL to clone, without user names, passwords or paths inside the repository. */
  cloneUrl: string;
  provider: GitProvider;
  /** A folder name for the clone, from the repository name. */
  repoName: string;
  /** A branch from a GitHub or GitLab "tree" link, such as .../tree/main/e2e. */
  branch?: string;
  /** A folder inside the repository from a "tree" link. */
  subdir?: string;
}

export class ImportError extends Error {}

/** A link copied without "https://", such as github.com/owner/repo, on a host the tool knows. */
const knownHostLink = /^(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)\//i;

/** True when the text looks like a link (scheme://... or a known Git host) and not a folder path. */
export function looksLikeUrl(text: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim()) || knownHostLink.test(text.trim());
}

/** Checks a folder on this computer to open as a project, and returns its full path. */
export function localProjectDir(input: string): string {
  const text = input.trim().replace(/^"(.*)"$/, '$1');
  if (!text)
    throw new ImportError('Enter the folder of the project.');
  const dir = path.resolve(text);
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new ImportError(`The folder ${dir} does not exist.`);
  }
  if (!stat.isDirectory())
    throw new ImportError(`${dir} is a file, not a folder.`);
  return dir;
}

const branchPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/**
 * Checks a repository link and turns it into a URL to clone. Only https links are allowed:
 * no ssh, file or other git transports, and no passwords in the link (use the token field).
 */
export function parseGitUrl(input: string): GitSource {
  let text = input.trim();
  if (knownHostLink.test(text))
    text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ImportError('Paste the https link of the repository, such as https://github.com/owner/repo.');
  }
  if (url.protocol !== 'https:')
    throw new ImportError('Only https links can be imported, such as https://github.com/owner/repo.');
  if (url.password)
    throw new ImportError('Remove the password or token from the link, and paste it in the token field instead.');
  if (url.search || url.hash)
    url = new URL(url.origin + url.pathname);
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts.some(p => p === '..' || p === '.'))
    throw new ImportError('The link has "." or ".." in its path.');

  const clean = (segments: string[]) => `https://${host}/${segments.map(encodeURIComponent).join('/')}`;
  const nameOf = (segment: string) => segment.replace(/\.git$/, '');

  if (host === 'github.com') {
    if (parts.length < 2)
      throw new ImportError('A GitHub link needs the owner and the repository, such as https://github.com/owner/repo.');
    const [owner, repo, kind, branch, ...rest] = parts;
    return {
      cloneUrl: clean([owner, nameOf(repo) + '.git']),
      provider: 'github',
      repoName: nameOf(repo),
      ...(kind === 'tree' && branch ? { branch, ...(rest.length ? { subdir: rest.join('/') } : {}) } : {}),
    };
  }
  if (host === 'gitlab.com') {
    // GitLab groups can be nested: https://gitlab.com/group/sub/repo/-/tree/main/e2e
    const dash = parts.indexOf('-');
    const repoParts = dash >= 0 ? parts.slice(0, dash) : parts;
    if (repoParts.length < 2)
      throw new ImportError('A GitLab link needs the group and the repository, such as https://gitlab.com/group/repo.');
    const [kind, branch, ...rest] = dash >= 0 ? parts.slice(dash + 1) : [];
    const repo = nameOf(repoParts[repoParts.length - 1]);
    return {
      cloneUrl: clean([...repoParts.slice(0, -1), repo + '.git']),
      provider: 'gitlab',
      repoName: repo,
      ...(kind === 'tree' && branch ? { branch, ...(rest.length ? { subdir: rest.join('/') } : {}) } : {}),
    };
  }
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) {
    // https://dev.azure.com/org/project/_git/repo or https://org.visualstudio.com/project/_git/repo
    const git = parts.indexOf('_git');
    if (git < 1 || !parts[git + 1])
      throw new ImportError('An Azure Repos link looks like https://dev.azure.com/organization/project/_git/repository.');
    return { cloneUrl: clean(parts.slice(0, git + 2)), provider: 'azure-devops', repoName: nameOf(parts[git + 1]) };
  }
  if (host === 'bitbucket.org') {
    if (parts.length < 2)
      throw new ImportError('A Bitbucket link needs the workspace and the repository.');
    return { cloneUrl: clean([parts[0], nameOf(parts[1]) + '.git']), provider: 'bitbucket', repoName: nameOf(parts[1]) };
  }
  if (!parts.length)
    throw new ImportError('The link has no repository path.');
  return { cloneUrl: clean(parts), provider: 'other', repoName: nameOf(parts[parts.length - 1]) };
}

/** The user name that each host expects with a token. Git sends both as Basic authentication. */
function tokenUser(provider: GitProvider): string {
  switch (provider) {
    case 'github': return 'x-access-token';
    case 'gitlab': return 'oauth2';
    case 'bitbucket': return 'x-token-auth';
    default: return 'token';
  }
}

/**
 * Settings for the git process. The token goes in through environment variables, so it is
 * never on the command line, in the clone's .git/config or in the output.
 */
export function gitEnvironment(source: GitSource, token?: string): Record<string, string> {
  const settings: Array<[string, string]> = [
    // Never fall back to other transports, also not for redirects or submodules.
    ['protocol.allow', 'never'],
    ['protocol.https.allow', 'always'],
    ['core.symlinks', 'false'],
  ];
  if (token) {
    const basic = Buffer.from(`${tokenUser(source.provider)}:${token}`).toString('base64');
    settings.push(['http.extraHeader', `Authorization: Basic ${basic}`]);
  }
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_CONFIG_COUNT: String(settings.length),
  };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

export interface CloneOptions {
  branch?: string;
  token?: string;
  /** Stops the clone after this many milliseconds. */
  timeoutMs?: number;
}

/** Downloads the newest commit of a repository into an empty or new folder. */
export function cloneRepo(source: GitSource, target: string, options: CloneOptions, onOutput: (text: string) => void): Promise<void> {
  const branch = options.branch || source.branch;
  if (branch && !branchPattern.test(branch))
    throw new ImportError(`"${branch}" is not a valid branch name.`);
  if (fs.existsSync(target) && fs.readdirSync(target).length)
    throw new ImportError(`The folder ${target} is not empty. Choose another folder.`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const token = options.token?.trim();
  const hide = (text: string) => token ? text.split(token).join('***') : text;
  const args = ['clone', '--depth', '1', '--no-recurse-submodules', ...(branch ? ['--branch', branch] : []), '--', source.cloneUrl, target];
  onOutput(`$ git ${args.slice(0, -1).join(' ')} ${path.basename(target)}\n`);
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      env: { ...process.env, ...gitEnvironment(source, token) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 5 * 60_000);
    let errorText = '';
    child.stdout.on('data', data => onOutput(hide(String(data))));
    child.stderr.on('data', data => {
      errorText += String(data);
      onOutput(hide(String(data)));
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(new ImportError(error.message.includes('ENOENT') ? 'Git is not installed. Install it from https://git-scm.com and try again.' : error.message));
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0)
        return resolve();
      const text = hide(errorText);
      if (/Authentication failed|could not read Username|terminal prompts disabled|403|401/i.test(text))
        reject(new ImportError('The repository is private or the token is wrong. Paste a token that can read the repository.'));
      else if (/not found|does not exist|404/i.test(text))
        reject(new ImportError('Repository or branch not found. Check the link and the branch.'));
      else
        reject(new ImportError(`git clone failed: ${text.trim().split('\n').pop() ?? `exit code ${code}`}`));
    });
  });
}

// ---------- Finding the test project ----------

const skipDirs = new Set(['node_modules', '.git', '.venv', 'venv', 'bin', 'obj', 'target', 'dist', 'build', '.idea', '.vs', 'vendor', 'playwright-report', 'test-results']);

/** Folders up to `depth` levels down that have a package file of any supported language. */
export function findProjectDirs(root: string, depth = 3): string[] {
  const found: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names = entries.filter(e => e.isFile()).map(e => e.name);
    if (names.some(n => ['package.json', 'requirements.txt', 'pom.xml', 'Gemfile'].includes(n) || n.endsWith('.csproj')))
      found.push(path.relative(root, dir).split(path.sep).join('/'));
    if (level >= depth)
      return;
    for (const entry of entries) {
      if (entry.isDirectory() && !skipDirs.has(entry.name) && !entry.name.startsWith('.'))
        walk(path.join(dir, entry.name), level + 1);
    }
  };
  walk(root, 0);
  return found;
}

/** Finds files below a folder, skipping installed packages and build output. */
function listFiles(dir: string, limit = 5000): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    if (files.length >= limit)
      return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name) && !entry.name.startsWith('.'))
          walk(path.join(current, entry.name));
      } else if (entry.isFile()) {
        files.push(path.relative(dir, path.join(current, entry.name)).split(path.sep).join('/'));
      }
    }
  };
  walk(dir);
  return files;
}

/** Guesses the design pattern from the folders of the project. */
export function detectPattern(files: string[]): { pattern: PatternId, reason: string } {
  const dirs = new Set(files.flatMap(f => f.split('/').slice(0, -1).map(d => d.toLowerCase())));
  const has = (...names: string[]) => names.some(n => dirs.has(n));
  if (files.some(f => f.endsWith('.feature')))
    return { pattern: 'bdd', reason: 'it has Gherkin .feature files' };
  if (has('features') && has('steps', 'step_definitions', 'stepdefinitions'))
    return { pattern: 'bdd', reason: 'it has features and steps folders' };
  const keywords = has('keywords', 'keyword');
  const testCases = has('test-cases', 'testcases', 'test_cases');
  const pages = has('pages', 'pageobjects', 'page-objects', 'page_objects');
  const data = has('test-data', 'testdata', 'test_data', 'data');
  // An object repository is the mark of keyword tables, also when the project has page objects too.
  if (has('object-repository') && testCases)
    return { pattern: 'keyword-driven', reason: 'it has an object repository and test case tables' };
  if (keywords && pages && (testCases || data))
    return { pattern: 'hybrid', reason: 'it has page objects, keywords and test case or data files' };
  if ((keywords || has('object-repository')) && testCases)
    return { pattern: 'keyword-driven', reason: 'it has keywords and test case tables' };
  if (data)
    return { pattern: 'data-driven', reason: 'it has a test data folder' };
  return { pattern: 'pom', reason: pages ? 'it has a pages folder' : 'no other pattern was found' };
}

/** The packages that tell one framework and language from another. */
function markers(combo: Combo): string[] {
  return combo.packages.map(p => p.name).filter(n => /playwright|selenium/i.test(n));
}

export interface PackageStatus {
  name: string;
  /** The version the project uses, or null when only a range is given. */
  current: string | null;
  /** What the project file says, such as "^1.40.0". */
  spec: string;
  latest?: string;
  /**
   * updated: the package file already asks for the newest version, but the lock file still has
   * the old one; installing applies it.
   */
  status: 'up-to-date' | 'outdated' | 'updated' | 'unknown' | 'missing';
  /** True when the newest version has a higher major version, which can need code changes. */
  major: boolean;
  required: boolean;
}

export interface DetectedProject {
  /** The folder inside the repository, "" for the top folder. */
  path: string;
  combo: Combo;
  /** A config that matches the project, with the versions it uses. */
  config: ProjectConfig;
  notes: string[];
}

/** Works out which framework, language, pattern and packages a project folder uses. */
export function detectProject(dir: string, projectName = path.basename(dir)): DetectedProject | null {
  let best: { combo: Combo, score: number } | null = null;
  for (const combo of combos) {
    const registry = registryOf(combo);
    let manifest;
    try {
      manifest = readManifest(dir, registry);
    } catch {
      continue;
    }
    if (!manifest)
      continue;
    const present = (name: string) => manifest.packages.has(normalizeName(registry, name));
    if (!markers(combo).some(present))
      continue;
    // Prefer the combo whose required packages are most present: TypeScript over JavaScript
    // when typescript is there, for example.
    const score = combo.packages.filter(p => present(p.name)).length / combo.packages.length + combo.packages.filter(p => present(p.name)).length / 100;
    if (!best || score > best.score)
      best = { combo, score };
  }
  if (!best)
    return null;
  const combo = best.combo;
  const registry = registryOf(combo);
  const manifest = readManifest(dir, registry)!;
  const files = listFiles(dir);
  const notes: string[] = [];

  const guess = detectPattern(files);
  let pattern = guess.pattern;
  if (!combo.patterns.some(p => p.id === pattern)) {
    notes.push(`The project looks ${guess.pattern} (${guess.reason}), which this tool supports for ${combo.languageLabel} later. It is treated as page objects for now.`);
    pattern = 'pom';
  } else {
    notes.push(`Design pattern: ${guess.pattern}, because ${guess.reason}.`);
  }

  const packages: Record<string, string> = {};
  for (const pkg of allPackages(combo)) {
    const declared = manifest.packages.get(normalizeName(registry, pkg.name));
    if (declared)
      packages[pkg.name] = declared.version && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(declared.version) ? declared.version : pkg.fallbackVersion;
  }
  // An extra is on when all of its packages are there, or for those with files, when its file is.
  const inFile = (pattern: RegExp, text?: RegExp) => files.some(f => pattern.test(f) && (!text || text.test(fs.readFileSync(path.join(dir, f), 'utf8'))));
  const extras = combo.extras.filter(extra => {
    switch (extra.id) {
      case 'saved-login': return inFile(/(^|\/)support\/saved_?session\.\w+$/i);
      case 'api-tests': return inFile(/(^|\/)support\/api_?client\.\w+$/i);
      case 'remote-browsers': return inFile(/^(conftest\.py|playwright\.config\.[jt]s)$|(^|\/)support\/(remote_?browser|browserfactory)\.\w+$/i, /REMOTE_URL/);
      case 'docker': return inFile(/^Dockerfile$/);
      case 'jenkins': return inFile(/^Jenkinsfile$/);
      case 'gitlab-ci': return inFile(/^\.gitlab-ci\.yml$/);
    }
    if (extra.packages.length)
      return extra.packages.every(p => manifest.packages.has(normalizeName(registry, p.name)));
    if (extra.id === 'github-actions')
      return fs.existsSync(path.join(dir, '.github', 'workflows'));
    if (extra.id === 'azure-pipelines')
      return fs.existsSync(path.join(dir, 'azure-pipelines.yml'));
    return false;
  }).map(e => e.id);

  const name = projectName.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100) || 'imported-tests';
  const result = validateConfig({
    schemaVersion: 1,
    framework: combo.framework,
    language: combo.language,
    runner: combo.runner,
    pattern,
    samples: fs.existsSync(path.join(dir, 'demo-site')),
    projectName: name,
    packages,
    extras,
    browsers: combo.defaultBrowsers,
  });
  if (!result.config)
    return null;
  return { path: '', combo, config: result.config, notes };
}

/** Finds every test project in a repository folder, best match first. */
export function detectProjects(root: string): DetectedProject[] {
  const detected: DetectedProject[] = [];
  for (const rel of findProjectDirs(root)) {
    const project = detectProject(path.join(root, rel), rel ? path.basename(rel) : path.basename(root));
    if (project)
      detected.push({ ...project, path: rel });
  }
  // Shallow folders first: the top folder is most likely the test project.
  return detected.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
}

/** Compares the versions the project uses with the newest ones in the registry. */
export async function packageReport(project: DetectedProject, dir: string): Promise<PackageStatus[]> {
  const registry = registryOf(project.combo);
  const manifest = readManifest(dir, registry);
  const wanted = allPackages(project.combo).filter(p =>
    project.combo.packages.some(q => q.name === p.name) || manifest?.packages.has(normalizeName(registry, p.name)));
  return Promise.all(wanted.map(async pkg => {
    const declared = manifest?.packages.get(normalizeName(registry, pkg.name));
    const latest = (await getVersions(pkg)).latest;
    const required = project.combo.packages.some(q => q.name === pkg.name);
    if (!declared)
      return { name: pkg.name, current: null, spec: '', latest, required, status: 'missing' as const, major: false };
    const inFile = versionFromSpec(declared.spec);
    const current = declared.version;
    const status = current === latest ? 'up-to-date' as const
      : inFile === latest ? 'updated' as const
      : current === null ? 'unknown' as const
      : 'outdated' as const;
    const majorOf = (v: string | null) => Number(/^\d+/.exec(v ?? '')?.[0] ?? NaN);
    const major = status === 'outdated' && majorOf(latest) > majorOf(current);
    return { name: pkg.name, current, spec: declared.spec, latest, required, status, major };
  }));
}

/**
 * A config that asks for the newest versions of the packages the project uses (and the required
 * ones). With "packages" locked, updateProject sets every version that differs.
 */
export function latestConfig(project: DetectedProject, report: PackageStatus[]): ProjectConfig {
  const packages: Record<string, string> = {};
  for (const row of report) {
    if (row.latest)
      packages[row.name] = row.latest;
  }
  return {
    ...project.config,
    packages,
    standard: { name: 'Newest versions', locked: ['packages'], versionRanges: {} },
  };
}

/**
 * The setup and test commands for an imported project. They are the ones the tool uses for
 * its own projects, except that Node.js projects without a "test" script run the runner directly.
 */
export function importedPlan(project: DetectedProject, dir: string): ProjectPlan {
  const plan = buildPlan(project.config, project.combo);
  let testCommand = plan.testCommand;
  const setupCommands = [...plan.setupCommands];
  if (registryOf(project.combo) === 'npm') {
    let scripts: Record<string, string> = {};
    try {
      scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts ?? {};
    } catch {
      // A broken package.json shows up when npm install runs.
    }
    if (!scripts.test) {
      // playwright-bdd first turns the feature files into tests.
      if (project.config.packages['playwright-bdd'])
        setupCommands.push({ label: 'Turn the feature files into tests', command: 'npx', args: ['bddgen'] });
      testCommand = project.combo.framework === 'playwright'
        ? { label: 'Run the tests', command: 'npx', args: ['playwright', 'test'] }
        : { label: 'Run the tests', command: 'npx', args: ['mocha'] };
    }
  }
  return { files: [], setupCommands, testCommand };
}
