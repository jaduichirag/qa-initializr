import { allPackages, basePackages, findCombo } from './catalog.ts';
import { validateLibrary, validateTestCases } from './testcases.ts';
import type { Combo, Framework, LockableField, PatternId, ProjectConfig, Standard } from './types.ts';
import { isValidRange, satisfies } from './versions.ts';

export const schemaUrl = 'https://raw.githubusercontent.com/jaduichirag/qa-initializr/main/schema/qa-standard.schema.json';
export const lockableFields: LockableField[] = ['language', 'pattern', 'packages', 'extras', 'browsers'];

export const projectNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// Versions go into files such as pom.xml and requirements.txt, so allow only version characters.
const versionPattern = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

export function defaultConfig(combo: Combo, projectName = 'my-tests'): ProjectConfig {
  const extras = combo.extras.filter(e => e.defaultOn).map(e => e.id);
  const config: ProjectConfig = {
    schemaVersion: 1,
    framework: combo.framework,
    language: combo.language,
    runner: combo.runner,
    pattern: 'pom',
    samples: false,
    projectName,
    packages: {},
    extras,
    browsers: [...combo.defaultBrowsers],
  };
  return normalizePackages(combo, config);
}

/** The packages that are turned on: the required ones, the pattern's, and those of the extras that are on. */
export function activePackages(combo: Combo, extras: string[], pattern: PatternId = 'pom') {
  const all = [...basePackages(combo, pattern), ...combo.extras.filter(e => extras.includes(e.id)).flatMap(e => e.packages)];
  return all.filter((p, i) => all.findIndex(q => q.name === p.name) === i);
}

function normalizePackages(combo: Combo, config: ProjectConfig): ProjectConfig {
  const packages: Record<string, string> = {};
  for (const p of activePackages(combo, config.extras, config.pattern))
    packages[p.name] = config.packages[p.name] ?? p.fallbackVersion;
  return { ...config, packages };
}

export interface ValidationResult {
  config?: ProjectConfig;
  combo?: Combo;
  errors: string[];
}

/**
 * Checks a config that came from the UI or from an imported file, and fills in what is missing.
 * When `framework` is given, a config for the other framework is an error.
 */
export function validateConfig(input: unknown, framework?: Framework): ValidationResult {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return { errors: ['The config must be a JSON object.'] };
  const raw = input as Record<string, unknown>;

  if (raw.schemaVersion !== 1)
    errors.push(`Unsupported schemaVersion ${JSON.stringify(raw.schemaVersion)}. This tool reads schemaVersion 1.`);
  if (framework && raw.framework !== framework)
    errors.push(`This config is for ${String(raw.framework)}, but this tool sets up ${framework} projects.`);
  const combo = findCombo(String(raw.framework), String(raw.language), String(raw.runner));
  if (!combo) {
    errors.push(`No template for framework "${String(raw.framework)}", language "${String(raw.language)}" and runner "${String(raw.runner)}".`);
    return { errors };
  }

  const projectName = typeof raw.projectName === 'string' ? raw.projectName : '';
  if (!projectNamePattern.test(projectName))
    errors.push('projectName must start with a letter or digit and use only letters, digits, ".", "_" and "-" (100 characters at most).');

  // Configs from before design patterns existed have no pattern; they use page objects.
  const pattern = (raw.pattern === undefined ? 'pom' : String(raw.pattern)) as PatternId;
  if (!combo.patterns.some(p => p.id === pattern))
    errors.push(`The "${pattern}" pattern is not available for ${combo.languageLabel} ${combo.framework} yet. Choose from: ${combo.patterns.map(p => p.id).join(', ')}.`);

  // Configs from before this option existed always had the samples.
  if (raw.samples !== undefined && typeof raw.samples !== 'boolean')
    errors.push('samples must be true or false.');
  const samples = raw.samples === undefined ? true : raw.samples === true;

  const extras = Array.isArray(raw.extras) ? raw.extras.map(String) : [];
  for (const id of extras) {
    if (!combo.extras.some(e => e.id === id))
      errors.push(`Unknown extra "${id}" for ${combo.languageLabel} ${combo.framework}.`);
  }

  const browsers = Array.isArray(raw.browsers) ? raw.browsers.map(String) : [];
  if (!browsers.length)
    errors.push('Choose at least one browser.');
  for (const b of browsers) {
    if (!combo.browsers.includes(b))
      errors.push(`Unknown browser "${b}". Choose from: ${combo.browsers.join(', ')}.`);
  }

  const packages: Record<string, string> = {};
  const rawPackages = raw.packages ?? {};
  if (typeof rawPackages !== 'object' || rawPackages === null || Array.isArray(rawPackages)) {
    errors.push('packages must be an object that maps a package name to a version.');
  } else {
    const known = new Set(allPackages(combo).map(p => p.name));
    for (const [name, version] of Object.entries(rawPackages)) {
      if (!known.has(name)) {
        errors.push(`Unknown package "${name}".`);
        continue;
      }
      if (typeof version !== 'string' || !versionPattern.test(version)) {
        errors.push(`"${String(version)}" is not a valid version for ${name}.`);
        continue;
      }
      packages[name] = version;
    }
  }

  const lib = validateLibrary(raw.elements, raw.methods);
  errors.push(...lib.errors);
  const cases = validateTestCases(raw.testCases, lib.methods);
  errors.push(...cases.errors);

  let standard: Standard | undefined;
  if (raw.standard !== undefined)
    standard = validateStandard(raw.standard, combo, errors);

  if (errors.length)
    return { errors, combo };
  const config = normalizePackages(combo, {
    schemaVersion: 1,
    framework: combo.framework,
    language: combo.language,
    runner: combo.runner,
    pattern,
    samples,
    projectName,
    packages,
    extras: combo.extras.map(e => e.id).filter(id => extras.includes(id)),
    browsers: combo.browsers.filter(b => browsers.includes(b)),
    ...(cases.testCases.length ? { testCases: cases.testCases } : {}),
    ...(lib.elements.length ? { elements: lib.elements } : {}),
    ...(lib.methods.length ? { methods: lib.methods } : {}),
    ...(standard ? { standard } : {}),
  });
  if (standard) {
    for (const [name, range] of Object.entries(standard.versionRanges)) {
      const version = config.packages[name];
      if (version && !satisfies(version, range))
        errors.push(`${name} ${version} is outside the range "${range}" that the standard allows.`);
    }
    if (errors.length)
      return { errors, combo };
  }
  return { config, combo, errors };
}

