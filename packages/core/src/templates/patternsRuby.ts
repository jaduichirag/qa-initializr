import type { ProjectConfig } from '../types.ts';
import { helpers } from '../testcases.ts';
import { has, samplesOn } from './common.ts';
import { junitOn } from './options.ts';
import { cucumberExpression, dataSamples, hybridSamples, keywordSamples, loginFeature, patternReadme, placeholders, sentences, type PatternPaths } from './patternShared.ts';
import type { LanguagePattern } from './patternsPython.ts';

const r = String.raw;

const dataReader = r`require 'csv'
require 'json'

# Reads test data: JSON and CSV files, by default from test-data/.
module DataReader
  DATA_DIR = File.expand_path('../test-data', __dir__)

  # The rows of a JSON file: a list of objects with text values.
  def self.read_json(file, dir = DATA_DIR)
    JSON.parse(File.read(File.join(dir, file), encoding: 'bom|utf-8'))
  end

  # The rows of a CSV file, as hashes. The first row has the column names.
  def self.read_csv(file, dir = DATA_DIR)
    CSV.read(File.join(dir, file), headers: true, encoding: 'bom|utf-8').map do |row|
      row.to_h.to_h { |key, value| [key.to_s.strip, value.to_s.strip] }
    end
  end
end
`;

/** The keywords over StepsPage: the same for the keyword-driven engine and the BDD steps. */
const actions = r`require_relative '../pages/steps_page'

# The keywords: what each step does. Each keyword gets a target (such as label:Username,
# role:button:Log in or a CSS selector) and a value. StepsPage waits for each element.
# Add your own here.
class Actions
  TARGET = /\A(label|text|role|placeholder|testid|css|xpath):(.*)\z/im
  FIELD = 'self::input or self::select or self::textarea'
  # Tables put the alert step before the step that opens the alert, so the page answers it.
  ALERT = 'var accept = arguments[0], text = arguments[1];' \
          'window.alert = function () {};' \
          'window.confirm = function () { return accept; };' \
          'window.prompt = function () { return accept ? text : null; };'

  def initialize(driver)
    @driver = driver
    @steps = StepsPage.new(driver)
  end

  # An XPath string, also for text with both kinds of quotes.
  def self.xpath_text(text)
    return "'#{text}'" unless text.include?("'")
    return "\"#{text}\"" unless text.include?('"')

    "concat('#{text.split("'", -1).join(%q(', "'", '))}')"
  end

  # A locator for a target such as label:Username, role:button:Log in, text:Welcome,
  # placeholder:Search, testid:submit, xpath://h1 or a CSS selector. Selenium has no labels
  # or roles, so they become XPath that finds the same elements.
  def self.by(target)
    match = TARGET.match(target.strip)
    return [:css, target.strip] unless match

    rest = match[2].strip
    v = xpath_text(rest)
    case match[1].downcase
    when 'css' then [:css, rest]
    when 'xpath' then [:xpath, rest]
    when 'testid' then [:css, "[data-testid=\"#{rest}\"]"]
    when 'placeholder' then [:css, "[placeholder=\"#{rest}\"]"]
    when 'label'
      [:xpath, "//*[#{FIELD}][@id=//label[normalize-space()=#{v}]/@for or ancestor::label[normalize-space()=#{v}] or @aria-label=#{v}]"]
    when 'role' then role(rest)
    else
      [:xpath, "//body//*[not(self::script or self::style)][contains(normalize-space(.), #{v})][not(.//*[contains(normalize-space(.), #{v})])]"]
    end
  end

  def self.role(rest)
    role, name = rest.split(':', 2).map(&:strip)
    role = role.downcase
    return by("label:#{name}") if %w[textbox checkbox combobox].include?(role) && name && !name.empty?

    path = case role
           when 'button' then "//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']"
           when 'link' then "//*[self::a[@href] or @role='link']"
           when 'heading' then "//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']"
           else "//*[@role='#{role}']"
           end
    if name && !name.empty?
      n = xpath_text(name)
      path += "[normalize-space()=#{n} or @aria-label=#{n} or @value=#{n}]"
    end
    [:xpath, path]
  end

  # A key by its Playwright name, such as Enter or ArrowDown, as Selenium has it: :enter, :arrow_down.
  def self.key(name)
    name.gsub(/([a-z])([A-Z])/, '\1_\2').downcase.to_sym
  end

  def run(keyword, target, value)
    by = -> { Actions.by(target) }
    case keyword
    when 'open' then @steps.open(value)
    when 'type' then @steps.type(by.call, value)
    when 'click' then @steps.click(by.call)
    when 'select' then @steps.select(by.call, value)
    when 'check' then @steps.check(by.call)
    when 'press'
      if target.empty?
        @driver.switch_to.active_element.send_keys(Actions.key(value))
      else
        @steps.press(by.call, Actions.key(value))
      end
    when 'verifyText', 'verifyContains' then check(@steps.text_present?(by.call, value), "#{target} does not show \"#{value}\"")
    when 'verifyVisible' then check(@steps.visible?(by.call), "#{target} is not visible")
    when 'verifyUrl' then check(@steps.url_contains?(value), "The URL does not contain \"#{value}\"")
    when 'waitUntilGone' then @steps.wait_until_gone(by.call)
    when 'waitForPageLoad' then @steps.wait_for_page_load
    when 'doubleClick' then @steps.double_click(by.call)
    when 'rightClick' then @steps.right_click(by.call)
    when 'hover' then @steps.hover(by.call)
    when 'clear' then @steps.clear(by.call)
    when 'uncheck' then @steps.uncheck(by.call)
    when 'upload' then @steps.upload(by.call, value)
    when 'scrollTo' then @steps.scroll_to(by.call)
    when 'verifyHidden' then check(@steps.hidden?(by.call), "#{target} is visible")
    when 'verifyValue' then check(@steps.value_is?(by.call, value), "#{target} does not have the value \"#{value}\"")
    when 'verifyTitle' then check(@steps.title_contains?(value), "The title does not contain \"#{value}\"")
    when 'verifyCount' then check(@steps.count_is?(by.call, Float(value).to_i), "#{target} does not find #{value} elements")
    when 'verifyEnabled' then check(@steps.enabled?(by.call), "#{target} is not enabled")
    when 'verifyDisabled' then check(@steps.disabled?(by.call), "#{target} is not disabled")
    when 'verifyChecked' then check(@steps.checked?(by.call), "#{target} is not ticked")
    # The value is the element to drop on.
    when 'dragTo' then @steps.drag_to(by.call, Actions.by(value))
    when 'waitUntilVisible' then @steps.wait_until_visible(by.call)
    when 'waitUntilClickable' then @steps.wait_until_clickable(by.call)
    when 'waitForText' then @steps.wait_until_text(by.call, value)
    when 'waitForUrl' then @steps.wait_until_url(value)
    when 'waitForTitle' then @steps.wait_until_title(value)
    # A fixed pause in seconds. Prefer a wait for something on the page.
    when 'pause' then @steps.pause(Float(value))
    when 'goBack' then @steps.go_back
    when 'goForward' then @steps.go_forward
    when 'reload' then @steps.reload
    when 'acceptAlert' then @driver.execute_script(ALERT, true, value)
    when 'dismissAlert' then @driver.execute_script(ALERT, false, '')
    when 'runScript' then @steps.run_script(value)
    when 'screenshot' then @steps.screenshot(value)
    else raise ArgumentError, "Unknown keyword \"#{keyword}\"."
    end
  end

  private

  def check(ok, what)
    raise what unless ok
  end
end
`;

