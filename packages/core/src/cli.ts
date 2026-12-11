import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { installJavaTools, useInstalledTools } from './tools.ts';
import { combosFor, findCombo } from './catalog.ts';
import { checkProject, updateProject } from './check.ts';
import { checkAgainstStandard, defaultConfig, schemaUrl, validateConfig } from './config.ts';
import { cloneRepo, detectProject, detectProjects, importedPlan, latestConfig, localProjectDir, looksLikeUrl, packageReport, parseGitUrl } from './import.ts';
import { scanProject, type ProjectScan } from './scan.ts';
import { buildPlan, commandLine } from './plan.ts';
import { ProjectError, runSetup, writeProject } from './project.ts';
import { startServer } from './server.ts';
import type { Framework, ProjectConfig } from './types.ts';

export interface CliOptions {
  framework: Framework;
  toolName: string;
  toolVersion: string;
  uiDir: string;
}

function openBrowser(url: string) {
  const [command, args] = process.platform === 'win32'
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

/** Reads a config from a file, or from an https address. */
export async function loadConfigSource(source: string): Promise<unknown> {
  let text: string;
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !local)
      throw new Error('Use an https:// address, so nobody can change the standard on the way.');
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
    if (!response.ok)
      throw new Error(`${url.href} answered ${response.status}.`);
    text = await response.text();
  } else {
    text = fs.readFileSync(source, 'utf8');
  }
  if (text.length > 1_000_000)
    throw new Error('The config is larger than 1 MB.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('The config is not valid JSON.');
  }
}

function help(o: CliOptions): string {
  const languages = combosFor(o.framework).map(c => c.language).join(', ');
  return `${o.toolName} ${o.toolVersion}

Usage:
  ${o.toolName}
      Open the setup page in your browser.
  ${o.toolName} --config qa-standard.json [--out folder] [--install] [--test]
      Create a project from a saved config, without the browser.
  ${o.toolName} --example <language>
      Print a starter config. Languages: ${languages}.
  ${o.toolName} --preset <file or https URL>
      Open the setup page with a team standard. Its locked choices cannot be changed.
  ${o.toolName} --check --preset <file or https URL> [--dir folder] [--json]
      Check an existing project against a team standard. Exits with 1 when it breaks a rule.
  ${o.toolName} --update --preset <file or https URL> [--dir folder] [--dry-run]
      Change the versions of an existing project so it follows the standard.
  ${o.toolName} --import <https Git URL or local folder> [--branch name] [--out folder] [--update] [--install] [--test] [--json]
      Download a test project from GitHub, Azure Repos, GitLab or Bitbucket, or open a folder on this
      computer. Find its framework, language and design pattern, and compare its packages with the
      newest versions.
      For a private repository, set the QA_GIT_TOKEN environment variable to a token that can read it.
  ${o.toolName} --install-java
      Install Java 21 and Maven for Java projects, in your user folder (no administrator needed),
      and set JAVA_HOME and PATH for your account.

Options:
  --port <number>   Port for the setup page (default: a free port)
  --no-open         Do not open the browser; print the address only
  --preset <source> Team standard to start from and to enforce (file or https:// URL)
  --out <folder>    Folder in which to create the project (default: the current folder)
  --install         After creating the project, run its setup commands
  --test            After setting up, run the sample tests (implies --install)
  --dir <folder>    Project to check or update (default: the current folder)
  --branch <name>   With --import, the branch to download (default: the repository's default)
  --update          With --import, set every package to its newest version
  --json            With --check, print the findings as JSON
  --dry-run         With --update, show the changes without writing them
  -h, --help        Show this help
  -v, --version     Show the version
`;
}

