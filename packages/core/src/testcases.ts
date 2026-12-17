import { dotnetScreenshots } from './templates/failureScreenshots.ts';
import { contextFromSession, sessionFileOf } from './templates/options.ts';
import { atataStepsPage, atataTest } from './templates/atata.ts';
import { selenideStepsPage, selenideTest } from './templates/selenide.ts';
import { fitFolder, folderFor, inFolder, readFolder, readTags, registerMarkers } from './suites.ts';
import type { Combo, PlannedFile, ProjectConfig } from './types.ts';

// ---------- The model ----------

export type StepAction =
  | 'open' | 'click' | 'doubleClick' | 'rightClick' | 'hover' | 'fill' | 'clear' | 'select' | 'check' | 'uncheck' | 'press' | 'upload' | 'scrollTo'
  | 'expectText' | 'expectVisible' | 'expectHidden' | 'expectValue' | 'expectUrl' | 'expectTitle' | 'expectCount' | 'expectEnabled' | 'expectDisabled' | 'expectChecked'
  | 'dragTo'
  | 'waitVisible' | 'waitClickable' | 'waitText' | 'waitGone' | 'waitUrl' | 'waitTitle' | 'waitLoad' | 'waitSeconds'
  | 'goBack' | 'goForward' | 'reload' | 'acceptAlert' | 'dismissAlert' | 'switchFrame' | 'switchPage' | 'switchTab' | 'switchFirstTab' | 'runScript' | 'screenshot'
  | 'store' | 'ifVisible' | 'ifNotVisible' | 'ifText' | 'ifEnabled' | 'ifChecked' | 'ifUrl' | 'else' | 'repeat' | 'forEach' | 'whileVisible' | 'eachPage' | 'end'
  | 'callMethod' | 'note';

/** One step of a test case. `target` says which element, `value` what to type, pick or expect. */
export interface TestStep {
  action: StepAction;
  target?: string;
  value?: string;
  /** For an If or a loop: a name that says what it is for, such as "If the cookie banner shows". */
  name?: string;
}

export interface TestCase {
  title: string;
  steps: TestStep[];
  /** Test data: the steps use each column as ${column}, and the test runs once for each row. */
  data?: TestData;
  /** The suites it is in, such as smoke and regression. */
  tags?: string[];
  /** The feature it belongs to, such as checkout or checkout/payment: its files go to a folder with this name. */
  folder?: string;
}

export interface TestData {
  columns: string[];
  rows: string[][];
}

const maxDataRows = 200;
const maxDataColumns = 20;

/** Checks the test data of a test case; adds to errors and gives the clean data, or none. */
function validateData(raw: unknown, where: string, errors: string[]): TestData | undefined {
  if (raw === undefined || raw === null)
    return undefined;
  const data = raw as any;
  if (typeof data !== 'object' || !Array.isArray(data.columns) || !Array.isArray(data.rows)) {
    errors.push(`${where}: data needs columns and rows.`);
    return undefined;
  }
  const columns: string[] = [];
  for (const c of data.columns.slice(0, maxDataColumns)) {
    const column = typeof c === 'string' ? c.trim() : '';
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(column))
      errors.push(`${where}: the data column "${column}" needs letters, digits and _, starting with a letter, such as username.`);
    else if (columns.includes(column))
      errors.push(`${where}: the data column "${column}" is there twice.`);
    else
      columns.push(column);
  }
  if (data.columns.length > maxDataColumns)
    errors.push(`${where}: data can have at most ${maxDataColumns} columns.`);
  if (data.rows.length > maxDataRows)
    errors.push(`${where}: data can have at most ${maxDataRows} rows.`);
  const rows: string[][] = [];
  data.rows.slice(0, maxDataRows).forEach((row: unknown, i: number) => {
    if (!Array.isArray(row) || row.some(v => typeof v !== 'string' || v.length > 500 || /[\u0000-\u001f]/.test(v))) {
      errors.push(`${where}: data row ${i + 1} needs a text of at most 500 characters in each cell, on one line.`);
      return;
    }
    rows.push(columns.map((_, k) => (row[k] as string | undefined) ?? ''));
  });
  if (columns.length && !rows.length)
    errors.push(`${where}: data has columns but no rows. Add a row, or remove the data.`);
  return columns.length && rows.length ? { columns, rows } : undefined;
}

/**
 * A test case with data becomes one test case for each row, with ${column} in its steps replaced
 * by the row's values. Its title gets the first value of the row, such as "Log in - admin".
 */
export function expandData(testCases: TestCase[]): TestCase[] {
  return testCases.flatMap(testCase => {
    const data = testCase.data;
    const suites = { ...(testCase.tags?.length ? { tags: testCase.tags } : {}), ...(testCase.folder ? { folder: testCase.folder } : {}) };
    if (!data?.rows.length)
      return [{ title: testCase.title, steps: testCase.steps, ...suites }];
    const firsts = data.rows.map(row => row[0]?.trim() ?? '');
    const named = firsts.every(f => f && f.length <= 40) && new Set(firsts).size === firsts.length;
    return data.rows.map((row, i) => {
      const fill = (text: string | undefined) => text?.replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g, (all, name) => {
        const k = data.columns.indexOf(name);
        return k < 0 ? all : row[k];
      });
      return {
        title: `${testCase.title} - ${named ? firsts[i] : `row ${i + 1}`}`,
        steps: testCase.steps.map(step => ({ ...step, ...(step.target !== undefined ? { target: fill(step.target) } : {}), ...(step.value !== undefined ? { value: fill(step.value) } : {}) })),
        ...suites,
      };
    });
  });
}

/**
 * An element with a name, such as "Login button" for role:button:Log in, on a page such as
 * "Login page". Steps use "Login page > Login button" as their target, or the name alone for an
 * element without a page.
 */
export interface NamedElement {
  name: string;
  target: string;
  page?: string;
}

/** How steps refer to a named element: "Login page > Log in button", or "Log in button" without a page. */
export function elementRef(element: { name: string, page?: string }): string {
  return element.page ? `${element.page.trim()} > ${element.name.trim()}` : element.name.trim();
}

/** A reference as people type it, with any spaces around ">". */
const refOf = (text: string) => text.trim().replace(/\s*>\s*/g, ' > ');

/** Steps with a name, that test cases run with a "Call method" step. `params` are its inputs, used as ${name}. */
export interface TestMethod {
  name: string;
  params?: string[];
  steps: TestStep[];
}

interface ActionInfo {
  label: string;
  target: 'none' | 'required' | 'optional';
  value: string | null;
  /** The heading the step editor lists the action under. */
  group: 'Do' | 'Check' | 'Wait' | 'Browser' | 'Variables and flow' | 'Other';
}

/** What each action needs. The page uses the same list. */
export const stepActions: Record<StepAction, ActionInfo> = {
  open: { label: 'Open page', target: 'none', value: 'Path or URL', group: 'Do' },
  click: { label: 'Click', target: 'required', value: null, group: 'Do' },
  doubleClick: { label: 'Double-click', target: 'required', value: null, group: 'Do' },
  rightClick: { label: 'Right-click', target: 'required', value: null, group: 'Do' },
  hover: { label: 'Hover', target: 'required', value: null, group: 'Do' },
  fill: { label: 'Fill in', target: 'required', value: 'Text', group: 'Do' },
  clear: { label: 'Clear field', target: 'required', value: null, group: 'Do' },
  select: { label: 'Select option', target: 'required', value: 'Option', group: 'Do' },
  check: { label: 'Tick checkbox', target: 'required', value: null, group: 'Do' },
  uncheck: { label: 'Untick checkbox', target: 'required', value: null, group: 'Do' },
  press: { label: 'Press key', target: 'optional', value: 'Key, such as Enter', group: 'Do' },
  upload: { label: 'Upload file', target: 'required', value: 'File path', group: 'Do' },
  scrollTo: { label: 'Scroll to', target: 'required', value: null, group: 'Do' },
  dragTo: { label: 'Drag to', target: 'required', value: 'Drop on, such as css:#bin', group: 'Do' },
  expectText: { label: 'Expect text', target: 'optional', value: 'Text', group: 'Check' },
  expectVisible: { label: 'Expect visible', target: 'required', value: null, group: 'Check' },
  expectHidden: { label: 'Expect not visible', target: 'required', value: null, group: 'Check' },
  expectValue: { label: 'Expect field value', target: 'required', value: 'Value', group: 'Check' },
  expectUrl: { label: 'Expect URL contains', target: 'none', value: 'Part of the URL', group: 'Check' },
  expectTitle: { label: 'Expect title contains', target: 'none', value: 'Part of the title', group: 'Check' },
  expectCount: { label: 'Expect number of elements', target: 'required', value: 'Number', group: 'Check' },
  expectEnabled: { label: 'Expect enabled', target: 'required', value: null, group: 'Check' },
  expectDisabled: { label: 'Expect disabled', target: 'required', value: null, group: 'Check' },
  expectChecked: { label: 'Expect ticked', target: 'required', value: null, group: 'Check' },
  waitVisible: { label: 'Wait until visible', target: 'required', value: null, group: 'Wait' },
  waitClickable: { label: 'Wait until clickable', target: 'required', value: null, group: 'Wait' },
  waitText: { label: 'Wait for text', target: 'optional', value: 'Text', group: 'Wait' },
  waitGone: { label: 'Wait until gone', target: 'required', value: null, group: 'Wait' },
  waitUrl: { label: 'Wait for URL', target: 'none', value: 'Part of the URL', group: 'Wait' },
  waitTitle: { label: 'Wait for title', target: 'none', value: 'Part of the title', group: 'Wait' },
  waitLoad: { label: 'Wait for page load', target: 'none', value: null, group: 'Wait' },
  waitSeconds: { label: 'Pause (seconds)', target: 'none', value: 'Seconds, such as 2', group: 'Wait' },
  goBack: { label: 'Go back', target: 'none', value: null, group: 'Browser' },
  goForward: { label: 'Go forward', target: 'none', value: null, group: 'Browser' },
  reload: { label: 'Reload page', target: 'none', value: null, group: 'Browser' },
  acceptAlert: { label: 'Accept alert', target: 'none', value: 'Text to type in a prompt (optional)', group: 'Browser' },
  dismissAlert: { label: 'Dismiss alert', target: 'none', value: null, group: 'Browser' },
  switchFrame: { label: 'Switch to frame', target: 'required', value: null, group: 'Browser' },
  switchPage: { label: 'Switch back to the page', target: 'none', value: null, group: 'Browser' },
  switchTab: { label: 'Switch to new tab', target: 'none', value: null, group: 'Browser' },
  switchFirstTab: { label: 'Switch to first tab', target: 'none', value: null, group: 'Browser' },
  runScript: { label: 'Run JavaScript', target: 'none', value: 'Script, such as localStorage.clear()', group: 'Browser' },
  screenshot: { label: 'Take screenshot', target: 'none', value: 'File name', group: 'Browser' },
  store: { label: 'Save text as', target: 'required', value: 'Name, such as orderId', group: 'Variables and flow' },
  ifVisible: { label: 'If visible', target: 'required', value: null, group: 'Variables and flow' },
  ifNotVisible: { label: 'If not visible', target: 'required', value: null, group: 'Variables and flow' },
  ifText: { label: 'If text', target: 'optional', value: 'Text', group: 'Variables and flow' },
  ifEnabled: { label: 'If enabled', target: 'required', value: null, group: 'Variables and flow' },
  ifChecked: { label: 'If ticked', target: 'required', value: null, group: 'Variables and flow' },
  ifUrl: { label: 'If URL contains', target: 'none', value: 'Part of the URL', group: 'Variables and flow' },
  else: { label: 'Else', target: 'none', value: null, group: 'Variables and flow' },
  repeat: { label: 'Repeat times', target: 'none', value: 'How many times', group: 'Variables and flow' },
  forEach: { label: 'For each', target: 'none', value: 'Values, such as red; green; blue', group: 'Variables and flow' },
  whileVisible: { label: 'Repeat while visible', target: 'required', value: null, group: 'Variables and flow' },
  eachPage: { label: 'For each page', target: 'required', value: 'Stop when the page has this text (optional)', group: 'Variables and flow' },
  end: { label: 'End (of If or a loop)', target: 'none', value: null, group: 'Variables and flow' },
  callMethod: { label: 'Call method', target: 'required', value: 'Values for its inputs, separated by ;', group: 'Variables and flow' },
  note: { label: 'Note (needs code)', target: 'none', value: 'What the step does', group: 'Other' },
};

const ifActions: StepAction[] = ['ifVisible', 'ifNotVisible', 'ifText', 'ifEnabled', 'ifChecked', 'ifUrl'];
const isIf = (action: StepAction) => ifActions.includes(action);
/** Steps that start a block of steps, which an End closes. */
export const opensBlock = (action: StepAction) => isIf(action) || action === 'repeat' || action === 'forEach' || action === 'whileVisible' || action === 'eachPage';
/** A While loop, or going through pages, stops after this many times, so a test cannot run for ever. */
const maxWhile = 100;

/** The values of a For each step: "red; green; blue" (or one per line). */
export function listItems(value: string): string[] {
  return value.split(/[;\n]/).map(item => item.trim()).filter(Boolean);
}

/** Checks that every If, Repeat and For each has an End, and each Else belongs to an If. */
export function checkBlocks(steps: TestStep[]): string[] {
  const errors: string[] = [];
  const open: Array<{ action: StepAction, index: number, hasElse: boolean }> = [];
  steps.forEach((step, i) => {
    if (opensBlock(step.action)) {
      open.push({ action: step.action, index: i, hasElse: false });
    } else if (step.action === 'else') {
      const top = open[open.length - 1];
      if (!top || !isIf(top.action))
        errors.push(`step ${i + 1}: Else needs an If before it.`);
      else if (top.hasElse)
        errors.push(`step ${i + 1}: an If can have only one Else.`);
      else
        top.hasElse = true;
    } else if (step.action === 'end' && !open.pop()) {
      errors.push(`step ${i + 1}: End needs an If or a loop before it.`);
    }
  });
  for (const block of open)
    errors.push(`step ${block.index + 1}: ${stepActions[block.action].label} needs an End after its steps.`);
  return errors;
}

// ---------- Named elements and methods ----------

/** The named elements and methods that the code being written can use. Set while files are written. */
interface Library {
  /** By reference: "Login page > Log in button". */
  elements: Map<string, NamedElement>;
  methods: Map<string, TestMethod>;
}
let library: Library = { elements: new Map(), methods: new Map() };

/** Runs `work` with these named elements and methods. */
export function withLibrary<T>(elements: NamedElement[] | undefined, methods: TestMethod[] | undefined, work: () => T): T {
  const before = library;
  library = { elements: new Map((elements ?? []).map(e => [elementRef(e), e])), methods: new Map((methods ?? []).map(m => [m.name, m])) };
  try {
    return work();
  } finally {
    library = before;
  }
}

const elementOf = (text: string | undefined) => text ? library.elements.get(refOf(text)) : undefined;
const isElement = (text: string | undefined) => !!elementOf(text);

/** The elements and methods of a project. */
export interface ProjectLibrary {
  elements: NamedElement[];
  methods: TestMethod[];
}

const htmlTags = new Set(('a abbr address article aside audio b blockquote body br button canvas caption cite code col dd del details dfn dialog div dl dt em embed '
  + 'fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li link main map mark menu meter nav '
  + 'object ol optgroup option output p picture pre progress q s samp section select slot small source span strong sub summary sup svg path g table tbody td textarea '
  + 'tfoot th thead time tr track u ul var video').split(' '));

/** Whether a target looks like the name of an element, such as Login page > Submit, and not like CSS. */
function looksLikeName(target: string): boolean {
  return /^[A-Za-z][\w -]*(\s*>\s*[A-Za-z][\w -]*)?$/.test(target) && target.split(/[\s>]+/).some(word => !htmlTags.has(word) && !/^[a-z]+(-[a-z0-9]+)+$/.test(word));
}

/**
 * The named elements and methods that a test case uses, also inside its methods, as text to compare:
 * '' when it uses none. `missing` has the methods, and `missingElements` the elements, that
 * it uses and that are not there.
 */
export function libraryPart(testCase: TestCase, { elements, methods }: ProjectLibrary): { text: string, missing: string[], missingElements: string[] } {
  return withLibrary(elements, methods, () => {
    const used = new Map<string, string>();
    const missing = new Set<string>();
    const missingElements = new Set<string>();
    const look = (steps: TestStep[]) => {
      for (const step of steps) {
        for (const text of [step.target, step.action === 'dragTo' ? step.value : undefined]) {
          const element = elementOf(text);
          if (element)
            used.set(`element ${elementRef(element)}`, element.target);
          else if (text && step.action !== 'callMethod' && looksLikeName(text.trim()))
            missingElements.add(text.trim());
        }
        if (step.action !== 'callMethod' || !step.target || used.has(`method ${step.target}`))
          continue;
        const method = library.methods.get(step.target);
        used.set(`method ${step.target}`, JSON.stringify([method?.params ?? [], method?.steps ?? null]));
        if (method)
          look(method.steps);
        else
          missing.add(step.target);
      }
    };
    look(expandData([testCase]).flatMap(c => c.steps));
    return { text: [...used].map(entry => entry.join(': ')).sort().join('\n'), missing: [...missing], missingElements: [...missingElements] };
  });
}

/** New names of elements and methods, from the old one to the new one. */
export interface Renames {
  elements?: Array<[string, string]>;
  methods?: Array<[string, string]>;
}

/** Steps with the new names, or null when they use none of the old ones. */
export function renameInSteps(steps: TestStep[], renames: Renames): TestStep[] | null {
  const elements = new Map(renames.elements?.map(([from, to]) => [refOf(from), to]));
  const methods = new Map(renames.methods);
  let changed = false;
  const renamed = steps.map(step => {
    const copy = { ...step };
    const target = step.target && (step.action === 'callMethod' ? methods.get(step.target) : elements.get(refOf(step.target)));
    if (target)
      copy.target = target;
    const value = step.action === 'dragTo' && step.value ? elements.get(refOf(step.value)) : undefined;
    if (value)
      copy.value = value;
    changed ||= !!target || !!value;
    return copy;
  });
  return changed ? renamed : null;
}

/** A named element in code, in the form of each language: elements.loginPage.logInButton, Elements::LoginPage::LOG_IN_BUTTON. */
function elementCode(kind: 'pw-js' | 'pw-py' | 'pw-java' | 'pw-cs' | 'se-java' | 'se-py' | 'se-cs' | 'se-js' | 'se-rb', element: NamedElement): string {
  const { name, page } = element;
  const constant = snakeOf(name).toUpperCase();
  switch (kind) {
    case 'pw-js': return `elements.${page ? `${camelOf(page)}.` : ''}${camelOf(name)}`;
    case 'pw-py': return `elements.${page ? `${pascalOf(page)}.` : ''}${snakeOf(name)}`;
    case 'pw-java': return `Elements.${page ? `${pascalOf(page)}.` : ''}${camelOf(name)}`;
    case 'pw-cs': return `Elements.${page ? `${pascalOf(page)}.` : ''}${pascalOf(name)}`;
    case 'se-java': return `Elements.${page ? `${pascalOf(page)}.` : ''}${constant}`;
    case 'se-py': return `elements.${page ? `${pascalOf(page)}.` : ''}${constant}`;
    case 'se-cs': return `Elements.${page ? `${pascalOf(page)}.` : ''}${pascalOf(name)}`;
    case 'se-js': return `elements.${page ? `${camelOf(page)}.` : ''}${camelOf(name)}`;
    case 'se-rb': return `Elements::${page ? `${pascalOf(page)}::` : ''}${constant}`;
  }
}

/** The name of a method in code: logIn, log_in, LogIn. */
function methodId(lang: Lang, name: string): string {
  return lang === 'py' || lang === 'rb' ? snakeOf(name) : lang === 'cs' ? pascalOf(name) : camelOf(name);
}

/** The values a Call method step passes, as strings in code. They can use loop values and saved text. */
function callArgs(lang: Lang, step: TestStep, scope?: Scope): string[] {
  return methodArgs(step.value).map(value => textExpr(lang, value, scope));
}

export type TargetKind = 'label' | 'text' | 'role' | 'placeholder' | 'testid' | 'css' | 'xpath';

export interface Target {
  by: TargetKind;
  value: string;
  /** For role targets: the ARIA role, such as button. `value` is then the accessible name, or empty. */
  role?: string;
}

/**
 * Reads a target such as "label:Username", "role:button:Log in", "text:Welcome",
 * "placeholder:Search", "testid:submit", "xpath://h1" or "css:#id". Text without a prefix is CSS.
 */
export function parseTarget(text: string): Target {
  // A named element stands for its target.
  const named = elementOf(text);
  if (named)
    text = named.target;
  const match = /^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$/i.exec(text.trim());
  if (!match)
    return { by: 'css', value: text.trim() };
  const by = match[1].toLowerCase() as TargetKind;
  if (by === 'role') {
    const [role, ...name] = match[2].split(':');
    return { by, role: role.trim().toLowerCase(), value: name.join(':').trim() };
  }
  return { by, value: match[2].trim() };
}

// ---------- Validation ----------

const maxCases = 100;
const maxSteps = 200;
const maxText = 2000;

/** Checks test cases from a config file or the page. Returns the cleaned cases and any errors. */
/** Names that a method input cannot have, as they are words of a language or names the generated code uses. */
const reservedNames = new Set(['page', 'steps', 'driver', 'self', 'this', 'class', 'def', 'end', 'if', 'else', 'elif', 'for', 'while', 'in', 'do', 'new',
  'var', 'let', 'const', 'string', 'int', 'return', 'true', 'false', 'null', 'nil', 'none', 'and', 'or', 'not', 'is', 'test', 'expect', 're', 'tries',
  'waited', 'row', 'index', 'elements', 'methods', 'assert', 'await', 'async', 'function', 'void', 'public', 'static', 'import', 'from', 'with', 'object',
  'base', 'default', 'case', 'switch', 'try', 'catch', 'finally', 'throw', 'pass', 'lambda', 'yield', 'global', 'module', 'begin', 'rescue', 'then', 'unless', 'until']);
/** More words of Java, C#, Python, Ruby and JavaScript, that an element or method name cannot be in code. */
const codeWords = new Set(['abstract', 'boolean', 'break', 'byte', 'char', 'continue', 'delete', 'double', 'enum', 'export', 'extends', 'final', 'float', 'goto',
  'implements', 'instanceof', 'interface', 'long', 'native', 'package', 'private', 'protected', 'short', 'super', 'synchronized', 'throws', 'transient',
  'typeof', 'volatile', 'as', 'assert', 'del', 'except', 'nonlocal', 'raise', 'alias', 'defined', 'ensure', 'redo', 'retry', 'undef', 'when', 'checked',
  'decimal', 'delegate', 'event', 'explicit', 'extern', 'fixed', 'foreach', 'implicit', 'internal', 'lock', 'namespace', 'operator', 'out', 'override',
  'params', 'readonly', 'ref', 'sbyte', 'sealed', 'sizeof', 'stackalloc', 'struct', 'uint', 'ulong', 'unchecked', 'unsafe', 'ushort', 'using', 'virtual',
  'locator', 'by', 'to_s', 'freeze', 'equals', 'tostring', 'gethashcode', 'gettype', 'hashcode', 'getclass', 'notify', 'wait', 'clone', 'finalize',
  'constructor', 'prototype', 'arguments', 'eval', 'require', 'exports', 'stepspage', 'enumerable']);
const namePattern = /^[A-Za-z][A-Za-z0-9 _-]{0,59}$/;
const maxElements = 300;
const maxMethods = 50;

/** Checks the steps of a test case or a method. `methods` are the methods a Call method step can call; null inside a method. */
function validateSteps(raw: any[], where: string, errors: string[], methods: Map<string, TestMethod> | null | undefined, params: string[] = []): TestStep[] {
  if (raw.length > maxSteps)
    errors.push(`${where} can have at most ${maxSteps} steps.`);
  const steps: TestStep[] = [];
  raw.slice(0, maxSteps).forEach((s: any, j: number) => {
    const at = `${where}, step ${j + 1}`;
    const action = s?.action as StepAction;
    const info = stepActions[action];
    if (!info) {
      errors.push(`${at}: unknown action "${s?.action}". Use one of: ${Object.keys(stepActions).join(', ')}.`);
      return;
    }
    const target = typeof s.target === 'string' ? s.target.trim() : '';
    const value = typeof s.value === 'string' ? s.value : '';
    const name = typeof s.name === 'string' ? s.name.trim() : '';
    if (target.length > maxText || value.length > maxText)
      errors.push(`${at}: the target and value can have at most ${maxText} characters.`);
    if (name.length > 200)
      errors.push(`${at}: the name can have at most 200 characters.`);
    if (action === 'callMethod') {
      if (methods === null)
        errors.push(`${at}: a method cannot call another method.`);
      else if (!target)
        errors.push(`${at}: "Call method" needs the name of the method.`);
      else if (methods && !methods.has(target))
        errors.push(`${at}: there is no method "${target}". Add it under Methods, or check the name.`);
      else if (methods) {
        const wanted = methods.get(target)!.params?.length ?? 0;
        const given = methodArgs(value).length;
        if (wanted !== given)
          errors.push(`${at}: "${target}" needs ${wanted === 0 ? 'no values' : `${wanted} value${wanted === 1 ? '' : 's'}, separated by ;`}, not ${given}.`);
      }
      const step: TestStep = { action, target };
      if (value.trim())
        step.value = value;
      steps.push(step);
      return;
    }
    if (info.target === 'required' && !target)
      errors.push(`${at}: "${info.label}" needs a target, such as label:Username or role:button:Log in.`);
    if (target) {
      const parsed = parseTarget(target);
      if (!parsed.value && parsed.by !== 'role')
        errors.push(`${at}: the target "${target}" is empty after "${parsed.by}:".`);
      if (parsed.by === 'role' && !/^[a-z]+$/.test(parsed.role ?? ''))
        errors.push(`${at}: "${target}" needs a role, such as role:button:Log in.`);
    }
    if (info.value && action !== 'press' && action !== 'expectText' && action !== 'expectValue' && action !== 'acceptAlert' && action !== 'eachPage' && !value.trim() && action !== 'note')
      errors.push(`${at}: "${info.label}" needs a value (${info.value.toLowerCase()}).`);
    if (action === 'press' && !/^[A-Za-z0-9+]+$/.test(value.trim()))
      errors.push(`${at}: "Press key" needs a key name, such as Enter, Tab or ArrowDown.`);
    if (action === 'expectText' && !value)
      errors.push(`${at}: "Expect text" needs the text to look for.`);
    if (action === 'note' && !value.trim())
      errors.push(`${at}: a note needs text.`);
    if (action === 'expectCount' && !/^\d{1,6}$/.test(value.trim()))
      errors.push(`${at}: "Expect number of elements" needs a whole number, such as 3.`);
    if (action === 'repeat' && !(/^\d{1,4}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 1000))
      errors.push(`${at}: "Repeat times" needs a number from 1 to 1000.`);
    if (action === 'waitSeconds' && !(/^\d{1,3}(\.\d{1,3})?$/.test(value.trim()) && Number(value) > 0 && Number(value) <= 300))
      errors.push(`${at}: "Pause" needs a number of seconds, from 0.1 to 300.`);
    if (action === 'dragTo' && value.trim() && /^(role|label|text|placeholder|testid|css|xpath):\s*$/i.test(value.trim()))
      errors.push(`${at}: "Drag to" needs the element to drop on, such as css:#bin.`);
    if (action === 'forEach' && value.trim() && !listItems(value).length)
      errors.push(`${at}: "For each" needs values separated by ;, such as red; green; blue.`);
    if (action === 'store' && value.trim() && !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value.trim()))
      errors.push(`${at}: "Save text as" needs a name of letters, digits and _, starting with a letter, such as orderId.`);
    else if (action === 'store' && (/^(i|item)\d*$/.test(value.trim()) || params.includes(value.trim())))
      errors.push(`${at}: ${value.trim()} is the name of a loop value or an input. Choose another name.`);
    const step: TestStep = { action };
    if (target && info.target !== 'none')
      step.target = target;
    if (info.value)
      step.value = ['press', 'expectCount', 'repeat', 'store', 'waitSeconds', 'dragTo'].includes(action) ? value.trim() : value;
    if (name && opensBlock(action))
      step.name = name;
    steps.push(step);
  });
  for (const problem of checkBlocks(steps))
    errors.push(`${where}, ${problem}`);
  return steps;
}

/** The values of a Call method step: "admin; secret". An empty value is no values. */
export function methodArgs(value: string | undefined): string[] {
  return value?.trim() ? value.split(';').map(v => v.trim()) : [];
}

/**
 * Checks test cases from a config file or the page. Returns the cleaned cases and any errors.
 * `methods` are the methods that Call method steps can call; without it, their names are not checked.
 */
export function validateTestCases(input: unknown, methods?: TestMethod[]): { testCases: TestCase[], errors: string[] } {
  const errors: string[] = [];
  if (input === undefined || input === null)
    return { testCases: [], errors };
  if (!Array.isArray(input))
    return { testCases: [], errors: ['testCases must be a list.'] };
  if (input.length > maxCases)
    errors.push(`There can be at most ${maxCases} test cases.`);
  const byName = methods ? new Map(methods.map(m => [m.name, m])) : undefined;
  const testCases: TestCase[] = [];
  input.slice(0, maxCases).forEach((raw, i) => {
    const where = `Test case ${i + 1}`;
    if (typeof raw !== 'object' || raw === null) {
      errors.push(`${where} must be an object with a title and steps.`);
      return;
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title)
      errors.push(`${where} needs a title.`);
    else if (title.length > 200)
      errors.push(`${where}: the title can have at most 200 characters.`);
    if (!Array.isArray(raw.steps) || !raw.steps.length) {
      errors.push(`${where} (${title || 'no title'}) needs at least one step.`);
      return;
    }
    const steps = validateSteps(raw.steps, `${where} (${title || 'no title'})`, errors, byName);
    const data = validateData(raw.data, `${where} (${title || 'no title'})`, errors);
    if (data) {
      const used = new Set(steps.flatMap(step => [step.target, step.value]).flatMap(text => [...(text ?? '').matchAll(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(m => m[1])));
      const unused = data.columns.filter(c => !used.has(c));
      if (unused.length)
        errors.push(`${where} (${title || 'no title'}): no step uses the data column${unused.length === 1 ? '' : 's'} ${unused.map(c => `\${${c}}`).join(', ')}. Use ${unused.length === 1 ? 'it' : 'them'} in a step, such as Fill Username with \${${unused[0]}}, or remove ${unused.length === 1 ? 'it' : 'them'}.`);
    }
    const tags = readTags(raw.tags, `${where} (${title || 'no title'})`, errors);
    const folder = readFolder(raw.folder, `${where} (${title || 'no title'})`, errors);
    if (title)
      testCases.push({ title, steps, ...(data ? { data } : {}), ...(tags.length ? { tags } : {}), ...(folder ? { folder } : {}) });
  });
  return { testCases, errors };
}

/** Checks the named elements and the methods of a config or the page. */
export function validateLibrary(rawElements: unknown, rawMethods: unknown): { elements: NamedElement[], methods: TestMethod[], errors: string[] } {
  const errors: string[] = [];
  const elements: NamedElement[] = [];
  const methods: TestMethod[] = [];
  /** The names in code of the elements without a page, the methods and the pages. */
  const ids = new Set<string>();
  /** Each page, by its name in code: its name and the names of its elements. */
  const pages = new Map<string, { name: string, ids: Set<string> }>();
  const wordProblem = (name: string, where: string, what = 'name') => {
    if (!namePattern.test(name)) {
      errors.push(`${where}: the ${what} "${name}" needs letters, digits, spaces, _ or -, starting with a letter, at most 60.`);
      return true;
    }
    if ([snakeOf(name), camelOf(name).toLowerCase(), pascalOf(name).toLowerCase()].some(n => reservedNames.has(n) || codeWords.has(n))) {
      errors.push(`${where}: "${name}" is a word of a programming language or a name the generated code uses. Choose a longer name, such as ${name} ${what === 'page' ? 'page' : 'button'}.`);
      return true;
    }
    return false;
  };
  /** A name that is valid and not taken yet, in the form each language uses for it. */
  const checkName = (name: string, where: string) => {
    if (wordProblem(name, where))
      return false;
    const id = snakeOf(name);
    if (ids.has(id)) {
      errors.push(`${where}: "${name}" has the same name in code as another element, method or page. Choose another name.`);
      return false;
    }
    ids.add(id);
    return true;
  };
  /** The elements of a page: the page is added the first time, and an element name is taken once per page. */
  const checkInPage = (name: string, pageName: string, where: string) => {
    const pageId = snakeOf(pageName);
    let page = pages.get(pageId);
    if (!page) {
      if (wordProblem(pageName, where, 'page'))
        return false;
      if (ids.has(pageId)) {
        errors.push(`${where}: the page "${pageName}" has the same name in code as an element without a page or a method. Choose another name.`);
        return false;
      }
      ids.add(pageId);
      page = { name: pageName, ids: new Set() };
      pages.set(pageId, page);
    } else if (page.name !== pageName) {
      errors.push(`${where}: the page "${pageName}" has the same name in code as the page "${page.name}". Write it the same way.`);
      return false;
    }
    if (wordProblem(name, where))
      return false;
    const id = snakeOf(name);
    if (id === pageId) {
      errors.push(`${where}: an element cannot have the name of its page. Choose a name such as ${name} title.`);
      return false;
    }
    if (page.ids.has(id)) {
      errors.push(`${where}: "${name}" has the same name in code as another element of ${pageName}. Choose another name.`);
      return false;
    }
    page.ids.add(id);
    return true;
  };
  if (rawElements !== undefined && rawElements !== null) {
    if (!Array.isArray(rawElements))
      errors.push('elements must be a list.');
    else {
      if (rawElements.length > maxElements)
        errors.push(`There can be at most ${maxElements} named elements.`);
      rawElements.slice(0, maxElements).forEach((raw: any, i: number) => {
        const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
        const target = typeof raw?.target === 'string' ? raw.target.trim() : '';
        const page = typeof raw?.page === 'string' ? raw.page.trim() : '';
        const where = `Element ${i + 1}${name ? ` (${elementRef({ name, page })})` : ''}`;
        if (raw?.page !== undefined && raw?.page !== null && typeof raw.page !== 'string')
          errors.push(`${where}: page must be text, such as Login page.`);
        if (!(page ? checkInPage(name, page, where) : checkName(name, where)))
          return;
        if (!target) {
          errors.push(`${where} needs a target, such as role:button:Log in.`);
          return;
        }
        if (target.length > maxText)
          errors.push(`${where}: the target can have at most ${maxText} characters.`);
        if (rawElements.some((other: any) => typeof other?.name === 'string' && elementRef({ name: other.name, page: typeof other.page === 'string' ? other.page : '' }) === refOf(target))) {
          errors.push(`${where}: the target is the name of another element. Give the target itself, such as role:button:Log in.`);
          return;
        }
        const parsed = parseTarget(target);
        if (!parsed.value && parsed.by !== 'role')
          errors.push(`${where}: the target "${target}" is empty after "${parsed.by}:".`);
        if (parsed.by === 'role' && !/^[a-z]+$/.test(parsed.role ?? ''))
          errors.push(`${where}: "${target}" needs a role, such as role:button:Log in.`);
        elements.push({ name, target, ...(page ? { page } : {}) });
      });
    }
  }
  if (rawMethods !== undefined && rawMethods !== null) {
    if (!Array.isArray(rawMethods))
      errors.push('methods must be a list.');
    else {
      if (rawMethods.length > maxMethods)
        errors.push(`There can be at most ${maxMethods} methods.`);
      rawMethods.slice(0, maxMethods).forEach((raw: any, i: number) => {
        const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
        const where = `Method ${i + 1}${name ? ` (${name})` : ''}`;
        if (!checkName(name, where))
          return;
        const params: string[] = [];
        if (raw.params !== undefined && !Array.isArray(raw.params))
          errors.push(`${where}: params must be a list of names.`);
        for (const p of Array.isArray(raw.params) ? raw.params.slice(0, 10) : []) {
          const param = typeof p === 'string' ? p.trim() : '';
          if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(param))
            errors.push(`${where}: the input "${param}" needs letters, digits and _, starting with a letter, such as username.`);
          else if (reservedNames.has(param.toLowerCase()) || /^(i|item)\d*$/.test(param) || /^saved/i.test(param) || /^alert\d+$/.test(param))
            errors.push(`${where}: "${param}" is a name the generated code uses. Choose another name for the input.`);
          else if (params.includes(param))
            errors.push(`${where}: the input "${param}" is there twice.`);
          else
            params.push(param);
        }
        if (Array.isArray(raw.params) && raw.params.length > 10)
          errors.push(`${where} can have at most 10 inputs.`);
        if (!Array.isArray(raw.steps) || !raw.steps.length) {
          errors.push(`${where} needs at least one step.`);
          return;
        }
        const steps = validateSteps(raw.steps, where, errors, null, params);
        methods.push({ name, ...(params.length ? { params } : {}), steps });
      });
    }
  }
  return { elements, methods, errors };
}

// ---------- Names and quoting ----------

function words(title: string): string[] {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s-]/g, ' ').split(/[\s_-]+/).filter(Boolean).map(w => w.toLowerCase());
}

