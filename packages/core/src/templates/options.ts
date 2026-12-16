import type { PlannedFile, ProjectConfig } from '../types.ts';
import { has, samplesOn } from './common.ts';

/**
 * Code for the extras that change how the tests run: a saved login, browsers on another machine and
 * API tests. Each template calls applyOptions with its files. Without these extras, nothing changes.
 */

const javaSupport = 'src/test/java/com/example/support';

/** Selenium in Docker and in GitLab CI runs its browser in a container of its own, so both need this code too. */
export function remoteOn(config: ProjectConfig): boolean {
  return has(config, 'remote-browsers') || config.framework === 'selenium' && (has(config, 'docker') || has(config, 'gitlab-ci'));
}

/** Jenkins and GitLab show test results from JUnit XML files. */
export function junitOn(config: ProjectConfig): boolean {
  return has(config, 'jenkins') || has(config, 'gitlab-ci');
}

// ---------- What every language uses to log in ----------

/** Finds the user name field of most login pages. */
const usernameCss = 'input[type=email], input[autocomplete=username], input[name*=user i], input[id*=user i], form:has(input[type=password]) input:is([type=text], :not([type]))';
const passwordCss = 'input[type=password]';
/** JavaScript that is true when the page has loaded and shows no password field, so the login worked. */
const loggedInJs = "document.readyState === 'complete' && ![...document.querySelectorAll('input[type=password]')].some(e => e.getClientRects().length > 0)";
const changeNote = 'Change this when your login page is different, such as when it has two steps.';
const failedText = 'The login with LOGIN_USER did not work: the page still asks for a password after 30 seconds. Check LOGIN_USER, LOGIN_PASSWORD and LOGIN_PATH, or change the login code in';

// ---------- Saved login ----------

function playwrightNodeSession(ts: boolean, remote: boolean): string {
  const t = (text: string) => ts ? text : '';
  const file = `support/savedSession.${ts ? 'ts' : 'js'}`;
  return `${ts ? `import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox, webkit, type FullConfig, type Page } from '@playwright/test';` : `const fs = require('node:fs');
const path = require('node:path');
const { chromium, firefox, webkit } = require('@playwright/test');`}

/** The cookies and local storage after the login. Git ignores this file. */
${t('export ')}const sessionFile = path.join(__dirname, '..', 'playwright', '.auth', 'user.json');

const USERNAME = '${usernameCss}';
const PASSWORD = '${passwordCss}';

/** Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote} */
async function logIn(page${t(': Page')}) {
  await page.goto(process.env.LOGIN_PATH || '');
  await page.locator(USERNAME).locator('visible=true').first().fill(process.env.LOGIN_USER || '');
  await page.locator(PASSWORD).first().fill(process.env.LOGIN_PASSWORD || '');
  await page.locator(PASSWORD).first().press('Enter');
  const loggedIn = () => ${loggedInJs};
  await page.waitForFunction(loggedIn, undefined, { timeout: 30_000 })
      .catch(() => { throw new Error('${failedText} ${file}.'); });
}

/** Playwright runs this once, before all tests. Without LOGIN_USER, the tests start logged out. */
${ts ? 'export default async function globalSetup(config: FullConfig) {' : `/** @param {import('@playwright/test').FullConfig} config */
async function globalSetup(config) {`}
  if (!process.env.LOGIN_USER)
    return;
  const use${t(': any')} = config.projects[0].use;
  const name${t(": 'chromium' | 'firefox' | 'webkit'")} = use.browserName || use.defaultBrowserType || 'chromium';
  const type = { chromium, firefox, webkit }[name];
  const browser = ${remote ? 'process.env.REMOTE_URL ? await type.connect(process.env.REMOTE_URL) : ' : ''}await type.launch();
  try {
    const page = await browser.newPage({ baseURL: use.baseURL });
    await logIn(page);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    await page.context().storageState({ path: sessionFile });
  } finally {
    await browser.close();
  }
}
${ts ? '' : '\nmodule.exports = globalSetup;\nmodule.exports.sessionFile = sessionFile;\n'}`;
}

function seleniumNodeSession(ts: boolean): string {
  const t = (text: string) => ts ? text : '';
  return `${ts ? `import { By, Key, type IWebDriverCookie, type WebDriver } from 'selenium-webdriver';
import { baseUrl, get } from './settings';` : `const { By, Key } = require('selenium-webdriver');
const { baseUrl, get } = require('./settings');`}

const USERNAME = '${usernameCss}';
const PASSWORD = '${passwordCss}';

let session${t(': { origin: string, cookies: IWebDriverCookie[], storage: string } | undefined')};
let failure${t(': unknown')};

async function visible(driver${t(': WebDriver')}, css${t(': string')}) {
  const found = await driver.wait(async () => {
    for (const element of await driver.findElements(By.css(css))) {
      if (await element.isDisplayed())
        return element;
    }
    return null;
  }, 30_000, \`The login page has no field for \${css}\`);
  return found${t('!')};
}

/** Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote} */
async function logIn(driver${t(': WebDriver')}) {
  await driver.get(new URL(get('LOGIN_PATH') ?? '', baseUrl()).href);
  await (await visible(driver, USERNAME)).sendKeys(get('LOGIN_USER') ?? '');
  await (await visible(driver, PASSWORD)).sendKeys(get('LOGIN_PASSWORD') ?? '', Key.ENTER);
  const loggedIn = "return ${loggedInJs}";
  await driver.wait(async () => await driver.executeScript(loggedIn), 30_000,
      '${failedText} support/savedSession.${ts ? 'ts' : 'js'}.');
}

/**
 * The first browser logs in, and the others get its cookies and local storage. Nothing is saved on
 * disk. Without LOGIN_USER, the tests start logged out.
 */
${t('export ')}async function useSavedSession(driver${t(': WebDriver')}) {
  if (!get('LOGIN_USER'))
    return;
  // A wrong password is tried once, so that the account is not locked.
  if (failure)
    throw failure;
  if (!session) {
    try {
      await logIn(driver);
    } catch (error) {
      failure = error;
      throw error;
    }
    session = {
      origin: new URL(await driver.getCurrentUrl()).origin,
      cookies: await driver.manage().getCookies(),
      storage: await driver.executeScript('return JSON.stringify(localStorage)'),
    };
    return;
  }
  // A browser takes cookies only for the site that is open.
  await driver.get(session.origin);
  for (const cookie of session.cookies)
    await driver.manage().addCookie(cookie);
  await driver.executeScript('for (const [key, value] of Object.entries(JSON.parse(arguments[0]))) localStorage.setItem(key, value)', session.storage);
}
${ts ? '' : '\nmodule.exports = { useSavedSession };\n'}`;
}

const pythonPlaywrightSession = `"""Logs in once, so that every test starts logged in."""

import os

from playwright.sync_api import Browser, Page
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

USERNAME = "${usernameCss}"
PASSWORD = "${passwordCss}"
LOGGED_IN = "() => ${loggedInJs}"


def log_in(page: Page) -> None:
    """Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote}"""
    page.goto(os.getenv("LOGIN_PATH") or "")
    page.locator(USERNAME).locator("visible=true").first.fill(os.getenv("LOGIN_USER", ""))
    page.locator(PASSWORD).first.fill(os.getenv("LOGIN_PASSWORD", ""))
    page.locator(PASSWORD).first.press("Enter")
    try:
        page.wait_for_function(LOGGED_IN, timeout=30_000)
    except PlaywrightTimeoutError:
        raise RuntimeError(
            "${failedText} support/saved_session.py."
        ) from None


def saved_session(browser: Browser, base_url: str):
    """The cookies and local storage after the login. Nothing is saved on disk."""
    page = browser.new_page(base_url=base_url)
    try:
        log_in(page)
        return page.context.storage_state()
    finally:
        page.close()
`;

