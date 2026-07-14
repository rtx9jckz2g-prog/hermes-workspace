import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import {
  EXPECTED_FLEET_LOAD_JOBS,
  countFleetFixtureJobs,
  makeFleetLoadFixture,
} from '../e2e/fixtures/fleet-load-fixture.mjs'

const require = createRequire(new URL('../package.json', import.meta.url))
const { chromium } = require('playwright')

const baseUrl =
  process.env.FLEET_LOAD_E2E_URL ??
  process.env.FLEET_E2E_URL ??
  process.env.FLEET_URL ??
  'http://127.0.0.1:3000/fleet'

const neutralUpdateStatus = {
  ok: true,
  checkedAt: 0,
  updateAvailable: false,
  pendingReleaseNotes: [],
  products: Object.fromEntries(
    [
      ['workspace', 'Hermes Workspace'],
      ['agent', 'Hermes Agent'],
    ].map(([id, label]) => [
      id,
      {
        id,
        label,
        installKind: 'unknown',
        version: 'test',
        path: null,
        repoPath: null,
        branch: null,
        currentHead: null,
        latestHead: null,
        updateAvailable: false,
        canUpdate: false,
        state: 'current',
        reason: null,
        updateMode: 'manual',
      },
    ]),
  ),
}


async function dismissOverlays(page) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let acted = false
    for (const label of [
      'Maybe Later',
      'Skip Tour',
      'Skip',
      'Close',
      'Continue',
      'Done',
    ]) {
      const button = page
        .getByRole('button', { name: new RegExp(`^${label}$`, 'i') })
        .last()
      if (await button.isVisible().catch(() => false)) {
        await button.click().catch(() => undefined)
        acted = true
        await page.waitForTimeout(150)
      }
    }
    await page.keyboard.press('Escape').catch(() => undefined)
    if (!acted) break
  }
}

const fixture = makeFleetLoadFixture()
const requestedJobs = countFleetFixtureJobs(fixture)
assert.equal(
  requestedJobs,
  EXPECTED_FLEET_LOAD_JOBS,
  'deterministic Fleet fixture must contain exactly 1,152 jobs',
)
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
})
const page = await context.newPage()
let fulfilledAt = 0
let fleetRouteFailure = null
const browserErrors = []
page.on('pageerror', (error) => browserErrors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') browserErrors.push(message.text())
})
page.on('response', (response) => {
  if (response.status() >= 400) {
    browserErrors.push(`${response.status()} ${response.url()}`)
  }
})
await page.route('**/api/update/status', (route) =>
  route.fulfill({ status: 200, json: neutralUpdateStatus }),
)
await page.route('**/api/fleet-state', async (route) => {
  try {
    fulfilledAt = performance.now()
    await route.fulfill({ status: 200, json: fixture })
  } catch (error) {
    fleetRouteFailure = error instanceof Error ? error.message : String(error)
    await route.abort()
  }
})

const startedAt = performance.now()
await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
await dismissOverlays(page)
try {
  await page
    .getByLabel('Fleet command center')
    .waitFor({ state: 'visible', timeout: 60_000 })
  await page
    .getByText('LOAD-JOB-mini-0-17', { exact: true })
    .waitFor({ state: 'attached', timeout: 60_000 })
} catch (error) {
  const bodyText = (await page.locator('body').innerText()).slice(-4000)
  console.error(
    JSON.stringify(
      { fleetRouteFailure, browserErrors, bodyText },
      null,
      2,
    ),
  )
  throw error
}
assert.equal(
  await page.getByText('LOAD-JOB-mini-0-1', { exact: true }).count(),
  0,
  'Normal scheduler rows must remain unmounted before progressive expansion',
)
await page.waitForTimeout(100)
const settledAt = performance.now()
const metrics = await page.evaluate(() => {
  const text = document.body.innerText
  const section = document.querySelector('[aria-label="Scheduler observatory"]')
  return {
    documentNodes: document.querySelectorAll('*').length,
    schedulerNodes: section?.querySelectorAll('*').length ?? null,
    renderedLoadJobs: (text.match(/LOAD-JOB-/g) ?? []).length,
    bodyScrollWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
  }
})
const result = {
  requestedJobs,
  renderMs: Math.round(settledAt - (fulfilledAt || startedAt)),
  totalMs: Math.round(settledAt - startedAt),
  ...metrics,
}
console.log(JSON.stringify(result, null, 2))

assert.ok(
  result.renderMs < 5_000,
  `scheduler render exceeded 5s: ${result.renderMs}ms`,
)
assert.ok(
  result.documentNodes < 7_000,
  `document DOM is unbounded: ${result.documentNodes} nodes`,
)
assert.ok(
  result.renderedLoadJobs <= 60,
  `scheduler mounted ${result.renderedLoadJobs} jobs; expected progressive rendering`,
)
assert.ok(
  result.bodyScrollWidth <= result.viewportWidth + 1,
  `horizontal overflow: ${result.bodyScrollWidth}px > ${result.viewportWidth}px`,
)

await browser.close()
