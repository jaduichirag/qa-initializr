import type { PlannedFile, ProjectConfig } from '../types.ts';
import { errorText, samplesOn, successText } from './common.ts';

const root = 'src/test/java/com/example';

/** Whether the project uses Selenide, which is an option for Selenium in Java. */
export function usesSelenide(config: ProjectConfig): boolean {
  return config.framework === 'selenium' && config.language === 'java' && config.extras.includes('selenide');
}

const basePage = `package com.example.pages;

import com.codeborne.selenide.Selenide;
import com.example.support.Settings;
import java.net.URI;

/**
 * Code that every page object shares. A page has its elements as fields, such as
 * SelenideElement username = $("#username"). Selenide looks for an element when a test uses it, and waits for it.
 */
public abstract class BasePage {
  /** Opens a path relative to the base URL. */
  protected void open(String path) {
    Selenide.open(URI.create(Settings.baseUrl()).resolve(path).toString());
  }
}
`;

const loginPage = `package com.example.pages;

import static com.codeborne.selenide.Selenide.$;

import com.codeborne.selenide.SelenideElement;

public class LoginPage extends BasePage {
  private final SelenideElement username = $("#username");
  private final SelenideElement password = $("#password");
  private final SelenideElement submit = $("button[type=submit]");
  private final SelenideElement message = $("#message");

  public LoginPage goTo() {
    open("login.html");
    return this;
  }

  public void login(String user, String pass) {
    username.setValue(user);
    password.setValue(pass);
    submit.click();
  }

  public SelenideElement message() {
    return message;
  }
}
`;