const pythonSeleniumSession = `"""Logs in once, so that every test starts logged in."""

import os
from urllib.parse import urljoin

from selenium.common.exceptions import TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.remote.webdriver import WebDriver
from selenium.webdriver.support.ui import WebDriverWait

USERNAME = "${usernameCss}"
PASSWORD = "${passwordCss}"
LOGGED_IN = "return ${loggedInJs}"

_session = None
_failure = None


def _visible(driver: WebDriver, css: str):
    return WebDriverWait(driver, 30).until(
        lambda d: next((e for e in d.find_elements(By.CSS_SELECTOR, css) if e.is_displayed()), None),
        f"The login page has no field for {css}",
    )


def log_in(driver: WebDriver, base_url: str) -> None:
    """Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote}"""
    driver.get(urljoin(base_url, os.getenv("LOGIN_PATH") or ""))
    _visible(driver, USERNAME).send_keys(os.getenv("LOGIN_USER", ""))
    _visible(driver, PASSWORD).send_keys(os.getenv("LOGIN_PASSWORD", ""), Keys.ENTER)
    try:
        WebDriverWait(driver, 30).until(lambda d: d.execute_script(LOGGED_IN))
    except TimeoutException:
        raise RuntimeError(
            "${failedText} support/saved_session.py."
        ) from None


def use_saved_session(driver: WebDriver, base_url: str) -> None:
    """The first browser logs in, and the others get its cookies and local storage.

    Nothing is saved on disk. Without LOGIN_USER, the tests start logged out.
    """
    global _session, _failure
    if not os.getenv("LOGIN_USER"):
        return
    # A wrong password is tried once, so that the account is not locked.
    if _failure:
        raise RuntimeError(_failure)
    if _session is None:
        try:
            log_in(driver, base_url)
        except Exception as error:
            _failure = str(error)
            raise
        _session = {
            "origin": driver.execute_script("return location.origin"),
            "cookies": driver.get_cookies(),
            "storage": driver.execute_script("return JSON.stringify(localStorage)"),
        }
        return
    # A browser takes cookies only for the site that is open.
    driver.get(_session["origin"])
    for cookie in _session["cookies"]:
        driver.add_cookie(cookie)
    driver.execute_script(
        "for (const [key, value] of Object.entries(JSON.parse(arguments[0]))) localStorage.setItem(key, value)",
        _session["storage"],
    )
`;

const rubySession = `# Logs in once, so that every test starts logged in.
module SavedSession
  USERNAME = '${usernameCss}'.freeze
  PASSWORD = '${passwordCss}'.freeze
  LOGGED_IN = "return ${loggedInJs}".freeze

  class << self
    # The first browser logs in, and the others get its cookies and local storage. Nothing is saved
    # on disk. Without LOGIN_USER, the tests start logged out.
    def use(driver)
      return unless Settings.get('LOGIN_USER')
      # A wrong password is tried once, so that the account is not locked.
      raise @failure if @failure

      @session ? restore(driver) : start(driver)
    end

    private

    # Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote}
    def log_in(driver)
      base = Settings.base_url
      driver.navigate.to("#{base.chomp('/')}/#{Settings.get('LOGIN_PATH').to_s.delete_prefix('/')}")
      visible(driver, USERNAME).send_keys(Settings.get('LOGIN_USER'))
      visible(driver, PASSWORD).send_keys(Settings.get('LOGIN_PASSWORD').to_s, :enter)
      wait('${failedText} support/saved_session.rb.') { driver.execute_script(LOGGED_IN) }
    end

    def start(driver)
      log_in(driver)
      @session = {
        origin: driver.execute_script('return location.origin'),
        cookies: driver.manage.all_cookies,
        storage: driver.execute_script('return JSON.stringify(localStorage)')
      }
    rescue StandardError => e
      @failure = e
      raise
    end

    def restore(driver)
      # A browser takes cookies only for the site that is open.
      driver.navigate.to(@session[:origin])
      @session[:cookies].each { |cookie| driver.manage.add_cookie(**cookie) }
      driver.execute_script(
        'for (const [key, value] of Object.entries(JSON.parse(arguments[0]))) localStorage.setItem(key, value)',
        @session[:storage]
      )
    end

    def visible(driver, css)
      wait("The login page has no field for #{css}") { driver.find_elements(css: css).find(&:displayed?) }
    end

    def wait(message, &block)
      Selenium::WebDriver::Wait.new(timeout: 30, message: message).until(&block)
    end
  end
end
`;

const javaPlaywrightSession = `package com.example.support;

import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.TimeoutError;

/** Logs in once, so that every test starts logged in. */
public final class SavedSession {
  private static final String USERNAME = "${usernameCss}";
  private static final String PASSWORD = "${passwordCss}";
  private static final String LOGGED_IN = "() => ${loggedInJs}";

  private static String state;
  private static RuntimeException failure;

  private SavedSession() {
  }

  /**
   * A new browser context with the cookies and local storage of the login. Nothing is saved on disk.
   * Without LOGIN_USER, the tests start logged out.
   */
  public static synchronized BrowserContext newContext(Browser browser) {
    if (Settings.get("LOGIN_USER") == null)
      return newLoggedOutContext(browser);
    // A wrong password is tried once, so that the account is not locked.
    if (failure != null)
      throw failure;
    if (state == null) {
      try (BrowserContext context = newLoggedOutContext(browser)) {
        logIn(context.newPage());
        state = context.storageState();
      } catch (RuntimeException e) {
        failure = e;
        throw e;
      }
    }
    return browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()).setStorageState(state));
  }

  /** A context without the login, for tests of the login page. */
  public static BrowserContext newLoggedOutContext(Browser browser) {
    return browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()));
  }

  /** Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote} */
  private static void logIn(Page page) {
    page.navigate(setting("LOGIN_PATH"));
    page.locator(USERNAME).locator("visible=true").first().fill(setting("LOGIN_USER"));
    page.locator(PASSWORD).first().fill(setting("LOGIN_PASSWORD"));
    page.locator(PASSWORD).first().press("Enter");
    try {
      page.waitForFunction(LOGGED_IN, null, new Page.WaitForFunctionOptions().setTimeout(30_000));
    } catch (TimeoutError e) {
      throw new IllegalStateException("${failedText} SavedSession.java.");
    }
  }

  private static String setting(String name) {
    String value = Settings.get(name);
    return value == null ? "" : value;
  }
}
`;

const javaSeleniumSession = `package com.example.support;

import java.net.URI;
import java.time.Duration;
import java.util.Set;
import org.openqa.selenium.By;
import org.openqa.selenium.Cookie;
import org.openqa.selenium.JavascriptExecutor;
import org.openqa.selenium.Keys;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.WebDriverWait;

/** Logs in once, so that every test starts logged in. */
final class SavedSession {
  private static final By USERNAME = By.cssSelector("${usernameCss}");
  private static final By PASSWORD = By.cssSelector("${passwordCss}");
  private static final String LOGGED_IN = "return ${loggedInJs}";

  private static String origin;
  private static Set<Cookie> cookies;
  private static String storage;
  private static RuntimeException failure;

  private SavedSession() {
  }

  /**
   * The first browser logs in, and the others get its cookies and local storage. Nothing is saved on
   * disk. Without LOGIN_USER, the tests start logged out.
   */
  static void use(WebDriver driver) {
    if (Settings.get("LOGIN_USER") == null || logInOnce(driver))
      return;
    // A browser takes cookies only for the site that is open.
    driver.get(origin);
    for (Cookie cookie : cookies)
      driver.manage().addCookie(cookie);
    ((JavascriptExecutor) driver).executeScript(
        "for (const [key, value] of Object.entries(JSON.parse(arguments[0]))) localStorage.setItem(key, value)", storage);
  }

  /** True when this browser is the one that logged in. */
  private static synchronized boolean logInOnce(WebDriver driver) {
    // A wrong password is tried once, so that the account is not locked.
    if (failure != null)
      throw failure;
    if (cookies != null)
      return false;
    try {
      logIn(driver);
    } catch (RuntimeException e) {
      failure = e;
      throw e;
    }
    JavascriptExecutor js = (JavascriptExecutor) driver;
    origin = (String) js.executeScript("return location.origin");
    storage = (String) js.executeScript("return JSON.stringify(localStorage)");
    cookies = driver.manage().getCookies();
    return true;
  }

  /** Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote} */
  private static void logIn(WebDriver driver) {
    driver.get(URI.create(Settings.baseUrl()).resolve(setting("LOGIN_PATH")).toString());
    visible(driver, USERNAME).sendKeys(setting("LOGIN_USER"));
    visible(driver, PASSWORD).sendKeys(setting("LOGIN_PASSWORD"), Keys.ENTER);
    new WebDriverWait(driver, Duration.ofSeconds(30))
        .withMessage("${failedText} SavedSession.java.")
        .until(d -> Boolean.TRUE.equals(((JavascriptExecutor) d).executeScript(LOGGED_IN)));
  }

  private static WebElement visible(WebDriver driver, By locator) {
    return new WebDriverWait(driver, Duration.ofSeconds(30))
        .withMessage("The login page has no field for " + locator)
        .until(d -> d.findElements(locator).stream().filter(WebElement::isDisplayed).findFirst().orElse(null));
  }

  private static String setting(String name) {
    String value = Settings.get(name);
    return value == null ? "" : value;
  }
}
`;

