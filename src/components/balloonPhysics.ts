import { contrastTextForHex, liftColorForDark } from '#/mapTime'
import type { VehicleKind } from './vehicleMeshes'

/** Roof height above ground in local metres for each 3D vehicle archetype. */
export const VEHICLE_ROOF_Z: Record<VehicleKind, number> = {
  brt: 3.25,
  bus: 3.05,
  mikrotrans: 2.18,
  lrt: 3.4,
  lrt_jabodebek: 3.45,
  mrt: 3.65,
  krl: 3.85,
  whoosh: 4.05,
}

/** Rest length of the tether string from roof anchor to balloon knot in metres. */
export const BALLOON_STRING_LENGTH = 6.8

/** Relative balloon pose in local Mercator metres (+X East, +Y South, +Z Up), tilt, and squash. */
export type BalloonPose = {
  ox: number
  oy: number
  oz: number
  tilt: number
  squash: number
  roofZ: number
}

/** Anchor coordinates (in scaled local metres relative to map center) for balloon collision. */
export type BalloonCollisionBody = {
  id: string
  anchorX: number
  anchorY: number
  roofZ: number
}

/** Offscreen canvas sprite and anchor metrics (in CSS pixels) for one balloon style. */
export type BalloonSprite = {
  canvas: HTMLCanvasElement
  widthCss: number
  heightCss: number
  knotYCss: number
  bellyYCss: number
  bellyRxCss: number
  bellyRyCss: number
}

type BalloonState = {
  lng: number
  lat: number
  ox: number
  oy: number
  oz: number
  vx: number
  vy: number
  vz: number
  tilt: number
  tiltVel: number
  squash: number
  squashVel: number
  phase: number
  lastMs: number
}

const EARTH_RADIUS = 6371008.8
const DEG_TO_RAD = Math.PI / 180
const BUOYANCY = 20.0
const AIR_DRAG = 2.2
const MIN_CLEARANCE_Z = 1.6
const TELEPORT_M = 40
const TETHER_BOUNCE = 1.12
const TILT_STIFFNESS = 28
const TILT_DAMPING = 6.5
const MAX_TILT_RAD = 0.62
const SQUASH_STIFFNESS = 120
const SQUASH_DAMPING = 11
const MAX_SQUASH = 0.15
const MAX_COLLISION_BODIES = 120
const COLLISION_ITERATIONS = 2
const COLLISION_BOUNCINESS = 0.55
const PRUNE_INTERVAL_MS = 1000

/** Computes a deterministic phase offset in [0, 2*PI) from a bus body number. */
function hashPhase(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) / 4294967296) * Math.PI * 2
}

/** Clamps a numeric value to [min, max]. */
function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

/** Enforces minimum roof clearance and projects the balloon onto the tether sphere. */
function enforceTether(s: BalloonState, avx?: number, avy?: number): void {
  if (s.oz < MIN_CLEARANCE_Z) {
    s.oz = MIN_CLEARANCE_Z
    if (s.vz < 0) s.vz = 0
  }

  const distSq = s.ox * s.ox + s.oy * s.oy + s.oz * s.oz
  if (distSq > BALLOON_STRING_LENGTH * BALLOON_STRING_LENGTH) {
    const dist = Math.sqrt(distSq)
    const inv = 1 / dist
    const nx = s.ox * inv
    const ny = s.oy * inv
    const nz = s.oz * inv
    s.ox = nx * BALLOON_STRING_LENGTH
    s.oy = ny * BALLOON_STRING_LENGTH
    s.oz = nz * BALLOON_STRING_LENGTH

    if (avx !== undefined && avy !== undefined) {
      const relOut = (s.vx - avx) * nx + (s.vy - avy) * ny + s.vz * nz
      if (relOut > 0) {
        const impulse = relOut * TETHER_BOUNCE
        s.vx -= impulse * nx
        s.vy -= impulse * ny
        s.vz -= impulse * nz
      }
    }
  }
}

/** Copies a balloon state's render pose into out or returns a fresh object. */
function writePose(
  out: BalloonPose | undefined,
  s: BalloonState,
  roofZ: number,
): BalloonPose {
  if (out) {
    out.ox = s.ox
    out.oy = s.oy
    out.oz = s.oz
    out.tilt = s.tilt
    out.squash = s.squash
    out.roofZ = roofZ
    return out
  }
  return {
    ox: s.ox,
    oy: s.oy,
    oz: s.oz,
    tilt: s.tilt,
    squash: s.squash,
    roofZ,
  }
}

