import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const secretScanner = join(repositoryRoot, 'scripts/check-added-secrets.mjs')
const baselineVerifier = join(
  repositoryRoot,
  'scripts/verify-ai-office-baseline.mjs',
)
const temporaryDirectories = []

function temporaryDirectory(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

test.after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    ...options,
  })
}

function git(cwd, args) {
  const result = run('git', args, { cwd })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function createScannerRepository() {
  const root = temporaryDirectory('added-secret-gate-')
  git(root, ['init', '--quiet'])
  git(root, ['config', 'user.email', 'gate-test@example.invalid'])
  git(root, ['config', 'user.name', 'Gate Test'])
  writeFileSync(join(root, 'README.md'), 'baseline\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '--quiet', '-m', 'baseline'])
  return { root, base: git(root, ['rev-parse', 'HEAD']) }
}

function scanAddedLine(line) {
  const { root, base } = createScannerRepository()
  writeFileSync(join(root, 'candidate.txt'), `${line}\n`)
  return run(process.execPath, [secretScanner, base], { cwd: root })
}

function syntheticServiceTokens() {
  return [
    `gh${'p'}_${'A'.repeat(24)}`,
    `s${'k'}-${'B'.repeat(24)}`,
    `xo${'xb'}-${'1234567890'.repeat(3)}`,
    `AK${'IA'}${'C'.repeat(16)}`,
  ]
}

for (const genericWord of ['example', 'fixture', 'dummy', 'pending']) {
  test(`secret scanner does not suppress a secret-like assignment with ${genericWord} elsewhere`, () => {
    const result = scanAddedLine(
      `const ${genericWord}ApiKey = "${'sensitive'.repeat(3)}" // ${genericWord.toUpperCase()}`,
    )
    assert.equal(
      result.status,
      1,
      `scanner unexpectedly passed: ${result.stdout}`,
    )
    assert.match(result.stderr, /literal secret-like assignment/)
    assert.doesNotMatch(result.stderr, /sensitivesensitive/i)
  })
}

test('secret scanner detects mixed-case assignment names', () => {
  const result = scanAddedLine(`CLIENT_secret = '${'structured'.repeat(3)}'`)
  assert.equal(
    result.status,
    1,
    `scanner unexpectedly passed: ${result.stdout}`,
  )
  assert.match(result.stderr, /literal secret-like assignment/)
})

for (const [index, token] of syntheticServiceTokens().entries()) {
  test(`secret scanner detects supported service-token prefix ${index + 1} despite a suffix comment`, () => {
    const result = scanAddedLine(
      `token = "${token}" // safe example fixture pending dummy`,
    )
    assert.equal(
      result.status,
      1,
      `scanner unexpectedly passed: ${result.stdout}`,
    )
    assert.match(result.stderr, /private key or service-token pattern/)
    assert.doesNotMatch(result.stderr, new RegExp(token))
  })
}

for (const keyKind of ['', 'RSA ', 'EC ', 'OPENSSH ']) {
  test(`secret scanner detects ${keyKind || 'generic '}private-key headers`, () => {
    const header = `-----BE${'GIN'} ${keyKind}PRIVATE KEY-----`
    const result = scanAddedLine(`${header} # fixture`)
    assert.equal(
      result.status,
      1,
      `scanner unexpectedly passed: ${result.stdout}`,
    )
    assert.match(result.stderr, /private key or service-token pattern/)
    assert.doesNotMatch(result.stderr, /BEGIN .*PRIVATE KEY/)
  })
}

test('secret scanner permits only exact placeholder or redaction assignment values', () => {
  const { root, base } = createScannerRepository()
  writeFileSync(
    join(root, 'safe-fixture.txt'),
    [
      'api_key = "[REDACTED]"',
      "client_secret = '[PLACEHOLDER]'",
      'password = <redacted>',
    ].join('\n'),
  )
  const result = run(process.execPath, [secretScanner, base], { cwd: root })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"status": "passed"/)
})

const completeZeroVitest = {
  numTotalTestSuites: 1,
  numPassedTestSuites: 1,
  numFailedTestSuites: 0,
  numPendingTestSuites: 0,
  numTotalTests: 1,
  numPassedTests: 1,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  success: true,
  testResults: [{ status: 'passed', assertionResults: [{ status: 'passed' }] }],
}

const completeZeroEslint = [
  {
    filePath: '/synthetic/input.ts',
    messages: [],
    errorCount: 0,
    warningCount: 0,
    fatalErrorCount: 0,
    fixableErrorCount: 0,
    fixableWarningCount: 0,
  },
]

const completeZeroTypescript = {
  schemaVersion: 1,
  complete: true,
  configFile: '/synthetic/tsconfig.json',
  rootFileCount: 1,
  sourceFileCount: 2,
  diagnostics: 0,
}

function createBaselineHarness(scenario = {}) {
  const root = temporaryDirectory('baseline-gate-')
  const shimDirectory = join(root, 'bin')
  mkdirSync(join(root, 'docs'), { recursive: true })
  mkdirSync(shimDirectory)
  writeFileSync(
    join(root, 'docs/ai-office-baseline.json'),
    JSON.stringify({
      schemaVersion: 1,
      vitest: { failedFiles: 2, failedTests: 3 },
      typescript: { diagnostics: 4 },
      eslint: { errors: 5, warnings: 6 },
    }),
  )
  const scenarioPath = join(root, 'scenario.json')
  writeFileSync(
    scenarioPath,
    JSON.stringify({
      vitest: { status: 0, artifact: completeZeroVitest },
      typescript: { status: 0, artifact: completeZeroTypescript },
      eslint: { status: 0, artifact: completeZeroEslint },
      ...scenario,
    }),
  )
  const shim = join(shimDirectory, 'pnpm')
  writeFileSync(
    shim,
    `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs'
const scenario = JSON.parse(readFileSync(process.env.BASELINE_SCENARIO, 'utf8'))
const args = process.argv.slice(2)
const tool = args.some((argument) => argument.endsWith('collect-typescript-baseline.mjs'))
  ? 'typescript'
  : args[1]
const config = tool === 'vitest' ? scenario.vitest : tool === 'typescript' ? scenario.typescript : scenario.eslint
const outputArgument = args.find((argument) => argument.startsWith('--outputFile='))
const outputIndex = args.indexOf('--output-file')
const outputPath = outputArgument?.slice('--outputFile='.length) ?? (outputIndex >= 0 ? args[outputIndex + 1] : undefined)
if (config.artifact !== undefined && outputPath) writeFileSync(outputPath, JSON.stringify(config.artifact))
if (config.stdout) process.stdout.write(config.stdout)
if (config.stderr) process.stderr.write(config.stderr)
if (config.signal) process.kill(process.pid, config.signal)
process.exit(config.status ?? 0)
`,
  )
  chmodSync(shim, 0o755)
  return {
    root,
    env: {
      ...process.env,
      BASELINE_SCENARIO: scenarioPath,
      PATH: `${shimDirectory}${delimiter}${process.env.PATH}`,
    },
  }
}

function verifyBaseline(scenario) {
  const harness = createBaselineHarness(scenario)
  return run(process.execPath, [baselineVerifier], {
    cwd: harness.root,
    env: harness.env,
  })
}

test('baseline verifier accepts complete zero-debt reporters with zero exits', () => {
  const result = verifyBaseline()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"status": "passed"/)
})

