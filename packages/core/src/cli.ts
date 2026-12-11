import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { combosFor, findCombo } from './catalog.ts';
import { checkProject, updateProject } from './check.ts';
import { checkAgainstStandard, defaultConfig, schemaUrl, validateConfig } from './config.ts';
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

Options:
  --port <number>   Port for the setup page (default: a free port)
  --no-open         Do not open the browser; print the address only
  --preset <source> Team standard to start from and to enforce (file or https:// URL)
  --out <folder>    Folder in which to create the project (default: the current folder)
  --install         After creating the project, run its setup commands
  --test            After setting up, run the sample tests (implies --install)
  --dir <folder>    Project to check or update (default: the current folder)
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
        'json': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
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
  const server = await startServer({ framework: o.framework, uiDir: o.uiDir, port, toolName: o.toolName, toolVersion: o.toolVersion, preset });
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
