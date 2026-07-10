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
  activity: FleetAgentActivity
  nodeId: FleetNodeId
}

const GAME_WIDTH = 1240
const GAME_HEIGHT = 720

const ROOMS: Record<
  FleetNodeId,
  { x: number; y: number; w: number; h: number; centerX: number }
> = {
  mini: { x: 24, y: 92, w: 372, h: 548, centerX: 210 },
  'mac-studio': { x: 434, y: 92, w: 372, h: 548, centerX: 620 },
  ice: { x: 844, y: 92, w: 372, h: 548, centerX: 1030 },
}

const STATUS_COLORS: Record<string, number> = {
  online: 0x50e3a4,
  stale: 0xffc857,
  offline: 0x6f7b93,
  unknown: 0x9aa4b8,
}

function hashColor(value: string): number {
  const colors = [
    0x47d7ff, 0x8be0bb, 0xffbf69, 0xa98bff, 0xff7892, 0x64d3c3, 0xf2a7ff,
  ]
  let hash = 0
  for (const char of value) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0
  return colors[Math.abs(hash) % colors.length]
}

function activityLabel(activity: FleetAgentActivity): string {
  const labels: Record<FleetAgentActivity, string> = {
    idle: 'IDLE',
    walking: 'MOVING',
    working: 'WORK',
    reviewing: 'REVIEW',
    blocked: 'BLOCKED',
    resting: 'BREAK',
    offline: 'OFFLINE',
  }
  return labels[activity]
}