/** The same steps as the StepsPage for Selenium, so that test cases are the same in both. */
export const selenideStepsPage = (nextPageAbout: string, isDisabledScript: string, pageTextScript: string) => `package com.example.pages;

import static com.codeborne.selenide.Condition.checked;
import static com.codeborne.selenide.Condition.clickable;
import static com.codeborne.selenide.Condition.disabled;
import static com.codeborne.selenide.Condition.enabled;
import static com.codeborne.selenide.Condition.exactValue;
import static com.codeborne.selenide.Condition.exist;
import static com.codeborne.selenide.Condition.hidden;
import static com.codeborne.selenide.Condition.textCaseSensitive;
import static com.codeborne.selenide.Condition.visible;
import static com.codeborne.selenide.Selenide.$;
import static com.codeborne.selenide.Selenide.$$;
import static com.codeborne.selenide.Selenide.Wait;
import static com.codeborne.selenide.Selenide.executeJavaScript;
import static com.codeborne.selenide.Selenide.switchTo;
import static com.codeborne.selenide.Selenide.webdriver;

import com.codeborne.selenide.CollectionCondition;
import com.codeborne.selenide.DragAndDropOptions;
import com.codeborne.selenide.Selenide;
import com.codeborne.selenide.SelenideElement;
import com.codeborne.selenide.WebDriverConditions;
import com.codeborne.selenide.WebDriverRunner;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.openqa.selenium.Alert;
import org.openqa.selenium.By;
import org.openqa.selenium.Keys;
import org.openqa.selenium.OutputType;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.support.ui.ExpectedConditions;

/**
 * The steps that test cases from qa-initializr use. Selenide waits for each element, and its checks
 * fail with a message that says what the page shows.
 */
public class StepsPage extends BasePage {
  private String firstTab;

  public void openPath(String path) {
    open(path);
  }

  public void clickOn(By locator) {
    $(locator).click();
  }

  public void doubleClick(By locator) {
    $(locator).doubleClick();
  }

  public void rightClick(By locator) {
    $(locator).contextClick();
  }

  public void hover(By locator) {
    $(locator).hover();
  }

  public void fill(By locator, String text) {
    $(locator).setValue(text);
  }

  public void clear(By locator) {
    $(locator).clear();
  }

  public void select(By locator, String option) {
    $(locator).selectOption(option);
  }

  public void check(By locator) {
    $(locator).setSelected(true);
  }

  public void uncheck(By locator) {
    $(locator).setSelected(false);
  }

  public void press(By locator, String key) {
    $(locator).press(Keys.valueOf(key));
  }

  public void upload(By locator, String path) {
    $(locator).uploadFile(Path.of(path).toFile());
  }

  public void scrollTo(By locator) {
    $(locator).scrollIntoCenter();
  }

  public void dragTo(By from, By to) {
    $(from).dragAndDrop(DragAndDropOptions.to($(to)).usingSeleniumActions());
  }

  // ---------- Checks. They wait, and throw when the page does not get there in time. ----------

  public boolean hasText(By locator, String text) {
    $(locator).shouldHave(textCaseSensitive(text));
    return true;
  }

  public boolean isVisible(By locator) {
    $(locator).shouldBe(visible);
    return true;
  }

  public boolean isHidden(By locator) {
    $(locator).shouldBe(hidden);
    return true;
  }

  public boolean hasValue(By locator, String value) {
    $(locator).shouldHave(exactValue(value));
    return true;
  }

  public boolean isEnabled(By locator) {
    $(locator).shouldBe(visible, enabled);
    return true;
  }

  public boolean isDisabled(By locator) {
    $(locator).shouldBe(visible, disabled);
    return true;
  }

  public boolean isChecked(By locator) {
    $(locator).shouldBe(checked);
    return true;
  }

  public boolean countIs(By locator, int count) {
    $$(locator).shouldHave(CollectionCondition.size(count));
    return true;
  }

  public boolean urlContains(String part) {
    webdriver().shouldHave(WebDriverConditions.urlContaining(part));
    return true;
  }

  public boolean titleContains(String part) {
    return Wait().until(ExpectedConditions.titleContains(part));
  }

  // ---------- Waits ----------

  public void waitUntilVisible(By locator) {
    $(locator).shouldBe(visible);
  }

  public void waitUntilClickable(By locator) {
    $(locator).shouldBe(clickable);
  }

  /** Waits until the element is hidden or removed, such as a loading spinner. */
  public void waitUntilGone(By locator) {
    $(locator).shouldBe(hidden);
  }

  public void waitUntilText(By locator, String text) {
    hasText(locator, text);
  }

  public void waitUntilUrl(String part) {
    urlContains(part);
  }

  public void waitUntilTitle(String part) {
    titleContains(part);
  }

  /** Waits until the browser has loaded the page. */
  public void waitForPageLoad() {
    Wait().until(d -> "complete".equals(executeJavaScript("return document.readyState")));
  }

  /** A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times. */
  public void pause(double seconds) {
    Selenide.sleep((long) (seconds * 1000));
  }

  // ---------- What If and Save text steps use ----------

  /** The text of the element, for a Save text step. */
  public String textOf(By locator) {
    return $(locator).shouldBe(visible).getText();
  }

  /** Whether the element is visible now, without waiting, for an If step. */
  public boolean isShown(By locator) {
    return $(locator).is(visible);
  }

  /** The text of the element now, or "" when there is none, for an If step. */
  public String currentText(By locator) {
    SelenideElement element = $(locator);
    return element.exists() ? element.getText() : "";
  }

  /** Whether the element is enabled now, without waiting, for an If step. */
  public boolean isEnabledNow(By locator) {
    return $(locator).is(enabled);
  }

  /** Whether the checkbox is ticked now, without waiting, for an If step. */
  public boolean isCheckedNow(By locator) {
    return $(locator).is(checked);
  }

  public String currentUrl() {
    return WebDriverRunner.url();
  }

  /** ${nextPageAbout} */
  public boolean goToNextPage(By next) {
    SelenideElement button = $(next);
    if (!button.is(visible) || Boolean.TRUE.equals(executeJavaScript(${isDisabledScript}, button.toWebElement())))
      return false;
    String pageText = ${pageTextScript};
    Object before = executeJavaScript(pageText);
    button.click();
    Wait().until(d -> {
      Object now = executeJavaScript(pageText);
      return now != null && !now.equals("") && !now.equals(before);
    });
    return true;
  }

  // ---------- The browser: history, alerts, frames and tabs ----------

  public void goBack() {
    Selenide.back();
  }

  public void goForward() {
    Selenide.forward();
  }

  public void reload() {
    Selenide.refresh();
  }

  public void acceptAlert() {
    switchTo().alert().accept();
  }

  /** Types into a prompt, then accepts it. */
  public void acceptAlert(String text) {
    Alert alert = switchTo().alert();
    alert.sendKeys(text);
    alert.accept();
  }

  public void dismissAlert() {
    switchTo().alert().dismiss();
  }

  /** The steps after this look inside the frame, until switchToPage. */
  public void switchToFrame(By locator) {
    switchTo().frame($(locator).should(exist).toWebElement());
  }

  public void switchToPage() {
    switchTo().defaultContent();
  }

  /** Waits for a second tab or window, and switches to the newest one. */
  public void switchToNewTab() {
    WebDriver driver = WebDriverRunner.getWebDriver();
    String current = driver.getWindowHandle();
    if (firstTab == null)
      firstTab = current;
    Wait().until(d -> d.getWindowHandles().size() > 1);
    String newest = current;
    for (String handle : driver.getWindowHandles()) {
      if (!handle.equals(current))
        newest = handle;
    }
    switchTo().window(newest);
  }

  public void switchToFirstTab() {
    switchTo().window(firstTab != null ? firstTab : WebDriverRunner.getWebDriver().getWindowHandles().iterator().next());
  }

  public void runScript(String script) {
    executeJavaScript(script);
  }

  /** Saves a screenshot of the page in screenshots/. */
  public void screenshot(String name) {
    Path path = Path.of("screenshots", name.matches("(?i).*\\\\.(png|jpe?g)$") ? name : name + ".png");
    try {
      Files.createDirectories(path.getParent());
      Files.write(path, Selenide.screenshot(OutputType.BYTES));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
`;

