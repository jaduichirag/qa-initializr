import type { Combo, PlannedFile, ProjectConfig } from '../types.ts';
import { dotnetScreenshots } from './failureScreenshots.ts';
import { dotnetDataFolders, dotnetPattern } from './patternsDotnet.ts';
import { azurePipeline, baseUrlNote, fileCollector, layoutFromFiles, samplesOn, yourAppUrl, demoLoginPage, demoPassword, demoUser, envExample, errorText, githubWorkflow, has, projectReadme, successText } from './common.ts';
import { applyOptions } from './options.ts';
import { applyPipelines } from './pipelines.ts';
import { applyAtata, usesAtata } from './atata.ts';
import { helpers } from '../testcases.ts';

export const targetFramework = 'net10.0';

function csproj(config: ProjectConfig, folders: string[]): string {
  const references = Object.keys(config.packages).sort()
      .map(name => `    <PackageReference Include="${name}" Version="${config.packages[name]}" />`).join('\n');
  return `<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <TargetFramework>${targetFramework}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <IsPackable>false</IsPackable>
    <IsTestProject>true</IsTestProject>
    <RootNamespace>QaTests</RootNamespace>
  </PropertyGroup>

  <ItemGroup>
${references}
  </ItemGroup>

${samplesOn(config) ? `  <ItemGroup>
    <!-- The sample tests open this demo page from the build output. -->
    <None Include="demo-site/**" CopyToOutputDirectory="PreserveNewest" />
  </ItemGroup>
` : ''}${folders.length ? `  <ItemGroup>
    <!-- The tests read these files from the build output. -->
${folders.map(f => `    <None Include="${f}/**" CopyToOutputDirectory="PreserveNewest" />`).join('\n')}
  </ItemGroup>

` : ''}</Project>
`;
}

function settings(config: ProjectConfig): string {
  const dotenv = has(config, 'dotenv');
  const headlessDefault = config.framework === 'playwright' ? 'true' : 'Get("CI") is not null';
  return `namespace QaTests.Support;

/// <summary>Settings for the tests, from environment variables${dotenv ? ' or a .env file' : ''}.</summary>
public static class Settings
{
    /// <summary>Each test runs once in each of these browsers.</summary>
    public static readonly string[] Browsers = [${config.browsers.map(b => `"${b}"`).join(', ')}];
${dotenv ? `
    static Settings()
    {
        // Looks for .env in the current folder and its parents. Real environment variables win.
        DotNetEnv.Env.NoClobber().TraversePath().Load();
    }
` : ''}
    private static string? Get(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

${samplesOn(config) ? `    /// <summary>The app under test. Set BASE_URL to test your own app; without it, the demo page opens.</summary>
    public static string BaseUrl =>
        Get("BASE_URL") ?? new Uri(Path.Combine(AppContext.BaseDirectory, "demo-site") + Path.DirectorySeparatorChar).AbsoluteUri;` : `    /// <summary>The app under test. Set BASE_URL to the address of your app.</summary>
    public static string BaseUrl => Get("BASE_URL") ?? "${yourAppUrl}";`}

    /// <summary>${config.framework === 'playwright' ? 'Set HEADLESS=false to watch the browser.' : 'The browser is hidden in CI. Set HEADLESS=true or false to choose.'}</summary>
    public static bool Headless => Get("HEADLESS") is { } value ? bool.Parse(value) : ${headlessDefault};
}
`;
}

// ---------- Playwright ----------

const playwrightSetup = `using NUnit.Framework;

namespace QaTests;

/// <summary>Runs once before all tests: installs the browsers and starts Playwright.</summary>
[SetUpFixture]
public class PlaywrightSetup
{
    public static Microsoft.Playwright.IPlaywright Playwright { get; private set; } = null!;

    [OneTimeSetUp]
    public async Task StartAsync()
    {
        // Downloads the browsers the first time. Later runs find them and finish quickly.
        var exitCode = Microsoft.Playwright.Program.Main(["install", .. Support.Settings.Browsers]);
        if (exitCode != 0)
            throw new InvalidOperationException($"Playwright could not install the browsers (exit code {exitCode}).");
        Playwright = await Microsoft.Playwright.Playwright.CreateAsync();
    }

    [OneTimeTearDown]
    public void Stop() => Playwright?.Dispose();
}
`;

const playwrightBrowserFactory = `using Microsoft.Playwright;

namespace QaTests.Support;

public static class BrowserFactory
{
    public static Task<IBrowser> LaunchAsync(IPlaywright playwright, string name)
    {
        var type = name switch
        {
            "chromium" => playwright.Chromium,
            "firefox" => playwright.Firefox,
            "webkit" => playwright.Webkit,
            _ => throw new ArgumentException($"Unknown browser: {name}"),
        };
        return type.LaunchAsync(new() { Headless = Settings.Headless });
    }
}
`;

const playwrightBasePage = `using Microsoft.Playwright;

namespace QaTests.Pages;

/// <summary>Code that every page object shares.</summary>
public abstract class BasePage(IPage page)
{
    protected IPage Page { get; } = page;

    /// <summary>Opens a path relative to the base URL of the browser context.</summary>
    protected Task OpenAsync(string path) => Page.GotoAsync(path);
}
`;

