import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const publicFleetRoot = resolve(root, 'public/assets/fleet')
const APPROVED = 'approved-for-production'
const MAX_RUNTIME_BYTES = 6 * 1024 * 1024
const technicalOnly = process.argv.includes('--technical')
const errors = []
let hashesChecked = 0

function loadJson(path) {
  return JSON.parse(readFileSync(resolve(root, path), 'utf8'))
}

function normalize(path) {
  return path.split(sep).join('/')
}

function resolveRepositoryPath(path) {
  const absolute = resolve(root, path)
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
    errors.push(`path escapes repository: ${path}`)
    return null
  }
  return absolute
}

function verifyAsset(entry, context) {
  if (!entry || typeof entry.path !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) {
    errors.push(`${context}: invalid path/hash record`)
    return
  }
  const absolute = resolveRepositoryPath(entry.path)
  if (!absolute || !existsSync(absolute) || !statSync(absolute).isFile()) {
    errors.push(`${context}: missing ${entry.path}`)
    return
  }
  const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex')
  hashesChecked += 1
  if (actual !== entry.sha256) {
    errors.push(`${context}: SHA-256 mismatch for ${entry.path}`)
  }
}

function assertPassed(value, context) {
  if (value === true) return
  if (typeof value === 'string' && /^(?:approved|passed)/.test(value)) return
  errors.push(`${context}: expected approved/passed value, received ${JSON.stringify(value)}`)
}

function filesBelow(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name)
    return entry.isDirectory() ? filesBelow(path) : [path]
  })
}

const company = loadJson('public/assets/fleet/company/ASSET-PROVENANCE.json')
const scene = loadJson('public/assets/fleet/chatgpt-art/SCENE-PROVENANCE.json')
const reserve = loadJson('public/assets/fleet/reserve/CHARACTER-POOL.json')

if (!technicalOnly) {
  for (const [name, manifest] of [
    ['company', company],
    ['scene', scene],
    ['reserve', reserve],
  ]) {
    if (manifest.status !== APPROVED) {
      errors.push(`${name}: status must be ${APPROVED}, received ${manifest.status}`)
    }
  }
}

assertPassed(company.qa?.deterministicRebuildCompared, 'company deterministic rebuild')
assertPassed(company.qa?.technicalQa, 'company technical QA')
assertPassed(scene.qa?.deterministicRebuildCompared, 'scene deterministic rebuild')
assertPassed(scene.qa?.technicalQa, 'scene technical QA')
assertPassed(reserve.qa?.deterministicRebuildCompared, 'reserve deterministic rebuild')
assertPassed(reserve.qa?.technicalQa, 'reserve technical QA')
if (!technicalOnly) {
  assertPassed(company.qa?.independentArtChecker, 'company independent art review')
  assertPassed(company.qa?.userVisualApproval, 'company user approval')
  assertPassed(scene.qa?.independentArtChecker, 'scene independent art review')
  assertPassed(scene.qa?.userVisualApproval, 'scene user approval')
  assertPassed(reserve.qa?.independentArtChecker, 'reserve independent art review')
  assertPassed(reserve.qa?.userVisualApproval, 'reserve user approval')
}

for (const [index, asset] of (company.sources?.actionSheets ?? []).entries()) {
  verifyAsset(asset, `company action sheet ${index}`)
}
verifyAsset(
  {
    path: company.sources?.styleReference,
    sha256: company.sources?.styleReferenceSha256,
  },
  'company style reference',
)
for (const [index, asset] of (company.assets ?? []).entries()) {
  verifyAsset(asset, `company asset ${index}`)
}

for (const [context, path, sha256] of [
  ['scene source', scene.source, scene.sourceSha256],
  ['scene style reference', scene.styleReference, scene.styleReferenceSha256],
  ['scene output', scene.output, scene.outputSha256],
]) {
  verifyAsset({ path, sha256 }, context)
}

for (const [index, asset] of (reserve.sources ?? []).entries()) {
  verifyAsset(asset, `reserve source ${index}`)
}
for (const character of reserve.reserve ?? []) {
  for (const [poseName, pose] of Object.entries(character.poses ?? {})) {
    verifyAsset(pose, `reserve ${character.characterId} ${poseName}`)
  }
}

const allowedPublicFiles = new Set([
  'RUNTIME-ASSETS.md',
  'chatgpt-art/README.md',
  'chatgpt-art/SCENE-PROVENANCE.json',
  'company/README.md',
  'company/ASSET-PROVENANCE.json',
  'lpc/ASSET-LICENSES.md',
  'lpc/lpc-male-full.png',
  'reserve/CHARACTER-POOL.json',
])

for (const asset of company.assets ?? []) {
  if (asset.path.startsWith('public/assets/fleet/')) {
    allowedPublicFiles.add(asset.path.slice('public/assets/fleet/'.length))
  }
}
if (scene.output?.startsWith('public/assets/fleet/')) {
  allowedPublicFiles.add(scene.output.slice('public/assets/fleet/'.length))
}
for (const character of reserve.reserve ?? []) {
  for (const pose of Object.values(character.poses ?? {})) {
    if (pose.path?.startsWith('public/assets/fleet/')) {
      allowedPublicFiles.add(pose.path.slice('public/assets/fleet/'.length))
    }
  }
}

const actualPublicFiles = filesBelow(publicFleetRoot).map((path) =>
  normalize(relative(publicFleetRoot, path)),
)
const unexpected = actualPublicFiles.filter((path) => !allowedPublicFiles.has(path))
const missing = [...allowedPublicFiles].filter(
  (path) => !existsSync(resolve(publicFleetRoot, path)),
)
if (unexpected.length) errors.push(`unexpected public runtime files: ${unexpected.join(', ')}`)
if (missing.length) errors.push(`missing allowlisted runtime files: ${missing.join(', ')}`)

const runtimeBytes = actualPublicFiles.reduce(
  (total, path) => total + statSync(resolve(publicFleetRoot, path)).size,
  0,
)
if (runtimeBytes > MAX_RUNTIME_BYTES) {
  errors.push(`runtime assets exceed ${MAX_RUNTIME_BYTES} bytes: ${runtimeBytes}`)
}

if (errors.length) {
  console.error(['Fleet asset verification failed:', ...errors.map((error) => `- ${error}`)].join('\n'))
  process.exit(1)
}

console.log(
  JSON.stringify(
    {
      status: technicalOnly ? 'technical-passed' : 'approved',
      hashesChecked,
      publicFiles: actualPublicFiles.length,
      runtimeBytes,
      maxRuntimeBytes: MAX_RUNTIME_BYTES,
    },
    null,
    2,
  ),
)