const objectRepository = r`require 'json'

# The elements of the tables, by name, from all JSON files in object-repository/.
module ObjectRepository
  DIR = File.expand_path('../object-repository', __dir__)

  def self.elements
    @elements ||= Dir.glob('**/*.json', base: DIR).sort.reduce({}) do |all, file|
      all.merge(JSON.parse(File.read(File.join(DIR, file), encoding: 'bom|utf-8')))
    end
  end

  # The target of an element, such as label:Username. Each element has one of: label, role
  # (with an optional name), testId, text or css (css that starts with xpath= is an XPath).
  def self.target_of(name)
    return '' if name.nil? || name.empty?

    element = elements[name] or raise ArgumentError, "\"#{name}\" is not in object-repository/."
    get = ->(key) { element[key].to_s }
    return "label:#{get.call('label')}" unless get.call('label').empty?
    return get.call('name').empty? ? "role:#{get.call('role')}" : "role:#{get.call('role')}:#{get.call('name')}" unless get.call('role').empty?
    return "testid:#{get.call('testId')}" unless get.call('testId').empty?
    return "text:#{get.call('text')}" unless get.call('text').empty?

    css = get.call('css')
    return "xpath:#{css.delete_prefix('xpath=')}" if css.start_with?('xpath=')
    return "css:#{css}" unless css.empty?

    raise ArgumentError, "\"#{name}\" in object-repository/ needs one of: label, role, testId, text, css."
  end
end
`;

