# qa-initializr

Set up a Playwright or Selenium test project in your language, from a visual screen in your browser.

[![ci](https://github.com/jaduichirag/qa-initializr/actions/workflows/ci.yml/badge.svg)](https://github.com/jaduichirag/qa-initializr/actions/workflows/ci.yml)

> **Status:** v0.1 in development. Nothing is published to npm yet; run it from source (see below).

Pick a framework, a language and a test runner. Choose the version of each package from a dropdown, and turn extras on or off. See the folder structure and the exact commands before anything runs. Then create the project or download it as a zip.

## Two tools, one engine

| Tool | Run it with | Languages |
|---|---|---|
| `playwright-initializr` | `npx playwright-initializr` | TypeScript, JavaScript, Python, Java, C# |
| `selenium-initializr` | `npx selenium-initializr` | Java, Python, C#, JavaScript, TypeScript, Ruby |

Both tools share the code in `packages/core`, and they use the same config file format.

## What works in v0.1

| Tool | Languages |
|---|---|
| playwright-initializr | TypeScript, JavaScript (Playwright Test), Python (pytest) |
| selenium-initializr | Python (pytest), Java (JUnit 5 + Maven) |

- **Live versions:** each package has a dropdown with its real versions from npm, PyPI or Maven Central. The newest is chosen by default, and an older choice is marked "not latest". Without a network connection, known versions are used.
- **Packages and features on or off:** Allure, HTML report, parallel runs, retries, `.env` config, and CI files for GitHub Actions and Azure Pipelines.
- **Page object layout:** `pages/` with a base page and a login page, `tests/` with two sample tests, and a small demo login page, so the tests pass right away with no network.
- **Preview first:** the file tree with the content of every file, and every command, before anything is written or run.
- **Create, install and test from the page,** with the output shown live. Or download a zip, or copy the commands.
- **Team config:** **Export config** saves `qa-standard.json`; **Import config** loads it, so a whole team starts from the same setup. The same file also works without the browser:

```
playwright-initializr --config qa-standard.json --out . --test
```

## Try it from source

Needs Node.js 20 or newer.

```
git clone https://github.com/jaduichirag/qa-initializr.git
cd qa-initializr
npm install
npm run build
node packages/playwright-initializr/dist/cli.js
node packages/selenium-initializr/dist/cli.js
```

The tool starts a small server on `127.0.0.1` only and opens your browser. Every request needs a random token from the printed address, so other websites cannot use the server.

## Planned features

- **More languages:** Playwright Java and C#; Selenium C#, JavaScript, TypeScript and Ruby, with versions from NuGet and RubyGems.
- **Existing projects:** open a project folder, change package versions, then update.
- **Company standards:** export your setup to a config file, and import it on another machine or from a URL. A standard can lock choices or allow only some version ranges. A check mode compares a project with the standard, so it can run in CI.

## Release plan

| Version | Scope |
|---|---|
| v0.1 | Playwright (TypeScript, JavaScript, Python) and Selenium (Python, Java); export and import of the config file |
| v0.2 | All other languages; company presets from a URL, locked choices, version ranges |
| v0.3 | Check mode for CI, update to a new standard, VS Code extension |

## Development

```
npm run typecheck
npm test
npm run build
```

CI creates every project with the built tool on Linux, Windows and macOS and runs its sample tests.

## Repository layout

```
packages/
  core/                    shared engine: UI, version loaders, templates, config file
  playwright-initializr/   Playwright tool
  selenium-initializr/     Selenium tool
```

## License

[MIT](LICENSE) © 2026 Chirag Panchal