/** login works → login-works */
export function slugOf(title: string): string {
  return words(title).join('-').slice(0, 60).replace(/-+$/, '') || 'test-case';
}
function snakeOf(title: string): string {
  const name = words(title).join('_').slice(0, 60).replace(/_+$/, '') || 'test_case';
  return /^\d/.test(name) ? `case_${name}` : name;
}
function pascalOf(title: string): string {
  const name = words(title).map(w => w[0].toUpperCase() + w.slice(1)).join('').slice(0, 60) || 'TestCase';
  return /^\d/.test(name) ? `Case${name}` : name;
}
function camelOf(title: string): string {
  const pascal = pascalOf(title);
  return pascal[0].toLowerCase() + pascal.slice(1);
}

/** A string literal for JavaScript and TypeScript: single quotes, or double quotes when that needs no escapes. */
function js(text: string): string {
  // "it's" reads better than 'it\'s'.
  if (text.includes("'") && !text.includes('"') && !/[\\\r\n\u2028\u2029]/.test(text))
    return `"${text}"`;
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;
}
/** A double-quoted string that Python, Java and C# all read the same way. */
function dq(text: string): string {
  return JSON.stringify(text);
}
function ruby(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`.replace(/\n/g, "' + \"\\n\" + '");
}
/** A string in Gherkin step text: "..." with \" for quotes. */
function gherkin(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`;
}
/** A text for a Python docstring: backslashes and quotes cannot end or break it. */
function pyDoc(text: string): string {
  return comment(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function comment(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\*\//g, '* /')
    // Java reads \u as a Unicode escape even in comments, so C:\users would not compile.
    // An odd number of backslashes in front of the u stops that.
    .replace(/(\\+)u/g, (_, slashes: string) => `${slashes}${slashes}u`);
}
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** A sentence for a step, used for test.step names, comments and Gherkin. */
export function describeStep(step: TestStep): string {
  if (step.name && opensBlock(step.action))
    return step.name;
  const target = step.target ? targetLabel(step.target) : '';
  switch (step.action) {
    case 'callMethod': {
      const args = methodArgs(step.value);
      return args.length ? `${step.target} (${args.join(', ')})` : `${step.target}`;
    }
    case 'open': return `Open ${step.value}`;
    case 'click': return `Click ${target}`;
    case 'doubleClick': return `Double-click ${target}`;
    case 'rightClick': return `Right-click ${target}`;
    case 'hover': return `Hover over ${target}`;
    case 'clear': return `Clear ${target}`;
    case 'uncheck': return `Untick ${target}`;
    case 'upload': return `Upload "${step.value}" to ${target}`;
    case 'scrollTo': return `Scroll to ${target}`;
    case 'expectHidden': return `Expect ${target} not to be visible`;
    case 'expectValue': return `Expect ${target} to have the value "${step.value}"`;
    case 'expectTitle': return `Expect the title to contain "${step.value}"`;
    case 'expectCount': return `Expect ${step.value} elements matching ${target}`;
    case 'expectEnabled': return `Expect ${target} to be enabled`;
    case 'expectDisabled': return `Expect ${target} to be disabled`;
    case 'expectChecked': return `Expect ${target} to be ticked`;
    case 'dragTo': return `Drag ${target} to ${targetLabel(step.value ?? '')}`;
    case 'waitVisible': return `Wait until ${target} is visible`;
    case 'waitClickable': return `Wait until ${target} can be clicked`;
    case 'waitText': return target ? `Wait for "${step.value}" in ${target}` : `Wait for the text "${step.value}"`;
    case 'waitUrl': return `Wait for the URL to contain "${step.value}"`;
    case 'waitTitle': return `Wait for the title to contain "${step.value}"`;
    case 'waitSeconds': return `Pause for ${step.value} seconds`;
    case 'goBack': return 'Go back';
    case 'goForward': return 'Go forward';
    case 'reload': return 'Reload the page';
    case 'acceptAlert': return step.value ? `Accept the alert, typing "${step.value}"` : 'Accept the alert';
    case 'dismissAlert': return 'Dismiss the alert';
    case 'switchFrame': return `Switch to the frame ${target}`;
    case 'switchPage': return 'Switch back to the page';
    case 'switchTab': return 'Switch to the new tab';
    case 'switchFirstTab': return 'Switch to the first tab';
    case 'runScript': return `Run the script ${step.value}`;
    case 'screenshot': return `Take a screenshot "${step.value}"`;
    case 'ifNotVisible': return `If ${target} is not visible`;
    case 'ifEnabled': return `If ${target} is enabled`;
    case 'ifChecked': return `If ${target} is ticked`;
    case 'ifUrl': return `If the URL contains "${step.value}"`;
    case 'whileVisible': return `Repeat while ${target} is visible (at most ${maxWhile} times)`;
    case 'eachPage': return `For each page, with ${target} to go to the next one${step.value?.trim() ? `, until the page has "${step.value}"` : ''} (at most ${maxWhile} pages)`;
    case 'store': return `Save the text of ${target} as ${step.value}`;
    case 'ifVisible': return `If ${target} is visible`;
    case 'ifText': return target ? `If ${target} contains "${step.value}"` : `If the page contains "${step.value}"`;
    case 'else': return 'Else';
    case 'repeat': return `Repeat ${step.value} times`;
    case 'forEach': return `For each of ${listItems(step.value ?? '').join(', ')}`;
    case 'end': return 'End';
    case 'fill': return `Fill ${target} with "${step.value}"`;
    case 'select': return `Select "${step.value}" in ${target}`;
    case 'check': return `Tick ${target}`;
    case 'press': return target ? `Press ${step.value} in ${target}` : `Press ${step.value}`;
    case 'expectText': return target ? `Expect ${target} to contain "${step.value}"` : `Expect the page to contain "${step.value}"`;
    case 'expectVisible': return `Expect ${target} to be visible`;
    case 'expectUrl': return `Expect the URL to contain "${step.value}"`;
    case 'waitGone': return `Wait until ${target} is gone`;
    case 'waitLoad': return 'Wait for the page to load';
    case 'note': return `TODO: ${step.value}`;
  }
}

function targetLabel(text: string): string {
  const named = elementOf(text);
  if (named)
    return named.page ? `${named.name} on ${named.page}` : named.name;
  const t = parseTarget(text);
  switch (t.by) {
    case 'role': return t.value ? `the "${t.value}" ${t.role}` : `the ${t.role}`;
    case 'label': return `the "${t.value}" field`;
    case 'placeholder': return `the "${t.value}" field`;
    case 'text': return `"${t.value}"`;
    case 'testid': return `[data-testid=${t.value}]`;
    default: return t.value;
  }
}

const usesTarget = (testCase: TestCase) => testCase.steps.some(s => s.target || s.action === 'expectText' || s.action === 'ifText' || s.action === 'waitText');
const hasNotes = (testCase: TestCase) => testCase.steps.some(s => s.action === 'note');
const needsCodeReason = 'Some steps are notes that still need code.';

// The tags of a test case in the words of each framework. Without tags they are all empty.
const tagsOf = (testCase: TestCase) => testCase.tags ?? [];
const pwTags = (testCase: TestCase) => tagsOf(testCase).length ? ` { tag: [${tagsOf(testCase).map(t => `'@${t}'`).join(', ')}] },` : '';
const pyTags = (testCase: TestCase) => tagsOf(testCase).map(t => `@pytest.mark.${t}\n`).join('');
const junitTags = (testCase: TestCase) => tagsOf(testCase).map(t => `@Tag("${t}")\n`).join('');
const nunitTags = (testCase: TestCase) => tagsOf(testCase).map(t => `[Category("${t}")]\n`).join('');
const rspecTags = (testCase: TestCase) => tagsOf(testCase).map(t => `, :${t}`).join('');
/** Mocha and feature files have them as text: @smoke @regression. */
const atTags = (testCase: TestCase) => tagsOf(testCase).map(t => `@${t}`).join(' ');
const testngGroups = (testCase: TestCase) => tagsOf(testCase).length ? `, groups = {${tagsOf(testCase).map(t => `"${t}"`).join(', ')}}` : '';
const markersNote = (tags: string[]) => `Add the tags to the markers in your pytest settings, so that pytest knows them: ${tags.join(', ')}.`;
const mochaTitle = (testCase: TestCase) => [testCase.title, atTags(testCase)].filter(Boolean).join(' ');

// ---------- Variables and blocks ----------

type Lang = 'js' | 'py' | 'java' | 'cs' | 'rb';

/** A value a step can use as ${name}: the count of a Repeat, the value of a For each, or a saved text. */
interface Variable {
  kind: 'index' | 'item' | 'saved' | 'param';
  name: string;
}
type Scope = Map<string, Variable>;

/**
 * For each step, the variables it can use, and the variable a Repeat or For each starts.
 * Loops inside loops get i2, item2, and so on. Saved texts can be used anywhere, as they are
 * declared at the start of the test.
 */
function variablesOf(steps: TestStep[], params: string[] = []): Array<{ scope: Scope, starts?: Variable }> {
  const saved: Scope = new Map(params.map(name => [name, { kind: 'param', name }]));
  for (const step of steps) {
    if (step.action === 'store' && step.value)
      saved.set(step.value, { kind: 'saved', name: step.value });
  }
  const stack: Array<Variable | null> = [];
  const depth = (kind: Variable['kind']) => stack.filter(v => v?.kind === kind).length;
  return steps.map(step => {
    if (step.action === 'end')
      stack.pop();
    const scope: Scope = new Map(saved);
    for (const v of stack) {
      if (v)
        scope.set(v.name, v);
    }
    if (!opensBlock(step.action))
      return { scope };
    let starts: Variable | undefined;
    if (step.action === 'repeat') {
      const n = depth('index') + 1;
      starts = { kind: 'index', name: n === 1 ? 'i' : `i${n}` };
    } else if (step.action === 'forEach') {
      const n = depth('item') + 1;
      starts = { kind: 'item', name: n === 1 ? 'item' : `item${n}` };
    }
    stack.push(starts ?? null);
    return { scope, starts };
  });
}

function variableName(lang: Lang, v: Variable): string {
  if (v.kind !== 'saved')
    return v.name;
  return lang === 'py' || lang === 'rb' ? `saved_${v.name}` : `saved${v.name[0].toUpperCase()}${v.name.slice(1)}`;
}

/** A variable as text: the count of a Repeat is a number. */
function variableText(lang: Lang, v: Variable): string {
  const name = variableName(lang, v);
  if (v.kind !== 'index')
    return name;
  return ({ js: `String(${name})`, java: `String.valueOf(${name})`, cs: `${name}.ToString()`, py: `str(${name})`, rb: `${name}.to_s` })[lang];
}

const quoteFor = (lang: Lang) => lang === 'js' ? js : lang === 'rb' ? ruby : dq;

/** A string in code: the text, with the ${name} of each variable in scope filled in. Other ${...} stays text. */
function textExpr(lang: Lang, text: string, scope?: Scope): string {
  const quote = quoteFor(lang);
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g)) {
    const v = scope?.get(match[1]);
    if (!v)
      continue;
    if (match.index > last)
      parts.push(quote(text.slice(last, match.index)));
    parts.push(variableText(lang, v));
    last = match.index + match[0].length;
  }
  if (!parts.length)
    return quote(text);
  if (last < text.length)
    parts.push(quote(text.slice(last)));
  return parts.join(' + ');
}

/** The code of one step, and the condition of an If, in one language and framework. */
interface StepWriter {
  lang: Lang;
  /** `index` is the step's place in the test case, for writers that look at the steps around it. */
  step: (step: TestStep, scope: Scope, index: number) => string;
  condition: (step: TestStep, scope: Scope, index: number) => string;
  /** The end of a For each page block: stops the loop when there is no next page, or goes there. `n` numbers loops in loops. */
  nextPage: (step: TestStep, index: number, n: string) => string;
}

