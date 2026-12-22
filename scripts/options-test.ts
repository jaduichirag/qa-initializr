// Creates a project of each design pattern with a saved login, API tests and remote browsers, and runs its
// tests against a small app with a login and an API. For CI:
//   node scripts/options-test.ts <playwright|selenium> <language> <folder> [pattern]
// With QA_EXTRA=selenide, the projects have that extra too.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { combos } from '../packages/core/src/catalog.ts';
import { activePackages, defaultConfig } from '../packages/core/src/config.ts';
import type { TestResults } from '../packages/core/src/results.ts';
import { startServer } from '../packages/core/src/server.ts';
import type { PatternId, ProjectConfig, TestCase } from '../packages/core/src/types.ts';

const [framework, language, folder, onlyPattern] = process.argv.slice(2);
const combo = combos.find(c => c.framework === framework && c.language === language);
if (!combo || !folder)
  throw new Error('Usage: node scripts/options-test.ts <playwright|selenium> <language> <folder> [pattern]');
const root = path.resolve(folder);
fs.mkdirSync(root, { recursive: true });
process.env.HEADLESS = 'true';
// With QA_ONLY_REMOTE=1 all browsers are remote ones, for computers that block Selenium Manager.
const onlyRemote = process.env.QA_ONLY_REMOTE === '1';

// ---------- The app: a login with a cookie and local storage, and an API that needs a token ----------

let logins = 0;
let wrongLogins = 0;
const users = new Map<string, { id: number, name: string }>();
const page = (body: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>App</title></head><body>${body}</body></html>`;
const loginForm = (error = '') => page(`<input name="search" type="text" aria-label="Search"><form method="post" action="/login"><p>${error}</p>
<label>User name <input name="username"></label><label>Password <input name="password" type="password"></label><button>Sign in</button></form>`);

const app = http.createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request)
    body += chunk;
  const html = (text: string, status = 200, headers = {}) => response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(text);
  const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  const url = request.url!;
  if (url.startsWith('/api/')) {
    if (request.headers.authorization !== 'Bearer api-token')
      return json({ error: 'no token' }, 401);
    if (url === '/api/users' && request.method === 'POST') {
      const user = { id: users.size + 1, name: JSON.parse(body).name };
      users.set(`/api/users/${user.id}`, user);
      return json(user, 201);
    }
    const user = users.get(url);
    return user ? json(user) : json({ error: 'not found' }, 404);
  }
  if (url === '/login' && request.method === 'POST') {
    const form = new URLSearchParams(body);
    if (form.get('username') === 'ada' && form.get('password') === 'right password') {
      logins++;
      // The page after the login fills local storage, as many apps do.
      return html(page('<script>localStorage.setItem("token", "token-123"); location.href = "/account"</script>'), 200, { 'set-cookie': 'session=abc; HttpOnly; Path=/' });
    }
    wrongLogins++;
    return html(loginForm('Wrong password'));
  }
  if (url === '/login')
    return html(loginForm());
  if (!/session=abc/.test(request.headers.cookie ?? ''))
    return html('', 302, { location: '/login' });
  html(page('<h1>Welcome Ada</h1><p id="token"></p><script>document.getElementById("token").textContent = localStorage.getItem("token")</script>'));
});
await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
const appUrl = `http://127.0.0.1:${(app.address() as net.AddressInfo).port}/`;

// ---------- The other machine: a browser server, behind a proxy that counts its connections ----------

let connections = 0;
const children: ChildProcess[] = [];

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function chromedriver(): string {
  const name = process.platform === 'win32' ? 'chromedriver.exe' : 'chromedriver';
  if (process.env.CHROMEWEBDRIVER)
    return path.join(process.env.CHROMEWEBDRIVER, name);
  const cache = path.join(os.homedir(), '.cache', 'selenium', 'chromedriver');
  const found = fs.readdirSync(cache, { recursive: true }).map(String).filter(f => path.basename(f) === name);
  // The newest version, as the folders have the version as their name.
  return path.join(cache, found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)!);
}

