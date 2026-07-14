import { gzipSync } from 'node:zlib'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'

const root = process.cwd()
const assetsDirectory = resolve(root, 'dist/client/assets')
const MAX_JS_RAW_BYTES = 1_600_000
const MAX_JS_GZIP_BYTES = 460_000
const MAX_CSS_GZIP_BYTES = 120_000

if (!existsSync(assetsDirectory)) {
  console.error('Bundle budget failed: dist/assets does not exist; run pnpm build first')
  process.exit(1)
}

function filesBelow(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name)
    return entry.isDirectory() ? filesBelow(path) : [path]
  })
}

const records = filesBelow(assetsDirectory)
  .filter((path) => /\.(?:js|css)$/.test(path))
  .map((path) => {
    const contents = readFileSync(path)
    return {
      path: relative(root, path).split(sep).join('/'),
      type: path.endsWith('.js') ? 'js' : 'css',
      rawBytes: statSync(path).size,
      gzipBytes: gzipSync(contents, { level: 9 }).length,
      containsPhaser: path.endsWith('.js') && contents.includes(Buffer.from('Phaser')),
    }
  })

const violations = []
for (const record of records) {
  if (record.type === 'js' && record.rawBytes > MAX_JS_RAW_BYTES) {
    violations.push(`${record.path} raw ${record.rawBytes} > ${MAX_JS_RAW_BYTES}`)
  }
  if (record.type === 'js' && record.gzipBytes > MAX_JS_GZIP_BYTES) {
    violations.push(`${record.path} gzip ${record.gzipBytes} > ${MAX_JS_GZIP_BYTES}`)
  }
  if (record.type === 'css' && record.gzipBytes > MAX_CSS_GZIP_BYTES) {
    violations.push(`${record.path} gzip ${record.gzipBytes} > ${MAX_CSS_GZIP_BYTES}`)
  }
}

if (!records.some((record) => record.containsPhaser)) {
  violations.push('no separately identifiable Phaser chunk found')
}

if (violations.length) {
  console.error(
    ['Bundle budget failed:', ...violations.map((violation) => `- ${violation}`)].join(
      '\n',
    ),
  )
  process.exit(1)
}

console.log(
  JSON.stringify(
    {
      budgets: {
        maxJsRawBytes: MAX_JS_RAW_BYTES,
        maxJsGzipBytes: MAX_JS_GZIP_BYTES,
        maxCssGzipBytes: MAX_CSS_GZIP_BYTES,
      },
      chunks: records.sort((left, right) => right.gzipBytes - left.gzipBytes),
    },
    null,
    2,
  ),
)
