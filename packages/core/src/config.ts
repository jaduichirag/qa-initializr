import { findCombo } from './catalog.ts';
import type { Combo, Framework, ProjectConfig } from './types.ts';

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
    projectName,
    packages: {},
    extras,
    browsers: [...combo.defaultBrowsers],
  };
  return normalizePackages(combo, config);
}

/** The packages that are turned on: the required ones and those of the extras that are on. */
export function activePackages(combo: Combo, extras: string[]) {
  return [...combo.packages, ...combo.extras.filter(e => extras.includes(e.id)).flatMap(e => e.packages)];
}

function normalizePackages(combo: Combo, config: ProjectConfig): ProjectConfig {
  const packages: Record<string, string> = {};
  for (const p of activePackages(combo, config.extras))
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
    const known = new Set([...combo.packages, ...combo.extras.flatMap(e => e.packages)].map(p => p.name));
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

  if (errors.length)
    return { errors, combo };
  const config = normalizePackages(combo, {
    schemaVersion: 1,
    framework: combo.framework,
    language: combo.language,
    runner: combo.runner,
    projectName,
    packages,
    extras: combo.extras.map(e => e.id).filter(id => extras.includes(id)),
    browsers: combo.browsers.filter(b => browsers.includes(b)),
  });
  return { config, combo, errors };
}
