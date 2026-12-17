import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { javaScreenshots } from './failureScreenshots.ts';
import { javaPattern } from './patternsJava.ts';
import { azurePipeline, baseUrlNote, fileCollector, layoutFromFiles, samplesOn, yourAppUrl, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';
import { applyOptions } from './options.ts';
import { applyPipelines } from './pipelines.ts';
import { applySelenide, usesSelenide } from './selenide.ts';
import { helpers } from '../testcases.ts';

const javaRoot = 'src/test/java/com/example';

function artifactId(projectName: string): string {
  return projectName.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

function pom(config: ProjectConfig): string {
  const v = (name: string) => config.packages[name];
  const dotenv = has(config, 'dotenv');
  const selenide = usesSelenide(config);
  const playwright = config.framework === 'playwright';
  const main = playwright
    ? { group: 'com.microsoft.playwright', artifact: 'playwright', property: 'playwright.version', version: v('com.microsoft.playwright:playwright') }
    : { group: 'org.seleniumhq.selenium', artifact: 'selenium-java', property: 'selenium.version', version: v('org.seleniumhq.selenium:selenium-java') };
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>

  <groupId>com.example</groupId>
  <artifactId>${artifactId(config.projectName)}</artifactId>
  <version>1.0.0</version>

  <properties>
    <maven.compiler.release>17</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <${main.property}>${main.version}</${main.property}>
${selenide ? `    <selenide.version>${v('com.codeborne:selenide')}</selenide.version>\n` : ''}    <junit.version>${v('org.junit.jupiter:junit-jupiter')}</junit.version>
${dotenv ? `    <dotenv.version>${v('io.github.cdimascio:dotenv-java')}</dotenv.version>\n` : ''}${patternPackages(config).map(p => `    <${p.property}>${p.version}</${p.property}>\n`).join('')}  </properties>

  <dependencies>
    <dependency>
      <groupId>${main.group}</groupId>
      <artifactId>${main.artifact}</artifactId>
      <version>\${${main.property}}</version>
      <scope>test</scope>
    </dependency>
${selenide ? `    <dependency>
      <groupId>com.codeborne</groupId>
      <artifactId>selenide</artifactId>
      <version>\${selenide.version}</version>
      <scope>test</scope>
    </dependency>
` : ''}    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>\${junit.version}</version>
      <scope>test</scope>
    </dependency>
${patternDependencies(config)}${dotenv ? `    <dependency>
      <groupId>io.github.cdimascio</groupId>
      <artifactId>dotenv-java</artifactId>
      <version>\${dotenv.version}</version>
      <scope>test</scope>
    </dependency>
` : ''}  </dependencies>

  <build>
    <plugins>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-compiler-plugin</artifactId>
        <version>${v('org.apache.maven.plugins:maven-compiler-plugin')}</version>
      </plugin>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-surefire-plugin</artifactId>
        <version>${v('org.apache.maven.plugins:maven-surefire-plugin')}</version>
      </plugin>
    </plugins>
  </build>
</project>
`;
}

/** The packages of the design pattern: Jackson for test data and tables, Cucumber for BDD. */
function patternPackages(config: ProjectConfig): Array<{ group: string, artifact: string, property: string, version: string }> {
  return ['com.fasterxml.jackson.core:jackson-databind', 'io.cucumber:cucumber-java']
    .filter(name => config.packages[name])
    .map(name => {
      const [group, artifact] = name.split(':');
      return { group, artifact, property: `${artifact.split('-')[0]}.version`, version: config.packages[name] };
    });
}

function patternDependencies(config: ProjectConfig): string {
  return patternPackages(config).map(p => `    <dependency>
      <groupId>${p.group}</groupId>
      <artifactId>${p.artifact}</artifactId>
      <version>\${${p.property}}</version>
      <scope>test</scope>
    </dependency>
`).join('');
}

function settings(config: ProjectConfig): string {
  const dotenv = has(config, 'dotenv');
  // Playwright runs headless by default, as in its other languages. Selenium shows the browser
  // unless it runs in CI.
  const headlessDefault = config.framework === 'playwright' ? 'true' : 'get("CI") != null';
  return `package com.example.support;

${dotenv ? 'import io.github.cdimascio.dotenv.Dotenv;\n' : ''}import java.nio.file.Path;
import java.util.List;

/** Settings for the tests, from environment variables${dotenv ? ' or a .env file' : ''}. */
public final class Settings {
${dotenv ? '  private static final Dotenv ENV = Dotenv.configure().ignoreIfMissing().load();\n\n' : ''}  /** Each test runs once in each of these browsers. */
  public static final List<String> BROWSERS = List.of(${config.browsers.map(b => `"${b}"`).join(', ')});

  private Settings() {
  }

  private static String get(String name) {
    ${dotenv ? 'String value = ENV.get(name);' : 'String value = System.getenv(name);'}
    return value == null || value.isBlank() ? null : value;
  }

${samplesOn(config) ? `  /** The app under test. Set BASE_URL to test your own app; without it, the demo page in demo-site/ opens. */
  public static String baseUrl() {
    String value = get("BASE_URL");
    return value != null ? value : Path.of("demo-site").toAbsolutePath().toUri().toString();
  }` : `  /** The app under test. Set BASE_URL to the address of your app. */
  public static String baseUrl() {
    String value = get("BASE_URL");
    return value != null ? value : "${yourAppUrl}";
  }`}

  /** Set HEADLESS=${config.framework === 'playwright' ? 'false' : 'true or false'} to ${config.framework === 'playwright' ? 'watch the browser' : 'choose; by default the browser is hidden only in CI'}. */
  public static boolean headless() {
    String value = get("HEADLESS");
    if (value != null)
      return Boolean.parseBoolean(value);
    return ${headlessDefault};
  }

  /** The browsers for a parameterized test. */
  public static List<String> browsers() {
    return BROWSERS;
  }
}
`;
}

// ---------- Selenium ----------

const seleniumDriverFactory = `package com.example.support;

import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;
import org.openqa.selenium.edge.EdgeDriver;
import org.openqa.selenium.edge.EdgeOptions;
import org.openqa.selenium.firefox.FirefoxDriver;
import org.openqa.selenium.firefox.FirefoxOptions;

/** Creates browsers. Selenium Manager downloads the right driver, so no driver setup is needed. */
public final class DriverFactory {
  private DriverFactory() {
  }

  public static WebDriver create(String browser) {
    return FailureScreenshots.watch(start(browser));
  }

  private static WebDriver start(String browser) {
    boolean headless = Settings.headless();
    switch (browser) {
      case "chrome": {
        ChromeOptions options = new ChromeOptions();
        if (headless)
          options.addArguments("--headless=new");
        return new ChromeDriver(options);
      }
      case "firefox": {
        FirefoxOptions options = new FirefoxOptions();
        if (headless)
          options.addArguments("-headless");
        return new FirefoxDriver(options);
      }
      case "edge": {
        EdgeOptions options = new EdgeOptions();
        if (headless)
          options.addArguments("--headless=new");
        return new EdgeDriver(options);
      }
      default:
        throw new IllegalArgumentException("Unknown browser: " + browser);
    }
  }
}
`;

const seleniumBasePage = `package com.example.pages;

import com.example.support.Settings;
import java.net.URI;
import java.time.Duration;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;

/** Code that every page object shares. */
public abstract class BasePage {
  protected final WebDriver driver;
  protected final WebDriverWait wait;

  protected BasePage(WebDriver driver) {
    this.driver = driver;
    this.wait = new WebDriverWait(driver, Duration.ofSeconds(10));
  }

  /** Opens a path relative to the base URL. */
  protected void open(String path) {
    driver.get(URI.create(Settings.baseUrl()).resolve(path).toString());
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
  }
}
`;

const seleniumLoginPage = `package com.example.pages;

import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;

public class LoginPage extends BasePage {
  private static final By USERNAME = By.id("username");
  private static final By PASSWORD = By.id("password");
  private static final By SUBMIT = By.cssSelector("button[type=submit]");
  private static final By MESSAGE = By.id("message");

  public LoginPage(WebDriver driver) {
    super(driver);
  }

  public LoginPage goTo() {
    open("login.html");
    return this;
  }

  public void login(String username, String password) {
    type(USERNAME, username);
    type(PASSWORD, password);
    click(SUBMIT);
  }

  public boolean messageIs(String text) {
    return waitForText(MESSAGE, text);
  }
}
`;

const seleniumLoginTest = `package com.example.tests;

import static org.junit.jupiter.api.Assertions.assertTrue;

import com.example.pages.LoginPage;
import com.example.support.DriverFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.openqa.selenium.WebDriver;

class LoginTest {
  private WebDriver driver;

  private LoginPage openLoginPage(String browser) {
    driver = DriverFactory.create(browser);
    return new LoginPage(driver).goTo();
  }

  @AfterEach
  void quit() {
    if (driver != null)
      driver.quit();
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void logsInWithTheRightPassword(String browser) {
    LoginPage loginPage = openLoginPage(browser);
    loginPage.login("${demoUser}", "${demoPassword}");
    assertTrue(loginPage.messageIs("${successText}"));
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void showsAnErrorForAWrongPassword(String browser) {
    LoginPage loginPage = openLoginPage(browser);
    loginPage.login("${demoUser}", "wrong-password");
    assertTrue(loginPage.messageIs("${errorText}"));
  }
}
`;

// ---------- Playwright ----------

const playwrightBrowserFactory = `package com.example.support;

import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Playwright;

/** Starts browsers. Playwright downloads them the first time it runs. */
public final class BrowserFactory {
  private BrowserFactory() {
  }

  public static Browser launch(Playwright playwright, String name) {
    BrowserType type = switch (name) {
      case "chromium" -> playwright.chromium();
      case "firefox" -> playwright.firefox();
      case "webkit" -> playwright.webkit();
      default -> throw new IllegalArgumentException("Unknown browser: " + name);
    };
    return FailureScreenshots.watch(type.launch(new BrowserType.LaunchOptions().setHeadless(Settings.headless())));
  }
}
`;

const playwrightBasePage = `package com.example.pages;

import com.microsoft.playwright.Page;

/** Code that every page object shares. */
public abstract class BasePage {
  protected final Page page;

  protected BasePage(Page page) {
    this.page = page;
  }

  /** Opens a path relative to the base URL of the browser context. */
  protected void open(String path) {
    page.navigate(path);
  }
}
`;

const playwrightLoginPage = `package com.example.pages;

import com.microsoft.playwright.Locator;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.options.AriaRole;

public class LoginPage extends BasePage {
  private final Locator username;
  private final Locator password;
  private final Locator submit;
  private final Locator message;

  public LoginPage(Page page) {
    super(page);
    username = page.getByLabel("Username");
    password = page.getByLabel("Password");
    submit = page.getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("Log in"));
    message = page.getByRole(AriaRole.STATUS);
  }

  public LoginPage goTo() {
    open("login.html");
    return this;
  }

  public void login(String user, String pass) {
    username.fill(user);
    password.fill(pass);
    submit.click();
  }

  public Locator message() {
    return message;
  }
}
`;

const playwrightLoginTest = `package com.example.tests;

import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;

import com.example.pages.LoginPage;
import com.example.support.BrowserFactory;
import com.example.support.Settings;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.Playwright;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

class LoginTest {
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

  private LoginPage openLoginPage(String browserName) {
    browser = BrowserFactory.launch(playwright, browserName);
    context = browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()));
    return new LoginPage(context.newPage()).goTo();
  }

  @AfterEach
  void closeBrowser() {
    if (context != null)
      context.close();
    if (browser != null)
      browser.close();
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void logsInWithTheRightPassword(String browserName) {
    LoginPage loginPage = openLoginPage(browserName);
    loginPage.login("${demoUser}", "${demoPassword}");
    assertThat(loginPage.message()).hasText("${successText}");
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void showsAnErrorForAWrongPassword(String browserName) {
    LoginPage loginPage = openLoginPage(browserName);
    loginPage.login("${demoUser}", "wrong-password");
    assertThat(loginPage.message()).hasText("${errorText}");
  }
}
`;

export function javaFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const playwright = config.framework === 'playwright';
  const { files, add, finish } = fileCollector(config);
  add('pom.xml', pom(config));
  add(`${javaRoot}/support/Settings.java`, settings(config));
  if (playwright) {
    add(`${javaRoot}/support/BrowserFactory.java`, playwrightBrowserFactory);
    add(`${javaRoot}/pages/BasePage.java`, playwrightBasePage);
    add(`${javaRoot}/pages/LoginPage.java`, playwrightLoginPage);
    if (config.pattern === 'pom')
      add(`${javaRoot}/tests/LoginTest.java`, playwrightLoginTest);
  } else {
    add(`${javaRoot}/support/DriverFactory.java`, seleniumDriverFactory);
    add(`${javaRoot}/pages/BasePage.java`, seleniumBasePage);
    add(`${javaRoot}/pages/LoginPage.java`, seleniumLoginPage);
    if (config.pattern === 'pom')
      add(`${javaRoot}/tests/LoginTest.java`, seleniumLoginTest);
  }
  const pattern = javaPattern(config);
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);
  for (const [path, content] of Object.entries(javaScreenshots(config)))
    add(path, content);
  add('src/test/resources/junit-platform.properties', `# Finds FailureScreenshots, which saves a screenshot when a test fails.
junit.jupiter.extensions.autodetection.enabled=true
${has(config, 'parallel') ? `# Run test classes at the same time. Each test creates its own browser.
junit.jupiter.execution.parallel.enabled=true
junit.jupiter.execution.parallel.mode.default=same_thread
junit.jupiter.execution.parallel.mode.classes.default=concurrent
` : ''}`);
  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample(config));
  add('.gitignore', `target/
test-results/
.idea/
*.iml
.env
`);
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '21'
          cache: maven
      - run: mvn -B test
      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: surefire-reports
          path: target/surefire-reports/
          retention-days: 14
`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - script: |
      export JAVA_HOME=$JAVA_HOME_21_X64
      mvn -B test
    displayName: Run tests
  - task: PublishTestResults@2
    condition: succeededOrFailed()
    inputs:
      testResultsFormat: JUnit
      testResultsFiles: '**/surefire-reports/TEST-*.xml'
`));
  }
  const factory = playwright ? 'BrowserFactory.java' : 'DriverFactory.java';
  applyOptions(config, files);
  applySelenide(config, files, helpers.selenideJava);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: ['# Needs JDK 17 or newer and Maven 3.9 or newer.', 'mvn -B test-compile'],
    test: playwright
      ? 'mvn test\n# Playwright downloads its browsers the first time. Set HEADLESS=false to watch the browser.'
      : 'mvn test\n# Set HEADLESS=true to hide the browser.',
    layout: layoutFromFiles(files.map(f => f.path)),
    baseUrlNote: baseUrlNote(config, 'LoginPage.goTo()'),
    ...(pattern.readme ? { pattern: pattern.readme } : {}),
  }));
  return files;
}
