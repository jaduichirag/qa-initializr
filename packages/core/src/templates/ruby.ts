import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { rubyScreenshots } from './failureScreenshots.ts';
import { rubyPattern } from './patternsRuby.ts';
import { azurePipeline, baseUrlNote, fileCollector, layoutFromFiles, samplesOn, yourAppUrl, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';
import { applyOptions, junitOn } from './options.ts';
import { applyPipelines } from './pipelines.ts';

export function rubyFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const { files, add, finish } = fileCollector(config);
  const dotenv = has(config, 'dotenv');
  const junit = has(config, 'junit-report') || junitOn(config);
  const bdd = config.pattern === 'bdd';
  const run = bdd ? 'bundle exec cucumber' : 'bundle exec rspec';

  add('Gemfile', `source 'https://rubygems.org'

${Object.keys(config.packages).sort().map(name => `gem '${name}', '${config.packages[name]}'`).join('\n')}
`);
  add('.rspec', `--require spec_helper
--format documentation
${junit ? '--format RspecJunitFormatter\n--out reports/rspec.xml\n' : ''}`);

  add('spec/spec_helper.rb', `${dotenv ? "# Reads settings such as BASE_URL from .env when the file exists.\nrequire 'dotenv/load'\n" : ''}require 'selenium-webdriver'

require_relative '../support/settings'
require_relative '../support/driver_factory'
${samplesOn(config) ? "require_relative '../pages/login_page'\n" : "require_relative '../pages/base_page'\n"}
RSpec.configure do |config|
  config.disable_monkey_patching!
  config.expect_with(:rspec) { |c| c.syntax = :expect }
end
`);

  add('support/settings.rb', `# Settings for the tests, from environment variables${dotenv ? ' or a .env file' : ''}.
module Settings
  # Each test runs once in each of these browsers.
  BROWSERS = %w[${config.browsers.join(' ')}].freeze

  def self.get(name)
    value = ENV.fetch(name, nil)
    value.nil? || value.strip.empty? ? nil : value
  end

${samplesOn(config) ? `  # The app under test. Set BASE_URL to test your own app; without it, the demo page in demo-site/ opens.
  def self.base_url
    get('BASE_URL') || begin
      path = File.expand_path('../demo-site', __dir__)
      "#{path.start_with?('/') ? 'file://' : 'file:///'}#{path}/"
    end
  end` : `  # The app under test. Set BASE_URL to the address of your app.
  def self.base_url
    get('BASE_URL') || '${yourAppUrl}'
  end`}

  # The browser is hidden in CI. Set HEADLESS=true or false to choose.
  def self.headless?
    value = get('HEADLESS')
    return value.casecmp?('true') if value

    !get('CI').nil?
  end
end
`);

  add('support/failure_screenshots.rb', rubyScreenshots);
  add('support/driver_factory.rb', `require_relative 'failure_screenshots'

# Creates browsers. Selenium Manager downloads the right driver, so no driver setup is needed.
module DriverFactory
  def self.create(browser)
    start(browser).extend(FailureScreenshots::OnQuit)
  end

  def self.start(browser)
    headless = Settings.headless?
    case browser
    when 'chrome'
      options = Selenium::WebDriver::Chrome::Options.new
      options.add_argument('--headless=new') if headless
      Selenium::WebDriver.for(:chrome, options: options)
    when 'firefox'
      options = Selenium::WebDriver::Firefox::Options.new
      options.add_argument('-headless') if headless
      Selenium::WebDriver.for(:firefox, options: options)
    when 'edge'
      options = Selenium::WebDriver::Edge::Options.new
      options.add_argument('--headless=new') if headless
      Selenium::WebDriver.for(:edge, options: options)
    else
      raise ArgumentError, "Unknown browser: #{browser}"
    end
  end
  private_class_method :start
end
`);

  add('pages/base_page.rb', `# Code that every page object shares.
class BasePage
  def initialize(driver)
    @driver = driver
    @wait = Selenium::WebDriver::Wait.new(
      timeout: 10,
      ignore: [Selenium::WebDriver::Error::NoSuchElementError, Selenium::WebDriver::Error::StaleElementReferenceError]
    )
  end

  # Opens a path relative to the base URL.
  def open(path)
    base = Settings.base_url
    @driver.navigate.to(base.end_with?('/') ? base + path : "#{base}/#{path}")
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
end
`);

  add('pages/login_page.rb', `require_relative 'base_page'

class LoginPage < BasePage
  USERNAME = [:id, 'username'].freeze
  PASSWORD = [:id, 'password'].freeze
  SUBMIT = [:css, 'button[type=submit]'].freeze
  MESSAGE = [:id, 'message'].freeze

  def goto
    open('login.html')
  end

  def login(username, password)
    type(USERNAME, username)
    type(PASSWORD, password)
    click(SUBMIT)
  end

  def message_is?(text)
    text_present?(MESSAGE, text)
  end
end
`);

  if (config.pattern === 'pom') add('spec/login_spec.rb', `RSpec.describe 'login' do
  Settings::BROWSERS.each do |browser|
    context "in #{browser}" do
      let(:driver) { DriverFactory.create(browser) }
      let(:login_page) { LoginPage.new(driver) }

      before { login_page.goto }
      after { driver.quit }

      it 'logs in with the right password' do
        login_page.login('${demoUser}', '${demoPassword}')
        expect(login_page.message_is?('${successText}')).to be(true)
      end

      it 'shows an error for a wrong password' do
        login_page.login('${demoUser}', 'wrong-password')
        expect(login_page.message_is?('${errorText}')).to be(true)
      end
    end
  end
end
`);

  const pattern = rubyPattern(config);
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);
  add('demo-site/login.html', demoLoginPage());
  if (dotenv)
    add('.env.example', envExample(config));
  add('.gitignore', `.bundle/
vendor/
reports/
test-results/
.env
`);
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: '3.4'
          bundler-cache: true
      - run: ${run}
${junit ? `      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: ${bdd ? 'cucumber-report' : 'rspec-report'}
          path: reports/
          retention-days: 14
` : ''}`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - task: UseRubyVersion@0
    inputs:
      versionSpec: '>= 3.2'
  - script: |
      gem install bundler
      bundle install
    displayName: Install gems
  - script: ${run}
    displayName: Run tests
${junit ? `  - task: PublishTestResults@2
    condition: succeededOrFailed()
    inputs:
      testResultsFormat: JUnit
      testResultsFiles: ${bdd ? "'reports/*.xml'" : 'reports/rspec.xml'}
` : ''}`));
  }
  applyOptions(config, files);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: ['# Needs Ruby 3.2 or newer.', 'bundle install'],
    test: `${run}\n# Set HEADLESS=true to hide the browser.`,
    layout: layoutFromFiles(files.map(f => f.path)),
    baseUrlNote: baseUrlNote(config, 'LoginPage#goto'),
    ...(pattern.readme ? { pattern: pattern.readme } : {}),
  }));
  return files;
}
