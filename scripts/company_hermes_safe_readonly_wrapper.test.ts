import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WRAPPER = new URL('./company_hermes_safe_readonly_wrapper.py', import.meta.url).pathname

function spec() {
  return JSON.stringify({
    schemaVersion: 1,
    taskId: 'TASK-CANARY-001',
    operationId: 'operation-canary-001',
    workerId: 'mac-pm',
    nodeId: 'mac-studio',
    runId: 'run-production-canary-v1',
    taskInput: { instruction: 'Reply exactly CANARY_OK.' },
  })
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

  it('uses execve without a shell and hard-codes Hermes safe mode', () => {
    const source = readFileSync(WRAPPER, 'utf8')
    expect(source).toContain('os.execve(')
    expect(source).toContain('PROVIDER = "openrouter"')
    expect(source).toContain('MODEL = "openai/gpt-oss-20b:free"')
    expect(source).toContain('verify_model_is_still_free()')
    expect(source).toContain('"--toolsets",')
    expect(source).not.toMatch(/shell\s*=\s*True|os\.system|subprocess/)
  })
})
