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
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=4096`.trim(),
    },
  })
  if (result.error) throw result.error
  return result
}

function assertNotWorse(name, actual, allowed, failures) {
  if (actual > allowed) failures.push(`${name}: ${actual} exceeds baseline ${allowed}`)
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

  const typecheck = run(['exec', 'tsc', '--noEmit', '--pretty', 'false'])
  const typecheckOutput = `${typecheck.stdout}\n${typecheck.stderr}`
  const typescriptDiagnostics = (typecheckOutput.match(/error TS\d+:/g) ?? []).length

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

  const current = {
    vitest: {
      failedFiles: vitest.testResults.filter(
        (testFile) => testFile.status === 'failed',
      ).length,
      failedTests: vitest.numFailedTests,
    },
    typescript: {
      diagnostics: typescriptDiagnostics,
    },
    eslint: {
      errors: eslint.reduce((sum, file) => sum + file.errorCount, 0),
      warnings: eslint.reduce((sum, file) => sum + file.warningCount, 0),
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

  console.log(JSON.stringify({ baseline, current, status: failures.length ? 'failed' : 'passed' }, null, 2))
  if (failures.length) {
    console.error(['Repository baseline delta failed:', ...failures.map((item) => `- ${item}`)].join('\n'))
    process.exitCode = 1
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
