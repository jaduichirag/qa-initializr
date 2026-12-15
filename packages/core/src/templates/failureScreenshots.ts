import type { ProjectConfig } from '../types.ts';

/**
 * Code that saves a screenshot of the page when a test fails, in test-results/failures/, named
 * after the test. Project home shows it next to the failure. Playwright Test and pytest-playwright
 * have this built in, so this is for the other runners.
 */
export const failuresFolder = 'test-results/failures';

/** For Mocha: createDriver gives each browser a quit() that looks at the result of the test first. */
export function nodeScreenshots(ts: boolean): string {
  const t = (text: string) => ts ? text : '';
  return `${ts ? `import fs from 'node:fs';
import path from 'node:path';
import type { WebDriver } from 'selenium-webdriver';
` : `const fs = require('node:fs');
const path = require('node:path');
`}
const folder = path.join(__dirname, '..', 'test-results', 'failures');
let currentTest${t(': Mocha.Test | undefined')};

/** Saves what the browser shows, in test-results/failures/. A browser that is gone has no screenshot. */
${t('export ')}async function saveScreenshot(driver${t(': WebDriver')}, testName${t(': string')}) {
  try {
    const image = await driver.takeScreenshot();
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, \`\${testName.replace(/[^\\p{L}\\p{N}]+/gu, '-').slice(0, 100)}.png\`), image, 'base64');
  } catch {
    // The test's own error says what went wrong.
  }
}

/** Before this browser closes, a screenshot is saved if the test that used it failed. */
${t('export ')}function screenshotOnFailure${t('<T extends WebDriver>')}(driver${t(': T')})${t(': T')} {
  const quit = driver.quit.bind(driver);
  driver.quit = async () => {
    if (currentTest?.state === 'failed')
      await saveScreenshot(driver, currentTest.titlePath().join(' '));
    await quit();
  };
  return driver;
}

/** Mocha runs this before each test; see "require" in .mocharc.cjs. */
${t('export ')}const mochaHooks = {
  beforeEach(${t('this: Mocha.Context')}) {
    currentTest = this.currentTest;
  },
};
${ts ? '' : '\nmodule.exports = { mochaHooks, saveScreenshot, screenshotOnFailure };\n'}`;
}

/** For pytest with Selenium: a hook in conftest.py, which runs before the browser closes. */
export const pythonScreenshots = `
@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item: pytest.Item):
    """Saves a screenshot in test-results/failures/ when a test fails."""
    outcome = yield
    report = outcome.get_result()
    driver = getattr(item, "funcargs", {}).get("driver")
    if not report.failed or driver is None:
        return
    folder = Path(__file__).parent / "test-results" / "failures"
    folder.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[\\W_]+", "-", item.nodeid)[:100]
    try:
        driver.save_screenshot(str(folder / f"{name}.png"))
    except WebDriverException:
        pass  # The browser is gone. The test's own error says what went wrong.

`;

/** For RSpec and Cucumber: DriverFactory gives each browser a quit that looks at the result first. */
export const rubyScreenshots = `require 'fileutils'

# Saves a screenshot in test-results/failures/ when a test fails.
module FailureScreenshots
  FOLDER = File.expand_path('../test-results/failures', __dir__)

  def self.save(driver, test_name)
    FileUtils.mkdir_p(FOLDER)
    driver.save_screenshot(File.join(FOLDER, "#{test_name.gsub(/[^[:alnum:]]+/, '-')[0, 100]}.png"))
  rescue Selenium::WebDriver::Error::WebDriverError, SystemCallError
    # The browser is gone. The test's own error says what went wrong.
    nil
  end

  # DriverFactory adds this to each browser: before it closes, RSpec's current test is checked.
  module OnQuit
    def quit
      example = RSpec.current_example if defined?(RSpec) && RSpec.respond_to?(:current_example)
      FailureScreenshots.save(self, example.full_description) if example&.exception
      super
    end
  end
end
`;

