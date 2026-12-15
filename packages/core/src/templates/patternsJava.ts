import type { ProjectConfig } from '../types.ts';
import { helpers } from '../testcases.ts';
import { samplesOn } from './common.ts';
import { dataSamples, hybridSamples, keywordSamples, loginFeature, patternReadme, placeholders, sentenceMethods, sentences, cucumberExpression, type PatternPaths } from './patternShared.ts';
import type { LanguagePattern } from './patternsPython.ts';

const r = String.raw;
const root = 'src/test/java/com/example';

const dataReader = r`package com.example.support;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Reads test data: JSON and CSV files, by default from test-data/. */
public final class DataReader {
  private static final Path DATA_DIR = Path.of("test-data");
  private static final ObjectMapper JSON = new ObjectMapper();

  private DataReader() {
  }

  /** The rows of a JSON file: a list of objects with text values. */
  public static List<Map<String, String>> readJson(String file) {
    return readJson(file, new TypeReference<List<Map<String, String>>>() { });
  }

  public static <T> T readJson(String file, TypeReference<T> type) {
    try {
      return JSON.readValue(DATA_DIR.resolve(file).toFile(), type);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  public static List<Map<String, String>> readCsv(String file) {
    return readCsv(DATA_DIR, file);
  }

  /** The rows of a CSV file. The first row has the column names. */
  public static List<Map<String, String>> readCsv(Path dir, String file) {
    try {
      List<List<String>> lines = parseCsv(Files.readString(dir.resolve(file), StandardCharsets.UTF_8));
      List<Map<String, String>> rows = new ArrayList<>();
      if (lines.isEmpty())
        return rows;
      List<String> columns = lines.get(0);
      for (List<String> line : lines.subList(1, lines.size())) {
        Map<String, String> row = new LinkedHashMap<>();
        for (int i = 0; i < columns.size(); i++)
          row.put(columns.get(i).trim(), i < line.size() ? line.get(i).trim() : "");
        rows.add(row);
      }
      return rows;
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** Reads CSV text: quoted cells, "" inside quotes, and line breaks inside quotes. */
  static List<List<String>> parseCsv(String text) {
    List<List<String>> rows = new ArrayList<>();
    List<String> row = new ArrayList<>();
    StringBuilder cell = new StringBuilder();
    boolean quoted = false;
    text = text.replace("﻿", "");
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (quoted) {
        if (c == '"' && i + 1 < text.length() && text.charAt(i + 1) == '"') {
          cell.append('"');
          i++;
        } else if (c == '"') {
          quoted = false;
        } else {
          cell.append(c);
        }
      } else if (c == '"') {
        quoted = true;
      } else if (c == ',') {
        row.add(cell.toString());
        cell.setLength(0);
      } else if (c == '\n' || c == '\r') {
        if (c == '\r' && i + 1 < text.length() && text.charAt(i + 1) == '\n')
          i++;
        row.add(cell.toString());
        cell.setLength(0);
        if (row.stream().anyMatch(s -> !s.isBlank()))
          rows.add(row);
        row = new ArrayList<>();
      } else {
        cell.append(c);
      }
    }
    row.add(cell.toString());
    if (row.stream().anyMatch(s -> !s.isBlank()))
      rows.add(row);
    return rows;
  }
}
`;

