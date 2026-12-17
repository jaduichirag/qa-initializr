import type { PlannedFile, ProjectConfig } from '../types.ts';
import { demoPassword, demoUser, errorText, samplesOn, successText } from './common.ts';

/** Whether the project uses Atata, which is an option for Selenium in C#. */
export function usesAtata(config: ProjectConfig): boolean {
  return config.framework === 'selenium' && config.language === 'csharp' && config.extras.includes('atata');
}

const atataBrowser = `using Atata;
using NUnit.Framework;
using OpenQA.Selenium;

namespace QaTests.Support;

/// <summary>Gives a browser of DriverFactory to Atata.</summary>
public static class AtataBrowser
{
    /// <summary>How long Atata waits for an element or a check.</summary>
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    /// <summary>
    /// Starts Atata for one test, in the given browser. So the tests can run in several browsers, also at
    /// the same time. Open pages with Go.To of the session, and dispose its Context to close the browser.
    /// </summary>
    public static WebDriverSession Start(IWebDriver driver)
    {
        try
        {
            return AtataContext.CreateBuilder(AtataContextScope.Test)
                .UseTestName(TestContext.CurrentContext.Test.Name)
                .UseBaseRetryTimeout(Timeout)
                // The steps of Atata are in the output of the test.
                .LogConsumers.Add(new TextOutputLogConsumer(line => TestContext.Out.WriteLine(line)), log => log.WithMinLevel(Atata.LogLevel.Info))
                .Sessions.AddWebDriver(session => session.UseDriver(driver).UseBaseUrl(new Uri(Settings.BaseUrl)))
                .Build()
                .Sessions.Get<WebDriverSession>();
        }
        catch
        {
            driver.Dispose();
            throw;
        }
    }
}
`;

const basePage = `using Atata;

namespace QaTests.Pages;

/// <summary>
/// Code that every page object shares. A page has its elements as properties, such as
/// [FindById("username")] public TextInput&lt;HomePage&gt; Username. Atata looks for an element when a
/// test uses it, and waits for it.
/// </summary>
public abstract class BasePage<TOwner> : Page<TOwner>
    where TOwner : BasePage<TOwner>
{
}
`;

const loginPage = `using Atata;

namespace QaTests.Pages;

// Atata uses the name _ for the page itself.
using _ = LoginPage;

[Url("login.html")]
public class LoginPage : BasePage<_>
{
    [FindById("username")]
    public TextInput<_> Username { get; private set; } = null!;

    [FindById("password")]
    public PasswordInput<_> Password { get; private set; } = null!;

    [FindByContent("Log in")]
    public Button<_> Submit { get; private set; } = null!;

    [FindById("message")]
    public Text<_> Message { get; private set; } = null!;

    public _ Login(string username, string password) =>
        Username.Set(username)
            .Password.Set(password)
            .Submit.Click();
}
`;

