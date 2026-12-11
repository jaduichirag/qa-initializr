import type { Combo, ProjectConfig } from '../types.ts';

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

export function envExample(): string {
  return `# Copy this file to .env and change the values.
# Leave BASE_URL empty to test the demo login page in demo-site/.
BASE_URL=
`;
}

interface ReadmeParts {
  setup: string[];
  test: string;
  layout: string;
  baseUrlNote: string;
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

The sample tests open \`demo-site/login.html\`, a small login page that is part of this project.
${parts.baseUrlNote}

## Layout

\`\`\`
${parts.layout.trim()}
\`\`\`

- The pages folder has one class for each page of the app (page object model). Tests use these classes and do not use locators directly.
- The tests folder has the tests.
- \`demo-site/\` has the demo page. Delete it when your tests use your own app.
${extras.length ? `\n## Extras\n\n${extras.map(e => `- **${e.label}:** ${e.description}`).join('\n')}\n` : ''}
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
