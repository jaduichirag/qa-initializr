import fs from 'node:fs';
import path from 'node:path';
import type { Registry } from './types.ts';
import { isValidRange, satisfies } from './versions.ts';

/** One package as an existing project declares it. */
export interface DeclaredPackage {
  /** The name as the catalog writes it. */
  name: string;
  /** The exact version, or null when the project gives only a range we cannot pin down. */
  version: string | null;
  /** What the project file says, such as "^1.60.0" or "${selenium.version}". */
  spec: string;
  /** The file, relative to the project folder. */
  file: string;
}

export interface ProjectManifest {
  registry: Registry;
  /** The main file that lists the packages, relative to the project folder. */
  file: string;
  /** Packages keyed by their normalized name (see normalizeName). */
  packages: Map<string, DeclaredPackage>;
}

/** Package names that differ only in case, "_" or "." name the same package in some ecosystems. */
export function normalizeName(registry: Registry, name: string): string {
  if (registry === 'pypi')
    return name.toLowerCase().replace(/[-_.]+/g, '-');
  if (registry === 'nuget')
    return name.toLowerCase();
  return name;
}

/** Takes the version out of a spec such as "^1.60.0", "==9.2.0", "~> 3.13" or "[4.6.1]". */
export function versionFromSpec(spec: string): string | null {
  const match = /^\s*(?:\^|~>|~=|~|==|>=|=|v|\[)?\s*(\d+(?:\.\d+)*(?:[-.+]?[0-9A-Za-z]+)*)\s*\]?\s*$/.exec(spec);
  return match ? match[1] : null;
}

