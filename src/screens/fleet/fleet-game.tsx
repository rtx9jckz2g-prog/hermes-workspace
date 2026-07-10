import { useEffect, useRef } from 'react'
import type Phaser from 'phaser'
import type {
  FleetAgent,
  FleetAgentActivity,
  FleetNodeId,
  FleetState,
} from '@/lib/fleet-types'

type FleetGameProps = {
  state: FleetState
  selectedAgentId: string | null
  onSelectAgent: (agentId: string) => void
}

type AgentVisual = {
  container: Phaser.GameObjects.Container
  sprite: Phaser.GameObjects.Image
  badge: Phaser.GameObjects.Text
  activityIcon: Phaser.GameObjects.Text
  activity: FleetAgentActivity
  nodeId: FleetNodeId
}

type Zone = {
  cx: number
  topY: number
  width: number
  depth: number
  accent: number
  floor: number
  title: string
  subtitle: string
}

const GAME_WIDTH = 1240
const GAME_HEIGHT = 720

const ZONES: Record<FleetNodeId, Zone> = {
  mini: {
    cx: 230,
    topY: 145,
    width: 350,
    depth: 245,
    accent: 0x43dcff,
    floor: 0x21404b,
    title: 'MINI MISSION CONTROL',
    subtitle: 'PM · REVIEW · BROWSER',
  },
  'mac-studio': {
    cx: 620,
    topY: 90,
    width: 360,
    depth: 245,
    accent: 0x76e8ae,
    floor: 0x254638,
    title: 'MAC STUDIO BUILD LAB',
    subtitle: 'CODEX · LOCAL AI · BUILD',
  },
  ice: {
    cx: 1010,
    topY: 145,
    width: 350,
    depth: 245,
    accent: 0xa88cff,
    floor: 0x3b3358,
    title: 'ICE WINDOWS OPS',
    subtitle: 'OPENCLAW · CODEX · TEST',
  },
}

const STATUS_COLORS: Record<string, number> = {
  online: 0x58e6a9,
  stale: 0xffc857,
  offline: 0x71809a,
  unknown: 0x9aa4b8,
}

const ACTIVITY_ICONS: Record<FleetAgentActivity, string> = {
  idle: '•',
  walking: '↗',
  working: '⌨',
  reviewing: '✓',
  blocked: '!',
  resting: 'zZ',
  offline: '×',
}

const ACTIVITY_LABELS: Record<FleetAgentActivity, string> = {
  idle: 'IDLE',
  walking: 'MOVING',
  working: 'WORKING',
  reviewing: 'REVIEW',
  blocked: 'BLOCKED',
  resting: 'BREAK',
  offline: 'OFFLINE',
}

function hashColor(value: string): number {
  const colors = [0x47d7ff, 0x8be0bb, 0xffbf69, 0xa98bff, 0xff7892, 0x64d3c3]
  let hash = 0
  for (const char of value) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0
  return colors[Math.abs(hash) % colors.length]
}

function agentPalette(agent: FleetAgent): {
  body: number
  accent: number
  dark: number
  variant: 'mini' | 'mac' | 'codex' | 'ice' | 'server' | 'worker'
} {
  const id = `${agent.id} ${agent.label}`.toLowerCase()
  if (id.includes('mini') && !id.includes('mini2')) {
    return { body: 0xf4e7c8, accent: 0x44d9ff, dark: 0x18324a, variant: 'mini' }
  }
  if (id.includes('mac-pm') || id.includes('mac pm')) {
    return { body: 0x7de2ad, accent: 0xe8d37b, dark: 0x173b36, variant: 'mac' }
  }
  if (id.includes('codex')) {
    return {
      body: 0xf09a55,
      accent: 0xffd478,
      dark: 0x4d2630,
      variant: 'codex',
    }
  }
  if (id === 'ice' || id.includes(' ice')) {
    return { body: 0xb29cff, accent: 0x78e8ff, dark: 0x302852, variant: 'ice' }
  }
  if (id.includes('ollama') || id.includes('local ai')) {
    return {
      body: 0x6bd8c3,
      accent: 0xb9fff0,
      dark: 0x163a40,
      variant: 'server',
    }
  }
  const color = hashColor(agent.id)
  return { body: color, accent: 0xeefcff, dark: 0x17263e, variant: 'worker' }
}

