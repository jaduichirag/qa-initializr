import type { Combo, PlannedFile, ProjectConfig } from './types.ts';

// ---------- The model ----------

export type StepAction = 'open' | 'click' | 'fill' | 'select' | 'check' | 'press' | 'expectText' | 'expectVisible' | 'expectUrl' | 'waitGone' | 'waitLoad' | 'note';

/** One step of a test case. `target` says which element, `value` what to type, pick or expect. */
export interface TestStep {
  action: StepAction;
  target?: string;
  value?: string;
}

export interface TestCase {
  title: string;
  steps: TestStep[];
}

interface ActionInfo {
  label: string;
  target: 'none' | 'required' | 'optional';
  value: string | null;
}

/** What each action needs. The page uses the same list. */
export const stepActions: Record<StepAction, ActionInfo> = {
  open: { label: 'Open page', target: 'none', value: 'Path or URL' },
  click: { label: 'Click', target: 'required', value: null },
  fill: { label: 'Fill in', target: 'required', value: 'Text' },
  select: { label: 'Select option', target: 'required', value: 'Option' },
  check: { label: 'Tick checkbox', target: 'required', value: null },
  press: { label: 'Press key', target: 'optional', value: 'Key, such as Enter' },
  expectText: { label: 'Expect text', target: 'optional', value: 'Text' },
  expectVisible: { label: 'Expect visible', target: 'required', value: null },
  expectUrl: { label: 'Expect URL contains', target: 'none', value: 'Part of the URL' },
  waitGone: { label: 'Wait until gone', target: 'required', value: null },
  waitLoad: { label: 'Wait for page load', target: 'none', value: null },
  note: { label: 'Note (needs code)', target: 'none', value: 'What the step does' },
};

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
export function validateTestCases(input: unknown): { testCases: TestCase[], errors: string[] } {
  const errors: string[] = [];
  if (input === undefined || input === null)
    return { testCases: [], errors };
  if (!Array.isArray(input))
    return { testCases: [], errors: ['testCases must be a list.'] };
  if (input.length > maxCases)
    errors.push(`There can be at most ${maxCases} test cases.`);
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
    if (raw.steps.length > maxSteps)
      errors.push(`${where} can have at most ${maxSteps} steps.`);
    const steps: TestStep[] = [];
    raw.steps.slice(0, maxSteps).forEach((s: any, j: number) => {
      const at = `${where} (${title || 'no title'}), step ${j + 1}`;
      const action = s?.action as StepAction;
      const info = stepActions[action];
      if (!info) {
        errors.push(`${at}: unknown action "${s?.action}". Use one of: ${Object.keys(stepActions).join(', ')}.`);
        return;
      }
      const target = typeof s.target === 'string' ? s.target.trim() : '';
      const value = typeof s.value === 'string' ? s.value : '';
      if (target.length > maxText || value.length > maxText)
        errors.push(`${at}: the target and value can have at most ${maxText} characters.`);
      if (info.target === 'required' && !target)
        errors.push(`${at}: "${info.label}" needs a target, such as label:Username or role:button:Log in.`);
      if (target) {
        const parsed = parseTarget(target);
        if (!parsed.value && parsed.by !== 'role')
          errors.push(`${at}: the target "${target}" is empty after "${parsed.by}:".`);
        if (parsed.by === 'role' && !/^[a-z]+$/.test(parsed.role ?? ''))
          errors.push(`${at}: "${target}" needs a role, such as role:button:Log in.`);
      }
      if (info.value && action !== 'press' && action !== 'expectText' && !value.trim() && action !== 'note')
        errors.push(`${at}: "${info.label}" needs a value (${info.value.toLowerCase()}).`);
      if (action === 'press' && !/^[A-Za-z0-9+]+$/.test(value.trim()))
        errors.push(`${at}: "Press key" needs a key name, such as Enter, Tab or ArrowDown.`);
      if (action === 'expectText' && !value)
        errors.push(`${at}: "Expect text" needs the text to look for.`);
      if (action === 'note' && !value.trim())
        errors.push(`${at}: a note needs text.`);
      const step: TestStep = { action };
      if (target && info.target !== 'none')
        step.target = target;
      if (info.value)
        step.value = action === 'press' ? value.trim() : value;
      steps.push(step);
    });
    if (title)
      testCases.push({ title, steps });
  });
  return { testCases, errors };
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
  const target = step.target ? targetLabel(step.target) : '';
  switch (step.action) {
    case 'open': return `Open ${step.value}`;
    case 'click': return `Click ${target}`;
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

/** A step's code with its description as a comment above it, so long locators stay readable. */
function described(step: TestStep, code: string, indent: string, mark: '//' | '#'): string {
  return step.action === 'note' ? `${indent}${code}` : `${indent}${mark} ${comment(describeStep(step))}\n${indent}${code}`;
}

const usesTarget = (testCase: TestCase) => testCase.steps.some(s => s.target || s.action === 'expectText');
const hasNotes = (testCase: TestCase) => testCase.steps.some(s => s.action === 'note');
const needsCodeReason = 'Some steps are notes that still need code.';

// ---------- Playwright locators ----------

function pwLocator(lang: 'js' | 'py' | 'java' | 'cs', page: string, text: string): string {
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
      if (lang === 'java')
        return `${page}.getByRole(AriaRole.${role.toUpperCase()}${t.value ? `, new Page.GetByRoleOptions().setName(${dq(t.value)})` : ''})`;
      return `${page}.GetByRole(AriaRole.${role[0].toUpperCase()}${role.slice(1)}${t.value ? `, new() { Name = ${dq(t.value)} }` : ''})`;
    }
  }
}

