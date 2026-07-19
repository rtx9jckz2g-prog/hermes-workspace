import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WRAPPER = new URL('./company_hermes_safe_readonly_wrapper.py', import.meta.url).pathname

function spec() {
  const validSpec = {
    schemaVersion: 1,
    capabilityId: 'hermes-safe-readonly-v1',
    taskId: 'TASK-CANARY-001',
    operationId: 'operation-canary-001',
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-production-canary-v1',
    taskInput: { instruction: 'Reply exactly CANARY_OK.' },
  }
  return JSON.stringify(validSpec)
}

describe('fixed Hermes safe read-only wrapper', () => {
  it('compiles and rejects malformed or unexpected work specs before runtime lookup', () => {
    expect(() => execFileSync('/usr/bin/python3', ['-m', 'py_compile', WRAPPER], { env: { ...process.env, PYTHONPYCACHEPREFIX: tmpdir() } })).not.toThrow()
    const invalid = spawnSync('/usr/bin/python3', [WRAPPER], {
      input: '{"schemaVersion":1}',
      encoding: 'utf8',
    })
    expect(invalid.status).toBe(64)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).toContain('work spec schema is invalid')
  })

  it('accepts only the fixed input schema and fails closed when the runtime is absent', () => {
    const home = mkdtempSync(join(tmpdir(), 'company-readonly-wrapper-home-'))
    const missingRuntime = spawnSync('/usr/bin/python3', [WRAPPER], {
      input: spec(),
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    })
    expect(missingRuntime.status).toBe(64)
    expect(missingRuntime.stdout).toBe('')
    expect(missingRuntime.stderr).toContain('runtime entrypoint is unavailable')
  })

  it('requires a private enabled kill switch before the model pricing preflight', () => {
    const home = mkdtempSync(join(tmpdir(), 'company-readonly-wrapper-kill-'))
    const runtimeDirectory = join(home, '.hermes/hermes-agent/venv/bin')
    mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 })
    writeFileSync(join(runtimeDirectory, 'hermes'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const disabled = spawnSync('/usr/bin/python3', [WRAPPER], {
      input: spec(),
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    })
    expect(disabled.status).toBe(64)
    expect(disabled.stdout).toBe('')
    expect(disabled.stderr).toContain('kill switch path is invalid')
  })

  it('uses execve without a shell and hard-codes Hermes safe mode', () => {
    const source = readFileSync(WRAPPER, 'utf8')
    expect(source).toContain('os.execve(')
    expect(source).toContain('PROVIDER = "openrouter"')
    expect(source).toContain('MODEL = "openai/gpt-oss-20b:free"')
    expect(source).toContain('verify_model_is_still_free()')
    expect(source).toContain('KILL_SWITCH_ENV = "COMPANY_PRODUCTION_KILL_SWITCH"')
    expect(source.match(/require_execution_enabled\(\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(source).toContain('"--toolsets",')
    expect(source).not.toMatch(/shell\s*=\s*True|os\.system|subprocess/)
  })
})