function agentTextureKey(agent: FleetAgent): string {
  return `fleet-persona-${agent.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function targetFor(
  nodeId: FleetNodeId,
  index: number,
  activity: FleetAgentActivity,
): { x: number; y: number } {
  const zone = ZONES[nodeId]
  const workPositions = [
    { x: zone.cx - 92, y: zone.topY + 139 },
    { x: zone.cx, y: zone.topY + 179 },
    { x: zone.cx + 92, y: zone.topY + 139 },
    { x: zone.cx - 42, y: zone.topY + 207 },
    { x: zone.cx + 54, y: zone.topY + 207 },
  ]
  if (
    activity === 'working' ||
    activity === 'reviewing' ||
    activity === 'blocked'
  ) {
    return workPositions[index % workPositions.length]
  }
  if (activity === 'resting') {
    return { x: zone.cx + 108, y: zone.topY + 210 }
  }
  if (activity === 'offline') {
    return { x: zone.cx - 90 + (index % 3) * 90, y: zone.topY + 236 }
  }
  return {
    x: zone.cx - 96 + (index % 3) * 96,
    y: zone.topY + 82 + Math.floor(index / 3) * 48,
  }
}

export default function FleetGame({
  state,
  selectedAgentId,
  onSelectAgent,
}: FleetGameProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const gameRef = useRef<Phaser.Game | null>(null)
  const stateRef = useRef(state)
  const selectionRef = useRef(selectedAgentId)
  const onSelectRef = useRef(onSelectAgent)

  stateRef.current = state
  selectionRef.current = selectedAgentId
  onSelectRef.current = onSelectAgent

  useEffect(() => {
    let cancelled = false

    void import('phaser').then((module) => {
      if (cancelled || !hostRef.current) return
      const PhaserRuntime = module.default

      class FleetOfficeScene extends PhaserRuntime.Scene {
        private fleet: FleetState = stateRef.current
        private agentVisuals = new Map<string, AgentVisual>()
        private roomStatus = new Map<FleetNodeId, Phaser.GameObjects.Text>()
        private roomCounts = new Map<FleetNodeId, Phaser.GameObjects.Text>()
        private roomGlow = new Map<FleetNodeId, Phaser.GameObjects.Graphics>()
        private lineageLayer?: Phaser.GameObjects.Graphics
        private courierDots: Array<Phaser.GameObjects.Arc> = []

        constructor() {
          super({ key: 'FleetOffice' })
        }

        create() {
          this.cameras.main.setBackgroundColor('#071520')
          this.drawWorld()
          this.syncState(this.fleet)
          this.time.addEvent({
            delay: 4600,
            loop: true,
            callback: () => this.patrolIdleAgents(),
          })
        }

        updateFleet(next: FleetState) {
          this.fleet = next
          if (this.scene.isActive()) this.syncState(next)
        }

        updateSelection(agentId: string | null) {
          for (const [id, visual] of this.agentVisuals) {
            visual.container.setScale(id === agentId ? 1.12 : 1)
            visual.badge.setColor(id === agentId ? '#ffffff' : '#d7e5f1')
          }
        }

        private diamond(
          g: Phaser.GameObjects.Graphics,
          cx: number,
          topY: number,
          width: number,
          depth: number,
          color: number,
          alpha = 1,
        ) {
          g.fillStyle(color, alpha)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(cx, topY),
              new PhaserRuntime.Geom.Point(cx + width / 2, topY + depth / 2),
              new PhaserRuntime.Geom.Point(cx, topY + depth),
              new PhaserRuntime.Geom.Point(cx - width / 2, topY + depth / 2),
            ],
            true,
          )
        }

        private drawWorld() {
          const g = this.add.graphics()
          g.fillStyle(0x071520, 1)
          g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT)

          // Pixel water and distant city lights.
          g.fillStyle(0x0a2430, 1)
          g.fillRect(0, 70, GAME_WIDTH, GAME_HEIGHT - 70)
          for (let y = 90; y < GAME_HEIGHT; y += 28) {
            for (let x = (y / 28) % 2 ? 10 : 28; x < GAME_WIDTH; x += 58) {
              g.fillStyle((x + y) % 3 ? 0x123b48 : 0x165061, 0.42)
              g.fillRect(x, y, 18, 2)
            }
          }
          for (let x = 16; x < GAME_WIDTH; x += 47) {
            const height = 12 + ((x * 7) % 34)
            g.fillStyle(0x0b1a2a, 0.92)
            g.fillRect(x, 40 - height, 24, height)
            g.fillStyle(x % 3 ? 0xffd46f : 0x52dff5, 0.52)
            g.fillRect(x + 6, 29 - height / 3, 3, 3)
            g.fillRect(x + 15, 34 - height / 2, 3, 3)
          }

          g.fillStyle(0x091423, 0.96)
          g.fillRoundedRect(18, 14, GAME_WIDTH - 36, 52, 12)
          g.lineStyle(2, 0x2e6575, 0.75)
          g.strokeRoundedRect(18, 14, GAME_WIDTH - 36, 52, 12)
          this.add.text(40, 29, 'MINISOFT  ·  VIRTUAL AI OFFICE', {
            fontFamily: 'monospace',
            fontSize: '19px',
            color: '#f3fbff',
            fontStyle: 'bold',
          })
          this.add
            .text(
              GAME_WIDTH - 40,
              34,
              'LIVE FLEET  /  OFFLINE-FIRST  /  REAL TASK STATE',
              {
                fontFamily: 'monospace',
                fontSize: '11px',
                color: '#8eb8c5',
              },
            )
            .setOrigin(1, 0)

          this.drawTransferBridges(g)
          this.drawCentralGarden(g)
          this.drawOfficeIsland('mini', g)
          this.drawOfficeIsland('mac-studio', g)
          this.drawOfficeIsland('ice', g)
        }

        private drawTransferBridges(g: Phaser.GameObjects.Graphics) {
          const bridge = (x1: number, y1: number, x2: number, y2: number) => {
            g.lineStyle(17, 0x143d47, 1)
            g.lineBetween(x1, y1, x2, y2)
            g.lineStyle(10, 0x3b6c68, 1)
            g.lineBetween(x1, y1, x2, y2)
            g.lineStyle(2, 0x8fdab4, 0.65)
            g.lineBetween(x1, y1 - 5, x2, y2 - 5)
            for (let t = 0.12; t < 1; t += 0.16) {
              const x = x1 + (x2 - x1) * t
              const y = y1 + (y2 - y1) * t
              g.fillStyle(0xa6f2c8, 0.45)
              g.fillRect(x - 2, y - 2, 4, 4)
            }
          }
          bridge(230, 392, 512, 534)
          bridge(620, 337, 620, 485)
          bridge(1010, 392, 728, 534)
        }

        private drawCentralGarden(g: Phaser.GameObjects.Graphics) {
          this.diamond(g, 620, 470, 350, 168, 0x173c36)
          this.diamond(g, 620, 484, 316, 140, 0x2f7053)
          this.diamond(g, 620, 506, 214, 94, 0xb79e68)

          // Fountain pool and moving glow.
          this.diamond(g, 620, 516, 118, 56, 0x133a4d)
          this.diamond(g, 620, 521, 94, 43, 0x35b7ce)
          g.fillStyle(0xd7f8ff, 0.9)
          g.fillRect(616, 496, 8, 31)
          g.fillStyle(0x7ce9ff, 0.7)
          g.fillRect(607, 506, 5, 18)
          g.fillRect(628, 506, 5, 18)
          const fountainGlow = this.add.circle(620, 519, 22, 0x7deaff, 0.16)
          this.tweens.add({
            targets: fountainGlow,
            scale: 1.35,
            alpha: 0.03,
            yoyo: true,
            repeat: -1,
            duration: 1600,
          })

          // Trees, planters and lamp posts.
          const trees = [
            [500, 513],
            [744, 513],
            [520, 589],
            [720, 589],
            [470, 553],
            [770, 553],
          ]
          for (const [x, y] of trees) this.drawTree(g, x, y)
          for (const x of [548, 692]) {
            g.fillStyle(0x273447, 1)
            g.fillRect(x - 2, 547, 4, 24)
            g.fillStyle(0xffdc84, 1)
            g.fillRect(x - 5, 543, 10, 7)
            g.fillStyle(0xffdc84, 0.1)
            g.fillCircle(x, 548, 18)
          }
          this.add
            .text(620, 606, 'CENTRAL DISPATCH GARDEN', {
              fontFamily: 'monospace',
              fontSize: '11px',
              color: '#b5dbc5',
              fontStyle: 'bold',
              backgroundColor: '#0a1f20cc',
              padding: { x: 8, y: 4 },
            })
            .setOrigin(0.5)
        }

        private drawOfficeIsland(
          nodeId: FleetNodeId,
          g: Phaser.GameObjects.Graphics,
        ) {
          const z = ZONES[nodeId]
          // Floating grass island and stone foundation.
          this.diamond(
            g,
            z.cx,
            z.topY + 8,
            z.width + 40,
            z.depth + 32,
            0x174438,
          )
          this.diamond(
            g,
            z.cx,
            z.topY + 16,
            z.width + 26,
            z.depth + 18,
            0x2f7656,
          )
          const bottomY = z.topY + z.depth + 16
          g.fillStyle(0x16313b, 1)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(
                z.cx - (z.width + 26) / 2,
                z.topY + 16 + (z.depth + 18) / 2,
              ),
              new PhaserRuntime.Geom.Point(z.cx, bottomY + 18),
              new PhaserRuntime.Geom.Point(z.cx, bottomY),
            ],
            true,
          )
          g.fillStyle(0x102a34, 1)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(
                z.cx + (z.width + 26) / 2,
                z.topY + 16 + (z.depth + 18) / 2,
              ),
              new PhaserRuntime.Geom.Point(z.cx, bottomY + 18),
              new PhaserRuntime.Geom.Point(z.cx, bottomY),
            ],
            true,
          )

          // Office floor.
          this.diamond(g, z.cx, z.topY + 24, z.width, z.depth, z.floor)
          g.lineStyle(1, z.accent, 0.13)
          for (let offset = -126; offset <= 126; offset += 42) {
            g.lineBetween(
              z.cx + offset,
              z.topY + 88,
              z.cx + offset + 90,
              z.topY + 133,
            )
            g.lineBetween(
              z.cx + offset,
              z.topY + 176,
              z.cx + offset + 90,
              z.topY + 131,
            )
          }

          // Raised back walls in isometric perspective.
          const left = { x: z.cx - z.width / 2, y: z.topY + 24 + z.depth / 2 }
          const top = { x: z.cx, y: z.topY + 24 }
          const right = { x: z.cx + z.width / 2, y: z.topY + 24 + z.depth / 2 }
          const wallH = 74
          g.fillStyle(0x193446, 0.98)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(left.x, left.y),
              new PhaserRuntime.Geom.Point(top.x, top.y),
              new PhaserRuntime.Geom.Point(top.x, top.y - wallH),
              new PhaserRuntime.Geom.Point(left.x, left.y - wallH),
            ],
            true,
          )
          g.fillStyle(0x112a3e, 0.98)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(top.x, top.y),
              new PhaserRuntime.Geom.Point(right.x, right.y),
              new PhaserRuntime.Geom.Point(right.x, right.y - wallH),
              new PhaserRuntime.Geom.Point(top.x, top.y - wallH),
            ],
            true,
          )
          g.lineStyle(2, z.accent, 0.55)
          g.lineBetween(left.x, left.y - wallH, top.x, top.y - wallH)
          g.lineBetween(top.x, top.y - wallH, right.x, right.y - wallH)

          // Glowing window strips.
          for (let i = 0; i < 4; i += 1) {
            const lx = left.x + 28 + i * 31
            const ly = left.y - wallH + 25 - i * 15.5
            g.fillStyle(z.accent, 0.25)
            g.fillRect(lx, ly, 23, 21)
            const rx = top.x + 20 + i * 31
            const ry = top.y - wallH + 14 + i * 15.5
            g.fillStyle(z.accent, 0.19)
            g.fillRect(rx, ry, 23, 21)
          }

          this.drawFurniture(nodeId, g)
          this.drawIslandDecor(nodeId, g)

          const signY = z.topY - 41
          g.fillStyle(0x071522, 0.96)
          g.fillRoundedRect(z.cx - 128, signY, 256, 38, 8)
          g.lineStyle(2, z.accent, 0.78)
          g.strokeRoundedRect(z.cx - 128, signY, 256, 38, 8)
          this.add
            .text(z.cx, signY + 7, z.title, {
              fontFamily: 'monospace',
              fontSize: '12px',
              color: '#f4fbff',
              fontStyle: 'bold',
            })
            .setOrigin(0.5, 0)
          this.add
            .text(z.cx, signY + 23, z.subtitle, {
              fontFamily: 'monospace',
              fontSize: '8px',
              color: '#84a8b5',
            })
            .setOrigin(0.5, 0)

          const metaY = z.topY + 8
          const status = this.add
            .text(z.cx + 164, metaY, 'UNKNOWN', {
              fontFamily: 'monospace',
              fontSize: '9px',
              color: '#9aa4b8',
              fontStyle: 'bold',
              backgroundColor: '#081522dd',
              padding: { x: 5, y: 3 },
            })
            .setOrigin(1, 0.5)
          this.roomStatus.set(nodeId, status)
          const count = this.add
            .text(z.cx - 164, metaY, '0 AGENTS · 0 TASKS', {
              fontFamily: 'monospace',
              fontSize: '8px',
              color: '#8ba7b2',
              backgroundColor: '#081522dd',
              padding: { x: 5, y: 3 },
            })
            .setOrigin(0, 0.5)
          this.roomCounts.set(nodeId, count)

          const glow = this.add.graphics()
          this.roomGlow.set(nodeId, glow)
        }

        private drawFurniture(
          nodeId: FleetNodeId,
          g: Phaser.GameObjects.Graphics,
        ) {
          const z = ZONES[nodeId]
          const desks = [
            [z.cx - 96, z.topY + 128],
            [z.cx, z.topY + 170],
            [z.cx + 96, z.topY + 128],
          ]
          for (const [x, y] of desks) this.drawDesk(g, x, y, z.accent)

          // Meeting table and seats.
          this.diamond(g, z.cx, z.topY + 192, 92, 42, 0xa27654)
          g.fillStyle(0x26384a, 1)
          for (const [x, y] of [
            [z.cx - 57, z.topY + 211],
            [z.cx + 57, z.topY + 211],
            [z.cx, z.topY + 245],
          ]) {
            g.fillRoundedRect(x - 8, y - 6, 16, 14, 4)
          }

          // Server rack.
          const rackX = z.cx - 135
          const rackY = z.topY + 151
          g.fillStyle(0x101b29, 1)
          g.fillRoundedRect(rackX, rackY, 34, 64, 4)
          g.lineStyle(2, z.accent, 0.5)
          g.strokeRoundedRect(rackX, rackY, 34, 64, 4)
          for (let y = rackY + 10; y < rackY + 54; y += 12) {
            g.fillStyle(0x2d4b60, 1)
            g.fillRect(rackX + 6, y, 22, 7)
            g.fillStyle(y % 3 ? 0x58e6a9 : 0xffc857, 1)
            g.fillRect(rackX + 22, y + 2, 3, 3)
          }
        }

        private drawDesk(
          g: Phaser.GameObjects.Graphics,
          x: number,
          y: number,
          accent: number,
        ) {
          this.diamond(g, x, y, 72, 33, 0x8d684d)
          g.fillStyle(0x513d34, 1)
          g.fillPoints(
            [
              new PhaserRuntime.Geom.Point(x - 36, y + 16),
              new PhaserRuntime.Geom.Point(x, y + 34),
              new PhaserRuntime.Geom.Point(x, y + 42),
              new PhaserRuntime.Geom.Point(x - 36, y + 24),
            ],
            true,
          )
          g.fillStyle(0x09131f, 1)
          g.fillRoundedRect(x - 23, y - 25, 46, 30, 4)
          g.lineStyle(2, accent, 0.75)
          g.strokeRoundedRect(x - 23, y - 25, 46, 30, 4)
          g.fillStyle(accent, 0.7)
          g.fillRect(x - 16, y - 17, 25, 3)
          g.fillRect(x - 16, y - 10, 33, 3)
          g.fillRect(x - 16, y - 3, 18, 3)
        }

        private drawIslandDecor(
          nodeId: FleetNodeId,
          g: Phaser.GameObjects.Graphics,
        ) {
          const z = ZONES[nodeId]
          this.drawTree(g, z.cx - 157, z.topY + 199)
          this.drawTree(g, z.cx + 153, z.topY + 205)
          g.fillStyle(0x75563e, 1)
          g.fillRoundedRect(z.cx + 105, z.topY + 207, 70, 29, 8)
          g.fillStyle(0x3c7160, 1)
          g.fillRoundedRect(z.cx + 111, z.topY + 211, 58, 15, 6)
          g.fillStyle(0xffd477, 1)
          g.fillRect(z.cx + 143, z.topY + 198, 4, 11)
        }

        private drawTree(g: Phaser.GameObjects.Graphics, x: number, y: number) {
          g.fillStyle(0x5d4435, 1)
          g.fillRect(x - 3, y, 6, 17)
          g.fillStyle(0x215f48, 1)
          g.fillCircle(x, y - 8, 16)
          g.fillStyle(0x35a36a, 1)
          g.fillCircle(x - 8, y - 12, 10)
          g.fillCircle(x + 9, y - 13, 11)
          g.fillStyle(0x70d68e, 0.7)
          g.fillRect(x - 10, y - 18, 7, 4)
        }

        private ensurePersonaTexture(agent: FleetAgent) {
          const key = agentTextureKey(agent)
          if (this.textures.exists(key)) return key
          const p = agentPalette(agent)
          const g = this.add.graphics()

          // Shadow-sized original pixel sprite: 30 × 42.
          g.fillStyle(0x07121e, 0.35)
          g.fillEllipse(15, 39, 22, 5)

          if (p.variant === 'mini' || p.variant === 'server') {
            // Mini and local-model workers remain recognizable helper robots.
            g.fillStyle(p.dark, 1)
            g.fillRect(7, 3, 16, 4)
            g.fillStyle(p.body, 1)
            g.fillRect(5, 6, 20, 14)
            g.fillRect(7, 20, 16, 13)
            g.fillStyle(p.dark, 1)
            g.fillRect(8, 10, 5, 5)
            g.fillRect(17, 10, 5, 5)
            g.fillStyle(0xf8ffff, 1)
            g.fillRect(9, 11, 3, 3)
            g.fillRect(18, 11, 3, 3)
            g.fillStyle(p.accent, 1)
            g.fillRect(10, 23, 10, 6)
            g.fillStyle(p.body, 1)
            g.fillRect(2, 21, 5, 9)
            g.fillRect(23, 21, 5, 9)
            g.fillStyle(p.dark, 1)
            g.fillRect(8, 33, 5, 7)
            g.fillRect(17, 33, 5, 7)
            g.fillStyle(p.accent, 1)
            g.fillRect(6, 38, 7, 3)
            g.fillRect(17, 38, 7, 3)

            if (p.variant === 'mini') {
              g.fillStyle(0x44d9ff, 1)
              g.fillRect(13, 0, 4, 4)
              g.fillRect(1, 23, 2, 5)
              g.fillRect(27, 23, 2, 5)
              g.fillStyle(0xffd776, 1)
              g.fillRect(12, 24, 2, 2)
              g.fillRect(16, 24, 2, 2)
              g.fillRect(14, 22, 2, 6)
            } else {
              g.fillStyle(0xb9fff0, 1)
              for (let y = 23; y < 31; y += 4) g.fillRect(10, y, 10, 2)
            }
          } else {
            // Human-like game characters make PM, Codex, Ice and workers readable
            // as different roles instead of palette-swapped robots.
            const skin = p.variant === 'ice' ? 0xf0d5cf : 0xecc39f
            g.fillStyle(p.dark, 1)
            g.fillRect(7, 2, 16, 5)
            g.fillRect(5, 6, 20, 5)
            g.fillStyle(skin, 1)
            g.fillRect(7, 8, 16, 12)
            g.fillStyle(p.dark, 1)
            g.fillRect(9, 12, 3, 3)
            g.fillRect(18, 12, 3, 3)
            g.fillStyle(0xffffff, 1)
            g.fillRect(10, 12, 1, 1)
            g.fillRect(19, 12, 1, 1)
            g.fillStyle(0xb06f64, 1)
            g.fillRect(13, 17, 4, 1)

            g.fillStyle(p.body, 1)
            g.fillRect(6, 20, 18, 14)
            g.fillRect(2, 22, 5, 10)
            g.fillRect(23, 22, 5, 10)
            g.fillStyle(p.accent, 1)
            g.fillRect(12, 21, 6, 3)
            g.fillStyle(p.dark, 1)
            g.fillRect(8, 34, 5, 6)
            g.fillRect(17, 34, 5, 6)
            g.fillStyle(p.accent, 1)
            g.fillRect(6, 39, 7, 3)
            g.fillRect(17, 39, 7, 3)

            if (p.variant === 'codex') {
              // Hoodie + coding headset.
              g.fillStyle(0x4d2630, 1)
              g.fillRect(4, 5, 3, 13)
              g.fillRect(23, 5, 3, 13)
              g.fillRect(3, 7, 2, 9)
              g.fillRect(25, 7, 2, 9)
              g.fillStyle(0xffd478, 1)
              g.fillRect(24, 16, 4, 2)
            } else if (p.variant === 'ice') {
              // Violet hair + cyan scarf.
              g.fillStyle(0x6f5bb9, 1)
              g.fillRect(5, 4, 20, 5)
              g.fillRect(4, 8, 4, 11)
              g.fillRect(22, 8, 4, 11)
              g.fillStyle(0x78e8ff, 1)
              g.fillRect(5, 19, 20, 4)
              g.fillRect(21, 22, 4, 9)
            } else if (p.variant === 'mac') {
              // Engineer cap + one-sided headset.
              g.fillStyle(0xe8d37b, 1)
              g.fillRect(5, 2, 20, 4)
              g.fillRect(19, 6, 8, 2)
              g.fillStyle(0x173b36, 1)
              g.fillRect(24, 8, 3, 10)
              g.fillRect(25, 17, 4, 2)
            } else {
              g.fillStyle(p.accent, 1)
              g.fillRect(12, 1, 6, 3)
            }
          }

          g.generateTexture(key, 30, 42)
          g.destroy()
          return key
        }

        private syncState(next: FleetState) {
          for (const node of next.nodes) {
            const color = STATUS_COLORS[node.presence]
            this.roomStatus.get(node.id)?.setText(node.presence.toUpperCase())
            this.roomStatus
              .get(node.id)
              ?.setColor(`#${color.toString(16).padStart(6, '0')}`)
            const nodeTasks = next.tasks.filter(
              (task) => task.nodeId === node.id && task.status !== 'done',
            )
            this.roomCounts
              .get(node.id)
              ?.setText(
                `${node.agents.length} AGENTS · ${nodeTasks.length} TASKS`,
              )
            const glow = this.roomGlow.get(node.id)
            if (glow) {
              glow.clear()
              glow.lineStyle(3, color, node.presence === 'online' ? 0.42 : 0.12)
              const z = ZONES[node.id]
              glow.strokePoints(
                [
                  new PhaserRuntime.Geom.Point(z.cx, z.topY + 7),
                  new PhaserRuntime.Geom.Point(
                    z.cx + (z.width + 42) / 2,
                    z.topY + 7 + (z.depth + 34) / 2,
                  ),
                  new PhaserRuntime.Geom.Point(z.cx, z.topY + z.depth + 41),
                  new PhaserRuntime.Geom.Point(
                    z.cx - (z.width + 42) / 2,
                    z.topY + 7 + (z.depth + 34) / 2,
                  ),
                ],
                true,
              )
            }
          }

          const liveIds = new Set(
            next.nodes.flatMap((node) => node.agents.map((agent) => agent.id)),
          )
          for (const [id, visual] of this.agentVisuals) {
            if (!liveIds.has(id)) {
              visual.container.destroy(true)
              this.agentVisuals.delete(id)
            }
          }
          for (const node of next.nodes) {
            node.agents.forEach((agent, index) =>
              this.upsertAgent(agent, index),
            )
          }
          this.drawLineage(next)
          this.updateSelection(selectionRef.current)
        }

        private upsertAgent(agent: FleetAgent, index: number) {
          const target = targetFor(agent.nodeId, index, agent.activity)
          const existing = this.agentVisuals.get(agent.id)
          if (existing) {
            existing.activity = agent.activity
            existing.nodeId = agent.nodeId
            existing.badge.setText(ACTIVITY_LABELS[agent.activity])
            existing.activityIcon.setText(ACTIVITY_ICONS[agent.activity])
            this.tweens.killTweensOf(existing.container)
            this.tweens.add({
              targets: existing.container,
              x: target.x,
              y: target.y,
              duration: 900,
              ease: 'Sine.easeInOut',
              onComplete: () => this.animateAgent(existing),
            })
            this.animateAgent(existing)
            return
          }

          const key = this.ensurePersonaTexture(agent)
          const sprite = this.add.image(0, 0, key).setScale(1.35)
          const displayLabel =
            agent.label.length > 14
              ? `${agent.label.slice(0, 13)}…`
              : agent.label
          const label = this.add
            .text(0, 35, displayLabel, {
              fontFamily: 'monospace',
              fontSize: '9px',
              color: '#f2f8ff',
              fontStyle: 'bold',
              backgroundColor: '#07121edd',
              padding: { x: 5, y: 2 },
            })
            .setOrigin(0.5, 0)
          const badge = this.add
            .text(0, -34, ACTIVITY_LABELS[agent.activity], {
              fontFamily: 'monospace',
              fontSize: '8px',
              color: '#d7e5f1',
              fontStyle: 'bold',
              backgroundColor: '#0b1d2bee',
              padding: { x: 5, y: 2 },
            })
            .setOrigin(0.5)
          const activityIcon = this.add
            .text(22, -19, ACTIVITY_ICONS[agent.activity], {
              fontFamily: 'monospace',
              fontSize: '10px',
              color: '#ffe08a',
              fontStyle: 'bold',
              backgroundColor: '#172333ee',
              padding: { x: 4, y: 2 },
            })
            .setOrigin(0.5)
          const container = this.add
            .container(target.x, target.y, [sprite, label, badge, activityIcon])
            .setSize(66, 92)
            .setInteractive({ useHandCursor: true })
          container.on('pointerdown', () => onSelectRef.current(agent.id))
          container.on('pointerover', () => container.setScale(1.1))
          container.on('pointerout', () =>
            container.setScale(selectionRef.current === agent.id ? 1.12 : 1),
          )

          const visual: AgentVisual = {
            container,
            sprite,
            badge,
            activityIcon,
            activity: agent.activity,
            nodeId: agent.nodeId,
          }
          this.agentVisuals.set(agent.id, visual)
          this.animateAgent(visual)
        }

        private animateAgent(visual: AgentVisual) {
          this.tweens.killTweensOf(visual.sprite)
          visual.sprite.clearTint()
          visual.container.setAlpha(visual.activity === 'offline' ? 0.38 : 1)
          visual.activityIcon.setColor(
            visual.activity === 'blocked' ? '#ff7888' : '#ffe08a',
          )

          if (visual.activity === 'offline') return
          if (visual.activity === 'working') {
            this.tweens.add({
              targets: visual.sprite,
              y: -3,
              angle: 2,
              duration: 180,
              yoyo: true,
              repeat: -1,
            })
          } else if (visual.activity === 'reviewing') {
            this.tweens.add({
              targets: visual.sprite,
              x: 2,
              duration: 420,
              yoyo: true,
              repeat: -1,
            })
          } else if (visual.activity === 'resting') {
            visual.sprite.setAngle(10)
            this.tweens.add({
              targets: visual.sprite,
              y: 2,
              duration: 900,
              yoyo: true,
              repeat: -1,
            })
          } else if (visual.activity === 'blocked') {
            visual.sprite.setTint(0xff8b96)
            this.tweens.add({
              targets: visual.sprite,
              alpha: 0.55,
              duration: 480,
              yoyo: true,
              repeat: -1,
            })
          } else {
            this.tweens.add({
              targets: visual.sprite,
              y: -2,
              duration: 820,
              yoyo: true,
              repeat: -1,
            })
          }
        }

        private patrolIdleAgents() {
          for (const visual of this.agentVisuals.values()) {
            if (visual.activity !== 'idle') continue
            const dx = PhaserRuntime.Math.Between(-14, 14)
            const dy = PhaserRuntime.Math.Between(-7, 7)
            this.tweens.add({
              targets: visual.container,
              x: visual.container.x + dx,
              y: visual.container.y + dy,
              duration: 850,
              yoyo: true,
              ease: 'Sine.easeInOut',
            })
          }
        }

        private drawLineage(next: FleetState) {
          this.lineageLayer?.destroy()
          this.courierDots.forEach((dot) => dot.destroy())
          this.courierDots = []
          const layer = this.add.graphics()
          this.lineageLayer = layer
          for (const edge of next.lineage.filter(
            (item) => item.fromNodeId !== item.toNodeId,
          )) {
            const from = ZONES[edge.fromNodeId]
            const to = ZONES[edge.toNodeId]
            const fromY = from.topY + from.depth + 6
            const toY = to.topY + to.depth + 6
            layer.lineStyle(3, 0xffd46f, 0.74)
            layer.lineBetween(from.cx, fromY, 620, 550)
            layer.lineBetween(620, 550, to.cx, toY)
            const dot = this.add.circle(from.cx, fromY, 6, 0xffefaa)
            this.courierDots.push(dot)
            this.tweens.add({
              targets: dot,
              x: 620,
              y: 550,
              duration: 1300,
              yoyo: true,
              repeat: -1,
              ease: 'Sine.easeInOut',
            })
          }
        }
      }

      const game = new PhaserRuntime.Game({
        type: PhaserRuntime.AUTO,
        parent: hostRef.current,
        width: GAME_WIDTH,
        height: GAME_HEIGHT,
        backgroundColor: '#071520',
        pixelArt: true,
        antialias: false,
        render: { roundPixels: true },
        scale: {
          mode: PhaserRuntime.Scale.FIT,
          autoCenter: PhaserRuntime.Scale.CENTER_HORIZONTALLY,
          width: GAME_WIDTH,
          height: GAME_HEIGHT,
        },
        scene: FleetOfficeScene,
      })
      game.canvas.style.setProperty('display', 'block')
      game.canvas.style.setProperty('width', '100%', 'important')
      game.canvas.style.setProperty('height', 'auto', 'important')
      game.canvas.style.setProperty('max-width', '100%', 'important')
      gameRef.current = game
    })

    return () => {
      cancelled = true
      gameRef.current?.destroy(true)
      gameRef.current = null
    }
  }, [])

  useEffect(() => {
    const scene = gameRef.current?.scene.getScene('FleetOffice') as
      | { updateFleet?: (next: FleetState) => void }
      | undefined
    scene?.updateFleet?.(state)
  }, [state])

  useEffect(() => {
    const scene = gameRef.current?.scene.getScene('FleetOffice') as
      | { updateSelection?: (agentId: string | null) => void }
      | undefined
    scene?.updateSelection?.(selectedAgentId)
  }, [selectedAgentId])

  return (
    <div
      ref={hostRef}
      className="h-full min-h-[420px] w-full min-w-0 max-w-full overflow-hidden rounded-2xl bg-[#071520]"
    />
  )
}
