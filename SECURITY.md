# Security

## Report a problem

Please do not open a public issue for a security problem. Report it privately: open the [Security tab](https://github.com/jaduichirag/qa-initializr/security) of this repository and click **Report a vulnerability**. Only you and the maintainer can see the report.

Please say:

- which tool it is (`playwright-initializr`, `selenium-initializr` or the VS Code extension) and its version
- how to make it happen, step by step
- what someone could do with it

This project is maintained by one person in their free time. You will get an answer as soon as possible, and credit in the release notes if you want it.

## Supported versions

Fixes go into the newest version of each tool and of the VS Code extension. Please check that the problem is still there in the newest version.

## What the tool does on your computer

- It starts a server on `127.0.0.1` only. Every request needs a random token, so other websites cannot use it.
- It installs packages and runs the tests of a project when you ask it to. That runs the code of the project, so open only projects that you trust.

A way around the token, a way to read or write files outside the project folder, or a way to run commands that the user did not ask for is a security problem. Please report it.

For a problem in a package that a generated project installs, such as Playwright or Selenium, please report it to that package.