const dotnetPlaywrightSession = `using Microsoft.Playwright;

namespace QaTests.Support;

/// <summary>Logs in once, so that every test starts logged in.</summary>
public static class SavedSession
{
    private const string Username = "${usernameCss}";
    private const string Password = "${passwordCss}";
    private const string LoggedIn = "() => ${loggedInJs}";

    private static readonly SemaphoreSlim Lock = new(1, 1);
    private static string? _state;
    private static string? _failure;

    /// <summary>
    /// A new browser context with the cookies and local storage of the login. Nothing is saved on disk.
    /// Without LOGIN_USER, the tests start logged out.
    /// </summary>
    public static async Task<IBrowserContext> NewContextAsync(IBrowser browser)
    {
        if (Settings.Get("LOGIN_USER") is null)
            return await NewLoggedOutContextAsync(browser);
        await Lock.WaitAsync();
        try
        {
            // A wrong password is tried once, so that the account is not locked.
            if (_failure is not null)
                throw new InvalidOperationException(_failure);
            _state ??= await LogInOnceAsync(browser);
        }
        finally
        {
            Lock.Release();
        }
        return await browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl, StorageState = _state });
    }

    /// <summary>A context without the login, for tests of the login page.</summary>
    public static Task<IBrowserContext> NewLoggedOutContextAsync(IBrowser browser) =>
        browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl });

    private static async Task<string> LogInOnceAsync(IBrowser browser)
    {
        var context = await NewLoggedOutContextAsync(browser);
        try
        {
            await LogInAsync(await context.NewPageAsync());
            return await context.StorageStateAsync();
        }
        catch (Exception e)
        {
            _failure = e.Message;
            throw;
        }
        finally
        {
            await context.CloseAsync();
        }
    }

    /// <summary>Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote}</summary>
    private static async Task LogInAsync(IPage page)
    {
        await page.GotoAsync(Settings.Get("LOGIN_PATH") ?? "");
        await page.Locator(Username).Locator("visible=true").First.FillAsync(Settings.Get("LOGIN_USER") ?? "");
        await page.Locator(Password).First.FillAsync(Settings.Get("LOGIN_PASSWORD") ?? "");
        await page.Locator(Password).First.PressAsync("Enter");
        try
        {
            await page.WaitForFunctionAsync(LoggedIn, null, new() { Timeout = 30_000 });
        }
        catch (TimeoutException)
        {
            throw new InvalidOperationException("${failedText} SavedSession.cs.");
        }
    }
}
`;

const dotnetSeleniumSession = `using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;

namespace QaTests.Support;

/// <summary>Logs in once, so that every test starts logged in.</summary>
internal static class SavedSession
{
    private static readonly By Username = By.CssSelector("${usernameCss}");
    private static readonly By Password = By.CssSelector("${passwordCss}");
    private const string LoggedIn = "return ${loggedInJs}";

    private static readonly object Lock = new();
    private static string _origin = "";
    private static string _storage = "{}";
    private static IReadOnlyCollection<Cookie>? _cookies;
    private static string? _failure;

    /// <summary>
    /// The first browser logs in, and the others get its cookies and local storage. Nothing is saved on
    /// disk. Without LOGIN_USER, the tests start logged out.
    /// </summary>
    public static void Use(IWebDriver driver)
    {
        if (Settings.Get("LOGIN_USER") is null || LogInOnce(driver))
            return;
        // A browser takes cookies only for the site that is open.
        driver.Navigate().GoToUrl(_origin);
        foreach (var cookie in _cookies!)
            driver.Manage().Cookies.AddCookie(cookie);
        ((IJavaScriptExecutor)driver).ExecuteScript(
            "for (const [key, value] of Object.entries(JSON.parse(arguments[0]))) localStorage.setItem(key, value)", _storage);
    }

    /// <summary>True when this browser is the one that logged in.</summary>
    private static bool LogInOnce(IWebDriver driver)
    {
        lock (Lock)
        {
            // A wrong password is tried once, so that the account is not locked.
            if (_failure is not null)
                throw new InvalidOperationException(_failure);
            if (_cookies is not null)
                return false;
            try
            {
                LogIn(driver);
            }
            catch (Exception e)
            {
                _failure = e.Message;
                throw;
            }
            var js = (IJavaScriptExecutor)driver;
            _origin = (string)js.ExecuteScript("return location.origin")!;
            _storage = (string)js.ExecuteScript("return JSON.stringify(localStorage)")!;
            _cookies = driver.Manage().Cookies.AllCookies;
            return true;
        }
    }

    /// <summary>Logs in with LOGIN_USER and LOGIN_PASSWORD. ${changeNote}</summary>
    private static void LogIn(IWebDriver driver)
    {
        driver.Navigate().GoToUrl(new Uri(new Uri(Settings.BaseUrl), Settings.Get("LOGIN_PATH") ?? ""));
        Visible(driver, Username).SendKeys(Settings.Get("LOGIN_USER") ?? "");
        Visible(driver, Password).SendKeys((Settings.Get("LOGIN_PASSWORD") ?? "") + Keys.Enter);
        Wait(driver, "${failedText} SavedSession.cs.")
            .Until(d => ((IJavaScriptExecutor)d).ExecuteScript(LoggedIn) is true);
    }

    private static IWebElement Visible(IWebDriver driver, By locator) =>
        Wait(driver, $"The login page has no field for {locator}")
            .Until(d => d.FindElements(locator).FirstOrDefault(e => e.Displayed))!;

    private static WebDriverWait Wait(IWebDriver driver, string message) =>
        new(driver, TimeSpan.FromSeconds(30)) { Message = message };
}
`;

// ---------- Remote browsers ----------

function seleniumNodeRemote(ts: boolean): string {
  const t = (text: string) => ts ? text : '';
  return `${ts ? `import type { Builder, WebDriver } from 'selenium-webdriver';
import { FileDetector } from 'selenium-webdriver/remote';
import { get } from './settings';` : `const { FileDetector } = require('selenium-webdriver/remote');
const { get } = require('./settings');`}

/**
 * Starts the browser here or, when REMOTE_URL is set, on another machine: Selenium Grid, or a service
 * such as BrowserStack. REMOTE_OPTIONS has more capabilities for it, as JSON.
 */
${t('export ')}async function open(builder${t(': Builder')})${t(': Promise<WebDriver>')} {
  const url = get('REMOTE_URL');
  if (!url)
    return await builder.build();
  for (const [name, value] of Object.entries(JSON.parse(get('REMOTE_OPTIONS') ?? '{}')))
    builder.getCapabilities().set(name, value);
  const driver = await builder.usingServer(url).build();
  // Files to upload are on this machine, so they are sent to the browser.
  driver.setFileDetector(new FileDetector());
  return driver;
}
${ts ? '' : '\nmodule.exports = { open };\n'}`;
}

const pythonRemote = `def _open(browser, options) -> WebDriver:
    """Starts the browser here or, when REMOTE_URL is set, on another machine.

    That is Selenium Grid, or a service such as BrowserStack. REMOTE_OPTIONS has more capabilities, as JSON.
    """
    url = os.getenv("REMOTE_URL")
    if not url:
        return browser(options=options)
    for name, value in json.loads(os.getenv("REMOTE_OPTIONS") or "{}").items():
        options.set_capability(name, value)
    return webdriver.Remote(command_executor=url, options=options)


`;