function playwrightActions(pkg: string): string {
  return r`package com.example.${pkg};

import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;

import com.microsoft.playwright.Locator;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.assertions.LocatorAssertions;
import com.microsoft.playwright.assertions.PageAssertions;
import com.microsoft.playwright.options.AriaRole;
import com.microsoft.playwright.options.LoadState;
import com.microsoft.playwright.options.MouseButton;
import com.microsoft.playwright.options.WaitForSelectorState;
import java.nio.file.Paths;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The keywords: what each step does. Each keyword gets the page, a target (such as
 * label:Username, role:button:Log in or a CSS selector) and a value. Add your own here.
 */
public final class Actions {
  private static final Pattern TARGET = Pattern.compile("^(label|text|role|placeholder|testid|css|xpath):([\\s\\S]*)$", Pattern.CASE_INSENSITIVE);

  private Actions() {
  }

  /** Finds an element by a target such as label:Username, role:button:Log in, testid:submit or a CSS selector. */
  public static Locator locate(Page page, String target) {
    Matcher match = TARGET.matcher(target.trim());
    if (!match.matches())
      return page.locator(target);
    String rest = match.group(2).trim();
    switch (match.group(1).toLowerCase()) {
      case "label": return page.getByLabel(rest);
      case "text": return page.getByText(rest);
      case "placeholder": return page.getByPlaceholder(rest);
      case "testid": return page.getByTestId(rest);
      case "xpath": return page.locator("xpath=" + rest);
      case "role": {
        int colon = rest.indexOf(':');
        AriaRole role = AriaRole.valueOf((colon < 0 ? rest : rest.substring(0, colon)).trim().toUpperCase());
        String name = colon < 0 ? "" : rest.substring(colon + 1).trim();
        return name.isEmpty() ? page.getByRole(role) : page.getByRole(role, new Page.GetByRoleOptions().setName(name));
      }
      default: return page.locator(rest);
    }
  }

  /** A pattern that finds the text. The browser runs it, so it escapes as JavaScript does, not with \Q...\E. */
  private static Pattern containing(String text) {
    return Pattern.compile(text.replaceAll("[\\\\^$.|?*+()\\[\\]{}/]", "\\\\$0"));
  }

  public static void run(Page page, String keyword, String target, String value) {
    switch (keyword) {
      case "open" -> page.navigate(value);
      case "type" -> locate(page, target).fill(value);
      case "click" -> locate(page, target).click();
      case "select" -> locate(page, target).selectOption(value);
      case "check" -> locate(page, target).check();
      case "press" -> {
        if (target.isEmpty())
          page.keyboard().press(value);
        else
          locate(page, target).press(value);
      }
      case "verifyText" -> assertThat(locate(page, target)).hasText(value);
      case "verifyContains" -> assertThat(locate(page, target)).containsText(value);
      case "verifyVisible" -> assertThat(locate(page, target)).isVisible();
      case "verifyUrl" -> assertThat(page).hasURL(containing(value));
      // Waits up to the test's time limit, as a loading spinner can take longer than an assertion.
      case "waitUntilGone" -> locate(page, target).waitFor(new Locator.WaitForOptions().setState(WaitForSelectorState.HIDDEN));
      case "waitForPageLoad" -> page.waitForLoadState(LoadState.LOAD);
      case "doubleClick" -> locate(page, target).dblclick();
      case "rightClick" -> locate(page, target).click(new Locator.ClickOptions().setButton(MouseButton.RIGHT));
      case "hover" -> locate(page, target).hover();
      case "clear" -> locate(page, target).clear();
      case "uncheck" -> locate(page, target).uncheck();
      case "upload" -> locate(page, target).setInputFiles(Paths.get(value));
      case "scrollTo" -> locate(page, target).scrollIntoViewIfNeeded();
      case "verifyHidden" -> assertThat(locate(page, target)).isHidden();
      case "verifyValue" -> assertThat(locate(page, target)).hasValue(value);
      case "verifyTitle" -> assertThat(page).hasTitle(containing(value));
      case "verifyCount" -> assertThat(locate(page, target)).hasCount((int) Double.parseDouble(value));
      case "verifyEnabled" -> assertThat(locate(page, target)).isEnabled();
      case "verifyDisabled" -> assertThat(locate(page, target)).isDisabled();
      case "verifyChecked" -> assertThat(locate(page, target)).isChecked();
      // The value is the element to drop on.
      case "dragTo" -> locate(page, target).dragTo(locate(page, value));
      case "waitUntilVisible" -> locate(page, target).waitFor(new Locator.WaitForOptions().setState(WaitForSelectorState.VISIBLE));
      case "waitUntilClickable" -> assertThat(locate(page, target)).isEnabled(new LocatorAssertions.IsEnabledOptions().setTimeout(30_000));
      case "waitForText" -> locate(page, target).filter(new Locator.FilterOptions().setHasText(value)).first().waitFor();
      case "waitForUrl" -> page.waitForURL(url -> url.contains(value));
      case "waitForTitle" -> assertThat(page).hasTitle(containing(value), new PageAssertions.HasTitleOptions().setTimeout(30_000));
      // A fixed pause in seconds. Prefer a wait for something on the page.
      case "pause" -> page.waitForTimeout(Double.parseDouble(value) * 1000);
      case "goBack" -> page.goBack();
      case "goForward" -> page.goForward();
      case "reload" -> page.reload();
      // Playwright handles an alert with a handler set before the step that opens it.
      case "acceptAlert" -> page.onceDialog(dialog -> {
        if (value.isEmpty())
          dialog.accept();
        else
          dialog.accept(value);
      });
      case "dismissAlert" -> page.onceDialog(dialog -> dialog.dismiss());
      case "runScript" -> page.evaluate(value);
      case "screenshot" -> page.screenshot(new Page.ScreenshotOptions()
          .setPath(Paths.get("screenshots", value.matches("(?i).*\\.(png|jpe?g)$") ? value : value + ".png")));
      default -> throw new IllegalArgumentException("Unknown keyword \"" + keyword + "\".");
    }
  }
}
`;
}

