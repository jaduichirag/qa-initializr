import { combos, patternOrder } from './catalog.ts';
import { lockableFields, schemaUrl } from './config.ts';
import { stepActions } from './testcases.ts';

const uniq = (values: string[]) => [...new Set(values)];

/** The JSON Schema of qa-standard.json, built from the catalog so that it stays in step. */
export function buildSchema() {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: schemaUrl,
    title: 'qa-initializr project config',
    description: 'The choices for a Playwright or Selenium test project, made with playwright-initializr or selenium-initializr. Add "standard" to make it a team standard.',
    type: 'object',
    required: ['schemaVersion', 'framework', 'language', 'runner', 'projectName', 'packages', 'extras', 'browsers'],
    $defs: {
      step: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { enum: Object.keys(stepActions) },
          target: { type: 'string', maxLength: 2000, description: 'The element: the name of a named element, label:Username, role:button:Log in, text:Welcome, placeholder:Search, testid:submit, xpath://h1, or a CSS selector. For callMethod: the name of the method.' },
          value: { type: 'string', maxLength: 2000, description: 'For callMethod: the values of its inputs, separated by ;.' },
          name: { type: 'string', maxLength: 200, description: 'For an If or a loop: a name that says what it is for.' },
        },
        additionalProperties: false,
      },
    },
    properties: {
      $schema: { type: 'string' },
      schemaVersion: { const: 1 },
      framework: { enum: uniq(combos.map(c => c.framework)) },
      language: { enum: uniq(combos.map(c => c.language)) },
      runner: { enum: uniq(combos.map(c => c.runner)) },
      pattern: { enum: patternOrder, description: 'How the tests are organized. Default: pom (page objects).' },
      samples: { type: 'boolean', description: 'Add the demo site and sample tests. Without them the project is an empty framework. Default: true.' },
      projectName: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' },
      packages: {
        type: 'object',
        description: 'Package name to exact version.',
        propertyNames: { enum: uniq(combos.flatMap(c => [...c.packages, ...c.patterns.flatMap(p => p.packages), ...c.extras.flatMap(e => e.packages)]).map(p => p.name)).sort() },
        additionalProperties: { type: 'string', pattern: '^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$' },
      },
      extras: { type: 'array', uniqueItems: true, items: { enum: uniq(combos.flatMap(c => c.extras.map(e => e.id))).sort() } },
      browsers: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: uniq(combos.flatMap(c => c.browsers)) } },
      elements: {
        type: 'array',
        maxItems: 300,
        description: 'Elements with a name, such as "Login button" for role:button:Log in, and the page they are on. Steps use "Page > Element", such as "Login page > Log in button", or the name alone for an element without a page. The code gets one locator for each, grouped by page.',
        items: {
          type: 'object',
          required: ['name', 'target'],
          properties: {
            name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9 _-]{0,59}$' },
            target: { type: 'string', minLength: 1, maxLength: 2000 },
            page: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9 _-]{0,59}$', description: 'The page the element is on, such as Login page.' },
          },
          additionalProperties: false,
        },
      },
      methods: {
        type: 'array',
        maxItems: 50,
        description: 'Steps with a name, such as "Log in", that test cases run with a callMethod step. Their inputs are used as ${name} in the steps.',
        items: {
          type: 'object',
          required: ['name', 'steps'],
          properties: {
            name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9 _-]{0,59}$' },
            params: { type: 'array', maxItems: 10, uniqueItems: true, items: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]{0,39}$' } },
            steps: { type: 'array', minItems: 1, maxItems: 200, items: { $ref: '#/$defs/step' } },
          },
          additionalProperties: false,
        },
      },
      testCases: {
        type: 'array',
        maxItems: 100,
        description: 'Test cases, each one a title and steps. Each test case becomes a test in the project\'s language and design pattern.',
        items: {
          type: 'object',
          required: ['title', 'steps'],
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 200,
              items: { $ref: '#/$defs/step' },
            },
            data: {
              type: 'object',
              description: 'Test data: the steps use each column as ${column}, and the test runs once for each row.',
              required: ['columns', 'rows'],
              properties: {
                columns: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]{0,39}$' } },
                rows: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'array', items: { type: 'string', maxLength: 500 } } },
              },
              additionalProperties: false,
            },
            tags: {
              type: 'array',
              maxItems: 10,
              uniqueItems: true,
              description: 'The suites the test case is in, such as smoke and regression. They become the tags of the test framework.',
              items: { type: 'string', pattern: '^@?[A-Za-z][A-Za-z0-9_-]{0,29}$' },
            },
            folder: { type: 'string', maxLength: 130, description: 'The feature the test case belongs to, such as checkout or checkout/payment. Its files go to a folder with this name.' },
          },
          additionalProperties: false,
        },
      },
      standard: {
        type: 'object',
        description: 'Rules for a team. People who import this config cannot change what is locked.',
        required: ['name', 'locked', 'versionRanges'],
        properties: {
          name: { type: 'string', maxLength: 100 },
          locked: { type: 'array', uniqueItems: true, items: { enum: lockableFields } },
          versionRanges: {
            type: 'object',
            description: 'Allowed versions per package, such as "^1.60.0", "~4.55.0", "1.x" or ">=1.60.0 <2.0.0".',
            additionalProperties: { type: 'string', maxLength: 200 },
          },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  };
}
