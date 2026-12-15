import type { ProjectConfig } from '../types.ts';
import { helpers } from '../testcases.ts';
import { samplesOn } from './common.ts';
import { cucumberExpression, dataSamples, hybridSamples, keywordSamples, loginFeature, patternReadme, placeholders, sentences, type PatternPaths } from './patternShared.ts';
import { dataReader } from './playwrightNodePatterns.ts';
import type { LanguagePattern } from './patternsPython.ts';

/**
 * Code for TypeScript or JavaScript. `t` keeps a type annotation only in TypeScript;
 * `imports` and `exports` write ES imports or require calls.
 */
function lang(ts: boolean) {
  return {
    t: (text: string) => ts ? text : '',
    imports: (lines: Array<[string, string]>) => lines.map(([names, from]) => ts
      ? `import ${names} from '${from}';`
      : `const ${names.replace(/\btype \w+,? ?/g, '').replace(/, }/, ' }').replace(/ as /g, ': ')} = require('${from}');`).join('\n'),
    exports: (names: string[]) => ts ? '' : `\nmodule.exports = { ${names.join(', ')} };\n`,
    ex: ts ? 'export ' : '',
  };
}

function actions(ts: boolean): string {
  const { t, imports, exports, ex } = lang(ts);
  return `${imports([['{ By, Key' + (ts ? ', type Locator, type WebDriver }' : ' }'), 'selenium-webdriver'], ['{ StepsPage }', '../pages/StepsPage']])}

const TARGET = /^(label|text|role|placeholder|testid|css|xpath):([\\s\\S]*)$/i;
const FIELD = 'self::input or self::select or self::textarea';
// Tables put the alert step before the step that opens the alert, so the page answers it.
const ALERT = 'var accept = arguments[0], text = arguments[1];'
  + 'window.alert = function () {};'
  + 'window.confirm = function () { return accept; };'
  + 'window.prompt = function () { return accept ? text : null; };';

/** An XPath string, also for text with both kinds of quotes. */
function xpathText(text${t(': string')})${t(': string')} {
  if (!text.includes("'"))
    return \`'\${text}'\`;
  if (!text.includes('"'))
    return \`"\${text}"\`;
  return \`concat('\${text.split("'").join(\`', "'", '\`)}')\`;
}

/**
 * A locator for a target such as label:Username, role:button:Log in, text:Welcome,
 * placeholder:Search, testid:submit, xpath://h1 or a CSS selector. Selenium has no labels
 * or roles, so they become XPath that finds the same elements.
 */
${ex}function by(target${t(': string')})${t(': Locator')} {
  const match = TARGET.exec(target.trim());
  if (!match)
    return By.css(target.trim());
  const rest = match[2].trim();
  const v = xpathText(rest);
  switch (match[1].toLowerCase()) {
    case 'css': return By.css(rest);
    case 'xpath': return By.xpath(rest);
    case 'testid': return By.css(\`[data-testid="\${rest}"]\`);
    case 'placeholder': return By.css(\`[placeholder="\${rest}"]\`);
    case 'label':
      return By.xpath(\`//*[\${FIELD}][@id=//label[normalize-space()=\${v}]/@for or ancestor::label[normalize-space()=\${v}] or @aria-label=\${v}]\`);
    case 'role': {
      const [first, ...others] = rest.split(':');
      const role = first.trim().toLowerCase();
      const name = others.join(':').trim();
      if (['textbox', 'checkbox', 'combobox'].includes(role) && name)
        return by(\`label:\${name}\`);
      let path = {
        button: "//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']",
        link: "//*[self::a[@href] or @role='link']",
        heading: "//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']",
      }[role${t(" as 'button' | 'link' | 'heading'")}] ?? \`//*[@role='\${role}']\`;
      if (name) {
        const n = xpathText(name);
        path += \`[normalize-space()=\${n} or @aria-label=\${n} or @value=\${n}]\`;
      }
      return By.xpath(path);
    }
    default:
      return By.xpath(\`//body//*[not(self::script or self::style)][contains(normalize-space(.), \${v})][not(.//*[contains(normalize-space(.), \${v})])]\`);
  }
}

/** A key by its Playwright name, such as Enter or ArrowDown, as Selenium has it: ENTER, ARROW_DOWN. */
function key(name${t(': string')})${t(': string')} {
  return name.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}

function check(ok${t(': boolean')}, what${t(': string')}) {
  if (!ok)
    throw new Error(what);
}

/**
 * The keywords: what each step does. Each keyword gets a target (such as label:Username,
 * role:button:Log in or a CSS selector) and a value. StepsPage waits for each element.
 * Add your own here.
 */
${ex}class Actions {
${ts ? '  private readonly driver: WebDriver;\n  private readonly steps: StepsPage;\n\n' : ''}  constructor(driver${t(': WebDriver')}) {
    this.driver = driver;
    this.steps = new StepsPage(driver);
  }

  async run(keyword${t(': string')}, target${t(': string')}, value${t(': string')}) {
    const s = this.steps;
    const at = () => by(target);
    switch (keyword) {
      case 'open': return s.openPath(value);
      case 'type': return s.fill(at(), value);
      case 'click': return s.clickOn(at());
      case 'select': return s.select(at(), value);
      case 'check': return s.check(at());
      case 'press':
        if (!target)
          return this.driver.switchTo().activeElement().sendKeys((Key${t(' as unknown as Record<string, string>')})[key(value)] ?? value);
        return s.press(at(), key(value));
      case 'verifyText':
      case 'verifyContains': return check(await s.hasText(at(), value), \`\${target} does not show "\${value}"\`);
      case 'verifyVisible': return check(await s.isVisible(at()), \`\${target} is not visible\`);
      case 'verifyUrl': return check(await s.urlContains(value), \`The URL does not contain "\${value}"\`);
      case 'waitUntilGone': return s.waitUntilGone(at());
      case 'waitForPageLoad': return s.waitForPageLoad();
      case 'doubleClick': return s.doubleClick(at());
      case 'rightClick': return s.rightClick(at());
      case 'hover': return s.hover(at());
      case 'clear': return s.clear(at());
      case 'uncheck': return s.uncheck(at());
      case 'upload': return s.upload(at(), value);
      case 'scrollTo': return s.scrollTo(at());
      case 'verifyHidden': return check(await s.isHidden(at()), \`\${target} is visible\`);
      case 'verifyValue': return check(await s.hasValue(at(), value), \`\${target} does not have the value "\${value}"\`);
      case 'verifyTitle': return check(await s.titleContains(value), \`The title does not contain "\${value}"\`);
      case 'verifyCount': return check(await s.countIs(at(), Math.trunc(Number(value))), \`\${target} does not find \${value} elements\`);
      case 'verifyEnabled': return check(await s.isEnabled(at()), \`\${target} is not enabled\`);
      case 'verifyDisabled': return check(await s.isDisabled(at()), \`\${target} is not disabled\`);
      case 'verifyChecked': return check(await s.isChecked(at()), \`\${target} is not ticked\`);
      // The value is the element to drop on.
      case 'dragTo': return s.dragTo(at(), by(value));
      case 'waitUntilVisible': return s.waitUntilVisible(at());
      case 'waitUntilClickable': return s.waitUntilClickable(at());
      case 'waitForText': return s.waitUntilText(at(), value);
      case 'waitForUrl': return s.waitUntilUrl(value);
      case 'waitForTitle': return s.waitUntilTitle(value);
      // A fixed pause in seconds. Prefer a wait for something on the page.
      case 'pause': return s.pause(Number(value));
      case 'goBack': return s.goBack();
      case 'goForward': return s.goForward();
      case 'reload': return s.reload();
      case 'acceptAlert': return this.driver.executeScript(ALERT, true, value);
      case 'dismissAlert': return this.driver.executeScript(ALERT, false, '');
      case 'runScript': return s.runScript(value);
      case 'screenshot': return s.screenshot(value);
      default: throw new Error(\`Unknown keyword "\${keyword}".\`);
    }
  }
}
${exports(['Actions', 'by'])}`;
}

