import { devices, expect, test } from '@playwright/test'
import {
  EXPECTED_FLEET_LOAD_JOBS,
  countFleetFixtureJobs,
  makeFleetLoadFixture,
} from './fixtures/fleet-load-fixture.mjs'
import type { Page } from '@playwright/test'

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

async function dismissOverlays(page: Page) {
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
        await page.waitForTimeout(100)
      }
    }
    await page.keyboard.press('Escape').catch(() => undefined)
    if (!acted) break
  }
}

async function waitForCommandCenter(page: Page) {
  const commandCenter = page.getByLabel('Fleet command center')
  await expect(commandCenter).toBeVisible({ timeout: 30_000 })
  await dismissOverlays(page)
  await expect(commandCenter).toBeVisible()
}


test.beforeEach(async ({ page }) => {
  await page.route('**/api/update/status', async (route) => {
    await route.fulfill({ status: 200, json: neutralUpdateStatus })
  })
  await page.goto('/fleet', { waitUntil: 'domcontentloaded' })
  await waitForCommandCenter(page)
})

test('desktop command center exposes keyboard-operable worker roster', async ({
  page,
}) => {
  await expect(page.getByLabel('Fleet command center')).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'AI FLEET OFFICE' }),
  ).toBeVisible()
  const roster = page.getByLabel('Worker roster')
  await expect(roster).toBeVisible()

  const workerButtons = roster.getByRole('button')
  expect(await workerButtons.count()).toBeGreaterThan(0)
  await workerButtons.first().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Worker inspector')).toBeVisible()

  const fullScreen = page.getByRole('button', {
    name: /full.?screen|focus mode/i,
  })
  await fullScreen.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Fleet command center')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('mobile layout uses room navigation without page-level horizontal overflow', async (
  { browser },
  testInfo,
) => {
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 390, height: 844 },
  })
  const page = await context.newPage()
  const requestedUrls: Array<string> = []
  page.on('request', (request) => requestedUrls.push(request.url()))
  await page.route('**/api/update/status', (route) =>
    route.fulfill({ status: 200, json: neutralUpdateStatus }),
  )

  try {
    const baseURL = String(testInfo.project.use.baseURL)
    await page.goto(new URL('/fleet', baseURL).toString(), {
      waitUntil: 'domcontentloaded',
    })
    await waitForCommandCenter(page)

    await expect(page.getByLabel('Fleet command center')).toBeVisible()
    await expect(page.getByRole('tablist', { name: /room/i })).toBeVisible()
    const campus = page.getByLabel('Pixel Office campus')
    await expect(campus).toBeHidden()
    await expect(campus.locator('canvas')).toHaveCount(0)
    expect(
      requestedUrls.some((url) =>
        /(?:fleet-game|phaser|fleet-office-chatgpt-bg|worker-[^/]+-lpc|\/assets\/fleet\/reserve\/)/i.test(
          url,
        ),
      ),
    ).toBe(false)
    const metrics = await page.evaluate(() => ({
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      touchPoints: navigator.maxTouchPoints,
    }))
    expect(metrics.touchPoints).toBeGreaterThan(0)
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.width + 1)
    await page.getByRole('button', { name: 'Explore Campus' }).click()
    await expect(campus).toBeVisible()
    await expect(campus).toBeFocused()
    await expect(campus.locator('canvas')).toBeVisible({ timeout: 30_000 })
    await expect
      .poll(() =>
        requestedUrls.some((url) =>
          /(?:fleet-game|phaser|fleet-office-chatgpt-bg|worker-[^/]+-lpc|\/assets\/fleet\/reserve\/)/i.test(
            url,
          ),
        ),
      )
      .toBe(true)
    const scene = campus.getByRole('img', {
      name: /Company AI Office scene/i,
    })
    const initialScroll = await scene.evaluate((element) => element.scrollLeft)
    await page.getByRole('tab', { name: /^MAC/i }).click()
    await expect
      .poll(() => scene.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(initialScroll + 20)
  } finally {
    await context.close()
  }
})