function read(dir: string, file: string): string | null {
  const full = path.join(dir, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}

function readNpm(dir: string): ProjectManifest | null {
  const text = read(dir, 'package.json');
  if (text === null)
    return null;
  const json = JSON.parse(text);
  const lock = read(dir, 'package-lock.json');
  const locked: Record<string, { version?: string }> = lock ? JSON.parse(lock).packages ?? {} : {};
  const packages = new Map<string, DeclaredPackage>();
  for (const field of ['dependencies', 'devDependencies']) {
    for (const [name, spec] of Object.entries(json[field] ?? {}) as Array<[string, string]>) {
      // The lock file has the version that is installed; package.json may have only a range.
      // A lock version outside that range is out of date: the next install follows package.json.
      const lockVersion = locked[`node_modules/${name}`]?.version;
      const version = lockVersion && (!isValidRange(spec) || satisfies(lockVersion, spec)) ? lockVersion : versionFromSpec(spec);
      packages.set(name, { name, version, spec, file: 'package.json' });
    }
  }
  return { registry: 'npm', file: 'package.json', packages };
}

export const requirementLine = /^(\s*)([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(?:(==|~=|>=|<=|!=|>|<|===)\s*([^\s;#,]+))?(.*)$/;

function readPython(dir: string): ProjectManifest | null {
  const text = read(dir, 'requirements.txt');
  if (text === null)
    return null;
  const packages = new Map<string, DeclaredPackage>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|-|$)/.test(line))
      continue;
    const match = requirementLine.exec(line);
    if (!match)
      continue;
    const [, , name, , op = '', version = ''] = match;
    const spec = op ? `${op}${version}` : '';
    packages.set(normalizeName('pypi', name), { name, version: op === '==' || op === '===' ? version : null, spec, file: 'requirements.txt' });
  }
  return { registry: 'pypi', file: 'requirements.txt', packages };
}

export interface MavenEntry {
  name: string;
  /** The <dependency> or <plugin> block as it is in the file. */
  block: string;
  /** The text inside <version>, such as "4.55.0" or "${selenium.version}". */
  versionText: string | null;
}

export function mavenEntries(pom: string): MavenEntry[] {
  const entries: MavenEntry[] = [];
  for (const match of pom.matchAll(/<(dependency|plugin)>([\s\S]*?)<\/\1>/g)) {
    const body = match[2];
    const tag = (name: string) => /<(\w+)>([^<]*)<\/\1>/.exec(body.match(new RegExp(`<${name}>[^<]*</${name}>`))?.[0] ?? '')?.[2].trim();
    const artifact = tag('artifactId');
    if (!artifact)
      continue;
    const group = tag('groupId') ?? (match[1] === 'plugin' ? 'org.apache.maven.plugins' : '');
    entries.push({ name: `${group}:${artifact}`, block: match[0], versionText: tag('version') ?? null });
  }
  return entries;
}

export function mavenProperties(pom: string): Record<string, string> {
  const properties: Record<string, string> = {};
  const section = /<properties>([\s\S]*?)<\/properties>/.exec(pom)?.[1] ?? '';
  for (const match of section.matchAll(/<([A-Za-z_][\w.-]*)>([^<]*)<\/\1>/g))
    properties[match[1]] = match[2].trim();
  return properties;
}

function readMaven(dir: string): ProjectManifest | null {
  const text = read(dir, 'pom.xml');
  if (text === null)
    return null;
  const properties = mavenProperties(text);
  const packages = new Map<string, DeclaredPackage>();
  for (const entry of mavenEntries(text)) {
    const spec = entry.versionText ?? '';
    const resolved = spec.replace(/\$\{([^}]+)\}/g, (all, key) => properties[key] ?? all);
    packages.set(entry.name, { name: entry.name, version: resolved && !resolved.includes('${') ? versionFromSpec(resolved) : null, spec, file: 'pom.xml' });
  }
  return { registry: 'maven', file: 'pom.xml', packages };
}

export function findCsproj(dir: string): string | null {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.csproj')).sort() : [];
  return files[0] ?? null;
}

export const packageReferencePattern = /<PackageReference\b([^>]*?)(\/?)>/g;

export function attribute(attributes: string, name: string): string | undefined {
  return new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attributes)?.[1];
}

function readDotnet(dir: string): ProjectManifest | null {
  const file = findCsproj(dir);
  if (!file)
    return null;
  const text = read(dir, file)!;
  // With central package management, versions live in Directory.Packages.props.
  const central = new Map<string, string>();
  const props = read(dir, 'Directory.Packages.props');
  if (props) {
    for (const match of props.matchAll(/<PackageVersion\b([^>]*?)\/?>/g)) {
      const include = attribute(match[1], 'Include');
      const version = attribute(match[1], 'Version');
      if (include && version)
        central.set(include.toLowerCase(), version);
    }
  }
  const packages = new Map<string, DeclaredPackage>();
  for (const match of text.matchAll(packageReferencePattern)) {
    const include = attribute(match[1], 'Include');
    if (!include)
      continue;
    const own = attribute(match[1], 'Version');
    const spec = own ?? central.get(include.toLowerCase()) ?? '';
    packages.set(normalizeName('nuget', include), {
      name: include,
      version: versionFromSpec(spec),
      spec,
      file: own === undefined && central.has(include.toLowerCase()) ? 'Directory.Packages.props' : file,
    });
  }
  return { registry: 'nuget', file, packages };
}

export const gemLine = /^(\s*gem\s+['"])([^'"]+)(['"])((?:\s*,\s*['"][^'"]*['"])*)(.*)$/;

function readRuby(dir: string): ProjectManifest | null {
  const text = read(dir, 'Gemfile');
  if (text === null)
    return null;
  const locked = new Map<string, string>();
  const lock = read(dir, 'Gemfile.lock');
  if (lock) {
    // Top-level gems in the "specs:" list have four spaces of indent.
    for (const match of lock.matchAll(/^ {4}([^\s(]+) \(([^)]+)\)$/gm))
      locked.set(match[1], match[2].replace(/-[a-z0-9_-]+$/i, ''));
  }
  const packages = new Map<string, DeclaredPackage>();
  for (const line of text.split(/\r?\n/)) {
    const match = gemLine.exec(line);
    if (!match)
      continue;
    const name = match[2];
    const requirements = [...match[4].matchAll(/['"]([^'"]*)['"]/g)].map(m => m[1]);
    const spec = requirements.join(', ');
    const version = locked.get(name) ?? (requirements.length === 1 ? versionFromSpec(requirements[0]) : null);
    packages.set(name, { name, version, spec, file: 'Gemfile' });
  }
  return { registry: 'rubygems', file: 'Gemfile', packages };
}

/** Reads the package list of an existing project, for the ecosystem of the given registry. */
export function readManifest(dir: string, registry: Registry): ProjectManifest | null {
  switch (registry) {
    case 'npm': return readNpm(dir);
    case 'pypi': return readPython(dir);
    case 'maven': return readMaven(dir);
    case 'nuget': return readDotnet(dir);
    case 'rubygems': return readRuby(dir);
  }
}