function seleniumActions(pkg: string): string {
  return r`package com.example.${pkg};

import com.example.pages.StepsPage;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.openqa.selenium.By;
import org.openqa.selenium.JavascriptExecutor;
import org.openqa.selenium.Keys;
import org.openqa.selenium.WebDriver;

/**
 * The keywords: what each step does. Each keyword gets a target (such as label:Username,
 * role:button:Log in or a CSS selector) and a value. StepsPage waits for each element.
 * Add your own here.
 */
public final class Actions {
  private static final Pattern TARGET = Pattern.compile("^(label|text|role|placeholder|testid|css|xpath):([\\s\\S]*)$", Pattern.CASE_INSENSITIVE);
  private static final String FIELD = "self::input or self::select or self::textarea";
  // Tables put the alert step before the step that opens the alert, so the page answers it.
  private static final String ALERT = "var accept = arguments[0], text = arguments[1];"
      + "window.alert = function () {};"
      + "window.confirm = function () { return accept; };"
      + "window.prompt = function () { return accept ? text : null; };";

  private final WebDriver driver;
  private final StepsPage steps;

  public Actions(WebDriver driver) {
    this.driver = driver;
    this.steps = new StepsPage(driver);
  }

  /** An XPath string, also for text with both kinds of quotes. */
  static String xpathText(String text) {
    if (!text.contains("'"))
      return "'" + text + "'";
    if (!text.contains("\""))
      return "\"" + text + "\"";
    return "concat('" + String.join("', \"'\", '", text.split("'", -1)) + "')";
  }

  /**
   * A locator for a target such as label:Username, role:button:Log in, text:Welcome,
   * placeholder:Search, testid:submit, xpath://h1 or a CSS selector. Selenium has no labels
   * or roles, so they become XPath that finds the same elements.
   */
  public static By by(String target) {
    Matcher match = TARGET.matcher(target.trim());
    if (!match.matches())
      return By.cssSelector(target.trim());
    String rest = match.group(2).trim();
    String v = xpathText(rest);
    switch (match.group(1).toLowerCase()) {
      case "css": return By.cssSelector(rest);
      case "xpath": return By.xpath(rest);
      case "testid": return By.cssSelector("[data-testid=\"" + rest + "\"]");
      case "placeholder": return By.cssSelector("[placeholder=\"" + rest + "\"]");
      case "label":
        return By.xpath("//*[" + FIELD + "][@id=//label[normalize-space()=" + v + "]/@for or ancestor::label[normalize-space()=" + v + "] or @aria-label=" + v + "]");
      case "role": {
        int colon = rest.indexOf(':');
        String role = (colon < 0 ? rest : rest.substring(0, colon)).trim().toLowerCase();
        String name = colon < 0 ? "" : rest.substring(colon + 1).trim();
        if (List.of("textbox", "checkbox", "combobox").contains(role) && !name.isEmpty())
          return by("label:" + name);
        String path = switch (role) {
          case "button" -> "//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']";
          case "link" -> "//*[self::a[@href] or @role='link']";
          case "heading" -> "//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']";
          default -> "//*[@role='" + role + "']";
        };
        if (!name.isEmpty()) {
          String n = xpathText(name);
          path += "[normalize-space()=" + n + " or @aria-label=" + n + " or @value=" + n + "]";
        }
        return By.xpath(path);
      }
      default:
        return By.xpath("//body//*[not(self::script or self::style)][contains(normalize-space(.), " + v + ")][not(.//*[contains(normalize-space(.), " + v + ")])]");
    }
  }

  /** A key by its Playwright name, such as Enter or ArrowDown, as Selenium has it: ENTER, ARROW_DOWN. */
  static String key(String name) {
    return name.replaceAll("([a-z])([A-Z])", "$1_$2").toUpperCase();
  }

  private static void check(boolean ok, String what) {
    if (!ok)
      throw new AssertionError(what);
  }

  public void run(String keyword, String target, String value) {
    switch (keyword) {
      case "open" -> steps.openPath(value);
      case "type" -> steps.fill(by(target), value);
      case "click" -> steps.clickOn(by(target));
      case "select" -> steps.select(by(target), value);
      case "check" -> steps.check(by(target));
      case "press" -> {
        if (target.isEmpty())
          driver.switchTo().activeElement().sendKeys(Keys.valueOf(key(value)));
        else
          steps.press(by(target), key(value));
      }
      case "verifyText", "verifyContains" -> check(steps.hasText(by(target), value), target + " does not show \"" + value + "\"");
      case "verifyVisible" -> check(steps.isVisible(by(target)), target + " is not visible");
      case "verifyUrl" -> check(steps.urlContains(value), "The URL does not contain \"" + value + "\"");
      case "waitUntilGone" -> steps.waitUntilGone(by(target));
      case "waitForPageLoad" -> steps.waitForPageLoad();
      case "doubleClick" -> steps.doubleClick(by(target));
      case "rightClick" -> steps.rightClick(by(target));
      case "hover" -> steps.hover(by(target));
      case "clear" -> steps.clear(by(target));
      case "uncheck" -> steps.uncheck(by(target));
      case "upload" -> steps.upload(by(target), value);
      case "scrollTo" -> steps.scrollTo(by(target));
      case "verifyHidden" -> check(steps.isHidden(by(target)), target + " is visible");
      case "verifyValue" -> check(steps.hasValue(by(target), value), target + " does not have the value \"" + value + "\"");
      case "verifyTitle" -> check(steps.titleContains(value), "The title does not contain \"" + value + "\"");
      case "verifyCount" -> check(steps.countIs(by(target), (int) Double.parseDouble(value)), target + " does not find " + value + " elements");
      case "verifyEnabled" -> check(steps.isEnabled(by(target)), target + " is not enabled");
      case "verifyDisabled" -> check(steps.isDisabled(by(target)), target + " is not disabled");
      case "verifyChecked" -> check(steps.isChecked(by(target)), target + " is not ticked");
      // The value is the element to drop on.
      case "dragTo" -> steps.dragTo(by(target), by(value));
      case "waitUntilVisible" -> steps.waitUntilVisible(by(target));
      case "waitUntilClickable" -> steps.waitUntilClickable(by(target));
      case "waitForText" -> steps.waitUntilText(by(target), value);
      case "waitForUrl" -> steps.waitUntilUrl(value);
      case "waitForTitle" -> steps.waitUntilTitle(value);
      // A fixed pause in seconds. Prefer a wait for something on the page.
      case "pause" -> steps.pause(Double.parseDouble(value));
      case "goBack" -> steps.goBack();
      case "goForward" -> steps.goForward();
      case "reload" -> steps.reload();
      case "acceptAlert" -> ((JavascriptExecutor) driver).executeScript(ALERT, true, value);
      case "dismissAlert" -> ((JavascriptExecutor) driver).executeScript(ALERT, false, "");
      case "runScript" -> steps.runScript(value);
      case "screenshot" -> steps.screenshot(value);
      default -> throw new IllegalArgumentException("Unknown keyword \"" + keyword + "\".");
    }
  }
}
`;
}

