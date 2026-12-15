import type { ProjectConfig } from '../types.ts';
import { helpers } from '../testcases.ts';
import { samplesOn } from './common.ts';
import { cucumberExpression, dataSamples, hybridSamples, keywordSamples, loginFeature, patternReadme, placeholders, sentenceMethods, sentences, type PatternPaths } from './patternShared.ts';
import type { LanguagePattern } from './patternsPython.ts';

const r = String.raw;

/** The folders of test data and tables, which the tests read from the build output. */
export const dotnetDataFolders = ['test-data', 'test-cases', 'object-repository'];

const dataReader = r`using System.Text;
using System.Text.Json;

namespace QaTests.Support;

/// <summary>Reads test data: JSON and CSV files, by default from test-data/ (copied to the build output).</summary>
public static class DataReader
{
    public static readonly string DataDir = Path.Combine(AppContext.BaseDirectory, "test-data");

    /// <summary>The rows of a JSON file: a list of objects with text values.</summary>
    public static List<Dictionary<string, string>> ReadJson(string file) => ReadJson<List<Dictionary<string, string>>>(file);

    public static T ReadJson<T>(string file) =>
        JsonSerializer.Deserialize<T>(File.ReadAllText(Path.Combine(DataDir, file))) ?? throw new InvalidDataException($"{file} is empty.");

    /// <summary>The rows of a CSV file. The first row has the column names.</summary>
    public static List<Dictionary<string, string>> ReadCsv(string file, string? dir = null)
    {
        var lines = ParseCsv(File.ReadAllText(Path.Combine(dir ?? DataDir, file), Encoding.UTF8));
        var rows = new List<Dictionary<string, string>>();
        if (lines.Count == 0)
            return rows;
        var columns = lines[0];
        foreach (var line in lines.Skip(1))
        {
            var row = new Dictionary<string, string>();
            for (var i = 0; i < columns.Count; i++)
                row[columns[i].Trim()] = i < line.Count ? line[i].Trim() : "";
            rows.Add(row);
        }
        return rows;
    }

    /// <summary>Reads CSV text: quoted cells, "" inside quotes, and line breaks inside quotes.</summary>
    public static List<List<string>> ParseCsv(string text)
    {
        var rows = new List<List<string>>();
        var row = new List<string>();
        var cell = new StringBuilder();
        var quoted = false;
        text = text.Replace("﻿", "");
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quoted)
            {
                if (c == '"' && i + 1 < text.Length && text[i + 1] == '"')
                {
                    cell.Append('"');
                    i++;
                }
                else if (c == '"')
                    quoted = false;
                else
                    cell.Append(c);
            }
            else if (c == '"')
                quoted = true;
            else if (c == ',')
            {
                row.Add(cell.ToString());
                cell.Clear();
            }
            else if (c == '\n' || c == '\r')
            {
                if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n')
                    i++;
                row.Add(cell.ToString());
                cell.Clear();
                if (row.Any(s => !string.IsNullOrWhiteSpace(s)))
                    rows.Add(row);
                row = [];
            }
            else
                cell.Append(c);
        }
        row.Add(cell.ToString());
        if (row.Any(s => !string.IsNullOrWhiteSpace(s)))
            rows.Add(row);
        return rows;
    }
}
`;

