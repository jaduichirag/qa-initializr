import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { combosFor } from './catalog.ts';
import { defaultConfig, validateConfig } from './config.ts';
import { buildPlan, commandLine } from './plan.ts';
import { ProjectError, runSetup, writeProject } from './project.ts';
import { startServer } from './server.ts';
import type { Framework } from './types.ts';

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

Options:
  --port <number>   Port for the setup page (default: a free port)
  --no-open         Do not open the browser; print the address only
  --out <folder>    Folder in which to create the project (default: the current folder)
  --install         After creating the project, run its setup commands
  --test            After setting up, run the sample tests (implies --install)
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
    console.log(JSON.stringify(defaultConfig(combo), null, 2));
    return 0;
  }

  if (values.config) {
    let input: unknown;
    try {
      input = JSON.parse(fs.readFileSync(values.config, 'utf8'));
    } catch (error) {
      console.error(`Could not read ${values.config}: ${(error as Error).message}`);
      return 2;
    }
    const { config, combo, errors } = validateConfig(input, o.framework);
    if (!config || !combo) {
      console.error(`${values.config} is not a valid config:\n- ${errors.join('\n- ')}`);
      return 2;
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
      const ok = await runSetup(plan, projectDir, !!values.test, text => process.stdout.write(text));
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
  const server = await startServer({ framework: o.framework, uiDir: o.uiDir, port, toolName: o.toolName, toolVersion: o.toolVersion });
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