const settingsFile = `# Settings of Selenide: https://selenide.org/configuration.html
# How long Selenide waits for an element or a check, in milliseconds.
selenide.timeout=10000
# When a check fails, Selenide saves a screenshot and the HTML of the page here.
selenide.reportsFolder=test-results/selenide
`;

type Change = [from: string | RegExp, to: string];

const closeBrowser: Change[] = [
  ['  private WebDriver driver;\n\n  @AfterEach\n  void quit() {\n    if (driver != null)\n      driver.quit();\n  }\n', '  @AfterEach\n  void closeBrowser() {\n    closeWebDriver();\n  }\n'],
];

/** Changes a file of the Selenium templates to Selenide. Throws when a template no longer has the text. */
function changed(path: string, content: string, changes: Change[], statics: string[], unused: string[]): string {
  for (const [from, to] of changes) {
    const next = content.replace(from, () => to);
    if (next === content)
      throw new Error(`The template of ${path} changed: update selenide.ts.`);
    content = next;
  }
  for (const name of unused)
    content = content.replace(`import ${name};\n`, '');
  if (!statics.length)
    return content;
  const all = [...content.matchAll(/^import static (.+);\n/gm)].map(m => m[1]).filter(name => !unused.includes(name));
  content = content.replace(/^import static .+;\n/gm, '');
  return content.replace(/^(package .+;\n)\n+/, (_, line: string) => `${line}\n${[...new Set([...all, ...statics])].sort().map(name => `import static ${name};\n`).join('')}\n`);
}

const webDriver = 'org.openqa.selenium.WebDriver';
const assertTrue = 'org.junit.jupiter.api.Assertions.assertTrue';
const close = 'com.codeborne.selenide.Selenide.closeWebDriver';
const text = 'com.codeborne.selenide.Condition.text';

/** A test that a test case becomes: opens its browser for Selenide, and needs no WebDriver. */
export function selenideTest(path: string, content: string): string {
  return changed(path, content, [...closeBrowser, ['    driver = DriverFactory.create(browser);\n    StepsPage steps = new StepsPage(driver);\n', '    DriverFactory.create(browser);\n    StepsPage steps = new StepsPage();\n']], [close], [webDriver]);
}