const rubyRemote = `require 'json'

# Starts browsers here or, when REMOTE_URL is set, on another machine: Selenium Grid, or a service such
# as BrowserStack. REMOTE_OPTIONS has more capabilities for it, as JSON.
module RemoteBrowser
  def self.open(browser, options)
    url = Settings.get('REMOTE_URL')
    return Selenium::WebDriver.for(browser, options: options) unless url

    JSON.parse(Settings.get('REMOTE_OPTIONS') || '{}').each { |name, value| options.add_option(option_name(name), value) }
    Selenium::WebDriver.for(:remote, url: url, options: options)
  end

  # Selenium for Ruby writes browserVersion as :browser_version. Names such as bstack:options stay as they are.
  def self.option_name(name)
    name.include?(':') ? name : name.gsub(/[A-Z]/) { |letter| "_#{letter.downcase}" }.to_sym
  end
  private_class_method :option_name
end
`;

const javaRemote = `package com.example.support;

import java.net.MalformedURLException;
import java.net.URI;
import java.util.Map;
import org.openqa.selenium.MutableCapabilities;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.json.Json;
import org.openqa.selenium.remote.LocalFileDetector;
import org.openqa.selenium.remote.RemoteWebDriver;

/**
 * Starts browsers on another machine: Selenium Grid, or a service such as BrowserStack. REMOTE_URL is its
 * address, and REMOTE_OPTIONS has more capabilities for it, as JSON.
 */
final class RemoteBrowser {
  private RemoteBrowser() {
  }

  static boolean isOn() {
    return Settings.get("REMOTE_URL") != null;
  }

  static WebDriver start(MutableCapabilities options) {
    String more = Settings.get("REMOTE_OPTIONS");
    if (more != null) {
      Map<String, Object> capabilities = new Json().toType(more, Json.MAP_TYPE);
      capabilities.forEach(options::setCapability);
    }
    try {
      RemoteWebDriver driver = new RemoteWebDriver(URI.create(Settings.get("REMOTE_URL")).toURL(), options);
      // Files to upload are on this machine, so they are sent to the browser.
      driver.setFileDetector(new LocalFileDetector());
      return driver;
    } catch (MalformedURLException e) {
      throw new IllegalArgumentException("REMOTE_URL is not an address, such as http://localhost:4444", e);
    }
  }
}
`;

const dotnetRemote = `using System.Text.Json;
using OpenQA.Selenium;
using OpenQA.Selenium.Remote;

namespace QaTests.Support;

/// <summary>
/// Starts browsers on another machine: Selenium Grid, or a service such as BrowserStack. REMOTE_URL is its
/// address, and REMOTE_OPTIONS has more capabilities for it, as JSON.
/// </summary>
internal static class RemoteBrowser
{
    public static bool IsOn => Settings.Get("REMOTE_URL") is not null;

    public static IWebDriver Start(DriverOptions options)
    {
        using var more = JsonDocument.Parse(Settings.Get("REMOTE_OPTIONS") ?? "{}");
        foreach (var option in more.RootElement.EnumerateObject())
        {
            if (option.Name == "browserVersion")
                options.BrowserVersion = option.Value.GetString();
            else if (option.Name == "platformName")
                options.PlatformName = option.Value.GetString();
            else
                options.AddAdditionalOption(option.Name, ValueOf(option.Value));
        }
        // Files to upload are on this machine, so they are sent to the browser.
        return new RemoteWebDriver(new Uri(Settings.Get("REMOTE_URL")!), options) { FileDetector = new LocalFileDetector() };
    }

    private static object? ValueOf(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Object => value.EnumerateObject().ToDictionary(p => p.Name, p => ValueOf(p.Value)),
        JsonValueKind.Array => value.EnumerateArray().Select(ValueOf).ToList(),
        JsonValueKind.String => value.GetString(),
        JsonValueKind.Number => value.TryGetInt64(out var number) ? number : value.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        _ => null,
    };
}
`;

// ---------- API tests ----------

const apiNote = 'The address is API_URL, or BASE_URL without it. API_TOKEN is sent as a Bearer token.';

function nodeApi(ts: boolean, playwright: boolean): string {
  const t = (text: string) => ts ? text : '';
  const imports = playwright
    ? (ts ? "import type { APIRequestContext } from '@playwright/test';\n\n" : '')
    : (ts ? "import { baseUrl, get } from './settings';\n\n" : "const { baseUrl, get } = require('./settings');\n\n");
  const env = (name: string) => playwright ? `process.env.${name}` : `get('${name}')`;
  const methods = ['get', 'post', 'put', 'patch', 'delete'].map(m => {
    const body = m !== 'get' && m !== 'delete';
    return `  ${m}(path${t(': string')}${body ? `, body${t('?: unknown')}` : ''}) {
    return this.send('${m.toUpperCase()}', path${body ? ', body' : ''});
  }`;
  }).join('\n\n');
  return `${imports}/** Calls the API of the app, for API tests and to make test data. ${apiNote} */
${t('export ')}class ApiClient {
${playwright ? `${t('  private readonly request: APIRequestContext;\n\n')}${ts ? '' : "  /** @param {import('@playwright/test').APIRequestContext} request */\n"}  constructor(request${t(': APIRequestContext')}) {
    this.request = request;
  }

` : ''}${methods}

  /** Sends a request. The body of the answer is read as JSON, or as text when it is not JSON. */
  async send(method${t(': string')}, path${t(': string')}, body${t('?: unknown')})${t(': Promise<{ status: number, body: any }>')} {
    const headers${t(': Record<string, string>')} = { Accept: 'application/json' };
    if (${env('API_TOKEN')})
      headers.Authorization = \`Bearer \${${env('API_TOKEN')}}\`;
    if (body !== undefined)
      headers['Content-Type'] = 'application/json';
    ${playwright ? `const base = ${env('API_URL')} || ${env('BASE_URL')};
    // Without both, Playwright uses the baseURL of its config.
    const url = base ? \`\${base.replace(/\\/$/, '')}/\${path.replace(/^\\//, '')}\` : path;
    const response = await this.request.fetch(url, { method, headers, ...(body === undefined ? {} : { data: body }) });
    const text = await response.text();
    return { status: response.status(), body: read(text) };` : `const base = get('API_URL') ?? baseUrl();
    const url = \`\${base.replace(/\\/$/, '')}/\${path.replace(/^\\//, '')}\`;
    const response = await fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: read(await response.text()) };`}
  }
}

function read(text${t(': string')}) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
${ts ? '' : '\nmodule.exports = { ApiClient };\n'}`;
}

const pythonApi = `"""Calls the API of the app, for API tests and to make test data."""

import os

import requests


class ApiClient:
    """${apiNote}

    Each method returns the response of requests: response.status_code and response.json().
    """

    def __init__(self, base_url: str) -> None:
        self.base_url = (os.getenv("API_URL") or base_url).rstrip("/")
        self.session = requests.Session()
        self.session.headers["Accept"] = "application/json"
        if os.getenv("API_TOKEN"):
            self.session.headers["Authorization"] = f"Bearer {os.getenv('API_TOKEN')}"

    def get(self, path: str) -> requests.Response:
        return self.send("GET", path)

    def post(self, path: str, body=None) -> requests.Response:
        return self.send("POST", path, body)

    def put(self, path: str, body=None) -> requests.Response:
        return self.send("PUT", path, body)

    def patch(self, path: str, body=None) -> requests.Response:
        return self.send("PATCH", path, body)

    def delete(self, path: str) -> requests.Response:
        return self.send("DELETE", path)

    def send(self, method: str, path: str, body=None) -> requests.Response:
        return self.session.request(method, f"{self.base_url}/{path.lstrip('/')}", json=body, timeout=30)
`;

const rubyApi = `require 'json'
require 'net/http'
require 'uri'

require_relative 'settings'

# Calls the API of the app, for API tests and to make test data.
# ${apiNote}
class ApiClient
  # The status of an answer, and its body: read from JSON, or text when it is not JSON.
  Response = Struct.new(:status, :body)

  def get(path) = send_request(Net::HTTP::Get, path)
  def post(path, body = nil) = send_request(Net::HTTP::Post, path, body)
  def put(path, body = nil) = send_request(Net::HTTP::Put, path, body)
  def patch(path, body = nil) = send_request(Net::HTTP::Patch, path, body)
  def delete(path) = send_request(Net::HTTP::Delete, path)

  private

  def send_request(type, path, body = nil)
    base = Settings.get('API_URL') || Settings.base_url
    uri = URI("#{base.chomp('/')}/#{path.delete_prefix('/')}")
    request = type.new(uri, 'Accept' => 'application/json')
    request['Authorization'] = "Bearer #{Settings.get('API_TOKEN')}" if Settings.get('API_TOKEN')
    unless body.nil?
      request['Content-Type'] = 'application/json'
      request.body = JSON.generate(body)
    end
    response = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https') { |http| http.request(request) }
    Response.new(response.code.to_i, read(response.body.to_s))
  end

  def read(text)
    JSON.parse(text)
  rescue JSON::ParserError
    text
  end
