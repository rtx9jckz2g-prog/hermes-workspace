import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  writeLocalOnboardingCertification,
} from '../src/server/company-pm-onboarding-certification'
import type { OnboardingCandidate } from '../src/server/company-pm-onboarding-certification'

function option(name: '--output-root' | '--candidate'): string {
  const index = process.argv.indexOf(name)
  const value = index >= 0 ? process.argv[index + 1] : undefined
  if (!value || value.startsWith('--')) throw new Error(`Required ${name} argument is missing`)
  return value
}

function assertOnlyExpectedArguments(): void {
  const expected = new Set(['--output-root', '--candidate'])
  const rawValues = process.argv.slice(2)
  const values = rawValues[0] === '--' ? rawValues.slice(1) : rawValues
  if (values.length !== 4 || values.some((value, index) => index % 2 === 0 ? !expected.has(value) : value.startsWith('--')) || new Set(values.filter((_, index) => index % 2 === 0)).size !== expected.size) {
    throw new Error('Only --output-root <temp-child> and --candidate <temp-file> are allowed')
  }
}

function assertLogicalTempChild(target: string, label: string): void {
  const temp = path.resolve(os.tmpdir())
  const relative = path.relative(temp, target)
  if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} must be under the OS temporary directory`)
  }
}

async function assertRealTempChild(target: string, label: string): Promise<void> {
  const temp = await realpath(os.tmpdir())
  const relative = path.relative(temp, target)
  if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} must be under the OS temporary directory`)
  }
}

async function main(): Promise<void> {
  assertOnlyExpectedArguments()
  const outputRoot = path.resolve(option('--output-root'))
  assertLogicalTempChild(outputRoot, '--output-root')
  await mkdir(outputRoot, { recursive: true })
  const sandboxRoot = await realpath(outputRoot)
  await assertRealTempChild(sandboxRoot, '--output-root')
  const candidatePath = await realpath(path.resolve(option('--candidate')))
  await assertRealTempChild(candidatePath, '--candidate')
  if (!(await stat(candidatePath)).isFile()) throw new Error('--candidate must be a file')
  const candidate = JSON.parse(await readFile(candidatePath, 'utf8')) as OnboardingCandidate
  const result = await writeLocalOnboardingCertification({
    sandboxRoot,
    outputDir: path.join(sandboxRoot, `certification-${candidate.registryDigest.slice(0, 16)}`),
    candidate,
    overwrite: false,
  })
  process.stdout.write(`${JSON.stringify(result.receipt)}\n`)
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Certification CLI failed'}\n`)
  process.exitCode = 1
})
