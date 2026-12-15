import { dotnetFiles } from './templates/dotnet.ts';
import { javaFiles } from './templates/java.ts';
import { playwrightNodeFiles } from './templates/playwrightNode.ts';
import { pythonFiles } from './templates/python.ts';
import { rubyFiles } from './templates/ruby.ts';
import { seleniumNodeFiles } from './templates/seleniumNode.ts';
import { caseFiles, filesByCase, toSaved, type Writer } from './saved.ts';
import { libraryComment, libraryFileName, testCaseFiles } from './testcases.ts';
import type { Combo, Platform, PlannedCommand, ProjectConfig, ProjectPlan } from './types.ts';

function cmd(label: string, command: string, ...args: string[]): PlannedCommand {
  return { label, command, args };
}

export function currentPlatform(): Platform {
  return process.platform === 'win32' ? 'win32' : 'posix';
}

export function buildPlan(config: ProjectConfig, combo: Combo, platform: Platform = currentPlatform()): ProjectPlan {
  const plan = buildTemplatePlan(config, combo, platform);
  // Named elements and methods stay with the project, to change and use them in Project home.
  if (config.elements?.length || config.methods?.length) {
    plan.files.push({
      path: libraryFileName,
      content: JSON.stringify({
        $comment: libraryComment,
        elements: config.elements ?? [],
        methods: config.methods ?? [],
      }, null, 2) + '\n',
    });
  }
  if (!config.testCases?.length)
    return plan;
  // Test cases become tests next to the template files. Shared files, such as the
  // keyword-driven locators.json, are merged into the template's version.
  const byPath = new Map(plan.files.map(f => [f.path.toLowerCase(), f]));
  const existing = (path: string) => byPath.get(path.toLowerCase())?.content ?? null;
  const write: Writer = (cases, seen) => testCaseFiles(config, combo, cases, seen);
  const generated = write(config.testCases, existing);
  const saved = toSaved(config.testCases, filesByCase(write, config.testCases, existing), generated.files, { elements: config.elements ?? [], methods: config.methods ?? [] });
  for (const file of generated.files) {
    const same = byPath.get(file.path.toLowerCase());
    if (same)
      same.content = file.content;
    else
      plan.files.push(file);
  }
  // To change them later in Project home.
  plan.files.push(...caseFiles(saved, path => byPath.has(path)));
  // An emptied folder no longer needs its placeholder.
  plan.files = plan.files.filter(f => !f.path.endsWith('/.gitkeep') || !plan.files.some(o => o !== f && o.path.startsWith(f.path.slice(0, -'.gitkeep'.length))));
  return plan;
}

function buildTemplatePlan(config: ProjectConfig, combo: Combo, platform: Platform): ProjectPlan {
  if ((config.language === 'typescript' || config.language === 'javascript') && config.framework === 'selenium') {
    return {
      files: seleniumNodeFiles(config, combo),
      setupCommands: [cmd('Install packages', 'npm', 'install')],
      testCommand: cmd('Run the tests', 'npm', 'test'),
    };
  }
  if (config.language === 'typescript' || config.language === 'javascript') {
    return {
      files: playwrightNodeFiles(config, combo),
      setupCommands: [
        cmd('Install packages', 'npm', 'install'),
        cmd('Install browsers', 'npx', 'playwright', 'install', ...config.browsers),
      ],
      // npm test runs "playwright test", and for BDD first turns the feature files into tests.
      testCommand: cmd('Run the tests', 'npm', 'test'),
    };
  }
  if (config.language === 'python') {
    const python = platform === 'win32' ? 'python' : 'python3';
    const venvPython = platform === 'win32' ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
    const setupCommands = [
      cmd('Create a virtual environment', python, '-m', 'venv', '.venv'),
      cmd('Install packages', venvPython, '-m', 'pip', 'install', '-r', 'requirements.txt'),
    ];
    if (config.framework === 'playwright')
      setupCommands.push(cmd('Install browsers', venvPython, '-m', 'playwright', 'install', ...config.browsers));
    return {
      files: pythonFiles(config, combo),
      setupCommands,
      testCommand: cmd('Run the tests', venvPython, '-m', 'pytest'),
    };
  }
  if (config.language === 'csharp') {
    return {
      files: dotnetFiles(config, combo),
      setupCommands: [cmd('Download packages and build', 'dotnet', 'build')],
      testCommand: cmd('Run the tests', 'dotnet', 'test', '--no-build'),
    };
  }
  if (config.language === 'ruby') {
    return {
      files: rubyFiles(config, combo),
      setupCommands: [cmd('Install gems', 'bundle', 'install')],
      testCommand: cmd('Run the tests', 'bundle', 'exec', config.pattern === 'bdd' ? 'cucumber' : 'rspec'),
    };
  }
  return {
    files: javaFiles(config, combo),
    setupCommands: [cmd('Download packages and compile', 'mvn', '-B', 'test-compile')],
    testCommand: cmd('Run the tests', 'mvn', '-B', 'test'),
  };
}

/** Whether the new project has tests to run: the samples, or test cases of its own. An empty framework has none. */
export function hasTests(config: ProjectConfig): boolean {
  return config.samples || !!config.testCases?.length;
}

/** Shows a command the way a user would type it. */
export function commandLine(c: PlannedCommand): string {
  // Filters such as "log in$|log out$" need quotes. No argument has a quote in it.
  return [c.command, ...c.args].map(arg => /[\s|&<>^();,$*]/.test(arg) ? `"${arg}"` : arg).join(' ');
}
