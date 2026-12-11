import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onPath } from './scan.ts';

/**
 * Installs the programs that Java projects need, Java (a JDK) and Maven, for people who do
 * not have them. Both are downloaded from their official sites, checked against the checksum
 * the site publishes, and unpacked in the user's own folder, so no administrator is needed.
 * Then JAVA_HOME and PATH are set for the user, and for this process, so the tests can run
 * right away.
 */

export interface ToolsOptions {
  /** Where the tools are unpacked. Default: ~/.qa-initializr/tools. */
  dir?: string;
  /** The Adoptium API, for the JDK. */
  adoptium?: string;
  /** Maven Central, for Maven. */
  mavenRepo?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Sets JAVA_HOME and PATH for the user, so new terminals find the tools. Default: true. */
  persist?: boolean;
  /** Installs even when the program is already on the PATH. */
  force?: boolean;
  env?: NodeJS.ProcessEnv;
  /** The user's home folder, where the shell profiles are (macOS and Linux). */
  home?: string;
}

/** The JDK version that is installed: the latest long-term support version that Playwright and Selenium support. */
export const javaVersion = 21;

export const defaultToolsDir = () => path.join(os.homedir(), '.qa-initializr', 'tools');

/** The JDK and Maven that this tool installed before, if any. */
export function installedTools(dir = defaultToolsDir(), platform: NodeJS.Platform = process.platform): { javaHome?: string, mavenHome?: string } {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).sort().reverse();
  } catch {
    return {};
  }
  const result: { javaHome?: string, mavenHome?: string } = {};
  const exe = platform === 'win32' ? '.exe' : '';
  for (const name of names) {
    const full = path.join(dir, name);
    if (!result.javaHome && /^jdk/i.test(name)) {
      // On macOS the JDK is an app bundle: jdk-21/Contents/Home.
      const home = fs.existsSync(path.join(full, 'Contents', 'Home')) ? path.join(full, 'Contents', 'Home') : full;
      if (fs.existsSync(path.join(home, 'bin', `java${exe}`)))
        result.javaHome = home;
    }
    if (!result.mavenHome && /^apache-maven-/i.test(name) && fs.existsSync(path.join(full, 'bin', platform === 'win32' ? 'mvn.cmd' : 'mvn')))
      result.mavenHome = full;
  }
  return result;
}

/** The PATH entry and JAVA_HOME of the installed tools, put first in `env` (process.env by default). */
export function useInstalledTools(env: NodeJS.ProcessEnv = process.env, dir = defaultToolsDir(), platform: NodeJS.Platform = process.platform): string[] {
  const { javaHome, mavenHome } = installedTools(dir, platform);
  const bins = [javaHome && path.join(javaHome, 'bin'), mavenHome && path.join(mavenHome, 'bin')].filter(Boolean) as string[];
  if (!bins.length)
    return [];
  // Windows names it Path; keep the name the environment already uses.
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  const parts = (env[key] ?? '').split(path.delimiter).filter(Boolean);
  env[key] = [...bins.filter(b => !parts.includes(b)), ...parts].join(path.delimiter);
  if (javaHome)
    env.JAVA_HOME = javaHome;
  return bins;
}

/** The major version of the java on the PATH, or 0 when there is none. */
export function javaMajor(env: NodeJS.ProcessEnv = process.env): number {
  if (!onPath('java', env))
    return 0;
  const result = spawnSync('java', ['-version'], { env, encoding: 'utf8', timeout: 20_000, shell: process.platform === 'win32' });
  const text = `${result.stderr ?? ''}${result.stdout ?? ''}`;
  // java version "1.8.0_392", openjdk version "21.0.5" 2024-10-15
  const match = /version "(?:1\.)?(\d+)/.exec(text);
  return match ? Number(match[1]) : 0;
}

/** What is missing for Java projects on this computer. */
export function missingJavaTools(env: NodeJS.ProcessEnv = process.env): Array<'java' | 'maven'> {
  const missing: Array<'java' | 'maven'> = [];
  if (javaMajor(env) < 17)
    missing.push('java');
  if (!onPath('mvn', env))
    missing.push('maven');
  return missing;
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': 'qa-initializr' } });
  if (!response.ok)
    throw new Error(`Could not download ${url}: ${response.status} ${response.statusText}`);
  return response.text();
}

