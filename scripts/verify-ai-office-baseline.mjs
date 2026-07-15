import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const baselinePath = resolve(root, 'docs/ai-office-baseline.json')
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
const temporary = mkdtempSync(resolve(tmpdir(), 'ai-office-baseline-'))

function run(args) {
  const result = spawnSync('pnpm', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 100 * 1024 * 1024,
    env: {
      ...process.env,
      NODE_OPTIONS:
        `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim(),
    },
  })
  const tool =
    args[1] === 'vitest'
      ? 'Vitest'
      : args[1] === 'tsc' ||
          args.some((argument) =>
            argument.endsWith('collect-typescript-baseline.mjs'),
          )
        ? 'TypeScript'
        : 'ESLint'
  if (result.error)
    throw new Error(`${tool} failed to start: ${result.error.message}`)
  if (result.signal)
    throw new Error(`${tool} terminated by signal ${result.signal}`)
  if (result.status === null) throw new Error(`${tool} returned no exit status`)
  return { ...result, tool }
}

function assertExitClass(runResult, expectedDiagnosticExit, hasDebt) {
  const expectedStatus = hasDebt ? expectedDiagnosticExit : 0
  if (runResult.status !== expectedStatus) {
    throw new Error(
      `${runResult.tool} returned exit ${runResult.status}; expected exit ${expectedStatus} for the validated reporter output`,
    )
  }
}

function requireNonNegativeIntegers(value, fields, reporter) {
  for (const field of fields) {
    if (!Number.isInteger(value?.[field]) || value[field] < 0) {
      throw new Error(
        `${reporter} reporter output is incomplete: ${field} must be a non-negative integer`,
      )
    }
  }
}

function validateVitest(vitest) {
  const countFields = [
    'numTotalTestSuites',
    'numPassedTestSuites',
    'numFailedTestSuites',
    'numPendingTestSuites',
    'numTotalTests',
    'numPassedTests',
    'numFailedTests',
    'numPendingTests',
    'numTodoTests',
  ]
  requireNonNegativeIntegers(vitest, countFields, 'Vitest')
  if (
    typeof vitest?.success !== 'boolean' ||
    !Array.isArray(vitest.testResults)
  ) {
    throw new Error(
      'Vitest reporter output is incomplete: success and testResults are required',
    )
  }
  if (
    vitest.numPassedTestSuites +
      vitest.numFailedTestSuites +
      vitest.numPendingTestSuites !==
    vitest.numTotalTestSuites
  ) {
    throw new Error(
      'Vitest reporter output is incomplete: test-suite totals are inconsistent',
    )
  }
  if (
    vitest.numPassedTests +
      vitest.numFailedTests +
      vitest.numPendingTests +
      vitest.numTodoTests !==
    vitest.numTotalTests
  ) {
    throw new Error(
      'Vitest reporter output is incomplete: test totals are inconsistent',
    )
  }
  for (const testFile of vitest.testResults) {
    if (
      !['passed', 'failed', 'pending'].includes(testFile?.status) ||
      !Array.isArray(testFile.assertionResults)
    ) {
      throw new Error(
        'Vitest reporter output is incomplete: every test result needs status and assertions',
      )
    }
  }
  const failedFiles = vitest.testResults.filter(
    (testFile) => testFile.status === 'failed',
  ).length
  const assertions = vitest.testResults.flatMap(
    (testFile) => testFile.assertionResults,
  )
  const assertionCounts = { passed: 0, failed: 0, pending: 0, todo: 0 }
  for (const assertion of assertions) {
    if (!(assertion?.status in assertionCounts)) {
      throw new Error(
        'Vitest reporter output is incomplete: every assertion needs a known status',
      )
    }
    assertionCounts[assertion.status] += 1
  }
  if (
    assertions.length !== vitest.numTotalTests ||
    assertionCounts.passed !== vitest.numPassedTests ||
    assertionCounts.failed !== vitest.numFailedTests ||
    assertionCounts.pending !== vitest.numPendingTests ||
    assertionCounts.todo !== vitest.numTodoTests
  ) {
    throw new Error(
      'Vitest reporter output is incomplete: assertion totals are inconsistent',
    )
  }
  const hasDebt = failedFiles > 0 || vitest.numFailedTests > 0
  if (vitest.success === hasDebt) {
    throw new Error(
      'Vitest reporter output is incomplete: success does not match failure totals',
    )
  }
  return { failedFiles, failedTests: vitest.numFailedTests, hasDebt }
}

function validateEslint(eslint) {
  if (!Array.isArray(eslint))
    throw new Error('ESLint reporter output is incomplete: expected an array')
  let errors = 0
  let warnings = 0
  for (const file of eslint) {
    requireNonNegativeIntegers(
      file,
      [
        'errorCount',
        'warningCount',
        'fatalErrorCount',
        'fixableErrorCount',
        'fixableWarningCount',
      ],
      'ESLint',
    )
    if (typeof file?.filePath !== 'string' || !Array.isArray(file.messages)) {
      throw new Error(
        'ESLint reporter output is incomplete: every result needs filePath and messages',
      )
    }
    const messageErrors = file.messages.filter(
      (message) => message?.severity === 2,
    ).length
    const messageWarnings = file.messages.filter(
      (message) => message?.severity === 1,
    ).length
    if (
      messageErrors !== file.errorCount ||
      messageWarnings !== file.warningCount
    ) {
      throw new Error(
        'ESLint reporter output is incomplete: message totals are inconsistent',
      )
    }
    errors += file.errorCount
    warnings += file.warningCount
  }
  return { errors, warnings, hasDebt: errors > 0 }
}

function nonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

function validateTypescript(value) {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    value.schemaVersion !== 1 ||
    value.complete !== true ||
    typeof value.configFile !== 'string' ||
    value.configFile.length === 0 ||
    !nonNegativeInteger(value.rootFileCount) ||
    value.rootFileCount === 0 ||
    !nonNegativeInteger(value.sourceFileCount) ||
    value.sourceFileCount === 0 ||
    !nonNegativeInteger(value.diagnostics)
  ) {
    throw new Error(
      'TypeScript reporter output is incomplete or has an invalid artifact',
    )
  }
  return {
    diagnostics: value.diagnostics,
    hasDebt: value.diagnostics > 0,
  }
}

function assertNotWorse(name, actual, allowed, failures) {
  if (actual > allowed)
    failures.push(`${name}: ${actual} exceeds baseline ${allowed}`)
}

try {
  const vitestOutput = resolve(temporary, 'vitest.json')
  const vitestRun = run([
    'exec',
    'vitest',
    'run',
    '--reporter=json',
    `--outputFile=${vitestOutput}`,
  ])
  let vitest
  try {
    vitest = JSON.parse(readFileSync(vitestOutput, 'utf8'))
  } catch (error) {
    throw new Error(
      `Unable to parse Vitest baseline output (exit ${vitestRun.status}): ${error.message}`,
    )
  }

  const vitestMetrics = validateVitest(vitest)
  assertExitClass(vitestRun, 1, vitestMetrics.hasDebt)

  const typescriptOutput = resolve(temporary, 'typescript.json')
  const typecheck = run([
    'exec',
    'node',
    resolve(import.meta.dirname, 'collect-typescript-baseline.mjs'),
    '--output-file',
    typescriptOutput,
  ])
  let typescript
  try {
    typescript = JSON.parse(readFileSync(typescriptOutput, 'utf8'))
  } catch (error) {
    throw new Error(
      `Unable to parse TypeScript baseline output (exit ${typecheck.status}): ${error.message}`,
    )
  }
  const typescriptMetrics = validateTypescript(typescript)
  assertExitClass(typecheck, 2, typescriptMetrics.hasDebt)

  const eslintOutput = resolve(temporary, 'eslint.json')
  const eslintRun = run([
    'exec',
    'eslint',
    '.',
    '--format',
    'json',
    '--output-file',
    eslintOutput,
  ])
  let eslint
  try {
    eslint = JSON.parse(readFileSync(eslintOutput, 'utf8'))
  } catch (error) {
    throw new Error(
      `Unable to parse ESLint baseline output (exit ${eslintRun.status}): ${error.message}`,
    )
  }

  const eslintMetrics = validateEslint(eslint)
  assertExitClass(eslintRun, 1, eslintMetrics.hasDebt)

  const current = {
    vitest: {
      failedFiles: vitestMetrics.failedFiles,
      failedTests: vitestMetrics.failedTests,
    },
    typescript: {
      diagnostics: typescriptMetrics.diagnostics,
    },
    eslint: {
      errors: eslintMetrics.errors,
      warnings: eslintMetrics.warnings,
    },
  }

  for (const [section, values] of Object.entries(current)) {
    for (const [metric, actual] of Object.entries(values)) {
      if (!Number.isInteger(actual)) {
        throw new Error(`Missing numeric result for ${section}.${metric}`)
      }
    }
  }

  const failures = []
  assertNotWorse(
    'Vitest failed files',
    current.vitest.failedFiles,
    baseline.vitest.failedFiles,
    failures,
  )
  assertNotWorse(
    'Vitest failed tests',
    current.vitest.failedTests,
    baseline.vitest.failedTests,
    failures,
  )
  assertNotWorse(
    'TypeScript diagnostics',
    current.typescript.diagnostics,
    baseline.typescript.diagnostics,
    failures,
  )
  assertNotWorse(
    'ESLint errors',
    current.eslint.errors,
    baseline.eslint.errors,
    failures,
  )
  assertNotWorse(
    'ESLint warnings',
    current.eslint.warnings,
    baseline.eslint.warnings,
    failures,
  )

  console.log(
    JSON.stringify(
      { baseline, current, status: failures.length ? 'failed' : 'passed' },
      null,
      2,
    ),
  )
  if (failures.length) {
    console.error(
      [
        'Repository baseline delta failed:',
        ...failures.map((item) => `- ${item}`),
      ].join('\n'),
    )
    process.exitCode = 1
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