function objectRepository(ts: boolean): string {
  const { t, imports, exports, ex } = lang(ts);
  return `${imports([['fs', 'node:fs'], ['path', 'node:path']])}

${ts ? `interface Element {
  label?: string;
  role?: string;
  name?: string;
  testId?: string;
  text?: string;
  css?: string;
}

` : ''}/** The elements of the tables, by name, from all JSON files in object-repository/. */
function readElements()${t(': Record<string, Element>')} {
  const dir = path.join(__dirname, '..', 'object-repository');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json')).sort();
  return Object.assign({}, ...files.map(file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))));
}

const elements = readElements();

/**
 * The target of an element, such as label:Username. Each element has one of: label, role
 * (with an optional name), testId, text or css (css that starts with xpath= is an XPath).
 */
${ex}function targetOf(name${t(': string | undefined')})${t(': string')} {
  if (!name)
    return '';
  const element = elements[name];
  if (!element)
    throw new Error(\`"\${name}" is not in object-repository/.\`);
  if (element.label)
    return \`label:\${element.label}\`;
  if (element.role)
    return element.name ? \`role:\${element.role}:\${element.name}\` : \`role:\${element.role}\`;
  if (element.testId)
    return \`testid:\${element.testId}\`;
  if (element.text)
    return \`text:\${element.text}\`;
  if (element.css?.startsWith('xpath='))
    return \`xpath:\${element.css.slice('xpath='.length)}\`;
  if (element.css)
    return \`css:\${element.css}\`;
  throw new Error(\`"\${name}" in object-repository/ needs one of: label, role, testId, text, css.\`);
}
${exports(['targetOf'])}`;
}