/** Downloads a file and checks its checksum. Writes the progress now and then. */
async function download(url: string, file: string, checksum: { algorithm: 'sha256' | 'sha512', hex: string }, write: (text: string) => void): Promise<void> {
  const response = await fetch(url, { headers: { 'user-agent': 'qa-initializr' } });
  if (!response.ok || !response.body)
    throw new Error(`Could not download ${url}: ${response.status} ${response.statusText}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const hash = createHash(checksum.algorithm);
  const out = fs.createWriteStream(file);
  let received = 0;
  let shown = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk))
        await new Promise<void>(resolve => out.once('drain', () => resolve()));
      if (total && received / total - shown >= 0.1) {
        shown = received / total;
        write(`  ${Math.round(shown * 100)}% of ${Math.round(total / 1_048_576)} MB\n`);
      }
    }
  } finally {
    await new Promise<void>(resolve => out.end(resolve));
  }
  const actual = hash.digest('hex');
  if (actual.toLowerCase() !== checksum.hex.toLowerCase()) {
    fs.rmSync(file, { force: true });
    throw new Error(`The download of ${path.basename(file)} does not match its ${checksum.algorithm} checksum, so it was not used. Try again.`);
  }
}

/** Unpacks a .zip or .tar.gz with the tar that comes with Windows 10 and later, macOS and Linux. */
function unpack(archive: string, into: string, platform: NodeJS.Platform): Promise<void> {
  // On Windows, use Windows' own tar (bsdtar), which reads zip files; Git's GNU tar does not.
  const tar = platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((resolve, reject) => {
    const child = spawn(tar, ['-xf', archive, '-C', into], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', d => error += String(d));
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Could not unpack ${path.basename(archive)}: ${error.trim() || `tar exited with ${code}`}`)));
  });
}

/** The newest Maven 3 in Maven Central's list of versions. */
export function newestMaven3(metadata: string): string | undefined {
  const versions = [...metadata.matchAll(/<version>(3\.\d+\.\d+)<\/version>/g)].map(m => m[1]);
  return versions.sort((a, b) => {
    const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
    return x[1] - y[1] || x[2] - y[2];
  }).pop();
}

/** Sets JAVA_HOME and puts the tools first in PATH for the user, so new terminals find them. */
export function persistTools(bins: string[], javaHome: string | undefined, platform: NodeJS.Platform, home: string, write: (text: string) => void): void {
  if (platform === 'win32') {
    // The user's own variables, in the registry, as "Edit environment variables for your account" does.
    // setx is not used: it cuts PATH at 1024 characters.
    const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
    const script = [
      `$add = @(${bins.map(quote).join(', ')})`,
      `$path = [Environment]::GetEnvironmentVariable('Path', 'User')`,
      `$parts = @(if ($path) { $path -split ';' | Where-Object { $_ -and ($add -notcontains $_) } })`,
      `[Environment]::SetEnvironmentVariable('Path', (($add + $parts) -join ';'), 'User')`,
      ...(javaHome ? [`[Environment]::SetEnvironmentVariable('JAVA_HOME', ${quote(javaHome)}, 'User')`] : []),
    ].join('; ');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60_000 });
    if (result.status !== 0)
      throw new Error(`Could not set PATH and JAVA_HOME for your account: ${(result.stderr || result.error?.message || '').trim()}`);
    write(`Set for your Windows account: ${javaHome ? `JAVA_HOME=${javaHome}, ` : ''}PATH starts with ${bins.join(';')}\n`);
    return;
  }
  // macOS and Linux: a marked block in the shell profiles, replaced on the next install.
  const start = '# >>> Added by QA Initializr: Java and Maven >>>';
  const end = '# <<< Added by QA Initializr <<<';
  const lines = [start, ...(javaHome ? [`export JAVA_HOME="${javaHome}"`] : []), `export PATH="${bins.join(':')}:$PATH"`, end].join('\n');
  const profiles = ['.profile', '.zshrc', '.bashrc'].map(name => path.join(home, name))
    .filter((file, i) => i === 0 || fs.existsSync(file));
  if (platform === 'darwin' && !profiles.some(f => f.endsWith('.zshrc')))
    profiles.push(path.join(home, '.zshrc'));
  for (const file of profiles) {
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const kept = before.replace(new RegExp(`\\n?${start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`), '\n');
    fs.writeFileSync(file, `${kept.replace(/\n*$/, '\n')}\n${lines}\n`);
  }
  write(`Added JAVA_HOME and PATH to ${profiles.map(f => path.basename(f)).join(', ')}.\n`);
}