function activityTarget(
  nodeId: FleetNodeId,
  index: number,
  activity: FleetAgentActivity,
): { x: number; y: number } {
  const room = ROOMS[nodeId]
  const deskX = room.x + 78 + (index % 3) * 100
  if (
    activity === 'working' ||
    activity === 'reviewing' ||
    activity === 'blocked'
  ) {
    return { x: deskX, y: 344 + Math.floor(index / 3) * 92 }
  }
  if (activity === 'resting') {
    return { x: room.x + room.w - 74, y: room.y + room.h - 74 }
  }
  if (activity === 'offline') {
    return { x: room.x + 74 + (index % 3) * 92, y: room.y + room.h - 66 }
  }
  return {
    x: room.x + 72 + (index % 3) * 104,
    y: 242 + Math.floor(index / 3) * 76,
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
      const Phaser = module.default

      class FleetOfficeScene extends Phaser.Scene {
        private fleet: FleetState = stateRef.current
        private agentVisuals = new Map<string, AgentVisual>()
        private roomStatus = new Map<FleetNodeId, Phaser.GameObjects.Text>()
        private roomCounts = new Map<FleetNodeId, Phaser.GameObjects.Text>()
        private lineageLayer?: Phaser.GameObjects.Graphics
        private courierDots: Array<Phaser.GameObjects.Arc> = []

        constructor() {
          super({ key: 'FleetOffice' })
        }

        create() {
          this.cameras.main.setBackgroundColor('#08101f')
          this.drawWorld()
          this.createRobotTextures()
          this.syncState(this.fleet)
          this.scale.on('resize', () =>
            this.cameras.main.centerOn(GAME_WIDTH / 2, GAME_HEIGHT / 2),
          )
        }

        updateFleet(next: FleetState) {
          this.fleet = next
          if (this.scene.isActive()) this.syncState(next)
        }

        updateSelection(agentId: string | null) {
          for (const [id, visual] of this.agentVisuals) {
            visual.container.setScale(id === agentId ? 1.1 : 1)
            visual.badge.setColor(id === agentId ? '#ffffff' : '#c7d3ea')
          }
        }

        private drawWorld() {
          const g = this.add.graphics()
          g.fillStyle(0x08101f, 1)
          g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT)

          // Header skyline and title strip.
          g.fillStyle(0x0d1b31, 1)
          g.fillRoundedRect(24, 20, GAME_WIDTH - 48, 54, 14)
          g.lineStyle(2, 0x243a58, 1)
          g.strokeRoundedRect(24, 20, GAME_WIDTH - 48, 54, 14)
          this.add.text(48, 36, 'MINISOFT  ·  AI FLEET OFFICE', {
            fontFamily: 'monospace',
            fontSize: '20px',
            color: '#eef7ff',
            fontStyle: 'bold',
          })
          this.add
            .text(
              GAME_WIDTH - 48,
              40,
              'LIVE  ·  LAST-KNOWN  ·  OFFLINE-FIRST',
              {
                fontFamily: 'monospace',
                fontSize: '12px',
                color: '#8fa7c6',
              },
            )
            .setOrigin(1, 0)

          this.drawRoom('mini', 'MISSION CONTROL', 0x46d9ff)
          this.drawRoom('mac-studio', 'BUILD LAB', 0x82e7bd)
          this.drawRoom('ice', 'WINDOWS OPS', 0xa58bff)

          // Central transfer rails joining the three rooms.
          g.lineStyle(3, 0x2d496d, 0.9)
          g.lineBetween(210, 662, 1030, 662)
          for (let x = 228; x < 1012; x += 28) {
            g.fillStyle(0x2d496d, 0.8)
            g.fillRect(x, 658, 13, 7)
          }
          this.add
            .text(
              GAME_WIDTH / 2,
              674,
              'TASK TRANSFER RAIL  ·  CLICK AN AGENT FOR EXECUTION DETAILS',
              {
                fontFamily: 'monospace',
                fontSize: '11px',
                color: '#6f88aa',
              },
            )
            .setOrigin(0.5, 0)
        }

        private drawRoom(nodeId: FleetNodeId, title: string, accent: number) {
          const room = ROOMS[nodeId]
          const g = this.add.graphics()
          g.fillStyle(0x101d32, 1)
          g.fillRoundedRect(room.x, room.y, room.w, room.h, 18)
          g.lineStyle(2, accent, 0.42)
          g.strokeRoundedRect(room.x, room.y, room.w, room.h, 18)

          // Floor tiles.
          g.lineStyle(1, 0x20334f, 0.42)
          for (let x = room.x + 18; x < room.x + room.w - 8; x += 28) {
            g.lineBetween(x, room.y + 58, x, room.y + room.h - 16)
          }
          for (let y = room.y + 58; y < room.y + room.h - 8; y += 28) {
            g.lineBetween(room.x + 12, y, room.x + room.w - 12, y)
          }

          // Header band.
          g.fillStyle(accent, 0.13)
          g.fillRoundedRect(room.x + 10, room.y + 10, room.w - 20, 42, 10)
          this.add.text(room.x + 24, room.y + 22, title, {
            fontFamily: 'monospace',
            fontSize: '15px',
            color: '#f1f8ff',
            fontStyle: 'bold',
          })
          const status = this.add
            .text(room.x + room.w - 24, room.y + 23, 'UNKNOWN', {
              fontFamily: 'monospace',
              fontSize: '11px',
              color: '#9aa4b8',
              fontStyle: 'bold',
            })
            .setOrigin(1, 0)
          this.roomStatus.set(nodeId, status)

          // Three workstations with real game objects.
          for (let i = 0; i < 3; i += 1) {
            const dx = room.x + 46 + i * 102
            const dy = room.y + 240
            g.fillStyle(0x263b56, 1)
            g.fillRoundedRect(dx, dy, 82, 42, 6)
            g.fillStyle(0x07101c, 1)
            g.fillRoundedRect(dx + 12, dy - 30, 58, 34, 4)
            g.lineStyle(2, accent, 0.55)
            g.strokeRoundedRect(dx + 12, dy - 30, 58, 34, 4)
            g.fillStyle(accent, 0.5)
            g.fillRect(dx + 19, dy - 22, 32, 3)
            g.fillRect(dx + 19, dy - 15, 42, 3)
          }

          // Review table.
          g.fillStyle(0x1b2c46, 1)
          g.fillRoundedRect(room.x + 46, room.y + 376, room.w - 92, 68, 28)
          g.lineStyle(2, 0xf5c86a, 0.3)
          g.strokeRoundedRect(room.x + 46, room.y + 376, room.w - 92, 68, 28)
          this.add
            .text(room.centerX, room.y + 397, 'REVIEW TABLE', {
              fontFamily: 'monospace',
              fontSize: '10px',
              color: '#8fa7c6',
            })
            .setOrigin(0.5)

          // Lounge corner.
          g.fillStyle(0x173e43, 0.95)
          g.fillRoundedRect(
            room.x + room.w - 106,
            room.y + room.h - 94,
            76,
            52,
            10,
          )
          g.fillStyle(0x2b6a69, 0.8)
          g.fillRoundedRect(
            room.x + room.w - 98,
            room.y + room.h - 86,
            60,
            24,
            7,
          )
          this.add
            .text(room.x + room.w - 68, room.y + room.h - 50, 'BREAK', {
              fontFamily: 'monospace',
              fontSize: '9px',
              color: '#6faaa9',
            })
            .setOrigin(0.5)

          // Plant / server tower decorations.
          g.fillStyle(0x34516e, 1)
          g.fillRoundedRect(room.x + 24, room.y + room.h - 102, 44, 72, 6)
          g.fillStyle(accent, 0.38)
          for (
            let y = room.y + room.h - 91;
            y < room.y + room.h - 45;
            y += 13
          ) {
            g.fillCircle(room.x + 36, y, 3)
            g.fillRect(room.x + 45, y - 2, 13, 4)
          }

          const count = this.add.text(
            room.x + 24,
            room.y + 66,
            '0 AGENTS  ·  0 TASKS',
            {
              fontFamily: 'monospace',
              fontSize: '10px',
              color: '#758dab',
            },
          )
          this.roomCounts.set(nodeId, count)
        }

        private createRobotTextures() {
          const colors = [
            0x47d7ff, 0x8be0bb, 0xffbf69, 0xa98bff, 0xff7892, 0x64d3c3,
            0xf2a7ff,
          ]
          for (const color of colors) {
            const key = `fleet-robot-${color.toString(16)}`
            if (this.textures.exists(key)) continue
            const g = this.add.graphics()
            g.fillStyle(0x172238, 1)
            g.fillRect(7, 0, 10, 3)
            g.fillStyle(color, 1)
            g.fillRect(5, 3, 14, 4)
            g.fillRect(3, 7, 18, 12)
            g.fillStyle(0x08101f, 1)
            g.fillRect(6, 10, 4, 4)
            g.fillRect(14, 10, 4, 4)
            g.fillStyle(0xeefcff, 1)
            g.fillRect(7, 11, 2, 2)
            g.fillRect(15, 11, 2, 2)
            g.fillStyle(color, 0.9)
            g.fillRect(5, 20, 14, 9)
            g.fillRect(1, 21, 4, 6)
            g.fillRect(19, 21, 4, 6)
            g.fillStyle(0xb8c7d9, 1)
            g.fillRect(7, 29, 4, 5)
            g.fillRect(13, 29, 4, 5)
            g.generateTexture(key, 24, 34)
            g.destroy()
          }
        }

        private syncState(next: FleetState) {
          for (const node of next.nodes) {
            const statusText = this.roomStatus.get(node.id)
            statusText?.setText(node.presence.toUpperCase())
            statusText?.setColor(
              `#${STATUS_COLORS[node.presence].toString(16).padStart(6, '0')}`,
            )
            const nodeTasks = next.tasks.filter(
              (task) => task.nodeId === node.id && task.status !== 'done',
            )
            this.roomCounts
              .get(node.id)
              ?.setText(
                `${node.agents.length} AGENTS  ·  ${nodeTasks.length} TASKS`,
              )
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
          const target = activityTarget(agent.nodeId, index, agent.activity)
          const existing = this.agentVisuals.get(agent.id)
          if (existing) {
            existing.activity = agent.activity
            existing.nodeId = agent.nodeId
            existing.badge.setText(activityLabel(agent.activity))
            existing.badge.setColor(
              agent.activity === 'blocked' ? '#ff7b88' : '#c7d3ea',
            )
            existing.container.setAlpha(agent.activity === 'offline' ? 0.35 : 1)
            this.tweens.killTweensOf(existing.container)
            this.tweens.add({
              targets: existing.container,
              x: target.x,
              y: target.y,
              duration: existing.container.x === target.x ? 250 : 850,
              ease: 'Sine.easeInOut',
            })
            return
          }

          const color = hashColor(agent.id)
          const sprite = this.add
            .image(0, 0, `fleet-robot-${color.toString(16)}`)
            .setScale(1.62)
          const displayLabel =
            agent.label.length > 12
              ? `${agent.label.slice(0, 11)}…`
              : agent.label
          const label = this.add
            .text(0, 37, displayLabel, {
              fontFamily: 'monospace',
              fontSize: '10px',
              color: '#e7f1ff',
              backgroundColor: '#0a1425cc',
              padding: { x: 5, y: 2 },
            })
            .setOrigin(0.5, 0)
          const badge = this.add
            .text(0, -34, activityLabel(agent.activity), {
              fontFamily: 'monospace',
              fontSize: '8px',
              color: '#c7d3ea',
              backgroundColor: '#111f36ee',
              padding: { x: 4, y: 2 },
            })
            .setOrigin(0.5)
          const statusDot = this.add.circle(
            17,
            -21,
            4,
            STATUS_COLORS[agent.activity === 'offline' ? 'offline' : 'online'],
          )
          const container = this.add
            .container(target.x, target.y, [sprite, label, badge, statusDot])
            .setSize(60, 86)
            .setInteractive({ useHandCursor: true })
            .setAlpha(agent.activity === 'offline' ? 0.35 : 1)
          container.on('pointerdown', () => onSelectRef.current(agent.id))
          container.on('pointerover', () => container.setScale(1.08))
          container.on('pointerout', () =>
            container.setScale(selectionRef.current === agent.id ? 1.1 : 1),
          )

          if (agent.activity !== 'offline') {
            this.tweens.add({
              targets: sprite,
              y: -3,
              duration: agent.activity === 'working' ? 260 : 720,
              yoyo: true,
              repeat: -1,
              ease: 'Sine.easeInOut',
            })
          }
          if (agent.activity === 'working') {
            this.tweens.add({
              targets: sprite,
              angle: 2,
              duration: 150,
              yoyo: true,
              repeat: -1,
            })
          }
          this.agentVisuals.set(agent.id, {
            container,
            sprite,
            badge,
            activity: agent.activity,
            nodeId: agent.nodeId,
          })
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
            const from = ROOMS[edge.fromNodeId]
            const to = ROOMS[edge.toNodeId]
            const y = 662
            layer.lineStyle(2, 0xf5c86a, 0.6)
            layer.lineBetween(from.centerX, y, to.centerX, y)
            const dot = this.add.circle(from.centerX, y, 5, 0xffdf8a)
            this.courierDots.push(dot)
            this.tweens.add({
              targets: dot,
              x: to.centerX,
              duration: 2200,
              repeat: -1,
              delay: Math.random() * 900,
              ease: 'Sine.easeInOut',
            })
          }
        }
      }

      const game = new Phaser.Game({
        type: Phaser.AUTO,
        parent: hostRef.current,
        width: GAME_WIDTH,
        height: GAME_HEIGHT,
        backgroundColor: '#08101f',
        pixelArt: true,
        antialias: false,
        render: { roundPixels: true },
        scale: {
          mode: Phaser.Scale.FIT,
          autoCenter: Phaser.Scale.CENTER_HORIZONTALLY,
          width: GAME_WIDTH,
          height: GAME_HEIGHT,
        },
        scene: FleetOfficeScene,
      })
      // Phaser's intrinsic 1240px canvas can become a grid min-content width on
      // narrow screens. Pin the display size to the responsive host while
      // preserving the internal pixel-art resolution and pointer scaling.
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
      className="h-full min-h-[420px] w-full min-w-0 max-w-full overflow-hidden rounded-2xl bg-[#08101f]"
    />
  )
}
