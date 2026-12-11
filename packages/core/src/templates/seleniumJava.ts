import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { azurePipeline, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';

const javaRoot = 'src/test/java/com/example';

function artifactId(projectName: string): string {
  return projectName.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

function version(config: ProjectConfig, name: string): string {
  return config.packages[name];
}

function pom(config: ProjectConfig): string {
  const dotenv = has(config, 'dotenv');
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
    <selenium.version>${version(config, 'org.seleniumhq.selenium:selenium-java')}</selenium.version>
    <junit.version>${version(config, 'org.junit.jupiter:junit-jupiter')}</junit.version>
${dotenv ? `    <dotenv.version>${version(config, 'io.github.cdimascio:dotenv-java')}</dotenv.version>\n` : ''}  </properties>

  <dependencies>
    <dependency>
      <groupId>org.seleniumhq.selenium</groupId>
      <artifactId>selenium-java</artifactId>
      <version>\${selenium.version}</version>
      <scope>test</scope>
    </dependency>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>\${junit.version}</version>
      <scope>test</scope>
    </dependency>
${dotenv ? `    <dependency>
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
        <version>${version(config, 'org.apache.maven.plugins:maven-compiler-plugin')}</version>
      </plugin>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-surefire-plugin</artifactId>
        <version>${version(config, 'org.apache.maven.plugins:maven-surefire-plugin')}</version>
      </plugin>
    </plugins>
  </build>
</project>
`;
}

function settings(config: ProjectConfig): string {
  const dotenv = has(config, 'dotenv');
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

  /** The app under test. Set BASE_URL to test your own app; without it, the demo page in demo-site/ opens. */
  public static String baseUrl() {
    String value = get("BASE_URL");
    return value != null ? value : Path.of("demo-site").toAbsolutePath().toUri().toString();
  }

  /** Headless in CI; set HEADLESS=false to watch the browser. */
  public static boolean headless() {
    String value = get("HEADLESS");
    if (value != null)
      return Boolean.parseBoolean(value);
    return get("CI") != null;
  }

  /** The browsers for a parameterized test. */
  public static List<String> browsers() {
    return BROWSERS;
  }
}
`;
}

const driverFactory = `package com.example.support;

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

const basePage = `package com.example.pages;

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

const loginPage = `package com.example.pages;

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

const loginTest = `package com.example.tests;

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

export function seleniumJavaFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const files: PlannedFile[] = [];
  const add = (path: string, content: string) => files.push({ path, content });
  add('pom.xml', pom(config));
  add(`${javaRoot}/support/Settings.java`, settings(config));
  add(`${javaRoot}/support/DriverFactory.java`, driverFactory);
  add(`${javaRoot}/pages/BasePage.java`, basePage);
  add(`${javaRoot}/pages/LoginPage.java`, loginPage);
  add(`${javaRoot}/tests/LoginTest.java`, loginTest);
  if (has(config, 'parallel')) {
    add('src/test/resources/junit-platform.properties', `# Run test classes at the same time. Each test creates its own browser.
junit.jupiter.execution.parallel.enabled=true
junit.jupiter.execution.parallel.mode.default=same_thread
junit.jupiter.execution.parallel.mode.classes.default=concurrent
`);
  }
  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample());
  add('.gitignore', `target/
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
  add('README.md', projectReadme(config, combo, {
    setup: ['# Needs JDK 17 or newer and Maven 3.9 or newer.', 'mvn -B test-compile'],
    test: 'mvn test\n# Set HEADLESS=true to hide the browser.',
    layout: `
pom.xml
src/test/java/com/example/
  pages/
    BasePage.java
    LoginPage.java
  support/
    DriverFactory.java
    Settings.java
  tests/
    LoginTest.java
demo-site/
  login.html`,
    baseUrlNote: has(config, 'dotenv')
      ? 'To test your own app, copy `.env.example` to `.env` and set `BASE_URL`. Then change the path in `LoginPage.goTo()`.'
      : 'To test your own app, set the `BASE_URL` environment variable. Then change the path in `LoginPage.goTo()`.',
  }));
  return files;
}
