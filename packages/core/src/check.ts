import fs from 'node:fs';
import path from 'node:path';
import { basePackages } from './catalog.ts';
import { attribute, findCsproj, gemLine, mavenEntries, normalizeName, packageReferencePattern, readManifest, requirementLine } from './manifest.ts';
import type { ProjectManifest } from './manifest.ts';
import type { Combo, ProjectConfig, Registry } from './types.ts';
import { satisfies } from './versions.ts';

export interface Finding {
  level: 'error' | 'warning';
  /** The file the finding is about, relative to the project folder. */
  file: string;
  message: string;
  /** The package the finding is about, if any. */
  pkg?: string;
}

export interface CheckResult {
  findings: Finding[];
  /** False when the project folder has no package file for this language. */
  found: boolean;
}

const manifestFile: Record<Registry, string> = {
  'npm': 'package.json',
  'pypi': 'requirements.txt',
  'maven': 'pom.xml',
  'nuget': '*.csproj',
  'rubygems': 'Gemfile',
};

const installCommands: Record<Registry, string> = {
  'npm': 'npm install',
  'pypi': 'python -m pip install -r requirements.txt',
  'maven': 'mvn -B test-compile',
  'nuget': 'dotnet restore',
  'rubygems': 'bundle install',
};

/**
 * The commands to run after an update. Each Playwright version needs its own browser builds,
 * so Playwright for Node.js and Python must install them again. Java and C# do it on the next run.
 */
export function installHint(combo: Combo, config: ProjectConfig): string {
  const install = installCommands[registryOf(combo)];
  if (combo.framework !== 'playwright')
    return install;
  if (combo.language === 'typescript' || combo.language === 'javascript')
    return `${install} && npx playwright install ${config.browsers.join(' ')}`;
  if (combo.language === 'python')
    return `${install} && python -m playwright install ${config.browsers.join(' ')}`;
  return install;
}

export function registryOf(combo: Combo): Registry {
  return combo.packages[0].registry;
}

/** What the standard wants for one package of the project. */
interface Wanted {
  name: string;
  version: string;
  required: boolean;
  range?: string;
}

function wantedPackages(standardConfig: ProjectConfig, combo: Combo): Wanted[] {
  const ranges = standardConfig.standard?.versionRanges ?? {};
  return Object.entries(standardConfig.packages).map(([name, version]) => ({
    name,
    version,
    required: basePackages(combo, standardConfig.pattern).some(p => p.name === name),
    range: ranges[name],
  }));
}

/** Compares an existing project with a config or team standard. */
export function checkProject(standardConfig: ProjectConfig, combo: Combo, dir: string): CheckResult {
  const registry = registryOf(combo);
  const manifest = readManifest(dir, registry);
  if (!manifest) {
    return {
      found: false,
      findings: [{ level: 'error', file: manifestFile[registry], message: `No ${manifestFile[registry]} in ${path.resolve(dir)}. Is this a ${combo.languageLabel} project?` }],
    };
  }
  return { found: true, findings: compare(standardConfig, combo, manifest) };
}

