import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

function git(args) {
  const result = spawnSync('git', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  })
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
  }
  return result.stdout
}

const cliBase = process.argv.slice(2).find((argument) => argument !== '--')
let base = cliBase || process.env.SECRET_SCAN_BASE || ''
if (!base || /^0+$/.test(base)) {
  base = git(['rev-parse', 'HEAD^']).trim()
}

git(['rev-parse', '--verify', `${base}^{commit}`])
const diff = git(['diff', '--unified=0', '--no-ext-diff', base])
const added = diff
  .split('\n')
  .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
  .map((line) => line.slice(1))
const untracked = git(['ls-files', '--others', '--exclude-standard'])
  .trim()
  .split('\n')
  .filter(Boolean)
for (const path of untracked) {
  const contents = readFileSync(path)
  if (contents.includes(0)) continue
  added.push(...contents.toString('utf8').split('\n'))
}

const serviceTokenPrefixes = new RegExp(
  String.raw`(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|AKIA[A-Z0-9]{16})`,
)
const privateKeyHeader = new RegExp(
  `BEGIN (?:RSA |EC |OPENSSH )?PRIVATE${' '}KEY`,
)
const assignedSecret = new RegExp(
  String.raw`(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[:=]\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s,;#]+))`,
  'i',
)
const secretLikeValue = /^[A-Za-z0-9_./+=-]{20,}$/
const allowedPlaceholder = /^(?:\[(?:REDACTED|PLACEHOLDER)\]|<REDACTED>)$/i
const environmentReference =
  /^(?:process\.env|import\.meta\.env)\.[A-Za-z_][A-Za-z0-9_]*$/

const findings = []
for (const [index, line] of added.entries()) {
  if (privateKeyHeader.test(line) || serviceTokenPrefixes.test(line)) {
    findings.push({
      addedLine: index + 1,
      reason: 'private key or service-token pattern',
    })
    continue
  }
  const assignment = line.match(assignedSecret)
  const assignedValue = assignment
    ?.slice(1)
    .find((value) => value !== undefined)
  if (
    assignedValue &&
    secretLikeValue.test(assignedValue) &&
    !allowedPlaceholder.test(assignedValue) &&
    !environmentReference.test(assignedValue)
  ) {
    findings.push({
      addedLine: index + 1,
      reason: 'literal secret-like assignment',
    })
  }
}

if (findings.length) {
  console.error(
    [
      'Added-line secret scan failed:',
      ...findings.map(
        (finding) => `- added line ${finding.addedLine}: ${finding.reason}`,
      ),
    ].join('\n'),
  )
  process.exit(1)
}

console.log(
  JSON.stringify(
    { status: 'passed', base, addedLinesScanned: added.length },
    null,
    2,
  ),
)