function testCases(ts: boolean): string {
  const { t, imports, exports, ex } = lang(ts);
  return `${imports([['fs', 'node:fs'], ['path', 'node:path'], ['{ readCsv }', '../utils/dataReader']])}

${ts ? `export interface Step {
  keyword: string;
  target?: string;
  value?: string;
}

export interface TestCase {
  name: string;
  /** The suites it is in, such as @smoke: from a row with the keyword tags. */
  tags: string[];
  steps: Step[];
}

` : ''}const dir = path.join(__dirname, '..', 'test-cases');

/** Reads test-cases/ and its folders: each CSV file is one test case, and each row one step. */
${ex}function loadTestCases()${t(': TestCase[]')} {
  if (!fs.existsSync(dir))
    return [];
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(file => file.replace(/\\\\/g, '/'));
  return files.filter(file => file.endsWith('.csv')).sort().map(file => {
    const rows = readCsv${t('<Step>')}(file, dir).filter(step => step.keyword);
    return {
      name: file.slice(0, -'.csv'.length).replace(/[_-]+/g, ' '),
      tags: rows.filter(row => row.keyword === 'tags').flatMap(row => (row.value ?? '').split(/[\\s,;]+/)).filter(Boolean).map(tag => \`@\${tag.replace(/^@/, '')}\`),
      steps: rows.filter(row => row.keyword !== 'tags'),
    };
  });
}
${exports(['loadTestCases'])}`;
}

function driverLifecycle(ts: boolean): string {
  return `    let driver${ts ? ': WebDriver | undefined' : ''};

    beforeEach(async () => {
      driver = await createDriver(browser);
    });

    afterEach(async () => {
      await driver?.quit();
    });
`;
}