const testCases = r`require_relative '../support/data_reader'

# Reads test-cases/ and its folders: each CSV file is one test case, and each row one step.
module TestCases
  DIR = File.expand_path('../test-cases', __dir__)
  TestCase = Struct.new(:name, :tags, :steps) do
    def notes?
      steps.any? { |step| step['keyword'] == 'note' }
    end
  end

  def self.load
    Dir.glob('**/*.csv', base: DIR).sort.map do |file|
      rows = DataReader.read_csv(file, DIR).reject { |row| row['keyword'].to_s.empty? }
      # The suites it is in, such as smoke, are in a row with the keyword tags.
      tag_rows, steps = rows.partition { |row| row['keyword'] == 'tags' }
      tags = tag_rows.flat_map { |row| row['value'].to_s.split(/[\s,;]+/) }.reject(&:empty?).map { |tag| tag.delete_prefix('@').to_sym }
      TestCase.new(file.delete_suffix('.csv').gsub(/[_-]+/, ' '), tags, steps)
    end
  end
end
`;

function keywordFiles(): Record<string, string> {
  return {
    'keywords/actions.rb': actions,
    'keywords/object_repository.rb': objectRepository,
    'keywords/test_cases.rb': testCases,
    'pages/steps_page.rb': helpers.seleniumRuby,
    'spec/keywords_spec.rb': `require_relative '../keywords/actions'
require_relative '../keywords/object_repository'
require_relative '../keywords/test_cases'

# Each CSV file in test-cases/ becomes one test, and each row one step.
RSpec.describe 'keyword-driven test cases' do
  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }

      after { driver.quit }

      TestCases.load.each do |test_case|
        it test_case.name, *test_case.tags do
          skip 'This test case has notes that still need a keyword.' if test_case.notes?

          actions = Actions.new(driver)
          test_case.steps.each do |step|
            value = step['value'].to_s
            # dragTo drops on another element of the object repository.
            value = ObjectRepository.target_of(value) if step['keyword'] == 'dragTo'
            actions.run(step['keyword'], ObjectRepository.target_of(step['target'].to_s), value)
          end
        end
      end
    end
  end
end
`,
  };
}

function hybridFiles(samples: boolean): Record<string, string> {
  const keywords = samples ? `require_relative '../support/data_reader'

# Business keywords: each one is a step that a user takes, built on page objects.
module BusinessKeywords
  # The page objects that keywords can use. Add a page here when you add one to pages/.
  Pages = Struct.new(:login_page)

  def self.users
    @users ||= DataReader.read_json('users.json')
  end

  # Runs a keyword with the data column of its row.
  def self.run(pages, keyword, data)
    case keyword
    when 'openLoginPage' then pages.login_page.goto
    when 'loginAs'
      user = users[data] or raise ArgumentError, "No user \\"#{data}\\" in test-data/users.json."
      pages.login_page.login(user['username'], user['password'])
    when 'verifyMessage'
      raise "The message is not \\"#{data}\\"" unless pages.login_page.message_is?(data)
    else raise ArgumentError, "Unknown keyword \\"#{keyword}\\"."
    end
  end
end
` : `# Business keywords: each one is a step that a user takes, built on page objects.
module BusinessKeywords
  # What keywords can use. Add your page objects here.
  Pages = Struct.new(:driver)

  # Each keyword with what it does. For example:
  #   'openHomePage' => ->(pages, _data) { HomePage.new(pages.driver).goto },
  KEYWORDS = {}.freeze

  # Runs a keyword with the data column of its row.
  def self.run(pages, keyword, data)
    action = KEYWORDS[keyword] or raise ArgumentError, "Unknown keyword \\"#{keyword}\\"."
    action.call(pages, data)
  end
end
`;
  return {
    'keywords/business_keywords.rb': keywords,
    'spec/hybrid_spec.rb': `require_relative '../support/data_reader'
require_relative '../keywords/business_keywords'

# Every CSV file in test-cases/ has the columns testCase, keyword and data.
# Rows with the same testCase name make one test.
RSpec.describe 'hybrid test cases' do
  dir = File.expand_path('../test-cases', __dir__)
  cases = Dir.glob(File.join(dir, '*.csv')).sort
             .flat_map { |file| DataReader.read_csv(File.basename(file), dir) }
             .group_by { |row| row['testCase'] }

  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }

      after { driver.quit }

      cases.each do |name, steps|
        it name do
          pages = BusinessKeywords::Pages.new(${samples ? 'LoginPage.new(driver)' : 'driver'})
          steps.each { |step| BusinessKeywords.run(pages, step['keyword'], step['data'].to_s) }
        end
      end
    end
  end
end
`,
  };
}

const dataSpec = `require_relative '../support/data_reader'

# One test for each row of test data, in each browser. Add a row to add a test.
RSpec.describe 'login with test data' do
  rows = DataReader.read_json('login.json').map { |row| ["JSON: #{row['case']}", row] } +
         DataReader.read_csv('login.csv').map { |row| ["CSV: #{row['case']}", row] }

  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }
      let(:login_page) { LoginPage.new(driver) }

      after { driver.quit }

      rows.each do |name, row|
        it name do
          login_page.goto
          login_page.login(row['username'], row['password'])
          expect(login_page.message_is?(row['expected'])).to be(true)
        end
      end
    end
  end
end
`;

