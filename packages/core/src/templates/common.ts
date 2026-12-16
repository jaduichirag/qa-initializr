import { suitesReadme } from '../suites.ts';
import { optionsEnv, optionsReadme } from './options.ts';
import { pipelinesReadme } from './pipelines.ts';
import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';

export const demoUser = 'demo';
export const demoPassword = 'demo123';
export const successText = 'You are logged in.';
export const errorText = 'Wrong username or password.';

/**
 * A small login page that ships with every project, so the sample tests pass without
 * a network connection. Set BASE_URL to test your own app instead.
 */
export function demoLoginPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Demo login</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 360px; margin: 48px auto; }
    label, input, button { display: block; width: 100%; margin-top: 8px; }
    input, button { padding: 8px; box-sizing: border-box; }
    button { margin-top: 16px; }
    #message { margin-top: 16px; }
    label.inline { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
    label.inline input { width: auto; margin: 0; }
  </style>
</head>
<body>
  <h1>Demo login</h1>
  <p>This page is part of your project. The sample tests log in here.</p>
  <form id="login-form">
    <label for="username">Username</label>
    <input id="username" name="username" autocomplete="username">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password">
    <label class="inline"><input id="remember" name="remember" type="checkbox"> Remember me</label>
    <button type="submit">Log in</button>
  </form>
  <p id="message" role="status"></p>
  <script>
    document.getElementById('login-form').addEventListener('submit', event => {
      event.preventDefault();
      const ok = document.getElementById('username').value === '${demoUser}' &&
          document.getElementById('password').value === '${demoPassword}';
      document.getElementById('message').textContent = ok ? '${successText}' : '${errorText}';
    });
  </script>
</body>
</html>
`;
}

export function has(config: ProjectConfig, extra: string): boolean {
  return config.extras.includes(extra);
}

export function envExample(config: ProjectConfig): string {
  return (!samplesOn(config) ? `# Copy this file to .env and change the values.
# The address of your app.
BASE_URL=${yourAppUrl}
` : `# Copy this file to .env and change the values.
# Leave BASE_URL empty to test the demo login page in demo-site/.
BASE_URL=
`) + optionsEnv(config);
}

/** Whether the project gets the demo site and the sample tests. */
export function samplesOn(config: ProjectConfig): boolean {
  return config.samples !== false;
}

/** The address that an empty framework opens until BASE_URL is set. */
export const yourAppUrl = 'http://localhost:3000/';

/** Files that only the samples need: the demo site and the login page and tests. */
export function isSampleFile(path: string): boolean {
  return /(^|\/)demo-site\/|(^|\/)[^/]*login[^/]*$/i.test(path);
}

/**
 * Collects the files of a project. Without samples it drops the demo site and the sample
 * page and tests, and keeps each emptied folder with a .gitkeep file.
 */
export function fileCollector(config: ProjectConfig) {
  const files: PlannedFile[] = [];
  const keep = new Set<string>();
  const add = (path: string, content: string) => {
    if (!samplesOn(config) && isSampleFile(path)) {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (dir && !dir.startsWith('demo-site'))
        keep.add(dir);
      return;
    }
    files.push({ path, content });
  };
  /** Adds .gitkeep to folders that lost all their files. Call it before writing the README. */
  const finish = () => {
    for (const dir of keep) {
      if (!files.some(f => f.path.startsWith(dir + '/')))
        files.push({ path: `${dir}/.gitkeep`, content: '' });
    }
  };
  return { files, add, finish };
}

/** The README sentence about testing your own app. */
export function baseUrlNote(config: ProjectConfig, gotoName: string): string {
  const set = has(config, 'dotenv') ? 'copy `.env.example` to `.env` and set `BASE_URL`' : 'set the `BASE_URL` environment variable';
  return samplesOn(config)
    ? `To test your own app, ${set}. Then change the path in \`${gotoName}\`.`
    : `Set the address of your app: ${set}. Until then the tests open ${yourAppUrl}.`;
}

interface ReadmeParts {
  setup: string[];
  test: string;
  layout: string;
  baseUrlNote: string;
  /** A section that explains the design pattern. Without it, the README explains page objects. */
  pattern?: string;
}

/** Draws the folders and files of a project as a tree, leaving out CI and tool files. */
export function layoutFromFiles(paths: string[]): string {
  const root: Record<string, any> = {};
  for (const path of paths) {
    if (/^\.|README\.md$|\.gitignore$|azure-pipelines\.yml$|^(Jenkinsfile|Dockerfile|compose\.yaml)$/.test(path))
      continue;
    let node = root;
    // A .gitkeep file only keeps an empty folder; show the folder.
    const parts = path.split('/').filter(part => part !== '.gitkeep');
    parts.forEach((part, i) => {
      node = node[i === parts.length - 1 ? part : part + '/'] ??= {};
    });
  }
  const lines: string[] = [];
  const walk = (node: Record<string, any>, indent: string) => {
    const names = Object.keys(node).sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
    // Files at the top level first, as people look for the config files there.
    const ordered = indent ? names : [...names.filter(n => !n.endsWith('/')), ...names.filter(n => n.endsWith('/'))];
    for (const name of ordered) {
      lines.push(indent + name);
      if (name.endsWith('/'))
        walk(node[name], indent + '  ');
    }
  };
  walk(root, '');
  return lines.join('\n');
}

export function projectReadme(config: ProjectConfig, combo: Combo, parts: ReadmeParts): string {
  const extras = combo.extras.filter(e => config.extras.includes(e.id));
  return `# ${config.projectName}

${combo.framework === 'playwright' ? 'Playwright' : 'Selenium'} tests in ${combo.languageLabel} with ${combo.runnerLabel}.
Created with ${combo.framework}-initializr.

## Set up

\`\`\`
${parts.setup.join('\n')}
\`\`\`

## Run the tests

\`\`\`
${parts.test}
\`\`\`

${samplesOn(config) ? 'The sample tests open \`demo-site/login.html\`, a small login page that is part of this project.\n' : 'This is an empty framework: add your page objects and tests to the folders below.\n'}${parts.baseUrlNote}

## Layout

\`\`\`
${parts.layout.trim()}
\`\`\`

${parts.pattern ? '' : `- The pages folder has one class for each page of the app (page object model). Tests use these classes and do not use locators directly.
- The tests folder has the tests.
`}${samplesOn(config) ? '- \`demo-site/\` has the demo page. Delete it when your tests use your own app.\n' : ''}${parts.pattern ? `\n${parts.pattern}` : ''}
${suitesReadme(config)}${extras.length ? `\n## Extras\n\n${extras.map(e => `- **${e.label}:** ${e.description}`).join('\n')}\n` : ''}${optionsReadme(config)}${pipelinesReadme(config)}
## Browsers

${config.browsers.join(', ')}
`;
}

export interface CiSteps {
  /** Steps for GitHub Actions, as YAML lines below "steps:". */
  github: string;
  /** Steps for Azure Pipelines, as YAML lines below "steps:". */
  azure: string;
}

export function githubWorkflow(steps: string): string {
  return `name: tests

on:
  push:
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    env:
      CI: true
    steps:
      - uses: actions/checkout@v4
${steps}`;
}

export function azurePipeline(steps: string): string {
  return `trigger:
  - main

pool:
  vmImage: ubuntu-latest

variables:
  CI: true

steps:
${steps}`;
}