function playwrightActions(ns: string): string {
  return r`using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.Playwright;
using static Microsoft.Playwright.Assertions;

namespace QaTests.${ns};

/// <summary>
/// The keywords: what each step does. Each keyword gets the page, a target (such as
/// label:Username, role:button:Log in or a CSS selector) and a value. Add your own here.
/// </summary>
public static class Actions
{
    private static readonly Regex Target = new(@"^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$", RegexOptions.IgnoreCase);

    /// <summary>Finds an element by a target such as label:Username, role:button:Log in, testid:submit or a CSS selector.</summary>
    public static ILocator Locate(IPage page, string target)
    {
        var match = Target.Match(target.Trim());
        if (!match.Success)
            return page.Locator(target);
        var rest = match.Groups[2].Value.Trim();
        switch (match.Groups[1].Value.ToLowerInvariant())
        {
            case "label": return page.GetByLabel(rest);
            case "text": return page.GetByText(rest);
            case "placeholder": return page.GetByPlaceholder(rest);
            case "testid": return page.GetByTestId(rest);
            case "xpath": return page.Locator("xpath=" + rest);
            case "role":
            {
                var colon = rest.IndexOf(':');
                var role = Enum.Parse<AriaRole>((colon < 0 ? rest : rest[..colon]).Trim(), ignoreCase: true);
                var name = colon < 0 ? "" : rest[(colon + 1)..].Trim();
                return name.Length == 0 ? page.GetByRole(role) : page.GetByRole(role, new() { Name = name });
            }
            default: return page.Locator(rest);
        }
    }

    private static Regex Containing(string text) => new(Regex.Escape(text));

    private static float Number(string text) => float.Parse(text, CultureInfo.InvariantCulture);

    /// <summary>Playwright answers an alert with a handler set before the step that opens it.</summary>
    private static Task AnswerNextAlert(IPage page, bool accept, string text)
    {
        void Handle(object? sender, IDialog dialog)
        {
            page.Dialog -= Handle;
            _ = accept ? dialog.AcceptAsync(text.Length > 0 ? text : null) : dialog.DismissAsync();
        }
        page.Dialog += Handle;
        return Task.CompletedTask;
    }

    private static Task ScreenshotAsync(IPage page, string name) =>
        page.ScreenshotAsync(new() { Path = Path.Combine("screenshots", Regex.IsMatch(name, @"\.(png|jpe?g)$", RegexOptions.IgnoreCase) ? name : name + ".png") });

    public static async Task RunAsync(IPage page, string keyword, string target, string value)
    {
        Task step = keyword switch
        {
            "open" => page.GotoAsync(value),
            "type" => Locate(page, target).FillAsync(value),
            "click" => Locate(page, target).ClickAsync(),
            "select" => Locate(page, target).SelectOptionAsync(value),
            "check" => Locate(page, target).CheckAsync(),
            "press" => target.Length == 0 ? page.Keyboard.PressAsync(value) : Locate(page, target).PressAsync(value),
            "verifyText" => Expect(Locate(page, target)).ToHaveTextAsync(value),
            "verifyContains" => Expect(Locate(page, target)).ToContainTextAsync(value),
            "verifyVisible" => Expect(Locate(page, target)).ToBeVisibleAsync(),
            "verifyUrl" => Expect(page).ToHaveURLAsync(Containing(value)),
            // Waits up to the test's time limit, as a loading spinner can take longer than an assertion.
            "waitUntilGone" => Locate(page, target).WaitForAsync(new() { State = WaitForSelectorState.Hidden }),
            "waitForPageLoad" => page.WaitForLoadStateAsync(LoadState.Load),
            "doubleClick" => Locate(page, target).DblClickAsync(),
            "rightClick" => Locate(page, target).ClickAsync(new() { Button = MouseButton.Right }),
            "hover" => Locate(page, target).HoverAsync(),
            "clear" => Locate(page, target).ClearAsync(),
            "uncheck" => Locate(page, target).UncheckAsync(),
            "upload" => Locate(page, target).SetInputFilesAsync(value),
            "scrollTo" => Locate(page, target).ScrollIntoViewIfNeededAsync(),
            "verifyHidden" => Expect(Locate(page, target)).ToBeHiddenAsync(),
            "verifyValue" => Expect(Locate(page, target)).ToHaveValueAsync(value),
            "verifyTitle" => Expect(page).ToHaveTitleAsync(Containing(value)),
            "verifyCount" => Expect(Locate(page, target)).ToHaveCountAsync((int)Number(value)),
            "verifyEnabled" => Expect(Locate(page, target)).ToBeEnabledAsync(),
            "verifyDisabled" => Expect(Locate(page, target)).ToBeDisabledAsync(),
            "verifyChecked" => Expect(Locate(page, target)).ToBeCheckedAsync(),
            // The value is the element to drop on.
            "dragTo" => Locate(page, target).DragToAsync(Locate(page, value)),
            "waitUntilVisible" => Locate(page, target).WaitForAsync(new() { State = WaitForSelectorState.Visible }),
            "waitUntilClickable" => Expect(Locate(page, target)).ToBeEnabledAsync(new() { Timeout = 30_000 }),
            "waitForText" => Locate(page, target).Filter(new() { HasText = value }).First.WaitForAsync(),
            "waitForUrl" => page.WaitForURLAsync(url => url.Contains(value)),
            "waitForTitle" => Expect(page).ToHaveTitleAsync(Containing(value), new() { Timeout = 30_000 }),
            // A fixed pause in seconds. Prefer a wait for something on the page.
            "pause" => page.WaitForTimeoutAsync(Number(value) * 1000),
            "goBack" => page.GoBackAsync(),
            "goForward" => page.GoForwardAsync(),
            "reload" => page.ReloadAsync(),
            "acceptAlert" => AnswerNextAlert(page, true, value),
            "dismissAlert" => AnswerNextAlert(page, false, ""),
            "runScript" => page.EvaluateAsync(value),
            "screenshot" => ScreenshotAsync(page, value),
            _ => throw new ArgumentException($"Unknown keyword \"{keyword}\"."),
        };
        await step;
    }
}
`;
}

