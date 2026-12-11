import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { installedTools, installJavaTools, newestMaven3, persistTools, useInstalledTools } from '../src/tools.ts';

/** A .tar.gz with an empty program in bin, for both Windows and the others. */
function archive(dir: string, top: string, programs: string[]): Buffer {
  const src = fs.mkdtempSync(path.join(dir, 'src-'));
  fs.mkdirSync(path.join(src, top, 'bin'), { recursive: true });
  for (const program of programs)
    fs.writeFileSync(path.join(src, top, 'bin', program), '');
  const file = path.join(dir, `${top}.tar.gz`);
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const result = spawnSync(tar, ['-czf', file, '-C', src, top]);
  assert.equal(result.status, 0, String(result.stderr));
  return fs.readFileSync(file);
}

describe('installing Java and Maven', () => {
  let work: string;
  let server: http.Server;
  let base: string;
  let jdk: Buffer;
  let maven: Buffer;
  let wrongChecksum = false;
  const sha = (algorithm: string, data: Buffer) => createHash(algorithm).update(data).digest('hex');
  const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';

  before(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tools-'));
    jdk = archive(work, 'jdk-21.0.5+11', ['java', 'java.exe']);
    maven = archive(work, 'apache-maven-3.9.9', ['mvn', 'mvn.cmd']);
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      if (url.startsWith('/v3/assets/latest/21/hotspot?')) {
        // The checksum of the archive, or of something else.
        res.end(JSON.stringify([{ binary: { package: { name: `OpenJDK21U-jdk.${ext}`, link: `${base}/jdk`, checksum: sha('sha256', wrongChecksum ? maven : jdk) } } }]));
      } else if (url === '/jdk') {
        res.end(jdk);
      } else if (url === '/maven2/org/apache/maven/apache-maven/maven-metadata.xml') {
        res.end('<versions><version>3.8.8</version><version>3.9.9</version><version>4.0.0-rc-2</version></versions>');
      } else if (url === `/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.${ext}`) {
        res.end(maven);
      } else if (url === `/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.${ext}.sha512`) {
        res.end(`${sha('sha512', maven)}  apache-maven-3.9.9-bin.${ext}\n`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('downloads both, checks them, unpacks them and puts them first in PATH', async () => {
    const dir = path.join(work, 'tools');
    const env: NodeJS.ProcessEnv = { PATH: path.join(work, 'elsewhere') };
    let output = '';
    const ok = await installJavaTools(text => output += text, { dir, env, adoptium: base, mavenRepo: `${base}/maven2`, persist: false });
    assert.equal(ok, true, output);
    assert.match(output, /Checked the sha256 checksum/);
    assert.match(output, /Checked the sha512 checksum/);
    const { javaHome, mavenHome } = installedTools(dir);
    assert.equal(javaHome, path.join(dir, 'jdk-21.0.5+11'));
    assert.equal(mavenHome, path.join(dir, 'apache-maven-3.9.9'));
    assert.equal(env.JAVA_HOME, javaHome);
    assert.deepEqual(env.PATH!.split(path.delimiter), [path.join(javaHome!, 'bin'), path.join(mavenHome!, 'bin'), path.join(work, 'elsewhere')]);
    // The archives are removed after unpacking.
    assert.deepEqual(fs.readdirSync(dir).sort(), ['apache-maven-3.9.9', 'jdk-21.0.5+11']);

    // A second time, nothing is downloaded again, and PATH does not grow.
    output = '';
    assert.equal(await installJavaTools(text => output += text, { dir, env, adoptium: 'http://127.0.0.1:1', persist: false }), true);
    assert.match(output, /already on this computer/);
    useInstalledTools(env, dir);
    assert.equal(env.PATH!.split(path.delimiter).length, 3);
  });

  it('refuses a download that does not match its checksum', async () => {
    wrongChecksum = true;
    try {
      const dir = path.join(work, 'bad');
      await assert.rejects(installJavaTools(() => {}, { dir, env: { PATH: '' }, adoptium: base, mavenRepo: `${base}/maven2`, persist: false }), /does not match its sha256 checksum/);
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally {
      wrongChecksum = false;
    }
  });

  it('picks the newest Maven 3', () => {
    assert.equal(newestMaven3('<version>3.8.8</version><version>3.9.10</version><version>3.9.9</version><version>4.0.0-rc-2</version>'), '3.9.10');
    assert.equal(newestMaven3('<versions></versions>'), undefined);
  });

  it('sets JAVA_HOME and PATH in the shell profiles once, on macOS and Linux', () => {
    const home = fs.mkdtempSync(path.join(work, 'home-'));
    fs.writeFileSync(path.join(home, '.bashrc'), 'alias ll="ls -l"\n');
    for (let i = 0; i < 2; i++)
      persistTools(['/t/jdk/bin', '/t/maven/bin'], '/t/jdk', 'linux', home, () => {});
    const bashrc = fs.readFileSync(path.join(home, '.bashrc'), 'utf8');
    assert.match(bashrc, /^alias ll="ls -l"\n/);
    assert.equal(bashrc.match(/Added by QA Initializr: Java/g)?.length, 1);
    assert.match(bashrc, /export JAVA_HOME="\/t\/jdk"\nexport PATH="\/t\/jdk\/bin:\/t\/maven\/bin:\$PATH"/);
    assert.ok(fs.existsSync(path.join(home, '.profile')));
    // .zshrc only when there is one, except on macOS, where zsh is the shell.
    assert.equal(fs.existsSync(path.join(home, '.zshrc')), false);
    persistTools(['/t/jdk/bin'], '/t/jdk', 'darwin', home, () => {});
    assert.ok(fs.existsSync(path.join(home, '.zshrc')));
  });
});