function keywordFiles(ts: boolean): Record<string, string> {
  const ext = ts ? 'ts' : 'js';
  const { imports } = lang(ts);
  return {
    [`keywords/actions.${ext}`]: actions(ts),
    [`keywords/objectRepository.${ext}`]: objectRepository(ts),
    [`keywords/testCases.${ext}`]: testCases(ts),
    [`pages/StepsPage.${ext}`]: ts ? helpers.seleniumTs : helpers.seleniumJs,
    [`tests/keywords.spec.${ext}`]: `${imports([...(ts ? [['type { WebDriver }', 'selenium-webdriver'] as [string, string]] : []), ['{ Actions }', '../keywords/actions'],
      ['{ targetOf }', '../keywords/objectRepository'], ['{ loadTestCases }', '../keywords/testCases'], ['{ createDriver }', '../support/driverFactory'], ['{ BROWSERS }', '../support/settings']])}

// Each CSV file in test-cases/ becomes one test, and each row one step.
const testCases = loadTestCases();

for (const browser of BROWSERS) {
  describe(\`keyword-driven test cases (\${browser})\`, () => {
${driverLifecycle(ts)}
    for (const testCase of testCases) {
      // A test case with notes still needs a keyword for those steps, so it does not run yet.
      const notes = testCase.steps.some(step => step.keyword === 'note');
      (notes ? it.skip : it)([testCase.name, ...testCase.tags].join(' '), async () => {
        const actions = new Actions(driver${ts ? '!' : ''});
        for (const step of testCase.steps) {
          // dragTo drops on another element of the object repository.
          const value = step.keyword === 'dragTo' ? targetOf(step.value) : step.value ?? '';
          await actions.run(step.keyword, targetOf(step.target), value);
        }
      });
    }
  });
}
`,
  };
}

function hybridFiles(ts: boolean, samples: boolean): Record<string, string> {
  const ext = ts ? 'ts' : 'js';
  const { t, imports, exports, ex } = lang(ts);
  const keywords = samples ? `${imports([['{ LoginPage }', '../pages/LoginPage'], ['{ readJson }', '../utils/dataReader']])}

/** The page objects that keywords can use. Add a page here when you add one to pages/. */
${ts ? `export interface Pages {
  loginPage: LoginPage;
}

` : ''}const users = readJson${t('<Record<string, { username: string, password: string }>>')}('users.json');

/** Business keywords: each one is a step that a user takes, built on page objects. */
${ex}async function runKeyword(pages${t(': Pages')}, keyword${t(': string')}, data${t(': string')}) {
  switch (keyword) {
    case 'openLoginPage': return pages.loginPage.goto();
    case 'loginAs': {
      const user = users[data];
      if (!user)
        throw new Error(\`No user "\${data}" in test-data/users.json.\`);
      return pages.loginPage.login(user.username, user.password);
    }
    case 'verifyMessage':
      if (!(await pages.loginPage.messageIs(data)))
        throw new Error(\`The message is not "\${data}"\`);
      return;
    default: throw new Error(\`Unknown keyword "\${keyword}".\`);
  }
}
${exports(['runKeyword'])}` : `${ts ? "import type { WebDriver } from 'selenium-webdriver';\n\n/** What keywords can use. Add your page objects here. */\nexport interface Pages {\n  driver: WebDriver;\n}\n\n" : ''}/**
 * Business keywords: each one is a step that a user takes, built on page objects. For example:
 *   case 'openHomePage': return new HomePage(pages.driver).goto();
 */
${ex}async function runKeyword(pages${t(': Pages')}, keyword${t(': string')}, data${t(': string')}) {
  switch (keyword) {
    default: throw new Error(\`Unknown keyword "\${keyword}".\`);
  }
}
${exports(['runKeyword'])}`;
  return {
    [`keywords/businessKeywords.${ext}`]: keywords,
    [`tests/hybrid.spec.${ext}`]: `${imports([['fs', 'node:fs'], ['path', 'node:path'], ...(ts ? [['type { WebDriver }', 'selenium-webdriver'] as [string, string]] : []),
      ...(samples ? [['{ LoginPage }', '../pages/LoginPage'] as [string, string]] : []), ['{ runKeyword }', '../keywords/businessKeywords'],
      ['{ createDriver }', '../support/driverFactory'], ['{ BROWSERS }', '../support/settings'], ['{ readCsv }', '../utils/dataReader']])}

${ts ? `interface Row {
  testCase: string;
  keyword: string;
  data: string;
}

` : ''}// Every CSV file in test-cases/ has the columns testCase, keyword and data.
// Rows with the same testCase name make one test.
const dir = path.join(__dirname, '..', 'test-cases');
const testCases = new Map${t('<string, Row[]>')}();
if (fs.existsSync(dir)) {
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.csv')).sort()) {
    for (const row of readCsv${t('<Row>')}(file, dir))
      testCases.set(row.testCase, [...(testCases.get(row.testCase) ?? []), row]);
  }
}

for (const browser of BROWSERS) {
  describe(\`hybrid test cases (\${browser})\`, () => {
${driverLifecycle(ts)}
    for (const [name, steps] of testCases) {
      it(name, async () => {
        const pages = { ${samples ? `loginPage: new LoginPage(driver${ts ? '!' : ''})` : `driver: driver${ts ? '!' : ''}`} };
        for (const step of steps)
          await runKeyword(pages, step.keyword, step.data ?? '');
      });
    }
  });
}
`,
  };
}

