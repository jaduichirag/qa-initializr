# qa-initializr

Set up a Playwright or Selenium test project in your language, from a visual screen in your browser.

> **Status:** early development. Nothing is published yet.

Pick a framework, a language and a test runner. Choose the version of each package from a dropdown, and turn extras on or off. See the folder structure and the exact commands before anything runs. Then create the project or download it as a zip.

## Two tools, one engine

| Tool | Run it with | Languages |
|---|---|---|
| `playwright-initializr` | `npx playwright-initializr` | TypeScript, JavaScript, Python, Java, C# |
| `selenium-initializr` | `npx selenium-initializr` | Java, Python, C#, JavaScript, TypeScript, Ruby |

Both tools share the code in `packages/core`, and they use the same config file format.

## Planned features

- **Versions from the source:** dropdowns list the real versions from npm, PyPI, Maven Central, NuGet and RubyGems.
- **Extras you turn on or off:** reports (Allure, HTML), parallel runs, retries, `.env` config, CI files for GitHub Actions and Azure Pipelines.
- **Page object model folders:** a ready `pages/` and `tests/` layout with a base page, a sample page and a sample test, in the style of each language.
- **Commands shown first:** you see every command before it runs. Nothing runs without your OK.
- **Existing projects:** open a project folder, change package versions, then update.
- **Company standards:** export your setup to a config file, and import it on another machine or from a URL. A standard can lock choices or allow only some version ranges. A check mode compares a project with the standard, so it can run in CI.

## Release plan

| Version | Scope |
|---|---|
| v0.1 | Playwright (TypeScript, JavaScript, Python) and Selenium (Python, Java); export and import of the config file |
| v0.2 | All other languages; company presets from a URL, locked choices, version ranges |
| v0.3 | Check mode for CI, update to a new standard, VS Code extension |

## Repository layout

```
packages/
  core/                    shared engine: UI, version loaders, templates, config file
  playwright-initializr/   Playwright tool
  selenium-initializr/     Selenium tool
```

## License

[MIT](LICENSE) © 2026 Chirag Panchal
