import type { PackageDef } from './types.ts';

export interface VersionList {
  versions: string[];
  latest: string;
  /** False when the registry could not be reached and only the fallback version is known. */
  live: boolean;
}

const maxVersions = 40;
const cacheMs = 10 * 60 * 1000;
const cache = new Map<string, { at: number, value: VersionList }>();

/** Compares release numbers part by part, so 1.10.0 comes after 1.9.0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d)
      return d;
  }
  return 0;
}

export function isPrerelease(registry: PackageDef['registry'], version: string): boolean {
  if (registry === 'npm' || registry === 'nuget')
    return version.includes('-');
  if (registry === 'rubygems')
    return /[a-z]/i.test(version);
  if (registry === 'pypi')
    return /(a|b|rc|c|dev)\d*$|\.dev|a\d|b\d|rc\d/i.test(version);
  return /alpha|beta|rc|-m\d|snapshot|-cr|-ea|preview/i.test(version);
}

/** Sorts newest first, drops pre-releases and keeps the newest ones. */
export function stableVersions(registry: PackageDef['registry'], versions: string[]): string[] {
  return [...new Set(versions)]
      .filter(v => !isPrerelease(registry, v))
      .sort((a, b) => compareVersions(b, a))
      .slice(0, maxVersions);
}

async function fetchText(url: string, accept?: string): Promise<string> {
  const response = await fetch(url, {
    headers: accept ? { accept } : {},
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new Error(`${url} answered ${response.status}`);
  return await response.text();
}

async function loadVersions(p: PackageDef): Promise<string[]> {
  if (p.registry === 'npm') {
    const url = `https://registry.npmjs.org/${p.name.replace('/', '%2F')}`;
    const json = JSON.parse(await fetchText(url, 'application/vnd.npm.install-v1+json'));
    return Object.keys(json.versions ?? {});
  }
  if (p.registry === 'pypi') {
    const json = JSON.parse(await fetchText(`https://pypi.org/pypi/${encodeURIComponent(p.name)}/json`));
    const releases = json.releases as Record<string, Array<{ yanked?: boolean }>>;
    return Object.entries(releases)
        .filter(([, files]) => files.length && files.some(f => !f.yanked))
        .map(([version]) => version);
  }
  if (p.registry === 'nuget') {
    const json = JSON.parse(await fetchText(`https://api.nuget.org/v3-flatcontainer/${encodeURIComponent(p.name.toLowerCase())}/index.json`));
    return json.versions as string[];
  }
  if (p.registry === 'rubygems') {
    const json = JSON.parse(await fetchText(`https://rubygems.org/api/v1/versions/${encodeURIComponent(p.name)}.json`)) as Array<{ number: string }>;
    return json.map(v => v.number);
  }
  const [group, artifact] = p.name.split(':');
  const xml = await fetchText(`https://repo1.maven.org/maven2/${group.replaceAll('.', '/')}/${artifact}/maven-metadata.xml`);
  return [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map(m => m[1]);
}

export async function getVersions(p: PackageDef): Promise<VersionList> {
  const key = `${p.registry}:${p.name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < cacheMs)
    return hit.value;
  let value: VersionList;
  try {
    const versions = stableVersions(p.registry, await loadVersions(p));
    if (!versions.length)
      throw new Error('no stable versions');
    value = { versions, latest: versions[0], live: true };
  } catch {
    value = { versions: [p.fallbackVersion], latest: p.fallbackVersion, live: false };
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

function numbers(version: string): number[] {
  return version.split(/[^0-9]+/).filter(Boolean).map(Number);
}

function bump(parts: number[], index: number): string {
  const next = parts.slice(0, index + 1);
  next[index] = (next[index] ?? 0) + 1;
  return next.join('.');
}

const comparatorPattern = /^(\^|~|>=|<=|>|<|=)?v?(\d+(?:\.(?:\d+|x|\*))*)$/i;

/** Turns one comparator into simple checks, or returns null when it cannot be read. */
function parseComparator(text: string): Array<(v: string) => boolean> | null {
  if (text === '*' || text.toLowerCase() === 'x')
    return [];
  const match = comparatorPattern.exec(text);
  if (!match)
    return null;
  const [, op = '', raw] = match;
  const wildcard = /\.(x|\*)/i.test(raw);
  const base = raw.replace(/\.(x|\*)/gi, '');
  const parts = numbers(base);
  const ge = (min: string) => (v: string) => compareVersions(v, min) >= 0;
  const lt = (max: string) => (v: string) => compareVersions(v, max) < 0;
  if (wildcard) {
    if (op)
      return null;
    return [ge(base), lt(bump(parts, parts.length - 1))];
  }
  switch (op) {
    case '^': {
      const index = parts.findIndex((n, i) => n !== 0 || i === parts.length - 1);
      return [ge(base), lt(bump(parts, index))];
    }
    case '~':
      return [ge(base), lt(bump(parts, parts.length > 1 ? 1 : 0))];
    case '>=': return [ge(base)];
    case '>': return [v => compareVersions(v, base) > 0];
    case '<=': return [v => compareVersions(v, base) <= 0];
    case '<': return [lt(base)];
    default: return [v => compareVersions(v, base) === 0];
  }
}

function parseRange(range: string): Array<Array<(v: string) => boolean>> | null {
  const alternatives = range.split('||').map(s => s.trim());
  const result: Array<Array<(v: string) => boolean>> = [];
  for (const alternative of alternatives) {
    if (!alternative)
      return null;
    const checks: Array<(v: string) => boolean> = [];
    for (const comparator of alternative.replace(/(>=|<=|>|<|=)\s+/g, '$1').split(/\s+/)) {
      const parsed = parseComparator(comparator);
      if (!parsed)
        return null;
      checks.push(...parsed);
    }
    result.push(checks);
  }
  return result;
}

/** True for ranges such as "^1.60.0", "~4.55", "1.x", ">=1.60.0 <2" or "4.54.0 || 4.55.0". */
export function isValidRange(range: string): boolean {
  return range.length <= 200 && parseRange(range) !== null;
}

export function satisfies(version: string, range: string): boolean {
  const parsed = parseRange(range);
  return !!parsed && parsed.some(checks => checks.every(check => check(version)));
}

/** The range that a version policy allows around a version. */
export function rangeFor(policy: 'exact' | 'patch' | 'minor', version: string): string {
  if (policy === 'exact')
    return version;
  return `${policy === 'patch' ? '~' : '^'}${version}`;
}
