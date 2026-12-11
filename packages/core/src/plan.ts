import { dotnetFiles } from './templates/dotnet.ts';
import { javaFiles } from './templates/java.ts';
import { playwrightNodeFiles } from './templates/playwrightNode.ts';
import { pythonFiles } from './templates/python.ts';
import { rubyFiles } from './templates/ruby.ts';
import { seleniumNodeFiles } from './templates/seleniumNode.ts';
import type { Combo, Platform, PlannedCommand, ProjectConfig, ProjectPlan } from './types.ts';

function cmd(label: string, command: string, ...args: string[]): PlannedCommand {
  return { label, command, args };
}

export function currentPlatform(): Platform {
  return process.platform === 'win32' ? 'win32' : 'posix';
}

export function buildPlan(config: ProjectConfig, combo: Combo, platform: Platform = currentPlatform()): ProjectPlan {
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
      testCommand: cmd('Run the tests', 'bundle', 'exec', 'rspec'),
    };
  }
  return {
    files: javaFiles(config, combo),
    setupCommands: [cmd('Download packages and compile', 'mvn', '-B', 'test-compile')],
    testCommand: cmd('Run the tests', 'mvn', '-B', 'test'),
  };
}

/** Shows a command the way a user would type it. */
export function commandLine(c: PlannedCommand): string {
  return [c.command, ...c.args].join(' ');
}