test('reduced motion keeps all controls available', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForCommandCenter(page)
  await expect(page.getByLabel('Fleet command center')).toBeVisible()
  await expect(page.getByLabel('Worker roster')).toBeVisible()
  const refresh = page.getByRole('button', { name: /refresh/i })
  await expect(refresh).toBeEnabled()
  let releaseRequest: (() => void) | undefined
  let markIntercepted: (() => void) | undefined
  const intercepted = new Promise<void>((resolve) => {
    markIntercepted = resolve
  })
  await page.route('**/api/fleet-state', async (route) => {
    markIntercepted?.()
    await new Promise<void>((resolve) => {
      releaseRequest = resolve
    })
    const response = await route.fetch()
    await route.fulfill({ response })
  })
  await refresh.click()
  await intercepted
  await expect(refresh).toBeDisabled()
  await expect(refresh.locator('svg')).not.toHaveClass(/animate-spin/)
  releaseRequest?.()
  await expect(refresh).toBeEnabled()
})

test('stale node data is disclosed as stale rather than live', async ({
  page,
}) => {
  await page.route('**/api/fleet-state', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.generatedAt = '2026-07-10T00:00:00.000Z'
    json.nodes = json.nodes.map((node: Record<string, unknown>) => ({
      ...node,
      presence: 'stale',
      lastSeen: '2026-07-10T00:00:00.000Z',
      gatewayHealthy: null,
    }))
    await route.fulfill({ response, json })
  })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForCommandCenter(page)
  await expect(page.getByLabel('Fleet command center')).toBeVisible()
  await expect(page.getByText(/stale/i).first()).toBeVisible()
})

test('optional source failure leaves a usable degraded command center', async ({
  page,
}) => {
  await page.route('**/api/company-board-state', (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, error: 'fixture outage' },
    }),
  )
  await page.route('**/api/provider-usage', (route) =>
    route.fulfill({
      status: 503,
      json: { ok: false, error: 'fixture outage' },
    }),
  )
  await page.route('**/api/swarm-health', (route) =>
    route.fulfill({ status: 503, json: { error: 'fixture outage' } }),
  )
  await page.route('**/api/claude-tasks**', (route) =>
    route.fulfill({ status: 503, json: { error: 'fixture outage' } }),
  )

  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForCommandCenter(page)
  await expect(page.getByLabel('Fleet command center')).toBeVisible()
  await expect(page.getByText(/degraded|unavailable/i).first()).toBeVisible()
  await expect(page.getByText(/unavailable swarm, tasks/i).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /refresh/i })).toBeEnabled()
})

test('scheduler progressively renders a 1,152-job response', async (
  { page },
  testInfo,
) => {
  const fixture = makeFleetLoadFixture()
  const fixtureJobCount = countFleetFixtureJobs(fixture)
  expect(fixtureJobCount).toBe(EXPECTED_FLEET_LOAD_JOBS)
  let fulfilledAt = 0
  await page.route('**/api/fleet-state', async (route) => {
    fulfilledAt = Date.now()
    await route.fulfill({ status: 200, json: fixture })
  })

  const reloadStartedAt = Date.now()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForCommandCenter(page)
  await expect(
    page.getByText('LOAD-JOB-mini-0-17', { exact: true }),
  ).toBeAttached()
  const firstSchedulerRowAt = Date.now()
  await expect(
    page.getByText('LOAD-JOB-mini-0-1', { exact: true }),
  ).not.toBeAttached()
  await expect(page.getByText('72 exceptions', { exact: true })).toBeVisible()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
  const settledAt = Date.now()

  const metrics = await page.evaluate(() => ({
    documentNodes: document.querySelectorAll('*').length,
    renderedLoadJobs: (document.body.innerText.match(/LOAD-JOB-/g) ?? [])
      .length,
  }))
  const performanceMetrics = {
    fixtureJobCount,
    responseToFirstSchedulerRowMs:
      firstSchedulerRowAt - (fulfilledAt || reloadStartedAt),
    responseToSettledMs: settledAt - (fulfilledAt || reloadStartedAt),
    ...metrics,
  }
  await testInfo.attach('scheduler-performance.json', {
    body: JSON.stringify(performanceMetrics, null, 2),
    contentType: 'application/json',
  })
  expect(performanceMetrics.responseToFirstSchedulerRowMs).toBeLessThan(10_000)
  expect(performanceMetrics.responseToSettledMs).toBeLessThan(15_000)
  expect(metrics.documentNodes).toBeLessThan(7_000)
  expect(metrics.renderedLoadJobs).toBeLessThanOrEqual(60)

  const showMore = page.getByRole('button', { name: /show \d+ more/i }).first()
  await expect(showMore).toBeEnabled()
  await showMore.click()
  await expect
    .poll(async () =>
      page.evaluate(
        () => (document.body.innerText.match(/LOAD-JOB-/g) ?? []).length,
      ),
    )
    .toBe(metrics.renderedLoadJobs + 20)
})