export async function runCli(o: CliOptions, argv = process.argv.slice(2)): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        'port': { type: 'string' },
        'no-open': { type: 'boolean' },
        'config': { type: 'string' },
        'out': { type: 'string' },
        'install': { type: 'boolean' },
        'test': { type: 'boolean' },
        'example': { type: 'string' },
        'preset': { type: 'string' },
        'check': { type: 'boolean' },
        'update': { type: 'boolean' },
        'dir': { type: 'string' },
        'import': { type: 'string' },
        'branch': { type: 'string' },
        'json': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        'install-java': { type: 'boolean' },
        'help': { type: 'boolean', short: 'h' },
        'version': { type: 'boolean', short: 'v' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${help(o)}`);
    return 2;
  }

  if (values.help) {
    console.log(help(o));
    return 0;
  }
  if (values.version) {
    console.log(o.toolVersion);
    return 0;
  }
  // Java and Maven that this tool installed before are used without a new terminal.
  useInstalledTools();
  if (values['install-java']) {
    try {
      return await installJavaTools(text => process.stdout.write(text)) ? 0 : 1;
    } catch (error) {
      console.error(`Could not install Java and Maven: ${(error as Error).message}`);
      return 1;
    }
  }
  if (values.example !== undefined) {
    const combo = combosFor(o.framework).find(c => c.language === values.example);
    if (!combo) {
      console.error(`No ${o.framework} template for "${values.example}". Choose from: ${combosFor(o.framework).map(c => c.language).join(', ')}.`);
      return 2;
    }
    // The example includes the demo site and sample tests, so --test has something to run.
    console.log(JSON.stringify({ $schema: schemaUrl, ...defaultConfig(combo), samples: true }, null, 2));
    return 0;
  }

  let preset: ProjectConfig | undefined;
  if (values.preset) {
    try {
      const result = validateConfig(await loadConfigSource(values.preset));
      if (!result.config)
        throw new Error(`It is not a valid config:\n- ${result.errors.join('\n- ')}`);
      preset = result.config;
    } catch (error) {
      console.error(`Could not use the preset ${values.preset}: ${(error as Error).message}`);
      return 2;
    }
  }

  if (values.import !== undefined)
    return runImport(values.import, { branch: values.branch, out: values.out ?? '.', update: !!values.update, install: !!values.install || !!values.test, test: !!values.test, json: !!values.json });

  if (values.check || values.update) {
    if (!preset) {
      console.error(`--${values.check ? 'check' : 'update'} needs --preset with the standard (a file or an https:// URL).`);
      return 2;
    }
    return values.check ? runCheck(preset, values.dir ?? '.', !!values.json) : runUpdate(preset, values.dir ?? '.', !!values['dry-run']);
  }

  if (values.config) {
    let input: unknown;
    try {
      input = await loadConfigSource(values.config);
    } catch (error) {
      console.error(`Could not read ${values.config}: ${(error as Error).message}`);
      return 2;
    }
    const { config, combo, errors } = validateConfig(input);
    if (!config || !combo) {
      console.error(`${values.config} is not a valid config:\n- ${errors.join('\n- ')}`);
      return 2;
    }
    const broken = preset ? checkAgainstStandard(preset, config) : [];
    if (broken.length) {
      console.error(`${values.config} does not follow the preset:\n- ${broken.join('\n- ')}`);
      return 1;
    }
    const plan = buildPlan(config, combo);
    let projectDir: string;
    try {
      projectDir = writeProject(plan, values.out ?? '.', config.projectName);
    } catch (error) {
      if (error instanceof ProjectError) {
        console.error(error.message);
        return 1;
      }
      throw error;
    }
    console.log(`Created ${projectDir} (${plan.files.length} files).`);
    if (values.install || values.test) {
      const runTests = !!values.test && config.samples;
      if (values.test && !config.samples)
        console.log('This project has no sample tests ("samples": false), so --test only installs it.');
      const ok = await runSetup(plan, projectDir, runTests, text => process.stdout.write(text));
      return ok ? 0 : 1;
    }
    console.log(`\nNext steps:\n  cd ${path.relative(process.cwd(), projectDir) || '.'}\n${[...plan.setupCommands, plan.testCommand].map(c => `  ${commandLine(c)}`).join('\n')}`);
    return 0;
  }

  const port = values.port ? Number(values.port) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`--port must be a number from 0 to 65535.`);
    return 2;
  }
  // The token is kept between starts, so an open page still works after a restart.
  // QA_INITIALIZR_NEW_TOKEN=1 makes a new one each time.
  const tokenFile = process.env.QA_INITIALIZR_NEW_TOKEN ? undefined : path.join(os.homedir(), '.qa-initializr', 'token');
  const server = await startServer({ framework: o.framework, uiDir: o.uiDir, port, toolName: o.toolName, toolVersion: o.toolVersion, preset, tokenFile });
  console.log(`${o.toolName} is running at:\n\n  ${server.url}\n\nPress Ctrl+C to stop.`);
  if (!values['no-open'])
    openBrowser(server.url);
  await new Promise<void>(resolve => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await server.close();
  return 0;
}

