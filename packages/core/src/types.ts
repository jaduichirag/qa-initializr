export type Framework = 'playwright' | 'selenium';
export type Language = 'typescript' | 'javascript' | 'python' | 'java' | 'csharp' | 'ruby';
export type Registry = 'npm' | 'pypi' | 'maven' | 'nuget' | 'rubygems';

/** One package that a project can install. */
export interface PackageDef {
  /** Name as the user sees it: the npm, PyPI, NuGet or RubyGems name, or Maven "group:artifact". */
  name: string;
  registry: Registry;
  /** Used when the registry cannot be reached. */
  fallbackVersion: string;
  /** Required packages are always installed and cannot be turned off. */
  required: boolean;
  description: string;
}

/** An optional feature, such as a report or a CI file. */
export interface ExtraDef {
  id: string;
  label: string;
  description: string;
  /** Packages that the extra adds. Some extras only add files. */
  packages: PackageDef[];
  defaultOn: boolean;
}

/** One supported framework, language and test runner combination. */
export interface Combo {
  id: string;
  framework: Framework;
  language: Language;
  languageLabel: string;
  runner: string;
  runnerLabel: string;
  packages: PackageDef[];
  extras: ExtraDef[];
  browsers: string[];
  defaultBrowsers: string[];
}

export type LockableField = 'language' | 'packages' | 'extras' | 'browsers';

/** Rules that a team lead adds to a config, so that a team uses the same setup. */
export interface Standard {
  /** For example "ACME QA standard". */
  name: string;
  /**
   * Choices that people cannot change: the language and runner, every package version,
   * the extras that are on, and the browsers.
   */
  locked: LockableField[];
  /** Allowed versions per package, such as "^1.60.0", "~4.55.0" or ">=1.60.0 <2.0.0". */
  versionRanges: Record<string, string>;
}

/** What the user chose. This is also the file that export and import use. */
export interface ProjectConfig {
  schemaVersion: 1;
  framework: Framework;
  language: Language;
  runner: string;
  projectName: string;
  /** Package name to version, for every package that is turned on. */
  packages: Record<string, string>;
  /** Ids of the extras that are turned on. */
  extras: string[];
  browsers: string[];
  /** Present when the config is a team standard. */
  standard?: Standard;
}

export interface PlannedFile {
  path: string;
  content: string;
}

export interface PlannedCommand {
  label: string;
  command: string;
  args: string[];
}

export interface ProjectPlan {
  files: PlannedFile[];
  /** Commands that set up the project, in order. */
  setupCommands: PlannedCommand[];
  /** The command that runs the sample tests. */
  testCommand: PlannedCommand;
}

export type Platform = 'win32' | 'posix';
