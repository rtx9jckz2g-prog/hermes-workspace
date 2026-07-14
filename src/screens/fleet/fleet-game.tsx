import { useEffect, useRef } from 'react'
import { reserveTextureKey } from './reserve-character-pool'
import { planFleetAssets, selectFleetTexture } from './fleet-assets'
import { layoutFleetWorkers } from './fleet-layout'
import { fleetMotionPolicy } from './fleet-motion'
import type {
  ReserveAssignment,
  ReserveCharacterId,
} from './reserve-character-pool'
import type { CompanyWorkerTexture } from './company-worker-texture'
import type Phaser from 'phaser'
import type {
  FleetAgent,
  FleetAgentActivity,
  FleetNodeId,
  FleetState,
} from '@/lib/fleet-types'
import { isTerminalFleetTaskStatus } from '@/lib/fleet-state'

type FleetGameProps = {
  state: FleetState
  selectedNodeId: FleetNodeId
  selectedAgentId: string | null
  onSelectAgent: (agentId: string) => void
  reducedMotion?: boolean
}

type AgentVisual = {
  container: Phaser.GameObjects.Container
  sprite: Phaser.GameObjects.Sprite
  ring: Phaser.GameObjects.Ellipse
  name: Phaser.GameObjects.Text
  taskBadge: Phaser.GameObjects.Text
  dot: Phaser.GameObjects.Arc
  activity: FleetAgentActivity
  nodeId: FleetNodeId
  texture: string
  reserveCharacterId?: ReserveCharacterId
}

function workstreamFor(agent: FleetAgent): string {
  if (agent.id === 'mini') return 'PAGE OPS'
  if (agent.nodeId === 'mac-studio') return 'STOCK TRADING'
  if (agent.id === 'ice-page-ops') return 'PAGE OPS SUPPORT'
  if (agent.nodeId === 'ice') return 'STOCK TRADING'
  return agent.role.replaceAll('-', ' ').toUpperCase()
}

const GAME_WIDTH = 1240
const GAME_HEIGHT = 720
const PANEL_WIDTH = 190
const WALK_ROWS = { up: 8, left: 9, down: 10, right: 11 } as const
const ACTION_ROWS = { computer: 0, idle: 1 } as const
const ACTIVITY_COLORS: Record<FleetAgentActivity, number> = {
  unknown: 0x88939c,
  idle: 0x5cdb97,
  walking: 0x7bd8f3,
  working: 0x4acbe6,
  reviewing: 0xf4c053,
  blocked: 0xef5f6b,
  resting: 0xb08def,
  offline: 0x69757f,
}
const NODE_COLORS: Record<FleetNodeId, number> = {
  mini: 0x49d2de,
  'mac-studio': 0x60d192,
  ice: 0xb48def,
}
const NODE_TEXT_COLORS: Record<FleetNodeId, string> = {
  mini: '#62d8e3',
  'mac-studio': '#72dda2',
  ice: '#c19cf2',
}
function displayName(value: string, max = 19): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