/** The element for a step, or the whole page body when an "Expect text" step has no target. */
const targetOrBody = (step: TestStep) => step.target || 'css:body';

function pwJsStep(step: TestStep, page = 'page'): string {
  const L = () => pwLocator('js', page, targetOrBody(step));
  const v = js(step.value ?? '');
  switch (step.action) {
    case 'open': return `await ${page}.goto(${v});`;
    case 'click': return `await ${L()}.click();`;
    case 'fill': return `await ${L()}.fill(${v});`;
    case 'select': return `await ${L()}.selectOption(${v});`;
    case 'check': return `await ${L()}.check();`;
    case 'press': return step.target ? `await ${L()}.press(${v});` : `await ${page}.keyboard.press(${v});`;
    case 'expectText': return `await expect(${L()}).toContainText(${v});`;
    case 'expectVisible': return `await expect(${L()}).toBeVisible();`;
    case 'expectUrl': return `await expect(${page}).toHaveURL(new RegExp(${js(escapeRegExp(step.value ?? ''))}));`;
    // Waits up to the test's time limit, as a loading spinner can take longer than an expect.
    case 'waitGone': return `await ${L()}.waitFor({ state: 'hidden' });`;
    case 'waitLoad': return `await ${page}.waitForLoadState('load');`;
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
  }
}

function pwPyStep(step: TestStep): string {
  const L = () => pwLocator('py', 'page', targetOrBody(step));
  const v = dq(step.value ?? '');
  switch (step.action) {
    case 'open': return `page.goto(${v})`;
    case 'click': return `${L()}.click()`;
    case 'fill': return `${L()}.fill(${v})`;
    case 'select': return `${L()}.select_option(${v})`;
    case 'check': return `${L()}.check()`;
    case 'press': return step.target ? `${L()}.press(${v})` : `page.keyboard.press(${v})`;
    case 'expectText': return `expect(${L()}).to_contain_text(${v})`;
    case 'expectVisible': return `expect(${L()}).to_be_visible()`;
    case 'expectUrl': return `expect(page).to_have_url(re.compile(re.escape(${v})))`;
    case 'waitGone': return `${L()}.wait_for(state="hidden")`;
    case 'waitLoad': return 'page.wait_for_load_state("load")';
    case 'note': return `# TODO: ${comment(step.value ?? '')}`;
  }
}

function pwJavaStep(step: TestStep): string {
  const L = () => pwLocator('java', 'page', targetOrBody(step));
  const v = dq(step.value ?? '');
  switch (step.action) {
    case 'open': return `page.navigate(${v});`;
    case 'click': return `${L()}.click();`;
    case 'fill': return `${L()}.fill(${v});`;
    case 'select': return `${L()}.selectOption(${v});`;
    case 'check': return `${L()}.check();`;
    case 'press': return step.target ? `${L()}.press(${v});` : `page.keyboard().press(${v});`;
    case 'expectText': return `assertThat(${L()}).containsText(${v});`;
    case 'expectVisible': return `assertThat(${L()}).isVisible();`;
    // Playwright sends the pattern text to JavaScript, which does not know Pattern.quote's \\Q...\\E.
    case 'expectUrl': return `assertThat(page).hasURL(Pattern.compile(${dq(escapeRegExp(step.value ?? ''))}));`;
    case 'waitGone': return `${L()}.waitFor(new Locator.WaitForOptions().setState(WaitForSelectorState.HIDDEN));`;
    case 'waitLoad': return 'page.waitForLoadState(LoadState.LOAD);';
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
  }
}