/** The same steps as the StepsPage for Selenium, so that test cases are the same in both. */
export const atataStepsPage = (nextPageAbout: string, isDisabledScript: string, pageTextScript: string) => `using Atata;
using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;
using QaTests.Support;

namespace QaTests.Pages;

/// <summary>
/// The steps that test cases from qa-initializr use. Atata waits for each element, and its checks fail
/// with a message that says what the page shows.
/// </summary>
public class StepsPage(WebDriverSession browser)
{
    private string? _firstTab;

    private IWebDriver Driver => browser.Driver;

    private OrdinaryPage Page => browser.Go.On<OrdinaryPage>();

    /// <summary>Waits for something that is not an element, such as an alert or a tab.</summary>
    private WebDriverWait Wait
    {
        get
        {
            var wait = new WebDriverWait(Driver, TimeSpan.FromSeconds(10));
            wait.IgnoreExceptionTypes(typeof(NoSuchElementException), typeof(StaleElementReferenceException));
            return wait;
        }
    }

    /// <summary>The control for a locator. Atata waits until it is there, and visible unless it may be hidden.</summary>
    private T Find<T>(By locator, Visibility visibility = Visibility.Visible) where T : Control<OrdinaryPage> =>
        Page.Controls.Create<T>($"{locator}", new DynamicScopeLocator(options =>
        {
            if (!options.IsVisibilitySet)
                options.Visibility = visibility;
            if (!options.IsTimeoutSet)
                options.Timeout = browser.ElementFindTimeout;
            return Driver.Get(locator.With(options));
        }));

    private Control<OrdinaryPage> Find(By locator, Visibility visibility = Visibility.Visible) =>
        Find<Control<OrdinaryPage>>(locator, visibility);

    /// <summary>A value of the page that a check can wait for, with the name that the message of a failed check shows.</summary>
    private ValueProvider<T, OrdinaryPage> Value<T>(string name, Func<T> get) =>
        ((IUIComponent<OrdinaryPage>)Page).CreateValueProvider(name, get);

    public void OpenPath(string path) => browser.Go.ToUrl(new Uri(new Uri(Settings.BaseUrl), path).AbsoluteUri);

    public void ClickOn(By locator) => Find(locator).Click();

    public void DoubleClick(By locator) => Find(locator).DoubleClick();

    public void RightClick(By locator) => Find(locator).RightClick();

    public void Hover(By locator) => Find(locator).Hover();

    public void Fill(By locator, string text) => Find<TextInput<OrdinaryPage>>(locator).Set(text);

    public void Clear(By locator) => Find<TextInput<OrdinaryPage>>(locator).Clear();

    public void Select(By locator, string option) => Find<Select<OrdinaryPage>>(locator).Set(option);

    public void Check(By locator) => Find<CheckBox<OrdinaryPage>>(locator).Check();

    public void Uncheck(By locator) => Find<CheckBox<OrdinaryPage>>(locator).Uncheck();

    /// <summary>Presses a key by its name, such as Enter, Tab or ArrowDown.</summary>
    public void Press(By locator, string key) =>
        Find(locator).Scope.SendKeys(typeof(Keys).GetField(key)?.GetValue(null) as string ?? key);

    /// <summary>File inputs are often hidden, so this waits for the input to be there, not to be visible.</summary>
    public void Upload(By locator, string path) => Find(locator, Visibility.Any).Scope.SendKeys(System.IO.Path.GetFullPath(path));

    public void ScrollTo(By locator) =>
        Find(locator, Visibility.Any).Script.ExecuteAgainst("arguments[0].scrollIntoView({ block: 'center' });");

    public void DragTo(By from, By to) => Find(from).DragAndDropTo(Find(to));

    // ---------- Checks. They wait, and throw when the page does not get there in time. ----------

    public bool HasText(By locator, string text)
    {
        Find(locator, Visibility.Any).Content.Should.Contain(text);
        return true;
    }

    public bool IsVisible(By locator)
    {
        Find(locator).Should.BeVisible();
        return true;
    }

    /// <summary>Whether the element is hidden, or not on the page.</summary>
    public bool IsHidden(By locator)
    {
        Value($"{locator} is hidden", () => Driver.FindElements(locator).All(e => !e.Displayed)).Should.BeTrue();
        return true;
    }

    public bool HasValue(By locator, string value)
    {
        Value($"{locator} value", () => Find(locator).Scope.GetDomProperty("value")).Should.Be(value);
        return true;
    }

    public bool IsEnabled(By locator)
    {
        Find(locator).Should.BeEnabled();
        return true;
    }

    public bool IsDisabled(By locator)
    {
        Find(locator).Should.BeDisabled();
        return true;
    }

    public bool IsChecked(By locator)
    {
        Value($"{locator} is checked", () => Find(locator).Scope.Selected).Should.BeTrue();
        return true;
    }

    public bool CountIs(By locator, int count)
    {
        Value($"{locator} count", () => Driver.FindElements(locator).Count).Should.Be(count);
        return true;
    }

    public bool UrlContains(string part)
    {
        Page.PageUrl.Should.Contain(part);
        return true;
    }

    public bool TitleContains(string part)
    {
        Page.PageTitle.Should.Contain(part);
        return true;
    }

    // ---------- Waits ----------

    public void WaitUntilVisible(By locator) => IsVisible(locator);

    public void WaitUntilClickable(By locator) => IsEnabled(locator);

    /// <summary>Waits until the element is hidden or removed, such as a loading spinner.</summary>
    public void WaitUntilGone(By locator) => IsHidden(locator);

    public void WaitUntilText(By locator, string text) => HasText(locator, text);

    public void WaitUntilUrl(string part) => UrlContains(part);

    public void WaitUntilTitle(string part) => TitleContains(part);

    /// <summary>Waits until the browser has loaded the page.</summary>
    public void WaitForPageLoad() =>
        Wait.Until(d => ((IJavaScriptExecutor)d).ExecuteScript("return document.readyState")?.ToString() == "complete");

    /// <summary>A fixed pause. Prefer a wait for something on the page: a pause is slow, and still too short at times.</summary>
    public void Pause(double seconds) => System.Threading.Thread.Sleep(TimeSpan.FromSeconds(seconds));

    // ---------- What If and Save text steps use ----------

    /// <summary>The text of the element, for a Save text step.</summary>
    public string TextOf(By locator) => Find(locator).Scope.Text;

    /// <summary>What the first element has now, without waiting, or the other value when there is none.</summary>
    private T Now<T>(By locator, Func<IWebElement, T> get, T none)
    {
        try
        {
            var found = Driver.FindElements(locator);
            return found.Count > 0 ? get(found[0]) : none;
        }
        catch (StaleElementReferenceException)
        {
            return none;
        }
    }

    /// <summary>Whether the element is visible now, without waiting, for an If step.</summary>
    public bool IsShown(By locator) => Now(locator, e => e.Displayed, false);

    /// <summary>The text of the element now, or "" when there is none, for an If step.</summary>
    public string CurrentText(By locator) => Now(locator, e => e.Text, "");

    /// <summary>Whether the element is enabled now, without waiting, for an If step.</summary>
    public bool IsEnabledNow(By locator) => Now(locator, e => e.Enabled, false);

    /// <summary>Whether the checkbox is ticked now, without waiting, for an If step.</summary>
    public bool IsCheckedNow(By locator) => Now(locator, e => e.Selected, false);

    public string CurrentUrl() => Driver.Url;

    /// <summary>${nextPageAbout}</summary>
    public bool GoToNextPage(By next)
    {
        var js = (IJavaScriptExecutor)Driver;
        var found = Driver.FindElements(next);
        if (found.Count == 0 || !found[0].Displayed || js.ExecuteScript(${isDisabledScript}, found[0]) is true)
            return false;
        const string pageText = ${pageTextScript};
        var before = js.ExecuteScript(pageText) as string;
        ClickOn(next);
        Wait.Until(_ => js.ExecuteScript(pageText) is string now && now != "" && now != before);
        return true;
    }

    // ---------- The browser: history, alerts, frames and tabs ----------

    public void GoBack() => Driver.Navigate().Back();

    public void GoForward() => Driver.Navigate().Forward();

    public void Reload() => Driver.Navigate().Refresh();

    /// <summary>Accepts the alert. With text, types it into a prompt first.</summary>
    public void AcceptAlert(string? text = null)
    {
        var alert = WaitForAlert();
        if (text != null)
            alert.SendKeys(text);
        alert.Accept();
    }

    public void DismissAlert() => WaitForAlert().Dismiss();

    private IAlert WaitForAlert() => Wait.Until(d =>
    {
        try
        {
            return d.SwitchTo().Alert();
        }
        catch (NoAlertPresentException)
        {
            return null;
        }
    })!;

    /// <summary>The steps after this look inside the frame, until SwitchToPage.</summary>
    public void SwitchToFrame(By locator) => Driver.SwitchTo().Frame(Find(locator, Visibility.Any).Scope);

    public void SwitchToPage() => Driver.SwitchTo().DefaultContent();

    /// <summary>Waits for a second tab or window, and switches to the newest one.</summary>
    public void SwitchToNewTab()
    {
        var current = Driver.CurrentWindowHandle;
        _firstTab ??= current;
        Wait.Until(d => d.WindowHandles.Count > 1);
        Driver.SwitchTo().Window(Driver.WindowHandles.Last(h => h != current));
    }

    public void SwitchToFirstTab() => Driver.SwitchTo().Window(_firstTab ?? Driver.WindowHandles[0]);

    public void RunScript(string script) => ((IJavaScriptExecutor)Driver).ExecuteScript(script);

    /// <summary>Saves a screenshot of the page in screenshots/.</summary>
    public void Screenshot(string name)
    {
        System.IO.Directory.CreateDirectory("screenshots");
        var ext = System.IO.Path.GetExtension(name).ToLowerInvariant();
        var file = ext is ".png" or ".jpg" or ".jpeg" ? name : name + ".png";
        ((ITakesScreenshot)Driver).GetScreenshot().SaveAsFile(System.IO.Path.Combine("screenshots", file));
    }
}
`;