/**
 * Installs what is missing of Java and Maven. Writes what it does. Resolves true when both
 * are there at the end.
 */
export async function installJavaTools(write: (text: string) => void, options: ToolsOptions = {}): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const dir = options.dir ?? defaultToolsDir();
  const adoptium = (options.adoptium ?? 'https://api.adoptium.net').replace(/\/$/, '');
  const mavenRepo = (options.mavenRepo ?? 'https://repo.maven.apache.org/maven2').replace(/\/$/, '');
  fs.mkdirSync(dir, { recursive: true });

  const before = installedTools(dir, platform);
  const needJava = options.force || (!before.javaHome && javaMajor(env) < 17);
  const needMaven = options.force || (!before.mavenHome && !onPath('mvn', env));
  if (!needJava && !needMaven)
    write('Java and Maven are already on this computer.\n');

  if (needJava) {
    const os = ({ win32: 'windows', darwin: 'mac', linux: 'linux' } as Record<string, string>)[platform];
    const cpu = ({ x64: 'x64', arm64: 'aarch64' } as Record<string, string>)[arch];
    if (!os || !cpu)
      throw new Error(`There is no ready-made JDK for ${platform} on ${arch}. Install a Java JDK ${javaVersion} by hand.`);
    write(`Finding the newest Java ${javaVersion} (Eclipse Temurin) for ${os} ${cpu}...\n`);
    const assets = JSON.parse(await getText(`${adoptium}/v3/assets/latest/${javaVersion}/hotspot?os=${os}&architecture=${cpu}&image_type=jdk&vendor=eclipse`));
    const pkg = assets?.[0]?.binary?.package;
    if (!pkg?.link || !pkg?.checksum || !pkg?.name)
      throw new Error('The Adoptium site did not say where the JDK is. Try again later, or install a Java JDK by hand.');
    if (!/^[\w.+-]+\.(zip|tar\.gz)$/.test(pkg.name))
      throw new Error(`Unexpected JDK file name: ${pkg.name}`);
    write(`Downloading ${pkg.name}\n`);
    const file = path.join(dir, pkg.name);
    await download(pkg.link, file, { algorithm: 'sha256', hex: pkg.checksum }, write);
    write('Checked the sha256 checksum. Unpacking...\n');
    await unpack(file, dir, platform);
    fs.rmSync(file, { force: true });
  }

  if (needMaven) {
    write('Finding the newest Maven 3...\n');
    const base = `${mavenRepo}/org/apache/maven/apache-maven`;
    const version = newestMaven3(await getText(`${base}/maven-metadata.xml`));
    if (!version)
      throw new Error('Maven Central did not list a Maven 3 version. Try again later, or install Maven by hand.');
    const name = `apache-maven-${version}-bin.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
    const url = `${base}/${version}/${name}`;
    const hex = /^[0-9a-f]{128}/i.exec((await getText(`${url}.sha512`)).trim())?.[0];
    if (!hex)
      throw new Error('Maven Central did not give the checksum of Maven. Try again later.');
    write(`Downloading ${name}\n`);
    const file = path.join(dir, name);
    await download(url, file, { algorithm: 'sha512', hex }, write);
    write('Checked the sha512 checksum. Unpacking...\n');
    await unpack(file, dir, platform);
    fs.rmSync(file, { force: true });
  }

  const after = installedTools(dir, platform);
  const bins = useInstalledTools(env, dir, platform);
  if (after.javaHome)
    write(`Java: ${after.javaHome}\n`);
  if (after.mavenHome)
    write(`Maven: ${after.mavenHome}\n`);
  if (bins.length && options.persist !== false)
    persistTools(bins, after.javaHome, platform, options.home ?? os.homedir(), write);
  const ok = (!!after.javaHome || javaMajor(env) >= 17) && (!!after.mavenHome || onPath('mvn', env));
  write(ok
    ? '\nJava and Maven are ready. The tool uses them now; terminals you open from now on find them too.\n'
    : '\nJava or Maven is still missing. The output above says why.\n');
  return ok;
}