/**
 * Per-vehicle tethered helium balloon simulation using world-space velocity,
 * buoyancy, exponential aerodynamic drag, an inextensible distance constraint,
 * pairwise balloon collision response, and secondary tilt and squash springs.
 */
export class BalloonPhysicsWorld {
  private states = new Map<string, BalloonState>()
  private lastPruneMs = 0
  private colStates: Array<BalloonState> = []
  private colBaseX: Array<number> = []
  private colBaseY: Array<number> = []
  private colBaseZ: Array<number> = []

  /** Advances the physics state for one vehicle and returns its relative balloon pose. */
  stepVehicle(
    id: string,
    lng: number,
    lat: number,
    kind: VehicleKind,
    nowMs: number,
    reducedMotion: boolean,
    out?: BalloonPose,
  ): BalloonPose {
    const roofZ = VEHICLE_ROOF_Z[kind]
    let s = this.states.get(id)
    if (!s) {
      s = {
        lng,
        lat,
        ox: 0,
        oy: 0,
        oz: BALLOON_STRING_LENGTH,
        vx: 0,
        vy: 0,
        vz: 0,
        tilt: 0,
        tiltVel: 0,
        squash: 0,
        squashVel: 0,
        phase: hashPhase(id),
        lastMs: nowMs,
      }
      this.states.set(id, s)
      return writePose(out, s, roofZ)
    }

    const dt = clamp((nowMs - s.lastMs) / 1000, 0.001, 0.05)
    s.lastMs = nowMs

    const cosLat = Math.cos(lat * DEG_TO_RAD)
    const dx = (lng - s.lng) * DEG_TO_RAD * EARTH_RADIUS * cosLat
    // MapLibre Mercator uses +Y South, so moving north gives negative dy.
    const dy = -(lat - s.lat) * DEG_TO_RAD * EARTH_RADIUS
    s.lng = lng
    s.lat = lat

    if (dx * dx + dy * dy > TELEPORT_M * TELEPORT_M) {
      s.ox = 0
      s.oy = 0
      s.oz = BALLOON_STRING_LENGTH
      s.vx = 0
      s.vy = 0
      s.vz = 0
      s.tilt = 0
      s.tiltVel = 0
      s.squash = 0
      s.squashVel = 0
      return writePose(out, s, roofZ)
    }

    if (reducedMotion) {
      s.ox = 0
      s.oy = 0
      s.oz = BALLOON_STRING_LENGTH
      s.vx = 0
      s.vy = 0
      s.vz = 0
      s.tilt = 0
      s.tiltVel = 0
      s.squash = 0
      s.squashVel = 0
      return writePose(out, s, roofZ)
    }

    // Shift relative offset inversely to the anchor motion so inertia lags behind the bus.
    s.ox -= dx
    s.oy -= dy

    const t = nowMs * 0.001
    const windX =
      Math.sin(t * 0.85 + s.phase) * 1.1 +
      Math.sin(t * 1.7 + s.phase * 1.9) * 0.35
    const windY =
      Math.cos(t * 0.7 + s.phase * 1.3) * 0.9 +
      Math.sin(t * 1.45 + s.phase * 0.7) * 0.3

    // Exponential drag pulls world-space velocity toward the gentle ambient breeze.
    const dragMix = Math.exp(-AIR_DRAG * dt)
    s.vx = windX + (s.vx - windX) * dragMix
    s.vy = windY + (s.vy - windY) * dragMix
    s.vz = (s.vz + BUOYANCY * dt) * dragMix

    s.ox += s.vx * dt
    s.oy += s.vy * dt
    s.oz += s.vz * dt

    enforceTether(s, dx / dt, dy / dt)

    // Relax the volume-preserving rubber squash spring back toward rest.
    const squashAcc =
      -s.squash * SQUASH_STIFFNESS - s.squashVel * SQUASH_DAMPING
    s.squashVel += squashAcc * dt
    s.squash = clamp(s.squash + s.squashVel * dt, -MAX_SQUASH, MAX_SQUASH)

    return writePose(out, s, roofZ)
  }