function bddFiles(config: ProjectConfig, samples: boolean): Record<string, string> {
  const steps = sentences.map(s => {
    const ps = placeholders(s);
    const args = ps.map((p, i) => p === 'n' ? 'number' : p === 'f' ? 'seconds' : `${p === 't' ? 'target' : 'value'}${ps.filter(q => q === p).length > 1 ? i : ''}`);
    const target = s.target !== undefined ? `'${s.target}'` : ps.includes('t') ? 'target' : "''";
    const value = ps.includes('v') ? 'value' : ps.includes('n') ? 'number.to_s' : ps.includes('f') ? 'seconds.to_s' : "''";
    const annotation = s.text.startsWith('I open') ? 'Given' : /^(I see|I do not see|the |\{t\} (has|is)|I see \{n\})/.test(s.text) ? 'Then' : 'When';
    return `${annotation}(${JSON.stringify(cucumberExpression(s)).replace(/#\{/g, '\\#{')}) do${args.length ? ` |${args.join(', ')}|` : ''}
  @actions.run('${s.keyword}', ${target}, ${value})
end`;
  }).join('\n\n');
  const junit = has(config, 'junit-report') || junitOn(config);
  const files: Record<string, string> = {
    'cucumber.yml': `# Scenarios tagged @fixme have notes instead of some steps, so they do not run.
default: --tags 'not @fixme' --format pretty${junit ? ' --format junit --out reports' : ''}
`,
    'features/support/env.rb': `${has(config, 'dotenv') ? "# Reads settings such as BASE_URL from .env when the file exists.\nrequire 'dotenv/load'\n" : ''}require 'selenium-webdriver'

require_relative '../../support/settings'
require_relative '../../support/driver_factory'
require_relative '../../keywords/actions'
${samples ? "require_relative '../../pages/login_page'\n" : ''}
# The browser: the BROWSER environment variable, or the first of Settings::BROWSERS.
def browser_name
  Settings.get('BROWSER') || Settings::BROWSERS.first
end

# Opens a browser before each scenario and closes it after.
Before do
  @driver = DriverFactory.create(browser_name)
  @actions = Actions.new(@driver)
end

After do |scenario|
  FailureScreenshots.save(@driver, scenario.name) if @driver && scenario.failed?
  @driver&.quit
end
`,
    'keywords/actions.rb': actions,
    'pages/steps_page.rb': helpers.seleniumRuby,
    'features/step_definitions/common_steps.rb': `# Steps for the feature files. A target is text such as label:Username, role:button:Log in,
# text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
# Cucumber matches a step by its text, after Given, When, Then or And.

${steps}
`,
  };
  if (samples) {
    files['features/login.feature'] = loginFeature();
    files['features/step_definitions/login_steps.rb'] = `# The steps of features/login.feature. They use the page objects.
Given('I am on the login page') do
  @login_page = LoginPage.new(@driver)
  @login_page.goto
end

When('I log in as {string} with password {string}') do |username, password|
  @login_page.login(username, password)
end

Then('I see the message {string}') do |message|
  raise "The message is not \\"#{message}\\"" unless @login_page.message_is?(message)
end
`;
  }
  return files;
}

/** The files of the pattern, except page objects, settings and the driver factory, which every pattern has. */
export function rubyPattern(config: ProjectConfig): LanguagePattern {
  const samples = samplesOn(config);
  const paths: PatternPaths = {
    pages: 'pages/', tests: 'spec/', dataReader: 'support/data_reader.rb', keywords: 'keywords/actions.rb',
    businessKeywords: 'keywords/business_keywords.rb', steps: 'features/step_definitions/', features: 'features/',
    run: 'bundle exec cucumber (in the first browser of Settings::BROWSERS; set BROWSER to choose another)',
  };
  let files: Record<string, string> = {};
  switch (config.pattern) {
    case 'data-driven':
      files = { 'support/data_reader.rb': dataReader, ...dataSamples(), 'spec/login_data_spec.rb': dataSpec };
      break;
    case 'keyword-driven':
      files = {
        'support/data_reader.rb': dataReader,
        ...keywordFiles(),
        ...(samples ? keywordSamples() : { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'hybrid':
      files = {
        'support/data_reader.rb': dataReader,
        ...hybridFiles(samples),
        ...(samples ? hybridSamples() : { 'test-data/.gitkeep': '', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'bdd':
      files = bddFiles(config, samples);
      break;
  }
  return { files, readme: patternReadme(config.pattern, paths) };
}