function seleniumActions(ns: string): string {
  return r`using System.Globalization;
using System.Text.RegularExpressions;
using NUnit.Framework;
using OpenQA.Selenium;
using QaTests.Pages;

namespace QaTests.${ns};

/// <summary>
/// The keywords: what each step does. Each keyword gets a target (such as label:Username,
/// role:button:Log in or a CSS selector) and a value. StepsPage waits for each element.
/// Add your own here.
/// </summary>
public class Actions(IWebDriver driver)
{
    private static readonly Regex Target = new(@"^(label|text|role|placeholder|testid|css|xpath):([\s\S]*)$", RegexOptions.IgnoreCase);
    private const string Field = "self::input or self::select or self::textarea";
    // Tables put the alert step before the step that opens the alert, so the page answers it.
    private const string Alert = "var accept = arguments[0], text = arguments[1];"
        + "window.alert = function () {};"
        + "window.confirm = function () { return accept; };"
        + "window.prompt = function () { return accept ? text : null; };";

    private readonly StepsPage _steps = new(driver);

    /// <summary>An XPath string, also for text with both kinds of quotes.</summary>
    private static string XPathText(string text)
    {
        if (!text.Contains('\''))
            return $"'{text}'";
        if (!text.Contains('"'))
            return $"\"{text}\"";
        return "concat('" + string.Join("', \"'\", '", text.Split('\'')) + "')";
    }

    /// <summary>
    /// A locator for a target such as label:Username, role:button:Log in, text:Welcome,
    /// placeholder:Search, testid:submit, xpath://h1 or a CSS selector. Selenium has no labels
    /// or roles, so they become XPath that finds the same elements.
    /// </summary>
    public static By Locator(string target)
    {
        var match = Target.Match(target.Trim());
        if (!match.Success)
            return By.CssSelector(target.Trim());
        var rest = match.Groups[2].Value.Trim();
        var v = XPathText(rest);
        switch (match.Groups[1].Value.ToLowerInvariant())
        {
            case "css": return By.CssSelector(rest);
            case "xpath": return By.XPath(rest);
            case "testid": return By.CssSelector($"[data-testid=\"{rest}\"]");
            case "placeholder": return By.CssSelector($"[placeholder=\"{rest}\"]");
            case "label":
                return By.XPath($"//*[{Field}][@id=//label[normalize-space()={v}]/@for or ancestor::label[normalize-space()={v}] or @aria-label={v}]");
            case "role":
            {
                var colon = rest.IndexOf(':');
                var role = (colon < 0 ? rest : rest[..colon]).Trim().ToLowerInvariant();
                var name = colon < 0 ? "" : rest[(colon + 1)..].Trim();
                if (role is "textbox" or "checkbox" or "combobox" && name.Length > 0)
                    return Locator("label:" + name);
                var path = role switch
                {
                    "button" => "//*[self::button or self::input[@type='submit' or @type='button' or @type='reset'] or @role='button']",
                    "link" => "//*[self::a[@href] or @role='link']",
                    "heading" => "//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or @role='heading']",
                    _ => $"//*[@role='{role}']",
                };
                if (name.Length > 0)
                {
                    var n = XPathText(name);
                    path += $"[normalize-space()={n} or @aria-label={n} or @value={n}]";
                }
                return By.XPath(path);
            }
            default:
                return By.XPath($"//body//*[not(self::script or self::style)][contains(normalize-space(.), {v})][not(.//*[contains(normalize-space(.), {v})])]");
        }
    }

    private static void Check(bool ok, string what) => Assert.That(ok, Is.True, what);

    private static double Number(string text) => double.Parse(text, CultureInfo.InvariantCulture);

    private void Press(string target, string key)
    {
        if (target.Length == 0)
            driver.SwitchTo().ActiveElement().SendKeys(typeof(Keys).GetField(key)?.GetValue(null) as string ?? key);
        else
            _steps.Press(Locator(target), key);
    }

    public void Run(string keyword, string target, string value)
    {
        switch (keyword)
        {
            case "open": _steps.OpenPath(value); break;
            case "type": _steps.Fill(Locator(target), value); break;
            case "click": _steps.ClickOn(Locator(target)); break;
            case "select": _steps.Select(Locator(target), value); break;
            case "check": _steps.Check(Locator(target)); break;
            case "press": Press(target, value); break;
            case "verifyText":
            case "verifyContains": Check(_steps.HasText(Locator(target), value), $"{target} does not show \"{value}\""); break;
            case "verifyVisible": Check(_steps.IsVisible(Locator(target)), $"{target} is not visible"); break;
            case "verifyUrl": Check(_steps.UrlContains(value), $"The URL does not contain \"{value}\""); break;
            case "waitUntilGone": _steps.WaitUntilGone(Locator(target)); break;
            case "waitForPageLoad": _steps.WaitForPageLoad(); break;
            case "doubleClick": _steps.DoubleClick(Locator(target)); break;
            case "rightClick": _steps.RightClick(Locator(target)); break;
            case "hover": _steps.Hover(Locator(target)); break;
            case "clear": _steps.Clear(Locator(target)); break;
            case "uncheck": _steps.Uncheck(Locator(target)); break;
            case "upload": _steps.Upload(Locator(target), value); break;
            case "scrollTo": _steps.ScrollTo(Locator(target)); break;
            case "verifyHidden": Check(_steps.IsHidden(Locator(target)), $"{target} is visible"); break;
            case "verifyValue": Check(_steps.HasValue(Locator(target), value), $"{target} does not have the value \"{value}\""); break;
            case "verifyTitle": Check(_steps.TitleContains(value), $"The title does not contain \"{value}\""); break;
            case "verifyCount": Check(_steps.CountIs(Locator(target), (int)Number(value)), $"{target} does not find {value} elements"); break;
            case "verifyEnabled": Check(_steps.IsEnabled(Locator(target)), $"{target} is not enabled"); break;
            case "verifyDisabled": Check(_steps.IsDisabled(Locator(target)), $"{target} is not disabled"); break;
            case "verifyChecked": Check(_steps.IsChecked(Locator(target)), $"{target} is not ticked"); break;
            // The value is the element to drop on.
            case "dragTo": _steps.DragTo(Locator(target), Locator(value)); break;
            case "waitUntilVisible": _steps.WaitUntilVisible(Locator(target)); break;
            case "waitUntilClickable": _steps.WaitUntilClickable(Locator(target)); break;
            case "waitForText": _steps.WaitUntilText(Locator(target), value); break;
            case "waitForUrl": _steps.WaitUntilUrl(value); break;
            case "waitForTitle": _steps.WaitUntilTitle(value); break;
            // A fixed pause in seconds. Prefer a wait for something on the page.
            case "pause": _steps.Pause(Number(value)); break;
            case "goBack": _steps.GoBack(); break;
            case "goForward": _steps.GoForward(); break;
            case "reload": _steps.Reload(); break;
            case "acceptAlert": ((IJavaScriptExecutor)driver).ExecuteScript(Alert, true, value); break;
            case "dismissAlert": ((IJavaScriptExecutor)driver).ExecuteScript(Alert, false, ""); break;
            case "runScript": _steps.RunScript(value); break;
            case "screenshot": _steps.Screenshot(value); break;
            default: throw new ArgumentException($"Unknown keyword \"{keyword}\".");
        }
    }
}
`;
}