  /**
   * Resolves pairwise balloon collisions so nearby or stacked buses bounce gently
   * and bloom apart like a tethered bouquet while staying tied to each roof.
   */
  resolveCollisions(
    bodies: Array<BalloonCollisionBody>,
    radiusM: number,
    reducedMotion: boolean,
    bodyCount = bodies.length,
  ): void {
    const limit = Math.min(bodyCount, bodies.length, MAX_COLLISION_BODIES)
    if (limit < 2 || radiusM <= 0) return

    // Resolve state references once so the pairwise loop avoids repeated Map lookups.
    const states = this.colStates
    const baseX = this.colBaseX
    const baseY = this.colBaseY
    const baseZ = this.colBaseZ
    let count = 0
    for (let i = 0; i < limit; i++) {
      const b = bodies[i]
      const s = this.states.get(b.id)
      if (!s) continue
      states[count] = s
      baseX[count] = b.anchorX
      baseY[count] = b.anchorY
      baseZ[count] = b.roofZ
      count += 1
    }
    if (count < 2) return

    const minDist = radiusM * 2
    const minDistSq = minDist * minDist

    for (let iter = 0; iter < COLLISION_ITERATIONS; iter++) {
      for (let i = 0; i < count; i++) {
        const sA = states[i]
        const ax0 = baseX[i]
        const ay0 = baseY[i]
        const az0 = baseZ[i]

        for (let j = i + 1; j < count; j++) {
          const sB = states[j]
          const dx = baseX[j] + sB.ox - (ax0 + sA.ox)
          if (Math.abs(dx) >= minDist) continue
          const dy = baseY[j] + sB.oy - (ay0 + sA.oy)
          if (Math.abs(dy) >= minDist) continue
          const dz = baseZ[j] + sB.oz - (az0 + sA.oz)
          if (Math.abs(dz) >= minDist) continue

          const distSq = dx * dx + dy * dy + dz * dz
          if (distSq >= minDistSq) continue

          let nx: number
          let ny: number
          let nz: number
          let dist: number
          if (distSq <= 1e-6) {
            const angle = sA.phase - sB.phase
            nx = Math.cos(angle)
            ny = Math.sin(angle)
            nz = 0
            dist = 0
          } else {
            dist = Math.sqrt(distSq)
            const inv = 1 / dist
            nx = dx * inv
            ny = dy * inv
            nz = dz * inv
          }

          // Split positional correction softly so clusters settle without harsh popping.
          const pen = (minDist - dist) * 0.45
          sA.ox -= nx * pen
          sA.oy -= ny * pen
          sA.oz -= nz * pen
          sB.ox += nx * pen
          sB.oy += ny * pen
          sB.oz += nz * pen

          enforceTether(sA)
          enforceTether(sB)

          if (iter === 0 && !reducedMotion) {
            const rvn =
              (sB.vx - sA.vx) * nx + (sB.vy - sA.vy) * ny + (sB.vz - sA.vz) * nz
            if (rvn < 0) {
              const imp = -(1 + COLLISION_BOUNCINESS) * rvn * 0.5
              sA.vx -= imp * nx
              sA.vy -= imp * ny
              sA.vz -= imp * nz
              sB.vx += imp * nx
              sB.vy += imp * ny
              sB.vz += imp * nz

              const kick = Math.min(2.4, Math.abs(rvn) * 0.45)
              sA.squashVel += kick
              sB.squashVel += kick

              const tiltKick =
                Math.min(3.5, Math.abs(rvn) * 0.6) * (nx >= 0 ? 1 : -1)
              sA.tiltVel -= tiltKick
              sB.tiltVel += tiltKick
            } else if (pen > 0.08) {
              // Gentle outward nudge keeps parked buses at the same stop readable.
              const drift = 0.8 * pen
              sA.vx -= nx * drift
              sA.vy -= ny * drift
              sB.vx += nx * drift
              sB.vy += ny * drift
            }
          }
        }
      }
    }
  }

  /** Returns the current relative balloon pose after stepping and collision resolution. */
  getPose(
    id: string,
    kind: VehicleKind,
    out?: BalloonPose,
  ): BalloonPose | null {
    const s = this.states.get(id)
    if (!s) return null
    return writePose(out, s, VEHICLE_ROOF_Z[kind])
  }