async function startRemote(): Promise<string> {
  const port = await freePort();
  if (combo!.framework === 'selenium') {
    children.push(spawn(chromedriver(), [`--port=${port}`], { stdio: 'ignore' }));
  } else {
    const version = Object.entries(defaultConfig(combo!).packages).find(([name]) => /(^|[.:])playwright$|playwright\/test$/i.test(name))![1];
    // The exact version: a newer patch release can need a newer browser than the project installs.
    children.push(spawn('npx', ['-y', `playwright@${version}`, 'run-server', '--port', String(port)], { stdio: 'ignore', shell: process.platform === 'win32' }));
  }
  for (let i = 0; ; i++) {
    const open = await new Promise<string | null>(resolve => {
      for (const host of ['127.0.0.1', '::1']) {
        const socket = net.connect(port, host).once('connect', () => { socket.destroy(); resolve(host); }).once('error', () => setTimeout(resolve, 200, null));
      }
    });
    if (open) {
      const proxy = net.createServer(socket => {
        connections++;
        const target = net.connect(port, open);
        socket.on('error', () => target.destroy()).pipe(target);
        target.on('error', () => socket.destroy()).pipe(socket);
      });
      await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
      proxy.unref();
      return `${combo!.framework === 'selenium' ? 'http' : 'ws'}://127.0.0.1:${(proxy.address() as net.AddressInfo).port}${combo!.framework === 'selenium' ? '' : '/'}`;
    }
    if (i > 300)
      throw new Error('The browser server did not start.');
  }
}

// ---------- The tool ----------

const server = await startServer({
  framework: combo.framework,
  uiDir: path.join(import.meta.dirname, '../packages/core/ui'),
  port: 0,
  toolName: 'options-test',
  toolVersion: '0.0.0',
  tokenFile: path.join(root, 'token'),
});
const address = new URL(server.url);
const post = (url: string, body: unknown) => fetch(address.origin + url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-qa-token': address.searchParams.get('token')! },
  body: JSON.stringify(body),
});

let log = '';
async function run(url: string, body: unknown): Promise<TestResults | null> {
  const output = await (await post(url, body)).text();
  log += output;
  const results = /^\[qa-initializr\] results (.+)$/m.exec(output);
  return results ? JSON.parse(results[1]) : null;
}

const account = (title: string): TestCase => ({ title, tags: ['account'], steps: [
  { action: 'open', value: 'account' },
  { action: 'expectVisible', target: 'text:Welcome Ada' },
  { action: 'expectVisible', target: 'text:token-123' },
] });

function apiFile(config: ProjectConfig): string {
  const ext = config.language === 'typescript' ? 'ts' : 'js';
  if (config.pattern === 'bdd' && (['typescript', 'javascript', 'ruby'].includes(config.language)))
    return 'features/api.feature';
  return { typescript: `tests/api.spec.${ext}`, javascript: `tests/api.spec.${ext}`, python: 'tests/test_api.py', java: 'src/test/java/com/example/tests/ApiTest.java', csharp: 'Tests/ApiTests.cs', ruby: 'spec/api_spec.rb' }[config.language];
}