/** Fields, set-up and tear-down of a test fixture that opens a browser for each test. */
function fixture(playwright: boolean): string {
  return playwright ? `    private IBrowser _browser = null!;
    private IBrowserContext _context = null!;
    private IPage _page = null!;

    [SetUp]
    public async Task OpenBrowserAsync()
    {
        _browser = await BrowserFactory.LaunchAsync(PlaywrightSetup.Playwright, browserName);
        _context = await _browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl });
        _page = await _context.NewPageAsync();
    }

    [TearDown]
    public async Task CloseAsync()
    {
        await Screenshots.SaveOnFailureAsync(_context);
        await _context.CloseAsync();
        await _browser.CloseAsync();
    }
` : `    private IWebDriver _driver = null!;

    [SetUp]
    public void OpenBrowser() => _driver = DriverFactory.Create(browserName);

    [TearDown]
    public void Quit()
    {
        Screenshots.SaveOnFailure(_driver);
        _driver.Quit();
        _driver.Dispose();
    }
`;
}

function usings(playwright: boolean, more: string[] = []): string {
  return [...new Set([playwright ? 'Microsoft.Playwright' : 'OpenQA.Selenium', 'NUnit.Framework', 'QaTests.Support', ...more])].sort()
    .map(u => `using ${u};`).join('\n');
}