  /** Steps the secondary angular spring driving screen-space balloon tilt. */
  updateTilt(
    id: string,
    targetTilt: number,
    dt: number,
    reducedMotion: boolean,
    maxTilt = MAX_TILT_RAD,
  ): number {
    const s = this.states.get(id)
    if (!s) return 0
    if (reducedMotion) {
      s.tilt = 0
      s.tiltVel = 0
      return 0
    }
    const clampedTarget = clamp(targetTilt, -maxTilt, maxTilt)
    const step = clamp(dt, 0.001, 0.05)
    const acc =
      (clampedTarget - s.tilt) * TILT_STIFFNESS - s.tiltVel * TILT_DAMPING
    s.tiltVel += acc * step
    s.tilt = clamp(s.tilt + s.tiltVel * step, -maxTilt, maxTilt)
    return s.tilt
  }

  /** Removes vehicle states that have not been stepped within maxAgeMs, throttled periodically. */
  prune(nowMs: number, maxAgeMs = 5000): void {
    if (
      this.lastPruneMs > 0 &&
      nowMs >= this.lastPruneMs &&
      nowMs - this.lastPruneMs < PRUNE_INTERVAL_MS
    ) {
      return
    }
    this.lastPruneMs = nowMs
    for (const [id, s] of this.states) {
      if (nowMs - s.lastMs > maxAgeMs) this.states.delete(id)
    }
  }

  /** Drops all simulated vehicle states. */
  clear(): void {
    this.states.clear()
    this.lastPruneMs = 0
    this.colStates.length = 0
  }
}

/** Traces the classic ovoid helium balloon silhouette centered at (cx, cy). */
function traceBalloonBody(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  const topY = cy - ry
  const botY = cy + ry
  ctx.beginPath()
  ctx.moveTo(cx, topY)
  ctx.bezierCurveTo(
    cx + rx * 1.06,
    topY,
    cx + rx * 1.12,
    cy + ry * 0.42,
    cx + rx * 0.28,
    botY,
  )
  ctx.quadraticCurveTo(cx, botY + 1.0, cx - rx * 0.28, botY)
  ctx.bezierCurveTo(
    cx - rx * 1.12,
    cy + ry * 0.42,
    cx - rx * 1.06,
    topY,
    cx,
    topY,
  )
  ctx.closePath()
}

/** Traces the small tied rubber knot beneath the balloon body. */
function traceBalloonKnot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  knotH: number,
): void {
  ctx.beginPath()
  ctx.moveTo(cx - 1.6, topY - 0.5)
  ctx.lineTo(cx + 1.6, topY - 0.5)
  ctx.lineTo(cx + 2.3, topY + knotH)
  ctx.quadraticCurveTo(cx, topY + knotH + 0.9, cx - 2.3, topY + knotH)
  ctx.closePath()
}

/** Returns true when a hex color string represents a light text foreground. */
function isLightColor(raw: string): boolean {
  const hex = raw.trim().replace('#', '')
  const full =
    hex.length === 3 ? hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2] : hex
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return true
  const r = parseInt(full.slice(0, 2), 16)
  const g = parseInt(full.slice(2, 4), 16)
  const b = parseInt(full.slice(4, 6), 16)
  return r * 0.299 + g * 0.587 + b * 0.114 > 150
}

/**
 * Paints a glossy 3D-shaded helium balloon sprite with its route number at 2x
 * resolution. Coordinates are returned in CSS pixels so the knot meets the 3D string.
 */