/** The browser of a test: opened before it and closed after it. */
function browserFields(playwright: boolean): string {
  return playwright ? `  private static Playwright playwright;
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

  private Page openPage(String browserName) {
    browser = BrowserFactory.launch(playwright, browserName);
    context = browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()));
    return context.newPage();
  }

  @AfterEach
  void closeBrowser() {
    if (context != null)
      context.close();
    if (browser != null)
      browser.close();
  }
` : `  private WebDriver driver;

  @AfterEach
  void quit() {
    if (driver != null)
      driver.quit();
  }
`;
}

function browserImports(playwright: boolean): string[] {
  return playwright
    ? ['com.example.support.BrowserFactory', 'com.example.support.Settings', 'com.microsoft.playwright.Browser', 'com.microsoft.playwright.BrowserContext', 'com.microsoft.playwright.Page',
      'com.microsoft.playwright.Playwright', 'org.junit.jupiter.api.AfterAll', 'org.junit.jupiter.api.AfterEach', 'org.junit.jupiter.api.BeforeAll']
    : ['com.example.support.DriverFactory', 'com.example.support.Settings', 'org.junit.jupiter.api.AfterEach', 'org.openqa.selenium.WebDriver'];
}

function imports(list: string[], statics: string[] = []): string {
  const sorted = [...new Set(list)].sort();
  return [...statics.map(s => `import static ${s};`), ...(statics.length ? [''] : []), ...sorted.map(i => `import ${i};`)].join('\n');
}

function dataTest(playwright: boolean): string {
  return `package com.example.tests;

${imports([...browserImports(playwright), 'com.example.pages.LoginPage', 'com.example.support.DataReader', 'java.util.Map', 'java.util.stream.Stream',
    'org.junit.jupiter.params.ParameterizedTest', 'org.junit.jupiter.params.provider.Arguments', 'org.junit.jupiter.params.provider.MethodSource'],
    playwright ? ['com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat'] : ['org.junit.jupiter.api.Assertions.assertTrue'])}

/** One test for each row of test data, in each browser. Add a row to add a test. */
class LoginDataTest {
${browserFields(playwright)}
  static Stream<Arguments> rows() {
    return Settings.browsers().stream().flatMap(browser -> Stream.concat(
        DataReader.readJson("login.json").stream().map(row -> Arguments.of(browser, "JSON: " + row.get("case"), row)),
        DataReader.readCsv("login.csv").stream().map(row -> Arguments.of(browser, "CSV: " + row.get("case"), row))));
  }

  @ParameterizedTest(name = "{1} ({0})")
  @MethodSource("rows")
  void logsIn(String browserName, String name, Map<String, String> row) {
    LoginPage loginPage = new LoginPage(${playwright ? 'openPage(browserName)' : 'driver = DriverFactory.create(browserName)'}).goTo();
    loginPage.login(row.get("username"), row.get("password"));
    ${playwright ? 'assertThat(loginPage.message()).hasText(row.get("expected"));' : 'assertTrue(loginPage.messageIs(row.get("expected")));'}
  }
}
`;
}