function dataTest(ts: boolean): string {
  const { imports } = lang(ts);
  return `${imports([['assert', 'node:assert/strict'], ...(ts ? [['type { WebDriver }', 'selenium-webdriver'] as [string, string]] : []), ['{ LoginPage }', '../pages/LoginPage'],
    ['{ createDriver }', '../support/driverFactory'], ['{ BROWSERS }', '../support/settings'], ['{ readCsv, readJson }', '../utils/dataReader']])}

${ts ? `interface LoginCase {
  case: string;
  username: string;
  password: string;
  expected: string;
}

` : ''}const rows = [
  ...readJson${ts ? '<LoginCase[]>' : ''}('login.json').map(row => ({ name: \`JSON: \${row.case}\`, row })),
  ...readCsv${ts ? '<LoginCase>' : ''}('login.csv').map(row => ({ name: \`CSV: \${row.case}\`, row })),
];

// One test for each row of test data, in each browser. Add a row to add a test.
for (const browser of BROWSERS) {
  describe(\`login with test data (\${browser})\`, () => {
${driverLifecycle(ts)}
    for (const { name, row } of rows) {
      it(name, async () => {
        const loginPage = new LoginPage(driver${ts ? '!' : ''});
        await loginPage.goto();
        await loginPage.login(row.username, row.password);
        assert.ok(await loginPage.messageIs(row.expected));
      });
    }
  });
}
`;
}