end
`;

const javaApi = `package com.example.support;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/** Calls the API of the app, for API tests and to make test data. ${apiNote} */
public final class ApiClient {
  private static final ObjectMapper JSON = new ObjectMapper();
  private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(30)).build();

  /** The status and text of an answer. */
  public record Response(int status, String text) {
    /** The answer as JSON, such as json().get("name").asText(). */
    public JsonNode json() {
      try {
        return JSON.readTree(text);
      } catch (JsonProcessingException e) {
        throw new IllegalStateException("The answer is not JSON: " + text, e);
      }
    }
  }

  public Response get(String path) {
    return send("GET", path, null);
  }

  /** The body is a Map, a List or an object of your own, which is sent as JSON. */
  public Response post(String path, Object body) {
    return send("POST", path, body);
  }

  public Response put(String path, Object body) {
    return send("PUT", path, body);
  }

  public Response patch(String path, Object body) {
    return send("PATCH", path, body);
  }

  public Response delete(String path) {
    return send("DELETE", path, null);
  }

  private Response send(String method, String path, Object body) {
    String base = Settings.get("API_URL") != null ? Settings.get("API_URL") : Settings.baseUrl();
    URI uri = URI.create(base.replaceAll("/$", "") + "/" + path.replaceAll("^/", ""));
    HttpRequest.Builder request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(30)).header("Accept", "application/json");
    if (Settings.get("API_TOKEN") != null)
      request.header("Authorization", "Bearer " + Settings.get("API_TOKEN"));
    try {
      if (body == null) {
        request.method(method, HttpRequest.BodyPublishers.noBody());
      } else {
        request.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body)));
      }
      HttpResponse<String> response = http.send(request.build(), HttpResponse.BodyHandlers.ofString());
      return new Response(response.statusCode(), response.body());
    } catch (IOException e) {
      throw new IllegalStateException("No answer from " + uri + ": " + e, e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }
}
`;

const dotnetApi = `using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace QaTests.Support;

/// <summary>Calls the API of the app, for API tests and to make test data. ${apiNote}</summary>
public sealed class ApiClient
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    /// <summary>The status and text of an answer.</summary>
    public sealed record Response(int Status, string Text)
    {
        /// <summary>The answer as JSON, such as Json.GetProperty("name").GetString().</summary>
        public JsonElement Json => JsonSerializer.Deserialize<JsonElement>(Text);
    }

    public Task<Response> GetAsync(string path) => SendAsync(HttpMethod.Get, path);

    /// <summary>The body is an object, such as new { name = "Ada" }, which is sent as JSON.</summary>
    public Task<Response> PostAsync(string path, object? body = null) => SendAsync(HttpMethod.Post, path, body);

    public Task<Response> PutAsync(string path, object? body = null) => SendAsync(HttpMethod.Put, path, body);

    public Task<Response> PatchAsync(string path, object? body = null) => SendAsync(HttpMethod.Patch, path, body);

    public Task<Response> DeleteAsync(string path) => SendAsync(HttpMethod.Delete, path);

    private static async Task<Response> SendAsync(HttpMethod method, string path, object? body = null)
    {
        var address = (Settings.Get("API_URL") ?? Settings.BaseUrl).TrimEnd('/') + "/" + path.TrimStart('/');
        using var request = new HttpRequestMessage(method, address);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (Settings.Get("API_TOKEN") is { } token)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body is not null)
            request.Content = JsonContent.Create(body);
        using var response = await Http.SendAsync(request);
        return new Response((int)response.StatusCode, await response.Content.ReadAsStringAsync());
    }
}
`;

const apiSkip = 'Set API_URL to the address of your API';

/** An example test, which is skipped until API_URL is set. Runners of feature files get a scenario. */
function apiExample(config: ProjectConfig): Record<string, string> {
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  const playwright = config.framework === 'playwright';
  const bdd = config.pattern === 'bdd';
  const feature = `@api
Feature: Users API
  An example. Change the paths and fields to those of your API.

  Scenario: Create a user
    When I create the user "Ada" with the API
    Then the API has the user "Ada"
`;
  switch (config.language) {
    case 'typescript':
    case 'javascript': {
      if (bdd && playwright) {
        return {
          'features/api.feature': feature,
          [`steps/api.steps.${ext}`]: `${ts ? `import { expect } from '@playwright/test';
import { Then, When } from '../fixtures/pages';
import { ApiClient } from '../support/apiClient';` : `const { expect } = require('@playwright/test');
const { Then, When } = require('../fixtures/pages');
const { ApiClient } = require('../support/apiClient');`}

let id${ts ? ': string' : ''};

When('I create the user {string} with the API', async ({ request, $test }, name${ts ? ': string' : ''}) => {
  $test.skip(!process.env.API_URL, '${apiSkip}');
  const created = await new ApiClient(request).post('users', { name });
  expect(created.status).toBe(201);
  id = created.body.id;
});

