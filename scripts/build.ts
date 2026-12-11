import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const uiDir = path.join(root, 'packages/core/ui');

for (const framework of ['playwright', 'selenium']) {
  const pkgDir = path.join(root, `packages/${framework}-initializr`);
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const dist = path.join(pkgDir, 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  await build({
    entryPoints: [path.join(pkgDir, 'src/cli.ts')],
    outfile: path.join(dist, 'cli.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    banner: { js: '#!/usr/bin/env node' },
    define: { TOOL_VERSION: JSON.stringify(pkg.version) },
    logLevel: 'warning',
  });
  fs.cpSync(uiDir, path.join(dist, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'));
  console.log(`Built ${pkg.name} ${pkg.version}`);
}

// The VS Code extension runs the same server inside VS Code, so it bundles core and the UI.
{
  const extDir = path.join(root, 'packages/vscode');
  const pkg = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));
  const dist = path.join(extDir, 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  await build({
    entryPoints: [path.join(extDir, 'src/extension.ts')],
    outfile: path.join(dist, 'extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    define: { EXTENSION_VERSION: JSON.stringify(pkg.version) },
    logLevel: 'warning',
  });
  fs.cpSync(uiDir, path.join(dist, 'ui'), { recursive: true });
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(extDir, 'LICENSE'));
  console.log(`Built the VS Code extension ${pkg.version}`);
}