function bddFiles(ts: boolean, samples: boolean): Record<string, string> {
  const ext = ts ? 'ts' : 'js';
  const { t, imports, exports } = lang(ts);
  const steps = sentences.map(s => {
    const ps = placeholders(s);
    const args = ps.map((p, i) => {
      const name = p === 'n' ? 'number' : p === 'f' ? 'seconds' : `${p === 't' ? 'target' : 'value'}${ps.filter(q => q === p).length > 1 ? i : ''}`;
      return `${name}${t(p === 'n' || p === 'f' ? ': number' : ': string')}`;
    });
    const target = s.target !== undefined ? `'${s.target}'` : ps.includes('t') ? 'target' : "''";
    const value = ps.includes('v') ? 'value' : ps.includes('n') ? 'String(number)' : ps.includes('f') ? 'String(seconds)' : "''";
    const step = s.text.startsWith('I open') ? 'Given' : /^(I see|I do not see|the |\{t\} (has|is)|I see \{n\})/.test(s.text) ? 'Then' : 'When';
    return `${step}(${JSON.stringify(cucumberExpression(s))}, async function (${[...(ts ? ['this: TestWorld'] : []), ...args].join(', ')}) {
  await this.actions.run('${s.keyword}', ${target}, ${value});
});`;
  }).join('\n\n');
  const files: Record<string, string> = {
    'cucumber.cjs': `// Settings for Cucumber. See https://github.com/cucumber/cucumber-js/blob/main/docs/configuration.md
module.exports = {
  default: {
    paths: ['features/**/*.feature'],
${ts ? "    // Runs the TypeScript steps without a build step.\n    requireModule: ['tsx/cjs'],\n" : ''}    require: ['steps/**/*.${ext}'],
    // Scenarios tagged @fixme have notes instead of some steps, so they do not run.
    tags: 'not @fixme',
    format: ['progress'],
  },
};
`,
    [`steps/actions.${ext}`]: actions(ts),
    [`pages/StepsPage.${ext}`]: ts ? helpers.seleniumTs : helpers.seleniumJs,
    [`steps/world.${ext}`]: `${imports([['{ After, Before, setDefaultTimeout, setWorldConstructor, World }', '@cucumber/cucumber'], ...(ts ? [['type { WebDriver }', 'selenium-webdriver'] as [string, string]] : []),
      ['{ createDriver }', '../support/driverFactory'], ['{ saveScreenshot }', '../support/failureScreenshots'], ['{ BROWSERS }', '../support/settings'], ['{ Actions }', './actions']])}

/** What the steps of a scenario share: its browser and the keywords. */
${ts ? 'export ' : ''}class TestWorld extends World {
${ts ? '  driver!: WebDriver;\n  actions!: Actions;\n' : ''}}

setWorldConstructor(TestWorld);
// Browsers take a few seconds to start.
setDefaultTimeout(60_000);

// Opens a browser before each scenario and closes it after.
// The browser: the BROWSER environment variable, or the first of BROWSERS.
Before(async function (${t('this: TestWorld')}) {
  this.driver = await createDriver(process.env.BROWSER || BROWSERS[0]);
  this.actions = new Actions(this.driver);
});

After(async function (${t('this: TestWorld, ')}{ pickle, result }) {
  if (this.driver && result?.status === 'FAILED')
    await saveScreenshot(this.driver, pickle.name);
  await this.driver?.quit();
});
${exports(['TestWorld'])}`,
    [`steps/commonSteps.${ext}`]: `${imports([['{ Given, Then, When }', '@cucumber/cucumber'], ...(ts ? [['type { TestWorld }', './world'] as [string, string]] : [])])}

// Steps for the feature files. A target is text such as label:Username, role:button:Log in,
// text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
// Cucumber matches a step by its text, after Given, When, Then or And.

${steps}
`,
    'features/.gitkeep': '',
  };
  if (samples) {
    delete files['features/.gitkeep'];
    files['features/login.feature'] = loginFeature();
    files[`steps/loginSteps.${ext}`] = `${imports([['assert', 'node:assert/strict'], ['{ Given, Then, When }', '@cucumber/cucumber'], ['{ LoginPage }', '../pages/LoginPage'],
      ...(ts ? [['type { TestWorld }', './world'] as [string, string]] : [])])}

// The steps of features/login.feature. They use the page objects.
${ts ? 'type LoginWorld = TestWorld & { loginPage: LoginPage };\n\n' : ''}Given('I am on the login page', async function (${t('this: LoginWorld')}) {
  this.loginPage = new LoginPage(this.driver);
  await this.loginPage.goto();
});

When('I log in as {string} with password {string}', async function (${t('this: LoginWorld, ')}username${t(': string')}, password${t(': string')}) {
  await this.loginPage.login(username, password);
});

Then('I see the message {string}', async function (${t('this: LoginWorld, ')}message${t(': string')}) {
  assert.ok(await this.loginPage.messageIs(message));
});
`;
  }
  return files;
}

/** The files of the pattern, except page objects, settings and the driver factory, which every pattern has. */
export function seleniumNodePattern(config: ProjectConfig): LanguagePattern {
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  const samples = samplesOn(config);
  const paths: PatternPaths = {
    pages: 'pages/', tests: 'tests/', dataReader: `utils/dataReader.${ext}`, keywords: `keywords/actions.${ext}`,
    businessKeywords: `keywords/businessKeywords.${ext}`, steps: 'steps/', features: 'features/',
    run: 'npm test (runs cucumber-js in the first browser of BROWSERS; set BROWSER to choose another)',
  };
  let files: Record<string, string> = {};
  switch (config.pattern) {
    case 'data-driven':
      files = { ...dataReader(ts), ...dataSamples(), [`tests/loginData.spec.${ext}`]: dataTest(ts) };
      break;
    case 'keyword-driven':
      files = {
        ...dataReader(ts),
        ...keywordFiles(ts),
        ...(samples ? keywordSamples() : { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'hybrid':
      files = {
        ...dataReader(ts),
        ...hybridFiles(ts, samples),
        ...(samples ? hybridSamples() : { 'test-data/.gitkeep': '', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'bdd':
      files = bddFiles(ts, samples);
      break;
  }
  return { files, readme: patternReadme(config.pattern, paths) };
}