Then('the API has the user {string}', async ({ request }, name${ts ? ': string' : ''}) => {
  const found = await new ApiClient(request).get(\`users/\${id}\`);
  expect(found.status).toBe(200);
  expect(found.body.name).toBe(name);
});
`,
        };
      }
      if (bdd) {
        return {
          'features/api.feature': feature,
          [`steps/apiSteps.${ext}`]: `${ts ? `import assert from 'node:assert/strict';
import { Then, When } from '@cucumber/cucumber';
import { ApiClient } from '../support/apiClient';
import { get } from '../support/settings';` : `const assert = require('node:assert/strict');
const { Then, When } = require('@cucumber/cucumber');
const { ApiClient } = require('../support/apiClient');
const { get } = require('../support/settings');`}

const api = new ApiClient();
let id${ts ? ': string' : ''};

When('I create the user {string} with the API', async function (name${ts ? ': string' : ''}) {
  // ${apiSkip}.
  if (!get('API_URL'))
    return 'skipped';
  const created = await api.post('users', { name });
  assert.equal(created.status, 201);
  id = created.body.id;
});

Then('the API has the user {string}', async function (name${ts ? ': string' : ''}) {
  const found = await api.get(\`users/\${id}\`);
  assert.equal(found.status, 200);
  assert.equal(found.body.name, name);
});
`,
        };
      }
      if (playwright) {
        return {
          [`tests/api.spec.${ext}`]: `${ts ? `import { expect, test } from '@playwright/test';
import { ApiClient } from '../support/apiClient';` : `const { expect, test } = require('@playwright/test');
const { ApiClient } = require('../support/apiClient');`}

// An example. Change the paths and fields to those of your API.
test('API: creates a user', async ({ request }) => {
  test.skip(!process.env.API_URL, '${apiSkip}');
  const api = new ApiClient(request);

  const created = await api.post('users', { name: 'Ada' });
  expect(created.status).toBe(201);

  const found = await api.get(\`users/\${created.body.id}\`);
  expect(found.status).toBe(200);
  expect(found.body.name).toBe('Ada');
});
`,
        };
      }
      return {
        [`tests/api.spec.${ext}`]: `${ts ? `import assert from 'node:assert/strict';
import { ApiClient } from '../support/apiClient';
import { get } from '../support/settings';` : `const assert = require('node:assert/strict');
const { ApiClient } = require('../support/apiClient');
const { get } = require('../support/settings');`}

// An example. Change the paths and fields to those of your API.
describe('API', () => {
  it('creates a user', async function () {
    // ${apiSkip}.
    if (!get('API_URL'))
      this.skip();
    const api = new ApiClient();

    const created = await api.post('users', { name: 'Ada' });
    assert.equal(created.status, 201);

    const found = await api.get(\`users/\${created.body.id}\`);
    assert.equal(found.status, 200);
    assert.equal(found.body.name, 'Ada');
  });
});
`,
      };
    }
    case 'python':
      return {
        'tests/test_api.py': `import os

import pytest

from support.api_client import ApiClient


# An example. Change the paths and fields to those of your API.
@pytest.mark.skipif(not os.getenv("API_URL"), reason="${apiSkip}")
def test_api_creates_a_user(api: ApiClient) -> None:
    created = api.post("users", {"name": "Ada"})
    assert created.status_code == 201

    found = api.get(f"users/{created.json()['id']}")
    assert found.status_code == 200
    assert found.json()["name"] == "Ada"
`,
      };
    case 'java':
      return {
        'src/test/java/com/example/tests/ApiTest.java': `package com.example.tests;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.example.support.ApiClient;
import com.example.support.Settings;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** An example. Change the paths and fields to those of your API. */
class ApiTest {
  private final ApiClient api = new ApiClient();

  @Test
  void createsAUser() {
    assumeTrue(Settings.get("API_URL") != null, "${apiSkip}");

    ApiClient.Response created = api.post("users", Map.of("name", "Ada"));
    assertEquals(201, created.status());

    ApiClient.Response found = api.get("users/" + created.json().get("id").asText());
    assertEquals(200, found.status());
    assertEquals("Ada", found.json().get("name").asText());
  }
}
`,
      };
    case 'csharp':
      return {
        'Tests/ApiTests.cs': `using NUnit.Framework;
using QaTests.Support;

namespace QaTests.Tests;

/// <summary>An example. Change the paths and fields to those of your API.</summary>
public class ApiTests
{
    private readonly ApiClient _api = new();

    [Test]
    public async Task CreatesAUser()
    {
        if (Settings.Get("API_URL") is null)
            Assert.Ignore("${apiSkip}");

        var created = await _api.PostAsync("users", new { name = "Ada" });
        Assert.That(created.Status, Is.EqualTo(201));

        var found = await _api.GetAsync($"users/{created.Json.GetProperty("id")}");
        Assert.That(found.Status, Is.EqualTo(200));
        Assert.That(found.Json.GetProperty("name").GetString(), Is.EqualTo("Ada"));
    }
}
`,
      };
    default:
      return bdd ? {
        'features/api.feature': feature,
        'features/step_definitions/api_steps.rb': `require_relative '../../support/api_client'

When('I create the user {string} with the API') do |name|
  skip_this_scenario('${apiSkip}') unless Settings.get('API_URL')
  created = ApiClient.new.post('users', { name: name })
  raise "The API answered #{created.status}" unless created.status == 201

  @user_id = created.body['id']
end

Then('the API has the user {string}') do |name|
  found = ApiClient.new.get("users/#{@user_id}")
  raise "The API answered #{found.status}" unless found.status == 200
  raise "The name is #{found.body['name']}" unless found.body['name'] == name
end
`,
      } : {
        'spec/api_spec.rb': `require_relative '../support/api_client'

# An example. Change the paths and fields to those of your API.
RSpec.describe 'API' do
  let(:api) { ApiClient.new }

  it 'creates a user' do
    skip '${apiSkip}' unless Settings.get('API_URL')

    created = api.post('users', { name: 'Ada' })
    expect(created.status).to eq(201)

    found = api.get("users/#{created.body['id']}")
    expect(found.status).to eq(200)
    expect(found.body['name']).to eq('Ada')
  end
end
`,
      };
  }
}

// ---------- Put it into the files of a template ----------

/**
 * Tests in Java and C# for Playwright open a browser context themselves. With a saved login, they get it
 * from SavedSession, and C# tests close only what was opened. Used for the templates, and for test cases that are added later.
 */
export function contextFromSession(language: ProjectConfig['language'], content: string): string {
  if (language === 'java') {
    const changed = content.replaceAll('browser.newContext(new Browser.NewContextOptions().setBaseURL(Settings.baseUrl()))', 'SavedSession.newContext(browser)');
    return changed === content ? content
      : changed.replace('import com.example.support.BrowserFactory;\n', 'import com.example.support.BrowserFactory;\nimport com.example.support.SavedSession;\n');
  }
  return content
    .replace(/await ([\w.]+)\.NewContextAsync\(new\(\) \{ BaseURL = Settings\.BaseUrl \}\)/g, 'await SavedSession.NewContextAsync($1)')
    // When the login fails there is nothing to close. Without this, a second error hides the reason.
    .replace('        await Screenshots.SaveOnFailureAsync(_context);\n        await _context.CloseAsync();\n', `        // There is no page when the login did not work.
        if (_context is not null)
        {
            await Screenshots.SaveOnFailureAsync(_context);
            await _context.CloseAsync();
        }
`)
    .replace('        Screenshots.SaveOnFailure(_driver);\n        _driver.Quit();\n', `        // There is no browser when the login did not work.
        if (_driver is null)
            return;
        Screenshots.SaveOnFailure(_driver);
        _driver.Quit();
`);
}

/** The file of the saved login in projects whose tests need contextFromSession, or null. */
export function sessionFileOf(config: ProjectConfig): string | null {
  if (config.language === 'csharp')
    return 'Support/SavedSession.cs';
  return config.language === 'java' && config.framework === 'playwright' ? `${javaSupport}/SavedSession.java` : null;
}

