# Contributing

Thank you for helping. Bug reports, ideas, better wording and code are all welcome.

## Report a bug or suggest something

Open an [issue](https://github.com/jaduichirag/qa-initializr/issues/new/choose) and pick a form. For a security problem, follow [SECURITY.md](SECURITY.md) instead.

You do not have to write code to help. Trying the tool in a real project and saying where you got stuck is one of the most useful things you can do.

## Change the code

For a small fix, open a pull request. For a new feature, open an issue first, so we can agree on it before you spend time.

You need [Node.js](https://nodejs.org) 24. The tools themselves run on Node 20 and newer, but the tests and scripts run TypeScript files directly.

```
git clone https://github.com/jaduichirag/qa-initializr.git
cd qa-initializr
npm install
npm run build
npm run start:playwright
```

`npm run start:selenium` starts the Selenium tool. After a change, run `npm run build` again.

### Where things are

| Folder | What it has |
|---|---|
| `packages/core/src` | The engine that both tools and the VS Code extension share |
| `packages/core/src/templates` | The files of the generated projects, by language |
| `packages/core/src/catalog.ts` | The languages, design patterns, packages and features to choose from |
| `packages/core/ui` | The page, in plain HTML, CSS and JavaScript |
| `packages/core/test` | The tests |
| `packages/vscode` | The VS Code extension |

### Before you open a pull request

```
npm run typecheck
npm test
npm run build
```

- Add a test for what you changed. Tests use the test runner of Node.js (`node:test`).
- If you changed the options of `qa-standard.json`, run `npm run schema`.
- If you changed a template, create a project with it and run its tests. This script creates a project in each design pattern, with a test that fails on purpose, and checks what the tool shows:

  ```
  node scripts/failing-test.ts playwright typescript my-check
  ```

  It takes `playwright` or `selenium`, a language, a new folder and, if you want only one, a pattern such as `pom`. It needs the tools of that language on your computer.
- Add a line to `CHANGELOG.md` under **Unreleased** when users will notice the change.
- Keep a pull request to one subject.

You do not need every language on your computer: CI creates projects in all of them on Linux and Windows, and runs their tests. It checks macOS once a week, because GitHub has few Macs.

## License

Your contribution is under the [MIT license](LICENSE), like the rest of the project.
