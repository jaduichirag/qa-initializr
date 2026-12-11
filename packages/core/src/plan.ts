import { playwrightNodeFiles } from './templates/playwrightNode.ts';
import { pythonFiles } from './templates/python.ts';
import { seleniumJavaFiles } from './templates/seleniumJava.ts';
import type { Combo, Platform, PlannedCommand, ProjectConfig, ProjectPlan } from './types.ts';

function cmd(label: string, command: string, ...args: string[]): PlannedCommand {
  return { label, command, args };
}

export function currentPlatform(): Platform {
  return process.platform === 'win32' ? 'win32' : 'posix';
}

export function buildPlan(config: ProjectConfig, combo: Combo, platform: Platform = currentPlatform()): ProjectPlan {
  if (config.language === 'typescript' || config.language === 'javascript') {
    return {
      files: playwrightNodeFiles(config, combo),
      setupCommands: [
        cmd('Install packages', 'npm', 'install'),
        cmd('Install browsers', 'npx', 'playwright', 'install', ...config.browsers),
      ],
      testCommand: cmd('Run the tests', 'npx', 'playwright', 'test'),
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
  return {
    files: seleniumJavaFiles(config, combo),
    setupCommands: [cmd('Download packages and compile', 'mvn', '-B', 'test-compile')],
    testCommand: cmd('Run the tests', 'mvn', '-B', 'test'),
  };
}

/** Shows a command the way a user would type it. */
export function commandLine(c: PlannedCommand): string {
  return [c.command, ...c.args].join(' ');
}