test('baseline verifier accepts documented nonzero diagnostic exits after complete reporter validation', () => {
  const debtVitest = structuredClone(completeZeroVitest)
  Object.assign(debtVitest, {
    numTotalTestSuites: 2,
    numPassedTestSuites: 0,
    numFailedTestSuites: 2,
    numPassedTests: 0,
    numFailedTests: 1,
    success: false,
    testResults: [
      { status: 'failed', assertionResults: [{ status: 'failed' }] },
    ],
  })
  const debtEslint = structuredClone(completeZeroEslint)
  Object.assign(debtEslint[0], {
    messages: [{ severity: 2 }, { severity: 1 }],
    errorCount: 1,
    warningCount: 1,
  })
  const result = verifyBaseline({
    vitest: { status: 1, artifact: debtVitest },
    typescript: {
      status: 2,
      artifact: { ...completeZeroTypescript, diagnostics: 1 },
    },
    eslint: { status: 1, artifact: debtEslint },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /"failedTests": 1/)
  assert.match(result.stdout, /"diagnostics": 1/)
  assert.match(result.stdout, /"errors": 1/)
})

test('baseline verifier rejects an abnormal exit 137 even with a complete artifact', () => {
  const result = verifyBaseline({
    vitest: { status: 137, artifact: completeZeroVitest },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Vitest.*exit 137/i)
})

test('baseline verifier rejects a spawn error with a null child status', () => {
  const root = temporaryDirectory('baseline-spawn-error-')
  mkdirSync(join(root, 'docs'), { recursive: true })
  writeFileSync(
    join(root, 'docs/ai-office-baseline.json'),
    JSON.stringify({
      vitest: { failedFiles: 0, failedTests: 0 },
      typescript: { diagnostics: 0 },
      eslint: { errors: 0, warnings: 0 },
    }),
  )
  const result = run(process.execPath, [baselineVerifier], {
    cwd: root,
    env: { ...process.env, PATH: '' },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Vitest failed to start/)
})

test('baseline verifier rejects signal termination', () => {
  const result = verifyBaseline({
    typescript: { signal: 'SIGTERM', stdout: '' },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /TypeScript.*SIGTERM/i)
})

test('baseline verifier rejects a missing reporter artifact', () => {
  const result = verifyBaseline({ vitest: { status: 1 } })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Vitest.*output/i)
})

test('baseline verifier rejects a partial Vitest artifact', () => {
  const result = verifyBaseline({
    vitest: { status: 1, artifact: { numFailedTests: 1, testResults: [] } },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Vitest.*complete/i)
})

test('baseline verifier rejects a partial ESLint artifact', () => {
  const result = verifyBaseline({
    eslint: { status: 1, artifact: [{ errorCount: 1 }] },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /ESLint.*complete/i)
})

test('baseline verifier rejects partial TypeScript diagnostic output without a complete artifact', () => {
  const result = verifyBaseline({
    typescript: {
      status: 2,
      stdout: 'input.ts(1,1): error TS1000: truncated diagnostic\n',
    },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /TypeScript.*(output|complete|artifact)/i)
})

test('baseline verifier rejects nonzero exits that have no reported debt', () => {
  const result = verifyBaseline({
    eslint: { status: 1, artifact: completeZeroEslint },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /ESLint.*exit 1/i)
})