type Change = [from: string | RegExp, to: string];

/** Changes a file of the Selenium templates to Atata. Throws when a template no longer has the text. */
function changed(path: string, content: string, changes: Change[]): string {
  for (const [from, to] of changes) {
    const next = content.replace(from, () => to);
    if (next === content)
      throw new Error(`The template of ${path} changed: update atata.ts.`);
    content = next;
  }
  // The types of Selenium are only in the files that still use them.
  const body = content.replace(/^using .*$/gm, '');
  const names = [...content.matchAll(/^using ([\w.]+);$/gm)].map(m => m[1])
    .filter(name => name !== 'OpenQA.Selenium' || /\b(By|Keys|IJavaScriptExecutor|IWebDriver)\b/.test(body));
  return content.replace(/^(?:using [\w.]+;\n)+/, [...new Set(['Atata', ...names])].sort((a, b) => Number(b.startsWith('System')) - Number(a.startsWith('System')) || (a < b ? -1 : 1)).map(name => `using ${name};\n`).join(''));
}

/** The fields, set-up and tear-down of a test that opens a browser. With a saved login, the tear-down has one more check. */
const browserOf = (name: string): Change[] => [
  ['    private IWebDriver _driver = null!;\n', '    private WebDriverSession _browser = null!;\n'],
  [`    public void OpenBrowser() => _driver = DriverFactory.Create(${name});\n`, `    public void OpenBrowser() => _browser = AtataBrowser.Start(DriverFactory.Create(${name}));\n`],
  closeBrowser,
];