const playwrightLoginPage = `using Microsoft.Playwright;

namespace QaTests.Pages;

public class LoginPage(IPage page) : BasePage(page)
{
    public ILocator Username => Page.GetByLabel("Username");
    public ILocator Password => Page.GetByLabel("Password");
    public ILocator Submit => Page.GetByRole(AriaRole.Button, new() { Name = "Log in" });
    public ILocator Message => Page.GetByRole(AriaRole.Status);

    public Task GotoAsync() => OpenAsync("login.html");

    public async Task LoginAsync(string username, string password)
    {
        await Username.FillAsync(username);
        await Password.FillAsync(password);
        await Submit.ClickAsync();
    }
}
`;

const playwrightTests = `using Microsoft.Playwright;
using NUnit.Framework;
using QaTests.Pages;
using QaTests.Support;
using static Microsoft.Playwright.Assertions;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class LoginTests(string browserName)
{
    private IBrowser _browser = null!;
    private IBrowserContext _context = null!;
    private LoginPage _loginPage = null!;

    [SetUp]
    public async Task OpenLoginPageAsync()
    {
        _browser = await BrowserFactory.LaunchAsync(PlaywrightSetup.Playwright, browserName);
        _context = await _browser.NewContextAsync(new() { BaseURL = Settings.BaseUrl });
        _loginPage = new LoginPage(await _context.NewPageAsync());
        await _loginPage.GotoAsync();
    }

    [TearDown]
    public async Task CloseAsync()
    {
        await Screenshots.SaveOnFailureAsync(_context);
        await _context.CloseAsync();
        await _browser.CloseAsync();
    }

    [Test]
    public async Task LogsInWithTheRightPassword()
    {
        await _loginPage.LoginAsync("${demoUser}", "${demoPassword}");
        await Expect(_loginPage.Message).ToHaveTextAsync("${successText}");
    }

    [Test]
    public async Task ShowsAnErrorForAWrongPassword()
    {
        await _loginPage.LoginAsync("${demoUser}", "wrong-password");
        await Expect(_loginPage.Message).ToHaveTextAsync("${errorText}");
    }
}
`;

// ---------- Selenium ----------

const seleniumDriverFactory = `using OpenQA.Selenium;
using OpenQA.Selenium.Chrome;
using OpenQA.Selenium.Edge;
using OpenQA.Selenium.Firefox;

namespace QaTests.Support;

/// <summary>Creates browsers. Selenium Manager downloads the right driver, so no driver setup is needed.</summary>
public static class DriverFactory
{
    public static IWebDriver Create(string browser)
    {
        var headless = Settings.Headless;
        switch (browser)
        {
            case "chrome":
            {
                var options = new ChromeOptions();
                if (headless)
                    options.AddArgument("--headless=new");
                return new ChromeDriver(options);
            }
            case "firefox":
            {
                var options = new FirefoxOptions();
                if (headless)
                    options.AddArgument("-headless");
                return new FirefoxDriver(options);
            }
            case "edge":
            {
                var options = new EdgeOptions();
                if (headless)
                    options.AddArgument("--headless=new");
                return new EdgeDriver(options);
            }
            default:
                throw new ArgumentException($"Unknown browser: {browser}");
        }
    }
}
`;

const seleniumBasePage = `using OpenQA.Selenium;
using OpenQA.Selenium.Support.UI;
using QaTests.Support;

namespace QaTests.Pages;

/// <summary>Code that every page object shares.</summary>
public abstract class BasePage
{
    protected IWebDriver Driver { get; }
    protected WebDriverWait Wait { get; }

    protected BasePage(IWebDriver driver)
    {
        Driver = driver;
        Wait = new WebDriverWait(driver, TimeSpan.FromSeconds(10));
        Wait.IgnoreExceptionTypes(typeof(NoSuchElementException), typeof(StaleElementReferenceException));
    }

    /// <summary>Opens a path relative to the base URL.</summary>
    protected void Open(string path) => Driver.Navigate().GoToUrl(new Uri(new Uri(Settings.BaseUrl), path).AbsoluteUri);

    protected IWebElement Find(By locator) => Wait.Until(d =>
    {
        var element = d.FindElement(locator);
        return element.Displayed ? element : null;
    })!;

    protected void Type(By locator, string text)
    {
        var element = Find(locator);
        element.Clear();
        element.SendKeys(text);
    }

    protected void Click(By locator) => Find(locator).Click();

    protected bool WaitForText(By locator, string text) => Wait.Until(d => d.FindElement(locator).Text.Contains(text));
}
`;

const seleniumLoginPage = `using OpenQA.Selenium;

namespace QaTests.Pages;

public class LoginPage(IWebDriver driver) : BasePage(driver)
{
    private static readonly By Username = By.Id("username");
    private static readonly By Password = By.Id("password");
    private static readonly By Submit = By.CssSelector("button[type=submit]");
    private static readonly By Message = By.Id("message");

    public void Goto() => Open("login.html");

    public void Login(string username, string password)
    {
        Type(Username, username);
        Type(Password, password);
        Click(Submit);
    }

    public bool MessageIs(string text) => WaitForText(Message, text);
}
`;

