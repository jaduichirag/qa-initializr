import type { PlannedFile, ProjectConfig } from '../types.ts';
import { has, samplesOn } from './common.ts';

/** How a language installs and runs its tests in a Linux container and on a CI machine. */
interface Recipe {
  /** The image with the language, for GitLab CI and the Dockerfile. */
  image: string;
  /** What a Jenkins agent needs, for the comment in the Jenkinsfile. */
  needs: string;
  /** Commands that install the packages, in a container. */
  install: string[];
  /** A command that adds system packages the image does not have, in a container. */
  system?: string;
  /** The command that gets the Playwright browsers and the system packages they need, in a container. */
  browsers: string | null;
  /** The command that runs the tests and writes JUnit XML. */
  test: string;
  /** Where the JUnit XML files are. */
  junit: string;
  /** Folders with reports and screenshots, to keep. */
  results: string[];
  /** The folder with the demo page, as the tests open it. */
  demoSite: string;
}

function recipe(config: ProjectConfig): Recipe {
  const playwright = config.framework === 'playwright';
  const bdd = config.pattern === 'bdd';
  const browsers = config.browsers.join(' ');
  switch (config.language) {
    case 'typescript':
    case 'javascript':
      return {
        image: 'node:22-bookworm',
        needs: 'Node.js 22',
        install: ['npm install'],
        browsers: playwright ? `npx playwright install --with-deps ${browsers}` : null,
        test: 'npm test',
        junit: 'reports/*.xml',
        results: ['reports', 'test-results', ...(playwright ? ['playwright-report'] : [])],
        demoSite: 'demo-site',
      };
    case 'python':
      return {
        image: 'python:3.12-bookworm',
        needs: 'Python 3.12',
        install: ['python -m pip install -r requirements.txt'],
        browsers: playwright ? `python -m playwright install --with-deps ${browsers}` : null,
        test: 'python -m pytest --junitxml=reports/junit.xml',
        junit: 'reports/*.xml',
        results: ['reports', 'test-results'],
        demoSite: 'demo-site',
      };
    case 'java':
      return {
        image: 'maven:3.9-eclipse-temurin-21-noble',
        needs: 'JDK 17 or newer and Maven 3.9',
        install: ['mvn -B test-compile'],
        // The Node.js inside Playwright for Java needs this library.
        ...(playwright ? { system: 'apt-get update && apt-get install -y libatomic1' } : {}),
        browsers: playwright ? `mvn -B exec:java -Dexec.classpathScope=test -Dexec.mainClass=com.microsoft.playwright.CLI "-Dexec.args=install --with-deps ${browsers}"` : null,
        test: 'mvn -B test',
        junit: 'target/surefire-reports/TEST-*.xml',
        results: ['target/surefire-reports', 'test-results'],
        demoSite: 'demo-site',
      };
    case 'csharp':
      return {
        image: 'mcr.microsoft.com/dotnet/sdk:10.0',
        needs: 'the .NET 10 SDK',
        install: ['dotnet build'],
        browsers: playwright ? `pwsh bin/Debug/net10.0/playwright.ps1 install --with-deps ${browsers}` : null,
        test: `dotnet test --no-build${has(config, 'jenkins') || has(config, 'gitlab-ci') ? ' --logger junit' : ''} --results-directory TestResults`,
        junit: 'TestResults/*.xml',
        results: ['TestResults', 'test-results'],
        demoSite: 'bin/Debug/net10.0/demo-site',
      };
    default:
      return {
        image: 'ruby:3.4-bookworm',
        needs: 'Ruby 3.2 or newer with Bundler',
        install: ['bundle install'],
        browsers: null,
        test: bdd ? 'bundle exec cucumber' : 'bundle exec rspec',
        junit: 'reports/*.xml',
        results: ['reports', 'test-results'],
        demoSite: 'demo-site',
      };
  }
}

/** The Selenium image for the browsers of the project. One image has all browsers, when there are several. */
function browserImage(config: ProjectConfig): string {
  return `selenium/standalone-${config.browsers.length === 1 ? config.browsers[0] : 'all-browsers'}:4`;
}

const secretsNote = (config: ProjectConfig) => [
  ...(has(config, 'saved-login') ? ['LOGIN_USER', 'LOGIN_PASSWORD'] : []),
  ...(has(config, 'api-tests') ? ['API_URL', 'API_TOKEN'] : []),
  ...(has(config, 'remote-browsers') ? ['REMOTE_URL'] : []),
];