export function applyOptions(config: ProjectConfig, files: PlannedFile[]): void {
  const login = has(config, 'saved-login');
  const remote = remoteOn(config);
  const api = has(config, 'api-tests');
  const junit = junitOn(config);
  if (!login && !remote && !api && !junit)
    return;
  const playwright = config.framework === 'playwright';
  const ts = config.language === 'typescript';
  const ext = ts ? 'ts' : 'js';
  const add = (path: string, content: string) => files.push({ path, content });
  /** Changes a file of the template. The text must be there: a template that changed needs a change here too. */
  const change = (path: string, from: string, to: string) => {
    const file = files.find(f => f.path === path);
    if (!file?.content.includes(from))
      throw new Error(`${path} has no "${from}" to change.`);
    file.content = file.content.replaceAll(from, to);
  };
  const ignore = (line: string) => {
    const file = files.find(f => f.path === '.gitignore')!;
    if (!file.content.split('\n').includes(line))
      file.content = file.content.replace(/\.env\n$/, `${line}\n.env\n`);
  };

  if (config.language === 'typescript' || config.language === 'javascript') {
    if (playwright) {
      const settings = `playwright.config.${ext}`;
      if (login) {
        add(`support/savedSession.${ext}`, playwrightNodeSession(ts, remote));
        change(settings, ts ? " } from '@playwright/test';\n" : " } = require('@playwright/test');\n",
          ts ? " } from '@playwright/test';\nimport { sessionFile } from './support/savedSession';\n" : " } = require('@playwright/test');\nconst { sessionFile } = require('./support/savedSession');\n");
        change(settings, '  fullyParallel: true,\n', `  fullyParallel: true,\n  // Logs in once before the tests, when LOGIN_USER is set.\n  globalSetup: './support/savedSession.${ext}',\n`);
        change(settings, '    baseURL,\n', '    baseURL,\n    storageState: process.env.LOGIN_USER ? sessionFile : undefined,\n');
        ignore('/playwright/.auth/');
      }
      if (remote)
        change(settings, '    baseURL,\n', '    baseURL,\n    // Uses browsers on another machine when REMOTE_URL is set.\n    connectOptions: process.env.REMOTE_URL ? { wsEndpoint: process.env.REMOTE_URL } : undefined,\n');
      if (junit) {
        change(settings, "['list']", "['list'], ['junit', { outputFile: 'reports/junit.xml' }]");
        ignore('reports/');
      }
    } else {
      if (login || remote || api) {
        if (ts)
          change('support/settings.ts', 'function get(name: string)', 'export function get(name: string)');
        else
          change('support/settings.js', 'module.exports = { BROWSERS, baseUrl, headless }', 'module.exports = { BROWSERS, baseUrl, get, headless }');
      }
      const factory = `support/driverFactory.${ext}`;
      const importLine = (name: string, file: string) => ts ? `import { ${name} } from './${file}';\n` : `const { ${name} } = require('./${file}');\n`;
      if (remote) {
        add(`support/remoteBrowser.${ext}`, seleniumNodeRemote(ts));
        change(factory, importLine('headless', 'settings'), importLine('open', 'remoteBrowser') + importLine('headless', 'settings'));
        for (const [browser, options] of [['CHROME', 'Chrome'], ['FIREFOX', 'Firefox'], ['EDGE', 'Edge']])
          change(factory, `return new Builder().forBrowser(Browser.${browser}).set${options}Options(options).build();`, `return await open(new Builder().forBrowser(Browser.${browser}).set${options}Options(options));`);
      }
      if (login) {
        add(`support/savedSession.${ext}`, seleniumNodeSession(ts));
        change(factory, importLine('headless', 'settings'), importLine('useSavedSession', 'savedSession') + importLine('headless', 'settings'));
        change(factory, '  return screenshotOnFailure(await start(name));\n}\n', `  const driver = await createLoggedOutDriver(name);
  try {
    await useSavedSession(driver);
  } catch (error) {
    await driver.quit();
    throw error;
  }
  return driver;
}

/**
 * A browser without the saved login, for tests of the login page.
${ts ? '' : " * @param {string} name\n * @returns {Promise<import('selenium-webdriver').WebDriver>}\n"} */
${ts ? 'export ' : ''}async function createLoggedOutDriver(name${ts ? ': string' : ''})${ts ? ': Promise<WebDriver>' : ''} {
  return screenshotOnFailure(await start(name));
}
`);
        if (!ts)
          change(factory, 'module.exports = { createDriver };', 'module.exports = { createDriver, createLoggedOutDriver };');
      }
      if (junit) {
        ignore('reports/');
        if (config.pattern === 'bdd') {
          change('cucumber.cjs', "format: ['progress'],", "format: ['progress', 'junit:reports/junit.xml'],");
        } else {
          add('support/ciReporter.cjs', `// Shows the results as usual, and writes them to reports/junit.xml, which Jenkins and GitLab show.
const { reporters } = require('mocha');

module.exports = class CiReporter extends reporters.XUnit {
  constructor(runner, options) {
    super(runner, { ...options, reporterOptions: { output: 'reports/junit.xml', suiteName: 'Tests' } });
    new reporters.Spec(runner, options);
  }
};
`);
          change('.mocharc.cjs', '  // Browsers take a few seconds to start.\n', "  reporter: './support/ciReporter.cjs',\n  // Browsers take a few seconds to start.\n");
        }
      }
    }
    if (api) {
      add(`support/apiClient.${ext}`, nodeApi(ts, playwright));
      // Scenarios that only call the API need no browser.
      if (!playwright && config.pattern === 'bdd')
        change(`steps/world.${ext}`, 'Before(async function', "Before({ tags: 'not @api' }, async function");
    }
  }

  if (config.language === 'python') {
    if (login || api)
      add('support/__init__.py', '');
    const support = [
      ...(api ? ['from support.api_client import ApiClient\n'] : []),
      ...(login ? [playwright ? 'from support.saved_session import saved_session\n' : 'from support.saved_session import use_saved_session\n'] : []),
    ].join('');
    const conftest = files.find(f => f.path === 'conftest.py')!;
    if (support) {
      conftest.content = samplesOn(config)
        ? conftest.content.replace('from pages.login_page import LoginPage\n', `from pages.login_page import LoginPage\n${support}`)
        // After the imports of packages, which end before load_dotenv() or the code.
        : conftest.content.replace(/((?:^(?:import|from) .*\n|^\n(?=import|from))+)/m, (all) => `${all}\n${support}`);
    }
    if (playwright && login) {
      conftest.content = `${conftest.content.trimEnd()}


@pytest.fixture(scope="session")
def browser_context_args(browser_context_args, browser, base_url):
    """Each test starts logged in, when LOGIN_USER is set. See support/saved_session.py."""
    if not os.getenv("LOGIN_USER"):
        return browser_context_args
    return {**browser_context_args, "storage_state": saved_session(browser, base_url)}
`;
      add('support/saved_session.py', pythonPlaywrightSession);
    }
    if (playwright && remote) {
      conftest.content = `${conftest.content.trimEnd()}


@pytest.fixture(scope="session")
def launch_browser(launch_browser, browser_type):
    """Uses a browser on another machine when REMOTE_URL is set."""
    url = os.getenv("REMOTE_URL")
    return (lambda **_: browser_type.connect(url)) if url else launch_browser
`;
    }
    if (!playwright && remote) {
      change('conftest.py', 'import os\nimport re\n', 'import json\nimport os\nimport re\n');
      change('conftest.py', 'def _create_driver(', `${pythonRemote}def _create_driver(`);
      for (const browser of ['Chrome', 'Firefox', 'Edge'])
        change('conftest.py', `return webdriver.${browser}(options=options)`, `return _open(webdriver.${browser}, options)`);
    }
    if (!playwright && login) {
      change('conftest.py', `def driver(request):
    driver = _create_driver(request.param)
    yield driver
    driver.quit()
`, `def driver(request, base_url):
    driver = _create_driver(request.param)
    try:
        # Tests marked with @pytest.mark.logged_out start without the saved login.
        if not request.node.get_closest_marker("logged_out"):
            use_saved_session(driver, base_url)
        yield driver
    finally:
        driver.quit()


def pytest_configure(config):
    config.addinivalue_line("markers", "logged_out: starts without the saved login")
`);
      add('support/saved_session.py', pythonSeleniumSession);
    }
    if (api) {
      add('support/api_client.py', pythonApi);
      conftest.content = `${conftest.content.trimEnd()}


@pytest.fixture(scope="session")
def api(base_url) -> ApiClient:
    """Calls the API of the app, for API tests and to make test data."""
    return ApiClient(base_url)
`;
    }
  }

  if (config.language === 'ruby') {
    if (login || remote) {
      const factory = 'support/driver_factory.rb';
      if (remote) {
        add('support/remote_browser.rb', rubyRemote);
        for (const browser of ['chrome', 'firefox', 'edge'])
          change(factory, `Selenium::WebDriver.for(:${browser}, options: options)`, `RemoteBrowser.open(:${browser}, options)`);
      }
      if (login) {
        add('support/saved_session.rb', rubySession);
        change(factory, `  def self.create(browser)
    start(browser).extend(FailureScreenshots::OnQuit)
  end
`, `  def self.create(browser)
    driver = create_logged_out(browser)
    SavedSession.use(driver)
    driver
  rescue StandardError
    driver&.quit
    raise
  end

  # A browser without the saved login, for tests of the login page.
  def self.create_logged_out(browser)
    start(browser).extend(FailureScreenshots::OnQuit)
  end
`);
      }
      change(factory, "require_relative 'failure_screenshots'\n",
        `require_relative 'failure_screenshots'\n${remote ? "require_relative 'remote_browser'\n" : ''}${login ? "require_relative 'saved_session'\n" : ''}`);
    }
    if (api) {
      add('support/api_client.rb', rubyApi);
      // Scenarios that only call the API need no browser.
      if (config.pattern === 'bdd')
        change('features/support/env.rb', 'Before do\n', "Before('not @api') do\n");
    }
  }

  if (config.language === 'java') {
    const settings = `${javaSupport}/Settings.java`;
    if (login || remote || api)
      change(settings, '  private static String get(String name) {', '  /** A setting by its name, or null when it is not set. */\n  public static String get(String name) {');
    if (playwright && remote) {
      change(`${javaSupport}/BrowserFactory.java`, '    return FailureScreenshots.watch(type.launch(', `    // Uses a browser on another machine when REMOTE_URL is set.
    if (Settings.get("REMOTE_URL") != null)
      return FailureScreenshots.watch(type.connect(Settings.get("REMOTE_URL")));
    return FailureScreenshots.watch(type.launch(`);
    }
    if (!playwright && remote) {
      add(`${javaSupport}/RemoteBrowser.java`, javaRemote);
      for (const browser of ['Chrome', 'Firefox', 'Edge'])
        change(`${javaSupport}/DriverFactory.java`, `return new ${browser}Driver(options);`, `return RemoteBrowser.isOn() ? RemoteBrowser.start(options) : new ${browser}Driver(options);`);
    }
    if (login) {
      add(`${javaSupport}/SavedSession.java`, playwright ? javaPlaywrightSession : javaSeleniumSession);
      if (!playwright) {
        change(`${javaSupport}/DriverFactory.java`, '    return FailureScreenshots.watch(start(browser));\n  }\n', `    WebDriver driver = createLoggedOut(browser);
    try {
      SavedSession.use(driver);
    } catch (RuntimeException e) {
      driver.quit();
      throw e;
    }
    return driver;
  }

  /** A browser without the saved login, for tests of the login page. */
  public static WebDriver createLoggedOut(String browser) {
    return FailureScreenshots.watch(start(browser));
  }
`);
      }
    }
    if (api)
      add(`${javaSupport}/ApiClient.java`, javaApi);
  }

  if (config.language === 'csharp') {
    if (login || remote || api)
      change('Support/Settings.cs', '    private static string? Get(string name)', '    /// <summary>A setting by its name, or null when it is not set.</summary>\n    public static string? Get(string name)');
    if (playwright && remote) {
      change('Support/BrowserFactory.cs', '        return type.LaunchAsync(', `        // Uses a browser on another machine when REMOTE_URL is set.
        if (Settings.Get("REMOTE_URL") is { } url)
            return type.ConnectAsync(url);
        return type.LaunchAsync(`);
    }
    if (!playwright && remote) {
      add('Support/RemoteBrowser.cs', dotnetRemote);
      for (const browser of ['Chrome', 'Firefox', 'Edge'])
        change('Support/DriverFactory.cs', `return new ${browser}Driver(options);`, `return RemoteBrowser.IsOn ? RemoteBrowser.Start(options) : new ${browser}Driver(options);`);
    }
    if (login) {
      add('Support/SavedSession.cs', playwright ? dotnetPlaywrightSession : dotnetSeleniumSession);
      if (!playwright) {
        change('Support/DriverFactory.cs', '    public static IWebDriver Create(string browser)\n    {\n', `    public static IWebDriver Create(string browser)
    {
        var driver = CreateLoggedOut(browser);
        try
        {
            SavedSession.Use(driver);
        }
        catch
        {
            driver.Quit();
            throw;
        }
        return driver;
    }

    /// <summary>A browser without the saved login, for tests of the login page.</summary>
    public static IWebDriver CreateLoggedOut(string browser)
    {
`);
      }
    }
    if (api)
      add('Support/ApiClient.cs', dotnetApi);
  }

  // Tests in Java and C# open and close the browser themselves.
  if (login && sessionFileOf(config)) {
    for (const file of files) {
      if (file.path !== sessionFileOf(config))
        file.content = contextFromSession(config.language, file.content);
    }
  }
  if (api && samplesOn(config)) {
    for (const [path, content] of Object.entries(apiExample(config)))
      add(path, content);
  }
}