/** For JUnit: an extension that JUnit finds by itself, through META-INF/services. */
export function javaScreenshots(config: ProjectConfig): Record<string, string> {
  const playwright = config.framework === 'playwright';
  const browser = playwright ? 'Browser' : 'WebDriver';
  return {
    'src/test/java/com/example/support/FailureScreenshots.java': `package com.example.support;

${playwright ? `import com.microsoft.playwright.Browser;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.PlaywrightException;
` : ''}import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
${playwright ? '' : 'import java.util.List;\n'}import org.junit.jupiter.api.extension.AfterTestExecutionCallback;
import org.junit.jupiter.api.extension.ExtensionContext;
${playwright ? '' : `import org.openqa.selenium.OutputType;
import org.openqa.selenium.TakesScreenshot;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebDriverException;
import org.openqa.selenium.remote.RemoteWebDriver;
`}import org.opentest4j.TestAbortedException;

/**
 * Saves a screenshot in test-results/failures/ when a test fails, before the browser closes. JUnit
 * finds this class in META-INF/services, so the tests need no code for it.
 */
public final class FailureScreenshots implements AfterTestExecutionCallback {
  private static final Path FOLDER = Path.of("test-results", "failures");
  /** The browser that the current test started. */
  private static final ThreadLocal<${browser}> CURRENT = new ThreadLocal<>();

  static ${browser} watch(${browser} browser) {
    CURRENT.set(browser);
    return browser;
  }

  @Override
  public void afterTestExecution(ExtensionContext context) {
    Throwable error = context.getExecutionException().orElse(null);
    if (error != null && !(error instanceof TestAbortedException))
      save(context.getRequiredTestClass().getSimpleName() + "." + context.getRequiredTestMethod().getName() + " " + context.getDisplayName());
    CURRENT.remove();
  }

  /** Saves what the browser of the current test shows. */
  public static void save(String testName) {
    ${browser} browser = CURRENT.get();
    // In BDD projects each scenario closes its own browser, before the test that runs them ends.
    if (browser == null || ${playwright ? '!browser.isConnected()' : 'browser instanceof RemoteWebDriver remote && remote.getSessionId() == null'})
      return;
    String name = testName.replaceAll("[^\\\\p{L}\\\\p{N}]+", "-");
    Path file = FOLDER.resolve(name.substring(0, Math.min(name.length(), 100)) + ".png");
    try {
      Files.createDirectories(FOLDER);
${playwright ? `      for (var context : browser.contexts()) {
        for (Page page : context.pages())
          page.screenshot(new Page.ScreenshotOptions().setPath(file));
      }
    } catch (IOException | PlaywrightException e) {` : `      Files.write(file, ((TakesScreenshot) browser).getScreenshotAs(OutputType.BYTES));
    } catch (IOException | WebDriverException e) {`}
      // The test's own error says what went wrong.
      System.err.println("No screenshot of " + testName + ": " + e.getMessage());
    }
  }
}
`.replace('import java.util.List;\n', ''),
    'src/test/resources/META-INF/services/org.junit.jupiter.api.extension.Extension': 'com.example.support.FailureScreenshots\n',
  };
}

/** For NUnit and Reqnroll: the tear-down of each test calls it, before it closes the browser. */
export function dotnetScreenshots(playwright: boolean): string {
  const before = playwright ? 'async Task ' : 'void ';
  return `${playwright ? 'using Microsoft.Playwright;\nusing NUnit.Framework;\nusing NUnit.Framework.Interfaces;' : 'using NUnit.Framework;\nusing NUnit.Framework.Interfaces;\nusing OpenQA.Selenium;'}

namespace QaTests.Support;

/// <summary>Saves a screenshot in test-results/failures/ when a test fails.</summary>
public static class Screenshots
{
    /// <summary>Call this in the tear-down of a test, before the browser closes.</summary>
    public static ${before}${playwright ? 'SaveOnFailureAsync(IBrowserContext? context)' : 'SaveOnFailure(IWebDriver? driver)'}
    {
        var test = TestContext.CurrentContext;
        if (test.Result.Outcome.Status == TestStatus.Failed)
            ${playwright ? 'await SaveAsync(context, ' : 'Save(driver, '}test.Test.FullName.Replace("QaTests.Tests.", ""));
    }

    /// <summary>Saves what the browser shows.</summary>
    public static ${before}${playwright ? 'SaveAsync(IBrowserContext? context' : 'Save(IWebDriver? driver'}, string testName)
    {
${playwright ? `        var page = context?.Pages.LastOrDefault();
        if (page is null)
            return;` : `        if (driver is not ITakesScreenshot camera)
            return;`}
        var name = string.Join("-", testName.Split(testName.Where(c => !char.IsLetterOrDigit(c)).Distinct().ToArray(), StringSplitOptions.RemoveEmptyEntries));
        var folder = Path.Combine(ProjectFolder(), "test-results", "failures");
        try
        {
            Directory.CreateDirectory(folder);
            var file = Path.Combine(folder, name[..Math.Min(name.Length, 100)] + ".png");
            ${playwright ? 'await page.ScreenshotAsync(new() { Path = file });' : 'camera.GetScreenshot().SaveAsFile(file);'}
        }
        catch (Exception e) when (e is ${playwright ? 'PlaywrightException' : 'WebDriverException'} or IOException)
        {
            // The test's own error says what went wrong.
            TestContext.Progress.WriteLine($"No screenshot of {testName}: {e.Message}");
        }
    }

    /// <summary>The tests run in bin/; the folder of the project is the one above it with the .csproj file.</summary>
    private static string ProjectFolder()
    {
        for (var folder = new DirectoryInfo(AppContext.BaseDirectory); folder is not null; folder = folder.Parent)
        {
            if (folder.EnumerateFiles("*.csproj").Any())
                return folder.FullName;
        }
        return AppContext.BaseDirectory;
    }
}
`;
}
