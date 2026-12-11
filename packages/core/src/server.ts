import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { allPackages, combos as allCombos, findCombo, patternInfo, patternOrder } from './catalog.ts';
import { updateProject } from './check.ts';
import { checkAgainstStandard, defaultConfig, validateConfig } from './config.ts';
import { cloneRepo, detectProject, detectProjects, ImportError, importedPlan, latestConfig, localProjectDir, packageReport, parseGitUrl, type DetectedProject } from './import.ts';
import { buildPlan, commandLine } from './plan.ts';
import { notReadyReason, ProjectError, runSetup, writeProject } from './project.ts';
import type { Combo, Framework, ProjectConfig, ProjectPlan } from './types.ts';
import { getVersions, isValidRange, satisfies } from './versions.ts';
import { FolderError, listFolders, makeFolder } from './folders.ts';
import { scanProject } from './scan.ts';
import { readTestCaseFile, stepActions } from './testcases.ts';
import { addTestCases, listProjectFiles, readProjectFile, WorkspaceError, writeProjectFile } from './workspace.ts';
import { createZip } from './zip.ts';

export interface ServerOptions {
  framework: Framework;
  uiDir: string;
  port: number;
  toolName: string;
  toolVersion: string;
  /** A checked config to start from. Its standard, if it has one, is enforced. */
  preset?: ProjectConfig;
  /**
   * A file that keeps the token between starts, so a page that is open still works after a
   * restart. Without it every start makes a new token.
   */
  tokenFile?: string;
}

const tokenPattern = /^[0-9a-f]{48}$/;

/** The token from the token file, or a new one that is written to it (readable only by this user). */
export function loadToken(tokenFile?: string): string {
  if (tokenFile) {
    try {
      const saved = fs.readFileSync(tokenFile, 'utf8').trim();
      if (tokenPattern.test(saved))
        return saved;
    } catch {
      // No file yet: make one below.
    }
  }
  const token = randomBytes(24).toString('hex');
  if (tokenFile) {
    try {
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
    } catch {
      // Cannot save it: this start still works, the next one makes a new token.
    }
  }
  return token;
}

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

const staticTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw new HttpError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.');
  }
}