export function paintBalloonSprite(
  label: string,
  color: string,
  textColor: string,
  dark = false,
): BalloonSprite {
  const displayColor = dark ? liftColorForDark(color) : color
  const displayTextColor = dark ? contrastTextForHex(displayColor) : textColor
  const scale = 2
  const font =
    '700 10.5px "Plus Jakarta Sans", "Noto Sans", system-ui, sans-serif'
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = font
  const textW = Math.ceil(measure.measureText(label).width)

  const bodyH = 27
  const ry = bodyH / 2
  const rx = Math.max(13.5, textW * 0.5 + 8.5)
  const knotH = 2.8
  const rimW = 1.15
  const pad = dark ? 10 : 7
  const bottomPad = dark ? 9 : 6

  const widthCss = Math.ceil((rx + rimW + pad) * 2)
  const cx = widthCss / 2
  const cy = pad + rimW + ry
  const botY = cy + ry
  const knotYCss = botY + knotH
  const heightCss = Math.ceil(knotYCss + bottomPad)

  const canvas = document.createElement('canvas')
  canvas.width = widthCss * scale
  canvas.height = heightCss * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)

  // Draw the unified white outer silhouette (balloon rim + knot rim).
  const rimStyle = dark ? 'rgba(255, 255, 255, 0.92)' : '#ffffff'
  const drawRim = () => {
    traceBalloonBody(ctx, cx, cy, rx, ry)
    ctx.lineWidth = rimW * 2
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.fill()
    traceBalloonKnot(ctx, cx, botY, knotH)
    ctx.lineWidth = rimW * 2
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.fill()
  }

  // Pass 1 casts a soft drop shadow in daylight or a colored neon halo at night; pass 2 cleans seams.
  ctx.save()
  if (dark) {
    ctx.shadowColor = displayColor
    ctx.shadowBlur = 9
    ctx.shadowOffsetY = 0
    ctx.fillStyle = displayColor
    ctx.strokeStyle = displayColor
  } else {
    ctx.shadowColor = 'rgba(15, 23, 42, 0.24)'
    ctx.shadowBlur = 5.5
    ctx.shadowOffsetY = 2
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#ffffff'
  }
  drawRim()
  ctx.restore()

  ctx.fillStyle = rimStyle
  ctx.strokeStyle = rimStyle
  drawRim()

  // Pass 3 fills the base route color for body and knot.
  traceBalloonKnot(ctx, cx, botY, knotH)
  ctx.fillStyle = displayColor
  ctx.fill()

  ctx.save()
  traceBalloonKnot(ctx, cx, botY, knotH)
  ctx.clip()
  const knotShade = ctx.createLinearGradient(cx - 3, botY, cx + 3, botY + knotH)
  knotShade.addColorStop(0, 'rgba(255, 255, 255, 0.14)')
  knotShade.addColorStop(0.5, 'rgba(0, 0, 0, 0)')
  knotShade.addColorStop(1, 'rgba(15, 23, 42, 0.26)')
  ctx.fillStyle = knotShade
  ctx.fillRect(cx - 4, botY - 1, 8, knotH + 3)
  ctx.restore()

  traceBalloonBody(ctx, cx, cy, rx, ry)
  ctx.fillStyle = displayColor
  ctx.fill()

  // Clip spherical shading, rim bounce, and specular sheen inside the balloon body.
  ctx.save()
  traceBalloonBody(ctx, cx, cy, rx, ry)
  ctx.clip()

  const sphere = ctx.createRadialGradient(
    cx - rx * 0.34,
    cy - ry * 0.38,
    rx * 0.08,
    cx + rx * 0.06,
    cy + ry * 0.08,
    Math.max(rx, ry) * 1.18,
  )
  sphere.addColorStop(0, 'rgba(255, 255, 255, 0.34)')
  sphere.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)')
  sphere.addColorStop(0.82, 'rgba(15, 23, 42, 0.12)')
  sphere.addColorStop(1, 'rgba(15, 23, 42, 0.26)')
  ctx.fillStyle = sphere
  ctx.fillRect(cx - rx - 4, cy - ry - 4, (rx + 4) * 2, (ry + 4) * 2)

  // Soft lower bounce light reinforces the rounded bottom curve.
  const bounce = ctx.createRadialGradient(
    cx + rx * 0.18,
    cy + ry * 0.72,
    1,
    cx + rx * 0.12,
    cy + ry * 0.65,
    rx * 0.78,
  )
  bounce.addColorStop(0, 'rgba(255, 255, 255, 0.18)')
  bounce.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = bounce
  ctx.fillRect(cx - rx - 4, cy, (rx + 4) * 2, ry + 4)

  // Glossy specular crescent tucked upper-left, clear of the centered route label.
  ctx.save()
  ctx.translate(cx - rx * 0.48, cy - ry * 0.48)
  ctx.rotate(-0.62)
  ctx.beginPath()
  ctx.ellipse(0, 0, rx * 0.22, ry * 0.1, 0, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.58)'
  ctx.fill()
  ctx.restore()

  ctx.restore()

  // Pass 4 draws the crisp route label centered on the balloon belly.
  ctx.save()
  ctx.font = font
  ctx.fillStyle = displayTextColor
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (isLightColor(displayTextColor)) {
    ctx.shadowColor = 'rgba(15, 23, 42, 0.34)'
    ctx.shadowBlur = 2
    ctx.shadowOffsetY = 0.75
  }
  ctx.fillText(label, cx, cy - 0.5)
  ctx.restore()

  return {
    canvas,
    widthCss,
    heightCss,
    knotYCss,
    bellyYCss: cy - 0.5,
    bellyRxCss: rx,
    bellyRyCss: ry,
  }
}