const seleniumTests = `using NUnit.Framework;
using OpenQA.Selenium;
using QaTests.Pages;
using QaTests.Support;

namespace QaTests.Tests;

[TestFixtureSource(typeof(Settings), nameof(Settings.Browsers))]
public class LoginTests(string browser)
{
    private IWebDriver _driver = null!;
    private LoginPage _loginPage = null!;

    [SetUp]
    public void OpenLoginPage()
    {
        _driver = DriverFactory.Create(browser);
        _loginPage = new LoginPage(_driver);
        _loginPage.Goto();
    }

    [TearDown]
    public void Quit()
    {
        Screenshots.SaveOnFailure(_driver);
        _driver.Quit();
        _driver.Dispose();
    }

    [Test]
    public void LogsInWithTheRightPassword()
    {
        _loginPage.Login("${demoUser}", "${demoPassword}");
        Assert.That(_loginPage.MessageIs("${successText}"), Is.True);
    }

    [Test]
    public void ShowsAnErrorForAWrongPassword()
    {
        _loginPage.Login("${demoUser}", "wrong-password");
        Assert.That(_loginPage.MessageIs("${errorText}"), Is.True);
    }
}
`;

export function dotnetFiles(config: ProjectConfig, combo: Combo): PlannedFile[] {
  const playwright = config.framework === 'playwright';
  const { files, add, finish } = fileCollector(config);
  const pattern = dotnetPattern(config);
  const folders = dotnetDataFolders.filter(folder => Object.keys(pattern.files).some(path => path.startsWith(folder + '/')));
  add(`${config.projectName}.csproj`, csproj(config, folders));
  add('Support/Settings.cs', settings(config));
  add('Support/Screenshots.cs', dotnetScreenshots(playwright));
  if (playwright) {
    add('PlaywrightSetup.cs', playwrightSetup);
    add('Support/BrowserFactory.cs', playwrightBrowserFactory);
    add('Pages/BasePage.cs', playwrightBasePage);
    add('Pages/LoginPage.cs', playwrightLoginPage);
    if (config.pattern === 'pom')
      add('Tests/LoginTests.cs', playwrightTests);
  } else {
    add('Support/DriverFactory.cs', seleniumDriverFactory);
    add('Pages/BasePage.cs', seleniumBasePage);
    add('Pages/LoginPage.cs', seleniumLoginPage);
    if (config.pattern === 'pom')
      add('Tests/LoginTests.cs', seleniumTests);
  }
  for (const [path, content] of Object.entries(pattern.files))
    add(path, content);
  if (has(config, 'parallel')) {
    add('Support/Parallel.cs', `using NUnit.Framework;

// Run the fixtures (one for each browser) at the same time.
[assembly: Parallelizable(ParallelScope.Fixtures)]
`);
  }
  add('demo-site/login.html', demoLoginPage());
  if (has(config, 'dotenv'))
    add('.env.example', envExample(config));
  add('.gitignore', `bin/
obj/
TestResults/
test-results/
.vs/
.env
`);
  if (has(config, 'github-actions')) {
    add('.github/workflows/tests.yml', githubWorkflow(`      - uses: actions/setup-dotnet@v4
        with:
          dotnet-version: '10.0.x'
      - run: dotnet test --logger trx --results-directory TestResults
      - uses: actions/upload-artifact@v4
        if: \${{ !cancelled() }}
        with:
          name: test-results
          path: TestResults/
          retention-days: 14
`));
  }
  if (has(config, 'azure-pipelines')) {
    add('azure-pipelines.yml', azurePipeline(`  - task: UseDotNet@2
    inputs:
      version: '10.0.x'
  - script: dotnet test --logger trx --results-directory TestResults
    displayName: Run tests
  - task: PublishTestResults@2
    condition: succeededOrFailed()
    inputs:
      testResultsFormat: VSTest
      testResultsFiles: 'TestResults/*.trx'
`));
  }
  const factory = playwright ? 'BrowserFactory.cs' : 'DriverFactory.cs';
  applyOptions(config, files);
  applyAtata(config, files, helpers.atataCsharp);
  applyPipelines(config, files);
  finish();
  add('README.md', projectReadme(config, combo, {
    setup: ['# Needs the .NET 10 SDK.', 'dotnet build'],
    test: playwright
      ? 'dotnet test\n# The first run downloads the browsers. Set HEADLESS=false to watch the browser.'
      : 'dotnet test\n# Set HEADLESS=true to hide the browser.',
    layout: layoutFromFiles(files.map(f => f.path)),
    baseUrlNote: baseUrlNote(config, playwright ? 'LoginPage.GotoAsync()' : usesAtata(config) ? '[Url]` of `LoginPage' : 'LoginPage.Goto()'),
    ...(pattern.readme ? { pattern: pattern.readme } : {}),
  }));
  return files;
}