// ---------- Jenkins ----------

function jenkinsfile(config: ProjectConfig): string {
  const r = recipe(config);
  const playwright = config.framework === 'playwright';
  const browsers = config.browsers.join(' ');
  // The agent can be Windows too, and may not allow installing system packages.
  let steps = r.install.map(c => `execute '${c}'`);
  let test = `execute '${r.test}'`;
  if (config.language === 'python') {
    steps = ["execute 'python -m venv .venv'", 'execute "${python()} -m pip install -r requirements.txt"', ...(playwright ? [`execute "\${python()} -m playwright install ${browsers}"`] : [])];
    test = `execute "\${python()} ${r.test.replace(/^python /, '')}"`;
  } else if (playwright && (config.language === 'typescript' || config.language === 'javascript')) {
    steps.push(`execute 'npx playwright install ${browsers}'`);
  }
  const secrets = secretsNote(config);
  return `// Runs the tests in Jenkins. Make a Pipeline or Multibranch Pipeline job that reads this file.
// The agent needs ${r.needs}${playwright ? '' : `, and ${config.browsers.join(' and ')}, or REMOTE_URL with a Selenium Grid`}.
${playwright ? `// On a new Linux agent, install the system packages of the browsers once as an administrator:
//   ${config.language === 'python' ? 'python -m playwright' : 'npx playwright'} install-deps
` : ''}pipeline {
  agent any

  options {
    timeout(time: 30, unit: 'MINUTES')
  }

  environment {
    CI = 'true'
    // BASE_URL = 'https://staging.example.com/'
${secrets.map(name => `    // ${name} = ${/PASSWORD|TOKEN|REMOTE/.test(name) ? `credentials('${name.toLowerCase().replace(/_/g, '-')}')` : "'...'"}\n`).join('')}  }

  stages {
    stage('Install') {
      steps {
${steps.map(s => `        ${s}`).join('\n')}
      }
    }
    stage('Test') {
      steps {
        ${test}
      }
    }
  }

  post {
    always {
      junit testResults: '${r.junit}', allowEmptyResults: true
      archiveArtifacts artifacts: '${r.results.map(folder => `${folder}/**`).join(', ')}', allowEmptyArchive: true
    }
  }
}

