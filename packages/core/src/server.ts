import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { allPackages, combos as allCombos, findCombo, patternInfo, patternOrder } from './catalog.ts';
import { updateProject } from './check.ts';
import { checkAgainstStandard, defaultConfig, validateConfig } from './config.ts';
import { cloneRepo, detectProject, detectProjects, ImportError, importedPlan, latestConfig, localProjectDir, packageReport, parseGitUrl, type DetectedProject } from './import.ts';
import { buildPlan, commandLine } from './plan.ts';
import { ProjectError, runSetup, writeProject } from './project.ts';
import type { Framework, ProjectConfig } from './types.ts';
import { getVersions, isValidRange, satisfies } from './versions.ts';
import { createZip } from './zip.ts';

export interface ServerOptions {
  framework: Framework;
  uiDir: string;
  port: number;
  toolName: string;
  toolVersion: string;
  /** A checked config to start from. Its standard, if it has one, is enforced. */
  preset?: ProjectConfig;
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

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000)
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
  const token = randomBytes(24).toString('hex');
  const createdDirs = new Set<string>();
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
      });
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

    const body = await readJson(req);
    if (url.pathname.startsWith('/api/import')) {
      await handleImport(url.pathname, body, res);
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
        createdDirs.add(projectDir);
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
      if (!createdDirs.has(projectDir))
        throw new HttpError(400, 'Create the project first.');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      // An empty framework has no tests to run.
      const ok = await runSetup(plan, projectDir, body.runTests === true && config.samples, text => res.write(text));
      res.end(ok ? '\n[qa-initializr] success\n' : '\n[qa-initializr] failed\n');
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
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      const ok = await runSetup(importedPlan(project, dir), dir, body.runTests === true, text => res.write(text));
      res.end(ok ? '\n[qa-initializr] success\n' : '\n[qa-initializr] failed\n');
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