function compare(standardConfig: ProjectConfig, combo: Combo, manifest: ProjectManifest): Finding[] {
  const standard = standardConfig.standard;
  const lockPackages = !!standard?.locked.includes('packages');
  const lockExtras = !!standard?.locked.includes('extras');
  const findings: Finding[] = [];
  const registry = manifest.registry;

  for (const want of wantedPackages(standardConfig, combo)) {
    const declared = manifest.packages.get(normalizeName(registry, want.name));
    if (!declared) {
      if (want.required || lockExtras)
        findings.push({ level: 'error', file: manifest.file, pkg: want.name, message: `${want.name} is missing. The standard uses ${want.version}.` });
      else
        findings.push({ level: 'warning', file: manifest.file, pkg: want.name, message: `${want.name} is part of the standard, but the project does not use it.` });
      continue;
    }
    if (declared.version === null) {
      // Only a rule on this package makes its version matter.
      if (!want.range && !lockPackages && standard)
        continue;
      findings.push({ level: 'warning', file: declared.file, pkg: want.name, message: `Cannot tell which version of ${want.name} the project uses (it says "${declared.spec || 'any'}"). Pin a version so it can be checked.` });
      continue;
    }
    if (want.range && !satisfies(declared.version, want.range))
      findings.push({ level: 'error', file: declared.file, pkg: want.name, message: `${want.name} ${declared.version} is outside the allowed range "${want.range}".` });
    else if (lockPackages && declared.version !== want.version)
      findings.push({ level: 'error', file: declared.file, pkg: want.name, message: `${want.name} is ${declared.version}, but the standard locks it to ${want.version}.` });
    else if (!standard && declared.version !== want.version)
      findings.push({ level: 'warning', file: declared.file, pkg: want.name, message: `${want.name} is ${declared.version}; the config uses ${want.version}.` });
  }

  if (lockExtras) {
    for (const extra of combo.extras) {
      // A project can use a package such as requests without the feature that has it.
      if (standardConfig.extras.includes(extra.id) || extra.feature)
        continue;
      for (const pkg of extra.packages) {
        const declared = manifest.packages.get(normalizeName(registry, pkg.name));
        if (declared)
          findings.push({ level: 'error', file: declared.file, pkg: pkg.name, message: `${pkg.name} is not part of the standard (its feature "${extra.label}" is off). Remove it.` });
      }
    }
  }
  return findings;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface UpdateResult {
  /** What was changed, such as "package.json: mocha 11.0.0 -> 12.0.3". */
  changes: string[];
  /** Problems that need a person, such as a package to remove. */
  manual: string[];
  /** The command to run after the update. */
  installCommand: string;
}

/**
 * Changes the project files so that they follow the standard: sets versions that are out of
 * range or locked, and adds missing packages. It never removes a package.
 */
export function updateProject(standardConfig: ProjectConfig, combo: Combo, dir: string, dryRun = false): UpdateResult {
  const registry = registryOf(combo);
  const { findings, found } = checkProject(standardConfig, combo, dir);
  const result: UpdateResult = { changes: [], manual: [], installCommand: installHint(combo, standardConfig) };
  if (!found) {
    result.manual.push(...findings.map(f => f.message));
    return result;
  }
  const edits = new Map<string, string>();
  const readFile = (file: string) => edits.get(file) ?? fs.readFileSync(path.join(dir, file), 'utf8');

  for (const finding of findings) {
    if (finding.level !== 'error' || !finding.pkg)
      continue;
    const want = standardConfig.packages[finding.pkg];
    if (!want) {
      result.manual.push(finding.message);
      continue;
    }
    const missing = finding.message.includes(' is missing.');
    const done = missing
      ? addPackage(registry, dir, readFile, edits, finding.pkg, want)
      : setVersion(registry, readFile, edits, finding.file, finding.pkg, want);
    if (done)
      result.changes.push(`${done.file}: ${finding.pkg} ${missing ? 'added at' : `${done.from} ->`} ${want}`);
    else
      result.manual.push(missing ? `Add ${finding.pkg} ${want} to ${finding.file}.` : `Set ${finding.pkg} to ${want} in ${finding.file}.`);
  }

  if (!dryRun) {
    for (const [file, text] of edits)
      fs.writeFileSync(path.join(dir, file), text);
  }
  return result;
}

type Reader = (file: string) => string;

/** Sets the version of a package that is already in the file. Returns null when it cannot. */
function setVersion(registry: Registry, readFile: Reader, edits: Map<string, string>, file: string, name: string, version: string): { file: string, from: string } | null {
  const text = readFile(file);
  if (registry === 'npm') {
    const pattern = new RegExp(`("${escapeRegExp(name)}"\\s*:\\s*")([^"]*)(")`, 'g');
    let from = '';
    const next = text.replace(pattern, (_all, a, spec, b) => {
      from = spec;
      return `${a}${version}${b}`;
    });
    if (!from)
      return null;
    edits.set(file, next);
    return { file, from };
  }
  if (registry === 'pypi') {
    let from = '';
    const lines = text.split('\n').map(line => {
      const match = requirementLine.exec(line.replace(/\r$/, ''));
      if (!match || /^\s*(#|-)/.test(line) || normalizeName('pypi', match[2]) !== normalizeName('pypi', name))
        return line;
      from = match[4] ? `${match[4]}${match[5]}` : 'any';
      const cr = line.endsWith('\r') ? '\r' : '';
      return `${match[1]}${match[2]}${match[3] ?? ''}==${version}${match[6]}${cr}`;
    });
    if (!from)
      return null;
    edits.set(file, lines.join('\n'));
    return { file, from };
  }
  if (registry === 'maven') {
    const entry = mavenEntries(text).find(e => e.name === name);
    if (!entry || !entry.versionText)
      return null;
    const property = /^\$\{([^}]+)\}$/.exec(entry.versionText)?.[1];
    if (property) {
      const pattern = new RegExp(`<${escapeRegExp(property)}>([^<]*)</${escapeRegExp(property)}>`);
      const from = pattern.exec(text)?.[1];
      if (from === undefined)
        return null;
      edits.set(file, text.replace(pattern, `<${property}>${version}</${property}>`));
      return { file, from };
    }
    const block = entry.block.replace(/<version>[^<]*<\/version>/, `<version>${version}</version>`);
    edits.set(file, text.replace(entry.block, block));
    return { file, from: entry.versionText };
  }
  if (registry === 'nuget') {
    const tag = file === 'Directory.Packages.props' ? /<PackageVersion\b([^>]*?)(\/?)>/g : packageReferencePattern;
    let from = '';
    const next = text.replace(tag, (all, attributes: string) => {
      if (attribute(attributes, 'Include')?.toLowerCase() !== name.toLowerCase())
        return all;
      from = attribute(attributes, 'Version') ?? '';
      return all.replace(/\bVersion\s*=\s*"[^"]*"/i, `Version="${version}"`);
    });
    if (!from)
      return null;
    edits.set(file, next);
    return { file, from };
  }
  let from = '';
  const lines = text.split('\n').map(line => {
    const match = gemLine.exec(line.replace(/\r$/, ''));
    if (!match || match[2] !== name)
      return line;
    from = [...match[4].matchAll(/['"]([^'"]*)['"]/g)].map(m => m[1]).join(', ') || 'any';
    const cr = line.endsWith('\r') ? '\r' : '';
    return `${match[1]}${match[2]}${match[3]}, '${version}'${match[5]}${cr}`;
  });
  if (!from)
    return null;
  edits.set(file, lines.join('\n'));
  return { file, from };
}

/** Adds a package that is missing. Returns null for Maven, where a person should add it. */
function addPackage(registry: Registry, dir: string, readFile: Reader, edits: Map<string, string>, name: string, version: string): { file: string, from: string } | null {
  const appendLine = (file: string, line: string) => {
    const text = readFile(file);
    edits.set(file, `${text}${text.endsWith('\n') || !text ? '' : '\n'}${line}\n`);
    return { file, from: '' };
  };
  if (registry === 'npm') {
    const text = readFile('package.json');
    const json = JSON.parse(text);
    json.devDependencies = { ...json.devDependencies, [name]: version };
    const indent = /^[ \t]+/m.exec(text)?.[0] ?? '  ';
    edits.set('package.json', JSON.stringify(json, null, indent) + '\n');
    return { file: 'package.json', from: '' };
  }
  if (registry === 'pypi')
    return appendLine('requirements.txt', `${name}==${version}`);
  if (registry === 'rubygems')
    return appendLine('Gemfile', `gem '${name}', '${version}'`);
  if (registry === 'nuget') {
    const file = findCsproj(dir);
    if (!file)
      return null;
    const text = readFile(file);
    const references = [...text.matchAll(packageReferencePattern)];
    const last = references.at(-1);
    if (!last)
      return null;
    const lineStart = text.lastIndexOf('\n', last.index) + 1;
    const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
    const end = last.index + last[0].length;
    edits.set(file, `${text.slice(0, end)}\n${indent}<PackageReference Include="${name}" Version="${version}" />${text.slice(end)}`);
    return { file, from: '' };
  }
  return null;
}