function pwCsStep(step: TestStep): string {
  const L = () => pwLocator('cs', '_page', targetOrBody(step));
  const v = dq(step.value ?? '');
  switch (step.action) {
    case 'open': return `await _page.GotoAsync(${v});`;
    case 'click': return `await ${L()}.ClickAsync();`;
    case 'fill': return `await ${L()}.FillAsync(${v});`;
    case 'select': return `await ${L()}.SelectOptionAsync(${v});`;
    case 'check': return `await ${L()}.CheckAsync();`;
    case 'press': return step.target ? `await ${L()}.PressAsync(${v});` : `await _page.Keyboard.PressAsync(${v});`;
    case 'expectText': return `await Expect(${L()}).ToContainTextAsync(${v});`;
    case 'expectVisible': return `await Expect(${L()}).ToBeVisibleAsync();`;
    case 'expectUrl': return `await Expect(_page).ToHaveURLAsync(new Regex(${dq(escapeRegExp(step.value ?? ''))}));`;
    case 'waitGone': return `await ${L()}.WaitForAsync(new() { State = WaitForSelectorState.Hidden });`;
    case 'waitLoad': return 'await _page.WaitForLoadStateAsync(LoadState.Load);';
    case 'note': return `// TODO: ${comment(step.value ?? '')}`;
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
function seStep(lang: SeLang, step: TestStep): string {
  const by = () => seBy(lang, targetOrBody(step));
  const v = lang === 'js' ? js(step.value ?? '') : lang === 'rb' ? ruby(step.value ?? '') : dq(step.value ?? '');
  const end = lang === 'py' || lang === 'rb' ? '' : ';';
  const aw = lang === 'js' ? 'await ' : '';
  const name = (java: string, py: string, cs: string, jsName: string, rb: string) => ({ java, py, cs, js: jsName, rb })[lang];
  const call = (method: string, ...args: string[]) => `${aw}steps.${method}(${args.join(', ')})`;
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
    case 'open': return call(name('openPath', 'open', 'OpenPath', 'openPath', 'open'), v) + end;
    case 'click': return call(name('clickOn', 'click', 'ClickOn', 'clickOn', 'click'), by()) + end;
    case 'fill': return call(name('fill', 'type', 'Fill', 'fill', 'type'), by(), v) + end;
    case 'select': return call(name('select', 'select', 'Select', 'select', 'select'), by(), v) + end;
    case 'check': return call(name('check', 'check', 'Check', 'check', 'check'), by()) + end;
    case 'press': {
      const key = lang === 'cs' ? dq(step.value ?? '') : lang === 'rb' ? `:${seleniumKey(step.value ?? '').toLowerCase()}` : lang === 'js' ? js(seleniumKey(step.value ?? '')) : dq(seleniumKey(step.value ?? ''));
      return call(name('press', 'press', 'Press', 'press', 'press'), by(), key) + end;
    }
    case 'expectText': return check(name('hasText', 'has_text', 'HasText', 'hasText', 'text_present?'), by(), v);
    case 'expectVisible': return check(name('isVisible', 'is_visible', 'IsVisible', 'isVisible', 'visible?'), by());
    case 'expectUrl': return check(name('urlContains', 'url_contains', 'UrlContains', 'urlContains', 'url_contains?'), v);
    case 'waitGone': return call(name('waitUntilGone', 'wait_until_gone', 'WaitUntilGone', 'waitUntilGone', 'wait_until_gone'), by()) + end;
    case 'waitLoad': return call(name('waitForPageLoad', 'wait_for_page_load', 'WaitForPageLoad', 'waitForPageLoad', 'wait_for_page_load')) + end;
    case 'note': return `${lang === 'py' || lang === 'rb' ? '#' : '//'} TODO: ${comment(step.value ?? '')}`;
  }
}

// ---------- Helper files ----------

/** The wait methods of StepsPage, also added to a StepsPage made by an older version. */
const helperWaits = {
  seleniumJava: `
  /** Waits until the element is hidden or removed, such as a loading spinner. */
  public void waitUntilGone(By locator) {
    wait.until(ExpectedConditions.invisibilityOfElementLocated(locator));
  }

  /** Waits until the browser has loaded the page. */
  public void waitForPageLoad() {
    wait.until(d -> "complete".equals(((org.openqa.selenium.JavascriptExecutor) d).executeScript("return document.readyState")));
  }
`,
  seleniumPython: `
    def wait_until_gone(self, locator: Locator) -> None:
        """Waits until the element is hidden or removed, such as a loading spinner."""
        self.wait.until(EC.invisibility_of_element_located(locator))

    def wait_for_page_load(self) -> None:
        """Waits until the browser has loaded the page."""
        self.wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
`,
  seleniumCsharp: `
    /// <summary>Waits until the element is hidden or removed, such as a loading spinner.</summary>
    public void WaitUntilGone(By locator) => Wait.Until(d =>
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

    /// <summary>Waits until the browser has loaded the page.</summary>
    public void WaitForPageLoad() =>
        Wait.Until(d => ((IJavaScriptExecutor)d).ExecuteScript("return document.readyState")?.ToString() == "complete");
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
`,
};

const helpers = {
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
${helperWaits.seleniumJava}}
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
${helperWaits.seleniumPython}`,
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
${helperWaits.seleniumCsharp}}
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
${helperWaits.seleniumTs}}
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
${helperWaits.seleniumJs}}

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
${helperWaits.seleniumRuby}end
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

${bddWaitSteps(ts).trimStart()}
Then('the URL contains {string}', async ({ page }, part${type('string')}) => {
  await expect(page).toHaveURL(new RegExp(part.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')));
});
`;
}