export function startServer(options: ServerOptions): Promise<RunningServer> {
  const token = loadToken(options.tokenFile);
  /** Projects that this server created, by folder. */
  const createdProjects = new Map<string, { config: ProjectConfig, combo: Combo }>();
  /** Test projects found in repositories that this server cloned, by folder. */
  const importedProjects = new Map<string, DetectedProject>();
  const preset = options.preset;
  // A preset is made for one language, so only that language is offered.
  // Both frameworks are offered, the tool's own first, so the page can switch between them.
  // A preset is made for one language, so then only that one is offered.
  const combos = preset
    ? [findCombo(preset.framework, preset.language, preset.runner)!]
    : [...allCombos.filter(c => c.framework === options.framework), ...allCombos.filter(c => c.framework !== options.framework)];

  function checkConfig(input: unknown) {
    const result = validateConfig(input);
    if (!result.config || !result.combo)
      throw new HttpError(400, result.errors.join('\n'));
    const broken = preset ? checkAgainstStandard(preset, result.config) : [];
    if (broken.length)
      throw new HttpError(400, broken.join('\n'));
    return { config: result.config, combo: result.combo };
  }

  function tokenMatches(value: string | undefined): boolean {
    if (!value || value.length !== token.length)
      return false;
    return timingSafeEqual(Buffer.from(value), Buffer.from(token));
  }

  /**
   * Commands that run in a project folder (install, tests). They keep running when the page is
   * refreshed or closed, so the page can attach to them again, and a second run in the same folder
   * is refused while one is going.
   */
  interface Job {
    id: string;
    dir: string;
    title: string;
    startedAt: number;
    output: string;
    done: boolean;
    ok: boolean;
    listeners: Set<http.ServerResponse>;
  }
  const jobs = new Map<string, Job>();
  const streamHeaders = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

  async function streamJob(res: http.ServerResponse, dir: string, title: string, work: (write: (text: string) => void) => Promise<boolean>) {
    const running = [...jobs.values()].find(j => !j.done && j.dir === dir);
    if (running)
      throw new HttpError(409, `"${running.title}" is still running in this folder. Wait for it to finish, then try again.`);
    // Finished jobs are kept a while for a page that attaches late; drop the old ones.
    for (const old of jobs.values()) {
      if (old.done && Date.now() - old.startedAt > 30 * 60_000)
        jobs.delete(old.id);
    }
    const job: Job = { id: randomBytes(8).toString('hex'), dir, title, startedAt: Date.now(), output: '', done: false, ok: false, listeners: new Set([res]) };
    jobs.set(job.id, job);
    res.writeHead(200, { ...streamHeaders, 'x-qa-job': job.id });
    res.on('close', () => job.listeners.delete(res));
    const write = (text: string) => {
      job.output = (job.output + text).slice(-500_000);
      for (const listener of job.listeners)
        listener.write(text);
    };
    try {
      job.ok = await work(write);
    } catch (error) {
      write(`\n${(error as Error).message}\n`);
      job.ok = false;
    }
    job.done = true;
    const end = job.ok ? '\n[qa-initializr] success\n' : '\n[qa-initializr] failed\n';
    job.output += end;
    for (const listener of job.listeners)
      listener.end(end);
    job.listeners.clear();
  }

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (!tokenMatches(req.headers['x-qa-token'] as string | undefined))
      throw new HttpError(403, 'Missing or wrong token. Open the address that the tool printed.');

    if (req.method === 'GET' && url.pathname === '/api/catalog') {
      sendJson(res, 200, {
        tool: { name: options.toolName, version: options.toolVersion },
        framework: options.framework,
        combos,
        defaults: Object.fromEntries(combos.map(c => [c.id, preset ?? defaultConfig(c)])),
        preset: preset ?? null,
        parentDir: process.cwd(),
        patterns: patternOrder.map(id => ({ id, ...patternInfo[id] })),
        stepActions,
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      sendJson(res, 200, { jobs: [...jobs.values()].map(j => ({ id: j.id, dir: j.dir, title: j.title, startedAt: j.startedAt, done: j.done, ok: j.ok })) });
      return;
    }
    if (url.pathname === '/api/jobs/attach') {
      const job = jobs.get(String((await readJson(req)).id ?? ''));
      if (!job)
        throw new HttpError(404, 'That run is no longer known. It may have ended before the tool restarted.');
      res.writeHead(200, { ...streamHeaders, 'x-qa-job': job.id });
      if (job.done) {
        res.end(job.output);
        return;
      }
      res.write(job.output);
      job.listeners.add(res);
      res.on('close', () => job.listeners.delete(res));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/versions') {
      const combo = combos.find(c => c.id === url.searchParams.get('combo'));
      const def = combo && allPackages(combo).find(p => p.name === url.searchParams.get('package'));
      if (!def)
        throw new HttpError(404, 'Unknown package.');
      const list = await getVersions(def);
      const range = url.searchParams.get('range');
      if (range && isValidRange(range)) {
        // Only offer the versions that the standard allows.
        const versions = list.versions.filter(v => satisfies(v, range));
        sendJson(res, 200, { ...list, versions, latest: versions[0] ?? list.latest });
        return;
      }
      sendJson(res, 200, list);
      return;
    }
    if (req.method !== 'POST')
      throw new HttpError(404, 'Not found.');

    // An uploaded Excel file is sent as base64, so it may be larger than other requests.
    const body = await readJson(req, url.pathname === '/api/testcases/parse' ? 15_000_000 : 1_000_000);
    if (url.pathname.startsWith('/api/import')) {
      await handleImport(url.pathname, body, res);
      return;
    }
    if (url.pathname === '/api/folders' || url.pathname === '/api/folders/new') {
      try {
        if (url.pathname === '/api/folders/new')
          sendJson(res, 200, listFolders(makeFolder(body.dir, body.name)));
        else
          sendJson(res, 200, listFolders(body.dir));
      } catch (error) {
        if (error instanceof FolderError)
          throw new HttpError(400, error.message);
        throw error;
      }
      return;
    }
    if (url.pathname.startsWith('/api/testcases/') || url.pathname.startsWith('/api/project/')) {
      await handleProject(url.pathname, body, res);
      return;
    }
    if (url.pathname === '/api/validate') {
      const result = validateConfig(body.config);
      sendJson(res, 200, { config: result.config ?? null, errors: result.errors });
      return;
    }
    const { config, combo } = checkConfig(body.config);
    const plan = buildPlan(config, combo);

    if (url.pathname === '/api/plan') {
      sendJson(res, 200, {
        config,
        files: plan.files,
        setupCommands: plan.setupCommands.map(c => ({ label: c.label, line: commandLine(c) })),
        testCommand: { label: plan.testCommand.label, line: commandLine(plan.testCommand) },
      });
      return;
    }
    if (url.pathname === '/api/zip') {
      const zip = createZip(plan.files.map(f => ({ path: `${config.projectName}/${f.path}`, content: f.content })));
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${config.projectName}.zip"`,
        'cache-control': 'no-store',
      });
      res.end(zip);
      return;
    }
    if (url.pathname === '/api/create') {
      if (typeof body.parentDir !== 'string' || !body.parentDir.trim())
        throw new HttpError(400, 'Choose a folder for the project.');
      try {
        const projectDir = writeProject(plan, body.parentDir.trim(), config.projectName);
        createdProjects.set(projectDir, { config, combo });
        sendJson(res, 200, { projectDir });
      } catch (error) {
        if (error instanceof ProjectError)
          throw new HttpError(400, error.message);
        throw error;
      }
      return;
    }
    if (url.pathname === '/api/run') {
      const projectDir = path.resolve(String(body.projectDir ?? ''));
      // Only run commands in a project that this server created.
      if (!createdProjects.has(projectDir))
        throw new HttpError(400, 'Create the project first.');
      // An empty framework without test cases has no tests to run.
      const hasTests = config.samples || !!config.testCases?.length;
      const runTests = body.runTests === true && hasTests;
      await streamJob(res, projectDir, `${runTests ? 'Installing and testing' : 'Installing'} ${path.basename(projectDir)}`,
          write => runSetup(plan, projectDir, runTests, write));
      return;
    }
    throw new HttpError(404, 'Not found.');
  }

  /** Describes a found test project for the page, with its package versions. */
  async function describeProject(project: DetectedProject, dir: string) {
    const plan = importedPlan(project, dir);
    return {
      path: project.path,
      dir,
      comboId: project.combo.id,
      config: project.config,
      notes: project.notes,
      packages: await packageReport(project, dir),
      scan: scanProject(dir, project.combo, project.config),
      setupCommands: plan.setupCommands.map(c => ({ label: c.label, line: commandLine(c) })),
      testCommand: { label: plan.testCommand.label, line: commandLine(plan.testCommand) },
    };
  }

  function importedProject(value: unknown): { dir: string, project: DetectedProject } {
    const dir = path.resolve(String(value ?? ''));
    const project = importedProjects.get(dir);
    // Only work on folders that were imported or opened through this server.
    if (!project)
      throw new HttpError(400, 'Import the project first.');
    return { dir, project };
  }

  /** A project that this server created or opened, with what is needed to work on it. */
  function knownProject(value: unknown): { dir: string, config: ProjectConfig, combo: Combo, plan: ProjectPlan } {
    const dir = path.resolve(String(value ?? ''));
    const created = createdProjects.get(dir);
    if (created)
      return { dir, ...created, plan: buildPlan(created.config, created.combo) };
    const imported = importedProjects.get(dir);
    if (imported)
      return { dir, config: imported.config, combo: imported.combo, plan: importedPlan(imported, dir) };
    // Only work on folders that were created or opened through this server.
    throw new HttpError(400, 'Create or open the project first.');
  }

  async function handleProject(pathname: string, body: Record<string, any>, res: http.ServerResponse) {
    try {
      if (pathname === '/api/testcases/parse') {
        if (typeof body.data !== 'string' || typeof body.fileName !== 'string')
          throw new HttpError(400, 'Choose a CSV or Excel file.');
        sendJson(res, 200, await readTestCaseFile(body.fileName, Buffer.from(body.data, 'base64')));
        return;
      }
      const project = knownProject(body.projectDir);
      if (pathname === '/api/project/testcases') {
        const result = addTestCases(project.dir, project.config, project.combo, body.testCases, body.dryRun === true);
        sendJson(res, 200, result);
        return;
      }
      if (pathname === '/api/project/files') {
        sendJson(res, 200, { ...listProjectFiles(project.dir), testCommand: commandLine(project.plan.testCommand) });
        return;
      }
      if (pathname === '/api/project/file') {
        sendJson(res, 200, { path: body.path, content: readProjectFile(project.dir, body.path) });
        return;
      }
      if (pathname === '/api/project/save') {
        writeProjectFile(project.dir, body.path, body.content, body.create === true);
        sendJson(res, 200, { saved: body.path });
        return;
      }
      if (pathname === '/api/project/test') {
        // Only the test command: the packages were installed when the project was set up.
        await streamJob(res, project.dir, `Testing ${path.basename(project.dir)}`, async write => {
          const reason = notReadyReason(project.config, project.dir);
          if (reason) {
            write(`Hint: ${reason}\n`);
            return false;
          }
          return runSetup({ ...project.plan, setupCommands: [] }, project.dir, true, write);
        });
        return;
      }
    } catch (error) {
      if (error instanceof WorkspaceError)
        throw new HttpError(400, error.message);
      throw error;
    }
    throw new HttpError(404, 'Not found.');
  }

  async function handleImport(pathname: string, body: Record<string, any>, res: http.ServerResponse) {
    if (pathname === '/api/import') {
      if (typeof body.parentDir !== 'string' || !body.parentDir.trim())
        throw new HttpError(400, 'Choose a folder to put the project in.');
      let source;
      try {
        source = parseGitUrl(String(body.url ?? ''));
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      const folderName = typeof body.folderName === 'string' && body.folderName.trim() ? body.folderName.trim() : source.repoName;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(folderName))
        throw new HttpError(400, 'The folder name may use only letters, digits, ".", "_" and "-".');
      const target = path.resolve(body.parentDir.trim(), folderName);
      const existed = fs.existsSync(target);
      let log = '';
      try {
        await cloneRepo(source, target, {
          branch: typeof body.branch === 'string' ? body.branch.trim() : undefined,
          token: typeof body.token === 'string' ? body.token : undefined,
        }, text => log += text);
      } catch (error) {
        // Remove a half-cloned folder, but only one that this call created.
        if (!existed && fs.existsSync(target))
          fs.rmSync(target, { recursive: true, force: true });
        if (error instanceof ImportError)
          throw new HttpError(400, error.message);
        throw error;
      }
      let projects = detectProjects(target);
      if (source.subdir)
        projects = projects.filter(p => p.path === source.subdir || p.path.startsWith(source.subdir + '/'));
      const described = [];
      for (const project of projects) {
        const dir = path.join(target, project.path);
        importedProjects.set(dir, project);
        described.push(await describeProject(project, dir));
      }
      sendJson(res, 200, { repoDir: target, log, projects: described });
      return;
    }
    if (pathname === '/api/import/local') {
      // A project that is already on this computer: read it where it is, nothing is copied.
      let dir;
      try {
        dir = localProjectDir(String(body.dir ?? ''));
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      const described = [];
      for (const project of detectProjects(dir)) {
        const projectDir = path.join(dir, project.path);
        importedProjects.set(projectDir, project);
        described.push(await describeProject(project, projectDir));
      }
      sendJson(res, 200, { repoDir: dir, log: '', projects: described });
      return;
    }
    if (pathname === '/api/import/update') {
      const { dir, project } = importedProject(body.projectDir);
      const report = await packageReport(project, dir);
      const result = updateProject(latestConfig(project, report), project.combo, dir);
      // Read the project again so the page shows the new versions.
      const fresh = detectProject(dir) ?? project;
      importedProjects.set(dir, { ...fresh, path: project.path });
      sendJson(res, 200, { ...result, project: await describeProject({ ...fresh, path: project.path }, dir) });
      return;
    }
    if (pathname === '/api/import/run') {
      const { dir, project } = importedProject(body.projectDir);
      await streamJob(res, dir, `${body.runTests === true ? 'Installing and testing' : 'Installing'} ${path.basename(dir)}`,
          write => runSetup(importedPlan(project, dir), dir, body.runTests === true, write));
      return;
    }
    throw new HttpError(404, 'Not found.');
  }

  function serveStatic(res: http.ServerResponse, pathname: string) {
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[a-z0-9-]+\.(html|js|css|svg)$/.test(name))
      throw new HttpError(404, 'Not found.');
    const file = path.join(options.uiDir, name);
    if (!fs.existsSync(file))
      throw new HttpError(404, 'Not found.');
    res.writeHead(200, {
      'content-type': staticTypes[path.extname(name)],
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'",
    });
    res.end(fs.readFileSync(file));
  }

  return new Promise((resolve, reject) => {
    let port = 0;
    const server = http.createServer(async (req, res) => {
      try {
        // Only answer requests addressed to this server, so other sites cannot reach it
        // through a DNS rebinding attack.
        const host = req.headers.host ?? '';
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
          throw new HttpError(403, 'Unexpected host.');
        const url = new URL(req.url ?? '/', `http://${host}`);
        if (url.pathname.startsWith('/api/'))
          await handleApi(req, res, url);
        else
          serveStatic(res, url.pathname);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        const message = error instanceof Error ? error.message : String(error);
        if (!res.headersSent)
          sendJson(res, status, { error: message });
        else
          res.end(`\n${message}\n`);
      }
    });
    server.on('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      port = (server.address() as { port: number }).port;
      resolve({
        url: `http://127.0.0.1:${port}/?token=${token}`,
        close: () => new Promise<void>(done => server.close(() => done())),
      });
    });
  });
}