export default function FleetGame({
  state,
  selectedNodeId,
  selectedAgentId,
  onSelectAgent,
  reducedMotion = false,
}: FleetGameProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const gameRef = useRef<Phaser.Game | null>(null)
  const stateRef = useRef(state)
  const selectionRef = useRef(selectedAgentId)
  const onSelectRef = useRef(onSelectAgent)
  const reducedMotionRef = useRef(reducedMotion)

  stateRef.current = state
  selectionRef.current = selectedAgentId
  onSelectRef.current = onSelectAgent
  reducedMotionRef.current = reducedMotion

  useEffect(() => {
    let cancelled = false

    void import('phaser').then((module) => {
      if (cancelled || !hostRef.current) return
      const PhaserRuntime = module.default

      class FleetLpcScene extends PhaserRuntime.Scene {
        private fleet = stateRef.current
        private selectedId = selectionRef.current
        private agentVisuals = new Map<string, AgentVisual>()
        private reserveAssignments: Partial<Record<string, ReserveAssignment>> =
          {}
        private attemptedReserveTextures = new Set<string>()
        private attemptedCanonicalTextures = new Set<CompanyWorkerTexture>()
        private canonicalTextures: Array<CompanyWorkerTexture> = []
        private uiObjects: Array<Phaser.GameObjects.GameObject> = []
        private lineageGraphics?: Phaser.GameObjects.Graphics

        constructor() {
          super({ key: 'FleetLpcOffice' })
        }

        preload() {
          this.load.image(
            'fleet-lpc-bg',
            '/assets/fleet/chatgpt-art/fleet-office-chatgpt-bg.png',
          )
          this.load.spritesheet(
            'lpc-male',
            '/assets/fleet/lpc/lpc-male-full.png',
            {
              frameWidth: 64,
              frameHeight: 64,
            },
          )
          const agents = this.fleet.nodes.flatMap((node) => node.agents)
          const plan = planFleetAssets(agents)
          this.reserveAssignments = plan.assignments
          this.canonicalTextures = plan.canonicalTextures
          for (const texture of plan.canonicalTextures) {
            this.attemptedCanonicalTextures.add(texture)
            this.load.spritesheet(
              texture,
              `/assets/fleet/company/${texture}.png`,
              { frameWidth: 64, frameHeight: 64 },
            )
          }
          for (const asset of plan.reserveAssets) {
            this.attemptedReserveTextures.add(asset.key)
            this.load.image(asset.key, asset.path)
          }
        }

        create() {
          this.add.image(0, 0, 'fleet-lpc-bg').setOrigin(0)
          this.createLpcAnimations('lpc-male')
          this.canonicalTextures.forEach((texture) => {
            if (this.textures.exists(texture)) this.createLpcAnimations(texture)
          })
          this.createArtPendingTexture()
          this.drawStaticLabels()
          this.syncState(this.fleet)
        }

        private drawStaticLabels() {
          const add = (
            x: number,
            y: number,
            value: string,
            color = '#eef1e2',
            size = 10,
            bold = false,
          ) => {
            const label = this.add.text(x, y, value, {
              fontFamily: 'monospace',
              fontSize: `${size}px`,
              color,
              fontStyle: bold ? 'bold' : 'normal',
            })
            label.setResolution(2)
          }

          const addCentered = (
            x: number,
            y: number,
            value: string,
            color = '#eef1e2',
            size = 10,
          ) => {
            const label = this.add.text(x, y, value, {
              fontFamily: 'monospace',
              fontSize: `${size}px`,
              color,
              fontStyle: 'bold',
            })
            label.setOrigin(0.5).setResolution(2)
          }

          const banner = (
            x: number,
            y: number,
            width: number,
            fill: number,
            border: number,
          ) => {
            const graphics = this.add.graphics()
            graphics.fillStyle(fill, 0.9)
            graphics.lineStyle(2, border, 0.95)
            graphics.fillRoundedRect(x, y, width, 28, 4)
            graphics.strokeRoundedRect(x, y, width, 28, 4)
          }

          add(24, 24, 'AI FLEET OFFICE', '#ecebd0', 16, true)
          add(24, 46, 'COMPANY TEAM ROSTER', '#5bbea5', 9)
          add(24, 404, 'TASK ACTIVITY', '#efbe57', 11, true)
          add(24, 588, 'WORLD STATE', '#69c5af', 11, true)
          add(1086, 23, 'SELECTED AGENT', '#5cd3de', 9)
          add(1086, 370, 'CURRENT TASK', '#efbe57', 11, true)
          add(1086, 550, 'CAPABILITIES', '#6dcab2', 11, true)

          banner(210, 38, 350, 0x173b3d, 0x66d9d1)
          banner(680, 38, 350, 0x33204f, 0xc17cf0)
          banner(350, 388, 540, 0x173c36, 0x60d192)
          addCentered(385, 52, 'MINI · PAGE OPS · COMPANY PM', '#fff2cf', 11)
          addCentered(855, 52, 'ICE · WINDOWS · STOCK TRADING', '#f3e6ff', 11)
          addCentered(
            620,
            402,
            'MAC STUDIO · COMPUTE + STOCK TRADING',
            '#e8fff1',
            11,
          )
          add(341, 148, 'CONTENT QUEUE', '#b9d8d4', 8)
          add(818, 138, 'WINDOWS MARKET OPS', '#d9c8ef', 8)
          add(578, 520, 'COMPUTE MARKET FLOOR', '#b9e5cf', 8)
        }

        updateFleet(next: FleetState) {
          this.fleet = next
          if (this.scene.isActive()) this.syncState(next)
        }

        updateReducedMotion() {
          if (this.scene.isActive()) this.syncState(this.fleet)
        }

        updateSelection(agentId: string | null) {
          this.selectedId = agentId
          for (const [id, visual] of this.agentVisuals) {
            const selected = id === agentId
            visual.container.setScale(selected ? 1.06 : 1)
            visual.ring.setVisible(selected)
            visual.name.setVisible(selected)
          }
          this.drawUi()
        }

        private createLpcAnimations(texture: CompanyWorkerTexture) {
          for (const [direction, row] of Object.entries(WALK_ROWS)) {
            const key = `${texture}-walk-${direction}`
            if (this.anims.exists(key)) continue
            this.anims.create({
              key,
              frames: this.anims.generateFrameNumbers(texture, {
                start: row * 13,
                end: row * 13 + 8,
              }),
              frameRate: 9,
              repeat: -1,
            })
          }
          const computerKey = `${texture}-computer`
          if (!this.anims.exists(computerKey)) {
            this.anims.create({
              key: computerKey,
              frames: this.anims.generateFrameNumbers(texture, {
                start: ACTION_ROWS.computer * 13,
                end: ACTION_ROWS.computer * 13 + 5,
              }),
              frameRate: 3,
              repeat: -1,
            })
          }
        }

        private createArtPendingTexture() {
          if (this.textures.exists('art-pending')) return
          const graphics = this.add.graphics()
          graphics.fillStyle(0x172733, 0.95)
          graphics.fillRoundedRect(8, 8, 48, 48, 8)
          graphics.lineStyle(3, 0x82939c, 0.9)
          graphics.strokeRoundedRect(8, 8, 48, 48, 8)
          graphics.fillStyle(0xd7e2e6, 1)
          graphics.fillRect(26, 20, 12, 5)
          graphics.fillRect(34, 24, 5, 10)
          graphics.fillRect(29, 32, 8, 5)
          graphics.fillRect(29, 42, 7, 7)
          graphics.generateTexture('art-pending', 64, 64)
          graphics.destroy()
        }

        private text(
          x: number,
          y: number,
          value: string,
          color = '#dce7df',
          size = 12,
          bold = false,
        ) {
          const object = this.add.text(x, y, value, {
            fontFamily: 'monospace',
            fontSize: `${size}px`,
            color,
            fontStyle: bold ? 'bold' : 'normal',
            lineSpacing: 3,
          })
          object.setResolution(2)
          this.uiObjects.push(object)
          return object
        }

        private track<T extends Phaser.GameObjects.GameObject>(object: T): T {
          this.uiObjects.push(object)
          return object
        }

        private drawUi() {
          this.uiObjects.forEach((object) => object.destroy())
          this.uiObjects = []
          this.drawRoster()
          this.drawActivity()
          this.drawInspector()
        }

        private drawRoster() {
          this.fleet.nodes.forEach((node, index) => {
            const y = 78 + index * 100
            const color = NODE_COLORS[node.id]
            this.track(this.add.circle(29, y + 21, 6, color))
            this.text(43, y + 11, node.label.toUpperCase(), '#eef1e2', 13, true)
            this.text(
              24,
              y + 39,
              node.presence.toUpperCase(),
              NODE_TEXT_COLORS[node.id],
              11,
            )
            const running = node.agents.filter(
              (agent) => agent.currentTaskId,
            ).length
            const suffix =
              node.presence === 'online'
                ? `${node.agents.length} agents · ${running} with task`
                : `${node.agents.length} cached agents`
            this.text(24, y + 61, suffix, '#8fa1a4', 10)
          })

          const local = this.fleet.nodes.find((node) => node.id === 'mini')
          this.text(
            24,
            616,
            `Local node    ${local?.presence.toUpperCase() ?? 'UNKNOWN'}`,
            local?.presence === 'online' ? '#67d6a0' : '#9ba4aa',
            10,
          )
          const remoteOnline = this.fleet.nodes
            .slice(1)
            .filter((node) => node.presence === 'online').length
          this.text(
            24,
            642,
            `Remote nodes  ${remoteOnline}/2`,
            remoteOnline ? '#67d6a0' : '#9ba4aa',
            10,
          )
          this.text(24, 668, 'Polling       30s', '#9ba4aa', 10)
        }

        private drawActivity() {
          const active = this.fleet.tasks
            .filter((task) => !isTerminalFleetTaskStatus(task.status))
            .slice(0, 4)
          if (!active.length) {
            this.track(this.add.circle(29, 439, 4, 0x67d6a0))
            this.text(40, 432, 'No active task events', '#c3d0cc', 10)
            this.text(24, 460, 'Office stays calm;', '#819398', 10)
            this.text(24, 477, 'no simulated work.', '#819398', 10)
            return
          }
          active.forEach((task, index) => {
            const y = 432 + index * 27
            this.track(this.add.circle(29, y + 7, 4, 0xf4c053))
            this.text(40, y, displayName(task.title, 20), '#cbd8d2', 10)
          })
        }

        private drawInspector() {
          const agent = this.fleet.nodes
            .flatMap((node) => node.agents)
            .find((item) => item.id === this.selectedId)
          if (!agent) {
            this.text(1074, 84, 'CLICK AN AGENT', '#9cafb0', 12, true)
            this.text(1074, 108, 'to inspect live or', '#74898f', 10)
            this.text(1074, 126, 'last-known state.', '#74898f', 10)
            return
          }
          const node = this.fleet.nodes.find((item) => item.id === agent.nodeId)
          const task = agent.currentTaskId
            ? this.fleet.tasks.find((item) => item.id === agent.currentTaskId)
            : null
          this.text(
            1074,
            42,
            displayName(agent.label, 16).toUpperCase(),
            '#f5efd8',
            18,
            true,
          )

          const previewChoice = this.visualTextureFor(agent)
          const preview = this.add.sprite(
            1144,
            108,
            previewChoice.texture,
            previewChoice.reserveCharacterId ||
              previewChoice.texture === 'art-pending'
              ? undefined
              : ACTION_ROWS.idle * 13,
          )
          if (previewChoice.reserveCharacterId) {
            preview.setScale(Math.min(82 / preview.width, 82 / preview.height))
          } else {
            preview.setScale(1.35)
          }
          this.track(preview)

          const rows: Array<[string, string]> = [
            ['JOB', workstreamFor(agent)],
            ['ROLE', agent.role],
            ['MACHINE', node?.label || agent.nodeId],
            ['RUNTIME', agent.runtime],
            ['MODEL', agent.model],
            ['STATE', agent.activity.toUpperCase()],
          ]
          rows.forEach(([key, value], index) => {
            const y = 168 + index * 34
            this.text(1074, y, key, '#68838c', 9)
            this.text(
              1074,
              y + 14,
              displayName(value || 'unknown', 21),
              '#dce4dc',
              11,
              true,
            )
          })

          this.text(
            1074,
            399,
            task ? displayName(task.title, 20) : 'No active task',
            '#d9e1da',
            12,
            true,
          )
          if (task) {
            this.text(1074, 426, `${task.status} · ${task.id}`, '#8fa3a5', 9)
          } else {
            this.text(1074, 426, 'Agent may idle or rest.', '#819398', 10)
            this.text(1074, 446, 'No fake task generated.', '#819398', 10)
          }

          const capabilities = agent.capabilities.slice(0, 6)
          capabilities.forEach((capability, index) => {
            const x = 1074 + (index % 2) * 78
            const y = 580 + Math.floor(index / 2) * 38
            const width = 69
            const graphics = this.add.graphics()
            graphics.fillStyle(0x223b41, 1)
            graphics.lineStyle(1, 0x467b78, 1)
            graphics.fillRoundedRect(x, y, width, 25, 2)
            graphics.strokeRoundedRect(x, y, width, 25, 2)
            this.track(graphics)
            this.text(x + 6, y + 7, displayName(capability, 9), '#c2dfd4', 9)
          })
        }

        private syncState(next: FleetState) {
          const allAgents = next.nodes.flatMap((node) => node.agents)
          const liveIds = new Set(allAgents.map((agent) => agent.id))
          const assetPlan = planFleetAssets(
            allAgents,
            this.reserveAssignments,
            this.attemptedReserveTextures,
          )
          this.reserveAssignments = assetPlan.assignments
          this.queueFleetAssets(
            assetPlan.canonicalTextures.filter(
              (texture) =>
                !this.attemptedCanonicalTextures.has(texture) &&
                !this.textures.exists(texture),
            ),
            assetPlan.reserveAssets,
          )
          const layout = layoutFleetWorkers(allAgents)
          for (const [id, visual] of this.agentVisuals) {
            if (!liveIds.has(id)) {
              visual.container.destroy(true)
              this.agentVisuals.delete(id)
            }
          }
          for (const agent of allAgents) {
            this.upsertAgent(agent, layout[agent.id])
          }
          this.drawLineage(next)
          this.drawUi()
          this.updateSelection(this.selectedId)
        }

        private queueFleetAssets(
          canonicalTextures: Array<CompanyWorkerTexture>,
          assets: ReturnType<typeof planFleetAssets>['reserveAssets'],
        ) {
          if (
            (!canonicalTextures.length && !assets.length) ||
            this.load.isLoading()
          )
            return
          for (const texture of canonicalTextures) {
            this.attemptedCanonicalTextures.add(texture)
            this.load.spritesheet(
              texture,
              `/assets/fleet/company/${texture}.png`,
              { frameWidth: 64, frameHeight: 64 },
            )
          }
          for (const asset of assets) {
            this.attemptedReserveTextures.add(asset.key)
            this.load.image(asset.key, asset.path)
          }
          this.load.once(PhaserRuntime.Loader.Events.COMPLETE, () => {
            for (const texture of canonicalTextures) {
              if (this.textures.exists(texture))
                this.createLpcAnimations(texture)
            }
            if (this.scene.isActive()) this.syncState(this.fleet)
          })
          this.load.start()
        }

        private upsertAgent(
          agent: FleetAgent,
          target: { x: number; y: number },
        ) {
          const taskTitle = agent.currentTaskId
            ? (this.fleet.tasks.find((task) => task.id === agent.currentTaskId)
                ?.title ?? null)
            : null
          const existing = this.agentVisuals.get(agent.id)
          if (existing) {
            const textureChoice = this.visualTextureFor(agent)
            existing.activity = agent.activity
            existing.nodeId = agent.nodeId
            existing.texture = textureChoice.texture
            existing.reserveCharacterId = textureChoice.reserveCharacterId
            existing.sprite.setTexture(textureChoice.texture)
            existing.dot.setFillStyle(ACTIVITY_COLORS[agent.activity])
            existing.taskBadge
              .setText(taskTitle ? displayName(taskTitle, 18) : '')
              .setVisible(Boolean(taskTitle))
            this.tweens.killTweensOf(existing.container)
            if (fleetMotionPolicy(reducedMotionRef.current).tweenPosition) {
              this.tweens.add({
                targets: existing.container,
                x: target.x,
                y: target.y,
                duration: 760,
                ease: 'Sine.easeInOut',
                onComplete: () => this.animateAgent(existing),
              })
            } else {
              existing.container.setPosition(target.x, target.y)
            }
            this.animateAgent(existing)
            return
          }

          const textureChoice = this.visualTextureFor(agent)
          const texture = textureChoice.texture
          const shadow = this.add.ellipse(0, 11, 30, 8, 0x071018, 0.62)
          const ring = this.add.ellipse(0, 11, 40, 12, 0x000000, 0)
          ring.setStrokeStyle(2, NODE_COLORS[agent.nodeId], 0.82)
          ring.setVisible(agent.id === this.selectedId)
          const sprite = this.add.sprite(
            0,
            0,
            texture,
            textureChoice.reserveCharacterId ||
              textureChoice.texture === 'art-pending'
              ? undefined
              : ACTION_ROWS.idle * 13,
          )
          if (textureChoice.reserveCharacterId) {
            sprite.setScale(Math.min(60 / sprite.width, 60 / sprite.height))
          } else {
            sprite.setScale(1.18)
          }
          sprite.setOrigin(0.5, 0.82)
          const name = this.add
            .text(0, 27, displayName(agent.label, 14), {
              fontFamily: 'monospace',
              fontSize: '10px',
              color: '#ffffff',
              backgroundColor: '#10202ddd',
              padding: { x: 5, y: 2 },
            })
            .setOrigin(0.5)
            .setResolution(2)
            .setVisible(agent.id === this.selectedId)
          const taskBadge = this.add
            .text(0, -47, taskTitle ? displayName(taskTitle, 18) : '', {
              fontFamily: 'monospace',
              fontSize: '8px',
              color: '#fff2cf',
              backgroundColor: '#172733ee',
              padding: { x: 4, y: 2 },
            })
            .setOrigin(0.5)
            .setResolution(2)
            .setVisible(Boolean(taskTitle))
          const dot = this.add.circle(
            22,
            -27,
            6,
            ACTIVITY_COLORS[agent.activity],
          )
          dot.setStrokeStyle(2, 0x13202a)
          const container = this.add
            .container(target.x, target.y, [
              shadow,
              ring,
              sprite,
              dot,
              name,
              taskBadge,
            ])
            .setSize(66, 72)
            .setInteractive({ useHandCursor: true })
          container.on('pointerdown', () => onSelectRef.current(agent.id))
          container.on('pointerover', () => container.setScale(1.04))
          container.on('pointerout', () =>
            container.setScale(this.selectedId === agent.id ? 1.06 : 1),
          )
          const visual: AgentVisual = {
            container,
            sprite,
            ring,
            name,
            taskBadge,
            dot,
            activity: agent.activity,
            nodeId: agent.nodeId,
            texture,
            reserveCharacterId: textureChoice.reserveCharacterId,
          }
          this.agentVisuals.set(agent.id, visual)
          this.animateAgent(visual)
        }

        private visualTextureFor(
          agent: FleetAgent,
          pose: 'idle' | 'right' = 'idle',
        ): { texture: string; reserveCharacterId?: ReserveCharacterId } {
          return selectFleetTexture(
            agent,
            this.reserveAssignments,
            pose,
            (texture) => this.textures.exists(texture),
          )
        }

        private animateAgent(visual: AgentVisual) {
          this.tweens.killTweensOf(visual.sprite)
          visual.sprite.stop()
          visual.sprite.setAlpha(visual.activity === 'offline' ? 0.86 : 1)
          visual.sprite.setAngle(0)
          visual.sprite.setPosition(0, 0)

          if (visual.reserveCharacterId) {
            const pose =
              visual.activity === 'walking' &&
              fleetMotionPolicy(reducedMotionRef.current).animateWalking
                ? 'right'
                : 'idle'
            const texture = reserveTextureKey(visual.reserveCharacterId, pose)
            if (!this.textures.exists(texture)) {
              visual.sprite.setTexture('art-pending')
              visual.texture = 'art-pending'
              return
            }
            visual.sprite.setTexture(texture)
            visual.texture = texture
            visual.sprite.setScale(
              Math.min(60 / visual.sprite.width, 60 / visual.sprite.height),
            )
            return
          }
          if (visual.texture === 'art-pending') return

          if (visual.activity === 'working') {
            // The office background already owns desks, chairs and monitors.
            // Use the worker's authored handheld/role pose here; the lossless
            // self-contained workstation crop is reserved for furniture-free scenes.
            visual.sprite.setFrame(ACTION_ROWS.idle * 13)
            return
          }

          if (visual.activity === 'walking') {
            if (!fleetMotionPolicy(reducedMotionRef.current).animateWalking) {
              visual.sprite.setFrame(ACTION_ROWS.idle * 13)
            } else {
              visual.sprite.play(`${visual.texture}-walk-right`, true)
            }
            return
          }

          // Idle/review/rest/offline use each worker's authored identity pose.
          // No decorative bounce or fake computer activity is synthesized.
          visual.sprite.setFrame(ACTION_ROWS.idle * 13)
          if (visual.activity === 'blocked') visual.sprite.setAlpha(0.45)
        }

        private drawLineage(next: FleetState) {
          this.lineageGraphics?.destroy()
          const graphics = this.add.graphics()
          this.lineageGraphics = graphics
          for (const edge of next.lineage.filter(
            (item) => item.fromNodeId !== item.toNodeId,
          )) {
            const from = this.agentVisuals.get(edge.fromAgentId)?.container
            const to = this.agentVisuals.get(edge.toAgentId)?.container
            if (!from || !to) continue
            graphics.lineStyle(3, 0xf4c053, 0.75)
            graphics.lineBetween(from.x, from.y, 620, 375)
            graphics.lineBetween(620, 375, to.x, to.y)
          }
        }
      }

      const compactViewport = window.matchMedia('(max-width: 639px)').matches
      const game = new PhaserRuntime.Game({
        type: PhaserRuntime.AUTO,
        parent: hostRef.current,
        width: GAME_WIDTH,
        height: GAME_HEIGHT,
        backgroundColor: '#101c26',
        pixelArt: true,
        antialias: false,
        render: { roundPixels: true },
        scale: {
          mode: compactViewport
            ? PhaserRuntime.Scale.NONE
            : PhaserRuntime.Scale.FIT,
          autoCenter: compactViewport
            ? PhaserRuntime.Scale.NO_CENTER
            : PhaserRuntime.Scale.CENTER_HORIZONTALLY,
          width: GAME_WIDTH,
          height: GAME_HEIGHT,
        },
        scene: FleetLpcScene,
      })
      game.canvas.style.setProperty('display', 'block')
      game.canvas.style.setProperty(
        'width',
        compactViewport ? '744px' : '100%',
        'important',
      )
      game.canvas.style.setProperty('height', 'auto', 'important')
      game.canvas.style.setProperty(
        'max-width',
        compactViewport ? 'none' : '100%',
        'important',
      )
      gameRef.current = game
    })

    return () => {
      cancelled = true
      gameRef.current?.destroy(true)
      gameRef.current = null
    }
  }, [])

  useEffect(() => {
    const scene = gameRef.current?.scene.getScene('FleetLpcOffice') as
      | { updateFleet?: (next: FleetState) => void }
      | undefined
    scene?.updateFleet?.(state)
  }, [state])

  useEffect(() => {
    const scene = gameRef.current?.scene.getScene('FleetLpcOffice') as
      | { updateSelection?: (agentId: string | null) => void }
      | undefined
    scene?.updateSelection?.(selectedAgentId)
  }, [selectedAgentId])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const host = hostRef.current
      if (!host || !window.matchMedia('(max-width: 639px)').matches) return
      const maxScroll = Math.max(0, host.scrollWidth - host.clientWidth)
      const roomPosition: Record<FleetNodeId, number> = {
        mini: 0,
        'mac-studio': 1,
        ice: 0.5,
      }
      host.scrollTo({
        left: maxScroll * roomPosition[selectedNodeId],
        behavior: reducedMotion ? 'auto' : 'smooth',
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [reducedMotion, selectedNodeId])

  useEffect(() => {
    const scene = gameRef.current?.scene.getScene('FleetLpcOffice') as
      | { updateReducedMotion?: () => void }
      | undefined
    scene?.updateReducedMotion?.()
  }, [reducedMotion])

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label="Company AI Office scene. Worker positions and activity cues reflect the latest registry, task, and heartbeat state."
      className="min-h-[420px] w-full min-w-0 max-w-full overflow-x-auto overflow-y-hidden rounded-xl bg-[#101c26] sm:overflow-hidden"
    />
  )
}