/** Runs a command on agents with Linux, macOS or Windows. */
def execute(String command) {
  if (isUnix()) {
    sh command
  } else {
    bat command
  }
}
${config.language === 'python' ? `
/** Python of the virtual environment. */
def python() {
  return isUnix() ? '.venv/bin/python' : '.venv\\\\Scripts\\\\python'
}
` : ''}`;
}

// ---------- GitLab CI ----------

function gitlabCi(config: ProjectConfig): string {
  const r = recipe(config);
  const selenium = config.framework === 'selenium';
  const secrets = secretsNote(config).filter(name => !(selenium && name === 'REMOTE_URL'));
  const command = (text: string) => `    - ${/[:"#]/.test(text) ? `'${text}'` : text}`;
  return `# Runs the tests in GitLab CI on every push. The results are on the Tests tab of the pipeline.
# Set BASE_URL${secrets.length ? `, ${secrets.join(', ')}` : ''} in Settings > CI/CD > Variables to test your own app.
tests:
  image: ${r.image}
  timeout: 30 minutes
${selenium ? `  # The browser runs in a container of its own, next to the tests.
  services:
    - name: ${browserImage(config)}
      alias: browser
  variables:
    REMOTE_URL: http://browser:4444
` : ''}  script:
${[...(r.system ? [r.system] : []), ...r.install, ...(r.browsers ? [r.browsers] : []), r.test].map(command).join('\n')}
  artifacts:
    when: always
    expire_in: 14 days
    paths:
${r.results.map(folder => `      - ${folder}/`).join('\n')}
    reports:
      junit: ${r.junit}
`;
}

// ---------- Docker ----------

function dockerfile(config: ProjectConfig): string {
  const r = recipe(config);
  const json = (command: string) => JSON.stringify(command.split(' ')).replace(/","/g, '", "');
  const packages: Partial<Record<ProjectConfig['language'], string>> = {
    typescript: 'package*.json', javascript: 'package*.json', python: 'requirements.txt', ruby: 'Gemfile*', java: 'pom.xml', csharp: '*.csproj',
  };
  // Docker keeps the steps before COPY . . until the packages change, so later builds are fast.
  const first: string[] = config.language === 'java' ? ['mvn -B dependency:resolve'] : config.language === 'csharp' ? ['dotnet restore'] : r.install;
  const compiled = config.language === 'java' || config.language === 'csharp';
  // Playwright for C# gets its browsers with a script that the build makes.
  const browsersLate = config.language === 'csharp';
  const lines = [
    `# Runs the tests in Docker: docker compose up --build --exit-code-from tests`,
    `FROM ${r.image}`,
    'WORKDIR /tests',
    'ENV CI=true',
    ...(r.system ? [`RUN ${r.system}`] : []),
    `COPY ${packages[config.language]} ./`,
    ...first.map(c => `RUN ${c}`),
    ...(r.browsers && !browsersLate ? [`RUN ${r.browsers}`] : []),
    'COPY . .',
    ...(compiled ? r.install.map(c => `RUN ${c}`) : []),
    ...(r.browsers && browsersLate ? [`RUN ${r.browsers}`] : []),
    // Playwright for Java gets all its browsers when a test starts. The ones it needs are there already.
    ...(config.language === 'java' && config.framework === 'playwright' ? ['ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1'] : []),
    `CMD ${json(r.test)}`,
  ];
  return lines.join('\n') + '\n';
}

function compose(config: ProjectConfig): string {
  const r = recipe(config);
  const selenium = config.framework === 'selenium';
  const host = `    extra_hosts:
      - host.docker.internal:host-gateway
`;
  return `# Runs the tests in Docker: docker compose up --build --exit-code-from tests
# To test an app on this computer, use host.docker.internal and not localhost in BASE_URL.
services:
  tests:
    build: .
    init: true
${selenium ? '' : '    # Chromium needs more shared memory than a container has.\n    ipc: host\n'}    env_file:
      - path: .env
        required: false
${selenium ? `    environment:
      REMOTE_URL: http://browser:4444
    depends_on:
      browser:
        condition: service_healthy
` : ''}${host}    volumes:
${r.results.map(folder => `      - ./${folder}:/tests/${folder}`).join('\n')}
${selenium ? `
  browser:
    image: ${browserImage(config)}
    shm_size: 2gb
${host}${samplesOn(config) ? `    volumes:
      # The browser opens the demo page as a file.
      - ./demo-site:/tests/${r.demoSite}:ro
` : ''}    healthcheck:
      test: ["CMD", "/opt/bin/check-grid.sh", "--host", "0.0.0.0", "--port", "4444"]
      interval: 2s
      timeout: 10s
      retries: 30
` : ''}`;
}

const dockerignore = `.git
.env
**/node_modules
.venv
**/__pycache__
.pytest_cache
target
bin
obj
TestResults
test-results
reports
playwright-report
playwright/.auth
allure-results
.features-gen
`;

/** Adds the files of the extras for Jenkins, GitLab CI and Docker. */
export function applyPipelines(config: ProjectConfig, files: PlannedFile[]): void {
  if (has(config, 'jenkins'))
    files.push({ path: 'Jenkinsfile', content: jenkinsfile(config) });
  if (has(config, 'gitlab-ci'))
    files.push({ path: '.gitlab-ci.yml', content: gitlabCi(config) });
  if (has(config, 'docker')) {
    files.push({ path: 'Dockerfile', content: dockerfile(config) });
    files.push({ path: 'compose.yaml', content: compose(config) });
    files.push({ path: '.dockerignore', content: dockerignore });
  }
}

export function pipelinesReadme(config: ProjectConfig): string {
  const parts: string[] = [];
  if (has(config, 'docker')) {
    parts.push(`## Docker

Run the tests without installing anything but Docker:

\`\`\`
docker compose up --build --exit-code-from tests
docker compose down
\`\`\`

${config.framework === 'selenium' ? 'The browser runs in a container of its own. ' : ''}Reports and screenshots are saved in this folder, as in other runs. To test an app on this computer, use \`host.docker.internal\` and not \`localhost\` in \`BASE_URL\`.
`);
  }
  if (has(config, 'jenkins')) {
    parts.push(`## Jenkins

Make a Pipeline job that reads the \`Jenkinsfile\` of this repository. The first lines of the file say what the agent needs. Add passwords and tokens as Jenkins credentials.
`);
  }
  if (has(config, 'gitlab-ci')) {
    parts.push(`## GitLab CI

GitLab runs \`.gitlab-ci.yml\` on every push, and shows the results on the Tests tab of the pipeline. Add passwords and tokens in Settings > CI/CD > Variables, as masked variables.
`);
  }
  return parts.map(part => `\n${part}`).join('');
}