function dataTest(playwright: boolean): string {
  return `${usings(playwright, ['QaTests.Pages'])}${playwright ? '\nusing static Microsoft.Playwright.Assertions;' : ''}

namespace QaTests.Tests;

/// <summary>One test for each row of test data, in each browser. Add a row to add a test.</summary>
[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class LoginDataTests(string browserName)
{
${fixture(playwright)}
    public static IEnumerable<TestCaseData> Rows =>
        DataReader.ReadJson("login.json").Select(row => new TestCaseData(row).SetArgDisplayNames("JSON: " + row["case"]))
            .Concat(DataReader.ReadCsv("login.csv").Select(row => new TestCaseData(row).SetArgDisplayNames("CSV: " + row["case"])));

    [TestCaseSource(nameof(Rows))]
    public ${playwright ? 'async Task' : 'void'} LogsIn(Dictionary<string, string> row)
    {
        var loginPage = new LoginPage(${playwright ? '_page' : '_driver'});
        ${playwright ? `await loginPage.GotoAsync();
        await loginPage.LoginAsync(row["username"], row["password"]);
        await Expect(loginPage.Message).ToHaveTextAsync(row["expected"]);` : `loginPage.Goto();
        loginPage.Login(row["username"], row["password"]);
        Assert.That(loginPage.MessageIs(row["expected"]), Is.True);`}
    }
}
`;
}

function keywordFiles(playwright: boolean): Record<string, string> {
  return {
    'Keywords/Actions.cs': playwright ? playwrightActions('Keywords') : seleniumActions('Keywords'),
    'Keywords/ObjectRepository.cs': r`using System.Text.Json;

namespace QaTests.Keywords;

/// <summary>The elements of the tables, by name, from all JSON files in object-repository/.</summary>
public static class ObjectRepository
{
    private static readonly Dictionary<string, Dictionary<string, string>> Elements = Load();

    private static Dictionary<string, Dictionary<string, string>> Load()
    {
        var elements = new Dictionary<string, Dictionary<string, string>>();
        var dir = Path.Combine(AppContext.BaseDirectory, "object-repository");
        foreach (var file in Directory.GetFiles(dir, "*.json", SearchOption.AllDirectories).Order())
        {
            foreach (var (name, element) in JsonSerializer.Deserialize<Dictionary<string, Dictionary<string, string>>>(File.ReadAllText(file)) ?? [])
                elements[name] = element;
        }
        return elements;
    }

    /// <summary>
    /// The target of an element, such as label:Username. Each element has one of: label, role
    /// (with an optional name), testId, text or css (css that starts with xpath= is an XPath).
    /// </summary>
    public static string TargetOf(string name)
    {
        if (string.IsNullOrEmpty(name))
            return "";
        if (!Elements.TryGetValue(name, out var element))
            throw new ArgumentException($"\"{name}\" is not in object-repository/.");
        string Get(string key) => element.TryGetValue(key, out var value) ? value : "";
        if (Get("label").Length > 0)
            return "label:" + Get("label");
        if (Get("role").Length > 0)
            return Get("name").Length > 0 ? $"role:{Get("role")}:{Get("name")}" : $"role:{Get("role")}";
        if (Get("testId").Length > 0)
            return "testid:" + Get("testId");
        if (Get("text").Length > 0)
            return "text:" + Get("text");
        var css = Get("css");
        if (css.StartsWith("xpath="))
            return "xpath:" + css["xpath=".Length..];
        if (css.Length > 0)
            return "css:" + css;
        throw new ArgumentException($"\"{name}\" in object-repository/ needs one of: label, role, testId, text, css.");
    }
}
`,
    'Keywords/TestCases.cs': r`using System.Text.RegularExpressions;
using QaTests.Support;

namespace QaTests.Keywords;

/// <summary>A test case: its name, from the file name, and its steps.</summary>
public record TableTestCase(string Name, List<Dictionary<string, string>> Steps)
{
    /// <summary>The suites it is in, such as smoke.</summary>
    public List<string> Tags { get; init; } = [];

    public bool HasNotes => Steps.Any(step => step.GetValueOrDefault("keyword") == "note");

    public override string ToString() => Name;
}

/// <summary>Reads test-cases/ and its folders (copied to the build output): each CSV file is one test case, and each row one step.</summary>
public static class TestCases
{
    private static readonly string Dir = Path.Combine(AppContext.BaseDirectory, "test-cases");

    public static List<TableTestCase> Load()
    {
        if (!Directory.Exists(Dir))
            return [];
        return Directory.GetFiles(Dir, "*.csv", SearchOption.AllDirectories).Order().Select(file =>
        {
            var name = Path.GetRelativePath(Dir, file).Replace('\\', '/');
            var rows = DataReader.ReadCsv(name, Dir).Where(row => row.GetValueOrDefault("keyword", "").Length > 0).ToList();
            // The suites it is in, such as smoke, are in a row with the keyword tags.
            var tags = rows.Where(row => row["keyword"] == "tags")
                .SelectMany(row => Regex.Split(row.GetValueOrDefault("value", ""), @"[\s,;]+")).Select(tag => tag.TrimStart('@')).Where(tag => tag.Length > 0).ToList();
            return new TableTestCase(Regex.Replace(name[..^".csv".Length], "[_-]+", " "), rows.Where(row => row["keyword"] != "tags").ToList()) { Tags = tags };
        }).ToList();
    }
}
`,
    'Tests/KeywordTests.cs': `${usings(playwright, ['QaTests.Keywords'])}

namespace QaTests.Tests;

/// <summary>Each CSV file in test-cases/ becomes one test, and each row one step.</summary>
[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class KeywordTests(string browserName)
{
${fixture(playwright)}
    public static IEnumerable<TestCaseData> Cases
    {
        get
        {
            var cases = TestCases.Load();
            if (cases.Count == 0)
                yield return new TestCaseData(new TableTestCase("no test cases", [])).Ignore("There are no test cases in test-cases/ yet.");
            foreach (var testCase in cases)
            {
                var data = new TestCaseData(testCase).SetArgDisplayNames(testCase.Name);
                foreach (var tag in testCase.Tags)
                    data.SetCategory(tag);
                yield return data;
            }
        }
    }

    [TestCaseSource(nameof(Cases))]
    public ${playwright ? 'async Task' : 'void'} Runs(TableTestCase testCase)
    {
        if (testCase.HasNotes)
            Assert.Ignore("This test case has notes that still need a keyword.");${playwright ? '' : '\n        var actions = new Actions(_driver);'}
        foreach (var step in testCase.Steps)
        {
            var keyword = step["keyword"];
            var value = step.GetValueOrDefault("value", "");
            // dragTo drops on another element of the object repository.
            if (keyword == "dragTo")
                value = ObjectRepository.TargetOf(value);
            ${playwright ? 'await Actions.RunAsync(_page, keyword' : 'actions.Run(keyword'}, ObjectRepository.TargetOf(step.GetValueOrDefault("target", "")), value);
        }
    }
}
`,
    ...(playwright ? {} : { 'Pages/StepsPage.cs': helpers.seleniumCsharp }),
  };
}

function hybridFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const keywords = samples
    ? `${playwright ? 'using NUnit.Framework;\nusing QaTests.Pages;\nusing QaTests.Support;\nusing static Microsoft.Playwright.Assertions;' : 'using NUnit.Framework;\nusing QaTests.Pages;\nusing QaTests.Support;'}

namespace QaTests.Keywords;

/// <summary>The page objects that keywords can use. Add a page here when you add one to Pages/.</summary>
public record KeywordPages(LoginPage LoginPage);

/// <summary>Business keywords: each one is a step that a user takes, built on page objects.</summary>
public static class BusinessKeywords
{
    private static readonly Dictionary<string, Dictionary<string, string>> Users =
        DataReader.ReadJson<Dictionary<string, Dictionary<string, string>>>("users.json");

    /// <summary>Runs a keyword with the data column of its row.</summary>
    public static ${playwright ? 'async Task RunAsync' : 'void Run'}(KeywordPages pages, string keyword, string data)
    {
        switch (keyword)
        {
            case "openLoginPage":
                ${playwright ? 'await pages.LoginPage.GotoAsync();' : 'pages.LoginPage.Goto();'}
                break;
            case "loginAs":
                if (!Users.TryGetValue(data, out var user))
                    throw new ArgumentException($"No user \\"{data}\\" in test-data/users.json.");
                ${playwright ? 'await pages.LoginPage.LoginAsync(user["username"], user["password"]);' : 'pages.LoginPage.Login(user["username"], user["password"]);'}
                break;
            case "verifyMessage":
                ${playwright ? 'await Expect(pages.LoginPage.Message).ToHaveTextAsync(data);' : 'Assert.That(pages.LoginPage.MessageIs(data), Is.True, $"The message is not \\"{data}\\"");'}
                break;
            default:
                throw new ArgumentException($"Unknown keyword \\"{keyword}\\".");
        }
    }
}
`
    : `using ${playwright ? 'Microsoft.Playwright' : 'OpenQA.Selenium'};

namespace QaTests.Keywords;

/// <summary>What keywords can use. Add your page objects here.</summary>
public record KeywordPages(${playwright ? 'IPage Page' : 'IWebDriver Driver'});

/// <summary>
/// Business keywords: each one is a step that a user takes, built on page objects. For example:
///   case "openHomePage": ${playwright ? 'await new HomePage(pages.Page).GotoAsync();' : 'new HomePage(pages.Driver).Goto();'} break;
/// </summary>
public static class BusinessKeywords
{
    /// <summary>Runs a keyword with the data column of its row.</summary>
    public static ${playwright ? 'Task RunAsync' : 'void Run'}(KeywordPages pages, string keyword, string data)
    {
        switch (keyword)
        {
            default:
                throw new ArgumentException($"Unknown keyword \\"{keyword}\\".");
        }
    }
}
`;
  const pages = samples
    ? `new KeywordPages(new LoginPage(${playwright ? '_page' : '_driver'}))`
    : `new KeywordPages(${playwright ? '_page' : '_driver'})`;
  return {
    'Keywords/BusinessKeywords.cs': keywords,
    'Tests/HybridTests.cs': `${usings(playwright, ['QaTests.Keywords', ...(samples ? ['QaTests.Pages'] : [])])}

namespace QaTests.Tests;

/// <summary>
/// Every CSV file in test-cases/ (copied to the build output) has the columns testCase, keyword
/// and data. Rows with the same testCase name make one test.
/// </summary>
[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class HybridTests(string browserName)
{
${fixture(playwright)}
    public static IEnumerable<TestCaseData> Cases
    {
        get
        {
            var dir = Path.Combine(AppContext.BaseDirectory, "test-cases");
            var cases = new Dictionary<string, List<Dictionary<string, string>>>();
            if (Directory.Exists(dir))
            {
                foreach (var file in Directory.GetFiles(dir, "*.csv").Order())
                {
                    foreach (var row in DataReader.ReadCsv(Path.GetFileName(file), dir))
                    {
                        if (!cases.TryGetValue(row["testCase"], out var steps))
                            cases[row["testCase"]] = steps = [];
                        steps.Add(row);
                    }
                }
            }
            if (cases.Count == 0)
                yield return new TestCaseData(new List<Dictionary<string, string>>()).Ignore("There are no test cases in test-cases/ yet.");
            foreach (var (name, steps) in cases)
                yield return new TestCaseData(steps).SetArgDisplayNames(name);
        }
    }

    [TestCaseSource(nameof(Cases))]
    public ${playwright ? 'async Task' : 'void'} Runs(List<Dictionary<string, string>> steps)
    {
        var pages = ${pages};
        foreach (var step in steps)
            ${playwright ? 'await BusinessKeywords.RunAsync' : 'BusinessKeywords.Run'}(pages, step["keyword"], step.GetValueOrDefault("data", ""));
    }
}
`,
  };
}