/** A step's code with its description as a comment above it, so long locators stay readable. */
function commented(step: TestStep, code: string, mark: '//' | '#'): string {
  // A step that is only a comment (a note, a frame switch in Playwright) says what it does itself.
  return !/^(?!\s*(#|\/\/)).*\S/m.test(code) ? code : `${mark} ${comment(describeStep(step))}\n${code}`;
}

/**
 * The steps of a test as code: saved texts declared first, then each step, with If, Else,
 * Repeat and For each as real blocks of the language. `indent` is where the steps start.
 */
function writeSteps(steps: TestStep[], writer: StepWriter, indent: string, params: string[] = []): string {
  const { lang } = writer;
  const unit = lang === 'py' || lang === 'cs' ? '    ' : '  ';
  const info = variablesOf(steps, params);
  const out: string[] = [];
  const saved = [...new Set(steps.filter(s => s.action === 'store' && s.value).map(s => s.value!))];
  for (const name of saved) {
    const id = variableName(lang, { kind: 'saved', name });
    out.push(indent + ({ js: `let ${id} = '';`, java: `String ${id} = "";`, cs: `var ${id} = "";`, py: `${id} = ""`, rb: `${id} = ''` })[lang]);
  }
  let depth = 0;
  /** For each open block, whether it is a loop with a limit: a While loop, or one through pages. */
  const whileDepth: boolean[] = [];
  /** The For each page steps of the open blocks, or null for other blocks. */
  const pageLoops: Array<number | null> = [];
  // Python needs a statement in a block that has only comments.
  const statements: number[] = [];
  const pad = () => indent + unit.repeat(depth);
  const push = (code: string) => out.push(...code.split('\n').map(line => line ? pad() + line : line));
  const fillEmpty = () => {
    if (lang === 'py' && statements[statements.length - 1] === 0)
      push('pass');
  };
  const braces = lang === 'js' || lang === 'java' || lang === 'cs';
  steps.forEach((step, k) => {
    const { scope, starts } = info[k];
    if (step.action === 'else') {
      fillEmpty();
      depth--;
      push(lang === 'cs' ? '}\nelse\n{' : braces ? '} else {' : lang === 'py' ? 'else:' : 'else');
      depth++;
      statements[statements.length - 1] = 0;
      return;
    }
    if (step.action === 'end') {
      const loop = pageLoops.pop() ?? null;
      if (loop !== null) {
        const n = whileDepth.filter(Boolean).length;
        const stop = steps[loop].value?.trim() ? writer.condition({ action: 'ifText', value: steps[loop].value }, info[loop].scope, loop) : '';
        if (stop)
          push(lang === 'py' ? `if ${stop}:\n    break` : lang === 'rb' ? `break if ${stop}` : `if (${stop})\n${unit}break;`);
        push(writer.nextPage(steps[loop], loop, n === 1 ? '' : `${n}`));
        statements[statements.length - 1]++;
      }
      fillEmpty();
      statements.pop();
      whileDepth.pop();
      depth--;
      if (lang !== 'py')
        push(braces ? '}' : 'end');
      return;
    }
    if (!opensBlock(step.action)) {
      const code = writer.step(step, scope, k);
      // A step that is only comments (a note) is not a statement.
      if (statements.length && /^(?!\s*(#|\/\/)).*\S/m.test(code))
        statements[statements.length - 1]++;
      push(code);
      return;
    }
    if (statements.length)
      statements[statements.length - 1]++;
    const v = starts ? variableName(lang, starts) : '';
    let head: string;
    let first = '';
    if (step.action === 'eachPage') {
      const n = whileDepth.filter(Boolean).length + 1;
      const tries = n === 1 ? 'tries' : `tries${n}`;
      head = ({
        js: `for (let ${tries} = 1; ${tries} <= ${maxWhile}; ${tries}++)`, java: `for (int ${tries} = 1; ${tries} <= ${maxWhile}; ${tries}++)`,
        cs: `for (var ${tries} = 1; ${tries} <= ${maxWhile}; ${tries}++)`, py: `for _ in range(${maxWhile})`, rb: `${maxWhile}.times do`,
      })[lang];
    } else if (step.action === 'whileVisible') {
      // A loop with a limit, so a test cannot run for ever: tries, tries2 in loops inside loops.
      const n = whileDepth.filter(Boolean).length + 1;
      const tries = n === 1 ? 'tries' : `tries${n}`;
      const condition = writer.condition(step, scope, k);
      head = ({
        js: `for (let ${tries} = 1; ${tries} <= ${maxWhile} && (${condition}); ${tries}++)`,
        java: `for (int ${tries} = 1; ${tries} <= ${maxWhile} && (${condition}); ${tries}++)`,
        cs: `for (var ${tries} = 1; ${tries} <= ${maxWhile} && (${condition}); ${tries}++)`,
        py: `for _ in range(${maxWhile})`, rb: `${maxWhile}.times do`,
      })[lang];
      if (lang === 'py')
        first = `if not (${condition}):\n    break`;
      else if (lang === 'rb')
        first = `break unless ${condition}`;
    } else if (step.action === 'repeat') {
      const n = step.value ?? '1';
      head = ({
        js: `for (let ${v} = 1; ${v} <= ${n}; ${v}++)`, java: `for (int ${v} = 1; ${v} <= ${n}; ${v}++)`, cs: `for (var ${v} = 1; ${v} <= ${n}; ${v}++)`,
        py: `for ${v} in range(1, ${n} + 1)`, rb: `(1..${n}).each do |${v}|`,
      })[lang];
    } else if (step.action === 'forEach') {
      const items = listItems(step.value ?? '').map(quoteFor(lang)).join(', ');
      head = ({
        js: `for (const ${v} of [${items}])`, java: `for (String ${v} : java.util.List.of(${items}))`, cs: `foreach (var ${v} in new[] { ${items} })`,
        py: `for ${v} in [${items}]`, rb: `[${items}].each do |${v}|`,
      })[lang];
    } else {
      const condition = writer.condition(step, scope, k);
      head = ({ js: `if (${condition})`, java: `if (${condition})`, cs: `if (${condition})`, py: `if ${condition}`, rb: `if ${condition}` })[lang];
    }
    push(`${lang === 'py' || lang === 'rb' ? '#' : '//'} ${comment(describeStep(step))}`);
    push(lang === 'cs' ? `${head}\n{` : braces ? `${head} {` : lang === 'py' ? `${head}:` : head);
    depth++;
    statements.push(first ? 1 : 0);
    whileDepth.push(step.action === 'whileVisible' || step.action === 'eachPage');
    pageLoops.push(step.action === 'eachPage' ? k : null);
    if (first)
      push(first);
  });
  return out.join('\n');
}

// ---------- Playwright locators ----------

function pwLocator(lang: 'js' | 'py' | 'java' | 'cs', page: string, text: string): string {
  // A named element is a function of the page. In a frame, its locator is written out.
  const named = elementOf(text);
  if (named && (page === 'page' || page === '_page'))
    return `${elementCode(`pw-${lang}`, named)}(${page})`;
  const t = parseTarget(text);
  const q = lang === 'js' ? js : dq;
  const call = (js: string, py: string, java: string, cs: string) => ({ js, py, java, cs })[lang];
  switch (t.by) {
    case 'label': return `${page}.${call('getByLabel', 'get_by_label', 'getByLabel', 'GetByLabel')}(${q(t.value)})`;
    case 'text': return `${page}.${call('getByText', 'get_by_text', 'getByText', 'GetByText')}(${q(t.value)})`;
    case 'placeholder': return `${page}.${call('getByPlaceholder', 'get_by_placeholder', 'getByPlaceholder', 'GetByPlaceholder')}(${q(t.value)})`;
    case 'testid': return `${page}.${call('getByTestId', 'get_by_test_id', 'getByTestId', 'GetByTestId')}(${q(t.value)})`;
    case 'css': return `${page}.${call('locator', 'locator', 'locator', 'Locator')}(${q(t.value)})`;
    case 'xpath': return `${page}.${call('locator', 'locator', 'locator', 'Locator')}(${q(`xpath=${t.value}`)})`;
    case 'role': {
      const role = t.role!;
      if (lang === 'js')
        return `${page}.getByRole(${js(role)}${t.value ? `, { name: ${js(t.value)} }` : ''})`;
      if (lang === 'py')
        return `${page}.get_by_role(${dq(role)}${t.value ? `, name=${dq(t.value)}` : ''})`;
      if (lang === 'java') {
        const options = /contentFrame\(\)$/.test(page) ? 'FrameLocator' : 'Page';
        return `${page}.getByRole(AriaRole.${role.toUpperCase()}${t.value ? `, new ${options}.GetByRoleOptions().setName(${dq(t.value)})` : ''})`;
      }
      return `${page}.GetByRole(AriaRole.${role[0].toUpperCase()}${role.slice(1)}${t.value ? `, new() { Name = ${dq(t.value)} }` : ''})`;
    }
  }
}

/**
 * Where each step looks for its elements in Playwright: the page, or after "Switch to frame",
 * the frame (Locator.contentFrame), until "Switch back to the page". This follows the order of
 * the steps, as Selenium's switchTo().frame() does when the test runs straight through.
 */
function pwRoots(steps: TestStep[], lang: 'js' | 'py' | 'java' | 'cs', page: string): string[] {
  let root = page;
  return steps.map(step => {
    const here = root;
    if (step.action === 'switchFrame' && step.target)
      root = `${pwLocator(lang, root, step.target)}${({ js: '.contentFrame()', py: '.content_frame', java: '.contentFrame()', cs: '.ContentFrame' })[lang]}`;
    else if (step.action === 'switchPage')
      root = page;
    return here;
  });
}

const isDialog = (action: StepAction) => action === 'acceptAlert' || action === 'dismissAlert';

/**
 * Playwright handles an alert with a handler that must be set before the step that opens it,
 * while Selenium accepts it after. Test cases put Accept alert after the step that opens the
 * alert, as testers think of it, so for Playwright it moves one step up.
 */
export function dialogsFirst(steps: TestStep[]): TestStep[] {
  const out: TestStep[] = [];
  let count = 0;
  steps.forEach((step, k) => {
    const before = steps[k - 1]?.action;
    // Only the alert right after a step moves: a second one is for a later alert, as in Selenium.
    if (isDialog(step.action) && before && !isDialog(before) && !opensBlock(before) && before !== 'else' && before !== 'end' && before !== 'note') {
      out.splice(out.length - 1, 0, step);
      // The step that opens the alert waits until it was handled, so that the next alert
      // handler is not set while this alert is still to come (an alert can open a little later).
      const id = `alert${++count}`;
      dialogIds.set(step, id);
      dialogOpeners.set(steps[k - 1], id);
    } else {
      out.push(step);
    }
  });
  return out;
}

/** For a moved alert step: the name of its variable. For the step that opens it: the same name. */
const dialogIds = new WeakMap<TestStep, string>();
const dialogOpeners = new WeakMap<TestStep, string>();

/** After the step that opens an alert: wait until the alert was handled. */
function dialogWait(lang: 'js' | 'py' | 'java' | 'cs', step: TestStep): string {
  const id = dialogOpeners.get(step);
  if (!id)
    return '';
  switch (lang) {
    case 'js': return `\nawait ${id};`;
    case 'py': return `\nfor _ in range(300):\n    if ${id}:\n        break\n    page.wait_for_timeout(100)\nassert ${id}, "The alert did not open"`;
    case 'java': return `\nfor (int waited = 0; waited < 300 && !${id}[0]; waited++)\n  page.waitForTimeout(100);\nif (!${id}[0])\n  throw new AssertionError("The alert did not open");`;
    case 'cs': return `\nfor (var waited = 0; waited < 300 && !${id}; waited++)\n    await _page.WaitForTimeoutAsync(100);\nif (!${id})\n    throw new Exception("The alert did not open");`;
  }
}

/** A step's code in a test.step, named after the step. A step that is only a comment stays as it is. */
function inTestStep(name: string, code: string): string {
  if (!/^(?!\s*\/\/).*\S/m.test(code))
    return code;
  return `await test.step(${name}, async () => {\n  ${code.replace(/\n/g, '\n  ')}\n});`;
}

/** The path of a screenshot: screenshots/<name>.png. */
const screenshotPath = (name: string) => `screenshots/${name}${/\.(png|jpe?g)$/i.test(name) ? '' : '.png'}`;

/** The element for a step, or the whole page body when an "Expect text" step has no target. */
const targetOrBody = (step: TestStep) => step.target || 'css:body';

function pwJsStep(step: TestStep, scope?: Scope, page = 'page', root = page): string {
  const L = () => pwLocator('js', root, targetOrBody(step));
  const v = textExpr('js', step.value ?? '', scope);
  const pattern = () => `new RegExp(${js(escapeRegExp(step.value ?? ''))})`;
  switch (step.action) {
    case 'open': return `await ${page}.goto(${v});`;
    case 'click': return `await ${L()}.click();`;
    case 'doubleClick': return `await ${L()}.dblclick();`;
    case 'rightClick': return `await ${L()}.click({ button: 'right' });`;
    case 'hover': return `await ${L()}.hover();`;
    case 'fill': return `await ${L()}.fill(${v});`;
    case 'clear': return `await ${L()}.clear();`;
    case 'select': return `await ${L()}.selectOption(${v});`;
    case 'check': return `await ${L()}.check();`;
    case 'uncheck': return `await ${L()}.uncheck();`;
    case 'press': return step.target ? `await ${L()}.press(${v});` : `await ${page}.keyboard.press(${v});`;
    case 'upload': return `await ${L()}.setInputFiles(${v});`;
    case 'scrollTo': return `await ${L()}.scrollIntoViewIfNeeded();`;
    case 'dragTo': return `await ${L()}.dragTo(${pwLocator('js', root, step.value ?? '')});`;
    case 'expectText': return `await expect(${L()}).toContainText(${v});`;
    case 'expectVisible': return `await expect(${L()}).toBeVisible();`;
    case 'expectHidden': return `await expect(${L()}).toBeHidden();`;
    case 'expectValue': return `await expect(${L()}).toHaveValue(${v});`;
    case 'expectUrl': return `await expect(${page}).toHaveURL(${pattern()});`;
    case 'expectTitle': return `await expect(${page}).toHaveTitle(${pattern()});`;
    case 'expectCount': return `await expect(${L()}).toHaveCount(${Number(step.value)});`;
    case 'expectEnabled': return `await expect(${L()}).toBeEnabled();`;
    case 'expectDisabled': return `await expect(${L()}).toBeDisabled();`;
    case 'expectChecked': return `await expect(${L()}).toBeChecked();`;
    // Waits up to the test's time limit, as a loading spinner can take longer than an expect.
    case 'waitVisible': return `await ${L()}.waitFor({ state: 'visible' });`;
    case 'waitClickable': return `await ${L()}.waitFor();\nawait expect(${L()}).toBeEnabled({ timeout: 30_000 });`;
    case 'waitText': return `await ${L()}.filter({ hasText: ${v} }).first().waitFor();`;
    case 'waitGone': return `await ${L()}.waitFor({ state: 'hidden' });`;
    case 'waitUrl': return `await ${page}.waitForURL(${pattern()});`;
    case 'waitTitle': return `await expect(${page}).toHaveTitle(${pattern()}, { timeout: 30_000 });`;
    case 'waitLoad': return `await ${page}.waitForLoadState('load');`;
    case 'waitSeconds': return `await ${page}.waitForTimeout(${Math.round(Number(step.value) * 1000)});`;
    case 'goBack': return `await ${page}.goBack();`;
    case 'goForward': return `await ${page}.goForward();`;
    case 'reload': return `await ${page}.reload();`;
    // Set before the step that opens the alert (see dialogsFirst).
    case 'acceptAlert':
    case 'dismissAlert': {
      const handle = step.action === 'acceptAlert' ? `dialog.accept(${step.value ? v : ''})` : 'dialog.dismiss()';
      const id = dialogIds.get(step);
      return id ? `const ${id} = ${page}.waitForEvent('dialog').then(dialog => ${handle});` : `${page}.once('dialog', dialog => ${handle});`;
    }
    case 'switchFrame': return `// ${comment(describeStep(step))}: the steps after this one look inside it.`;
    case 'switchPage': return `// ${comment(describeStep(step))}: the steps after this one look at the page again.`;
    case 'switchTab': return `await expect.poll(() => ${page}.context().pages().length).toBeGreaterThan(1);\n${page} = ${page}.context().pages()[${page}.context().pages().length - 1];\nawait ${page}.waitForLoadState();`;
    case 'switchFirstTab': return `${page} = ${page}.context().pages()[0];\nawait ${page}.bringToFront();`;
    case 'runScript': return `await ${page}.evaluate(${v});`;
    case 'screenshot': return `await ${page}.screenshot({ path: ${textExpr('js', screenshotPath(step.value ?? ''), scope)} });`;
    case 'store': return `${variableName('js', { kind: 'saved', name: step.value ?? '' })} = await ${L()}.innerText();`;
    case 'callMethod': return `await methods.${methodId('js', step.target ?? '')}(${[page, ...callArgs('js', step, scope)].join(', ')});`;
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
    default: return `// ${comment(describeStep(step))}`;
  }
}

/** The condition of an If step: it looks at the page now, without waiting. */
function pwCondition(lang: 'js' | 'py' | 'java' | 'cs', page: string, roots?: string[]) {
  return (step: TestStep, scope: Scope, index: number): string => {
    const L = pwLocator(lang, roots?.[index] ?? page, targetOrBody(step));
    const v = textExpr(lang, step.value ?? '', scope);
    const first = ({ js: `${L}.first()`, py: `${L}.first`, java: `${L}.first()`, cs: `${L}.First` })[lang];
    const call = (jsName: string, py: string, java: string, cs: string) => ({ js: `await ${first}.${jsName}()`, py: `${first}.${py}()`, java: `${first}.${java}()`, cs: `await ${first}.${cs}Async()` })[lang];
    // isEnabled and isChecked wait for the element, so look first whether it is there.
    const there = ({ js: `await ${L}.count() > 0 && `, py: `${L}.count() > 0 and `, java: `${L}.count() > 0 && `, cs: `await ${L}.CountAsync() > 0 && ` })[lang];
    const not = lang === 'py' ? 'not ' : '!';
    switch (step.action) {
      case 'ifText': return ({
        js: `(await ${first}.innerText()).includes(${v})`, py: `${v} in ${first}.inner_text()`,
        java: `${first}.innerText().contains(${v})`, cs: `(await ${first}.InnerTextAsync()).Contains(${v})`,
      })[lang];
      case 'ifNotVisible': return `${not}${lang === 'cs' || lang === 'js' ? `(${call('isVisible', 'is_visible', 'isVisible', 'IsVisible')})` : call('isVisible', 'is_visible', 'isVisible', 'IsVisible')}`;
      case 'ifEnabled': return there + call('isEnabled', 'is_enabled', 'isEnabled', 'IsEnabled');
      case 'ifChecked': return there + call('isChecked', 'is_checked', 'isChecked', 'IsChecked');
      case 'ifUrl': return ({ js: `${page}.url().includes(${v})`, py: `${v} in ${page}.url`, java: `${page}.url().contains(${v})`, cs: `${page}.Url.Contains(${v})` })[lang];
      default: return call('isVisible', 'is_visible', 'isVisible', 'IsVisible');
    }
  };
}

/** An element that cannot be clicked: by its own attribute, or by the class of the item around a link. */
const disabledCss = '[disabled], [aria-disabled="true"], .disabled';

/** Goes to the next page in Playwright. The text of the page must change, so a Next button that does nothing is found. */
function pwNextPage(lang: 'js' | 'py' | 'java' | 'cs', page: string, roots?: string[]) {
  return (step: TestStep, index: number, n: string): string => {
    const root = roots?.[index] ?? page;
    const L = pwLocator(lang, root, step.target!);
    const next = lang === 'py' ? `next_page${n && `_${n}`}` : `nextPage${n}`;
    const text = lang === 'py' ? `page_text${n && `_${n}`}` : `pageText${n}`;
    switch (lang) {
      case 'js': return `const ${next} = ${L}.first();
if (!(await ${next}.isVisible()) || await ${next}.evaluate(e => !!e.closest(${js(disabledCss)})))
  break;
const ${text} = await ${root}.locator('body').innerText();
await ${next}.click();
await expect(${root}.locator('body')).not.toHaveText(${text}, { useInnerText: true, timeout: 15_000 });
await ${page}.waitForLoadState();`;
      case 'py': return `${next} = ${L}.first
if not ${next}.is_visible() or ${next}.evaluate(${dq(`e => !!e.closest('${disabledCss}')`)}):
    break
${text} = ${root}.locator("body").inner_text()
${next}.click()
expect(${root}.locator("body")).not_to_have_text(${text}, use_inner_text=True, timeout=15_000)
${page}.wait_for_load_state()`;
      case 'java': return `Locator ${next} = ${L}.first();
if (!${next}.isVisible() || (Boolean) ${next}.evaluate(${dq(`e => !!e.closest('${disabledCss}')`)}))
  break;
String ${text} = ${root}.locator("body").innerText();
${next}.click();
assertThat(${root}.locator("body")).not().hasText(${text}, new com.microsoft.playwright.assertions.LocatorAssertions.HasTextOptions().setUseInnerText(true).setTimeout(15_000));
${page}.waitForLoadState();`.replace(/^Locator /, 'com.microsoft.playwright.Locator ');
      case 'cs': return `var ${next} = ${L}.First;
if (!await ${next}.IsVisibleAsync() || await ${next}.EvaluateAsync<bool>(${dq(`e => !!e.closest('${disabledCss}')`)}))
    break;
var ${text} = await ${root}.Locator("body").InnerTextAsync();
await ${next}.ClickAsync();
await Expect(${root}.Locator("body")).Not.ToHaveTextAsync(${text}, new() { UseInnerText = true, Timeout = 15_000 });
await ${page}.WaitForLoadStateAsync();`;
    }
  };
}

/** Goes to the next page in Selenium, with goToNextPage of StepsPage. */
function seNextPage(lang: SeLang) {
  return (step: TestStep): string => {
    const by = seBy(lang, step.target!);
    return ({
      java: `if (!steps.goToNextPage(${by}))\n  break;`, py: `if not steps.go_to_next_page(${by}):\n    break`, cs: `if (!steps.GoToNextPage(${by}))\n    break;`,
      js: `if (!(await steps.goToNextPage(${by})))\n  break;`, rb: `break unless steps.go_to_next_page(${by})`,
    })[lang];
  };
}

function pwPyStep(step: TestStep, scope?: Scope, root = 'page'): string {
  const L = () => pwLocator('py', root, targetOrBody(step));
  const v = textExpr('py', step.value ?? '', scope);
  const pattern = () => `re.compile(re.escape(${dq(step.value ?? '')}))`;
  switch (step.action) {
    case 'open': return `page.goto(${v})`;
    case 'click': return `${L()}.click()`;
    case 'doubleClick': return `${L()}.dblclick()`;
    case 'rightClick': return `${L()}.click(button="right")`;
    case 'hover': return `${L()}.hover()`;
    case 'fill': return `${L()}.fill(${v})`;
    case 'clear': return `${L()}.clear()`;
    case 'select': return `${L()}.select_option(${v})`;
    case 'check': return `${L()}.check()`;
    case 'uncheck': return `${L()}.uncheck()`;
    case 'press': return step.target ? `${L()}.press(${v})` : `page.keyboard.press(${v})`;
    case 'upload': return `${L()}.set_input_files(${v})`;
    case 'scrollTo': return `${L()}.scroll_into_view_if_needed()`;
    case 'dragTo': return `${L()}.drag_to(${pwLocator('py', root, step.value ?? '')})`;
    case 'expectText': return `expect(${L()}).to_contain_text(${v})`;
    case 'expectVisible': return `expect(${L()}).to_be_visible()`;
    case 'expectHidden': return `expect(${L()}).to_be_hidden()`;
    case 'expectValue': return `expect(${L()}).to_have_value(${v})`;
    case 'expectUrl': return `expect(page).to_have_url(${pattern()})`;
    case 'expectTitle': return `expect(page).to_have_title(${pattern()})`;
    case 'expectCount': return `expect(${L()}).to_have_count(${Number(step.value)})`;
    case 'expectEnabled': return `expect(${L()}).to_be_enabled()`;
    case 'expectDisabled': return `expect(${L()}).to_be_disabled()`;
    case 'expectChecked': return `expect(${L()}).to_be_checked()`;
    case 'waitVisible': return `${L()}.wait_for(state="visible")`;
    case 'waitClickable': return `${L()}.wait_for()\nexpect(${L()}).to_be_enabled(timeout=30_000)`;
    case 'waitText': return `${L()}.filter(has_text=${v}).first.wait_for()`;
    case 'waitGone': return `${L()}.wait_for(state="hidden")`;
    case 'waitUrl': return `page.wait_for_url(${pattern()})`;
    case 'waitTitle': return `expect(page).to_have_title(${pattern()}, timeout=30_000)`;
    case 'waitLoad': return 'page.wait_for_load_state("load")';
    case 'waitSeconds': return `page.wait_for_timeout(${Math.round(Number(step.value) * 1000)})`;
    case 'goBack': return 'page.go_back()';
    case 'goForward': return 'page.go_forward()';
    case 'reload': return 'page.reload()';
    case 'acceptAlert':
    case 'dismissAlert': {
      const handle = step.action === 'acceptAlert' ? `dialog.accept(${step.value ? v : ''})` : 'dialog.dismiss()';
      const id = dialogIds.get(step);
      return id ? `${id} = []\npage.once("dialog", lambda dialog: ${id}.append(${handle}))` : `page.once("dialog", lambda dialog: ${handle})`;
    }
    case 'switchFrame': return `# ${comment(describeStep(step))}: the steps after this one look inside it.`;
    case 'switchPage': return `# ${comment(describeStep(step))}: the steps after this one look at the page again.`;
    case 'switchTab': return `for _ in range(100):\n    if len(page.context.pages) > 1:\n        break\n    page.wait_for_timeout(100)\npage = page.context.pages[-1]\npage.wait_for_load_state()`;
    case 'switchFirstTab': return 'page = page.context.pages[0]\npage.bring_to_front()';
    case 'runScript': return `page.evaluate(${v})`;
    case 'screenshot': return `page.screenshot(path=${textExpr('py', screenshotPath(step.value ?? ''), scope)})`;
    case 'store': return `${variableName('py', { kind: 'saved', name: step.value ?? '' })} = ${L()}.inner_text()`;
    case 'callMethod': return `methods.${methodId('py', step.target ?? '')}(${['page', ...callArgs('py', step, scope)].join(', ')})`;
    case 'note': return `# TODO: ${comment(step.value ?? '')}`;
    default: return `# ${comment(describeStep(step))}`;
  }
}

function pwJavaStep(step: TestStep, scope?: Scope, root = 'page'): string {
  const L = () => pwLocator('java', root, targetOrBody(step));
  const v = textExpr('java', step.value ?? '', scope);
  // Playwright sends the pattern text to JavaScript, which does not know Pattern.quote's \Q...\E.
  const pattern = () => `Pattern.compile(${dq(escapeRegExp(step.value ?? ''))})`;
  switch (step.action) {
    case 'open': return `page.navigate(${v});`;
    case 'click': return `${L()}.click();`;
    case 'doubleClick': return `${L()}.dblclick();`;
    case 'rightClick': return `${L()}.click(new Locator.ClickOptions().setButton(MouseButton.RIGHT));`;
    case 'hover': return `${L()}.hover();`;
    case 'fill': return `${L()}.fill(${v});`;
    case 'clear': return `${L()}.clear();`;
    case 'select': return `${L()}.selectOption(${v});`;
    case 'check': return `${L()}.check();`;
    case 'uncheck': return `${L()}.uncheck();`;
    case 'press': return step.target ? `${L()}.press(${v});` : `page.keyboard().press(${v});`;
    case 'upload': return `${L()}.setInputFiles(java.nio.file.Paths.get(${v}));`;
    case 'scrollTo': return `${L()}.scrollIntoViewIfNeeded();`;
    case 'dragTo': return `${L()}.dragTo(${pwLocator('java', root, step.value ?? '')});`;
    case 'expectText': return `assertThat(${L()}).containsText(${v});`;
    case 'expectVisible': return `assertThat(${L()}).isVisible();`;
    case 'expectHidden': return `assertThat(${L()}).isHidden();`;
    case 'expectValue': return `assertThat(${L()}).hasValue(${v});`;
    case 'expectUrl': return `assertThat(page).hasURL(${pattern()});`;
    case 'expectTitle': return `assertThat(page).hasTitle(${pattern()});`;
    case 'expectCount': return `assertThat(${L()}).hasCount(${Number(step.value)});`;
    case 'expectEnabled': return `assertThat(${L()}).isEnabled();`;
    case 'expectDisabled': return `assertThat(${L()}).isDisabled();`;
    case 'expectChecked': return `assertThat(${L()}).isChecked();`;
    case 'waitVisible': return `${L()}.waitFor(new Locator.WaitForOptions().setState(WaitForSelectorState.VISIBLE));`;
    case 'waitClickable': return `${L()}.waitFor();\nassertThat(${L()}).isEnabled(new com.microsoft.playwright.assertions.LocatorAssertions.IsEnabledOptions().setTimeout(30_000));`;
    case 'waitText': return `${L()}.filter(new Locator.FilterOptions().setHasText(${v})).first().waitFor();`;
    case 'waitGone': return `${L()}.waitFor(new Locator.WaitForOptions().setState(WaitForSelectorState.HIDDEN));`;
    case 'waitUrl': return `page.waitForURL(${pattern()});`;
    case 'waitTitle': return `assertThat(page).hasTitle(${pattern()}, new com.microsoft.playwright.assertions.PageAssertions.HasTitleOptions().setTimeout(30_000));`;
    case 'waitLoad': return 'page.waitForLoadState(LoadState.LOAD);';
    case 'waitSeconds': return `page.waitForTimeout(${Math.round(Number(step.value) * 1000)});`;
    case 'goBack': return 'page.goBack();';
    case 'goForward': return 'page.goForward();';
    case 'reload': return 'page.reload();';
    // Lambdas in Java can only use variables that do not change, so the text is the text as written.
    case 'acceptAlert':
    case 'dismissAlert': {
      const handle = step.action === 'acceptAlert' ? `dialog.accept(${step.value ? dq(step.value) : ''})` : 'dialog.dismiss()';
      const id = dialogIds.get(step);
      return id ? `boolean[] ${id} = { false };\npage.onceDialog(dialog -> {\n  ${handle};\n  ${id}[0] = true;\n});` : `page.onceDialog(dialog -> ${handle});`;
    }
    case 'switchFrame': return `// ${comment(describeStep(step))}: the steps after this one look inside it.`;
    case 'switchPage': return `// ${comment(describeStep(step))}: the steps after this one look at the page again.`;
    case 'switchTab': return 'for (int t = 0; t < 100 && page.context().pages().size() < 2; t++)\n  page.waitForTimeout(100);\npage = page.context().pages().get(page.context().pages().size() - 1);\npage.waitForLoadState();';
    case 'switchFirstTab': return 'page = page.context().pages().get(0);\npage.bringToFront();';
    case 'runScript': return `page.evaluate(${v});`;
    case 'screenshot': return `page.screenshot(new Page.ScreenshotOptions().setPath(java.nio.file.Paths.get(${textExpr('java', screenshotPath(step.value ?? ''), scope)})));`;
    case 'store': return `${variableName('java', { kind: 'saved', name: step.value ?? '' })} = ${L()}.innerText();`;
    case 'callMethod': return `Methods.${methodId('java', step.target ?? '')}(${['page', ...callArgs('java', step, scope)].join(', ')});`;
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
    default: return `// ${comment(describeStep(step))}`;
  }
}

function pwCsStep(step: TestStep, scope?: Scope, root = '_page', index = 0): string {
  const L = () => pwLocator('cs', root, targetOrBody(step));
  const v = textExpr('cs', step.value ?? '', scope);
  const pattern = () => `new Regex(${dq(escapeRegExp(step.value ?? ''))})`;
  switch (step.action) {
    case 'open': return `await _page.GotoAsync(${v});`;
    case 'click': return `await ${L()}.ClickAsync();`;
    case 'doubleClick': return `await ${L()}.DblClickAsync();`;
    case 'rightClick': return `await ${L()}.ClickAsync(new() { Button = MouseButton.Right });`;
    case 'hover': return `await ${L()}.HoverAsync();`;
    case 'fill': return `await ${L()}.FillAsync(${v});`;
    case 'clear': return `await ${L()}.ClearAsync();`;
    case 'select': return `await ${L()}.SelectOptionAsync(${v});`;
    case 'check': return `await ${L()}.CheckAsync();`;
    case 'uncheck': return `await ${L()}.UncheckAsync();`;
    case 'press': return step.target ? `await ${L()}.PressAsync(${v});` : `await _page.Keyboard.PressAsync(${v});`;
    case 'upload': return `await ${L()}.SetInputFilesAsync(${v});`;
    case 'scrollTo': return `await ${L()}.ScrollIntoViewIfNeededAsync();`;
    case 'dragTo': return `await ${L()}.DragToAsync(${pwLocator('cs', root, step.value ?? '')});`;
    case 'expectText': return `await Expect(${L()}).ToContainTextAsync(${v});`;
    case 'expectVisible': return `await Expect(${L()}).ToBeVisibleAsync();`;
    case 'expectHidden': return `await Expect(${L()}).ToBeHiddenAsync();`;
    case 'expectValue': return `await Expect(${L()}).ToHaveValueAsync(${v});`;
    case 'expectUrl': return `await Expect(_page).ToHaveURLAsync(${pattern()});`;
    case 'expectTitle': return `await Expect(_page).ToHaveTitleAsync(${pattern()});`;
    case 'expectCount': return `await Expect(${L()}).ToHaveCountAsync(${Number(step.value)});`;
    case 'expectEnabled': return `await Expect(${L()}).ToBeEnabledAsync();`;
    case 'expectDisabled': return `await Expect(${L()}).ToBeDisabledAsync();`;
    case 'expectChecked': return `await Expect(${L()}).ToBeCheckedAsync();`;
    case 'waitVisible': return `await ${L()}.WaitForAsync(new() { State = WaitForSelectorState.Visible });`;
    case 'waitClickable': return `await ${L()}.WaitForAsync();\nawait Expect(${L()}).ToBeEnabledAsync(new() { Timeout = 30_000 });`;
    case 'waitText': return `await ${L()}.Filter(new() { HasText = ${v} }).First.WaitForAsync();`;
    case 'waitGone': return `await ${L()}.WaitForAsync(new() { State = WaitForSelectorState.Hidden });`;
    case 'waitUrl': return `await _page.WaitForURLAsync(${pattern()});`;
    case 'waitTitle': return `await Expect(_page).ToHaveTitleAsync(${pattern()}, new() { Timeout = 30_000 });`;
    case 'waitLoad': return 'await _page.WaitForLoadStateAsync(LoadState.Load);';
    case 'waitSeconds': return `await _page.WaitForTimeoutAsync(${Math.round(Number(step.value) * 1000)});`;
    case 'goBack': return 'await _page.GoBackAsync();';
    case 'goForward': return 'await _page.GoForwardAsync();';
    case 'reload': return 'await _page.ReloadAsync();';
    // A handler that handles one alert and then removes itself.
    case 'acceptAlert':
    case 'dismissAlert': {
      const name = `HandleAlert${index + 1}`;
      const handle = step.action === 'acceptAlert' ? `dialog.AcceptAsync(${step.value ? v : ''})` : 'dialog.DismissAsync()';
      const id = dialogIds.get(step);
      return `${id ? `var ${id} = false;\n` : ''}void ${name}(object? sender, IDialog dialog)\n{\n    _page.Dialog -= ${name};\n    _ = ${handle};${id ? `\n    ${id} = true;` : ''}\n}\n_page.Dialog += ${name};`;
    }
    case 'switchFrame': return `// ${comment(describeStep(step))}: the steps after this one look inside it.`;
    case 'switchPage': return `// ${comment(describeStep(step))}: the steps after this one look at the page again.`;
    case 'switchTab': return 'for (var t = 0; t < 100 && _page.Context.Pages.Count < 2; t++)\n    await _page.WaitForTimeoutAsync(100);\n_page = _page.Context.Pages[^1];\nawait _page.WaitForLoadStateAsync();';
    case 'switchFirstTab': return '_page = _page.Context.Pages[0];\nawait _page.BringToFrontAsync();';
    case 'runScript': return `await _page.EvaluateAsync(${v});`;
    case 'screenshot': return `await _page.ScreenshotAsync(new() { Path = ${textExpr('cs', screenshotPath(step.value ?? ''), scope)} });`;
    case 'store': return `${variableName('cs', { kind: 'saved', name: step.value ?? '' })} = await ${L()}.InnerTextAsync();`;
    case 'callMethod': return `await Methods.${methodId('cs', step.target ?? '')}Async(${['_page', ...callArgs('cs', step, scope)].join(', ')});`;
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
    default: return `// ${comment(describeStep(step))}`;
  }
}

// ---------- Selenium locators ----------

/** An XPath string literal, also for text with both kinds of quotes. */
function xpathLiteral(text: string): string {
  if (!text.includes("'"))
    return `'${text}'`;
  if (!text.includes('"'))
    return `"${text}"`;
  return `concat(${text.split("'").map(part => `'${part}'`).join(`, "'", `)})`;
}
function cssString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

const fieldTags = 'self::input or self::select or self::textarea';

/** Selenium has no getByLabel or getByRole, so they become XPath that finds the same elements. */
export function seleniumLocator(text: string): { kind: 'css' | 'xpath', value: string } {
  const t = parseTarget(text);
  const v = xpathLiteral(t.value);
  switch (t.by) {
    case 'css': return { kind: 'css', value: t.value };
    case 'testid': return { kind: 'css', value: `[data-testid=${cssString(t.value)}]` };
    case 'placeholder': return { kind: 'css', value: `[placeholder=${cssString(t.value)}]` };
    case 'xpath': return { kind: 'xpath', value: t.value };
    case 'label':
      return { kind: 'xpath', value: `//*[${fieldTags}][@id=//label[normalize-space()=${v}]/@for or ancestor::label[normalize-space()=${v}] or @aria-label=${v}]` };
    case 'text':
      return { kind: 'xpath', value: `//body//*[not(self::script or self::style)][contains(normalize-space(.), ${v})][not(.//*[contains(normalize-space(.), ${v})])]` };
    case 'role': {
      const named = (xpath: string) => t.value ? `${xpath}[normalize-space()=${v} or @aria-label=${v} or @value=${v}]` : xpath;
      switch (t.role) {
        case 'button': return { kind: 'xpath', value: named(`//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']`) };
        case 'link': return { kind: 'xpath', value: named(`//*[self::a[@href] or @role='link']`) };
        case 'heading': return { kind: 'xpath', value: named(`//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']`) };
        case 'textbox':
        case 'checkbox':
        case 'combobox':
          return t.value ? seleniumLocator(`label:${t.value}`) : { kind: 'xpath', value: `//*[@role='${t.role}']` };
        default: return { kind: 'xpath', value: named(`//*[@role='${t.role}']`) };
      }
    }
  }
}

/** Key names such as Enter or ArrowDown, as the Selenium constants: ENTER, ARROW_DOWN. */
function seleniumKey(key: string): string {
  return key.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}

type SeLang = 'java' | 'py' | 'cs' | 'js' | 'rb';

function seBy(lang: SeLang, text: string): string {
  const named = elementOf(text);
  if (named)
    return elementCode(`se-${lang}`, named);
  const { kind, value } = seleniumLocator(text);
  switch (lang) {
    case 'java': return kind === 'css' ? `By.cssSelector(${dq(value)})` : `By.xpath(${dq(value)})`;
    case 'py': return kind === 'css' ? `(By.CSS_SELECTOR, ${dq(value)})` : `(By.XPATH, ${dq(value)})`;
    case 'cs': return kind === 'css' ? `By.CssSelector(${dq(value)})` : `By.XPath(${dq(value)})`;
    case 'js': return kind === 'css' ? `By.css(${js(value)})` : `By.xpath(${js(value)})`;
    case 'rb': return `[:${kind}, ${ruby(value)}]`;
  }
}

/** One step as a call on the StepsPage helper. */
function seStep(lang: SeLang, step: TestStep, scope?: Scope): string {
  const by = () => seBy(lang, targetOrBody(step));
  const v = textExpr(lang, step.value ?? '', scope);
  const literal = quoteFor(lang)(step.value ?? '');
  const end = lang === 'py' || lang === 'rb' ? '' : ';';
  const aw = lang === 'js' ? 'await ' : '';
  const name = (java: string, py: string, cs: string, jsName: string, rb: string) => ({ java, py, cs, js: jsName, rb })[lang];
  const call = (method: string, ...args: string[]) => `${aw}steps.${method}(${args.join(', ')})`;
  const run = (java: string, py: string, cs: string, jsName: string, rb: string, ...args: string[]) => call(name(java, py, cs, jsName, rb), ...args) + end;
  const check = (method: string, ...args: string[]) => {
    const expr = call(method, ...args);
    switch (lang) {
      case 'java': return `assertTrue(${expr});`;
      case 'py': return `assert ${expr}`;
      case 'cs': return `Assert.That(${expr}, Is.True);`;
      case 'js': return `assert.ok(${expr});`;
      case 'rb': return `expect(${expr}).to be(true)`;
    }
  };
  switch (step.action) {
    case 'open': return run('openPath', 'open', 'OpenPath', 'openPath', 'open', v);
    case 'click': return run('clickOn', 'click', 'ClickOn', 'clickOn', 'click', by());
    case 'doubleClick': return run('doubleClick', 'double_click', 'DoubleClick', 'doubleClick', 'double_click', by());
    case 'rightClick': return run('rightClick', 'right_click', 'RightClick', 'rightClick', 'right_click', by());
    case 'hover': return run('hover', 'hover', 'Hover', 'hover', 'hover', by());
    case 'fill': return run('fill', 'type', 'Fill', 'fill', 'type', by(), v);
    case 'clear': return run('clear', 'clear', 'Clear', 'clear', 'clear', by());
    case 'select': return run('select', 'select', 'Select', 'select', 'select', by(), v);
    case 'check': return run('check', 'check', 'Check', 'check', 'check', by());
    case 'uncheck': return run('uncheck', 'uncheck', 'Uncheck', 'uncheck', 'uncheck', by());
    case 'press': {
      const key = lang === 'cs' ? dq(step.value ?? '') : lang === 'rb' ? `:${seleniumKey(step.value ?? '').toLowerCase()}` : lang === 'js' ? js(seleniumKey(step.value ?? '')) : dq(seleniumKey(step.value ?? ''));
      return run('press', 'press', 'Press', 'press', 'press', by(), key);
    }
    case 'upload': return run('upload', 'upload', 'Upload', 'upload', 'upload', by(), v);
    case 'scrollTo': return run('scrollTo', 'scroll_to', 'ScrollTo', 'scrollTo', 'scroll_to', by());
    case 'expectText': return check(name('hasText', 'has_text', 'HasText', 'hasText', 'text_present?'), by(), v);
    case 'expectVisible': return check(name('isVisible', 'is_visible', 'IsVisible', 'isVisible', 'visible?'), by());
    case 'expectHidden': return check(name('isHidden', 'is_hidden', 'IsHidden', 'isHidden', 'hidden?'), by());
    case 'expectValue': return check(name('hasValue', 'has_value', 'HasValue', 'hasValue', 'value_is?'), by(), v);
    case 'expectUrl': return check(name('urlContains', 'url_contains', 'UrlContains', 'urlContains', 'url_contains?'), literal);
    case 'expectTitle': return check(name('titleContains', 'title_contains', 'TitleContains', 'titleContains', 'title_contains?'), literal);
    case 'expectCount': return check(name('countIs', 'count_is', 'CountIs', 'countIs', 'count_is?'), by(), String(Number(step.value)));
    case 'expectEnabled': return check(name('isEnabled', 'is_enabled', 'IsEnabled', 'isEnabled', 'enabled?'), by());
    case 'expectDisabled': return check(name('isDisabled', 'is_disabled', 'IsDisabled', 'isDisabled', 'disabled?'), by());
    case 'expectChecked': return check(name('isChecked', 'is_checked', 'IsChecked', 'isChecked', 'checked?'), by());
    case 'waitGone': return run('waitUntilGone', 'wait_until_gone', 'WaitUntilGone', 'waitUntilGone', 'wait_until_gone', by());
    case 'waitLoad': return run('waitForPageLoad', 'wait_for_page_load', 'WaitForPageLoad', 'waitForPageLoad', 'wait_for_page_load');
    case 'dragTo': return run('dragTo', 'drag_to', 'DragTo', 'dragTo', 'drag_to', by(), seBy(lang, step.value ?? ''));
    case 'waitVisible': return run('waitUntilVisible', 'wait_until_visible', 'WaitUntilVisible', 'waitUntilVisible', 'wait_until_visible', by());
    case 'waitClickable': return run('waitUntilClickable', 'wait_until_clickable', 'WaitUntilClickable', 'waitUntilClickable', 'wait_until_clickable', by());
    case 'waitText': return run('waitUntilText', 'wait_until_text', 'WaitUntilText', 'waitUntilText', 'wait_until_text', by(), v);
    case 'waitUrl': return run('waitUntilUrl', 'wait_until_url', 'WaitUntilUrl', 'waitUntilUrl', 'wait_until_url', v);
    case 'waitTitle': return run('waitUntilTitle', 'wait_until_title', 'WaitUntilTitle', 'waitUntilTitle', 'wait_until_title', v);
    case 'waitSeconds': return run('pause', 'pause', 'Pause', 'pause', 'pause', String(Number(step.value)));
    case 'goBack': return run('goBack', 'go_back', 'GoBack', 'goBack', 'go_back');
    case 'goForward': return run('goForward', 'go_forward', 'GoForward', 'goForward', 'go_forward');
    case 'reload': return run('reload', 'reload', 'Reload', 'reload', 'reload');
    case 'acceptAlert': return run('acceptAlert', 'accept_alert', 'AcceptAlert', 'acceptAlert', 'accept_alert', ...(step.value ? [v] : []));
    case 'dismissAlert': return run('dismissAlert', 'dismiss_alert', 'DismissAlert', 'dismissAlert', 'dismiss_alert');
    case 'switchFrame': return run('switchToFrame', 'switch_to_frame', 'SwitchToFrame', 'switchToFrame', 'switch_to_frame', by());
    case 'switchPage': return run('switchToPage', 'switch_to_page', 'SwitchToPage', 'switchToPage', 'switch_to_page');
    case 'switchTab': return run('switchToNewTab', 'switch_to_new_tab', 'SwitchToNewTab', 'switchToNewTab', 'switch_to_new_tab');
    case 'switchFirstTab': return run('switchToFirstTab', 'switch_to_first_tab', 'SwitchToFirstTab', 'switchToFirstTab', 'switch_to_first_tab');
    case 'runScript': return run('runScript', 'run_script', 'RunScript', 'runScript', 'run_script', v);
    case 'screenshot': return run('screenshot', 'screenshot', 'Screenshot', 'screenshot', 'screenshot', v);
    case 'store': return `${variableName(lang, { kind: 'saved', name: step.value ?? '' })} = ${call(name('textOf', 'text_of', 'TextOf', 'textOf', 'text_of'), by())}${end}`;
    case 'callMethod': return `${({ java: 'Methods.', py: 'methods.', cs: 'Methods.', js: 'await methods.', rb: 'Methods.' })[lang]}${methodId(lang, step.target ?? '')}(${['steps', ...callArgs(lang, step, scope)].join(', ')})${end}`;
    case 'note': return `${lang === 'py' || lang === 'rb' ? '#' : '//'} TODO: ${comment(step.value ?? '')}`;
    default: return `${lang === 'py' || lang === 'rb' ? '#' : '//'} ${comment(describeStep(step))}`;
  }
}

/** The condition of an If step in Selenium: it looks at the page now, without waiting. */
function seCondition(lang: SeLang) {
  return (step: TestStep, scope: Scope, _index: number): string => {
    const by = seBy(lang, targetOrBody(step));
    const v = textExpr(lang, step.value ?? '', scope);
    if (step.action === 'ifText') {
      switch (lang) {
        case 'java': return `steps.currentText(${by}).contains(${v})`;
        case 'py': return `${v} in steps.current_text(${by})`;
        case 'cs': return `steps.CurrentText(${by}).Contains(${v})`;
        case 'js': return `(await steps.currentText(${by})).includes(${v})`;
        case 'rb': return `steps.current_text(${by}).include?(${v})`;
      }
    }
    const ask = (java: string, py: string, cs: string, jsName: string, rb: string, arg = by) =>
      ({ java: `steps.${java}(${arg})`, py: `steps.${py}(${arg})`, cs: `steps.${cs}(${arg})`, js: `await steps.${jsName}(${arg})`, rb: `steps.${rb}(${arg})` })[lang];
    const not = lang === 'py' ? 'not ' : '!';
    switch (step.action) {
      case 'ifNotVisible': return not + (lang === 'js' ? `(${ask('isShown', 'is_shown', 'IsShown', 'isShown', 'shown?')})` : ask('isShown', 'is_shown', 'IsShown', 'isShown', 'shown?'));
      case 'ifEnabled': return ask('isEnabledNow', 'is_enabled_now', 'IsEnabledNow', 'isEnabledNow', 'enabled_now?');
      case 'ifChecked': return ask('isCheckedNow', 'is_checked_now', 'IsCheckedNow', 'isCheckedNow', 'checked_now?');
      case 'ifUrl': return ({
        java: `steps.currentUrl().contains(${v})`, py: `${v} in steps.current_url()`, cs: `steps.CurrentUrl().Contains(${v})`,
        js: `(await steps.currentUrl()).includes(${v})`, rb: `steps.current_url.include?(${v})`,
      })[lang];
      default: return ask('isShown', 'is_shown', 'IsShown', 'isShown', 'shown?');
    }
  };
}

// ---------- Helper files ----------

/**
 * The newer methods of StepsPage: waits, more actions and checks, and what If and Save text use.
 * A StepsPage made by an older version gets them added when new test cases need them.
 */
const helperExtras = {
  seleniumJava: `
  /** Waits until the element is hidden or removed, such as a loading spinner. */
  public void waitUntilGone(By locator) {
    wait.until(ExpectedConditions.invisibilityOfElementLocated(locator));
  }

  /** Waits until the browser has loaded the page. */
  public void waitForPageLoad() {
    wait.until(d -> "complete".equals(((org.openqa.selenium.JavascriptExecutor) d).executeScript("return document.readyState")));
  }

  public void doubleClick(By locator) {
    new org.openqa.selenium.interactions.Actions(driver).doubleClick(find(locator)).perform();
  }

  public void rightClick(By locator) {
    new org.openqa.selenium.interactions.Actions(driver).contextClick(find(locator)).perform();
  }

  public void hover(By locator) {
    new org.openqa.selenium.interactions.Actions(driver).moveToElement(find(locator)).perform();
  }

  public void clear(By locator) {
    find(locator).clear();
  }

  public void uncheck(By locator) {
    WebElement box = find(locator);
    if (box.isSelected())
      box.click();
  }

  /** File inputs are often hidden, so this waits for the input to be there, not to be visible. */
  public void upload(By locator, String path) {
    wait.until(ExpectedConditions.presenceOfElementLocated(locator)).sendKeys(java.nio.file.Paths.get(path).toAbsolutePath().toString());
  }

  public void scrollTo(By locator) {
    WebElement element = wait.until(ExpectedConditions.presenceOfElementLocated(locator));
    ((org.openqa.selenium.JavascriptExecutor) driver).executeScript("arguments[0].scrollIntoView({ block: 'center' });", element);
  }

  public boolean isHidden(By locator) {
    return wait.until(ExpectedConditions.invisibilityOfElementLocated(locator));
  }

  public boolean hasValue(By locator, String value) {
    return wait.until(d -> value.equals(find(locator).getDomProperty("value")));
  }

  public boolean titleContains(String part) {
    return wait.until(ExpectedConditions.titleContains(part));
  }

  public boolean countIs(By locator, int count) {
    return wait.until(d -> d.findElements(locator).size() == count);
  }

  public boolean isEnabled(By locator) {
    return wait.until(d -> find(locator).isEnabled());
  }

  public boolean isDisabled(By locator) {
    return wait.until(d -> !find(locator).isEnabled());
  }

  public boolean isChecked(By locator) {
    return wait.until(d -> find(locator).isSelected());
  }

  /** The text of the element, for a Save text step. */
  public String textOf(By locator) {
    return find(locator).getText();
  }

  /** Whether the element is visible now, without waiting, for an If step. */
  public boolean isShown(By locator) {
    try {
      java.util.List<WebElement> found = driver.findElements(locator);
      return !found.isEmpty() && found.get(0).isDisplayed();
    } catch (org.openqa.selenium.StaleElementReferenceException e) {
      return false;
    }
  }

  /** The text of the element now, or "" when there is none, for an If step. */
  public String currentText(By locator) {
    try {
      java.util.List<WebElement> found = driver.findElements(locator);
      return found.isEmpty() ? "" : found.get(0).getText();
    } catch (org.openqa.selenium.StaleElementReferenceException e) {
      return "";
    }
  }

  private String firstTab;

  public void waitUntilVisible(By locator) {
    wait.until(ExpectedConditions.visibilityOfElementLocated(locator));
  }

  public void waitUntilClickable(By locator) {
    wait.until(ExpectedConditions.elementToBeClickable(locator));
  }

  public void waitUntilText(By locator, String text) {
    wait.until(ExpectedConditions.textToBePresentInElementLocated(locator, text));
  }

  public void waitUntilUrl(String part) {
    wait.until(ExpectedConditions.urlContains(part));
  }

  public void waitUntilTitle(String part) {
    wait.until(ExpectedConditions.titleContains(part));
  }

  /** A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times. */
  public void pause(double seconds) {
    try {
      Thread.sleep((long) (seconds * 1000));
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  public void goBack() {
    driver.navigate().back();
  }

  public void goForward() {
    driver.navigate().forward();
  }

  public void reload() {
    driver.navigate().refresh();
  }

  public void acceptAlert() {
    wait.until(ExpectedConditions.alertIsPresent()).accept();
  }

  /** Types into a prompt, then accepts it. */
  public void acceptAlert(String text) {
    org.openqa.selenium.Alert alert = wait.until(ExpectedConditions.alertIsPresent());
    alert.sendKeys(text);
    alert.accept();
  }

  public void dismissAlert() {
    wait.until(ExpectedConditions.alertIsPresent()).dismiss();
  }

  /** The steps after this look inside the frame, until switchToPage. */
  public void switchToFrame(By locator) {
    wait.until(ExpectedConditions.frameToBeAvailableAndSwitchToIt(locator));
  }

  public void switchToPage() {
    driver.switchTo().defaultContent();
  }

  /** Waits for a second tab or window, and switches to the newest one. */
  public void switchToNewTab() {
    String current = driver.getWindowHandle();
    if (firstTab == null)
      firstTab = current;
    wait.until(d -> d.getWindowHandles().size() > 1);
    String newest = current;
    for (String handle : driver.getWindowHandles()) {
      if (!handle.equals(current))
        newest = handle;
    }
    driver.switchTo().window(newest);
  }

  public void switchToFirstTab() {
    driver.switchTo().window(firstTab != null ? firstTab : driver.getWindowHandles().iterator().next());
  }

  public void runScript(String script) {
    ((org.openqa.selenium.JavascriptExecutor) driver).executeScript(script);
  }

  /** Saves a screenshot of the page in screenshots/. */
  public void screenshot(String name) {
    java.nio.file.Path path = java.nio.file.Paths.get("screenshots", name.matches("(?i).*\\\\.(png|jpe?g)$") ? name : name + ".png");
    try {
      java.nio.file.Files.createDirectories(path.getParent());
      java.nio.file.Files.write(path, ((org.openqa.selenium.TakesScreenshot) driver).getScreenshotAs(org.openqa.selenium.OutputType.BYTES));
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  public void dragTo(By from, By to) {
    new org.openqa.selenium.interactions.Actions(driver).dragAndDrop(find(from), find(to)).perform();
  }

  /** Whether the element is enabled now, without waiting, for an If step. */
  public boolean isEnabledNow(By locator) {
    try {
      java.util.List<WebElement> found = driver.findElements(locator);
      return !found.isEmpty() && found.get(0).isEnabled();
    } catch (org.openqa.selenium.StaleElementReferenceException e) {
      return false;
    }
  }

  /** Whether the checkbox is ticked now, without waiting, for an If step. */
  public boolean isCheckedNow(By locator) {
    try {
      java.util.List<WebElement> found = driver.findElements(locator);
      return !found.isEmpty() && found.get(0).isSelected();
    } catch (org.openqa.selenium.StaleElementReferenceException e) {
      return false;
    }
  }

  public String currentUrl() {
    return driver.getCurrentUrl();
  }
`,
  seleniumPython: `
    def wait_until_gone(self, locator: Locator) -> None:
        """Waits until the element is hidden or removed, such as a loading spinner."""
        self.wait.until(EC.invisibility_of_element_located(locator))

    def wait_for_page_load(self) -> None:
        """Waits until the browser has loaded the page."""
        self.wait.until(lambda d: d.execute_script("return document.readyState") == "complete")

    def double_click(self, locator: Locator) -> None:
        from selenium.webdriver.common.action_chains import ActionChains
        ActionChains(self.driver).double_click(self.find(locator)).perform()

    def right_click(self, locator: Locator) -> None:
        from selenium.webdriver.common.action_chains import ActionChains
        ActionChains(self.driver).context_click(self.find(locator)).perform()

    def hover(self, locator: Locator) -> None:
        from selenium.webdriver.common.action_chains import ActionChains
        ActionChains(self.driver).move_to_element(self.find(locator)).perform()

    def clear(self, locator: Locator) -> None:
        self.find(locator).clear()

    def uncheck(self, locator: Locator) -> None:
        box = self.find(locator)
        if box.is_selected():
            box.click()

    def upload(self, locator: Locator, path: str) -> None:
        """File inputs are often hidden, so this waits for the input to be there, not to be visible."""
        import os
        self.wait.until(EC.presence_of_element_located(locator)).send_keys(os.path.abspath(path))

    def scroll_to(self, locator: Locator) -> None:
        element = self.wait.until(EC.presence_of_element_located(locator))
        self.driver.execute_script("arguments[0].scrollIntoView({ block: 'center' });", element)

    def is_hidden(self, locator: Locator) -> bool:
        return bool(self.wait.until(EC.invisibility_of_element_located(locator)))

    def has_value(self, locator: Locator, value: str) -> bool:
        return self.wait.until(lambda d: self.find(locator).get_property("value") == value)

    def title_contains(self, part: str) -> bool:
        return self.wait.until(EC.title_contains(part))

    def count_is(self, locator: Locator, count: int) -> bool:
        return self.wait.until(lambda d: len(d.find_elements(*locator)) == count)

    def is_enabled(self, locator: Locator) -> bool:
        return self.wait.until(lambda d: self.find(locator).is_enabled())

    def is_disabled(self, locator: Locator) -> bool:
        return self.wait.until(lambda d: not self.find(locator).is_enabled())

    def is_checked(self, locator: Locator) -> bool:
        return self.wait.until(lambda d: self.find(locator).is_selected())

    def text_of(self, locator: Locator) -> str:
        """The text of the element, for a Save text step."""
        return self.find(locator).text

    def is_shown(self, locator: Locator) -> bool:
        """Whether the element is visible now, without waiting, for an If step."""
        from selenium.common.exceptions import StaleElementReferenceException
        try:
            found = self.driver.find_elements(*locator)
            return bool(found) and found[0].is_displayed()
        except StaleElementReferenceException:
            return False

    def current_text(self, locator: Locator) -> str:
        """The text of the element now, or "" when there is none, for an If step."""
        from selenium.common.exceptions import StaleElementReferenceException
        try:
            found = self.driver.find_elements(*locator)
            return found[0].text if found else ""
        except StaleElementReferenceException:
            return ""

    def wait_until_visible(self, locator: Locator) -> None:
        self.wait.until(EC.visibility_of_element_located(locator))

    def wait_until_clickable(self, locator: Locator) -> None:
        self.wait.until(EC.element_to_be_clickable(locator))

    def wait_until_text(self, locator: Locator, text: str) -> None:
        self.wait.until(EC.text_to_be_present_in_element(locator, text))

    def wait_until_url(self, part: str) -> None:
        self.wait.until(EC.url_contains(part))

    def wait_until_title(self, part: str) -> None:
        self.wait.until(EC.title_contains(part))

    def pause(self, seconds: float) -> None:
        """A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times."""
        import time
        time.sleep(seconds)

    def go_back(self) -> None:
        self.driver.back()

    def go_forward(self) -> None:
        self.driver.forward()

    def reload(self) -> None:
        self.driver.refresh()

    def accept_alert(self, text: "str | None" = None) -> None:
        """Accepts the alert. With text, types it into a prompt first."""
        alert = self.wait.until(EC.alert_is_present())
        if text is not None:
            alert.send_keys(text)
        alert.accept()

    def dismiss_alert(self) -> None:
        self.wait.until(EC.alert_is_present()).dismiss()

    def switch_to_frame(self, locator: Locator) -> None:
        """The steps after this look inside the frame, until switch_to_page."""
        self.wait.until(EC.frame_to_be_available_and_switch_to_it(locator))

    def switch_to_page(self) -> None:
        self.driver.switch_to.default_content()

    def switch_to_new_tab(self) -> None:
        """Waits for a second tab or window, and switches to the newest one."""
        current = self.driver.current_window_handle
        if not hasattr(self, "_first_tab"):
            self._first_tab = current
        self.wait.until(lambda d: len(d.window_handles) > 1)
        self.driver.switch_to.window([h for h in self.driver.window_handles if h != current][-1])

    def switch_to_first_tab(self) -> None:
        self.driver.switch_to.window(getattr(self, "_first_tab", self.driver.window_handles[0]))

    def run_script(self, script: str) -> None:
        self.driver.execute_script(script)

    def screenshot(self, name: str) -> None:
        """Saves a screenshot of the page in screenshots/."""
        import os
        os.makedirs("screenshots", exist_ok=True)
        file = name if os.path.splitext(name)[1].lower() in (".png", ".jpg", ".jpeg") else name + ".png"
        self.driver.save_screenshot(os.path.join("screenshots", file))

    def drag_to(self, source: Locator, target: Locator) -> None:
        from selenium.webdriver.common.action_chains import ActionChains
        ActionChains(self.driver).drag_and_drop(self.find(source), self.find(target)).perform()

    def is_enabled_now(self, locator: Locator) -> bool:
        """Whether the element is enabled now, without waiting, for an If step."""
        from selenium.common.exceptions import StaleElementReferenceException
        try:
            found = self.driver.find_elements(*locator)
            return bool(found) and found[0].is_enabled()
        except StaleElementReferenceException:
            return False

    def is_checked_now(self, locator: Locator) -> bool:
        """Whether the checkbox is ticked now, without waiting, for an If step."""
        from selenium.common.exceptions import StaleElementReferenceException
        try:
            found = self.driver.find_elements(*locator)
            return bool(found) and found[0].is_selected()
        except StaleElementReferenceException:
            return False

    def current_url(self) -> str:
        return self.driver.current_url
`,
  seleniumCsharp: `
    /// <summary>Waits until the element is hidden or removed, such as a loading spinner.</summary>
    public void WaitUntilGone(By locator) => IsHidden(locator);

    /// <summary>Waits until the browser has loaded the page.</summary>
    public void WaitForPageLoad() =>
        Wait.Until(d => ((IJavaScriptExecutor)d).ExecuteScript("return document.readyState")?.ToString() == "complete");

    public void DoubleClick(By locator) => new OpenQA.Selenium.Interactions.Actions(Driver).DoubleClick(Find(locator)).Perform();

    public void RightClick(By locator) => new OpenQA.Selenium.Interactions.Actions(Driver).ContextClick(Find(locator)).Perform();

    public void Hover(By locator) => new OpenQA.Selenium.Interactions.Actions(Driver).MoveToElement(Find(locator)).Perform();

    public void Clear(By locator) => Find(locator).Clear();

    public void Uncheck(By locator)
    {
        var box = Find(locator);
        if (box.Selected)
            box.Click();
    }

    /// <summary>File inputs are often hidden, so this waits for the input to be there, not to be visible.</summary>
    public void Upload(By locator, string path) => Wait.Until(d => d.FindElement(locator)).SendKeys(System.IO.Path.GetFullPath(path));

    public void ScrollTo(By locator) =>
        ((IJavaScriptExecutor)Driver).ExecuteScript("arguments[0].scrollIntoView({ block: 'center' });", Wait.Until(d => d.FindElement(locator)));

    public bool IsHidden(By locator) => Wait.Until(d =>
    {
        try
        {
            return d.FindElements(locator).All(e => !e.Displayed);
        }
        catch (StaleElementReferenceException)
        {
            return true;
        }
    });

    public bool HasValue(By locator, string value) => Wait.Until(d => Find(locator).GetDomProperty("value") == value);

    public bool TitleContains(string part) => Wait.Until(d => d.Title.Contains(part));

    public bool CountIs(By locator, int count) => Wait.Until(d => d.FindElements(locator).Count == count);

    public bool IsEnabled(By locator) => Wait.Until(d => Find(locator).Enabled);

    public bool IsDisabled(By locator) => Wait.Until(d => !Find(locator).Enabled);

    public bool IsChecked(By locator) => Wait.Until(d => Find(locator).Selected);

    /// <summary>The text of the element, for a Save text step.</summary>
    public string TextOf(By locator) => Find(locator).Text;

    /// <summary>Whether the element is visible now, without waiting, for an If step.</summary>
    public bool IsShown(By locator)
    {
        try
        {
            var found = Driver.FindElements(locator);
            return found.Count > 0 && found[0].Displayed;
        }
        catch (StaleElementReferenceException)
        {
            return false;
        }
    }

    /// <summary>The text of the element now, or "" when there is none, for an If step.</summary>
    public string CurrentText(By locator)
    {
        try
        {
            var found = Driver.FindElements(locator);
            return found.Count > 0 ? found[0].Text : "";
        }
        catch (StaleElementReferenceException)
        {
            return "";
        }
    }

    private string? _firstTab;

    public void WaitUntilVisible(By locator) => Wait.Until(d =>
    {
        var found = d.FindElements(locator);
        return found.Count > 0 && found[0].Displayed;
    });

    public void WaitUntilClickable(By locator) => Wait.Until(d =>
    {
        var found = d.FindElements(locator);
        return found.Count > 0 && found[0].Displayed && found[0].Enabled;
    });

    public void WaitUntilText(By locator, string text) => Wait.Until(d => d.FindElements(locator).Any(e => e.Text.Contains(text)));

    public void WaitUntilUrl(string part) => Wait.Until(d => d.Url.Contains(part));

    public void WaitUntilTitle(string part) => Wait.Until(d => d.Title.Contains(part));

    /// <summary>A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times.</summary>
    public void Pause(double seconds) => System.Threading.Thread.Sleep(TimeSpan.FromSeconds(seconds));

    public void GoBack() => Driver.Navigate().Back();

    public void GoForward() => Driver.Navigate().Forward();

    public void Reload() => Driver.Navigate().Refresh();

    /// <summary>Accepts the alert. With text, types it into a prompt first.</summary>
    public void AcceptAlert(string? text = null)
    {
        var alert = WaitForAlert();
        if (text != null)
            alert.SendKeys(text);
        alert.Accept();
    }

    public void DismissAlert() => WaitForAlert().Dismiss();

    private IAlert WaitForAlert() => Wait.Until(d =>
    {
        try
        {
            return d.SwitchTo().Alert();
        }
        catch (NoAlertPresentException)
        {
            return null;
        }
    })!;

    /// <summary>The steps after this look inside the frame, until SwitchToPage.</summary>
    public void SwitchToFrame(By locator) => Wait.Until(d =>
    {
        try
        {
            d.SwitchTo().Frame(d.FindElement(locator));
            return true;
        }
        catch (NoSuchFrameException)
        {
            return false;
        }
    });

    public void SwitchToPage() => Driver.SwitchTo().DefaultContent();

    /// <summary>Waits for a second tab or window, and switches to the newest one.</summary>
    public void SwitchToNewTab()
    {
        var current = Driver.CurrentWindowHandle;
        _firstTab ??= current;
        Wait.Until(d => d.WindowHandles.Count > 1);
        Driver.SwitchTo().Window(Driver.WindowHandles.Last(h => h != current));
    }

    public void SwitchToFirstTab() => Driver.SwitchTo().Window(_firstTab ?? Driver.WindowHandles[0]);

    public void RunScript(string script) => ((IJavaScriptExecutor)Driver).ExecuteScript(script);

    /// <summary>Saves a screenshot of the page in screenshots/.</summary>
    public void Screenshot(string name)
    {
        System.IO.Directory.CreateDirectory("screenshots");
        var ext = System.IO.Path.GetExtension(name).ToLowerInvariant();
        var file = ext is ".png" or ".jpg" or ".jpeg" ? name : name + ".png";
        ((ITakesScreenshot)Driver).GetScreenshot().SaveAsFile(System.IO.Path.Combine("screenshots", file));
    }

    public void DragTo(By from, By to) => new OpenQA.Selenium.Interactions.Actions(Driver).DragAndDrop(Find(from), Find(to)).Perform();

    /// <summary>Whether the element is enabled now, without waiting, for an If step.</summary>
    public bool IsEnabledNow(By locator)
    {
        try
        {
            var found = Driver.FindElements(locator);
            return found.Count > 0 && found[0].Enabled;
        }
        catch (StaleElementReferenceException)
        {
            return false;
        }
    }

    /// <summary>Whether the checkbox is ticked now, without waiting, for an If step.</summary>
    public bool IsCheckedNow(By locator)
    {
        try
        {
            var found = Driver.FindElements(locator);
            return found.Count > 0 && found[0].Selected;
        }
        catch (StaleElementReferenceException)
        {
            return false;
        }
    }

    public string CurrentUrl() => Driver.Url;
`,
  seleniumTs: `
  /** Waits until the element is hidden or removed, such as a loading spinner. */
  async waitUntilGone(locator: Locator) {
    await this.driver.wait(async () => {
      try {
        for (const element of await this.driver.findElements(locator)) {
          if (await element.isDisplayed())
            return false;
        }
        return true;
      } catch {
        // The element was removed while it was checked.
        return true;
      }
    }, this.timeout);
  }

  /** Waits until the browser has loaded the page. */
  async waitForPageLoad() {
    await this.driver.wait(async () => (await this.driver.executeScript('return document.readyState')) === 'complete', this.timeout);
  }

  async doubleClick(locator: Locator) {
    await this.driver.actions({ async: true }).doubleClick(await this.find(locator)).perform();
  }

  async rightClick(locator: Locator) {
    await this.driver.actions({ async: true }).contextClick(await this.find(locator)).perform();
  }

  async hover(locator: Locator) {
    await this.driver.actions({ async: true }).move({ origin: await this.find(locator) }).perform();
  }

  async clear(locator: Locator) {
    await (await this.find(locator)).clear();
  }

  async uncheck(locator: Locator) {
    const box = await this.find(locator);
    if (await box.isSelected())
      await box.click();
  }

  /** File inputs are often hidden, so this waits for the input to be there, not to be visible. */
  async upload(locator: Locator, path: string) {
    const input = await this.driver.wait(until.elementLocated(locator), this.timeout);
    const absolute = /^([A-Za-z]:[\\\\/]|\\/)/.test(path) ? path : \`\${process.cwd()}/\${path}\`;
    await input.sendKeys(absolute);
  }

  async scrollTo(locator: Locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.executeScript("arguments[0].scrollIntoView({ block: 'center' });", element);
  }

  async isHidden(locator: Locator): Promise<boolean> {
    await this.waitUntilGone(locator);
    return true;
  }

  async hasValue(locator: Locator, value: string): Promise<boolean> {
    await this.driver.wait(async () => (await (await this.find(locator)).getAttribute('value')) === value, this.timeout);
    return true;
  }

  async titleContains(part: string): Promise<boolean> {
    await this.driver.wait(until.titleContains(part), this.timeout);
    return true;
  }

  async countIs(locator: Locator, count: number): Promise<boolean> {
    await this.driver.wait(async () => (await this.driver.findElements(locator)).length === count, this.timeout);
    return true;
  }

  async isEnabled(locator: Locator): Promise<boolean> {
    await this.driver.wait(async () => (await this.find(locator)).isEnabled(), this.timeout);
    return true;
  }

  async isDisabled(locator: Locator): Promise<boolean> {
    await this.driver.wait(async () => !(await (await this.find(locator)).isEnabled()), this.timeout);
    return true;
  }

  async isChecked(locator: Locator): Promise<boolean> {
    await this.driver.wait(async () => (await this.find(locator)).isSelected(), this.timeout);
    return true;
  }

  /** The text of the element, for a Save text step. */
  async textOf(locator: Locator): Promise<string> {
    return (await this.find(locator)).getText();
  }

  /** Whether the element is visible now, without waiting, for an If step. */
  async isShown(locator: Locator): Promise<boolean> {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isDisplayed();
    } catch {
      return false;
    }
  }

  /** The text of the element now, or '' when there is none, for an If step. */
  async currentText(locator: Locator): Promise<string> {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 ? await found[0].getText() : '';
    } catch {
      return '';
    }
  }

  private firstTab: string | undefined;

  async waitUntilVisible(locator: Locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
  }

  async waitUntilClickable(locator: Locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
    await this.driver.wait(until.elementIsEnabled(element), this.timeout);
  }

  async waitUntilText(locator: Locator, text: string) {
    await this.driver.wait(async () => {
      try {
        for (const element of await this.driver.findElements(locator)) {
          if ((await element.getText()).includes(text))
            return true;
        }
        return false;
      } catch {
        return false;
      }
    }, this.timeout);
  }

  async waitUntilUrl(part: string) {
    await this.driver.wait(until.urlContains(part), this.timeout);
  }

  async waitUntilTitle(part: string) {
    await this.driver.wait(until.titleContains(part), this.timeout);
  }

  /** A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times. */
  async pause(seconds: number) {
    await this.driver.sleep(seconds * 1000);
  }

  async goBack() {
    await this.driver.navigate().back();
  }

  async goForward() {
    await this.driver.navigate().forward();
  }

  async reload() {
    await this.driver.navigate().refresh();
  }

  /** Accepts the alert. With text, types it into a prompt first. */
  async acceptAlert(text?: string) {
    const alert = await this.driver.wait(until.alertIsPresent(), this.timeout);
    if (text !== undefined)
      await alert.sendKeys(text);
    await alert.accept();
  }

  async dismissAlert() {
    const alert = await this.driver.wait(until.alertIsPresent(), this.timeout);
    await alert.dismiss();
  }

  /** The steps after this look inside the frame, until switchToPage. */
  async switchToFrame(locator: Locator) {
    const frame = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.ableToSwitchToFrame(frame), this.timeout);
  }

  async switchToPage() {
    await this.driver.switchTo().defaultContent();
  }

  /** Waits for a second tab or window, and switches to the newest one. */
  async switchToNewTab() {
    const current = await this.driver.getWindowHandle();
    this.firstTab ??= current;
    await this.driver.wait(async () => (await this.driver.getAllWindowHandles()).length > 1, this.timeout);
    const others = (await this.driver.getAllWindowHandles()).filter(handle => handle !== current);
    await this.driver.switchTo().window(others[others.length - 1]);
  }

  async switchToFirstTab() {
    await this.driver.switchTo().window(this.firstTab ?? (await this.driver.getAllWindowHandles())[0]);
  }

  async runScript(script: string) {
    await this.driver.executeScript(script);
  }

  /** Saves a screenshot of the page in screenshots/. */
  async screenshot(name: string) {
    const fs = await import('node:fs');
    fs.mkdirSync('screenshots', { recursive: true });
    const file = /\\.(png|jpe?g)$/i.test(name) ? name : \`\${name}.png\`;
    fs.writeFileSync(\`screenshots/\${file}\`, await this.driver.takeScreenshot(), 'base64');
  }

  async dragTo(from: Locator, to: Locator) {
    await this.driver.actions({ async: true }).dragAndDrop(await this.find(from), await this.find(to)).perform();
  }

  /** Whether the element is enabled now, without waiting, for an If step. */
  async isEnabledNow(locator: Locator): Promise<boolean> {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isEnabled();
    } catch {
      return false;
    }
  }

  /** Whether the checkbox is ticked now, without waiting, for an If step. */
  async isCheckedNow(locator: Locator): Promise<boolean> {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isSelected();
    } catch {
      return false;
    }
  }

  async currentUrl(): Promise<string> {
    return this.driver.getCurrentUrl();
  }
`,
  seleniumRuby: `
  # Waits until the element is hidden or removed, such as a loading spinner.
  def wait_until_gone(locator)
    @wait.until { @driver.find_elements(*locator).none?(&:displayed?) }
  end

  # Waits until the browser has loaded the page.
  def wait_for_page_load
    @wait.until { @driver.execute_script('return document.readyState') == 'complete' }
  end

  def double_click(locator)
    @driver.action.double_click(find(locator)).perform
  end

  def right_click(locator)
    @driver.action.context_click(find(locator)).perform
  end

  def hover(locator)
    @driver.action.move_to(find(locator)).perform
  end

  def clear(locator)
    find(locator).clear
  end

  def uncheck(locator)
    box = find(locator)
    box.click if box.selected?
  end

  # File inputs are often hidden, so this waits for the input to be there, not to be visible.
  def upload(locator, path)
    @wait.until { @driver.find_element(*locator) }.send_keys(File.expand_path(path))
  end

  def scroll_to(locator)
    element = @wait.until { @driver.find_element(*locator) }
    @driver.execute_script("arguments[0].scrollIntoView({ block: 'center' });", element)
  end

  def hidden?(locator)
    wait_until_gone(locator)
    true
  end

  def value_is?(locator, value)
    @wait.until { find(locator).property(:value) == value }
  end

  def title_contains?(part)
    @wait.until { @driver.title.include?(part) }
  end

  def count_is?(locator, count)
    @wait.until { @driver.find_elements(*locator).size == count }
  end

  def enabled?(locator)
    @wait.until { find(locator).enabled? }
  end

  def disabled?(locator)
    @wait.until { !find(locator).enabled? }
  end

  def checked?(locator)
    @wait.until { find(locator).selected? }
  end

  # The text of the element, for a Save text step.
  def text_of(locator)
    find(locator).text
  end

  # Whether the element is visible now, without waiting, for an If step.
  def shown?(locator)
    found = @driver.find_elements(*locator)
    !found.empty? && found.first.displayed?
  rescue Selenium::WebDriver::Error::StaleElementReferenceError
    false
  end

  # The text of the element now, or '' when there is none, for an If step.
  def current_text(locator)
    found = @driver.find_elements(*locator)
    found.empty? ? '' : found.first.text
  rescue Selenium::WebDriver::Error::StaleElementReferenceError
    ''
  end

  def wait_until_visible(locator)
    @wait.until { @driver.find_elements(*locator).first&.displayed? }
  end

  def wait_until_clickable(locator)
    @wait.until do
      element = @driver.find_elements(*locator).first
      element&.displayed? && element.enabled?
    end
  end

  def wait_until_text(locator, text)
    @wait.until do
      @driver.find_elements(*locator).any? { |element| element.text.include?(text) }
    rescue Selenium::WebDriver::Error::StaleElementReferenceError
      false
    end
  end

  def wait_until_url(part)
    @wait.until { @driver.current_url.include?(part) }
  end

  def wait_until_title(part)
    @wait.until { @driver.title.include?(part) }
  end

  # A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times.
  def pause(seconds)
    sleep(seconds)
  end

  def go_back
    @driver.navigate.back
  end

  def go_forward
    @driver.navigate.forward
  end

  def reload
    @driver.navigate.refresh
  end

  # Accepts the alert. With text, types it into a prompt first.
  def accept_alert(text = nil)
    alert = wait_for_alert
    alert.send_keys(text) if text
    alert.accept
  end

  def dismiss_alert
    wait_for_alert.dismiss
  end

  def wait_for_alert
    @wait.until do
      @driver.switch_to.alert
    rescue Selenium::WebDriver::Error::NoSuchAlertError
      nil
    end
  end

  # The steps after this look inside the frame, until switch_to_page.
  def switch_to_frame(locator)
    @driver.switch_to.frame(@wait.until { @driver.find_element(*locator) })
  end

  def switch_to_page
    @driver.switch_to.default_content
  end

  # Waits for a second tab or window, and switches to the newest one.
  def switch_to_new_tab
    current = @driver.window_handle
    @first_tab ||= current
    @wait.until { @driver.window_handles.size > 1 }
    @driver.switch_to.window((@driver.window_handles - [current]).last)
  end

  def switch_to_first_tab
    @driver.switch_to.window(@first_tab || @driver.window_handles.first)
  end

  def run_script(script)
    @driver.execute_script(script)
  end

  # Saves a screenshot of the page in screenshots/.
  def screenshot(name)
    Dir.mkdir('screenshots') unless Dir.exist?('screenshots')
    file = name.match?(/\\.(png|jpe?g)\\z/i) ? name : "#{name}.png"
    @driver.save_screenshot(File.join('screenshots', file))
  end

  def drag_to(from, to)
    @driver.action.drag_and_drop(find(from), find(to)).perform
  end

  # Whether the element is enabled now, without waiting, for an If step.
  def enabled_now?(locator)
    found = @driver.find_elements(*locator)
    !found.empty? && found.first.enabled?
  rescue Selenium::WebDriver::Error::StaleElementReferenceError
    false
  end

  # Whether the checkbox is ticked now, without waiting, for an If step.
  def checked_now?(locator)
    found = @driver.find_elements(*locator)
    !found.empty? && found.first.selected?
  rescue Selenium::WebDriver::Error::StaleElementReferenceError
    false
  end

  def current_url
    @driver.current_url
  end
`,
  seleniumJs: `
  /** Waits until the element is hidden or removed, such as a loading spinner. */
  async waitUntilGone(locator) {
    await this.driver.wait(async () => {
      try {
        for (const element of await this.driver.findElements(locator)) {
          if (await element.isDisplayed())
            return false;
        }
        return true;
      } catch {
        // The element was removed while it was checked.
        return true;
      }
    }, this.timeout);
  }

  /** Waits until the browser has loaded the page. */
  async waitForPageLoad() {
    await this.driver.wait(async () => (await this.driver.executeScript('return document.readyState')) === 'complete', this.timeout);
  }

  async doubleClick(locator) {
    await this.driver.actions({ async: true }).doubleClick(await this.find(locator)).perform();
  }

  async rightClick(locator) {
    await this.driver.actions({ async: true }).contextClick(await this.find(locator)).perform();
  }

  async hover(locator) {
    await this.driver.actions({ async: true }).move({ origin: await this.find(locator) }).perform();
  }

  async clear(locator) {
    await (await this.find(locator)).clear();
  }

  async uncheck(locator) {
    const box = await this.find(locator);
    if (await box.isSelected())
      await box.click();
  }

  /** File inputs are often hidden, so this waits for the input to be there, not to be visible. */
  async upload(locator, path) {
    const input = await this.driver.wait(until.elementLocated(locator), this.timeout);
    const absolute = /^([A-Za-z]:[\\\\/]|\\/)/.test(path) ? path : \`\${process.cwd()}/\${path}\`;
    await input.sendKeys(absolute);
  }

  async scrollTo(locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.executeScript("arguments[0].scrollIntoView({ block: 'center' });", element);
  }

  async isHidden(locator) {
    await this.waitUntilGone(locator);
    return true;
  }

  async hasValue(locator, value) {
    await this.driver.wait(async () => (await (await this.find(locator)).getAttribute('value')) === value, this.timeout);
    return true;
  }

  async titleContains(part) {
    await this.driver.wait(until.titleContains(part), this.timeout);
    return true;
  }

  async countIs(locator, count) {
    await this.driver.wait(async () => (await this.driver.findElements(locator)).length === count, this.timeout);
    return true;
  }

  async isEnabled(locator) {
    await this.driver.wait(async () => (await this.find(locator)).isEnabled(), this.timeout);
    return true;
  }

  async isDisabled(locator) {
    await this.driver.wait(async () => !(await (await this.find(locator)).isEnabled()), this.timeout);
    return true;
  }

  async isChecked(locator) {
    await this.driver.wait(async () => (await this.find(locator)).isSelected(), this.timeout);
    return true;
  }

  /** The text of the element, for a Save text step. */
  async textOf(locator) {
    return (await this.find(locator)).getText();
  }

  /** Whether the element is visible now, without waiting, for an If step. */
  async isShown(locator) {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isDisplayed();
    } catch {
      return false;
    }
  }

  /** The text of the element now, or '' when there is none, for an If step. */
  async currentText(locator) {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 ? await found[0].getText() : '';
    } catch {
      return '';
    }
  }

  firstTab = undefined;

  async waitUntilVisible(locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
  }

  async waitUntilClickable(locator) {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
    await this.driver.wait(until.elementIsEnabled(element), this.timeout);
  }

  async waitUntilText(locator, text) {
    await this.driver.wait(async () => {
      try {
        for (const element of await this.driver.findElements(locator)) {
          if ((await element.getText()).includes(text))
            return true;
        }
        return false;
      } catch {
        return false;
      }
    }, this.timeout);
  }

  async waitUntilUrl(part) {
    await this.driver.wait(until.urlContains(part), this.timeout);
  }

  async waitUntilTitle(part) {
    await this.driver.wait(until.titleContains(part), this.timeout);
  }

  /** A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times. */
  async pause(seconds) {
    await this.driver.sleep(seconds * 1000);
  }

  async goBack() {
    await this.driver.navigate().back();
  }

  async goForward() {
    await this.driver.navigate().forward();
  }

  async reload() {
    await this.driver.navigate().refresh();
  }

  /** Accepts the alert. With text, types it into a prompt first. */
  async acceptAlert(text) {
    const alert = await this.driver.wait(until.alertIsPresent(), this.timeout);
    if (text !== undefined)
      await alert.sendKeys(text);
    await alert.accept();
  }

  async dismissAlert() {
    const alert = await this.driver.wait(until.alertIsPresent(), this.timeout);
    await alert.dismiss();
  }

  /** The steps after this look inside the frame, until switchToPage. */
  async switchToFrame(locator) {
    const frame = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.ableToSwitchToFrame(frame), this.timeout);
  }

  async switchToPage() {
    await this.driver.switchTo().defaultContent();
  }

  /** Waits for a second tab or window, and switches to the newest one. */
  async switchToNewTab() {
    const current = await this.driver.getWindowHandle();
    this.firstTab ??= current;
    await this.driver.wait(async () => (await this.driver.getAllWindowHandles()).length > 1, this.timeout);
    const others = (await this.driver.getAllWindowHandles()).filter(handle => handle !== current);
    await this.driver.switchTo().window(others[others.length - 1]);
  }

  async switchToFirstTab() {
    await this.driver.switchTo().window(this.firstTab ?? (await this.driver.getAllWindowHandles())[0]);
  }

  async runScript(script) {
    await this.driver.executeScript(script);
  }

  /** Saves a screenshot of the page in screenshots/. */
  async screenshot(name) {
    const fs = await import('node:fs');
    fs.mkdirSync('screenshots', { recursive: true });
    const file = /\\.(png|jpe?g)$/i.test(name) ? name : \`\${name}.png\`;
    fs.writeFileSync(\`screenshots/\${file}\`, await this.driver.takeScreenshot(), 'base64');
  }

  async dragTo(from, to) {
    await this.driver.actions({ async: true }).dragAndDrop(await this.find(from), await this.find(to)).perform();
  }

  /** Whether the element is enabled now, without waiting, for an If step. */
  async isEnabledNow(locator) {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isEnabled();
    } catch {
      return false;
    }
  }

  /** Whether the checkbox is ticked now, without waiting, for an If step. */
  async isCheckedNow(locator) {
    try {
      const found = await this.driver.findElements(locator);
      return found.length > 0 && await found[0].isSelected();
    } catch {
      return false;
    }
  }

  async currentUrl() {
    return this.driver.getCurrentUrl();
  }
`,
};

const isDisabledScript = `return !!arguments[0].closest('${disabledCss}')`;
const pageTextScript = `return document.readyState === 'complete' && document.body ? document.body.innerText.trim() : ''`;
const nextPageAbout = 'Goes to the next page of a list and waits until it shows. False when there is none: the button is not there, or disabled.';
const nextPageNode = (ts: boolean) => `
  /** ${nextPageAbout} */
  async goToNextPage(next${ts ? ': Locator' : ''})${ts ? ': Promise<boolean>' : ''} {
    const [button] = await this.driver.findElements(next);
    if (!button || !(await button.isDisplayed()) || await this.driver.executeScript(${js(isDisabledScript)}, button))
      return false;
    const pageText = ()${ts ? ': Promise<string>' : ''} => this.driver.executeScript(${js(pageTextScript)});
    const before = await pageText();
    await this.click(next);
    await this.driver.wait(async () => {
      const now = await pageText();
      return now !== '' && now !== before;
    }, this.timeout, 'The page did not change after the click on the button for the next page.');
    return true;
  }
`;

/** What For each page uses in StepsPage, since version 0.7. */
const nextPageExtras = {
  seleniumJava: `
  /** ${nextPageAbout} */
  public boolean goToNextPage(By next) {
    org.openqa.selenium.JavascriptExecutor js = (org.openqa.selenium.JavascriptExecutor) driver;
    java.util.List<WebElement> found = driver.findElements(next);
    if (found.isEmpty() || !found.get(0).isDisplayed() || Boolean.TRUE.equals(js.executeScript(${dq(isDisabledScript)}, found.get(0))))
      return false;
    String pageText = ${dq(pageTextScript)};
    Object before = js.executeScript(pageText);
    click(next);
    wait.until(d -> {
      Object now = js.executeScript(pageText);
      return now != null && !now.equals("") && !now.equals(before);
    });
    return true;
  }
`,
  seleniumPython: `
    def go_to_next_page(self, next_button: Locator) -> bool:
        """${nextPageAbout}"""
        found = self.driver.find_elements(*next_button)
        if not found or not found[0].is_displayed() or self.driver.execute_script(${dq(isDisabledScript)}, found[0]):
            return False
        page_text = ${dq(pageTextScript)}
        before = self.driver.execute_script(page_text)
        self.click(next_button)
        self.wait.until(lambda d: d.execute_script(page_text) not in ("", before), "The page did not change after the click on the button for the next page.")
        return True
`,
  seleniumCsharp: `
    /// <summary>${nextPageAbout}</summary>
    public bool GoToNextPage(By next)
    {
        var js = (IJavaScriptExecutor)Driver;
        var found = Driver.FindElements(next);
        if (found.Count == 0 || !found[0].Displayed || js.ExecuteScript(${dq(isDisabledScript)}, found[0]) is true)
            return false;
        const string pageText = ${dq(pageTextScript)};
        var before = js.ExecuteScript(pageText) as string;
        Click(next);
        Wait.Until(_ => js.ExecuteScript(pageText) is string now && now != "" && now != before);
        return true;
    }
`,
  seleniumRuby: `
  # ${nextPageAbout}
  def go_to_next_page(next_button)
    button = @driver.find_elements(*next_button).first
    return false if button.nil? || !button.displayed? || @driver.execute_script(${ruby(isDisabledScript)}, button)

    page_text = ${ruby(pageTextScript)}
    before = @driver.execute_script(page_text)
    click(next_button)
    @wait.until { !['', before].include?(@driver.execute_script(page_text)) }
    true
  end
`,
  seleniumTs: nextPageNode(true),
  seleniumJs: nextPageNode(false),
};

export const helpers = {
  atataCsharp: atataStepsPage(nextPageAbout, dq(isDisabledScript), dq(pageTextScript)),
  selenideJava: selenideStepsPage(nextPageAbout, dq(isDisabledScript), dq(pageTextScript)),
  seleniumJava: `package com.example.pages;

import org.openqa.selenium.By;
import org.openqa.selenium.Keys;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.Select;

/** The steps that test cases from qa-initializr use. They wait for each element, as BasePage does. */
public class StepsPage extends BasePage {
  public StepsPage(WebDriver driver) {
    super(driver);
  }

  public void openPath(String path) {
    open(path);
  }

  public void clickOn(By locator) {
    click(locator);
  }

  public void fill(By locator, String text) {
    type(locator, text);
  }

  public void select(By locator, String option) {
    new Select(find(locator)).selectByVisibleText(option);
  }

  public void check(By locator) {
    WebElement box = find(locator);
    if (!box.isSelected())
      box.click();
  }

  public void press(By locator, String key) {
    find(locator).sendKeys(Keys.valueOf(key));
  }

  public boolean hasText(By locator, String text) {
    return waitForText(locator, text);
  }

  public boolean isVisible(By locator) {
    return find(locator).isDisplayed();
  }

  public boolean urlContains(String part) {
    return wait.until(ExpectedConditions.urlContains(part));
  }
${helperExtras.seleniumJava}${nextPageExtras.seleniumJava}}
`,
  seleniumPython: `from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select

from pages.base_page import BasePage, Locator


class StepsPage(BasePage):
    """The steps that test cases from qa-initializr use. They wait for each element, as BasePage does."""

    def select(self, locator: Locator, option: str) -> None:
        Select(self.find(locator)).select_by_visible_text(option)

    def check(self, locator: Locator) -> None:
        box = self.find(locator)
        if not box.is_selected():
            box.click()

    def press(self, locator: Locator, key: str) -> None:
        self.find(locator).send_keys(getattr(Keys, key))

    def has_text(self, locator: Locator, text: str) -> bool:
        return self.wait_for_text(locator, text)

    def is_visible(self, locator: Locator) -> bool:
        return self.find(locator).is_displayed()

    def url_contains(self, part: str) -> bool:
        return self.wait.until(EC.url_contains(part))
${helperExtras.seleniumPython}${nextPageExtras.seleniumPython}`,
  seleniumCsharp: `using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;

namespace QaTests.Pages;

/// <summary>The steps that test cases from qa-initializr use. They wait for each element, as BasePage does.</summary>
public class StepsPage(IWebDriver driver) : BasePage(driver)
{
    public void OpenPath(string path) => Open(path);

    public void ClickOn(By locator) => Click(locator);

    public void Fill(By locator, string text) => Type(locator, text);

    // The option is picked here, so the project does not need the Selenium.Support package.
    public void Select(By locator, string option)
    {
        foreach (var item in Find(locator).FindElements(By.TagName("option")))
        {
            if (item.Text.Trim() == option)
            {
                item.Click();
                return;
            }
        }
        throw new NoSuchElementException($"No option '{option}' in {locator}");
    }

    public void Check(By locator)
    {
        var box = Find(locator);
        if (!box.Selected)
            box.Click();
    }

    /// <summary>Presses a key by its name, such as Enter, Tab or ArrowDown.</summary>
    public void Press(By locator, string key) =>
        Find(locator).SendKeys(typeof(Keys).GetField(key)?.GetValue(null) as string ?? key);

    public bool HasText(By locator, string text) => WaitForText(locator, text);

    public bool IsVisible(By locator) => Find(locator).Displayed;

    public bool UrlContains(string part) => Wait.Until(d => d.Url.Contains(part));
${helperExtras.seleniumCsharp}${nextPageExtras.seleniumCsharp}}
`,
  seleniumTs: `import { Key, until, type Locator, type WebDriver } from 'selenium-webdriver';
import { Select } from 'selenium-webdriver/lib/select';
import { BasePage } from './BasePage';

/** The steps that test cases from qa-initializr use. They wait for each element, as BasePage does. */
export class StepsPage extends BasePage {
  constructor(driver: WebDriver) {
    super(driver);
  }

  async openPath(path: string) {
    await this.open(path);
  }

  async clickOn(locator: Locator) {
    await this.click(locator);
  }

  async fill(locator: Locator, text: string) {
    await this.type(locator, text);
  }

  async select(locator: Locator, option: string) {
    await new Select(await this.find(locator)).selectByVisibleText(option);
  }

  async check(locator: Locator) {
    const box = await this.find(locator);
    if (!(await box.isSelected()))
      await box.click();
  }

  /** Presses a key by its name, such as ENTER, TAB or ARROW_DOWN. */
  async press(locator: Locator, key: string) {
    await (await this.find(locator)).sendKeys((Key as unknown as Record<string, string>)[key] ?? key);
  }

  async hasText(locator: Locator, text: string): Promise<boolean> {
    return this.waitForText(locator, text);
  }

  async isVisible(locator: Locator): Promise<boolean> {
    return (await this.find(locator)).isDisplayed();
  }

  async urlContains(part: string): Promise<boolean> {
    return this.driver.wait(until.urlContains(part), this.timeout);
  }
${helperExtras.seleniumTs}${nextPageExtras.seleniumTs}}
`,
  seleniumJs: `const { Key, until } = require('selenium-webdriver');
const { Select } = require('selenium-webdriver/lib/select');
const { BasePage } = require('./BasePage');

/** The steps that test cases from qa-initializr use. They wait for each element, as BasePage does. */
class StepsPage extends BasePage {
  async openPath(path) {
    await this.open(path);
  }

  async clickOn(locator) {
    await this.click(locator);
  }

  async fill(locator, text) {
    await this.type(locator, text);
  }

  async select(locator, option) {
    await new Select(await this.find(locator)).selectByVisibleText(option);
  }

  async check(locator) {
    const box = await this.find(locator);
    if (!(await box.isSelected()))
      await box.click();
  }

  /** Presses a key by its name, such as ENTER, TAB or ARROW_DOWN. */
  async press(locator, key) {
    await (await this.find(locator)).sendKeys(Key[key] ?? key);
  }

  async hasText(locator, text) {
    return this.waitForText(locator, text);
  }

  async isVisible(locator) {
    return (await this.find(locator)).isDisplayed();
  }

  async urlContains(part) {
    return this.driver.wait(until.urlContains(part), this.timeout);
  }
${helperExtras.seleniumJs}${nextPageExtras.seleniumJs}}

module.exports = { StepsPage };
`,
  seleniumRuby: `require_relative 'base_page'

# The steps that test cases from qa-initializr use. They wait for each element, as BasePage does.
class StepsPage < BasePage
  def select(locator, option)
    Selenium::WebDriver::Support::Select.new(find(locator)).select_by(:text, option)
  end

  def check(locator)
    box = find(locator)
    box.click unless box.selected?
  end

  def press(locator, key)
    find(locator).send_keys(key)
  end

  def visible?(locator)
    find(locator).displayed?
  end

  def url_contains?(part)
    @wait.until { @driver.current_url.include?(part) }
  end
${helperExtras.seleniumRuby}${nextPageExtras.seleniumRuby}end
`,
};

/** Generic Gherkin steps for BDD projects. Targets use the same text as the step editor. */
function bddSteps(ts: boolean): string {
  const type = (t: string) => ts ? `: ${t}` : '';
  return `${ts ? `import { expect, type Page } from '@playwright/test';\nimport { Given, Then, When } from '../fixtures/pages';` : `const { expect } = require('@playwright/test');\nconst { Given, Then, When } = require('../fixtures/pages');`}

// Steps for test cases from qa-initializr. A target is text such as label:Username,
// role:button:Log in, text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
function locate(page${type('Page')}, target${type('string')}) {
  const match = /^(label|text|role|placeholder|testid|css|xpath):([\\s\\S]*)$/i.exec(target.trim());
  if (!match)
    return page.locator(target);
  const [, by, rest] = match;
  switch (by.toLowerCase()) {
    case 'label': return page.getByLabel(rest.trim());
    case 'text': return page.getByText(rest.trim());
    case 'placeholder': return page.getByPlaceholder(rest.trim());
    case 'testid': return page.getByTestId(rest.trim());
    case 'xpath': return page.locator(\`xpath=\${rest.trim()}\`);
    case 'role': {
      const [role, ...name] = rest.split(':');
      return page.getByRole(role.trim() as ${ts ? `Parameters<Page['getByRole']>[0]` : 'any'}, name.length ? { name: name.join(':').trim() } : {});
    }
    default: return page.locator(rest.trim());
  }
}
`.replace(' as any', '') + `
Given('I open {string}', async ({ page }, path${type('string')}) => {
  await page.goto(path);
});

When('I click {string}', async ({ page }, target${type('string')}) => {
  await locate(page, target).click();
});

When('I fill {string} with {string}', async ({ page }, target${type('string')}, text${type('string')}) => {
  await locate(page, target).fill(text);
});

When('I select {string} in {string}', async ({ page }, option${type('string')}, target${type('string')}) => {
  await locate(page, target).selectOption(option);
});

When('I tick {string}', async ({ page }, target${type('string')}) => {
  await locate(page, target).check();
});

When('I press {string}', async ({ page }, key${type('string')}) => {
  await page.keyboard.press(key);
});

When('I press {string} in {string}', async ({ page }, key${type('string')}, target${type('string')}) => {
  await locate(page, target).press(key);
});

Then('I see {string} in {string}', async ({ page }, text${type('string')}, target${type('string')}) => {
  await expect(locate(page, target)).toContainText(text);
});

Then('I see the text {string}', async ({ page }, text${type('string')}) => {
  await expect(page.locator('body')).toContainText(text);
});

Then('I see {string}', async ({ page }, target${type('string')}) => {
  await expect(locate(page, target)).toBeVisible();
});

${bddExtraSteps(ts).trimStart()}
Then('the URL contains {string}', async ({ page }, part${type('string')}) => {
  await expect(page).toHaveURL(new RegExp(part.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
});
`;
}

/** The newer steps of the BDD step file, also added to a step file made by an older version. */
function bddExtraSteps(ts: boolean): string {
  const type = (t: string) => ts ? `: ${t}` : '';
  const target = `async ({ page }, target${type('string')}) =>`;
  return `
When('I wait until {string} is gone', ${target} {
  await locate(page, target).waitFor({ state: 'hidden' });
});

When('I wait for the page to load', async ({ page }) => {
  await page.waitForLoadState('load');
});

When('I double-click {string}', ${target} {
  await locate(page, target).dblclick();
});

When('I right-click {string}', ${target} {
  await locate(page, target).click({ button: 'right' });
});

When('I hover over {string}', ${target} {
  await locate(page, target).hover();
});

When('I clear {string}', ${target} {
  await locate(page, target).clear();
});

When('I untick {string}', ${target} {
  await locate(page, target).uncheck();
});

When('I upload {string} to {string}', async ({ page }, file${type('string')}, target${type('string')}) => {
  await locate(page, target).setInputFiles(file);
});

When('I scroll to {string}', ${target} {
  await locate(page, target).scrollIntoViewIfNeeded();
});

Then('I do not see {string}', ${target} {
  await expect(locate(page, target)).toBeHidden();
});

Then('{string} has the value {string}', async ({ page }, target${type('string')}, value${type('string')}) => {
  await expect(locate(page, target)).toHaveValue(value);
});

Then('the title contains {string}', async ({ page }, part${type('string')}) => {
  await expect(page).toHaveTitle(new RegExp(part.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
});

Then('I see {int} elements matching {string}', async ({ page }, count${type('number')}, target${type('string')}) => {
  await expect(locate(page, target)).toHaveCount(count);
});

Then('{string} is enabled', ${target} {
  await expect(locate(page, target)).toBeEnabled();
});

Then('{string} is disabled', ${target} {
  await expect(locate(page, target)).toBeDisabled();
});

Then('{string} is ticked', ${target} {
  await expect(locate(page, target)).toBeChecked();
});

When('I drag {string} to {string}', async ({ page }, from${type('string')}, to${type('string')}) => {
  await locate(page, from).dragTo(locate(page, to));
});

When('I wait until {string} is visible', ${target} {
  await locate(page, target).waitFor({ state: 'visible' });
});

When('I wait until {string} is clickable', ${target} {
  await locate(page, target).waitFor();
  await expect(locate(page, target)).toBeEnabled({ timeout: 30_000 });
});

When('I wait for {string} in {string}', async ({ page }, text${type('string')}, target${type('string')}) => {
  await locate(page, target).filter({ hasText: text }).first().waitFor();
});

When('I wait for the text {string}', async ({ page }, text${type('string')}) => {
  await page.locator('body').filter({ hasText: text }).waitFor();
});

When('I wait for the URL to contain {string}', async ({ page }, part${type('string')}) => {
  await page.waitForURL(url => url.href.includes(part));
});

When('I wait for the title to contain {string}', async ({ page }, part${type('string')}) => {
  await expect.poll(() => page.title(), { timeout: 30_000 }).toContain(part);
});

// A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times.
When('I pause for {float} seconds', async ({ page }, seconds${type('number')}) => {
  await page.waitForTimeout(seconds * 1000);
});

When('I go back', async ({ page }) => {
  await page.goBack();
});

When('I go forward', async ({ page }) => {
  await page.goForward();
});

When('I reload the page', async ({ page }) => {
  await page.reload();
});

// Playwright handles an alert with a handler set before the step that opens it.
When('I accept the next alert', async ({ page }) => {
  page.once('dialog', dialog => dialog.accept());
});

When('I accept the next alert with {string}', async ({ page }, text${type('string')}) => {
  page.once('dialog', dialog => dialog.accept(text));
});

When('I dismiss the next alert', async ({ page }) => {
  page.once('dialog', dialog => dialog.dismiss());
});

When('I run the script {string}', async ({ page }, script${type('string')}) => {
  await page.evaluate(script);
});

When('I take a screenshot {string}', async ({ page }, name${type('string')}) => {
  await page.screenshot({ path: \`screenshots/\${name}\${/\\.(png|jpe?g)$/i.test(name) ? '' : '.png'}\` });
});
`;
}

/**
 * Adds methods to a helper file: before the closing brace of its class (a line with only "}"),
 * before its last "end" (Ruby), or at the end of the file. Null when there is no such place.
 */
function addToHelper(text: string, snippet: string, at: 'class-end' | 'ruby-end' | 'file-end'): string | null {
  if (at === 'file-end')
    return `${text.replace(/\s*$/, '\n')}${snippet}`;
  const close = [...text.matchAll(at === 'ruby-end' ? /^end[ \t]*$/gm : /^\}[ \t]*$/gm)].pop();
  if (!close)
    return null;
  return `${text.slice(0, close.index).replace(/\s*$/, '\n')}${snippet}${text.slice(close.index)}`;
}

function gherkinStep(step: TestStep, first: boolean): string {
  const t = step.target ? gherkin(step.target) : '';
  const v = gherkin(step.value ?? '');
  switch (step.action) {
    case 'open': return `${first ? 'Given' : 'And'} I open ${v}`;
    case 'click': return `When I click ${t}`;
    case 'fill': return `When I fill ${t} with ${v}`;
    case 'select': return `When I select ${v} in ${t}`;
    case 'check': return `When I tick ${t}`;
    case 'press': return step.target ? `When I press ${v} in ${t}` : `When I press ${v}`;
    case 'expectText': return step.target ? `Then I see ${v} in ${t}` : `Then I see the text ${v}`;
    case 'expectVisible': return `Then I see ${t}`;
    case 'expectUrl': return `Then the URL contains ${v}`;
    case 'waitGone': return `And I wait until ${t} is gone`;
    case 'waitLoad': return 'And I wait for the page to load';
    case 'doubleClick': return `When I double-click ${t}`;
    case 'rightClick': return `When I right-click ${t}`;
    case 'hover': return `When I hover over ${t}`;
    case 'clear': return `When I clear ${t}`;
    case 'uncheck': return `When I untick ${t}`;
    case 'upload': return `When I upload ${v} to ${t}`;
    case 'scrollTo': return `When I scroll to ${t}`;
    case 'expectHidden': return `Then I do not see ${t}`;
    case 'expectValue': return `Then ${t} has the value ${v}`;
    case 'expectTitle': return `Then the title contains ${v}`;
    case 'expectCount': return `Then I see ${Number(step.value)} elements matching ${t}`;
    case 'expectEnabled': return `Then ${t} is enabled`;
    case 'expectDisabled': return `Then ${t} is disabled`;
    case 'expectChecked': return `Then ${t} is ticked`;
    case 'dragTo': return `When I drag ${t} to ${v}`;
    case 'waitVisible': return `And I wait until ${t} is visible`;
    case 'waitClickable': return `And I wait until ${t} is clickable`;
    case 'waitText': return step.target ? `And I wait for ${v} in ${t}` : `And I wait for the text ${v}`;
    case 'waitUrl': return `And I wait for the URL to contain ${v}`;
    case 'waitTitle': return `And I wait for the title to contain ${v}`;
    case 'waitSeconds': return `And I pause for ${Number(step.value)} seconds`;
    case 'goBack': return 'When I go back';
    case 'goForward': return 'When I go forward';
    case 'reload': return 'When I reload the page';
    case 'acceptAlert': return step.value ? `When I accept the next alert with ${v}` : 'When I accept the next alert';
    case 'dismissAlert': return 'When I dismiss the next alert';
    case 'runScript': return `When I run the script ${v}`;
    case 'screenshot': return `And I take a screenshot ${v}`;
    case 'note': return `# TODO: ${comment(step.value ?? '')}`;
    // Feature files have no If or loops; tableSteps turns those into steps and notes first.
    default: return `# ${comment(describeStep(step))}`;
  }
}

// ---------- Keyword-driven: CSV rows and the object repository ----------

const keywordOf: Partial<Record<StepAction, string>> = {
  open: 'open', click: 'click', fill: 'type', select: 'select', check: 'check', press: 'press',
  expectText: 'verifyContains', expectVisible: 'verifyVisible', expectUrl: 'verifyUrl',
  waitGone: 'waitUntilGone', waitLoad: 'waitForPageLoad',
  doubleClick: 'doubleClick', rightClick: 'rightClick', hover: 'hover', clear: 'clear', uncheck: 'uncheck', upload: 'upload', scrollTo: 'scrollTo',
  expectHidden: 'verifyHidden', expectValue: 'verifyValue', expectTitle: 'verifyTitle', expectCount: 'verifyCount',
  expectEnabled: 'verifyEnabled', expectDisabled: 'verifyDisabled', expectChecked: 'verifyChecked',
  dragTo: 'dragTo', waitVisible: 'waitUntilVisible', waitClickable: 'waitUntilClickable', waitText: 'waitForText', waitUrl: 'waitForUrl',
  waitTitle: 'waitForTitle', waitSeconds: 'pause', goBack: 'goBack', goForward: 'goForward', reload: 'reload',
  acceptAlert: 'acceptAlert', dismissAlert: 'dismissAlert', runScript: 'runScript', screenshot: 'screenshot',
};

/** Rows of a table go one after another, so the most rows that a Repeat or For each is written out to. */
const maxTableSteps = 300;

/**
 * The steps of a test case for a table (keyword-driven rows, BDD feature files), which have
 * no If or loops: a Repeat or For each is written out once for each time, with its ${i} or
 * ${item} filled in, and If, Else and Save text become notes, which still need code.
 */
export function tableSteps(input: TestStep[]): TestStep[] {
  // The tables are for Playwright, which handles an alert before the step that opens it.
  const steps = dialogsFirst(expandCalls(input));
  const out: TestStep[] = [];
  const blockEnd = (from: number) => {
    let depth = 0;
    for (let k = from; k < steps.length; k++) {
      if (opensBlock(steps[k].action))
        depth++;
      else if (steps[k].action === 'end' && --depth === 0)
        return k;
    }
    return steps.length;
  };
  const fill = (step: TestStep, values: Map<string, string>): TestStep => {
    if (!step.value || !values.size)
      return step;
    return { ...step, value: step.value.replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g, (all, name: string) => values.get(name) ?? all) };
  };
  const walk = (from: number, to: number, values: Map<string, string>, depths: { i: number, item: number }) => {
    for (let k = from; k < to; k++) {
      const step = steps[k];
      if (step.action === 'repeat' || step.action === 'forEach') {
        const end = blockEnd(k);
        const index = step.action === 'repeat';
        const times = index ? Array.from({ length: Number(step.value) || 0 }, (_, n) => String(n + 1)) : listItems(step.value ?? '');
        const level = (index ? depths.i : depths.item) + 1;
        const name = `${index ? 'i' : 'item'}${level === 1 ? '' : level}`;
        for (const value of times) {
          if (out.length >= maxTableSteps) {
            out.push({ action: 'note', value: `${describeStep(step)}: the rest is too long to write out, so it still needs code.` });
            return;
          }
          walk(k + 1, end, new Map([...values, [name, value]]), index ? { ...depths, i: level } : { ...depths, item: level });
        }
        k = end;
      } else if (opensBlock(step.action)) {
        out.push({ action: 'note', value: `${describeStep(fill(step, values))}: tables have no If or While, so this needs code. Until End, the steps run only then.` });
      } else if (['switchFrame', 'switchPage', 'switchTab', 'switchFirstTab'].includes(step.action)) {
        out.push({ action: 'note', value: `${describeStep(step)}: the steps of a table all look at one page, so this needs code.` });
      } else if (step.action === 'else') {
        out.push({ action: 'note', value: 'Else: the steps until End run only when the If above is not true.' });
      } else if (step.action === 'end') {
        out.push({ action: 'note', value: 'End of the If above.' });
      } else if (step.action === 'store') {
        out.push({ action: 'note', value: `${describeStep(step)}, to use as \${${step.value}} later. Tables cannot save text, so this needs code.` });
      } else {
        out.push(fill(step, values));
      }
    }
  };
  walk(0, steps.length, new Map(), { i: 0, item: 0 });
  return out;
}

/**
 * Tables have no methods: a Call method step becomes the method's steps, with its inputs
 * filled in.
 */
export function expandCalls(steps: TestStep[]): TestStep[] {
  return steps.flatMap(step => {
    if (step.action !== 'callMethod')
      return [step];
    const method = library.methods.get(step.target ?? '');
    if (!method)
      return [{ action: 'note', value: `${describeStep(step)}: there is no method with this name.` } as TestStep];
    const args = methodArgs(step.value);
    const values = new Map((method.params ?? []).map((p, i) => [p, args[i] ?? '']));
    const fill = (text: string | undefined) => text?.replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g, (all, name: string) => values.get(name) ?? all);
    return method.steps.map(s => {
      const copy: TestStep = { ...s };
      if (s.value !== undefined)
        copy.value = fill(s.value);
      if (s.target !== undefined && !isElement(s.target))
        copy.target = fill(s.target);
      return copy;
    });
  });
}

/** The keywords that generated rows can use, as the keyword-driven template defines them. */
export const generatedKeywords = ['open', 'type', 'click', 'select', 'check', 'press', 'verifyText', 'verifyContains', 'verifyVisible', 'verifyUrl', 'waitUntilGone', 'waitForPageLoad',
  'doubleClick', 'rightClick', 'hover', 'clear', 'uncheck', 'upload', 'scrollTo',
  'verifyHidden', 'verifyValue', 'verifyTitle', 'verifyCount', 'verifyEnabled', 'verifyDisabled', 'verifyChecked',
  'dragTo', 'waitUntilVisible', 'waitUntilClickable', 'waitForText', 'waitForUrl', 'waitForTitle', 'pause', 'goBack', 'goForward', 'reload',
  'acceptAlert', 'dismissAlert', 'runScript', 'screenshot'];

function elementDef(text: string): Record<string, string> {
  const t = parseTarget(text);
  switch (t.by) {
    case 'label': return { label: t.value };
    case 'text': return { text: t.value };
    case 'testid': return { testId: t.value };
    case 'role': return t.value ? { role: t.role!, name: t.value } : { role: t.role! };
    case 'placeholder': return { css: `[placeholder=${cssString(t.value)}]` };
    case 'xpath': return { css: `xpath=${t.value}` };
    default: return { css: t.value };
  }
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) || /^[=+\-@]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// ---------- Files for a project ----------

export interface GeneratedTests {
  files: PlannedFile[];
  /** Things the user should know, such as a keyword that an older project does not have yet. */
  notes: string[];
}

/**
 * The test files for test cases, in the project's language, framework and design pattern.
 * `existing` reads a file that is already in the project (or in the plan), so that shared
 * files are merged or kept, and new file names do not clash.
 */
export function testCaseFiles(config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null, own = false): GeneratedTests {
  const testCases = expandData(cases);
  return withLibrary(config.elements, config.methods, () => {
    const result = testCaseFilesWith(config, combo, testCases, existing, own);
    if (!testCases.length)
      return result;
    const taken = new Set(result.files.map(f => f.path.toLowerCase()));
    for (const file of libraryFiles(config)) {
      if (taken.has(file.path.toLowerCase()))
        continue;
      const current = existing(file.path);
      if (current !== null && current !== file.content)
        result.notes.push(`${file.path} is written again, with the named elements and methods on the page. Elements and methods that are no longer there are gone from it.`);
      result.files.push(file);
    }
    return result;
  });
}

/** The imports of Elements and Methods for a JavaScript or TypeScript test, when it uses them. */
function nodeLibraryImports(ts: boolean, steps: TestStep[]): string {
  const use = libraryUse(steps);
  return (use.elements ? (ts ? `\nimport { elements } from '../pages/Elements';` : `\nconst { elements } = require('../pages/Elements');`) : '')
    + (use.methods ? (ts ? `\nimport * as methods from '../pages/Methods';` : `\nconst methods = require('../pages/Methods');`) : '');
}

/** The Python import of elements and methods, when a test uses them. */
function pyLibraryImport(steps: TestStep[]): string {
  const use = libraryUse(steps);
  const names = [...(use.elements ? ['elements'] : []), ...(use.methods ? ['methods'] : [])];
  return names.length ? `from pages import ${names.join(', ')}\n` : '';
}

/** Which named elements and methods the steps of a test case use. */
function libraryUse(steps: TestStep[]): { elements: boolean, methods: boolean } {
  return {
    elements: steps.some(s => isElement(s.target) || (s.action === 'dragTo' && isElement(s.value))),
    methods: steps.some(s => s.action === 'callMethod'),
  };
}

/** A step with the targets of named elements written out, for feature files, whose step definitions read the target text. */
function resolvedStep(step: TestStep): TestStep {
  const copy = { ...step };
  if (isElement(step.target))
    copy.target = elementOf(step.target)!.target;
  if (step.action === 'dragTo' && isElement(step.value))
    copy.value = elementOf(step.value)!.target;
  return copy;
}

const elementsNote = 'The named elements of the test cases. Change a locator here, and every step that uses it follows.';
const methodsNote = 'Steps with a name, that test cases call. Change them here, and every test that calls them follows.';

/**
 * The files of the named elements and the methods: Elements with a locator for each, and
 * Methods with a method for each, in the project's language. Tables (keyword-driven, BDD)
 * have none: their rows use the names, and methods are written out.
 */
function libraryFiles(config: ProjectConfig): PlannedFile[] {
  const node = config.language === 'typescript' || config.language === 'javascript';
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  if (config.pattern === 'bdd' || config.pattern === 'keyword-driven')
    return [];
  const elements = [...library.elements.values()];
  const methods = [...library.methods.values()];
  const files: PlannedFile[] = [];
  const add = (path: string, lines: string[]) => files.push({ path, content: lines.join('\n') + '\n' });
  const about = (e: NamedElement) => comment(`${e.name}: ${e.target}`);
  /** The elements without a page, then a block for each page with its elements, one step further in. */
  const pageWise = (entry: (e: NamedElement, indent: string) => string, block: (page: string, inner: string[], indent: string) => string, indent: string, step: string) => {
    const pages = new Map<string, NamedElement[]>();
    for (const e of elements) {
      if (e.page)
        pages.set(e.page, [...(pages.get(e.page) ?? []), e]);
    }
    return [...elements.filter(e => !e.page).map(e => entry(e, indent)), ...[...pages].map(([page, list]) => block(page, list.map(e => entry(e, indent + step)), indent))];
  };
  /** A JavaScript object: name: locator, and a nested object for each page. */
  const jsObject = (value: (e: NamedElement) => string) => pageWise(
    (e, i) => `${i}/** ${about(e)} */\n${i}${camelOf(e.name)}: ${value(e)},`,
    (page, inner, i) => `${i}/** ${comment(page)} */\n${i}${camelOf(page)}: {\n${inner.join('\n')}\n${i}},`, '  ', '  ');
  /** A Java class: a nested class for each page. */
  const javaClasses = (member: (e: NamedElement, indent: string) => string) => pageWise(
    (e, i) => `\n${i}/** ${about(e)} */\n${member(e, i)}`,
    (page, inner, i) => `\n${i}/** ${comment(page)} */\n${i}public static final class ${pascalOf(page)} {\n${i}  private ${pascalOf(page)}() {\n${i}  }\n${inner.join('\n')}\n${i}}`, '  ', '  ');
  /** A C# class: a nested class for each page. */
  const csClasses = (member: (e: NamedElement) => string) => pageWise(
    (e, i) => `${i}// ${about(e)}\n${i}${member(e)}`,
    (page, inner, i) => `${i}// ${comment(page)}\n${i}public static class ${pascalOf(page)}\n${i}{\n${inner.join('\n\n')}\n${i}}`, '    ', '    ').join('\n\n');
  /** The steps of a method, indented, with "pass" for Python when they are only comments. */
  const body = (method: TestMethod, writer: StepWriter, indent: string) => {
    const code = writeSteps(method.steps, writer, indent, method.params ?? []);
    if (writer.lang === 'py' && !/^\s*[^#\s]/m.test(code))
      return `${code}\n${indent}pass`;
    return code;
  };
  const params = (lang: Lang, first: string, m: TestMethod) => [first, ...(m.params ?? []).map(p => ({ js: ts ? `${p}: string` : p, py: `${p}: str`, java: `String ${p}`, cs: `string ${p}`, rb: p })[lang])].join(', ');

  if (config.framework === 'playwright') {
    const pw = (lang: 'js' | 'py' | 'java' | 'cs', m: TestMethod, page: string, indent: string) => {
      const steps = dialogsFirst(m.steps);
      const roots = pwRoots(steps, lang, page);
      const step = (st: TestStep, scope: Scope, k: number) => {
        switch (lang) {
          case 'js': return commented(st, pwJsStep(st, scope, page, roots[k]), '//') + dialogWait('js', st);
          case 'py': return commented(st, pwPyStep(st, scope, roots[k]), '#') + dialogWait('py', st);
          case 'java': return commented(st, pwJavaStep(st, scope, roots[k]), '//') + dialogWait('java', st);
          case 'cs': return commented(st, pwCsStep(st, scope, roots[k], k), '//') + dialogWait('cs', st);
        }
      };
      return body({ ...m, steps }, { lang, condition: pwCondition(lang, page, roots), nextPage: pwNextPage(lang, page, roots), step }, indent);
    };
    if (node) {
      if (elements.length) {
        const entries = jsObject(e => `${ts ? '(page: Page)' : 'page'} => ${pwLocator('js', 'page', e.target)}`);
        add(`pages/Elements.${ext}`, ts
          ? [`import type { Page } from '@playwright/test';`, '', `/** ${elementsNote} */`, 'export const elements = {', ...entries, '};']
          : [`/** ${elementsNote} */`, 'const elements = {', ...entries, '};', '', 'module.exports = { elements };']);
      }
      if (methods.length) {
        const fns = methods.map(m => `\n/** ${comment(m.name)} */\n${ts ? 'export ' : ''}async function ${camelOf(m.name)}(${params('js', ts ? 'page: Page' : 'page', m)})${ts ? ': Promise<void>' : ''} {\n${pw('js', m, 'page', '  ')}\n}`);
        add(`pages/Methods.${ext}`, ts
          ? [`import { expect, type Page } from '@playwright/test';`, ...(elements.length ? [`import { elements } from './Elements';`] : []), '', `// ${methodsNote}`, ...fns]
          : [`const { expect } = require('@playwright/test');`, ...(elements.length ? [`const { elements } = require('./Elements');`] : []), '', `// ${methodsNote}`, ...fns, '', `module.exports = { ${methods.map(m => camelOf(m.name)).join(', ')} };`]);
      }
    } else if (config.language === 'python') {
      if (elements.length)
        add('pages/elements.py', [`"""${elementsNote}"""`, 'from playwright.sync_api import Locator, Page',
          ...pageWise(
            (e, i) => `${i ? '' : '\n'}\n${i}# ${about(e)}\n${i ? `${i}@staticmethod\n` : ''}${i}def ${snakeOf(e.name)}(page: Page) -> Locator:\n${i}    return ${pwLocator('py', 'page', e.target)}`,
            (page, inner) => `\n\nclass ${pascalOf(page)}:\n    \"\"\"${comment(page)}\"\"\"\n${inner.join('\n')}`, '', '    ')]);
      if (methods.length)
        add('pages/methods.py', [`"""${methodsNote}"""`, 'import re  # noqa: F401', '', 'from playwright.sync_api import Page, expect  # noqa: F401',
          ...(elements.length ? ['', 'from pages import elements  # noqa: F401'] : []),
          ...methods.map(m => `\n\n# ${comment(m.name)}\ndef ${snakeOf(m.name)}(${params('py', 'page: Page', m)}) -> None:\n${pw('py', m, 'page', '    ')}`)]);
    } else if (config.language === 'java') {
      if (elements.length)
        add('src/test/java/com/example/pages/Elements.java', ['package com.example.pages;', '', 'import com.microsoft.playwright.Locator;', 'import com.microsoft.playwright.Page;', 'import com.microsoft.playwright.options.AriaRole;', '',
          `/** ${elementsNote} */`, 'public final class Elements {', '  private Elements() {', '  }',
          ...javaClasses((e, i) => `${i}public static Locator ${camelOf(e.name)}(Page page) {\n${i}  return ${pwLocator('java', 'page', e.target)};\n${i}}`), '}']);
      if (methods.length)
        add('src/test/java/com/example/pages/Methods.java', ['package com.example.pages;', '', 'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;', '',
          'import com.microsoft.playwright.*;', 'import com.microsoft.playwright.options.*;', 'import java.util.regex.Pattern;', '',
          `/** ${methodsNote} */`, 'public final class Methods {', '  private Methods() {', '  }',
          ...methods.map(m => `\n  /** ${comment(m.name)} */\n  public static void ${camelOf(m.name)}(${params('java', 'Page page', m)}) {\n${pw('java', m, 'page', '    ')}\n  }`), '}']);
    } else {
      if (elements.length)
        add('Pages/Elements.cs', ['using Microsoft.Playwright;', '', 'namespace QaTests.Pages;', '', `// ${elementsNote}`, 'public static class Elements', '{',
          csClasses(e => `public static ILocator ${pascalOf(e.name)}(IPage page) => ${pwLocator('cs', 'page', e.target)};`), '}']);
      if (methods.length)
        add('Pages/Methods.cs', ['using System.Text.RegularExpressions;', 'using Microsoft.Playwright;', 'using static Microsoft.Playwright.Assertions;', '', 'namespace QaTests.Pages;', '',
          `// ${methodsNote}`, 'public static class Methods', '{',
          methods.map(m => `    // ${comment(m.name)}\n    public static async Task ${pascalOf(m.name)}Async(${params('cs', 'IPage _page', m)})\n    {\n${pw('cs', m, '_page', '        ')}\n    }`).join('\n\n'), '}']);
    }
    return files;
  }

  // Selenium: elements are locators (By), and methods get the StepsPage.
  const se = (lang: SeLang, m: TestMethod, indent: string) =>
    body(m, { lang, condition: seCondition(lang), nextPage: seNextPage(lang), step: (st, scope) => commented(st, seStep(lang, st, scope), lang === 'py' || lang === 'rb' ? '#' : '//') }, indent);
  if (config.language === 'java') {
    if (elements.length)
      add('src/test/java/com/example/pages/Elements.java', ['package com.example.pages;', '', 'import org.openqa.selenium.By;', '', `/** ${elementsNote} */`, 'public final class Elements {', '  private Elements() {', '  }',
        ...javaClasses((e, i) => `${i}public static final By ${snakeOf(e.name).toUpperCase()} = ${seBy('java', e.target)};`), '}']);
    if (methods.length)
      add('src/test/java/com/example/pages/Methods.java', ['package com.example.pages;', '', 'import static org.junit.jupiter.api.Assertions.assertTrue;', '', 'import org.openqa.selenium.By;', '',
        `/** ${methodsNote} */`, 'public final class Methods {', '  private Methods() {', '  }',
        ...methods.map(m => `\n  /** ${comment(m.name)} */\n  public static void ${camelOf(m.name)}(${params('java', 'StepsPage steps', m)}) {\n${se('java', m, '    ')}\n  }`), '}']);
  } else if (config.language === 'python') {
    if (elements.length)
      add('pages/elements.py', [`"""${elementsNote}"""`, 'from selenium.webdriver.common.by import By', ...pageWise(
        (e, i) => `\n${i}# ${about(e)}\n${i}${snakeOf(e.name).toUpperCase()} = ${seBy('py', e.target)}`,
        (page, inner) => `\n\nclass ${pascalOf(page)}:\n    \"\"\"${comment(page)}\"\"\"\n${inner.join('\n')}`, '', '    ')]);
    if (methods.length)
      add('pages/methods.py', [`"""${methodsNote}"""`, 'from selenium.webdriver.common.by import By  # noqa: F401', '',
        ...(elements.length ? ['from pages import elements  # noqa: F401'] : []), 'from pages.steps_page import StepsPage',
        ...methods.map(m => `\n\n# ${comment(m.name)}\ndef ${snakeOf(m.name)}(${params('py', 'steps: StepsPage', m)}) -> None:\n${se('py', m, '    ')}`)]);
  } else if (config.language === 'csharp') {
    if (elements.length)
      add('Pages/Elements.cs', ['using OpenQA.Selenium;', '', 'namespace QaTests.Pages;', '', `// ${elementsNote}`, 'public static class Elements', '{',
        csClasses(e => `public static readonly By ${pascalOf(e.name)} = ${seBy('cs', e.target)};`), '}']);
    if (methods.length)
      add('Pages/Methods.cs', ['using NUnit.Framework;', 'using OpenQA.Selenium;', '', 'namespace QaTests.Pages;', '', `// ${methodsNote}`, 'public static class Methods', '{',
        methods.map(m => `    // ${comment(m.name)}\n    public static void ${pascalOf(m.name)}(${params('cs', 'StepsPage steps', m)})\n    {\n${se('cs', m, '        ')}\n    }`).join('\n\n'), '}']);
  } else if (node) {
    if (elements.length) {
      const entries = jsObject(e => seBy('js', e.target));
      add(`pages/Elements.${ext}`, ts
        ? [`import { By } from 'selenium-webdriver';`, '', `/** ${elementsNote} */`, 'export const elements = {', ...entries, '};']
        : [`const { By } = require('selenium-webdriver');`, '', `/** ${elementsNote} */`, 'const elements = {', ...entries, '};', '', 'module.exports = { elements };']);
    }
    if (methods.length) {
      const fns = methods.map(m => `\n/** ${comment(m.name)} */\n${ts ? 'export ' : ''}async function ${camelOf(m.name)}(${params('js', ts ? 'steps: StepsPage' : 'steps', m)})${ts ? ': Promise<void>' : ''} {\n${se('js', m, '  ')}\n}`);
      add(`pages/Methods.${ext}`, ts
        ? [`import assert from 'node:assert/strict';`, `import { By } from 'selenium-webdriver';`, `import type { StepsPage } from './StepsPage';`, ...(elements.length ? [`import { elements } from './Elements';`] : []), '', `// ${methodsNote}`, ...fns]
        : [`const assert = require('node:assert/strict');`, `const { By } = require('selenium-webdriver');`, ...(elements.length ? [`const { elements } = require('./Elements');`] : []), '', `// ${methodsNote}`, ...fns, '', `module.exports = { ${methods.map(m => camelOf(m.name)).join(', ')} };`]);
    }
  } else {
    if (elements.length)
      add('pages/elements.rb', [`# ${elementsNote}`, 'module Elements', ...pageWise(
        (e, i) => `${i}# ${about(e)}\n${i}${snakeOf(e.name).toUpperCase()} = ${seBy('rb', e.target)}.freeze`,
        (page, inner, i) => `${i}# ${comment(page)}\n${i}module ${pascalOf(page)}\n${inner.join('\n')}\n${i}end`, '  ', '  '), 'end']);
    if (methods.length)
      add('pages/methods.rb', [`require 'rspec/expectations'`, ...(elements.length ? [`require_relative 'elements'`] : []), '', `# ${methodsNote}`, 'module Methods', '  extend RSpec::Matchers',
        ...methods.map(m => `\n  # ${comment(m.name)}\n  def self.${snakeOf(m.name)}(${params('rb', 'steps', m)})\n${se('rb', m, '    ')}\n  end`), 'end']);
  }
  return files;
}

function testCaseFilesWith(config: ProjectConfig, combo: Combo, testCases: TestCase[], existing: (path: string) => string | null, own = false): GeneratedTests {
  const files: PlannedFile[] = [];
  const notes: string[] = [];
  if (!testCases.length)
    return { files, notes };
  const taken = new Set<string>();
  /** A file name that is not in the project yet: login.spec.ts, login-2.spec.ts, ... */
  const free = (make: (suffix: string) => string) => {
    for (let n = 1; ; n++) {
      const path = make(n === 1 ? '' : `${n}`);
      if (!taken.has(path.toLowerCase()) && existing(path) === null) {
        taken.add(path.toLowerCase());
        return path;
      }
    }
  };
  // With a saved login, tests in Java and C# open and close the browser in another way.
  const session = own ? null : sessionFileOf(config);
  const savedLogin = session !== null && existing(session) !== null;
  const add = (path: string, content: string) =>
    files.push({ path, content: fitFolder(config.language, path, savedLogin ? contextFromSession(config.language, content) : content) });
  /** The folder of a test case, as code files and as tables and feature files write it. */
  const folderOf = (testCase: TestCase) => folderFor(config.language, testCase.folder);
  /** Steps that a helper file from an older version may not have: waits, newer actions and checks, If, Save text. */
  const usesWaits = testCases.some(c => c.steps.some(s => !['open', 'click', 'fill', 'select', 'check', 'press', 'expectText', 'expectVisible', 'expectUrl', 'note', 'else', 'end', 'repeat', 'forEach'].includes(s.action)));
  /**
   * A shared helper file: added once. When the project has it from an older version without the
   * newer steps, and the new test cases use them, they are added to it.
   */
  const helper = (path: string, content: string, waits?: { has: RegExp, snippet: string, nextPage?: string, at: 'class-end' | 'ruby-end' | 'file-end' }) => {
    if (taken.has(path.toLowerCase()))
      return;
    const current = existing(path);
    if (current === null) {
      taken.add(path.toLowerCase());
      add(path, content);
      return;
    }
    if (!waits)
      return;
    const snippet = (usesWaits && !waits.has.test(current) ? waits.snippet : '')
      + (waits.nextPage && testCases.some(c => c.steps.some(step => step.action === 'eachPage')) && !/go_?to_?next_?page/i.test(current) ? waits.nextPage : '');
    if (!snippet)
      return;
    const merged = addToHelper(current, snippet, waits.at);
    taken.add(path.toLowerCase());
    if (merged === null)
      notes.push(`${path} is from an older version and does not have the newer steps. Add them by hand:\n${snippet.trim()}`);
    else
      add(path, merged);
  };
  const node = config.language === 'typescript' || config.language === 'javascript';
  // Tables (keyword-driven rows, BDD feature files) turn If and Save text into notes too.
  const table = config.pattern === 'bdd' || config.pattern === 'keyword-driven';
  const skipped = testCases.filter(c => table ? tableSteps(c.steps).some(s => s.action === 'note') : hasNotes(c)).length;
  if (skipped)
    notes.push(`${skipped === 1 ? 'One test case has' : `${skipped} test cases have`} notes that still need code, so ${skipped === 1 ? 'it is' : 'they are'} marked to skip until you replace the notes with steps.`);

  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';

  if (config.language === 'python') {
    // pytest knows its markers from pytest.ini.
    const tags = [...new Set(testCases.flatMap(tagsOf))];
    const ini = own ? null : existing('pytest.ini');
    const registered = ini === null || !tags.length ? null : registerMarkers(ini, tags);
    if (registered !== null)
      add('pytest.ini', registered);
    else if (own && tags.length)
      notes.push(markersNote(tags));
    // Tests with the same file name in two folders need these folders to be packages.
    if (!own && !table) {
      for (const folder of new Set(testCases.map(folderOf).filter(Boolean))) {
        folder.split('/').reduce((dir, name) => {
          helper(`${dir}/__init__.py`, '');
          return `${dir}/${name}`;
        }, 'tests');
        helper(`tests/${folder}/__init__.py`, '');
      }
    }
  }

  if (config.pattern === 'keyword-driven') {
    // The code that reads the tables knows folders and tags since version 0.7.
    const suites = /\btags\b/.test(existing(tableReader(config)) ?? '');
    if (!suites && testCases.some(c => c.folder || c.tags?.length))
      notes.push(`${tableReader(config)} is from an older version, which does not read folders and tags. The tables are in test-cases/ itself, without their tags. New projects have the newer file.`);
    const repoPath = 'object-repository/locators.json';
    // The code that finds the elements reads all files in object-repository/ since version 0.7. Then each
    // table has its own file there, so that two people who add tables do not change the same file.
    const ownFiles = /all JSON files/.test(existing(elementReader(config)) ?? '');
    let repository: Record<string, unknown> = {};
    try {
      repository = JSON.parse(existing(repoPath) ?? '{}');
    } catch {
      notes.push(`${repoPath} is not valid JSON, so the new locators are in a new file instead. Copy them into it.`);
    }
    const added: Record<string, unknown> = {};
    for (const testCase of testCases) {
      const slug = slugOf(testCase.title);
      const stem = (n: string) => inFolder('', suites ? testCase.folder ?? '' : '', `${slug}${n ? `-${n}` : ''}`);
      const locatorsOf = (tablePath: string) => tablePath.replace(/^test-cases\//, 'object-repository/').replace(/\.csv$/, '.json');
      // "Locators" has another name than the shared file, and a table never takes the elements of another one.
      let tablePath = free(n => `test-cases/${stem(n)}.csv`);
      while (ownFiles && (locatorsOf(tablePath) === repoPath || existing(locatorsOf(tablePath)) !== null))
        tablePath = free(n => `test-cases/${stem(n)}.csv`);
      const locators: Record<string, unknown> = {};
      const mine = ownFiles ? locators : added;
      const prefix = ownFiles ? tablePath.slice('test-cases/'.length, -'.csv'.length) : slug;
      const names = new Map<string, string>();
      const rows = ['keyword,target,value,description', ...(suites && testCase.tags?.length ? [`tags,,${testCase.tags.join(' ')},`] : [])];
      /** The name of an element in the object repository, added the first time it is used. */
      const nameOf = (target: string) => {
        let name = names.get(target) ?? '';
        if (!name) {
          // A named element keeps its name, shared by all test cases.
          if (isElement(target)) {
            name = elementCode('pw-js', elementOf(target)!);
            names.set(target, name);
            added[name] = elementDef(target);
            return name;
          }
          const base = `${prefix}.${camelOf(parseTarget(target).value || parseTarget(target).role || 'element')}`;
          name = base;
          for (let n = 2; name in repository || name in mine; n++)
            name = `${base}${n}`;
          names.set(target, name);
          mine[name] = elementDef(target);
        }
        return name;
      };
      tableSteps(testCase.steps).forEach(step => {
        let targetName = step.target ? nameOf(step.target) : '';
        if (step.action === 'note') {
          rows.push(['note', '', '', `TODO: ${step.value}`].map(csvCell).join(','));
          return;
        }
        const keyword = step.action === 'expectText' && !step.target ? 'verifyContains' : keywordOf[step.action]!;
        if (step.action === 'dragTo') {
          rows.push([keyword, targetName, nameOf(step.value ?? ''), describeStep(step)].map(csvCell).join(','));
          return;
        }
        if ((step.action === 'expectText' || step.action === 'waitText') && !step.target) {
          const bodyName = `${prefix}.page`;
          mine[bodyName] = { css: 'body' };
          targetName = bodyName;
        }
        rows.push([keyword, targetName, step.value ?? '', describeStep(step)].map(csvCell).join(','));
      });
      add(tablePath, rows.join('\n') + '\n');
      if (Object.keys(locators).length)
        add(locatorsOf(tablePath), JSON.stringify(locators, null, 2) + '\n');
    }
    if (!ownFiles || Object.keys(added).length)
      add(repoPath, JSON.stringify({ ...repository, ...added }, null, 2) + '\n');
    const actionsPath = keywordsFile(config);
    const actions = existing(actionsPath);
    if (actions !== null) {
      const used = new Set(testCases.flatMap(c => tableSteps(c.steps).map(s => s.action === 'expectText' ? 'verifyContains' : keywordOf[s.action])).filter(Boolean) as string[]);
      // A keyword is a key (open:), a quoted name ("open") or a case of a switch.
      const missing = [...used].filter(k => !new RegExp(`\\b${k}\\s*:|(["'])${k}\\1`).test(actions));
      if (missing.length)
        notes.push(`${actionsPath} does not have these keywords yet: ${missing.join(', ')}. Add them there, or the rows that use them fail.`);
    }
    if (testCases.some(c => tableSteps(c.steps).some(s => s.action === 'note')))
      notes.push('Rows with the keyword "note" are steps that still need a keyword. Replace them before you run the tests.');
    return { files, notes };
  }

  if (config.pattern === 'bdd') {
    // Playwright Test in TypeScript and JavaScript gets its common steps with the first test case;
  // the other languages have them from the start.
  if (config.framework === 'playwright' && node)
    helper(`steps/common.steps.${ext}`, bddSteps(ts), { has: /I take a screenshot \{string\}/, snippet: bddExtraSteps(ts), at: 'file-end' });
    for (const testCase of testCases) {
      const steps = tableSteps(testCase.steps).map(resolvedStep);
      const lines = [`Feature: ${comment(testCase.title)}`, '', ...(steps.some(s => s.action === 'note') ? ['  # Some steps are notes that still need a step definition.', '  @fixme'] : []), ...(atTags(testCase) ? [`  ${atTags(testCase)}`] : []), `  Scenario: ${comment(testCase.title)}`];
      let first = true;
      let previous = '';
      for (const step of steps) {
        let line = gherkinStep(step, first);
        // Given ... When ... And ... Then ... And ...
        const keyword = /^(Given|When|Then|And)\b/.exec(line)?.[1] ?? '';
        if (keyword && keyword === previous)
          line = line.replace(keyword, 'And');
        else if (keyword && keyword !== 'And')
          previous = keyword;
        lines.push(`    ${line}`);
        if (step.action !== 'note')
          first = false;
      }
      add(free(n => inFolder('features', testCase.folder ?? '', `${slugOf(testCase.title)}${n ? `-${n}` : ''}.feature`)), lines.join('\n') + '\n');
    }
    return { files, notes };
  }

  /** The file of a Python test. In a project of its own the folders may not be packages, so the name has the folder too. */
  const pythonTest = (testCase: TestCase, name: string, n: string) =>
    inFolder('tests', folderOf(testCase), `test_${own && testCase.folder ? `${folderOf(testCase).replace(/\//g, '_')}_` : ''}${name}${n ? `_${n}` : ''}.py`);

  if (config.pattern === 'data-driven')
    return dataDrivenFiles(config, combo, testCases, existing, free, add, { files, notes });

  if (config.framework === 'playwright' && node) {
    // Page objects, hybrid: one spec file per test case, with a test.step for each step.
    for (const testCase of testCases) {
      const steps = dialogsFirst(testCase.steps);
      const roots = pwRoots(steps, 'js', 'page');
      const body = writeSteps(steps, {
        lang: 'js',
        condition: pwCondition('js', 'page', roots), nextPage: pwNextPage('js', 'page', roots),
        // A step inside a loop has the loop's value in its name: Fill in ... with "red".
        // An alert handler stays out of test.step, for the step that opens the alert to wait for it.
        step: (step, scope, k) => step.action === 'note' || dialogIds.has(step)
          ? pwJsStep(step, scope)
          : inTestStep(textExpr('js', describeStep(step), scope), pwJsStep(step, scope, 'page', roots[k])) + dialogWait('js', step),
      }, '  ');
      const imports = (ts ? `import { test, expect } from '@playwright/test';` : `const { test, expect } = require('@playwright/test');`) + nodeLibraryImports(ts, testCase.steps);
      add(free(n => inFolder('tests', folderOf(testCase), `${slugOf(testCase.title)}${n ? `-${n}` : ''}.spec.${ext}`)), `${imports}

test(${js(testCase.title)},${pwTags(testCase)} async ({ page }) => {${hasNotes(testCase) ? `\n  test.fixme(true, ${js(needsCodeReason)});` : ''}
${body}
});
`);
    }
    return { files, notes };
  }

  if (config.framework === 'playwright' && config.language === 'python') {
    for (const testCase of testCases) {
      const name = snakeOf(testCase.title);
      const usesRe = testCase.steps.some(s => ['expectUrl', 'expectTitle', 'waitUrl', 'waitTitle'].includes(s.action));
      const steps = dialogsFirst(testCase.steps);
      const roots = pwRoots(steps, 'py', 'page');
      const body = writeSteps(steps, { lang: 'py', condition: pwCondition('py', 'page', roots), nextPage: pwNextPage('py', 'page', roots), step: (step, scope, k) => commented(step, pwPyStep(step, scope, roots[k]), '#') + dialogWait('py', step) }, '    ');
      add(free(n => pythonTest(testCase, name, n)), `${usesRe ? 'import re\n\n' : ''}${hasNotes(testCase) || tagsOf(testCase).length ? 'import pytest\n' : ''}from playwright.sync_api import Page, expect
${pyLibraryImport(testCase.steps) ? `\n${pyLibraryImport(testCase.steps)}` : ''}
${hasNotes(testCase) ? `\n@pytest.mark.skip(reason=${dq(needsCodeReason)})\n` : '\n'}${pyTags(testCase)}def test_${name}(page: Page) -> None:
    """${pyDoc(testCase.title)}"""
${body}
`);
    }
    return { files, notes };
  }

  if (config.framework === 'playwright' && config.language === 'java') {
    for (const testCase of testCases) {
      const cls = `${pascalOf(testCase.title)}Test`;
      const path = free(n => inFolder('src/test/java/com/example/tests', folderOf(testCase), `${cls}${n}.java`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.java'.length);
      const usesRole = testCase.steps.some(s => (s.target && parseTarget(s.target).by === 'role') || (s.action === 'dragTo' && parseTarget(s.value ?? '').by === 'role'));
      const steps = dialogsFirst(testCase.steps);
      const roots = pwRoots(steps, 'java', 'page');
      const usesUrl = testCase.steps.some(s => ['expectUrl', 'expectTitle', 'waitUrl', 'waitTitle'].includes(s.action));
      const usesGone = testCase.steps.some(s => ['waitGone', 'waitVisible', 'waitText'].includes(s.action));
      const usesLoad = testCase.steps.some(s => s.action === 'waitLoad');
      const usesRight = testCase.steps.some(s => s.action === 'rightClick');
      const imports = [
        'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;',
        '',
        ...(libraryUse(testCase.steps).elements ? ['import com.example.pages.Elements;'] : []),
        ...(libraryUse(testCase.steps).methods ? ['import com.example.pages.Methods;'] : []),
        'import com.example.support.BrowserFactory;',
        'import com.example.support.Settings;',
        'import com.microsoft.playwright.Browser;',
        'import com.microsoft.playwright.BrowserContext;',
        'import com.microsoft.playwright.Page;',
        'import com.microsoft.playwright.Playwright;',
        ...(usesGone || usesRight ? ['import com.microsoft.playwright.Locator;'] : []),
        ...(usesRole ? ['import com.microsoft.playwright.options.AriaRole;'] : []),
        ...(usesLoad ? ['import com.microsoft.playwright.options.LoadState;'] : []),
        ...(steps.some(s => s.action === 'switchFrame') && usesRole ? ['import com.microsoft.playwright.FrameLocator;'] : []),
        ...(usesRight ? ['import com.microsoft.playwright.options.MouseButton;'] : []),
        ...(steps.some(s => s.action === 'waitGone' || s.action === 'waitVisible') ? ['import com.microsoft.playwright.options.WaitForSelectorState;'] : []),
        ...(usesUrl ? ['import java.util.regex.Pattern;'] : []),
        'import org.junit.jupiter.api.AfterAll;',
        'import org.junit.jupiter.api.AfterEach;',
        'import org.junit.jupiter.api.BeforeAll;',
        ...(hasNotes(testCase) ? ['import org.junit.jupiter.api.Disabled;'] : []),
        'import org.junit.jupiter.api.DisplayName;',
        ...(tagsOf(testCase).length ? ['import org.junit.jupiter.api.Tag;'] : []),
        'import org.junit.jupiter.params.ParameterizedTest;',
        'import org.junit.jupiter.params.provider.MethodSource;',
      ];
      add(path, `package com.example.tests;

${imports.join('\n')}

${junitTags(testCase)}@DisplayName(${dq(testCase.title)})
class ${className} {
  private static Playwright playwright;
  private Browser browser;
  private BrowserContext context;

  @BeforeAll
  static void startPlaywright() {
    playwright = Playwright.create();
  }

  @AfterAll
  static void stopPlaywright() {
    playwright.close();
  }

  @AfterEach
  void closeBrowser() {
    if (context != null)
      context.close();
    if (browser != null)
      browser.close();
  }
${hasNotes(testCase) ? `\n  @Disabled(${dq(needsCodeReason)})` : ''}
  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void ${camelOf(testCase.title)}(String browserName) {
    browser = BrowserFactory.launch(playwright, browserName);
    context = browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()));
    Page page = context.newPage();
${writeSteps(steps, { lang: 'java', condition: pwCondition('java', 'page', roots), nextPage: pwNextPage('java', 'page', roots), step: (step, scope, k) => commented(step, pwJavaStep(step, scope, roots[k]), '//') + dialogWait('java', step) }, '    ')}
  }
}
`);
    }
    return { files, notes };
  }

  // The tests in C# save a screenshot when they fail; projects from older versions get the code for it.
  if (config.language === 'csharp')
    helper('Support/Screenshots.cs', dotnetScreenshots(config.framework === 'playwright'));

  if (config.framework === 'playwright' && config.language === 'csharp') {
    for (const testCase of testCases) {
      const path = free(n => inFolder('Tests', folderOf(testCase), `${pascalOf(testCase.title)}${n}Tests.cs`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.cs'.length);
      const usesUrl = testCase.steps.some(s => ['expectUrl', 'expectTitle', 'waitUrl', 'waitTitle'].includes(s.action));
      const steps = dialogsFirst(testCase.steps);
      const roots = pwRoots(steps, 'cs', '_page');
      add(path, `using Microsoft.Playwright;
using NUnit.Framework;
${Object.values(libraryUse(testCase.steps)).some(Boolean) ? 'using QaTests.Pages;\n' : ''}using QaTests.Support;
${usesUrl ? 'using System.Text.RegularExpressions;\n' : ''}using static Microsoft.Playwright.Assertions;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
${nunitTags(testCase)}public class ${className}(string browserName)
{
    private IBrowser _browser = null!;
    private IBrowserContext _context = null!;
    private IPage _page = null!;

    [SetUp]
    public async Task OpenBrowserAsync()
    {
        _browser = await BrowserFactory.LaunchAsync(PlaywrightSetup.Playwright, browserName);
        _context = await _browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl });
        _page = await _context.NewPageAsync();
    }

    [TearDown]
    public async Task CloseAsync()
    {
        await Screenshots.SaveOnFailureAsync(_context);
        await _context.CloseAsync();
        await _browser.CloseAsync();
    }

    [Test(Description = ${dq(testCase.title)})]${hasNotes(testCase) ? `\n    [Ignore(${dq(needsCodeReason)})]` : ''}
    public async Task ${pascalOf(testCase.title)}()
    {
${writeSteps(steps, { lang: 'cs', condition: pwCondition('cs', '_page', roots), nextPage: pwNextPage('cs', '_page', roots), step: (step, scope, k) => commented(step, pwCsStep(step, scope, roots[k], k), '//') + dialogWait('cs', step) }, '        ')}
    }
}
`);
    }
    return { files, notes };
  }

  // ---------- Selenium ----------
  if (config.language === 'java') {
    const pages = 'src/test/java/com/example/pages';
    // The project's own page objects say whether it uses Selenide.
    const selenide = /com\.codeborne\.selenide/.test(existing(`${pages}/BasePage.java`) ?? '');
    helper(`${pages}/StepsPage.java`, selenide ? helpers.selenideJava : helpers.seleniumJava, selenide ? undefined : { has: /\bswitchToFirstTab\s*\(/, snippet: helperExtras.seleniumJava, nextPage: nextPageExtras.seleniumJava, at: 'class-end' });
    for (const testCase of testCases) {
      const path = free(n => inFolder('src/test/java/com/example/tests', folderOf(testCase), `${pascalOf(testCase.title)}${n}Test.java`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.java'.length);
      const usesAssert = testCase.steps.some(s => s.action.startsWith('expect'));
      const test = `package com.example.tests;
${usesAssert ? '\nimport static org.junit.jupiter.api.Assertions.assertTrue;\n' : ''}
${libraryUse(testCase.steps).elements ? 'import com.example.pages.Elements;\n' : ''}${libraryUse(testCase.steps).methods ? 'import com.example.pages.Methods;\n' : ''}import com.example.pages.StepsPage;
import com.example.support.DriverFactory;
import org.junit.jupiter.api.AfterEach;
${hasNotes(testCase) ? 'import org.junit.jupiter.api.Disabled;\n' : ''}import org.junit.jupiter.api.DisplayName;
${tagsOf(testCase).length ? 'import org.junit.jupiter.api.Tag;\n' : ''}import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
${usesTarget(testCase) ? 'import org.openqa.selenium.By;\n' : ''}import org.openqa.selenium.WebDriver;

${junitTags(testCase)}@DisplayName(${dq(testCase.title)})
class ${className} {
  private WebDriver driver;

  @AfterEach
  void quit() {
    if (driver != null)
      driver.quit();
  }
${hasNotes(testCase) ? `\n  @Disabled(${dq(needsCodeReason)})` : ''}
  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void ${camelOf(testCase.title)}(String browser) {
    driver = DriverFactory.create(browser);
    StepsPage steps = new StepsPage(driver);
${writeSteps(testCase.steps, { lang: 'java', condition: seCondition('java'), nextPage: seNextPage('java'), step: (step, scope) => commented(step, seStep('java', step, scope), '//') }, '    ')}
  }
}
`;
      add(path, selenide ? selenideTest(path, test) : test);
    }
    return { files, notes };
  }

  if (config.language === 'python') {
    helper('pages/steps_page.py', helpers.seleniumPython, { has: /\bdef switch_to_first_tab\b/, snippet: helperExtras.seleniumPython, nextPage: nextPageExtras.seleniumPython, at: 'file-end' });
    for (const testCase of testCases) {
      const name = snakeOf(testCase.title);
      add(free(n => pythonTest(testCase, name, n)), `${hasNotes(testCase) || tagsOf(testCase).length ? 'import pytest\n' : ''}${usesTarget(testCase) ? 'from selenium.webdriver.common.by import By\n' : ''}from selenium.webdriver.remote.webdriver import WebDriver

${pyLibraryImport(testCase.steps)}from pages.steps_page import StepsPage

${hasNotes(testCase) ? `\n@pytest.mark.skip(reason=${dq(needsCodeReason)})\n` : '\n'}${pyTags(testCase)}def test_${name}(driver: WebDriver, base_url: str) -> None:
    """${pyDoc(testCase.title)}"""
    steps = StepsPage(driver, base_url)
${writeSteps(testCase.steps, { lang: 'py', condition: seCondition('py'), nextPage: seNextPage('py'), step: (step, scope) => commented(step, seStep('py', step, scope), '#') }, '    ')}
`);
    }
    return { files, notes };
  }

  if (config.language === 'csharp') {
    // The project's own page objects say whether it uses Atata.
    const atata = /^using Atata;/m.test(existing('Pages/BasePage.cs') ?? '');
    helper('Pages/StepsPage.cs', atata ? helpers.atataCsharp : helpers.seleniumCsharp, atata ? undefined : { has: /\bSwitchToFirstTab\s*\(/, snippet: helperExtras.seleniumCsharp, nextPage: nextPageExtras.seleniumCsharp, at: 'class-end' });
    for (const testCase of testCases) {
      const path = free(n => inFolder('Tests', folderOf(testCase), `${pascalOf(testCase.title)}${n}Tests.cs`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.cs'.length);
      const test = `using NUnit.Framework;
using OpenQA.Selenium;
using QaTests.Pages;
using QaTests.Support;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
${nunitTags(testCase)}public class ${className}(string browser)
{
    private IWebDriver _driver = null!;

    [SetUp]
    public void OpenBrowser() => _driver = DriverFactory.Create(browser);

    [TearDown]
    public void Quit()
    {
        Screenshots.SaveOnFailure(_driver);
        _driver.Quit();
        _driver.Dispose();
    }

    [Test(Description = ${dq(testCase.title)})]${hasNotes(testCase) ? `\n    [Ignore(${dq(needsCodeReason)})]` : ''}
    public void ${pascalOf(testCase.title)}()
    {
        var steps = new StepsPage(_driver);
${writeSteps(testCase.steps, { lang: 'cs', condition: seCondition('cs'), nextPage: seNextPage('cs'), step: (step, scope) => commented(step, seStep('cs', step, scope), '//') }, '        ')}
    }
}
`;
      add(path, atata ? atataTest(path, test) : test);
    }
    return { files, notes };
  }

  if (node) {
    helper(`pages/StepsPage.${ext}`, ts ? helpers.seleniumTs : helpers.seleniumJs, { has: /\bswitchToFirstTab\s*\(/, snippet: ts ? helperExtras.seleniumTs : helperExtras.seleniumJs, nextPage: ts ? nextPageExtras.seleniumTs : nextPageExtras.seleniumJs, at: 'class-end' });
    for (const testCase of testCases) {
      const imports = ts
        ? `import assert from 'node:assert/strict';\nimport { ${usesTarget(testCase) ? 'By, ' : ''}type WebDriver } from 'selenium-webdriver';\nimport { StepsPage } from '../pages/StepsPage';\nimport { createDriver } from '../support/driverFactory';\nimport { BROWSERS } from '../support/settings';${nodeLibraryImports(true, testCase.steps)}`
        : `const assert = require('node:assert/strict');\n${usesTarget(testCase) ? "const { By } = require('selenium-webdriver');\n" : ''}const { StepsPage } = require('../pages/StepsPage');\nconst { createDriver } = require('../support/driverFactory');\nconst { BROWSERS } = require('../support/settings');${nodeLibraryImports(false, testCase.steps)}`;
      add(free(n => inFolder('tests', folderOf(testCase), `${slugOf(testCase.title)}${n ? `-${n}` : ''}.spec.${ext}`)), `${imports}

for (const browser of BROWSERS) {
  describe(\`${mochaTitle(testCase).replace(/[`\\]|\$\{/g, m => `\\${m}`)} (\${browser})\`, () => {
    let driver${ts ? ': WebDriver | undefined' : ''};

    afterEach(async () => {
      await driver?.quit();
    });

    it${hasNotes(testCase) ? '.skip' : ''}(${js(hasNotes(testCase) ? `${testCase.title} (${needsCodeReason})` : testCase.title)}, async () => {
      driver = await createDriver(browser);
      const steps = new StepsPage(driver);
${writeSteps(testCase.steps, { lang: 'js', condition: seCondition('js'), nextPage: seNextPage('js'), step: (step, scope) => commented(step, seStep('js', step, scope), '//') }, '      ')}
    });
  });
}
`.replace(/^const assert = .*\n|^import assert from .*\n/m, testCase.steps.some(s => s.action.startsWith('expect')) ? '$&' : ''));
    }
    return { files, notes };
  }

  // Ruby
  helper('pages/steps_page.rb', helpers.seleniumRuby, { has: /\bdef switch_to_first_tab\b/, snippet: helperExtras.seleniumRuby, nextPage: nextPageExtras.seleniumRuby, at: 'ruby-end' });
  for (const testCase of testCases) {
    add(free(n => inFolder('spec', folderOf(testCase), `${snakeOf(testCase.title)}${n ? `_${n}` : ''}_spec.rb`)), `require_relative '../pages/steps_page'
${libraryUse(testCase.steps).elements ? "require_relative '../pages/elements'\n" : ''}${libraryUse(testCase.steps).methods ? "require_relative '../pages/methods'\n" : ''}
RSpec.describe ${ruby(testCase.title)}${rspecTags(testCase)} do
  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }
      let(:steps) { StepsPage.new(driver) }

      after { driver.quit }

      it ${ruby(testCase.title)} do
${hasNotes(testCase) ? `        skip ${ruby(needsCodeReason)}\n` : ''}${writeSteps(testCase.steps, { lang: 'rb', condition: seCondition('rb'), nextPage: seNextPage('rb'), step: (step, scope) => commented(step, seStep('rb', step, scope), '#') }, '        ')}
      end
    end
  end
end
`);
  }
  return { files, notes };
}

/**
 * The values of a test case that become test data: what it fills in, selects and expects, each
 * in a field named after its element. Values with ${item} or a saved text change as the test
 * runs, so they stay in the code.
 */
function dataRowOf(testCase: TestCase): { row: Record<string, string>, fieldOf: Map<TestStep, string> } {
  const row: Record<string, string> = {};
  const fieldOf = new Map<TestStep, string>();
  const scopes = variablesOf(testCase.steps);
  testCase.steps.forEach((step, i) => {
    if (!['fill', 'select', 'expectText', 'expectValue'].includes(step.action))
      return;
    if ([...(step.value ?? '').matchAll(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g)].some(m => scopes[i].scope.has(m[1])))
      return;
    const target = step.target ? parseTarget(step.target) : null;
    const base = camelOf(target ? (target.value || target.role || `value ${i + 1}`) : `text ${i + 1}`);
    let field = base;
    for (let n = 2; field in row; n++)
      field = `${base}${n}`;
    row[field] = step.value ?? '';
    fieldOf.set(step, field);
  });
  return { row, fieldOf };
}

/** The language of the step code of a project. */
function langOf(config: ProjectConfig): Lang {
  return ({ typescript: 'js', javascript: 'js', python: 'py', java: 'java', csharp: 'cs', ruby: 'rb' } as Record<string, Lang>)[config.language];
}

/**
 * Data-driven tests: each test case gets a JSON file in test-data/ with its values, and a test
 * that runs once for each row of it. Playwright Test in TypeScript and JavaScript writes its own
 * tests; the other languages take the page object test and read the values from the row.
 */
function dataDrivenFiles(config: ProjectConfig, combo: Combo, testCases: TestCase[], existing: (path: string) => string | null,
    free: (make: (suffix: string) => string) => string, add: (path: string, content: string) => void, result: GeneratedTests): GeneratedTests {
  const { files, notes } = result;
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  if (config.framework === 'playwright' && (config.language === 'typescript' || config.language === 'javascript')) {
    for (const testCase of testCases) {
      const slug = slugOf(testCase.title);
      const { row, fieldOf } = dataRowOf(testCase);
      const dataFile = free(n => `test-data/${slug}${n ? `-${n}` : ''}.json`);
      add(dataFile, JSON.stringify([row], null, 2) + '\n');
      const fileName = dataFile.slice('test-data/'.length);
      const steps = dialogsFirst(testCase.steps);
      const roots = pwRoots(steps, 'js', 'page');
      const body = writeSteps(steps, {
        lang: 'js',
        condition: pwCondition('js', 'page', roots), nextPage: pwNextPage('js', 'page', roots),
        step: (step, scope, k) => {
          const field = fieldOf.get(step);
          const copy = { ...step, value: '\u0000' };
          if (dialogIds.has(step))
            dialogIds.set(copy, dialogIds.get(step)!);
          const code = field ? pwJsStep(copy, undefined, 'page', roots[k]).replace(js('\u0000'), `row.${field}`) : pwJsStep(step, scope, 'page', roots[k]);
          // The step name shows the value of this row, not the value the test case was written with.
          const name = field
            ? '`' + describeStep({ ...step, value: '\u0000' }).replace(/[`\\]|\$\{/g, m => `\\${m}`).replace('\u0000', `\${row.${field}}`) + '`'
            : textExpr('js', describeStep(step), scope);
          return step.action === 'note' || dialogIds.has(step) ? code : inTestStep(name, code) + dialogWait('js', step);
        },
      }, '    ');
      const type = ts ? `\n\ninterface Row {\n${Object.keys(row).map(k => `  ${k}: string;`).join('\n')}\n}` : '';
      let imports = ts
        ? `import { test, expect } from '@playwright/test';\nimport { readJson } from '../utils/dataReader';`
        : `const { test, expect } = require('@playwright/test');\nconst { readJson } = require('../utils/dataReader');`;
      imports += nodeLibraryImports(ts, testCase.steps);
      add(free(n => inFolder('tests', folderFor(config.language, testCase.folder), `${slug}${n ? `-${n}` : ''}.data.spec.${ext}`)), `${imports}${type}

// The test runs once for each row in test-data/${fileName}. Add rows there to test more data.
const rows = readJson${ts ? '<Row[]>' : ''}(${js(fileName)});

for (const [index, row] of rows.entries()) {
  test(${js(testCase.title)} + (rows.length > 1 ? \` (row \${index + 1})\` : ''),${pwTags(testCase)} async ({ page }) => {${hasNotes(testCase) ? `\n    test.fixme(true, ${js(needsCodeReason)});` : ''}
${body}
  });
}
`);
    }
    return result;
  }
  const lang = langOf(config);
  const sentinel = (field: string) => `\u0000${field}\u0000`;
  for (const testCase of testCases) {
    const { row, fieldOf } = dataRowOf(testCase);
    const dataFile = free(n => `test-data/${slugOf(testCase.title)}${n ? `-${n}` : ''}.json`);
    add(dataFile, JSON.stringify([row], null, 2) + '\n');
    const fileName = dataFile.slice('test-data/'.length);
    // The page object test, with a marker for each value from the row.
    const marked: TestCase = { title: testCase.title, steps: testCase.steps.map(step => fieldOf.has(step) ? { ...step, value: sentinel(fieldOf.get(step)!) } : step), tags: testCase.tags, folder: testCase.folder };
    const seen = (path: string) => files.find(f => f.path.toLowerCase() === path.toLowerCase())?.content ?? existing(path);
    const made = testCaseFilesWith({ ...config, pattern: 'pom' }, combo, [marked], seen);
    for (const note of made.notes) {
      if (!/still need code/.test(note) && !notes.includes(note))
        notes.push(note);
    }
    for (const file of made.files) {
      let content = file.content;
      const isTest = !/(^|\/)(StepsPage|steps_page|Screenshots|__init__)\.\w+$|\.ini$/.test(file.path);
      if (isTest) {
        for (const field of Object.keys(row)) {
          const access = lang === 'py' ? `row[${dq(field)}]` : lang === 'java' ? `row.get(${dq(field)})` : lang === 'cs' ? `row[${dq(field)}]` : lang === 'rb' ? `row[${ruby(field)}]` : `row[${js(field)}]`;
          content = content.split(quoteFor(lang)(sentinel(field))).join(access).split(sentinel(field)).join(`<${field}>`);
        }
        content = withRows(lang, content, fileName, testCase.title, ts);
      }
      add(file.path, content);
    }
  }
  return result;
}

/** A page object test made to run once for each row of a data file in test-data/. */
function withRows(lang: Lang, content: string, fileName: string, title: string, ts: boolean): string {
  switch (lang) {
    case 'py': {
      content = content.replace(/^(def test_\w+\()(.*)(\) -> None:)/m, (_all, a: string, params: string, b: string) =>
        `@pytest.mark.parametrize("row", read_json(${dq(fileName)}))\n${a}${params}, row: dict[str, str]${b}`);
      const imports = [...content.matchAll(/^(?:from|import) .*$/gm)];
      const last = imports[imports.length - 1];
      const at = last.index! + last[0].length;
      content = `${content.slice(0, at)}\nfrom utils.data_reader import read_json${content.slice(at)}`;
      if (!/^import pytest$/m.test(content))
        content = `import pytest\n${content}`;
      return `# The test runs once for each row in test-data/${fileName}. Add rows there to test more data.\n${content}`;
    }
    case 'java':
      return content
        .replace('import org.junit.jupiter.params.provider.MethodSource;', 'import org.junit.jupiter.params.provider.Arguments;\nimport org.junit.jupiter.params.provider.MethodSource;\nimport com.example.support.DataReader;\nimport java.util.List;\nimport java.util.Map;\nimport java.util.stream.Stream;')
        .replace(/^(class \w+ \{\n)/m, `$1  /** Each browser with each row of test-data/${comment(fileName)}. Add rows there to test more data. */
  static Stream<Arguments> rows() {
    List<Map<String, String>> rows = DataReader.readJson(${dq(fileName)});
    return com.example.support.Settings.browsers().stream().flatMap(browser -> rows.stream().map(row -> Arguments.of(browser, row)));
  }

`)
        .replace('@ParameterizedTest(name = "{0}")', '@ParameterizedTest(name = "{0}, row {index}")')
        .replace('@MethodSource("com.example.support.Settings#browsers")', '@MethodSource("rows")')
        .replace(/(\n  void \w+\(String \w+)\) \{/, '$1, Map<String, String> row) {');
    case 'cs':
      return content
        .replace(/^(public class \w+\(string \w+\)\n\{\n)/m, `$1    // The rows of test-data/${comment(fileName)}. Add rows there to test more data.
    public static IEnumerable<TestCaseData> Rows =>
        DataReader.ReadJson(${dq(fileName)}).Select(row => new TestCaseData(row).SetDescription(${dq(title)}));

`)
        .replace(/\[Test\(Description = .*\)\]((?:\n    \[.*\])*\n    public (?:async Task|void) \w+)\(\)/, '[TestCaseSource(nameof(Rows))]$1(Dictionary<string, string> row)');
    case 'rb': {
      content = content.replace(/^(      )it (.*) do$/m, (_all, indent: string, name: string) =>
        `${indent}# Runs once for each row of test-data/${comment(fileName)}. Add rows there to test more data.\n${indent}DataReader.read_json(${ruby(fileName)}).each_with_index do |row, index|\n${indent}it ${name} + " (row #{index + 1})" do`);
      const close = content.lastIndexOf('      end\n    end\n  end\nend');
      content = `${content.slice(0, close)}      end\n${content.slice(close)}`;
      return `require_relative '../support/data_reader'\n${content}`;
    }
    default: {
      content = content.replace(/^(    it(?:\.skip)?\()(.*), async \(\) => \{$/m, (_all, a: string, name: string) =>
        `    for (const [index, row] of rows.entries()) {\n${a}${name} + (rows.length > 1 ? \` (row \${index + 1})\` : ''), async () => {`);
      const close = content.lastIndexOf('    });\n  });\n}');
      content = `${content.slice(0, close)}    });\n    }\n${content.slice(close + '    });\n'.length)}`;
      const read = ts
        ? `import { readJson } from '../utils/dataReader';\n\n// The test runs once for each row in test-data/${comment(fileName)}. Add rows there to test more data.\nconst rows = readJson<Array<Record<string, string>>>(${js(fileName)});`
        : `const { readJson } = require('../utils/dataReader');\n\n// The test runs once for each row in test-data/${comment(fileName)}. Add rows there to test more data.\nconst rows = readJson(${js(fileName)});`;
      return content.replace(/\n\nfor \(const browser of BROWSERS\)/, `\n${read}\n\nfor (const browser of BROWSERS)`);
    }
  }
}

/** The file with the keywords of keyword-driven tables, in the project's language. */
function keywordsFile(config: ProjectConfig): string {
  switch (config.language) {
    case 'python': return 'keywords/actions.py';
    case 'java': return 'src/test/java/com/example/keywords/Actions.java';
    case 'csharp': return 'Keywords/Actions.cs';
    case 'ruby': return 'keywords/actions.rb';
    default: return `keywords/actions.${config.language === 'typescript' ? 'ts' : 'js'}`;
  }
}

/** The file that reads the tables of keyword-driven tests. */
function elementReader(config: ProjectConfig): string {
  switch (config.language) {
    case 'python': return 'keywords/object_repository.py';
    case 'java': return 'src/test/java/com/example/keywords/ObjectRepository.java';
    case 'csharp': return 'Keywords/ObjectRepository.cs';
    case 'ruby': return 'keywords/object_repository.rb';
    default: return `keywords/objectRepository.${config.language === 'typescript' ? 'ts' : 'js'}`;
  }
}

function tableReader(config: ProjectConfig): string {
  switch (config.language) {
    case 'python': return 'keywords/test_cases.py';
    case 'java': return 'src/test/java/com/example/keywords/TestCases.java';
    case 'csharp': return 'Keywords/TestCases.cs';
    case 'ruby': return 'keywords/test_cases.rb';
    default: return `keywords/testCases.${config.language === 'typescript' ? 'ts' : 'js'}`;
  }
}

/**
 * Files that generated tests need in a project that the tool did not create.
 * Returns what is missing, so the page can say why test cases cannot be added there.
 */
/** The file of a project that keeps its named elements and methods, to use them again in Project home. */
export const libraryFileName = 'qa-library.json';
export const libraryComment = 'The named elements (by page) and methods of the test cases. qa-initializr reads and writes this file.';

/** The files that tests of a pattern use, in languages other than Playwright TypeScript and JavaScript. */
function patternSupport(config: ProjectConfig): string[] {
  const ext = config.language === 'typescript' ? 'ts' : 'js';
  const java = 'src/test/java/com/example';
  const files: Record<string, Record<string, string[]>> = {
    python: { 'data-driven': ['utils/data_reader.py'], 'keyword-driven': ['keywords/actions.py', 'keywords/test_cases.py'], bdd: ['steps/common_steps.py'] },
    java: { 'data-driven': [`${java}/support/DataReader.java`], 'keyword-driven': [`${java}/keywords/Actions.java`, `${java}/keywords/TestCases.java`], bdd: [`${java}/steps/CommonSteps.java`] },
    csharp: { 'data-driven': ['Support/DataReader.cs'], 'keyword-driven': ['Keywords/Actions.cs', 'Keywords/TestCases.cs'], bdd: ['Steps/CommonSteps.cs'] },
    ruby: { 'data-driven': ['support/data_reader.rb'], 'keyword-driven': ['keywords/actions.rb', 'keywords/test_cases.rb'], bdd: ['features/step_definitions/common_steps.rb'] },
    node: { 'data-driven': [`utils/dataReader.${ext}`], 'keyword-driven': [`keywords/actions.${ext}`, `keywords/testCases.${ext}`], bdd: [`steps/commonSteps.${ext}`] },
  };
  const lang = config.language === 'typescript' || config.language === 'javascript' ? 'node' : config.language;
  return files[lang]?.[config.pattern] ?? [];
}

export function missingSupport(config: ProjectConfig, existing: (path: string) => string | null): string[] {
  const node = config.language === 'typescript' || config.language === 'javascript';
  const ext = config.language === 'typescript' ? 'ts' : 'js';
  let needed: string[] = [];
  if (config.framework === 'playwright') {
    if (config.language === 'java')
      needed = ['src/test/java/com/example/support/BrowserFactory.java', 'src/test/java/com/example/support/Settings.java'];
    else if (config.language === 'csharp')
      needed = ['Support/BrowserFactory.cs', 'Support/Settings.cs', 'PlaywrightSetup.cs'];
    else if (node && config.pattern === 'bdd')
      needed = [`fixtures/pages.${ext}`];
    else if (node && config.pattern === 'data-driven')
      needed = [`utils/dataReader.${ext}`];
    else if (node && config.pattern === 'keyword-driven')
      needed = [`keywords/actions.${ext}`, `keywords/testCases.${ext}`];
  } else if (config.language === 'java') {
    needed = ['src/test/java/com/example/pages/BasePage.java', 'src/test/java/com/example/support/DriverFactory.java', 'src/test/java/com/example/support/Settings.java'];
  } else if (config.language === 'python') {
    needed = ['pages/base_page.py', 'conftest.py'];
  } else if (config.language === 'csharp') {
    needed = ['Pages/BasePage.cs', 'Support/DriverFactory.cs', 'Support/Settings.cs'];
  } else if (node) {
    needed = [`pages/BasePage.${ext}`, `support/driverFactory.${ext}`, `support/settings.${ext}`];
  } else {
    needed = ['pages/base_page.rb', 'support/driver_factory.rb', 'support/settings.rb'];
  }
  if (!(node && config.framework === 'playwright'))
    needed.push(...patternSupport(config));
  return needed.filter(path => existing(path) === null);
}

// ---------- Reading test cases from CSV and Excel files ----------

/** Reads CSV text: quoted cells, "" inside quotes, CRLF, and a comma, semicolon or tab between cells. */
export function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delimiter = [',', ';', '\t'].map(d => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n')
        i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

const headerNames: Record<string, string[]> = {
  title: ['title', 'name', 'test case', 'test case name', 'testcase', 'test name', 'summary', 'test title', 'scenario', 'test case title'],
  steps: ['steps', 'step', 'test steps', 'step action', 'action', 'actions', 'step description', 'test step', 'description'],
  expected: ['expected', 'expected result', 'expected results', 'step expected result', 'expected outcome', 'expectation'],
  keyword: ['keyword', 'step type', 'command'],
  target: ['target', 'locator', 'element', 'selector'],
  value: ['value', 'data', 'test data', 'input'],
  tags: ['tags', 'tag', 'suite', 'suites', 'test suite', 'labels', 'label', 'groups', 'group', 'markers', 'test type'],
  folder: ['folder', 'feature', 'module', 'area', 'component', 'section', 'epic'],
};

/**
 * Turns table rows (from CSV or Excel) into test cases. It understands:
 * - one row per test case, with all steps in one cell (one per line);
 * - one row per step, as Jira Xray, TestRail, Zephyr and Azure Test Plans export them,
 *   where the title is only on the first row of each test case;
 * - the step editor's own format, with keyword, target and value columns.
 */
export function rowsToTestCases(rows: string[][]): { testCases: TestCase[], errors: string[] } {
  if (rows.length < 2)
    return { testCases: [], errors: ['The file needs a header row and at least one row of test cases.'] };
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/[_*]/g, ' ').replace(/\s+/g, ' '));
  const column = (key: string) => {
    for (const name of headerNames[key]) {
      const index = header.indexOf(name);
      if (index >= 0)
        return index;
    }
    return -1;
  };
  const titleCol = column('title');
  // "action" means the keyword column when there is also a target column.
  const targetCol = column('target');
  let keywordCol = column('keyword');
  if (keywordCol < 0 && targetCol >= 0)
    keywordCol = header.indexOf('action');
  const stepsCol = keywordCol >= 0 ? -1 : column('steps');
  const expectedCol = column('expected');
  const valueCol = column('value');
  const tagsCol = column('tags');
  const folderCol = column('folder');
  if (titleCol < 0)
    return { testCases: [], errors: [`No title column found. Name one column "Title" (or "Test Case", "Name", "Summary"). Columns found: ${rows[0].join(', ')}.`] };
  if (stepsCol < 0 && keywordCol < 0 && expectedCol < 0)
    return { testCases: [], errors: [`No steps column found. Name one column "Steps" (and optionally "Expected Result"). Columns found: ${rows[0].join(', ')}.`] };

  // Test data: columns named like ${username}, filled on "Data row" rows.
  const dataCols = rows[0].map((h, k) => [/^\s*\$\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\s*$/.exec(h)?.[1], k] as const).filter((c): c is readonly [string, number] => !!c[0]);
  const testCases: TestCase[] = [];
  const errors: string[] = [];
  let current: TestCase | null = null;
  rows.slice(1).forEach((row, i) => {
    const cell = (col: number) => col >= 0 ? (row[col] ?? '').trim() : '';
    const title = cell(titleCol);
    if (title && title !== current?.title) {
      current = { title: title.slice(0, 200), steps: [] };
      testCases.push(current);
    }
    if (current) {
      // A name that cannot be a tag or a folder is left out: the steps matter more, and the page has fields for both.
      if (cell(tagsCol) && !current.tags) {
        const tags = [...new Set(cell(tagsCol).split(/[,;\n]+|\s+(?=@)/).flatMap(text => readTags([text], '', [])))].slice(0, 10);
        if (tags.length)
          current.tags = tags;
      }
      if (cell(folderCol) && !current.folder) {
        const folder = readFolder(cell(folderCol), '', []);
        if (folder)
          current.folder = folder;
      }
    }
    if (!current) {
      errors.push(`Row ${i + 2} has steps but no test case title above it.`);
      return;
    }
    const marker = cell(keywordCol >= 0 ? keywordCol : stepsCol).toLowerCase().replace(/\s+/g, ' ');
    const dataCells = dataCols.map(([, k]) => (row[k] ?? '').trim());
    if (dataCols.length && (marker === 'data row' || marker === 'data' || (!marker && !cell(targetCol) && !cell(valueCol) && !cell(expectedCol) && dataCells.some(Boolean)))) {
      if (dataCells.some(Boolean)) {
        const data: TestData = current.data ??= { columns: dataCols.map(([name]) => name), rows: [] };
        data.rows.push(dataCells);
      }
      return;
    }
    if (keywordCol >= 0) {
      const step = keywordStep(cell(keywordCol), cell(targetCol), cell(valueCol));
      if (step)
        current.steps.push(step);
      return;
    }
    for (const line of splitLines(cell(stepsCol)))
      current.steps.push(parseStepText(line));
    for (const line of splitLines(cell(expectedCol)))
      current.steps.push(parseStepText(line, true));
  });
  for (const testCase of testCases) {
    if (!testCase.steps.length)
      testCase.steps.push({ action: 'note', value: 'Write the steps of this test case.' });
    testCase.steps = safeSteps(testCase.steps);
    // A test case keeps the data columns that its rows fill in.
    const data: TestData | undefined = testCase.data;
    if (data) {
      const kept = data.columns.map((_, k) => k).filter(k => data.rows.some(row => row[k]));
      testCase.data = { columns: kept.map(k => data.columns[k]), rows: data.rows.map(row => kept.map(k => row[k])) };
    }
  }
  return { testCases: testCases.slice(0, maxCases), errors: testCases.length > maxCases ? [...errors, `Only the first ${maxCases} test cases were read.`] : errors };
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n|(?<=\.)\s+(?=\d+[.)]\s)/).map(line => line.trim()).filter(Boolean);
}

/**
 * Steps read from a file, made safe to turn into code: a step whose value does not fit (Repeat
 * "abc" times) becomes a note, and when If, Else and End do not pair up, they all become notes.
 */
function safeSteps(steps: TestStep[]): TestStep[] {
  const asNote = (step: TestStep): TestStep => ({ action: 'note', value: [describeStep(step), step.target && `(${step.target})`].filter(Boolean).join(' ').slice(0, maxText) });
  const fixed = steps.map(step => {
    const value = (step.value ?? '').trim();
    if ((step.action === 'repeat' && !(/^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000))
      || (step.action === 'expectCount' && !/^\d{1,6}$/.test(value))
      || (step.action === 'forEach' && !listItems(value).length)
      || (step.action === 'store' && (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value) || /^(i|item)\d*$/.test(value))))
      return asNote(step);
    return ['repeat', 'expectCount', 'store'].includes(step.action) ? { ...step, value } : step;
  });
  if (!checkBlocks(fixed).length)
    return fixed;
  return fixed.map(step => opensBlock(step.action) || step.action === 'else' || step.action === 'end' ? asNote(step) : step);
}

/** A row in the step editor's own format: keyword, target, value. Keywords from the keyword-driven pattern work too. */
function keywordStep(keyword: string, target: string, value: string): TestStep | null {
  if (!keyword && !target && !value)
    return null;
  const map: Record<string, StepAction> = {
    open: 'open', goto: 'open', navigate: 'open', click: 'click', fill: 'fill', type: 'fill', select: 'select', check: 'check', tick: 'check',
    press: 'press', expecttext: 'expectText', verifytext: 'expectText', verifycontains: 'expectText', expectvisible: 'expectVisible',
    verifyvisible: 'expectVisible', expecturl: 'expectUrl', verifyurl: 'expectUrl', note: 'note',
    waituntilgone: 'waitGone', waitgone: 'waitGone', waithidden: 'waitGone', waitforpageload: 'waitLoad', waitload: 'waitLoad', waitforload: 'waitLoad',
    // Every action by its own name, such as doubleClick or expectTitle.
    ...Object.fromEntries(Object.keys(stepActions).map(a => [a.toLowerCase(), a as StepAction])),
    dblclick: 'doubleClick', contextclick: 'rightClick', mouseover: 'hover', untick: 'uncheck', setinputfiles: 'upload', scrollintoview: 'scrollTo',
    verifyhidden: 'expectHidden', verifynotvisible: 'expectHidden', verifyvalue: 'expectValue', verifytitle: 'expectTitle', verifycount: 'expectCount',
    verifyenabled: 'expectEnabled', verifydisabled: 'expectDisabled', verifychecked: 'expectChecked',
    savetext: 'store', storetext: 'store', if: 'ifVisible', endif: 'end', endloop: 'end', endfor: 'end', loop: 'repeat', times: 'repeat', for: 'forEach',
    endwhile: 'end', while: 'whileVisible', foreachpage: 'eachPage', allpages: 'eachPage', pagination: 'eachPage', paginate: 'eachPage', endpages: 'end', ifnot: 'ifNotVisible', ifnotvisible: 'ifNotVisible',
    dragto: 'dragTo', draganddrop: 'dragTo', waituntilvisible: 'waitVisible', waitvisible: 'waitVisible', waituntilclickable: 'waitClickable',
    waitclickable: 'waitClickable', waitfortext: 'waitText', waittext: 'waitText', waitforurl: 'waitUrl', waiturl: 'waitUrl',
    waitfortitle: 'waitTitle', waittitle: 'waitTitle', pause: 'waitSeconds', sleep: 'waitSeconds', wait: 'waitSeconds',
    back: 'goBack', goback: 'goBack', navigateback: 'goBack', forward: 'goForward', goforward: 'goForward', refresh: 'reload', reload: 'reload',
    acceptalert: 'acceptAlert', accept: 'acceptAlert', dismissalert: 'dismissAlert', dismiss: 'dismissAlert',
    switchtoframe: 'switchFrame', frame: 'switchFrame', switchtopage: 'switchPage', switchtodefault: 'switchPage', defaultcontent: 'switchPage',
    switchtonewtab: 'switchTab', switchtab: 'switchTab', newtab: 'switchTab', switchtowindow: 'switchTab', switchtofirsttab: 'switchFirstTab',
    executescript: 'runScript', runscript: 'runScript', javascript: 'runScript', takescreenshot: 'screenshot', screenshot: 'screenshot',
  };
  const action = map[keyword.toLowerCase().replace(/[\s_-]/g, '')];
  if (!action)
    return { action: 'note', value: [keyword, target, value].filter(Boolean).join(' ') };
  const step: TestStep = { action };
  if (target && stepActions[action].target !== 'none')
    step.target = target;
  if (stepActions[action].value)
    step.value = action === 'open' && !value ? target : value;
  return step;
}

const quoted = `["“”'‘’]?`;
const q = (body: string) => `${quoted}(${body})${quoted}`;

/**
 * Turns a written step, such as "Click the Log in button" or "Enter demo in the Username field",
 * into a step. What it cannot read becomes a note, so nothing is lost.
 */
export function parseStepText(text: string, expected = false): TestStep {
  const line = text.replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*/i, '').replace(/^\s*[-*•]\s*/, '').trim().replace(/\.$/, '');
  // Quotes are taken off only when they go around the whole name: "Loading" spinner keeps them.
  const clean = (s: string) => s.trim().replace(/^the\s+/i, '').replace(/^["“”'‘’]([^"“”'‘’]*)["“”'‘’]$/, '$1').trim();
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^(?:open|go to|navigate to|visit|launch|browse to)\\s+(?:the\\s+)?${q('[^\\s]+')}$`, 'i').exec(line)) && /^(https?:\/\/|\/|\.{0,2}\/?[\w-]+\.\w+)/.test(m[1]))
    return { action: 'open', value: clean(m[1]) };
  if ((m = new RegExp(`^(?:enter|type|fill in|fill|input|key in)\\s+${q('.+?')}\\s+(?:in|into|in to|on)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(?:field|box|text ?box|input))?$`, 'i').exec(line)))
    return { action: 'fill', target: `label:${clean(m[2])}`, value: clean(m[1]) };
  if ((m = new RegExp(`^(?:select|choose|pick)\\s+${q('.+?')}\\s+(?:in|from|on)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(?:dropdown|drop-down|list|field|menu))?$`, 'i').exec(line)))
    return { action: 'select', target: `label:${clean(m[2])}`, value: clean(m[1]) };
  if ((m = new RegExp(`^(?:check|tick|select)\\s+(?:the\\s+)?${q('.+?')}\\s+(?:checkbox|check box|option)$`, 'i').exec(line)))
    return { action: 'check', target: `label:${clean(m[1])}` };
  if (/^wait\s+(?:for\s+(?:the\s+)?page\s+to\s+(?:fully\s+)?load|until\s+(?:the\s+)?page\s+(?:is\s+)?(?:fully\s+)?load(?:s|ed))$/i.test(line))
    return { action: 'waitLoad' };
  if ((m = new RegExp(`^wait\\s+(?:until|for|till)\\s+(?:the\\s+)?(.+?)\\s+(?:to\\s+)?(?:disappears?|is\\s+gone|goes\\s+away|is\\s+hidden|be\\s+hidden|vanish(?:es)?|is\\s+closed|closes?)$`, 'i').exec(line)))
    return { action: 'waitGone', target: `text:${clean(m[1])}` };
  if ((m = new RegExp(`^(double[ -]?click|dbl[ -]?click|right[ -]?click)\\s+(?:on\\s+)?(?:the\\s+)?${q('.+?')}(?:\\s+(button|link))?$`, 'i').exec(line))) {
    const kind = (m[3] ?? '').toLowerCase();
    return { action: /^right/i.test(m[1]) ? 'rightClick' : 'doubleClick', target: kind ? `role:${kind}:${clean(m[2])}` : `text:${clean(m[2])}` };
  }
  if ((m = new RegExp(`^(?:hover|mouse ?over|move the mouse)\\s+(?:over\\s+|on\\s+|to\\s+)?(?:the\\s+)?${q('.+?')}$`, 'i').exec(line)))
    return { action: 'hover', target: `text:${clean(m[1])}` };
  if ((m = new RegExp(`^(?:clear|empty)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(?:field|box|text ?box|input))?$`, 'i').exec(line)))
    return { action: 'clear', target: `label:${clean(m[1])}` };
  if ((m = new RegExp(`^(?:uncheck|untick|un-check|un-tick|deselect)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(?:checkbox|check box|option))?$`, 'i').exec(line)))
    return { action: 'uncheck', target: `label:${clean(m[1])}` };
  if ((m = new RegExp(`^(?:upload|attach)\\s+${q('.+?')}\\s+(?:to|in|into|on|using)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(?:field|input|button))?$`, 'i').exec(line)))
    return { action: 'upload', target: `label:${clean(m[2])}`, value: clean(m[1]) };
  if ((m = new RegExp(`^scroll\\s+(?:down\\s+|up\\s+)?to\\s+(?:the\\s+)?${q('.+?')}$`, 'i').exec(line)))
    return { action: 'scrollTo', target: `text:${clean(m[1])}` };
  if (!/^wait\b/i.test(line) && (m = /(?:page\s+)?title\s+(?:should\s+)?(?:be|is|contains?|includes?|has)\s+["“”'‘’]?(.+?)["“”'‘’]?$/i.exec(line)))
    return { action: 'expectTitle', value: m[1].trim() };
  if ((m = /^(?:the\s+)?(.+?)\s+(?:should\s+not\s+be|is\s+not|isn't|must\s+not\s+be)\s+(?:visible|shown|displayed|present)$/i.exec(line)))
    return { action: 'expectHidden', target: `text:${clean(m[1])}` };
  if ((m = /^(?:wait|pause|sleep)\s+(?:for\s+)?(\d{1,3}(?:\.\d+)?)\s*(?:s|secs?|seconds?)$/i.exec(line)))
    return { action: 'waitSeconds', value: m[1] };
  if ((m = new RegExp(`^wait\\s+(?:until|for|till)\\s+(?:the\\s+)?${q('.+?')}(?:\\s+(button|link))?\\s+(?:is\\s+|to\\s+be\\s+|becomes\\s+)?(visible|displayed|shown|clickable|enabled)$`, 'i').exec(line))) {
    const kind = (m[2] ?? '').toLowerCase();
    return { action: /clickable|enabled/i.test(m[3]) ? 'waitClickable' : 'waitVisible', target: kind ? `role:${kind}:${clean(m[1])}` : `text:${clean(m[1])}` };
  }
  if ((m = /^wait\s+(?:until|for|till)\s+(?:the\s+)?(?:url|address)\s+(?:to\s+)?(?:contains?|includes?|has)\s+["“”'‘’]?(.+?)["“”'‘’]?$/i.exec(line)))
    return { action: 'waitUrl', value: m[1].trim() };
  if ((m = /^wait\s+(?:until|for|till)\s+(?:the\s+)?(?:page\s+)?title\s+(?:to\s+)?(?:contains?|includes?|has|is|be)\s+["“”'‘’]?(.+?)["“”'‘’]?$/i.exec(line)))
    return { action: 'waitTitle', value: m[1].trim() };
  if (/^(?:go|navigate)\s+back(?:\s+to\s+the\s+previous\s+page)?$|^(?:click|press)\s+(?:the\s+)?(?:browser'?s?\s+)?back(?:\s+button)?$/i.test(line))
    return { action: 'goBack' };
  if (/^(?:go|navigate)\s+forward$/i.test(line))
    return { action: 'goForward' };
  if (/^(?:reload|refresh)\s*(?:the\s+)?(?:page|browser)?$/i.test(line))
    return { action: 'reload' };
  if (/^(?:accept|confirm|ok)\s+(?:the\s+)?(?:alert|popup|pop-up|dialog|confirmation)$|^click\s+ok\s+(?:on|in)\s+the\s+(?:alert|popup|dialog)$/i.test(line))
    return { action: 'acceptAlert' };
  if (/^(?:dismiss|cancel|close)\s+(?:the\s+)?(?:alert|popup|pop-up|dialog|confirmation)$/i.test(line))
    return { action: 'dismissAlert' };
  if (/^switch\s+to\s+(?:the\s+)?(?:new|other|second|next)\s+(?:tab|window)$/i.test(line))
    return { action: 'switchTab' };
  if (/^switch\s+(?:back\s+)?to\s+(?:the\s+)?(?:first|main|original)\s+(?:tab|window)$/i.test(line))
    return { action: 'switchFirstTab' };
  if ((m = /^(?:take|capture)\s+(?:a\s+)?screenshot(?:\s+(?:named|called|as))?\s*["“”'‘’]?([^"“”'‘’]*)["“”'‘’]?$/i.exec(line)))
    return { action: 'screenshot', value: m[1].trim() || 'screenshot' };
  if ((m = /^(?:press|hit)\s+(?:the\s+)?(enter|tab|escape|esc|space|backspace|delete)(?:\s+key)?$/i.exec(line)))
    return { action: 'press', value: { esc: 'Escape', space: 'Space' }[m[1].toLowerCase()] ?? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() };
  if ((m = new RegExp(`^(?:click|tap|press|select)\\s+(?:on\\s+)?(?:the\\s+)?${q('.+?')}(?:\\s+(button|link|tab|menu item|checkbox))?$`, 'i').exec(line)) && !expected) {
    const name = clean(m[1]);
    const kind = (m[2] ?? '').toLowerCase();
    if (kind === 'button' || kind === 'link' || kind === 'tab')
      return { action: 'click', target: `role:${kind}:${name}` };
    if (kind === 'checkbox')
      return { action: 'check', target: `label:${name}` };
    return { action: 'click', target: `text:${name}` };
  }
  if ((m = /(?:url|address|page address)\s+(?:should\s+)?(?:contains?|includes?|has|ends with)\s+["“”'‘’]?(.+?)["“”'‘’]?$/i.exec(line)))
    return { action: 'expectUrl', value: m[1].trim() };
  if ((m = /["“”'‘’](.+?)["“”'‘’]\s+(?:message\s+|text\s+)?(?:is|should be|appears|gets|will be)?\s*(?:shown|displayed|visible|appears|seen|present)/i.exec(line))
      || (m = /(?:should\s+)?(?:see|shows?|displays?|contains?)\s+(?:the\s+)?(?:text|message)?\s*["“”'‘’](.+?)["“”'‘’]/i.exec(line)))
    return { action: 'expectText', value: m[1].trim() };
  return { action: 'note', value: (expected ? `Expected: ${line}` : line).slice(0, maxText) };
}

/** Reads the first sheet of an .xlsx file into rows. Only the cell text is read. */
export async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  const { inflateRawSync } = await import('node:zlib');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find the end of the central directory, then read each entry.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0)
    throw new Error('This is not an Excel (.xlsx) file.');
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const entries = new Map<string, () => string>();
  const decoder = new TextDecoder();
  for (let n = 0; n < count && offset + 46 <= bytes.length; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50)
      break;
    const method = view.getUint16(offset + 10, true);
    const size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name, () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      if (size > 50_000_000)
        throw new Error('The sheet is too large.');
      return decoder.decode(method === 8 ? inflateRawSync(data, { maxOutputLength: 100_000_000 }) : data);
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const unescape = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_all, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]);
  const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unescape(m[1])).join('');
  const shared = entries.has('xl/sharedStrings.xml')
    ? [...entries.get('xl/sharedStrings.xml')!().matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1]))
    : [];
  const sheetName = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort((a, b) => parseInt(a.slice(19)) - parseInt(b.slice(19)))[0];
  if (!sheetName)
    throw new Error('The Excel file has no sheet.');
  const rows: string[][] = [];
  for (const rowMatch of entries.get(sheetName)!().matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const col = ref ? [...ref].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const body = cellMatch[2] ?? '';
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const value = type === 's' ? shared[Number(raw)] ?? ''
        : type === 'inlineStr' ? textOf(body)
        : raw !== undefined ? unescape(raw) : '';
      row[col] = value;
    }
    rows.push(Array.from(row, cell => cell ?? ''));
  }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

/** Reads test cases from an uploaded CSV or Excel file. */
export async function readTestCaseFile(fileName: string, bytes: Uint8Array): Promise<{ testCases: TestCase[], errors: string[] }> {
  if (bytes.length > 10_000_000)
    return { testCases: [], errors: ['The file is larger than 10 MB.'] };
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.xls$/i.test(fileName) && !isZip)
    return { testCases: [], errors: ['Old .xls files are not supported. In Excel, save the file as .xlsx or .csv.'] };
  try {
    const rows = isZip || /\.xlsx$/i.test(fileName) ? await readXlsx(bytes) : parseCsv(new TextDecoder().decode(bytes));
    return rowsToTestCases(rows);
  } catch (error) {
    return { testCases: [], errors: [(error as Error).message] };
  }
}

// ---------- Projects that this tool did not create ----------

/** How a Selenium Java project of its own is laid out, as read from its files (see layout.ts). */
export interface OwnJavaLayout {
  runner: 'testng' | 'junit5' | 'junit4';
  /** The folder and package of the tests, such as src/test/java/tests and tests. */
  testsDir: string;
  testsPackage: string;
  /** The folder above, when the project has a folder for each feature: a new one goes next to them. */
  foldersDir?: string;
  /** The folder and package of the page objects, where StepsPage, Elements and Methods go. */
  pagesDir: string;
  pagesPackage: string;
  /** The class that the tests extend, and how it gives the driver: a field such as driver, or getDriver(). */
  base: { name: string, package: string, driver: string } | null;
}

/** Where the folder of a test case goes in a project of its own. */
const homeOf = (dir: string, foldersDir: string | undefined, folder: string | undefined) => folder && foldersDir ? foldersDir : dir;
/** The package or namespace of a folder there. */
const packageIn = (name: string, foldersDir: string | undefined, folder: string) =>
  [folder && foldersDir ? name.split('.').slice(0, -1).join('.') : name, ...folder.split('/')].filter(Boolean).join('.');

/** The marker in files that this tool writes into a project of its own; others are never written over. */
export const ownFileMarker = 'qa-initializr';

const packageLine = (name: string) => name ? `package ${name};\n\n` : '';
const importOf = (pkg: string, name: string, from: string) => pkg && pkg !== from ? `import ${pkg}.${name};\n` : '';

/** StepsPage without BasePage and Settings: it has its own wait, and opens paths against -DbaseUrl, BASE_URL or the open page. */
function ownStepsPage(pkg: string): string {
  const head = `public class StepsPage {
  protected final WebDriver driver;
  protected final WebDriverWait wait;

  public StepsPage(WebDriver driver) {
    this.driver = driver;
    this.wait = new WebDriverWait(driver, Duration.ofSeconds(10));
  }

  /** Opens an address, or a path against -DbaseUrl=..., the BASE_URL variable, or the page that is open. */
  protected void open(String path) {
    String base = System.getProperty("baseUrl", System.getenv().getOrDefault("BASE_URL", ""));
    if (base.isEmpty())
      base = driver.getCurrentUrl();
    driver.get(base != null && base.startsWith("http") ? URI.create(base).resolve(path).toString() : path);
  }

  protected WebElement find(By locator) {
    return wait.until(ExpectedConditions.visibilityOfElementLocated(locator));
  }

  protected void type(By locator, String text) {
    WebElement element = find(locator);
    element.clear();
    element.sendKeys(text);
  }

  protected void click(By locator) {
    wait.until(ExpectedConditions.elementToBeClickable(locator)).click();
  }

  protected boolean waitForText(By locator, String text) {
    return wait.until(ExpectedConditions.textToBePresentInElementLocated(locator, text));
  }`;
  const source = helpers.seleniumJava
    .replace('package com.example.pages;\n\n', `${packageLine(pkg)}import java.net.URI;\nimport java.time.Duration;\n`)
    .replace('import org.openqa.selenium.support.ui.Select;', 'import org.openqa.selenium.support.ui.Select;\nimport org.openqa.selenium.support.ui.WebDriverWait;')
    .replace('/** The steps that test cases from qa-initializr use. They wait for each element, as BasePage does. */',
        '/** The steps that test cases from qa-initializr use. They wait for each element. */')
    .replace(/public class StepsPage extends BasePage \{\n  public StepsPage\(WebDriver driver\) \{\n    super\(driver\);\n  \}/, head);
  if (source.includes('extends BasePage'))
    throw new Error('StepsPage template changed: update ownStepsPage.');
  return source;
}

/**
 * The test cases for a Java project of its own. A folder is a package there, and a test in another
 * package cannot use a base class or pages that Java hides from it: then the tests stay together.
 */
function withoutHiddenPackages(layout: OwnJavaLayout, testCases: TestCase[], existing: (path: string) => string | null, notes: string[]): TestCase[] {
  if (!testCases.some(c => c.folder))
    return testCases;
  let reason = '';
  if (!layout.testsPackage || !layout.pagesPackage || (layout.foldersDir && !layout.testsPackage.includes('.'))) {
    reason = 'the tests or the page objects have no package';
  } else if (layout.base && layout.base.package === layout.testsPackage) {
    const source = existing(`${layout.testsDir}/${layout.base.name}.java`) ?? '';
    const driver = layout.base.driver.replace(/\W.*$/, '');
    if (!new RegExp(`\\bpublic\\s+(?:abstract\\s+)?class\\s+${layout.base.name}\\b`).test(source) || !new RegExp(`\\b(?:public|protected)\\s[^;={}]*\\b${driver}\\b`).test(source))
      reason = `${layout.base.name} or its ${driver} is not public or protected`;
  }
  if (!reason)
    return testCases;
  notes.push(`The tests are in ${layout.testsDir} itself, not in folders: ${reason}, so tests in another package could not use it.`);
  return testCases.map(c => ({ ...c, folder: undefined }));
}

/** TestNG runs a @BeforeMethod without alwaysRun only when it is in the group itself. */
const testngGroupsNote = (base: string) => `The tests have TestNG groups. To run one group, the methods in ${base} that open and close the browser need alwaysRun = true, as in @BeforeMethod(alwaysRun = true).`;

/**
 * Test files for a Selenium Java project that this tool did not create: in its own test and page
 * packages, extending its own base test, with its own test runner (TestNG, JUnit 5 or JUnit 4).
 */
export function ownJavaTestFiles(layout: OwnJavaLayout, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const folderNotes: string[] = [];
  const testCases = withoutHiddenPackages(layout, expandData(cases), existing, folderNotes);
  const javaConfig: ProjectConfig = { ...config, framework: 'selenium', language: 'java' };
  return withLibrary(config.elements, config.methods, () => {
    const files: PlannedFile[] = [];
    const notes: string[] = [...folderNotes];
    const taken = new Set<string>();
    const ours = (path: string, content: string) => {
      const current = existing(path);
      if (current !== null && !current.includes(ownFileMarker))
        throw new Error(`${path} is already in the project and is not from qa-initializr. Rename it, then add the test cases again.`);
      taken.add(path.toLowerCase());
      files.push({ path, content });
    };
    const free = (make: (suffix: string) => string) => {
      for (let n = 1; ; n++) {
        const path = make(n === 1 ? '' : `${n}`);
        if (!taken.has(path.toLowerCase()) && existing(path) === null) {
          taken.add(path.toLowerCase());
          return path;
        }
      }
    };
    ours(`${layout.pagesDir}/StepsPage.java`, ownStepsPage(layout.pagesPackage));
    // Elements and Methods, in the page package. Methods check with an assertTrue of their own,
    // because page objects may be compiled without the test runner.
    for (const file of libraryFiles(javaConfig)) {
      const content = file.content
        .replace('package com.example.pages;\n\n', packageLine(layout.pagesPackage))
        .replace('import static org.junit.jupiter.api.Assertions.assertTrue;\n\n', '')
        .replace(/\n}\n?$/, file.path.endsWith('Methods.java') && file.content.includes('assertTrue(')
          ? '\n\n  private static void assertTrue(boolean condition) {\n    if (!condition)\n      throw new AssertionError("The check of a step failed.");\n  }\n}\n'
          : '\n}\n');
      ours(`${layout.pagesDir}/${file.path.slice(file.path.lastIndexOf('/') + 1)}`, content);
    }
    const skipped = testCases.filter(hasNotes).length;
    if (skipped)
      notes.push(`${skipped === 1 ? 'One test case has' : `${skipped} test cases have`} notes that still need code, so ${skipped === 1 ? 'it is' : 'they are'} marked to skip until you replace the notes with steps.`);
    const runner = layout.runner;
    const assertImport = { testng: 'org.testng.Assert.assertTrue', junit5: 'org.junit.jupiter.api.Assertions.assertTrue', junit4: 'org.junit.Assert.assertTrue' }[runner];
    for (const testCase of testCases) {
      const folder = folderFor('java', testCase.folder);
      const testsPackage = packageIn(layout.testsPackage, layout.foldersDir, folder);
      const path = free(n => inFolder(homeOf(layout.testsDir, layout.foldersDir, folder), folder, `${pascalOf(testCase.title)}${n}Test.java`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.java'.length);
      const use = libraryUse(testCase.steps);
      const notesToo = hasNotes(testCase);
      const usesAssert = testCase.steps.some(s => s.action.startsWith('expect'));
      const base = layout.base;
      const driver = base?.driver ?? 'driver';
      const imports = [
        ...(use.elements ? [importOf(layout.pagesPackage, 'Elements', testsPackage)] : []),
        ...(use.methods ? [importOf(layout.pagesPackage, 'Methods', testsPackage)] : []),
        importOf(layout.pagesPackage, 'StepsPage', testsPackage),
        ...(base ? [importOf(base.package, base.name, testsPackage)] : []),
        ...(usesTarget(testCase) ? ['import org.openqa.selenium.By;\n'] : []),
        ...(base ? [] : ['import org.openqa.selenium.WebDriver;\n', 'import org.openqa.selenium.chrome.ChromeDriver;\n']),
        ...{
          testng: ['import org.testng.annotations.Test;\n', ...(base ? [] : ['import org.testng.annotations.AfterMethod;\n', 'import org.testng.annotations.BeforeMethod;\n'])],
          junit5: ['import org.junit.jupiter.api.DisplayName;\n', 'import org.junit.jupiter.api.Test;\n', ...(tagsOf(testCase).length ? ['import org.junit.jupiter.api.Tag;\n'] : []), ...(notesToo ? ['import org.junit.jupiter.api.Disabled;\n'] : []), ...(base ? [] : ['import org.junit.jupiter.api.AfterEach;\n', 'import org.junit.jupiter.api.BeforeEach;\n'])],
          junit4: ['import org.junit.Test;\n', ...(notesToo ? ['import org.junit.Ignore;\n'] : []), ...(base ? [] : ['import org.junit.After;\n', 'import org.junit.Before;\n'])],
        }[runner],
      ].filter(Boolean).sort();
      const own = base ? '' : {
        testng: '  private WebDriver driver;\n\n  @BeforeMethod(alwaysRun = true)\n  public void openBrowser() {\n    driver = new ChromeDriver();\n  }\n\n  @AfterMethod(alwaysRun = true)\n  public void closeBrowser() {\n    if (driver != null)\n      driver.quit();\n  }\n\n',
        junit5: '  private WebDriver driver;\n\n  @BeforeEach\n  void openBrowser() {\n    driver = new ChromeDriver();\n  }\n\n  @AfterEach\n  void closeBrowser() {\n    if (driver != null)\n      driver.quit();\n  }\n\n',
        junit4: '  private WebDriver driver;\n\n  @Before\n  public void openBrowser() {\n    driver = new ChromeDriver();\n  }\n\n  @After\n  public void closeBrowser() {\n    if (driver != null)\n      driver.quit();\n  }\n\n',
      }[runner];
      const annotation = {
        testng: `  @Test(description = ${dq(testCase.title)}${testngGroups(testCase)}${notesToo ? `, enabled = false` : ''})${notesToo ? ` // ${needsCodeReason}` : ''}\n`,
        junit5: `${notesToo ? `  @Disabled(${dq(needsCodeReason)})\n` : ''}  @Test\n  @DisplayName(${dq(testCase.title)})\n`,
        junit4: `${notesToo ? `  @Ignore(${dq(needsCodeReason)})\n` : ''}  @Test\n`,
      }[runner];
      const visibility = runner === 'junit5' ? '' : 'public ';
      files.push({ path, content: `${packageLine(testsPackage)}${usesAssert ? `import static ${assertImport};\n\n` : ''}${imports.join('')}
/** ${comment(testCase.title)}. Written by ${ownFileMarker} from a test case. */
${runner === 'junit5' ? junitTags(testCase) : ''}public class ${className}${base ? ` extends ${base.name}` : ''} {
${own}${annotation}  ${visibility}void ${camelOf(testCase.title)}() {
    StepsPage steps = new StepsPage(${driver});
${writeSteps(testCase.steps, { lang: 'java', condition: seCondition('java'), nextPage: seNextPage('java'), step: (step, scope) => commented(step, seStep('java', step, scope), '//') }, '    ')}
  }
}
` });
    }
    // Every file says where it is from, so a later run knows it may change it.
    for (const file of files) {
      if (!file.content.includes(ownFileMarker))
        file.content = file.content.replace(/^((?:package [^\n]+\n\n)?)/, `$1// Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.\n`);
    }
    if (testCases.some(c => tagsOf(c).length)) {
      if (runner === 'junit4')
        notes.push('JUnit 4 has no tags for suites, so the tests are written without them. JUnit 5 and TestNG have them.');
      else if (runner === 'testng' && layout.base)
        notes.push(testngGroupsNote(layout.base.name));
    }
    if (!layout.base)
      notes.push('No base test class was found, so each test opens Chrome itself. Change the test to extend your base test, if you have one.');
    return { files, notes };
  });
}

/** StepsPage without BasePage: it has its own wait, and opens paths against BASE_URL or the open page. */
function ownPythonStepsPage(): string {
  const body = helpers.seleniumPython.slice(helpers.seleniumPython.indexOf('    def select('));
  return `"""The steps that test cases from ${ownFileMarker} use. They wait for each element."""
import os
from urllib.parse import urljoin

from selenium.webdriver.common.keys import Keys
from selenium.webdriver.remote.webdriver import WebDriver
from selenium.webdriver.remote.webelement import WebElement
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select, WebDriverWait

Locator = tuple[str, str]


class StepsPage:
    def __init__(self, driver: WebDriver, timeout: float = 10) -> None:
        self.driver = driver
        self.wait = WebDriverWait(driver, timeout)

    def open(self, path: str) -> None:
        """Opens an address, or a path against the BASE_URL variable or the page that is open."""
        base = os.environ.get("BASE_URL") or self.driver.current_url
        self.driver.get(urljoin(base, path) if base.startswith("http") else path)

    def find(self, locator: Locator) -> WebElement:
        return self.wait.until(EC.visibility_of_element_located(locator))

    def type(self, locator: Locator, text: str) -> None:
        element = self.find(locator)
        element.clear()
        element.send_keys(text)

    def click(self, locator: Locator) -> None:
        self.wait.until(EC.element_to_be_clickable(locator)).click()

    def wait_for_text(self, locator: Locator, text: str) -> bool:
        return self.wait.until(EC.text_to_be_present_in_element(locator, text))

${body}`;
}

/**
 * Test files for a Selenium Python project that this tool did not create: next to its tests,
 * with its driver fixture or its test classes, importing from its page folder.
 */
export function ownPythonTestFiles(layout: import('./layout.ts').OwnPythonLayout, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const testCases = expandData(cases);
  const pyConfig: ProjectConfig = { ...config, framework: 'selenium', language: 'python' };
  return withLibrary(config.elements, config.methods, () => {
    const files: PlannedFile[] = [];
    const notes: string[] = [];
    const taken = new Set<string>();
    const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name;
    const ours = (file: string, content: string) => {
      const current = existing(file);
      if (current !== null && !current.includes(ownFileMarker))
        throw new Error(`${file} is already in the project and is not from qa-initializr. Rename it, then add the test cases again.`);
      taken.add(file.toLowerCase());
      files.push({ path: file, content });
    };
    const free = (make: (suffix: string) => string) => {
      for (let n = 1; ; n++) {
        const file = make(n === 1 ? '' : `_${n}`);
        if (!taken.has(file.toLowerCase()) && existing(file) === null) {
          taken.add(file.toLowerCase());
          return file;
        }
      }
    };
    const mod = layout.pagesModule;
    ours(join(layout.pagesDir, 'steps_page.py'), ownPythonStepsPage());
    for (const file of libraryFiles(pyConfig)) {
      const content = file.content
        .replace('from pages import elements', `from ${mod} import elements`)
        .replace('from pages.steps_page import StepsPage', `from ${mod}.steps_page import StepsPage`);
      ours(join(layout.pagesDir, file.path.slice(file.path.lastIndexOf('/') + 1)), content.replace(/^("""[^\n]*""")/, `$1\n# Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.`));
    }
    const skipped = testCases.filter(hasNotes).length;
    if (skipped)
      notes.push(`${skipped === 1 ? 'One test case has' : `${skipped} test cases have`} notes that still need code, so ${skipped === 1 ? 'it is' : 'they are'} marked to skip until you replace the notes with steps.`);
    const style = layout.style;
    for (const testCase of testCases) {
      const name = snakeOf(testCase.title);
      const folder = folderFor('python', testCase.folder);
      // The folders may not be packages, where two files cannot have the same name: the name has the folder too.
      const file = free(n => inFolder(homeOf(layout.testsDir, layout.foldersDir, folder), folder, `test_${folder ? `${folder.replace(/\//g, '_')}_` : ''}${name}${n}.py`));
      const use = libraryUse(testCase.steps);
      const notesToo = hasNotes(testCase);
      const libNames = [...(use.elements ? ['elements'] : []), ...(use.methods ? ['methods'] : [])];
      const needsPytest = notesToo || tagsOf(testCase).length > 0 || style.kind === 'none' || (style.kind === 'class' && style.decorators.length > 0);
      const head = [
        `"""${pyDoc(testCase.title)}. Written by ${ownFileMarker} from a test case."""`,
        ...(needsPytest ? ['import pytest'] : []),
        ...(style.kind === 'none' ? ['from selenium import webdriver'] : []),
        ...(usesTarget(testCase) ? ['from selenium.webdriver.common.by import By  # noqa: F401'] : []),
        '',
        ...(libNames.length ? [`from ${mod} import ${libNames.join(', ')}`] : []),
        `from ${mod}.steps_page import StepsPage`,
        ...(style.kind === 'class' && style.base ? [`from ${style.base.module} import ${style.base.name}`] : []),
      ];
      const skip = (notesToo ? `@pytest.mark.skip(reason=${dq(needsCodeReason)})\n` : '') + pyTags(testCase);
      let body: string;
      if (style.kind === 'class') {
        body = `${style.decorators.map(d => `${d}\n`).join('')}class Test${pascalOf(testCase.title)}${style.base ? `(${style.base.name})` : ''}:
    ${skip.replace(/\n/g, '\n    ')}def test_${name}(self) -> None:
        """${pyDoc(testCase.title)}"""
        steps = StepsPage(${style.driver})
${writeSteps(testCase.steps, { lang: 'py', condition: seCondition('py'), nextPage: seNextPage('py'), step: (step, scope) => commented(step, seStep('py', step, scope), '#') }, '        ')}
`;
      } else {
        const fixture = style.kind === 'fixture' ? style.fixture : 'driver';
        const own = style.kind === 'none' ? `@pytest.fixture\ndef driver():\n    browser = webdriver.Chrome()\n    yield browser\n    browser.quit()\n\n\n` : '';
        body = `${own}${skip}def test_${name}(${fixture}) -> None:
    """${pyDoc(testCase.title)}"""
    steps = StepsPage(${fixture})
${writeSteps(testCase.steps, { lang: 'py', condition: seCondition('py'), nextPage: seNextPage('py'), step: (step, scope) => commented(step, seStep('py', step, scope), '#') }, '    ')}
`;
      }
      files.push({ path: file, content: `${head.join('\n')}\n\n\n${body}` });
    }
    const tags = [...new Set(testCases.flatMap(tagsOf))];
    if (tags.length)
      notes.push(markersNote(tags));
    if (style.kind === 'none')
      notes.push('No driver fixture or test class was found, so each test opens Chrome itself. Change it to use your own fixture, if you have one.');
    return { files, notes };
  });
}

// ---------- Projects of their own: C#, JavaScript, TypeScript and Ruby ----------

/** Writes the files of a project of its own: shared ones only when they are from qa-initializr, tests under free names. */
function ownWriter(existing: (path: string) => string | null) {
  const files: PlannedFile[] = [];
  const taken = new Set<string>();
  return {
    files,
    ours(path: string, content: string) {
      const current = existing(path);
      if (current !== null && !current.includes(ownFileMarker))
        throw new Error(`${path} is already in the project and is not from qa-initializr. Rename it, then add the test cases again.`);
      taken.add(path.toLowerCase());
      files.push({ path, content });
    },
    free(make: (suffix: string) => string) {
      for (let n = 1; ; n++) {
        const path = make(n === 1 ? '' : `${n}`);
        if (!taken.has(path.toLowerCase()) && existing(path) === null) {
          taken.add(path.toLowerCase());
          return path;
        }
      }
    },
  };
}

const skipNote = (testCases: TestCase[]) => {
  const skipped = testCases.filter(hasNotes).length;
  return skipped ? [`${skipped === 1 ? 'One test case has' : `${skipped} test cases have`} notes that still need code, so ${skipped === 1 ? 'it is' : 'they are'} marked to skip until you replace the notes with steps.`] : [];
};
const joinDir = (dir: string, name: string) => dir ? `${dir}/${name}` : name;
/** A relative module path from one folder to a file, such as ../pages/StepsPage. */
function relativeModule(fromDir: string, toPath: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const to = toPath.split('/');
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same])
    same++;
  const up = from.length - same;
  return `${up ? '../'.repeat(up) : './'}${to.slice(same).join('/')}`;
}

// C#

/** C# with a namespace block, which every C# version reads. */
const csNamespace = (namespace: string, body: string) => `namespace ${namespace}\n{\n${body.trimEnd()}\n}\n`;

function ownCsharpStepsPage(namespace: string): string {
  const helper = helpers.seleniumCsharp;
  const body = helper.slice(helper.indexOf('    // The option is picked here'), helper.lastIndexOf('}'));
  return `using System;
using System.Collections.Generic;
using System.Linq;
using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;

${csNamespace(namespace, `// Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.
/// <summary>The steps that test cases from ${ownFileMarker} use. They wait for each element.</summary>
public class StepsPage
{
    protected IWebDriver Driver { get; }
    protected WebDriverWait Wait { get; }

    public StepsPage(IWebDriver driver)
    {
        Driver = driver;
        Wait = new WebDriverWait(driver, TimeSpan.FromSeconds(10));
        Wait.IgnoreExceptionTypes(typeof(NoSuchElementException), typeof(StaleElementReferenceException));
    }

    /// <summary>Opens an address, or a path against the BASE_URL variable or the page that is open.</summary>
    public void OpenPath(string path)
    {
        var baseUrl = Environment.GetEnvironmentVariable("BASE_URL");
        if (string.IsNullOrEmpty(baseUrl))
            baseUrl = Driver.Url;
        Driver.Navigate().GoToUrl(Uri.TryCreate(baseUrl, UriKind.Absolute, out var start) && start.Scheme.StartsWith("http") ? new Uri(start, path).AbsoluteUri : path);
    }

    protected IWebElement Find(By locator) => Wait.Until(d =>
    {
        var element = d.FindElement(locator);
        return element.Displayed ? element : null;
    })!;

    protected void Type(By locator, string text)
    {
        var element = Find(locator);
        element.Clear();
        element.SendKeys(text);
    }

    protected void Click(By locator) => Find(locator).Click();

    protected bool WaitForText(By locator, string text) => Wait.Until(d => d.FindElement(locator).Text.Contains(text));

    public void ClickOn(By locator) => Click(locator);

    public void Fill(By locator, string text) => Type(locator, text);

${body.trimEnd()}
}`)}`;
}

/** The checks of a test in the runner's words: Assert.That(x, Is.True) for NUnit. */
const csAssert = (code: string, runner: 'nunit' | 'xunit' | 'mstest' | 'none') => runner === 'nunit' ? code
  : code.replace(/Assert\.That\((.*), Is\.True\);/g, runner === 'xunit' ? 'Assert.True($1);' : runner === 'mstest' ? 'Assert.IsTrue($1);' : 'if (!($1)) throw new Exception("The check of a step failed.");');

export function ownCsharpTestFiles(layout: import('./layout.ts').OwnCsharpLayout, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const testCases = expandData(cases);
  const csConfig: ProjectConfig = { ...config, framework: 'selenium', language: 'csharp' };
  return withLibrary(config.elements, config.methods, () => {
    const out = ownWriter(existing);
    const notes = skipNote(testCases);
    const pagesNs = layout.pagesNamespace;
    out.ours(joinDir(layout.pagesDir, 'StepsPage.cs'), ownCsharpStepsPage(pagesNs));
    // Elements and Methods, in the namespace of the page objects. Methods check with an exception of their own,
    // as page objects may be in a project without the test runner.
    for (const file of libraryFiles(csConfig)) {
      const [usings, rest] = [file.content.slice(0, file.content.indexOf('namespace ')), file.content.slice(file.content.indexOf('\n', file.content.indexOf('namespace ')) + 1)];
      const content = `using System;\n${usings.replace('using NUnit.Framework;\n', '')}${csNamespace(pagesNs, `// Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.\n${csAssert(rest, 'none')}`)}`;
      out.ours(joinDir(layout.pagesDir, file.path.slice(file.path.lastIndexOf('/') + 1)), content);
    }
    const runner = layout.runner;
    const base = layout.base;
    for (const testCase of testCases) {
      const folder = folderFor('csharp', testCase.folder);
      const path = out.free(n => inFolder(homeOf(layout.testsDir, layout.foldersDir, folder), folder, `${pascalOf(testCase.title)}${n}Tests.cs`));
      const className = path.slice(path.lastIndexOf('/') + 1, -'.cs'.length);
      const notesToo = hasNotes(testCase);
      const usings = [
        { nunit: 'NUnit.Framework', xunit: 'Xunit', mstest: 'Microsoft.VisualStudio.TestTools.UnitTesting' }[runner],
        'System', 'OpenQA.Selenium',
        ...(base ? [] : ['OpenQA.Selenium.Chrome']),
        ...(pagesNs !== layout.testsNamespace ? [pagesNs] : []),
        ...(base && base.namespace && base.namespace !== layout.testsNamespace && base.namespace !== pagesNs ? [base.namespace] : []),
      ];
      const ownDriver = base ? '' : {
        nunit: '    private IWebDriver driver = null!;\n\n    [SetUp]\n    public void OpenBrowser() => driver = new ChromeDriver();\n\n    [TearDown]\n    public void CloseBrowser()\n    {\n        driver?.Quit();\n        driver?.Dispose();\n    }\n\n',
        xunit: '    private readonly IWebDriver driver = new ChromeDriver();\n\n    public void Dispose()\n    {\n        driver.Quit();\n        driver.Dispose();\n    }\n\n',
        mstest: '    private IWebDriver driver = null!;\n\n    [TestInitialize]\n    public void OpenBrowser() => driver = new ChromeDriver();\n\n    [TestCleanup]\n    public void CloseBrowser()\n    {\n        driver?.Quit();\n        driver?.Dispose();\n    }\n\n',
      }[runner];
      const attributes = [...layout.attributes, ...tagsOf(testCase).map(t => ({ nunit: `[Category("${t}")]`, xunit: `[Trait("Category", "${t}")]`, mstest: `[TestCategory("${t}")]` })[runner])];
      if (runner === 'mstest' && !attributes.some(a => /^\[\s*TestClass\b/.test(a)))
        attributes.unshift('[TestClass]');
      const ctor = layout.ctor;
      const head = `public class ${className}${ctor?.primary ? `(${ctor.params})` : ''}${base ? ` : ${base.name}${ctor?.primary && ctor.baseArgs ? `(${ctor.baseArgs})` : ''}` : runner === 'xunit' ? ' : IDisposable' : ''}`;
      const explicit = ctor && !ctor.primary ? `    public ${className}(${ctor.params}) : base(${ctor.baseArgs})\n    {\n    }\n\n` : '';
      const testAttribute = {
        nunit: `    [Test(Description = ${dq(testCase.title)})]${notesToo ? `\n    [Ignore(${dq(needsCodeReason)})]` : ''}`,
        xunit: `    [Fact(DisplayName = ${dq(testCase.title)}${notesToo ? `, Skip = ${dq(needsCodeReason)}` : ''})]`,
        mstest: `    [TestMethod]\n    [Description(${dq(testCase.title)})]${notesToo ? '\n    [Ignore]' : ''}`,
      }[runner];
      const steps = writeSteps(testCase.steps, { lang: 'cs', condition: seCondition('cs'), nextPage: seNextPage('cs'), step: (step, scope) => commented(step, seStep('cs', step, scope), '//') }, '        ');
      const body = `// Written by ${ownFileMarker} from a test case. Change it in Project home, or edit this file by hand.
/// <summary>${comment(testCase.title)}</summary>
${attributes.map(a => `${a}\n`).join('')}${head}
{
${explicit}${ownDriver}${testAttribute}
    public void ${pascalOf(testCase.title)}()
    {
        var steps = new StepsPage(${base?.driver ?? 'driver'});
${csAssert(steps, runner)}
    }
}`;
      out.files.push({ path, content: `${[...new Set(usings)].map(u => `using ${u};`).join('\n')}\n\n${csNamespace(packageIn(layout.testsNamespace, layout.foldersDir, folder), body)}` });
    }
    if (!base)
      notes.push('No base class with a driver was found, so each test opens Chrome itself. Change the test to extend your base class, if you have one.');
    return { files: out.files, notes };
  });
}

// JavaScript and TypeScript

/** CommonJS code as an ES module: require becomes import, module.exports becomes export. */
function asEsm(code: string, extension: boolean): string {
  // ES modules need the file's extension: on files of the project, and on files inside a package, such as selenium-webdriver/lib/select.
  const local = (spec: string) => (spec.startsWith('.') ? extension : !spec.startsWith('node:') && /^(@[^/]+\/)?[^/@.][^/]*\/./.test(spec)) && !/\.(js|mjs|cjs)$/.test(spec) ? `${spec}.js` : spec;
  return code
    .replace(/^const \{([^}]*)\} = require\('([^']+)'\);$/gm, (_, names, spec) => `import {${names.replace(/(\w+): (\w+)/g, '$1 as $2')}} from '${local(spec)}';`)
    .replace(/^const (\w+) = require\('([^']+)'\);$/gm, (_, name, spec) => spec.startsWith('.') ? `import * as ${name} from '${local(spec)}';` : `import ${name} from '${local(spec)}';`)
    .replace(/^module\.exports = \{([^}]*)\};$/gm, 'export {$1};');
}

function ownNodeStepsPage(typescript: boolean, esm: boolean, extension: boolean): string {
  const helper = typescript ? helpers.seleniumTs : helpers.seleniumJs;
  const body = helper.slice(helper.indexOf('  async select('), helper.lastIndexOf(typescript ? '}' : '}\n\nmodule.exports'));
  const t = (ts: string, js = '') => typescript ? ts : js;
  const code = `${typescript ? "import { Key, until, type Locator, type WebDriver, type WebElement } from 'selenium-webdriver';\nimport { Select } from 'selenium-webdriver/lib/select';" : "const { Key, until } = require('selenium-webdriver');\nconst { Select } = require('selenium-webdriver/lib/select');"}

// Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.
/** The steps that test cases from ${ownFileMarker} use. They wait for each element. */
${typescript ? 'export ' : ''}class StepsPage {
${t('  protected readonly driver: WebDriver;\n  protected readonly timeout = 10_000;\n\n  constructor(driver: WebDriver) {\n    this.driver = driver;\n  }', '  constructor(driver) {\n    this.driver = driver;\n    this.timeout = 10_000;\n  }')}

  /** Opens an address, or a path against the BASE_URL variable or the page that is open. */
  async openPath(path${t(': string')}) {
    const base = process.env.BASE_URL || (await this.driver.getCurrentUrl());
    await this.driver.get(/^https?:/.test(base) ? new URL(path, base).href : path);
  }

  async find(locator${t(': Locator')})${t(': Promise<WebElement>')} {
    const element = await this.driver.wait(until.elementLocated(locator), this.timeout);
    await this.driver.wait(until.elementIsVisible(element), this.timeout);
    return element;
  }

  async type(locator${t(': Locator')}, text${t(': string')}) {
    const element = await this.find(locator);
    await element.clear();
    await element.sendKeys(text);
  }

  async click(locator${t(': Locator')}) {
    await (await this.find(locator)).click();
  }

  async waitForText(locator${t(': Locator')}, text${t(': string')})${t(': Promise<boolean>')} {
    const element = await this.find(locator);
    await this.driver.wait(until.elementTextContains(element, text), this.timeout);
    return true;
  }

  async clickOn(locator${t(': Locator')}) {
    await this.click(locator);
  }

  async fill(locator${t(': Locator')}, text${t(': string')}) {
    await this.type(locator, text);
  }

${body.trimEnd()}
}
${typescript ? '' : '\nmodule.exports = { StepsPage };\n'}`;
  if (typescript && extension)
    return code.replace("from 'selenium-webdriver/lib/select'", "from 'selenium-webdriver/lib/select.js'");
  return !typescript && esm ? asEsm(code, true) : code;
}

export function ownNodeTestFiles(layout: import('./layout.ts').OwnNodeLayout, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const testCases = expandData(cases);
  const typescript = config.language === 'typescript';
  const ext = typescript ? 'ts' : 'js';
  const nodeConfig: ProjectConfig = { ...config, framework: 'selenium', language: typescript ? 'typescript' : 'javascript' };
  // ES module JavaScript needs .js on relative imports; TypeScript follows the tests of the project.
  const extension = typescript ? layout.jsExtension : layout.esm;
  const esm = typescript || layout.esm;
  return withLibrary(config.elements, config.methods, () => {
    const out = ownWriter(existing);
    const notes = skipNote(testCases);
    out.ours(joinDir(layout.pagesDir, `StepsPage.${ext}`), ownNodeStepsPage(typescript, esm, extension));
    for (const file of libraryFiles(nodeConfig)) {
      let content = `// Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.\n${file.content}`;
      if (!typescript && esm)
        content = asEsm(content, true);
      if (typescript && extension)
        content = content.replace(/from '(\.\/[^']+)'/g, "from '$1.js'");
      out.ours(joinDir(layout.pagesDir, file.path.slice(file.path.lastIndexOf('/') + 1)), content);
    }
    for (const testCase of testCases) {
      const folder = folderFor(config.language, testCase.folder);
      const testsDir = homeOf(layout.testsDir, layout.foldersDir, folder);
      const mod = (file: string) => {
        const spec = relativeModule(inFolder(testsDir, folder, ''), file);
        return extension ? `${spec}.js` : spec;
      };
      const path = out.free(n => inFolder(testsDir, folder, `${slugOf(testCase.title)}${n ? `-${n}` : ''}${layout.suffix}`));
      const use = libraryUse(testCase.steps);
      const lines: [string, string][] = [
        // [names, module]: names in braces, or "* as x", or a default name.
        ['assert', 'node:assert/strict'],
        [`{ ${[...(layout.driver ? [] : ['Builder']), ...(usesTarget(testCase) ? ['By'] : []), ...(typescript ? ['type WebDriver'] : [])].join(', ')} }`, 'selenium-webdriver'],
        ['{ StepsPage }', mod(joinDir(layout.pagesDir, 'StepsPage'))],
        ...(use.elements ? [['{ elements }', mod(joinDir(layout.pagesDir, 'Elements'))] as [string, string]] : []),
        ...(use.methods ? [['* as methods', mod(joinDir(layout.pagesDir, 'Methods'))] as [string, string]] : []),
        ...(layout.driver ? [[`{ ${layout.driver.name} }`, mod(layout.driver.module)] as [string, string]] : []),
      ].filter(([names]) => names !== '{  }') as [string, string][];
      const imports = lines.map(([names, spec]) => esm
        ? `import ${names} from '${spec}';`
        : names.startsWith('* as ') ? `const ${names.slice(5)} = require('${spec}');` : `const ${names.replace(/type \w+,? ?/g, '')} = require('${spec}');`).filter(line => !/^const \{\s*\} =/.test(line));
      const makeDriver = layout.driver ? `await ${layout.driver.name}()` : "await new Builder().forBrowser('chrome').build()";
      const steps = writeSteps(testCase.steps, { lang: 'js', condition: seCondition('js'), nextPage: seNextPage('js'), step: (step, scope) => commented(step, seStep('js', step, scope), '//') }, '    ');
      out.files.push({ path, content: `// ${comment(testCase.title)}. Written by ${ownFileMarker} from a test case.
${imports.join('\n')}

describe(${quoteFor('js')(mochaTitle(testCase))}, () => {
  let driver${typescript ? ': WebDriver | undefined' : ''};

  afterEach(async () => {
    await driver?.quit();
  });

  it${hasNotes(testCase) ? '.skip' : ''}(${quoteFor('js')(testCase.title)}, async () => {
    driver = ${makeDriver};
    const steps = new StepsPage(driver);
${steps}
  });
});
` });
    }
    if (!layout.driver)
      notes.push('No driver helper was found, so each test opens Chrome itself. Change it to use your own helper, if you have one.');
    return { files: out.files, notes };
  });
}

// Ruby

function ownRubyStepsPage(): string {
  const helper = helpers.seleniumRuby;
  const body = helper.slice(helper.indexOf('  def select('), helper.lastIndexOf('end'));
  return `require 'selenium-webdriver'
require 'uri'

# Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.
# The steps that test cases from ${ownFileMarker} use. They wait for each element.
class StepsPage
  def initialize(driver)
    @driver = driver
    @wait = Selenium::WebDriver::Wait.new(
      timeout: 10,
      ignore: [Selenium::WebDriver::Error::NoSuchElementError, Selenium::WebDriver::Error::StaleElementReferenceError]
    )
  end

  # Opens an address, or a path against the BASE_URL variable or the page that is open.
  def open(path)
    base = ENV['BASE_URL'].to_s.empty? ? @driver.current_url : ENV['BASE_URL']
    @driver.navigate.to(base.start_with?('http') ? URI.join(base, path).to_s : path)
  end

  def find(locator)
    @wait.until do
      element = @driver.find_element(*locator)
      element if element.displayed?
    end
  end

  def type(locator, text)
    element = find(locator)
    element.clear
    element.send_keys(text)
  end

  def click(locator)
    find(locator).click
  end

  def text_present?(locator, text)
    @wait.until { @driver.find_element(*locator).text.include?(text) }
  end

${body.trimEnd()}
end
`;
}

export function ownRubyTestFiles(layout: import('./layout.ts').OwnRubyLayout, config: ProjectConfig, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const testCases = expandData(cases);
  const rbConfig: ProjectConfig = { ...config, framework: 'selenium', language: 'ruby' };
  return withLibrary(config.elements, config.methods, () => {
    const out = ownWriter(existing);
    const notes = skipNote(testCases);
    out.ours(joinDir(layout.pagesDir, 'steps_page.rb'), ownRubyStepsPage());
    for (const file of libraryFiles(rbConfig))
      out.ours(joinDir(layout.pagesDir, file.path.slice(file.path.lastIndexOf('/') + 1)), `# Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.\n${file.content}`);
    for (const testCase of testCases) {
      const folder = folderFor('ruby', testCase.folder);
      const specDir = homeOf(layout.specDir, layout.foldersDir, folder);
      const rel = (name: string) => relativeModule(inFolder(specDir, folder, ''), joinDir(layout.pagesDir, name));
      const path = out.free(n => inFolder(specDir, folder, `${snakeOf(testCase.title)}${n ? `_${n}` : ''}_spec.rb`));
      const use = libraryUse(testCase.steps);
      const driver = layout.driver ?? 'driver';
      const steps = writeSteps(testCase.steps, { lang: 'rb', condition: seCondition('rb'), nextPage: seNextPage('rb'), step: (step, scope) => commented(step, seStep('rb', step, scope), '#') }, '    ');
      out.files.push({ path, content: `# ${comment(testCase.title)}. Written by ${ownFileMarker} from a test case.
${layout.requires.map(r => `${r}\n`).join('')}${layout.driver ? '' : "require 'selenium-webdriver'\n"}require_relative '${rel('steps_page')}'
${use.elements ? `require_relative '${rel('elements')}'\n` : ''}${use.methods ? `require_relative '${rel('methods')}'\n` : ''}
RSpec.describe ${quoteFor('rb')(testCase.title)}${rspecTags(testCase)} do
${layout.driver ? '' : '  let(:driver) { Selenium::WebDriver.for(:chrome) }\n  after { driver.quit }\n'}  let(:steps) { StepsPage.new(${driver}) }

  it ${quoteFor('rb')(testCase.title)}${hasNotes(testCase) ? `, skip: ${quoteFor('rb')(needsCodeReason)}` : ''} do
${steps}
  end
end
` });
    }
    if (!layout.driver)
      notes.push('No driver was found in spec_helper or the support files, so each spec opens Chrome itself. Change it to use your own driver, if you have one.');
    return { files: out.files, notes };
  });
}

// ---------- Playwright projects of their own ----------

/** A library file that this tool wrote: with the marker, or as libraryFiles writes it. */
const toolLibrary = (content: string) => content.includes(ownFileMarker) || /The named elements of the test cases|Steps with a name, that test cases call/.test(content);

/**
 * Writes the tests that this tool writes for its own Playwright projects, then moves them to the
 * folders of a project of its own and changes them to fit it: `move` gives the new path of a file,
 * and `change` its new content.
 */
/** The new place of a generated test: in the tests folder of the project, or with its folder next to the project's own. */
const movedTest = (layout: { testsDir: string, foldersDir?: string }, name: string) => joinDir(homeOf(layout.testsDir, layout.foldersDir, name.includes('/') ? name : ''), name);

function movedTests(config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null,
  move: (path: string) => string, change: (content: string, path: string, library: boolean) => string, marker: string): GeneratedTests {
  const generated = testCaseFiles({ ...config, pattern: 'pom' }, combo, cases, generatedPath => existing(move(generatedPath)), true);
  // A project of its own closes its browser in its own way.
  const files = generated.files.filter(f => f.path !== 'Support/Screenshots.cs').map(file => {
    const to = move(file.path);
    const library = /(^|\/)(Elements|Methods|elements|methods)\.\w+$/.test(file.path);
    const current = existing(to);
    if (library && current !== null && !toolLibrary(current))
      throw new Error(`${to} is already in the project and is not from qa-initializr. Rename it, then add the test cases again.`);
    let content = change(file.content, to, library);
    if (library && !content.includes(ownFileMarker))
      content = `${marker} Written by ${ownFileMarker}. Change the test cases in Project home, or edit this file by hand.\n${content}`;
    return { path: to, content };
  });
  return { files, notes: generated.notes };
}

export function ownPlaywrightJavaFiles(layout: OwnJavaLayout, config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  if (layout.runner === 'junit4')
    throw new Error('This project runs its tests with JUnit 4. Playwright tests can be added to projects with JUnit 5 or TestNG.');
  const root = 'src/test/java/com/example/';
  const move = (file: string) => file.startsWith(`${root}tests/`) ? movedTest(layout, file.slice(`${root}tests/`.length))
    : file.startsWith(`${root}pages/`) ? joinDir(layout.pagesDir, file.slice(`${root}pages/`.length)) : file;
  const packageLine = (pkg: string) => pkg ? `package ${pkg};` : '';
  const folderNotes: string[] = [];
  // The tests open their own browser here, so only the packages matter.
  const testCases = withoutHiddenPackages({ ...layout, base: null }, cases, existing, folderNotes);
  const testng = layout.runner === 'testng';
  const result = movedTests(config, combo, testCases, existing, move, (content, _path, library) => {
    const folder = /^package com\.example\.tests\.([\w.]+);/m.exec(content)?.[1];
    content = content
      .replace(/^package com\.example\.pages;/m, packageLine(layout.pagesPackage))
      .replace(/^package com\.example\.tests(?:\.[\w.]+)?;/m, packageLine(packageIn(layout.testsPackage, layout.foldersDir, (folder ?? '').replace(/\./g, '/'))))
      .replace(/^import com\.example\.pages\.(\w+);\n/gm, (_, name) => layout.pagesPackage && (folder || layout.pagesPackage !== layout.testsPackage) ? `import ${layout.pagesPackage}.${name};\n` : '')
      .replace(/^import com\.example\.support\.\w+;\n/gm, '');
    if (library)
      return content;
    // One browser, Chromium, and the address from BASE_URL: the project has no BrowserFactory or Settings of this tool.
    content = content
      .replace(/@ParameterizedTest\(name = "\{0\}"\)\n\s*@MethodSource\("com\.example\.support\.Settings#browsers"\)\n(\s*)void (\w+)\(String browserName\) \{/, '@Test\n$1void $2() {')
      .replace('BrowserFactory.launch(playwright, browserName)', 'playwright.chromium().launch()')
      .replace('Settings.baseUrl()', 'System.getenv("BASE_URL")')
      .replace('import org.junit.jupiter.params.ParameterizedTest;\nimport org.junit.jupiter.params.provider.MethodSource;\n', 'import org.junit.jupiter.api.Test;\n');
    if (testng) {
      const title = /^@DisplayName\((".*")\)$/m.exec(content)?.[1] ?? '""';
      const groups = [...content.matchAll(/^@Tag\(("\w+")\)$/gm)].map(m => m[1]);
      content = content
        .replace(/^import org\.junit\.jupiter\.api\.(AfterAll|AfterEach|BeforeAll|Disabled|DisplayName|Tag|Test);\n/gm, '')
        .replace(/^@Tag\(.*\)\n/gm, '')
        .replace(/^@DisplayName\(.*\)\nclass /m, 'public class ')
        .replace('private static Playwright playwright;', 'private Playwright playwright;')
        .replace('@BeforeAll\n  static void', '@BeforeClass(alwaysRun = true)\n  public void')
        .replace('@AfterAll\n  static void', '@AfterClass(alwaysRun = true)\n  public void')
        .replace('@AfterEach\n  void', '@AfterMethod(alwaysRun = true)\n  public void')
        .replace(/(?:@Disabled\(.*\)\n\s*)?@Test\n(\s*)void /, (m, indent) => `@Test(${m.startsWith('@Disabled') ? 'enabled = false, ' : ''}description = ${title}${groups.length ? `, groups = {${groups.join(', ')}}` : ''})\n${indent}public void `);
      const imports = ['org.testng.annotations.AfterClass', 'org.testng.annotations.AfterMethod', 'org.testng.annotations.BeforeClass', 'org.testng.annotations.Test'].map(i => `import ${i};\n`).join('');
      const end = content.indexOf('\n', content.lastIndexOf('\nimport ') + 1) + 1;
      content = `${content.slice(0, end)}${imports}${content.slice(end)}`;
    }
    return content;
  }, '//');
  return { files: result.files, notes: [...folderNotes, ...result.notes, 'Each test starts Playwright and Chromium itself, and opens the address in the BASE_URL variable for relative paths.'] };
}

export function ownPlaywrightCsharpFiles(layout: import('./layout.ts').OwnCsharpLayout, config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  if (layout.runner !== 'nunit')
    throw new Error(`This project runs its tests with ${layout.runner === 'xunit' ? 'xUnit' : 'MSTest'}. Playwright tests can be added to C# projects with NUnit.`);
  const move = (file: string) => file.startsWith('Tests/') ? movedTest(layout, file.slice('Tests/'.length))
    : file.startsWith('Pages/') ? joinDir(layout.pagesDir, file.slice('Pages/'.length)) : file;
  const namespaceLine = (ns: string) => ns ? `namespace ${ns};` : '';
  const result = movedTests(config, combo, cases, existing, move, (content, _path, library) => {
    content = content
      .replace(/^namespace QaTests\.Pages;/m, namespaceLine(layout.pagesNamespace))
      .replace(/^namespace QaTests\.Tests(\.[\w.]+)?;/m, (_, folder = '') => namespaceLine(packageIn(layout.testsNamespace, layout.foldersDir, folder.slice(1).replace(/\./g, '/'))))
      .replace(/^using QaTests\.Pages;\n/m, layout.pagesNamespace && layout.pagesNamespace !== layout.testsNamespace ? `using ${layout.pagesNamespace};\n` : '')
      .replace(/^using QaTests\.Support;\n/m, '');
    if (library)
      return content;
    return content
      .replace('        await Screenshots.SaveOnFailureAsync(_context);\n', '')
      .replace(/^using Microsoft\.Playwright;\n/m, 'using System;\nusing System.Threading.Tasks;\nusing Microsoft.Playwright;\n')
      .replace(/\[TestFixtureSource\(typeof\(Settings\), nameof\(Settings\.Browsers\)\)\]\n((?:\[Category\(.*\)\]\n)*)public class (\w+)\(string browserName\)/, '$1public class $2')
      .replace('    private IBrowser _browser = null!;', '    private IPlaywright _playwright = null!;\n    private IBrowser _browser = null!;')
      .replace('_browser = await BrowserFactory.LaunchAsync(PlaywrightSetup.Playwright, browserName);', '_playwright = await Microsoft.Playwright.Playwright.CreateAsync();\n        _browser = await _playwright.Chromium.LaunchAsync();')
      .replace('BaseURL = Settings.BaseUrl', 'BaseURL = Environment.GetEnvironmentVariable("BASE_URL")')
      .replace('        await _browser.CloseAsync();\n', '        await _browser.CloseAsync();\n        _playwright.Dispose();\n');
  }, '//');
  return { files: result.files, notes: [...result.notes, 'Each test starts Playwright and Chromium itself, and opens the address in the BASE_URL variable for relative paths.'] };
}

export function ownPlaywrightNodeFiles(layout: import('./layout.ts').OwnPlaywrightNodeLayout, config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const typescript = config.language === 'typescript';
  const ext = typescript ? 'ts' : 'js';
  const move = (file: string) => file.startsWith('tests/') ? movedTest(layout, file.slice('tests/'.length).replace(new RegExp(`\\.spec\\.${ext}$`), layout.suffix))
    : file.startsWith('pages/') ? joinDir(layout.pagesDir, file.slice('pages/'.length)) : file;
  const esmJs = !typescript && layout.esm;
  const extension = typescript ? layout.jsExtension : layout.esm;
  return movedTests(config, combo, cases, existing, move, (content, path, library) => {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    // Imports of the pages, from where the file is now.
    content = content.replace(/(['"])(?:\.\.\/)+pages\/(\w+)\1/g, (_, q, name) => `${q}${relativeModule(dir, joinDir(layout.pagesDir, name))}${q}`);
    if (!library && layout.fixture) {
      const fixture = relativeModule(dir, layout.fixture.module) + (extension ? '.js' : '');
      const names = layout.fixture.expect ? 'test, expect' : 'test';
      content = content
        .replace("import { test, expect } from '@playwright/test';", `import { ${names} } from '${fixture}';${layout.fixture.expect ? '' : "\nimport { expect } from '@playwright/test';"}`)
        .replace("const { test, expect } = require('@playwright/test');", `const { ${names} } = require('${fixture}');${layout.fixture.expect ? '' : "\nconst { expect } = require('@playwright/test');"}`);
    }
    if (esmJs)
      return asEsm(content, true);
    return typescript && extension ? content.replace(/from '(\.{1,2}\/[^']+?)(?<!\.js)'/g, "from '$1.js'") : content;
  }, '//');
}

export function ownPlaywrightPythonFiles(layout: import('./layout.ts').OwnPythonLayout, config: ProjectConfig, combo: Combo, cases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
  const move = (file: string) => file.startsWith('tests/') ? movedTest(layout, file.slice('tests/'.length))
    : file.startsWith('pages/') ? joinDir(layout.pagesDir, file.slice('pages/'.length)) : file;
  return movedTests(config, combo, cases, existing, move, content => content.replace(/^from pages import /gm, `from ${layout.pagesModule} import `), '#');
}
