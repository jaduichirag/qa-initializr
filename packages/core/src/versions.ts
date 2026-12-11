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
  if (registry === 'npm')
    return version.includes('-');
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