function bddFiles(playwright: boolean, samples: boolean): Record<string, string> {
  const names = sentenceMethods();
  const steps = sentences.map(s => {
    const ps = placeholders(s);
    const params = ps.map(p => p === 'n' ? 'int number' : p === 'f' ? 'double seconds' : `string ${p === 't' ? 'target' : 'value'}`);
    const target = s.target !== undefined ? JSON.stringify(s.target) : ps.includes('t') ? 'target' : '""';
    const value = ps.includes('v') ? 'value' : ps.includes('n') ? 'number.ToString(CultureInfo.InvariantCulture)' : ps.includes('f') ? 'seconds.ToString(CultureInfo.InvariantCulture)' : '""';
    const method = names.get(s)!;
    const name = method[0].toUpperCase() + method.slice(1);
    return `    [StepDefinition(${JSON.stringify(cucumberExpression(s))})]
    public ${playwright ? `Task ${name}Async` : `void ${name}`}(${params.join(', ')}) =>
        ${playwright ? 'Actions.RunAsync(world.Page, ' : 'world.Actions.Run('}"${s.keyword}", ${target}, ${value});`;
  }).join('\n\n');
  const files: Record<string, string> = {
    'Steps/Actions.cs': playwright ? playwrightActions('Steps') : seleniumActions('Steps'),
    'Steps/World.cs': playwright ? `using Microsoft.Playwright;

namespace QaTests.Steps;

/// <summary>The browser of a scenario. Reqnroll makes one for each scenario and gives it to the step classes.</summary>
public class World
{
    public IBrowser? Browser { get; set; }
    public IBrowserContext? Context { get; set; }
    public IPage Page { get; set; } = null!;
}
` : `using OpenQA.Selenium;

namespace QaTests.Steps;

/// <summary>The browser of a scenario. Reqnroll makes one for each scenario and gives it to the step classes.</summary>
public class World
{
    public IWebDriver? Driver { get; set; }
    public Actions Actions { get; set; } = null!;
}
`,
    'Steps/Hooks.cs': `using QaTests.Support;
using Reqnroll;
using Reqnroll.UnitTestProvider;

namespace QaTests.Steps;

/// <summary>Opens a browser before each scenario and closes it after.</summary>
[Binding]
public class Hooks(World world, ScenarioContext scenario, IUnitTestRuntimeProvider runtime)
{
    /// <summary>The browser: the BROWSER environment variable, or the first of Settings.Browsers.</summary>
    private static string BrowserName =>
        Environment.GetEnvironmentVariable("BROWSER") is { Length: > 0 } name ? name : Settings.Browsers[0];

    /// <summary>Scenarios tagged @fixme have notes instead of some steps, so they are skipped.</summary>
    [BeforeScenario("fixme", Order = 0)]
    public void SkipNotes() => runtime.TestIgnore("Some steps are notes that still need a step definition.");

    [BeforeScenario(Order = 1)]
    public ${playwright ? `async Task OpenBrowserAsync()
    {
        world.Browser = await BrowserFactory.LaunchAsync(PlaywrightSetup.Playwright, BrowserName);
        world.Context = await world.Browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl });
        world.Page = await world.Context.NewPageAsync();
    }` : `void OpenBrowser()
    {
        world.Driver = DriverFactory.Create(BrowserName);
        world.Actions = new Actions(world.Driver);
    }`}

    [AfterScenario]
    public ${playwright ? `async Task CloseAsync()
    {
        if (scenario.TestError is not null)
            await Screenshots.SaveAsync(world.Context, scenario.ScenarioInfo.Title);
        if (world.Context is not null)
            await world.Context.CloseAsync();
        if (world.Browser is not null)
            await world.Browser.CloseAsync();
    }` : `void Quit()
    {
        if (scenario.TestError is not null)
            Screenshots.Save(world.Driver, scenario.ScenarioInfo.Title);
        world.Driver?.Quit();
        world.Driver?.Dispose();
    }`}
}
`,
    'Steps/CommonSteps.cs': `using System.Globalization;
using Reqnroll;

namespace QaTests.Steps;

/// <summary>
/// Steps for the feature files. A target is text such as label:Username, role:button:Log in,
/// text:Welcome, placeholder:Search, testid:submit, xpath://h1 or a CSS selector.
/// Each step works after Given, When, Then and And.
/// </summary>
[Binding]
public class CommonSteps(World world)
{
${steps}
}
`,
    'features/.gitkeep': '',
  };
  if (!playwright)
    files['Pages/StepsPage.cs'] = helpers.seleniumCsharp;
  if (samples) {
    delete files['features/.gitkeep'];
    files['features/login.feature'] = loginFeature();
    files['Steps/LoginSteps.cs'] = `${playwright ? 'using QaTests.Pages;\nusing Reqnroll;\nusing static Microsoft.Playwright.Assertions;' : 'using NUnit.Framework;\nusing QaTests.Pages;\nusing Reqnroll;'}

namespace QaTests.Steps;

/// <summary>The steps of features/login.feature. They use the page objects.</summary>
[Binding]
public class LoginSteps(World world)
{
    private LoginPage _loginPage = null!;

    [Given("I am on the login page")]
    public ${playwright ? `async Task IAmOnTheLoginPageAsync()
    {
        _loginPage = new LoginPage(world.Page);
        await _loginPage.GotoAsync();
    }` : `void IAmOnTheLoginPage()
    {
        _loginPage = new LoginPage(world.Driver!);
        _loginPage.Goto();
    }`}

    [When("I log in as {string} with password {string}")]
    public ${playwright ? 'Task ILogInAsync(string username, string password) => _loginPage.LoginAsync(username, password);' : 'void ILogIn(string username, string password) => _loginPage.Login(username, password);'}

    [Then("I see the message {string}")]
    public ${playwright ? 'Task ISeeTheMessageAsync(string message) => Expect(_loginPage.Message).ToHaveTextAsync(message);' : 'void ISeeTheMessage(string message) => Assert.That(_loginPage.MessageIs(message), Is.True);'}
}
`;
  }
  return files;
}

/** The files of the pattern, except page objects, Settings and the factories, which every pattern has. */
export function dotnetPattern(config: ProjectConfig): LanguagePattern {
  const playwright = config.framework === 'playwright';
  const samples = samplesOn(config);
  const paths: PatternPaths = {
    pages: 'Pages/', tests: 'Tests/', dataReader: 'Support/DataReader.cs', keywords: 'Keywords/Actions.cs',
    businessKeywords: 'Keywords/BusinessKeywords.cs', steps: 'Steps/', features: 'features/',
    run: 'dotnet test (in the first browser of Settings.Browsers; set BROWSER to choose another)',
  };
  let files: Record<string, string> = {};
  switch (config.pattern) {
    case 'data-driven':
      files = { 'Support/DataReader.cs': dataReader, ...dataSamples(), 'Tests/LoginDataTests.cs': dataTest(playwright) };
      break;
    case 'keyword-driven':
      files = {
        'Support/DataReader.cs': dataReader,
        ...keywordFiles(playwright),
        ...(samples ? keywordSamples() : { 'object-repository/locators.json': '{}\n', 'test-cases/.gitkeep': '' }),
      };
      break;
    case 'hybrid':
      files = {
        'Support/DataReader.cs': dataReader,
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