const closeBrowser: Change = [
  /    public void Quit\(\)\n    \{\n[\s\S]*?        _driver\.Dispose\(\);\n    \}\n/,
  `    public void CloseBrowser()
    {
        // There is no browser when the set-up did not work.
        Screenshots.SaveOnFailure(_browser?.Driver);
        _browser?.Context.Dispose();
    }
`,
];

/** A test that a test case becomes: opens its browser for Atata. */
export function atataTest(path: string, content: string): string {
  return changed(path, content, [...browserOf('browser'), ['new StepsPage(_driver)', 'new StepsPage(_browser)']]);
}

/** Turns the files of a Selenium C# project into the same project with Atata. */
export function applyAtata(config: ProjectConfig, files: PlannedFile[], stepsPage: string): void {
  if (!usesAtata(config))
    return;
  const samples = samplesOn(config);
  const change = (path: string, changes: Change[]) => {
    const target = files.find(f => f.path === path);
    if (target)
      target.content = changed(path, target.content, changes);
  };
  const replace = (path: string, content: string) => {
    const target = files.find(f => f.path === path);
    if (target)
      target.content = content;
  };

  files.push({ path: 'Support/AtataBrowser.cs', content: atataBrowser });
  replace('Pages/BasePage.cs', basePage);
  replace('Pages/LoginPage.cs', loginPage);
  replace('Pages/StepsPage.cs', stepsPage);

  // Page objects.
  change('Tests/LoginTests.cs', [
    ['    private IWebDriver _driver = null!;\n', '    private WebDriverSession _browser = null!;\n'],
    [`        _driver = DriverFactory.Create(browser);
        _loginPage = new LoginPage(_driver);
        _loginPage.Goto();
`, `        _browser = AtataBrowser.Start(DriverFactory.Create(browser));
        _loginPage = _browser.Go.To<LoginPage>();
`],
    closeBrowser,
    [`        _loginPage.Login("${demoUser}", "${demoPassword}");
        Assert.That(_loginPage.MessageIs("${successText}"), Is.True);
`, `        _loginPage.Login("${demoUser}", "${demoPassword}")
            .Message.Should.Contain("${successText}");
`],
    [`        _loginPage.Login("${demoUser}", "wrong-password");
        Assert.That(_loginPage.MessageIs("${errorText}"), Is.True);
`, `        _loginPage.Login("${demoUser}", "wrong-password")
            .Message.Should.Contain("${errorText}");
`],
  ]);

  // Data-driven.
  change('Tests/LoginDataTests.cs', [
    ...browserOf('browserName'),
    [`        var loginPage = new LoginPage(_driver);
        loginPage.Goto();
        loginPage.Login(row["username"], row["password"]);
        Assert.That(loginPage.MessageIs(row["expected"]), Is.True);
`, `        _browser.Go.To<LoginPage>()
            .Login(row["username"], row["password"])
            .Message.Should.Contain(row["expected"]);
`],
  ]);

  // Keyword-driven and BDD.
  for (const path of ['Keywords/Actions.cs', 'Steps/Actions.cs']) {
    change(path, [
      ['public class Actions(IWebDriver driver)', 'public class Actions(WebDriverSession browser)'],
      ['private readonly StepsPage _steps = new(driver);', 'private readonly StepsPage _steps = new(browser);'],
      ['driver.SwitchTo().ActiveElement()', 'browser.Driver.SwitchTo().ActiveElement()'],
      ['((IJavaScriptExecutor)driver).ExecuteScript(Alert, true, value)', '((IJavaScriptExecutor)browser.Driver).ExecuteScript(Alert, true, value)'],
      ['((IJavaScriptExecutor)driver).ExecuteScript(Alert, false, "")', '((IJavaScriptExecutor)browser.Driver).ExecuteScript(Alert, false, "")'],
      ['StepsPage waits for each element.', 'Atata waits for each element.'],
    ]);
  }
  change('Tests/KeywordTests.cs', [...browserOf('browserName'), ['new Actions(_driver)', 'new Actions(_browser)']]);
  change('Steps/World.cs', [['    public IWebDriver? Driver { get; set; }\n', '    public WebDriverSession? Browser { get; set; }\n']]);
  change('Steps/Hooks.cs', [
    ['world.Driver = DriverFactory.Create(BrowserName);', 'world.Browser = AtataBrowser.Start(DriverFactory.Create(BrowserName));'],
    ['new Actions(world.Driver)', 'new Actions(world.Browser)'],
    ['Screenshots.Save(world.Driver,', 'Screenshots.Save(world.Browser?.Driver,'],
    ['        world.Driver?.Quit();\n        world.Driver?.Dispose();\n', '        world.Browser?.Context.Dispose();\n'],
  ]);
  change('Steps/LoginSteps.cs', [
    ['        _loginPage = new LoginPage(world.Driver!);\n        _loginPage.Goto();\n', '        _loginPage = world.Browser!.Go.To<LoginPage>();\n'],
    ['Assert.That(_loginPage.MessageIs(message), Is.True);', '_loginPage.Message.Should.Contain(message);'],
    ['using NUnit.Framework;\n', ''],
  ]);

  // Hybrid.
  change('Tests/HybridTests.cs', [
    ...browserOf('browserName'),
    [/new KeywordPages\(.*\);/, 'new KeywordPages(_browser);'],
  ]);
  change('Keywords/BusinessKeywords.cs', samples ? [
    ['/// <summary>The page objects that keywords can use. Add a page here when you add one to Pages/.</summary>\npublic record KeywordPages(LoginPage LoginPage);', '/// <summary>The browser that keywords use: Go.To opens a page object, and Go.On continues with one.</summary>\npublic record KeywordPages(WebDriverSession Browser);'],
    ['pages.LoginPage.Goto();', 'pages.Browser.Go.To<LoginPage>();'],
    ['pages.LoginPage.Login(', 'pages.Browser.Go.On<LoginPage>().Login('],
    [/Assert\.That\(pages\.LoginPage\.MessageIs\(data\).+/, 'pages.Browser.Go.On<LoginPage>().Message.Should.Contain(data);'],
    ['using NUnit.Framework;\n', ''],
  ] : [
    ['/// <summary>What keywords can use. Add your page objects here.</summary>\npublic record KeywordPages(IWebDriver Driver);', '/// <summary>The browser that keywords use: Go.To opens a page object, and Go.On continues with one.</summary>\npublic record KeywordPages(WebDriverSession Browser);'],
    ['new HomePage(pages.Driver).Goto();', 'pages.Browser.Go.To<HomePage>();'],
  ]);
}