/** Turns the files of a Selenium Java project into the same project with Selenide. */
export function applySelenide(config: ProjectConfig, files: PlannedFile[], stepsPage: string): void {
  if (!usesSelenide(config))
    return;
  const samples = samplesOn(config);
  const file = (path: string) => files.find(f => f.path === `${root}/${path}`);
  const change = (path: string, changes: Change[], statics: string[] = [], unused: string[] = []) => {
    const target = file(path);
    if (target)
      target.content = changed(path, target.content, changes, statics, unused);
  };
  const replace = (path: string, content: string) => {
    const target = file(path);
    if (target)
      target.content = content;
  };

  replace('pages/BasePage.java', basePage);
  replace('pages/LoginPage.java', loginPage);
  replace('pages/StepsPage.java', stepsPage);
  files.push({ path: 'src/test/resources/selenide.properties', content: settingsFile });

  change('support/DriverFactory.java', [
    ['    return FailureScreenshots.watch(start(browser));\n', `    WebDriver driver = FailureScreenshots.watch(start(browser));
    // Selenide uses this browser for all its steps in this thread. So the tests can run in several
    // browsers, also at the same time. Close it with Selenide.closeWebDriver().
    WebDriverRunner.setWebDriver(driver);
    return driver;
`],
    [/^import org\.openqa\.selenium\.WebDriver;\n/m, 'import com.codeborne.selenide.WebDriverRunner;\nimport org.openqa.selenium.WebDriver;\n'],
  ]);

  // Page objects.
  change('tests/LoginTest.java', [
    ['  private WebDriver driver;\n\n', ''],
    ['    driver = DriverFactory.create(browser);\n    return new LoginPage(driver).goTo();\n', '    DriverFactory.create(browser);\n    return new LoginPage().goTo();\n'],
    ['  void quit() {\n    if (driver != null)\n      driver.quit();\n  }\n', '  void closeBrowser() {\n    closeWebDriver();\n  }\n'],
    [`assertTrue(loginPage.messageIs("${successText}"));`, `loginPage.message().shouldHave(text("${successText}"));`],
    [`assertTrue(loginPage.messageIs("${errorText}"));`, `loginPage.message().shouldHave(text("${errorText}"));`],
  ], [close, text], [webDriver, assertTrue]);

  // Data-driven.
  change('tests/LoginDataTest.java', [
    ...closeBrowser,
    ['    LoginPage loginPage = new LoginPage(driver = DriverFactory.create(browserName)).goTo();\n', '    DriverFactory.create(browserName);\n    LoginPage loginPage = new LoginPage().goTo();\n'],
    ['assertTrue(loginPage.messageIs(row.get("expected")));', 'loginPage.message().shouldHave(text(row.get("expected")));'],
  ], [close, text], [webDriver, assertTrue]);

  // Keyword-driven and BDD.
  for (const path of ['keywords/Actions.java', 'steps/Actions.java']) {
    change(path, [
      ['  private final WebDriver driver;\n  private final StepsPage steps;\n\n  public Actions(WebDriver driver) {\n    this.driver = driver;\n    this.steps = new StepsPage(driver);\n  }\n', '  private final StepsPage steps = new StepsPage();\n'],
      ['driver.switchTo().activeElement()', 'switchTo().activeElement()'],
      ['((JavascriptExecutor) driver).executeScript(ALERT, true, value)', 'executeJavaScript(ALERT, true, value)'],
      ['((JavascriptExecutor) driver).executeScript(ALERT, false, "")', 'executeJavaScript(ALERT, false, "")'],
      ['StepsPage waits for each element.', 'Selenide waits for each element.'],
    ], ['com.codeborne.selenide.Selenide.executeJavaScript', 'com.codeborne.selenide.Selenide.switchTo'], [webDriver, 'org.openqa.selenium.JavascriptExecutor']);
  }
  change('tests/KeywordTest.java', [
    ...closeBrowser,
    ['    driver = DriverFactory.create(browserName);\n    Actions actions = new Actions(driver);\n', '    DriverFactory.create(browserName);\n    Actions actions = new Actions();\n'],
  ], [close], [webDriver]);
  change('steps/World.java', [
    ['  private static WebDriver driver;\n', ''],
    ['    driver = DriverFactory.create(', '    DriverFactory.create('],
    ['new Actions(driver)', 'new Actions()'],
    ['    if (driver != null)\n      driver.quit();\n    driver = null;\n', '    closeWebDriver();\n'],
    ['  public static WebDriver driver() {\n    return driver;\n  }\n\n', ''],
  ], [close], [webDriver]);
  change('steps/LoginSteps.java', [
    ['new LoginPage(World.driver())', 'new LoginPage()'],
    ['assertTrue(loginPage.messageIs(message));', 'loginPage.message().shouldHave(text(message));'],
  ], [text], [assertTrue]);

  // Hybrid.
  change('tests/HybridTest.java', [
    ...closeBrowser,
    samples
      ? ['    Pages pages = new Pages(new LoginPage(driver = DriverFactory.create(browserName)));\n', '    DriverFactory.create(browserName);\n    Pages pages = new Pages(new LoginPage());\n']
      : ['    Pages pages = new Pages(driver = DriverFactory.create(browserName));\n', '    DriverFactory.create(browserName);\n    Pages pages = new Pages();\n'],
  ], [close], [webDriver]);
  if (samples) {
    change('keywords/BusinessKeywords.java', [
      [/\{\n\s+if \(!pages\.loginPage\(\)\.messageIs\(data\)\)\n.+\n\s+\}\n/, 'pages.loginPage().message().shouldHave(text(data));\n'],
    ], [text]);
  } else {
    change('keywords/BusinessKeywords.java', [
      ['new HomePage(pages.driver()).goTo()', 'new HomePage().goTo()'],
      ['record Pages(WebDriver driver)', 'record Pages()'],
    ], [], [webDriver]);
  }
}
