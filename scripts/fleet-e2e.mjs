import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../package.json', import.meta.url))
const { chromium } = require('playwright')
const baseUrl =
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

async function dismissGlobalPrompts(page) {
  for (let pass = 0; pass < 4; pass += 1) {
    for (const locator of [
      page.getByRole('button', { name: 'Continue', exact: true }),
      page.getByRole('button', { name: 'Dismiss mobile setup prompt' }),
      page.getByRole('button', { name: 'Dismiss Hermes Agent update' }),
      page.getByRole('button', { name: 'Close menu' }),
    ]) {
      if (await locator.isVisible().catch(() => false)) {
        await locator.click().catch(() => {})
      }
    }
    if (
      await page
        .locator('[aria-label="Fleet command center"]')
        .isVisible()
        .catch(() => false)
    )
      return
    await page.waitForTimeout(1_000)
  }
}

async function openFleet(browser, options) {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  await page.route('**/api/update/status', (route) =>
    route.fulfill({ status: 200, json: neutralUpdateStatus }),
  )
  const errors = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`)
  })
  const response = await page.goto(baseUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 45_000,
  })
  assert.equal(
    response?.status(),
    200,
    `Fleet navigation returned ${response?.status()}`,
  )
  await dismissGlobalPrompts(page)
  await page
    .locator('[aria-label="Fleet command center"]')
    .waitFor({ state: 'visible', timeout: 30_000 })
  return { context, page, errors }
}

const browser = await chromium.launch({ headless: true })
const results = []
try {
  {
    const { context, page, errors } = await openFleet(browser, {
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'no-preference',
    })
    const roster = page.getByRole('list', { name: 'Worker roster' })
    await roster.waitFor({ state: 'visible' })
    const workers = roster.getByRole('button')
    const workerCount = await workers.count()
    assert.ok(
      workerCount >= 3,
      `Expected at least 3 worker controls, found ${workerCount}`,
    )
    await workers.first().focus()
    const firstPressed = await workers.first().getAttribute('aria-pressed')
    await page.keyboard.press('ArrowRight')
    const focusedLabel = await page.evaluate(() =>
      document.activeElement?.getAttribute('aria-label'),
    )
    assert.ok(
      focusedLabel,
      'Arrow navigation must move focus to a labeled worker control',
    )
    assert.equal(
      firstPressed === 'true' || firstPressed === 'false',
      true,
      'Worker controls need aria-pressed',
    )

    const fullscreen = page.getByRole('button', { name: /full.?screen/i })
    await fullscreen.click()
    await page.keyboard.press('Escape')
    await assert.doesNotReject(async () =>
      fullscreen.waitFor({ state: 'visible' }),
    )

    const metrics = await page.evaluate(() => ({
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
      nestedSchedulerScrolls: [
        ...document.querySelectorAll('[aria-label="Scheduler observatory"] *'),
      ].filter((element) => {
        const style = getComputedStyle(element)
        return (
          /(auto|scroll)/.test(style.overflowY) &&
          element.scrollHeight > element.clientHeight + 2
        )
      }).length,
    }))
    assert.equal(
      metrics.overflow,
      false,
      'Desktop must not have document-level horizontal overflow',
    )
    assert.equal(
      metrics.nestedSchedulerScrolls,
      0,
      'Scheduler must not use nested vertical scrolling',
    )
    assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`)
    results.push({ case: 'desktop-accessibility', workerCount, ...metrics })
    await context.close()
  }

  {
    const { context, page, errors } = await openFleet(browser, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    })
    const roomTabs = page.getByRole('tablist', { name: 'Office rooms' })
    await roomTabs.waitFor({ state: 'visible' })
    assert.equal(
      await roomTabs.getByRole('tab').count(),
      3,
      'Mobile must expose three room tabs',
    )
    await roomTabs.getByRole('tab', { name: /Ice/i }).click()
    assert.match(
      (await page.getByRole('tabpanel').innerText()).toLowerCase(),
      /ice/,
      'Selecting the Ice room must update the mobile room panel',
    )
    const explore = page.getByRole('button', { name: /Explore campus/i })
    assert.equal(
      await explore.isVisible(),
      true,
      'Pixel campus must be an explicit mobile secondary action',
    )
    const metrics = await page.evaluate(() => {
      const commandCenter = document.querySelector(
        '[aria-label="Fleet command center"]',
      )
      const continuousFleetAnimations = commandCenter
        ? commandCenter
            .getAnimations({ subtree: true })
            .filter((animation) => {
              const timing = animation.effect?.getComputedTiming()
              return (
                animation.playState === 'running' &&
                (timing?.iterations === Infinity ||
                  (typeof timing?.endTime === 'number' && timing.endTime > 30_000))
              )
            }).length
        : -1
      return {
        overflow:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        undersizedFleetControls: [
          ...document.querySelectorAll(
            '[aria-label="Fleet command center"] button',
          ),
        ].filter((button) => {
          const rect = button.getBoundingClientRect()
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            (rect.width < 44 || rect.height < 44)
          )
        }).length,
        continuousFleetAnimations,
      }
    })
    assert.equal(
      metrics.overflow,
      false,
      'Mobile must not have document-level horizontal overflow',
    )
    assert.equal(
      metrics.undersizedFleetControls,
      0,
      'Fleet controls must meet 44px touch sizing',
    )
    assert.equal(
      metrics.continuousFleetAnimations,
      0,
      'Reduced motion must stop continuous Fleet animations',
    )
    assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`)
    results.push({ case: 'mobile-rooms-reduced-motion', ...metrics })
    await context.close()
  }

  process.stdout.write(
    `${JSON.stringify({ passed: true, results }, null, 2)}\n`,
  )
} finally {
  await browser.close()
}