/** The wait steps of the BDD step file, also added to a step file made by an older version. */
function bddWaitSteps(ts: boolean): string {
  const type = (t: string) => ts ? `: ${t}` : '';
  return `
When('I wait until {string} is gone', async ({ page }, target${type('string')}) => {
  await locate(page, target).waitFor({ state: 'hidden' });
});

When('I wait for the page to load', async ({ page }) => {
  await page.waitForLoadState('load');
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
    case 'note': return `# TODO: ${comment(step.value ?? '')}`;
  }
}

// ---------- Keyword-driven: CSV rows and the object repository ----------

const keywordOf: Partial<Record<StepAction, string>> = {
  open: 'open', click: 'click', fill: 'type', select: 'select', check: 'check', press: 'press',
  expectText: 'verifyContains', expectVisible: 'verifyVisible', expectUrl: 'verifyUrl',
  waitGone: 'waitUntilGone', waitLoad: 'waitForPageLoad',
};

/** The keywords that generated rows can use, as the keyword-driven template defines them. */
export const generatedKeywords = ['open', 'type', 'click', 'select', 'check', 'press', 'verifyText', 'verifyContains', 'verifyVisible', 'verifyUrl', 'waitUntilGone', 'waitForPageLoad'];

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
export function testCaseFiles(config: ProjectConfig, combo: Combo, testCases: TestCase[], existing: (path: string) => string | null): GeneratedTests {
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
  const add = (path: string, content: string) => files.push({ path, content });
  /** A shared helper file: added once, never changed when the project already has it. */
  const usesWaits = testCases.some(c => c.steps.some(s => s.action === 'waitGone' || s.action === 'waitLoad'));
  /**
   * A shared helper file: added once. When the project has it from an older version without the
   * wait steps, and the new test cases use them, the waits are added to it.
   */
  const helper = (path: string, content: string, waits?: { has: RegExp, snippet: string, at: 'class-end' | 'ruby-end' | 'file-end' }) => {
    if (taken.has(path.toLowerCase()))
      return;
    const current = existing(path);
    if (current === null) {
      taken.add(path.toLowerCase());
      add(path, content);
      return;
    }
    if (!waits || !usesWaits || waits.has.test(current))
      return;
    const merged = addToHelper(current, waits.snippet, waits.at);
    taken.add(path.toLowerCase());
    if (merged === null)
      notes.push(`${path} is from an older version and has no wait steps. Add them by hand:\n${waits.snippet.trim()}`);
    else
      add(path, merged);
  };
  const skipped = testCases.filter(hasNotes).length;
  if (skipped)
    notes.push(`${skipped === 1 ? 'One test case has' : `${skipped} test cases have`} notes that still need code, so ${skipped === 1 ? 'it is' : 'they are'} marked to skip until you replace the notes with steps.`);

  const node = config.language === 'typescript' || config.language === 'javascript';
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';

  if (config.framework === 'playwright' && node) {
    if (config.pattern === 'keyword-driven') {
      const repoPath = 'object-repository/locators.json';
      let repository: Record<string, unknown> = {};
      try {
        repository = JSON.parse(existing(repoPath) ?? '{}');
      } catch {
        notes.push(`${repoPath} is not valid JSON, so the new locators are in a new file instead. Copy them into it.`);
      }
      const added: Record<string, unknown> = {};
      for (const testCase of testCases) {
        const slug = slugOf(testCase.title);
        const names = new Map<string, string>();
        const rows = ['keyword,target,value,description'];
        testCase.steps.forEach(step => {
          let targetName = '';
          if (step.target) {
            targetName = names.get(step.target) ?? '';
            if (!targetName) {
              const base = `${slug}.${camelOf(parseTarget(step.target).value || parseTarget(step.target).role || 'element')}`;
              targetName = base;
              for (let n = 2; targetName in repository || targetName in added; n++)
                targetName = `${base}${n}`;
              names.set(step.target, targetName);
              added[targetName] = elementDef(step.target);
            }
          }
          if (step.action === 'note') {
            rows.push(['note', '', '', `TODO: ${step.value}`].map(csvCell).join(','));
            return;
          }
          const keyword = step.action === 'expectText' && !step.target ? 'verifyContains' : keywordOf[step.action]!;
          if (step.action === 'expectText' && !step.target) {
            const bodyName = `${slug}.page`;
            added[bodyName] = { css: 'body' };
            targetName = bodyName;
          }
          rows.push([keyword, targetName, step.value ?? '', describeStep(step)].map(csvCell).join(','));
        });
        add(free(n => `test-cases/${slug}${n ? `-${n}` : ''}.csv`), rows.join('\n') + '\n');
      }
      add(repoPath, JSON.stringify({ ...repository, ...added }, null, 2) + '\n');
      const actions = existing(`keywords/actions.${ext}`);
      if (actions !== null) {
        const used = new Set(testCases.flatMap(c => c.steps.map(s => s.action === 'expectText' ? 'verifyContains' : keywordOf[s.action])).filter(Boolean) as string[]);
        const missing = [...used].filter(k => !new RegExp(`\\b${k}\\s*:`).test(actions));
        if (missing.length)
          notes.push(`keywords/actions.${ext} does not have these keywords yet: ${missing.join(', ')}. Add them there, or the rows that use them fail.`);
      }
      if (testCases.some(hasNotes))
        notes.push('Rows with the keyword "note" are steps that still need a keyword. Replace them before you run the tests.');
      return { files, notes };
    }

    if (config.pattern === 'bdd') {
      helper(`steps/common.steps.${ext}`, bddSteps(ts), { has: /I wait until \{string\} is gone/, snippet: bddWaitSteps(ts), at: 'file-end' });
      for (const testCase of testCases) {
        const lines = [`Feature: ${comment(testCase.title)}`, '', ...(hasNotes(testCase) ? ['  # Some steps are notes that still need a step definition.', '  @fixme'] : []), `  Scenario: ${comment(testCase.title)}`];
        let first = true;
        let previous = '';
        for (const step of testCase.steps) {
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
        add(free(n => `features/${slugOf(testCase.title)}${n ? `-${n}` : ''}.feature`), lines.join('\n') + '\n');
      }
      return { files, notes };
    }

    if (config.pattern === 'data-driven') {
      for (const testCase of testCases) {
        const slug = slugOf(testCase.title);
        const row: Record<string, string> = {};
        const fieldOf = new Map<TestStep, string>();
        testCase.steps.forEach((step, i) => {
          if (!['fill', 'select', 'expectText'].includes(step.action))
            return;
          const target = step.target ? parseTarget(step.target) : null;
          const base = camelOf(target ? (target.value || target.role || `value ${i + 1}`) : `text ${i + 1}`);
          let field = base;
          for (let n = 2; field in row; n++)
            field = `${base}${n}`;
          row[field] = step.value ?? '';
          fieldOf.set(step, field);
        });
        const dataFile = free(n => `test-data/${slug}${n ? `-${n}` : ''}.json`);
        add(dataFile, JSON.stringify([row], null, 2) + '\n');
        const fileName = dataFile.slice('test-data/'.length);
        const body = testCase.steps.map(step => {
          const field = fieldOf.get(step);
          const code = field ? pwJsStep({ ...step, value: '\u0000' }).replace(js('\u0000'), `row.${field}`) : pwJsStep(step);
          // The step name shows the value of this row, not the value the test case was written with.
          const name = field
            ? '`' + describeStep({ ...step, value: '\u0000' }).replace(/[`\\]|\$\{/g, m => `\\${m}`).replace('\u0000', `\${row.${field}}`) + '`'
            : js(describeStep(step));
          return step.action === 'note' ? `    ${code}` : `    await test.step(${name}, async () => {\n      ${code}\n    });`;
        }).join('\n');
        const type = ts ? `\n\ninterface Row {\n${Object.keys(row).map(k => `  ${k}: string;`).join('\n')}\n}` : '';
        const imports = ts
          ? `import { test, expect } from '@playwright/test';\nimport { readJson } from '../utils/dataReader';`
          : `const { test, expect } = require('@playwright/test');\nconst { readJson } = require('../utils/dataReader');`;
        add(free(n => `tests/${slug}${n ? `-${n}` : ''}.data.spec.${ext}`), `${imports}${type}

// The test runs once for each row in test-data/${fileName}. Add rows there to test more data.
const rows = readJson${ts ? '<Row[]>' : ''}(${js(fileName)});

for (const [index, row] of rows.entries()) {
  test(${js(testCase.title)} + (rows.length > 1 ? \` (row \${index + 1})\` : ''), async ({ page }) => {${hasNotes(testCase) ? `\n    test.fixme(true, ${js(needsCodeReason)});` : ''}
${body}
  });
}
`);
      }
      return { files, notes };
    }

    // Page objects, hybrid: one spec file per test case, with a test.step for each step.
    for (const testCase of testCases) {
      const body = testCase.steps.map(step => step.action === 'note'
        ? `  ${pwJsStep(step)}`
        : `  await test.step(${js(describeStep(step))}, async () => {\n    ${pwJsStep(step)}\n  });`).join('\n');
      const imports = ts ? `import { test, expect } from '@playwright/test';` : `const { test, expect } = require('@playwright/test');`;
      add(free(n => `tests/${slugOf(testCase.title)}${n ? `-${n}` : ''}.spec.${ext}`), `${imports}

test(${js(testCase.title)}, async ({ page }) => {${hasNotes(testCase) ? `\n  test.fixme(true, ${js(needsCodeReason)});` : ''}
${body}
});
`);
    }
    return { files, notes };
  }

  if (config.framework === 'playwright' && config.language === 'python') {
    for (const testCase of testCases) {
      const name = snakeOf(testCase.title);
      const usesRe = testCase.steps.some(s => s.action === 'expectUrl');
      const body = testCase.steps.map(step => described(step, pwPyStep(step), '    ', '#')).join('\n');
      add(free(n => `tests/test_${name}${n ? `_${n}` : ''}.py`), `${usesRe ? 'import re\n\n' : ''}${hasNotes(testCase) ? 'import pytest\n' : ''}from playwright.sync_api import Page, expect

${hasNotes(testCase) ? `\n@pytest.mark.skip(reason=${dq(needsCodeReason)})\n` : '\n'}def test_${name}(page: Page) -> None:
    """${comment(testCase.title).replace(/"""/g, "'''")}"""
${body}
`);
    }
    return { files, notes };
  }

  if (config.framework === 'playwright' && config.language === 'java') {
    for (const testCase of testCases) {
      const cls = `${pascalOf(testCase.title)}Test`;
      const path = free(n => `src/test/java/com/example/tests/${cls}${n}.java`);
      const className = path.slice(path.lastIndexOf('/') + 1, -'.java'.length);
      const usesRole = testCase.steps.some(s => s.target && parseTarget(s.target).by === 'role');
      const usesUrl = testCase.steps.some(s => s.action === 'expectUrl');
      const usesGone = testCase.steps.some(s => s.action === 'waitGone');
      const usesLoad = testCase.steps.some(s => s.action === 'waitLoad');
      const imports = [
        'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;',
        '',
        'import com.example.support.BrowserFactory;',
        'import com.example.support.Settings;',
        'import com.microsoft.playwright.Browser;',
        'import com.microsoft.playwright.BrowserContext;',
        'import com.microsoft.playwright.Page;',
        'import com.microsoft.playwright.Playwright;',
        ...(usesGone ? ['import com.microsoft.playwright.Locator;'] : []),
        ...(usesRole ? ['import com.microsoft.playwright.options.AriaRole;'] : []),
        ...(usesLoad ? ['import com.microsoft.playwright.options.LoadState;'] : []),
        ...(usesGone ? ['import com.microsoft.playwright.options.WaitForSelectorState;'] : []),
        ...(usesUrl ? ['import java.util.regex.Pattern;'] : []),
        'import org.junit.jupiter.api.AfterAll;',
        'import org.junit.jupiter.api.AfterEach;',
        'import org.junit.jupiter.api.BeforeAll;',
        ...(hasNotes(testCase) ? ['import org.junit.jupiter.api.Disabled;'] : []),
        'import org.junit.jupiter.api.DisplayName;',
        'import org.junit.jupiter.params.ParameterizedTest;',
        'import org.junit.jupiter.params.provider.MethodSource;',
      ];
      add(path, `package com.example.tests;

${imports.join('\n')}

@DisplayName(${dq(testCase.title)})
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
${testCase.steps.map(step => described(step, pwJavaStep(step), '    ', '//')).join('\n')}
  }
}
`);
    }
    return { files, notes };
  }

  if (config.framework === 'playwright' && config.language === 'csharp') {
    for (const testCase of testCases) {
      const path = free(n => `Tests/${pascalOf(testCase.title)}${n}Tests.cs`);
      const className = path.slice('Tests/'.length, -'.cs'.length);
      const usesUrl = testCase.steps.some(s => s.action === 'expectUrl');
      add(path, `using Microsoft.Playwright;
using NUnit.Framework;
using QaTests.Support;
${usesUrl ? 'using System.Text.RegularExpressions;\n' : ''}using static Microsoft.Playwright.Assertions;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class ${className}(string browserName)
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
        await _context.CloseAsync();
        await _browser.CloseAsync();
    }

    [Test(Description = ${dq(testCase.title)})]${hasNotes(testCase) ? `\n    [Ignore(${dq(needsCodeReason)})]` : ''}
    public async Task ${pascalOf(testCase.title)}()
    {
${testCase.steps.map(step => described(step, pwCsStep(step), '        ', '//')).join('\n')}
    }
}
`);
    }
    return { files, notes };
  }

  // ---------- Selenium ----------
  if (config.language === 'java') {
    helper('src/test/java/com/example/pages/StepsPage.java', helpers.seleniumJava, { has: /\bwaitUntilGone\s*\(/, snippet: helperWaits.seleniumJava, at: 'class-end' });
    for (const testCase of testCases) {
      const path = free(n => `src/test/java/com/example/tests/${pascalOf(testCase.title)}${n}Test.java`);
      const className = path.slice(path.lastIndexOf('/') + 1, -'.java'.length);
      const usesAssert = testCase.steps.some(s => s.action.startsWith('expect'));
      add(path, `package com.example.tests;
${usesAssert ? '\nimport static org.junit.jupiter.api.Assertions.assertTrue;\n' : ''}
import com.example.pages.StepsPage;
import com.example.support.DriverFactory;
import org.junit.jupiter.api.AfterEach;
${hasNotes(testCase) ? 'import org.junit.jupiter.api.Disabled;\n' : ''}import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
${usesTarget(testCase) ? 'import org.openqa.selenium.By;\n' : ''}import org.openqa.selenium.WebDriver;

@DisplayName(${dq(testCase.title)})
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
${testCase.steps.map(step => described(step, seStep('java', step), '    ', '//')).join('\n')}
  }
}
`);
    }
    return { files, notes };
  }

  if (config.language === 'python') {
    helper('pages/steps_page.py', helpers.seleniumPython, { has: /\bdef wait_until_gone\b/, snippet: helperWaits.seleniumPython, at: 'file-end' });
    for (const testCase of testCases) {
      const name = snakeOf(testCase.title);
      add(free(n => `tests/test_${name}${n ? `_${n}` : ''}.py`), `${hasNotes(testCase) ? 'import pytest\n' : ''}${usesTarget(testCase) ? 'from selenium.webdriver.common.by import By\n' : ''}from selenium.webdriver.remote.webdriver import WebDriver

from pages.steps_page import StepsPage

${hasNotes(testCase) ? `\n@pytest.mark.skip(reason=${dq(needsCodeReason)})\n` : '\n'}def test_${name}(driver: WebDriver, base_url: str) -> None:
    """${comment(testCase.title).replace(/"""/g, "'''")}"""
    steps = StepsPage(driver, base_url)
${testCase.steps.map(step => described(step, seStep('py', step), '    ', '#')).join('\n')}
`);
    }
    return { files, notes };
  }

  if (config.language === 'csharp') {
    helper('Pages/StepsPage.cs', helpers.seleniumCsharp, { has: /\bWaitUntilGone\s*\(/, snippet: helperWaits.seleniumCsharp, at: 'class-end' });
    for (const testCase of testCases) {
      const path = free(n => `Tests/${pascalOf(testCase.title)}${n}Tests.cs`);
      const className = path.slice('Tests/'.length, -'.cs'.length);
      add(path, `using NUnit.Framework;
using OpenQA.Selenium;
using QaTests.Pages;
using QaTests.Support;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class ${className}(string browser)
{
    private IWebDriver _driver = null!;

    [SetUp]
    public void OpenBrowser() => _driver = DriverFactory.Create(browser);

    [TearDown]
    public void Quit()
    {
        _driver.Quit();
        _driver.Dispose();
    }

    [Test(Description = ${dq(testCase.title)})]${hasNotes(testCase) ? `\n    [Ignore(${dq(needsCodeReason)})]` : ''}
    public void ${pascalOf(testCase.title)}()
    {
        var steps = new StepsPage(_driver);
${testCase.steps.map(step => described(step, seStep('cs', step), '        ', '//')).join('\n')}
    }
}
`);
    }
    return { files, notes };
  }

  if (node) {
    helper(`pages/StepsPage.${ext}`, ts ? helpers.seleniumTs : helpers.seleniumJs, { has: /\bwaitUntilGone\s*\(/, snippet: ts ? helperWaits.seleniumTs : helperWaits.seleniumJs, at: 'class-end' });
    for (const testCase of testCases) {
      const imports = ts
        ? `import assert from 'node:assert/strict';\nimport { ${usesTarget(testCase) ? 'By, ' : ''}type WebDriver } from 'selenium-webdriver';\nimport { StepsPage } from '../pages/StepsPage';\nimport { createDriver } from '../support/driverFactory';\nimport { BROWSERS } from '../support/settings';`
        : `const assert = require('node:assert/strict');\n${usesTarget(testCase) ? "const { By } = require('selenium-webdriver');\n" : ''}const { StepsPage } = require('../pages/StepsPage');\nconst { createDriver } = require('../support/driverFactory');\nconst { BROWSERS } = require('../support/settings');`;
      add(free(n => `tests/${slugOf(testCase.title)}${n ? `-${n}` : ''}.spec.${ext}`), `${imports}

for (const browser of BROWSERS) {
  describe(\`${testCase.title.replace(/[`\\]|\$\{/g, m => `\\${m}`)} (\${browser})\`, () => {
    let driver${ts ? ': WebDriver | undefined' : ''};

    afterEach(async () => {
      await driver?.quit();
    });

    it${hasNotes(testCase) ? '.skip' : ''}(${js(hasNotes(testCase) ? `${testCase.title} (${needsCodeReason})` : testCase.title)}, async () => {
      driver = await createDriver(browser);
      const steps = new StepsPage(driver);
${testCase.steps.map(step => described(step, seStep('js', step), '      ', '//')).join('\n')}
    });
  });
}
`.replace(/^const assert = .*\n|^import assert from .*\n/m, testCase.steps.some(s => s.action.startsWith('expect')) ? '$&' : ''));
    }
    return { files, notes };
  }

  // Ruby
  helper('pages/steps_page.rb', helpers.seleniumRuby, { has: /\bdef wait_until_gone\b/, snippet: helperWaits.seleniumRuby, at: 'ruby-end' });
  for (const testCase of testCases) {
    add(free(n => `spec/${snakeOf(testCase.title)}${n ? `_${n}` : ''}_spec.rb`), `require_relative '../pages/steps_page'

RSpec.describe ${ruby(testCase.title)} do
  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }
      let(:steps) { StepsPage.new(driver) }

      after { driver.quit }

      it ${ruby(testCase.title)} do
${hasNotes(testCase) ? `        skip ${ruby(needsCodeReason)}\n` : ''}${testCase.steps.map(step => described(step, seStep('rb', step), '        ', '#')).join('\n')}
      end
    end
  end
end
`);
  }
  return { files, notes };
}

/**
 * Files that generated tests need in a project that the tool did not create.
 * Returns what is missing, so the page can say why test cases cannot be added there.
 */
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
  if (titleCol < 0)
    return { testCases: [], errors: [`No title column found. Name one column "Title" (or "Test Case", "Name", "Summary"). Columns found: ${rows[0].join(', ')}.`] };
  if (stepsCol < 0 && keywordCol < 0 && expectedCol < 0)
    return { testCases: [], errors: [`No steps column found. Name one column "Steps" (and optionally "Expected Result"). Columns found: ${rows[0].join(', ')}.`] };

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
    if (!current) {
      errors.push(`Row ${i + 2} has steps but no test case title above it.`);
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
  }
  return { testCases: testCases.slice(0, maxCases), errors: testCases.length > maxCases ? [...errors, `Only the first ${maxCases} test cases were read.`] : errors };
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n|(?<=\.)\s+(?=\d+[.)]\s)/).map(line => line.trim()).filter(Boolean);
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
