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
  /** Shown with the features also when it has packages, as the packages are only a part of it. */
  feature?: boolean;
}

export type PatternId = 'pom' | 'data-driven' | 'keyword-driven' | 'hybrid' | 'bdd';

/** A way to organize the tests, such as page objects or BDD. */
export interface PatternDef {
  id: PatternId;
  label: string;
  description: string;
  /** Packages that the pattern needs, such as a CSV reader or a BDD library. */
  packages: PackageDef[];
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
  /** The design patterns this combination can create. Page objects come first. */
  patterns: PatternDef[];
  extras: ExtraDef[];
  browsers: string[];
  defaultBrowsers: string[];
}

export type LockableField = 'language' | 'pattern' | 'packages' | 'extras' | 'browsers';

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
  /** How the tests are organized. Configs without it use page objects. */
  pattern: PatternId;
  /** Add the demo site and sample tests. Without them the project is an empty framework. */
  samples: boolean;
  projectName: string;
  /** Package name to version, for every package that is turned on. */
  packages: Record<string, string>;
  /** Ids of the extras that are turned on. */
  extras: string[];
  browsers: string[];
  /** Test cases written in the step editor or imported from a file. Each one becomes a test. */
  testCases?: TestCase[];
  /** Elements with a name, that steps use as their target. */
  elements?: NamedElement[];
  /** Steps with a name, that test cases run with a Call method step. */
  methods?: TestMethod[];
  /** Present when the config is a team standard. */
  standard?: Standard;
}

export type { NamedElement, TestCase, TestMethod, TestStep } from './testcases.ts';
import type { NamedElement, TestCase, TestMethod } from './testcases.ts';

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