function keywordFiles(playwright: boolean): Record<string, string> {
  return {
    [`${root}/keywords/Actions.java`]: playwright ? playwrightActions('keywords') : seleniumActions('keywords'),
    [`${root}/keywords/ObjectRepository.java`]: r`package com.example.keywords;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.stream.Stream;

/** The elements of the tables, by name, from all JSON files in object-repository/. */
public final class ObjectRepository {
  private static final Map<String, Map<String, String>> ELEMENTS = load();

  private ObjectRepository() {
  }

  private static Map<String, Map<String, String>> load() {
    Map<String, Map<String, String>> elements = new HashMap<>();
    ObjectMapper mapper = new ObjectMapper();
    try (Stream<Path> files = Files.walk(Path.of("object-repository"))) {
      for (Path file : files.filter(f -> f.toString().endsWith(".json")).sorted().toList())
        elements.putAll(mapper.readValue(file.toFile(), new TypeReference<Map<String, Map<String, String>>>() { }));
      return elements;
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /**
   * The target of an element, such as label:Username. Each element has one of: label, role
   * (with an optional name), testId, text or css (css that starts with xpath= is an XPath).
   */
  public static String targetOf(String name) {
    if (name == null || name.isEmpty())
      return "";
    Map<String, String> element = ELEMENTS.get(name);
    if (element == null)
      throw new IllegalArgumentException("\"" + name + "\" is not in object-repository/.");
    if (has(element, "label"))
      return "label:" + element.get("label");
    if (has(element, "role"))
      return has(element, "name") ? "role:" + element.get("role") + ":" + element.get("name") : "role:" + element.get("role");
    if (has(element, "testId"))
      return "testid:" + element.get("testId");
    if (has(element, "text"))
      return "text:" + element.get("text");
    String css = element.getOrDefault("css", "");
    if (css.startsWith("xpath="))
      return "xpath:" + css.substring("xpath=".length());
    if (!css.isEmpty())
      return "css:" + css;
    throw new IllegalArgumentException("\"" + name + "\" in object-repository/ needs one of: label, role, testId, text, css.");
  }

  private static boolean has(Map<String, String> element, String key) {
    return element.get(key) != null && !element.get(key).isEmpty();
  }
}
`,
    [`${root}/keywords/TestCases.java`]: r`package com.example.keywords;

import com.example.support.DataReader;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/** Reads test-cases/ and its folders: each CSV file is one test case, and each row one step. */
public final class TestCases {
  private static final Path DIR = Path.of("test-cases");
  /** Set TEST_CASE to run only some test cases, such as: log in, log out. */
  private static final List<String> ONLY = Stream.of(System.getenv().getOrDefault("TEST_CASE", "").split(","))
      .map(String::trim).filter(name -> !name.isEmpty()).toList();
  /** mvn test -Dtags=smoke,regression runs only the test cases of these suites. */
  private static final List<String> TAGS = tags(System.getProperty("tags", ""));

  private TestCases() {
  }

  /** A test case: its name, from the file name, the suites it is in, and its steps. */
  public record TestCase(String name, List<String> tags, List<Map<String, String>> steps) {
    public boolean hasNotes() {
      return steps.stream().anyMatch(step -> "note".equals(step.get("keyword")));
    }

    @Override
    public String toString() {
      return name;
    }
  }

  public static List<TestCase> load() {
    if (!Files.isDirectory(DIR))
      return List.of();
    try (Stream<Path> files = Files.walk(DIR)) {
      return files.filter(file -> file.toString().endsWith(".csv")).sorted().map(file -> {
        String fileName = DIR.relativize(file).toString().replace('\\', '/');
        List<Map<String, String>> rows = DataReader.readCsv(DIR, fileName).stream()
            .filter(row -> !row.getOrDefault("keyword", "").isEmpty()).toList();
        // The suites it is in, such as smoke, are in a row with the keyword tags.
        List<String> tags = rows.stream().filter(row -> "tags".equals(row.get("keyword")))
            .flatMap(row -> tags(row.getOrDefault("value", "")).stream()).toList();
        return new TestCase(fileName.substring(0, fileName.length() - ".csv".length()).replaceAll("[_-]+", " "), tags,
            rows.stream().filter(row -> !"tags".equals(row.get("keyword"))).toList());
      }).filter(testCase -> ONLY.isEmpty() || ONLY.contains(testCase.name()))
          .filter(testCase -> TAGS.isEmpty() || testCase.tags().stream().anyMatch(TAGS::contains)).toList();
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  private static List<String> tags(String text) {
    return Stream.of(text.split("[\\s,;]+")).map(tag -> tag.replaceFirst("^@", "")).filter(tag -> !tag.isEmpty()).toList();
  }
}
`,
    [`${root}/tests/KeywordTest.java`]: `package com.example.tests;

${imports([...browserImports(playwright), 'com.example.keywords.Actions', 'com.example.keywords.ObjectRepository', 'com.example.keywords.TestCases', 'com.example.keywords.TestCases.TestCase',
    'java.util.Map', 'java.util.stream.Stream', 'org.junit.jupiter.api.Tag', 'org.junit.jupiter.params.ParameterizedTest', 'org.junit.jupiter.params.provider.Arguments', 'org.junit.jupiter.params.provider.MethodSource'],
    ['org.junit.jupiter.api.Assumptions.assumeFalse'])}

/**
 * Each CSV file in test-cases/ becomes one test, and each row one step.
 * mvn test -Dtags=smoke runs the tables of one suite; the tag here lets -Dgroups=smoke,qa_tables add them to other tests.
 */
@Tag("qa_tables")
class KeywordTest {
${browserFields(playwright)}
  static Stream<Arguments> testCases() {
    return Settings.browsers().stream().flatMap(browser -> TestCases.load().stream().map(testCase -> Arguments.of(browser, testCase)));
  }

  @ParameterizedTest(name = "{1} ({0})", allowZeroInvocations = true)
  @MethodSource("testCases")
  void runs(String browserName, TestCase testCase) {
    assumeFalse(testCase.hasNotes(), "This test case has notes that still need a keyword.");
    ${playwright ? 'Page page = openPage(browserName);' : 'driver = DriverFactory.create(browserName);\n    Actions actions = new Actions(driver);'}
    for (Map<String, String> step : testCase.steps()) {
      String keyword = step.get("keyword");
      String value = step.getOrDefault("value", "");
      // dragTo drops on another element of the object repository.
      if ("dragTo".equals(keyword))
        value = ObjectRepository.targetOf(value);
      ${playwright ? 'Actions.run(page, keyword' : 'actions.run(keyword'}, ObjectRepository.targetOf(step.getOrDefault("target", "")), value);
    }
  }
}
`,
    ...(playwright ? {} : { [`${root}/pages/StepsPage.java`]: helpers.seleniumJava }),
  };
}

function hybridFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const keywords = samples
    ? `package com.example.keywords;

${imports(['com.example.pages.LoginPage', 'com.example.support.DataReader', 'com.fasterxml.jackson.core.type.TypeReference', 'java.util.Map'],
    playwright ? ['com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat'] : [])}

/** Business keywords: each one is a step that a user takes, built on page objects. */
public final class BusinessKeywords {
  private static final Map<String, Map<String, String>> USERS = DataReader.readJson("users.json", new TypeReference<Map<String, Map<String, String>>>() { });

  private BusinessKeywords() {
  }

  /** The page objects that keywords can use. Add a page here when you add one to pages/. */
  public record Pages(LoginPage loginPage) {
  }

  /** Runs a keyword with the data column of its row. */
  public static void run(Pages pages, String keyword, String data) {
    switch (keyword) {
      case "openLoginPage" -> pages.loginPage().goTo();
      case "loginAs" -> {
        Map<String, String> user = USERS.get(data);
        if (user == null)
          throw new IllegalArgumentException("No user \\"" + data + "\\" in test-data/users.json.");
        pages.loginPage().login(user.get("username"), user.get("password"));
      }
      case "verifyMessage" -> ${playwright ? 'assertThat(pages.loginPage().message()).hasText(data);' : `{
        if (!pages.loginPage().messageIs(data))
          throw new AssertionError("The message is not \\"" + data + "\\"");
      }`}
      default -> throw new IllegalArgumentException("Unknown keyword \\"" + keyword + "\\".");
    }
  }
}
`
    : `package com.example.keywords;

import ${playwright ? 'com.microsoft.playwright.Page' : 'org.openqa.selenium.WebDriver'};

/**
 * Business keywords: each one is a step that a user takes, built on page objects. For example:
 *   case "openHomePage" -> new HomePage(pages.${playwright ? 'page' : 'driver'}()).goTo();
 */
public final class BusinessKeywords {
  private BusinessKeywords() {
  }

  /** What keywords can use. Add your page objects here. */
  public record Pages(${playwright ? 'Page page' : 'WebDriver driver'}) {
  }

  /** Runs a keyword with the data column of its row. */
  public static void run(Pages pages, String keyword, String data) {
    switch (keyword) {
      default -> throw new IllegalArgumentException("Unknown keyword \\"" + keyword + "\\".");
    }
  }
}
`;
  const pages = samples
    ? (playwright ? 'new Pages(new LoginPage(openPage(browserName)))' : 'new Pages(new LoginPage(driver = DriverFactory.create(browserName)))')
    : (playwright ? 'new Pages(openPage(browserName))' : 'new Pages(driver = DriverFactory.create(browserName))');
  return {
    [`${root}/keywords/BusinessKeywords.java`]: keywords,
    [`${root}/tests/HybridTest.java`]: `package com.example.tests;

${imports([...browserImports(playwright), 'com.example.keywords.BusinessKeywords', 'com.example.keywords.BusinessKeywords.Pages', 'com.example.support.DataReader',
    ...(samples ? ['com.example.pages.LoginPage'] : []), 'java.io.IOException', 'java.io.UncheckedIOException', 'java.nio.file.Files', 'java.nio.file.Path', 'java.util.ArrayList',
    'java.util.LinkedHashMap', 'java.util.List', 'java.util.Map', 'java.util.stream.Stream', 'org.junit.jupiter.params.ParameterizedTest', 'org.junit.jupiter.params.provider.Arguments',
    'org.junit.jupiter.params.provider.MethodSource'])}

/**
 * Every CSV file in test-cases/ has the columns testCase, keyword and data.
 * Rows with the same testCase name make one test.
 */
class HybridTest {
  private static final Path TEST_CASES = Path.of("test-cases");

${browserFields(playwright)}
  static Map<String, List<Map<String, String>>> load() {
    Map<String, List<Map<String, String>>> cases = new LinkedHashMap<>();
    if (!Files.isDirectory(TEST_CASES))
      return cases;
    try (Stream<Path> files = Files.list(TEST_CASES)) {
      for (Path file : files.filter(f -> f.toString().endsWith(".csv")).sorted().toList()) {
        for (Map<String, String> row : DataReader.readCsv(TEST_CASES, file.getFileName().toString()))
          cases.computeIfAbsent(row.get("testCase"), name -> new ArrayList<>()).add(row);
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return cases;
  }

  static Stream<Arguments> testCases() {
    Map<String, List<Map<String, String>>> cases = load();
    return Settings.browsers().stream().flatMap(browser -> cases.entrySet().stream().map(c -> Arguments.of(browser, c.getKey(), c.getValue())));
  }

  @ParameterizedTest(name = "{1} ({0})", allowZeroInvocations = true)
  @MethodSource("testCases")
  void runs(String browserName, String name, List<Map<String, String>> steps) {
    Pages pages = ${pages};
    for (Map<String, String> step : steps)
      BusinessKeywords.run(pages, step.get("keyword"), step.getOrDefault("data", ""));
  }
}
`,
  };
}

function bddFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const names = sentenceMethods();
  const call = playwright ? 'Actions.run(World.page(), ' : 'World.actions().run(';
  const steps = sentences.map(s => {
    const ps = placeholders(s);
    const params = ps.map((p, i) => p === 'n' ? 'int number' : p === 'f' ? 'float seconds' : `String ${p === 't' ? 'target' : 'value'}${ps.filter(q => q === p).length > 1 ? i : ''}`);
    const target = s.target !== undefined ? JSON.stringify(s.target) : ps.includes('t') ? 'target' : '""';
    const value = ps.includes('v') ? 'value' : ps.includes('n') ? 'String.valueOf(number)' : ps.includes('f') ? 'String.valueOf(seconds)' : '""';
    const annotation = s.text.startsWith('I open') ? 'Given' : /^(I see|I do not see|the |\{t\} (has|is)|I see \{n\})/.test(s.text) ? 'Then' : 'When';
    return `  @${annotation}(${JSON.stringify(cucumberExpression(s))})
  public void ${names.get(s)}(${params.join(', ')}) {
    ${call}"${s.keyword}", ${target}, ${value});
  }`;
  }).join('\n\n');
  const files: Record<string, string> = {
    [`${root}/steps/Actions.java`]: playwright ? playwrightActions('steps') : seleniumActions('steps'),
    [`${root}/steps/World.java`]: playwright ? `package com.example.steps;

import com.example.support.BrowserFactory;
import com.example.support.Settings;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;

/** The browser of the scenario that runs now. Hooks opens it before each scenario and closes it after. */
public final class World {
  private static Playwright playwright;
  private static Browser browser;
  private static BrowserContext context;
  private static Page page;

  private World() {
  }

  /** The browser that FeaturesTest chose, or the first browser in Settings. */
  static void open() {
    if (playwright == null)
      playwright = Playwright.create();
    browser = BrowserFactory.launch(playwright, System.getProperty("browser", Settings.BROWSERS.get(0)));
    context = browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()));
    page = context.newPage();
  }

  static void close() {
    if (context != null)
      context.close();
    if (browser != null)
      browser.close();
  }

  public static Page page() {
    return page;
  }
}
` : `package com.example.steps;

import com.example.support.DriverFactory;
import com.example.support.Settings;
import org.openqa.selenium.WebDriver;

/** The browser of the scenario that runs now. Hooks opens it before each scenario and closes it after. */
public final class World {
  private static WebDriver driver;
  private static Actions actions;

  private World() {
  }

  /** The browser that FeaturesTest chose, or the first browser in Settings. */
  static void open() {
    driver = DriverFactory.create(System.getProperty("browser", Settings.BROWSERS.get(0)));
    actions = new Actions(driver);
  }

  static void close() {
    if (driver != null)
      driver.quit();
    driver = null;
  }

  public static WebDriver driver() {
    return driver;
  }

  public static Actions actions() {
    return actions;
  }
}
`,
    [`${root}/steps/Hooks.java`]: `package com.example.steps;

import com.example.support.FailureScreenshots;
import io.cucumber.java.After;
import io.cucumber.java.Before;
import io.cucumber.java.Scenario;

/** Opens a browser before each scenario and closes it after. */
public class Hooks {
  @Before
  public void openBrowser() {
    World.open();
  }

  @After
  public void closeBrowser(Scenario scenario) {
    if (scenario.isFailed())
      FailureScreenshots.save(scenario.getName());
    World.close();
  }
}
`,
    [`${root}/steps/CommonSteps.java`]: `package com.example.steps;

import io.cucumber.java.en.Given;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

/**
 * Steps for the feature files. A target is text such as label:Username, role:button:Log in,
 * text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
 * Cucumber matches a step by its text, after Given, When, Then or And.
 */
public class CommonSteps {
${steps}
}
`,
    [`${root}/tests/FeaturesTest.java`]: `package com.example.tests;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.cucumber.core.cli.Main;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * Runs the scenarios in features/ with Cucumber, once in each browser.
 * mvn test -Dtags=smoke runs the scenarios of one suite; the tag here lets -Dgroups=smoke,qa_features add them to other tests.
 */
@Tag("qa_features")
class FeaturesTest {
  @ParameterizedTest(name = "{0}")
  @MethodSource("com.example.support.Settings#browsers")
  void scenarios(String browser) {
    System.setProperty("browser", browser);
    // Scenarios tagged @fixme have notes instead of some steps, so they do not run.
    List<String> arguments = new ArrayList<>(List.of("--glue", "com.example.steps", "--plugin", "pretty", "--monochrome", "--tags", "not @fixme" + suites()));
    // FEATURES=features/login.feature runs only that file. Separate more files with commas.
    String features = System.getenv("FEATURES");
    arguments.addAll(List.of((features == null || features.isBlank() ? "features" : features).split(",")));
    byte status = Main.run(arguments.toArray(new String[0]), Thread.currentThread().getContextClassLoader());
    assertEquals(0, status, "Some scenarios failed; see the Cucumber output above.");
  }

  /** -Dtags=smoke,regression becomes: and (@smoke or @regression). */
  private static String suites() {
    String tags = Stream.of(System.getProperty("tags", "").split("[\\\\s,;]+")).filter(tag -> !tag.isEmpty())
        .map(tag -> tag.startsWith("@") ? tag : "@" + tag).collect(Collectors.joining(" or "));
    return tags.isEmpty() ? "" : " and (" + tags + ")";
  }
}
`,
    'features/.gitkeep': '',
  };
  if (!playwright)
    files[`${root}/pages/StepsPage.java`] = helpers.seleniumJava;
  if (samples) {
    delete files['features/.gitkeep'];
    files['features/login.feature'] = loginFeature();
    files[`${root}/steps/LoginSteps.java`] = `package com.example.steps;

${playwright ? 'import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;\nimport static org.junit.jupiter.api.Assertions.assertTrue;\n' : 'import static org.junit.jupiter.api.Assertions.assertTrue;\n'}
import com.example.pages.LoginPage;
import io.cucumber.java.en.Given;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

/** The steps of features/login.feature. They use the page objects. */
public class LoginSteps {
  private LoginPage loginPage;

  @Given("I am on the login page")
  public void iAmOnTheLoginPage() {
    loginPage = new LoginPage(${playwright ? 'World.page()' : 'World.driver()'}).goTo();
  }

  @When("I log in as {string} with password {string}")
  public void iLogIn(String username, String password) {
    loginPage.login(username, password);
  }

  @Then("I see the message {string}")
  public void iSeeTheMessage(String message) {
    ${playwright ? 'assertThat(loginPage.message()).hasText(message);' : 'assertTrue(loginPage.messageIs(message));'}
  }
}
`.replace('import static org.junit.jupiter.api.Assertions.assertTrue;\n', playwright ? '' : 'import static org.junit.jupiter.api.Assertions.assertTrue;\n');
  }
  return files;
}

