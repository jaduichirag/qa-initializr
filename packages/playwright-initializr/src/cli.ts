import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../../core/src/cli.ts';

declare const TOOL_VERSION: string;

const here = path.dirname(fileURLToPath(import.meta.url));
// The build puts the UI files next to cli.js. When this file runs from source, use the core UI folder.
const uiDir = typeof TOOL_VERSION === 'undefined' ? path.join(here, '../../core/ui') : path.join(here, 'ui');

process.exitCode = await runCli({
  framework: 'playwright',
  toolName: 'playwright-initializr',
  toolVersion: typeof TOOL_VERSION === 'undefined' ? 'dev' : TOOL_VERSION,
  uiDir,
});
