export const EXPECTED_FLEET_LOAD_JOBS = 3 * 3 * 128

const KINDS = [
  ['hermes-cron', 'Hermes Cron'],
  ['openclaw-cron', 'OpenClaw Cron'],
  ['windows-task-scheduler', 'Windows Task Scheduler'],
]

function makeSchedulers(teamId) {
  return KINDS.map(([kind, label], schedulerIndex) => ({
    kind,
    label,
    status: 'ok',
    collectedAt: '2026-07-14T00:00:00.000Z',
    jobs: Array.from({ length: 128 }, (_, jobIndex) => ({
      id: `LOAD-JOB-${teamId}-${schedulerIndex}-${jobIndex}`,
      name: `LOAD-JOB-${teamId}-${schedulerIndex}-${jobIndex}`,
      teamId,
      scheduler: kind,
      schedule: `*/${(jobIndex % 59) + 1} * * * *`,
      enabled: jobIndex % 11 !== 0,
      state: jobIndex % 17 === 0 ? 'error' : 'scheduled',
      lastRunAt: '2026-07-14T00:00:00.000Z',
      nextRunAt: '2026-07-14T01:00:00.000Z',
      lastStatus: jobIndex % 17 === 0 ? 'error' : 'ok',
    })),
  }))
}

function unavailableUsage() {
  return {
    status: 'unavailable',
    collectedAt: null,
    windowDays: 30,
    provenance: 'unavailable',
    sessions: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    apiCalls: 0,
    models: [],
  }
}

export function makeFleetLoadFixture() {
  const generatedAt = '2026-07-14T00:00:00.000Z'
  const nodes = [
    {
      id: 'mini',
      label: 'Mini local team',
      shortLabel: 'MINI',
      platform: 'macos',
      roomLabel: 'Mini Room',
      accent: 0x49d2de,
    },
    {
      id: 'mac-studio',
      label: 'Mac Studio team',
      shortLabel: 'MAC',
      platform: 'macos',
      roomLabel: 'Mac Room',
      accent: 0x60d192,
    },
    {
      id: 'ice',
      label: 'Ice Windows team',
      shortLabel: 'ICE',
      platform: 'windows',
      roomLabel: 'Ice Room',
      accent: 0xb48def,
    },
  ].map((node) => ({
    ...node,
    presence: 'online',
    lastSeen: generatedAt,
    source: 'snapshot',
    gatewayHealthy: true,
    capabilities: ['fixture'],
    metrics: { cpuPercent: 20, memoryPercent: 30, diskPercent: 40 },
    schedulers: makeSchedulers(node.id),
    usage: unavailableUsage(),
    agents: [
      {
        id: `${node.id}-fixture-worker`,
        label: `${node.shortLabel} Fixture Worker`,
        role: 'Test worker',
        runtime: 'Fixture',
        model: 'fixture-model',
        provider: 'fixture-provider',
        nodeId: node.id,
        activity: 'idle',
        currentTaskId: null,
        capabilities: ['fixture'],
        lastSeen: generatedAt,
      },
    ],
  }))

  return {
    generatedAt,
    snapshotDirectory: '/deterministic/fleet-load-fixture',
    nodes,
    tasks: [],
    lineage: [],
  }
}

export function countFleetFixtureJobs(fixture) {
  return fixture.nodes.reduce(
    (nodeTotal, node) =>
      nodeTotal +
      node.schedulers.reduce(
        (schedulerTotal, scheduler) => schedulerTotal + scheduler.jobs.length,
        0,
      ),
    0,
  )
}