/** The files of the pattern, except page objects, Settings and the factories, which every pattern has. */
export function javaPattern(config: ProjectConfig): LanguagePattern {
  const playwright = config.framework === 'playwright';
  const samples = samplesOn(config);
  const paths: PatternPaths = {
    pages: `${root}/pages/`, tests: `${root}/tests/`, dataReader: `${root}/support/DataReader.java`, keywords: `${root}/keywords/Actions.java`,
    businessKeywords: `${root}/keywords/BusinessKeywords.java`, steps: `${root}/steps/`, features: 'features/',
  };
  let files: Record<string, string> = {};
  switch (config.pattern) {
    case 'data-driven':
      files = { [`${root}/support/DataReader.java`]: dataReader, ...dataSamples(), [`${root}/tests/LoginDataTest.java`]: dataTest(playwright) };
      break;
    case 'keyword-driven':
      files = {
        [`${root}/support/DataReader.java`]: dataReader,
        ...keywordFiles(playwright),
        ...(samples ? keywordSamples() : { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'hybrid':
      files = {
        [`${root}/support/DataReader.java`]: dataReader,
        ...hybridFiles(playwright, samples),
        ...(samples ? hybridSamples() : { 'test-data/.gitkeep': '', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'bdd':
      files = bddFiles(playwright, samples);
      break;
  }
  return { files, readme: patternReadme(config.pattern, paths) };
}