function validateStandard(input: unknown, combo: Combo, errors: string[]): Standard | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    errors.push('standard must be an object with name, locked and versionRanges.');
    return undefined;
  }
  const raw = input as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length > 100)
    errors.push('standard.name can have 100 characters at most.');
  const locked = Array.isArray(raw.locked) ? raw.locked.map(String) : [];
  for (const field of locked) {
    if (!lockableFields.includes(field as LockableField))
      errors.push(`standard.locked has "${field}". Use: ${lockableFields.join(', ')}.`);
  }
  const versionRanges: Record<string, string> = {};
  const rawRanges = raw.versionRanges ?? {};
  if (typeof rawRanges !== 'object' || rawRanges === null || Array.isArray(rawRanges)) {
    errors.push('standard.versionRanges must map a package name to a range.');
  } else {
    const known = new Set(allPackages(combo).map(p => p.name));
    for (const [pkg, range] of Object.entries(rawRanges)) {
      if (!known.has(pkg))
        errors.push(`standard.versionRanges has an unknown package "${pkg}".`);
      else if (typeof range !== 'string' || !isValidRange(range))
        errors.push(`"${String(range)}" is not a valid version range for ${pkg}. Examples: ^1.60.0, ~4.55.0, >=1.60.0 <2.0.0.`);
      else
        versionRanges[pkg] = range;
    }
  }
  return {
    name,
    locked: lockableFields.filter(f => locked.includes(f)),
    versionRanges,
  };
}

/**
 * Checks a config against a standard that the tool was started with, for example with --preset.
 * Returns the rules that the config breaks.
 */
export function checkAgainstStandard(standardConfig: ProjectConfig, config: ProjectConfig): string[] {
  const standard = standardConfig.standard;
  if (!standard)
    return [];
  const errors: string[] = [];
  const label = standard.name ? `The standard "${standard.name}"` : 'The standard';
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(config.standard, standard))
    errors.push(`${label} cannot be removed or changed here.`);
  if (standard.locked.includes('language') && (config.language !== standardConfig.language || config.runner !== standardConfig.runner))
    errors.push(`${label} locks the language to ${standardConfig.language} with ${standardConfig.runner}.`);
  if (standard.locked.includes('pattern') && config.pattern !== standardConfig.pattern)
    errors.push(`${label} locks the design pattern to ${standardConfig.pattern}.`);
  if (standard.locked.includes('extras') && !same(config.extras, standardConfig.extras))
    errors.push(`${label} locks the features and optional packages: ${standardConfig.extras.join(', ') || 'none'}.`);
  if (standard.locked.includes('browsers') && !same(config.browsers, standardConfig.browsers))
    errors.push(`${label} locks the browsers: ${standardConfig.browsers.join(', ')}.`);
  if (standard.locked.includes('packages')) {
    for (const [name, version] of Object.entries(config.packages)) {
      const expected = standardConfig.packages[name];
      if (expected && expected !== version)
        errors.push(`${label} locks ${name} to ${expected}.`);
    }
  }
  return errors;
}