const problems: string[] = [];
async function checkPattern(pattern: PatternId, remoteUrl: string) {
  const check = (what: string, ok: boolean, found: unknown) => {
    console.log(`  ${ok ? 'ok    ' : 'WRONG '} ${what}${ok ? '' : `: ${JSON.stringify(found)}`}`);
    if (!ok)
      problems.push(`${pattern}: ${what}`);
  };
  // pytest counts the tests that are not in the suite as skipped.
  const is = (r: TestResults | null, passed: number, failed: number) => r?.passed === passed && r.failed === failed;
  const extras = combo!.extras.filter(e => ['dotenv', 'saved-login', 'api-tests', 'remote-browsers', 'jenkins', 'gitlab-ci', 'docker', process.env.QA_EXTRA].includes(e.id)).map(e => e.id);
  const config: ProjectConfig = { ...defaultConfig(combo!), samples: true, pattern, projectName: pattern, extras, browsers: [combo!.framework === 'playwright' ? 'chromium' : 'chrome'], testCases: [account('Account one'), account('Account two')] };
  for (const p of activePackages(combo!, extras, pattern))
    config.packages[p.name] ??= p.fallbackVersion;
  const created = await post('/api/create', { config, parentDir: root });
  const { projectDir, error } = await created.json() as { projectDir: string, error?: string };
  if (!projectDir)
    throw new Error(error);
  const env = (lines: Record<string, string>) => fs.writeFileSync(path.join(projectDir, '.env'), Object.entries(lines).map(([k, v]) => `${k}=${v}\n`).join(''));
  const api = { projectDir, only: { files: [apiFile(config)], failures: [] } };

  // Without settings, the API example is skipped.
  env({});
  await run('/api/run', { config, projectDir, runTests: false });
  const skipped = await run('/api/project/test', api);
  check('the API example is skipped without API_URL', skipped?.failed === 0 && skipped.passed === 0, skipped);

  env({ API_URL: `${appUrl}api/`, API_TOKEN: 'api-token' });
  check('the API example passes', is(await run('/api/project/test', api), 1, 0), log.slice(-1500));

  // The two tests pass only when they are logged in. One login is enough for both.
  const login = { BASE_URL: appUrl, LOGIN_USER: 'ada', LOGIN_PASSWORD: 'right password', LOGIN_PATH: 'login', ...(onlyRemote ? { REMOTE_URL: remoteUrl } : {}) };
  const suite = { projectDir, only: { tags: ['account'] } };
  logins = 0;
  env(login);
  const loggedIn = await run('/api/project/test', suite);
  check('the tests start logged in', is(loggedIn, 2, 0), loggedIn);
  check('there was one login', logins === 1, logins);

  env({ ...login, REMOTE_URL: remoteUrl });
  connections = 0;
  const remote = await run('/api/project/test', suite);
  check('the tests pass in remote browsers', is(remote, 2, 0), remote);
  check('the remote browsers were used', connections > 0, connections);

  env({ ...login, LOGIN_PASSWORD: 'wrong' });
  wrongLogins = 0;
  const before = log.length;
  const wrong = await run('/api/project/test', suite);
  check('a wrong password fails the tests', !wrong?.passed, wrong);
  check('a wrong password is tried once', wrongLogins === 1, wrongLogins);
  check('the output says what to check', log.slice(before).includes('Check LOGIN_USER, LOGIN_PASSWORD and LOGIN_PATH'), '');
  // In C#, an error in TearDown makes the message of the test "Multiple failures or warnings in test:".
  if (language === 'csharp')
    check('the message of the failed test says the reason', !!wrong?.failures.length && wrong.failures.every(f => f.message.includes('LOGIN_USER')), wrong);

  // JUnit XML for Jenkins and GitLab.
  if (language === 'typescript' || language === 'javascript' || language === 'ruby') {
    const report = path.join(projectDir, 'reports');
    check('there is a JUnit report', fs.existsSync(report) && fs.readdirSync(report).some(f => f.endsWith('.xml')), fs.existsSync(report));
  }
}

const remoteUrl = await startRemote();
for (const { id } of combo.patterns.filter(p => !onlyPattern || p.id === onlyPattern)) {
  console.log(`${combo.id} ${id}`);
  const before = problems.length;
  log = '';
  try {
    await checkPattern(id, remoteUrl);
  } catch (error) {
    console.log(`  WRONG  ${(error as Error).stack}`);
    problems.push(`${id}: ${(error as Error).message}`);
  }
  if (problems.length > before)
    console.log(`\n--- Output of ${id} ---\n${log}\n--- End of the output of ${id} ---\n`);
}
for (const child of children) {
  if (process.platform === 'win32')
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else
    child.kill();
}
await server.close();
app.close();
console.log(problems.length ? `\n${problems.length} wrong:\n${problems.map(p => `- ${p}`).join('\n')}` : '\nAll good.');
setTimeout(() => process.exit(problems.length ? 1 : 0), 1000);