// ---------- .env.example and the README ----------

export function optionsEnv(config: ProjectConfig): string {
  return `${has(config, 'saved-login') ? `
# Saved login: with a user here, every test starts logged in. Leave it empty to start logged out.
LOGIN_USER=
LOGIN_PASSWORD=
# The login page, such as login. Empty is the page at BASE_URL.
LOGIN_PATH=
` : ''}${has(config, 'api-tests') ? `
# API tests: the address of the API, such as https://example.com/api, and a token if it needs one.
API_URL=
API_TOKEN=
` : ''}${has(config, 'remote-browsers') ? `
# Remote browsers: an address here runs the browsers on that machine.
${config.framework === 'playwright' ? '# Start a Playwright server there with: npx playwright run-server --port 3000 --host 0.0.0.0' : '# Selenium Grid is http://localhost:4444. A service such as BrowserStack gives you its address.'}
REMOTE_URL=
${config.framework === 'selenium' ? '# More capabilities as JSON on one line, such as {"browserVersion":"latest","platformName":"Windows 11"}\nREMOTE_OPTIONS=\n' : ''}` : ''}`;
}

/** How a test of the login page starts without the saved login. */
function loggedOut(config: ProjectConfig): string {
  const playwright = config.framework === 'playwright';
  switch (config.language) {
    case 'typescript':
    case 'javascript':
      return playwright ? '`test.use({ storageState: { cookies: [], origins: [] } })`' : '`createLoggedOutDriver(browser)`';
    case 'python':
      return playwright ? '`@pytest.mark.browser_context_args(storage_state=None)`' : '`@pytest.mark.logged_out`';
    case 'java':
      return playwright ? '`SavedSession.newLoggedOutContext(browser)`' : '`DriverFactory.createLoggedOut(browser)`';
    case 'csharp':
      return playwright ? '`SavedSession.NewLoggedOutContextAsync(browser)`' : '`DriverFactory.CreateLoggedOut(browser)`';
    default:
      return '`DriverFactory.create_logged_out(browser)`';
  }
}

function apiCall(config: ProjectConfig): string {
  const playwright = config.framework === 'playwright';
  switch (config.language) {
    case 'typescript':
    case 'javascript':
      return `const api = new ApiClient(${playwright ? 'request' : ''});\nconst created = await api.post('users', { name: 'Ada' });\n// created.status, created.body.id`;
    case 'python':
      return 'def test_users(api):\n    created = api.post("users", {"name": "Ada"})\n    assert created.status_code == 201';
    case 'java':
      return 'ApiClient.Response created = new ApiClient().post("users", Map.of("name", "Ada"));\n// created.status(), created.json().get("id").asText()';
    case 'csharp':
      return 'var created = await new ApiClient().PostAsync("users", new { name = "Ada" });\n// created.Status, created.Json.GetProperty("id")';
    default:
      return "created = ApiClient.new.post('users', { name: 'Ada' })\n# created.status, created.body['id']";
  }
}

const sessionPath: Record<ProjectConfig['language'], string> = {
  typescript: 'support/savedSession.ts', javascript: 'support/savedSession.js', python: 'support/saved_session.py',
  java: 'support/SavedSession.java', csharp: 'Support/SavedSession.cs', ruby: 'support/saved_session.rb',
};

/** README sections for the extras of this file. */
export function optionsReadme(config: ProjectConfig): string {
  const where = has(config, 'dotenv') ? 'in `.env`' : 'as environment variables';
  const playwrightNode = config.framework === 'playwright' && (config.language === 'typescript' || config.language === 'javascript');
  const parts: string[] = [];
  if (has(config, 'saved-login')) {
    parts.push(`## Saved login

Set \`LOGIN_USER\` and \`LOGIN_PASSWORD\` ${where}, and \`LOGIN_PATH\` when the login page is not the first page. Each run logs in once, and every test starts logged in. Use a test account without a one-time code.

- The code fills in most login pages by itself. For another kind of page, change the login code in \`${sessionPath[config.language]}\`.
- A test of the login page starts logged out with ${loggedOut(config)}.
- ${playwrightNode ? 'The cookies and local storage are saved in `playwright/.auth/`, which git ignores.' : 'The cookies and local storage stay in memory. Nothing is saved on disk.'} Logins that an app keeps in session storage are not saved.
`);
  }
  if (has(config, 'api-tests')) {
    parts.push(`## API tests

\`ApiClient\` in the support folder calls the API of your app: in tests of the API, and in other tests to make the data they need. Set \`API_URL\` ${where}, and \`API_TOKEN\` if the API needs a Bearer token.

\`\`\`
${apiCall(config)}
\`\`\`
`);
  }
  if (has(config, 'remote-browsers')) {
    parts.push(config.framework === 'playwright' ? `## Remote browsers

Set \`REMOTE_URL\` ${where} to run the browsers on another machine. Start a Playwright server there with the same version of Playwright as this project:

\`\`\`
npx playwright run-server --port 3000 --host 0.0.0.0
\`\`\`

\`REMOTE_URL\` is then \`ws://<machine>:3000/\`. Anyone who can reach this port can use the browsers, so do this only in a network you trust. Services that run Playwright browsers, such as BrowserStack, give you a \`wss://\` address with your key in it. Keep it out of git.
` : `## Remote browsers

Set \`REMOTE_URL\` ${where} to run the browsers on another machine:

- **Selenium Grid:** \`http://<machine>:4444\`
- **A service such as BrowserStack or Sauce Labs:** the address with your user name and key that it gives you. Keep it out of git.

\`REMOTE_OPTIONS\` has more capabilities as JSON on one line, such as \`{"browserVersion":"latest","platformName":"Windows 11"}\`.
`);
  }
  return parts.map(part => `\n${part}`).join('');
}