/** Escapes text for a GitHub Actions workflow command. */
function escapeAnnotation(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function runCheck(preset: ProjectConfig, dir: string, json: boolean): number {
  const combo = findCombo(preset.framework, preset.language, preset.runner)!;
  const { findings } = checkProject(preset, combo, dir);
  const errors = findings.filter(f => f.level === 'error');
  if (json) {
    console.log(JSON.stringify({ ok: !errors.length, standard: preset.standard?.name ?? null, findings }, null, 2));
    return errors.length ? 1 : 0;
  }
  const name = preset.standard?.name ? `"${preset.standard.name}"` : 'the config';
  if (!findings.length) {
    console.log(`The project follows ${name}.`);
    return 0;
  }
  for (const f of findings) {
    console.log(`${f.level === 'error' ? 'ERROR  ' : 'warning'}  ${f.file}: ${f.message}`);
    // On GitHub Actions, the findings also show up on the pull request.
    if (process.env.GITHUB_ACTIONS === 'true') {
      const file = path.relative(process.cwd(), path.join(dir, f.file)).replaceAll('\\', '/');
      console.log(`::${f.level} file=${escapeAnnotation(file)}::${escapeAnnotation(f.message)}`);
    }
  }
  const warnings = findings.length - errors.length;
  console.log(`\n${errors.length} error(s), ${warnings} warning(s) against ${name}.`);
  if (errors.length)
    console.log('Run the same command with --update instead of --check to fix the versions.');
  return errors.length ? 1 : 0;
}

function runUpdate(preset: ProjectConfig, dir: string, dryRun: boolean): number {
  const combo = findCombo(preset.framework, preset.language, preset.runner)!;
  const result = updateProject(preset, combo, dir, dryRun);
  if (!result.changes.length && !result.manual.length) {
    console.log('Nothing to change: the project follows the standard.');
    return 0;
  }
  if (result.changes.length) {
    console.log(dryRun ? 'Would change:' : 'Changed:');
    for (const change of result.changes)
      console.log(`  ${change}`);
  }
  if (result.manual.length) {
    console.log('\nPlease do these by hand:');
    for (const item of result.manual)
      console.log(`  ${item}`);
  }
  if (result.changes.length && !dryRun)
    console.log(`\nNow run: ${result.installCommand}`);
  return result.manual.length ? 1 : 0;
}

interface ImportOptions {
  branch?: string;
  out: string;
  update: boolean;
  install: boolean;
  test: boolean;
  json: boolean;
}

/** The scan of a project as short lines, for the terminal. */
function scanSummary(scan: ProjectScan): string[] {
  const tests = scan.tests.scenarioCount
    ? `${scan.tests.scenarioCount} scenarios in ${scan.tests.fileCount ? `${scan.tests.fileCount} test files and ` : ''}feature files`
    : `${scan.tests.testCount} tests in ${scan.tests.fileCount} files`;
  return [
    `Tests: ${tests}`,
    scan.folders.length ? `Folders: ${scan.folders.map(f => `${f.name} (${f.files})`).join(', ')}` : '',
    `Packages: ${scan.dependencies.length}${scan.dependencyFile ? ` in ${scan.dependencyFile}` : ''}`,
    scan.baseUrl ? `Base URL: ${scan.baseUrl} (${scan.baseUrlFile})` : '',
    scan.browsers.length ? `${scan.browserKind === 'projects' ? 'Test projects' : 'Browsers'}: ${scan.browsers.join(', ')}` : '',
    scan.ci.length ? `CI: ${scan.ci.join(', ')}` : '',
    scan.reports.length ? `Reports: ${scan.reports.join(', ')}` : '',
    `Needs: ${scan.tools.map(t => `${t.name}${t.found ? '' : ' (not found)'}`).join(', ')}`,
    scan.installedHint,
  ].filter(Boolean);
}

async function runImport(link: string, options: ImportOptions): Promise<number> {
  let target: string;
  let subdir = '';
  if (looksLikeUrl(link)) {
    let source;
    try {
      source = parseGitUrl(link);
    } catch (error) {
      console.error((error as Error).message);
      return 2;
    }
    target = path.resolve(options.out, source.repoName);
    subdir = source.subdir ?? '';
    const log = (text: string) => {
      if (!options.json)
        process.stdout.write(text);
    };
    try {
      await cloneRepo(source, target, { branch: options.branch, token: process.env.QA_GIT_TOKEN }, log);
    } catch (error) {
      console.error((error as Error).message);
      return 1;
    }
  } else {
    // A folder on this computer: use it where it is.
    try {
      target = localProjectDir(link);
    } catch (error) {
      console.error((error as Error).message);
      return 2;
    }
  }
  let projects = detectProjects(target);
  if (subdir)
    projects = projects.filter(p => p.path === subdir || p.path.startsWith(subdir + '/'));
  if (!projects.length) {
    console.error(`No Playwright or Selenium test project found in ${target}.`);
    return 1;
  }
  const results = [];
  for (const project of projects) {
    const dir = path.join(target, project.path);
    let packages = await packageReport(project, dir);
    let update;
    if (options.update) {
      update = updateProject(latestConfig(project, packages), project.combo, dir);
      packages = await packageReport(detectProject(dir) ?? project, dir);
    }
    const scan = scanProject(dir, project.combo, project.config);
    results.push({ path: project.path || '.', dir, combo: project.combo.id, pattern: project.config.pattern, notes: project.notes, scan, packages, update });
  }
  if (options.json) {
    console.log(JSON.stringify({ repoDir: target, projects: results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`\nFound ${r.combo} (${r.pattern}) in ${r.path}`);
      for (const note of r.notes)
        console.log(`  ${note}`);
      for (const line of scanSummary(r.scan))
        console.log(`  ${line}`);
      for (const p of r.packages) {
        const mark = p.status === 'up-to-date' ? 'ok      ' : p.status === 'outdated' ? 'update  ' : p.status === 'missing' ? 'missing ' : '?       ';
        console.log(`  ${mark}${p.name} ${p.current ?? p.spec ?? '-'}${p.status === 'up-to-date' ? '' : ` -> ${p.latest}`}`);
      }
      if (r.update) {
        for (const change of r.update.changes)
          console.log(`  changed: ${change}`);
        for (const manual of r.update.manual)
          console.log(`  to do: ${manual}`);
      }
    }
  }
  if (options.install) {
    const first = projects[0];
    const dir = path.join(target, first.path);
    if (projects.length > 1)
      console.log(`\nSetting up the first project only: ${first.path || '.'}`);
    const ok = await runSetup(importedPlan(first, dir), dir, options.test, text => process.stdout.write(text));
    return ok ? 0 : 1;
  }
  return 0;
}
