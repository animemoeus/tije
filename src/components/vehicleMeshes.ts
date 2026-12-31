/** Archetype keys for procedural 3D TransJakarta vehicle meshes. */
export type VehicleKind = 'brt' | 'bus' | 'mikrotrans'

/** Interleaved indexed mesh data for instanced WebGL2 vehicle rendering. */
export type VehicleMeshData = {
  /** Interleaved floats: [x, y, z, nx, ny, nz, r, g, b, material] (10 floats per vertex). */
  vertices: Float32Array
  /** Triangle indices (Uint16Array). */
  indices: Uint16Array
  /** Footprint width in metres. */
  width: number
  /** Footprint length in metres. */
  length: number
}

type Vec3 = [number, number, number]
type Rgb = [number, number, number]

// Material channel values consumed by Bus3DLayer fragment shader.
const MAT_BODY = 0.0
const MAT_ROUTE = 1.0
const MAT_GLASS = -1.0
const MAT_EMISSIVE = -2.0

// Shared vehicle surface palette (cool-pearl white contrasts against pure-white Positron roads).
const PEARL_WHITE = hexToRgb('#e8ecf2')
const ROOF_POD = hexToRgb('#d0d7e1')
const ROOF_HATCH = hexToRgb('#dce2eb')
const VENT_DARK = hexToRgb('#39414c')
const BUMPER_DARK = hexToRgb('#262c35')
const CHASSIS_DARK = hexToRgb('#1e232a')
const GRILLE_DARK = hexToRgb('#20262e')
const BEZEL_DARK = hexToRgb('#181d24')
const MIRROR_DARK = hexToRgb('#252b34')
const TIRE_RUBBER = hexToRgb('#1d2128')
const HUBCAP_SILVER = hexToRgb('#c8d0da')
const GLASS_TINT = hexToRgb('#1d2d3e')
const LED_AMBER = hexToRgb('#ffb638')
const HEADLIGHT_WHITE = hexToRgb('#fff4cc')
const TAILLIGHT_RED = hexToRgb('#ef3b2d')
const ROUTE_FALLBACK = hexToRgb('#0066b3')

let cachedMeshes: Record<VehicleKind, VehicleMeshData> | null = null

/** Converts a hex color string like #rrggbb into normalized RGB floats. */
function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

/** Subtracts vector b from vector a. */
function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** Computes the cross product of two 3D vectors. */
function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** Computes the dot product of two 3D vectors. */
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** Normalizes a 3D vector to unit length. */
function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-8) return [0, 0, 1]
  return [v[0] / len, v[1] / len, v[2] / len]
}

/** Linearly interpolates between two 3D points. */
function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
}

/** Offsets a point along a unit direction vector. */
function addScaled(p: Vec3, dir: Vec3, dist: number): Vec3 {
  return [p[0] + dir[0] * dist, p[1] + dir[1] * dist, p[2] + dir[2] * dist]
}

/** Returns a sub-quad inside a bilinear quad (u along a->b / d->c, v along a->d / b->c) pushed outward. */
function quadPatch(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  outset: number,
  hint: Vec3,
): { corners: [Vec3, Vec3, Vec3, Vec3]; normal: Vec3 } {
  const rawN = normalize(cross(sub(b, a), sub(c, a)))
  const normal =
    dot(rawN, hint) >= 0 ? rawN : ([-rawN[0], -rawN[1], -rawN[2]] as Vec3)
  const sample = (u: number, v: number): Vec3 => {
    const p0 = lerp3(a, b, u)
    const p1 = lerp3(d, c, u)
    return addScaled(lerp3(p0, p1, v), normal, outset)
  }
  return {
    corners: [sample(u0, v0), sample(u1, v0), sample(u1, v1), sample(u0, v1)],
    normal,
  }
}

type BoxFace = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz'

/** Accumulates flat- and smooth-shaded geometry into interleaved vertex and index buffers. */
class MeshBuilder {
  private verts: Array<number> = []
  private idxs: Array<number> = []

  /** Appends one vertex with position, unit normal, color, and material weight. */
  private pushVertex(p: Vec3, n: Vec3, rgb: Rgb, mat: number): number {
    const index = this.verts.length / 10
    this.verts.push(
      p[0],
      p[1],
      p[2],
      n[0],
      n[1],
      n[2],
      rgb[0],
      rgb[1],
      rgb[2],
      mat,
    )
    return index
  }

  /** Appends a flat-shaded quad oriented along hint. */
  quad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    hint: Vec3,
    rgb: Rgb,
    mat: number,
  ): void {
    let n = normalize(cross(sub(b, a), sub(c, a)))
    let pts: [Vec3, Vec3, Vec3, Vec3] = [a, b, c, d]
    if (dot(n, hint) < 0) {
      n = [-n[0], -n[1], -n[2]]
      pts = [a, d, c, b]
    }
    const i0 = this.pushVertex(pts[0], n, rgb, mat)
    const i1 = this.pushVertex(pts[1], n, rgb, mat)
    const i2 = this.pushVertex(pts[2], n, rgb, mat)
    const i3 = this.pushVertex(pts[3], n, rgb, mat)
    this.idxs.push(i0, i1, i2, i0, i2, i3)
  }

  /** Appends an axis-aligned box, optionally limiting emitted faces. */
  box(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    rgb: Rgb,
    mat: number,
    faces?: Array<BoxFace>,
  ): void {
    const show = (face: BoxFace) => !faces || faces.includes(face)
    if (show('px')) {
      this.quad(
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x1, y0, z1],
        [1, 0, 0],
        rgb,
        mat,
      )
    }
    if (show('nx')) {
      this.quad(
        [x0, y1, z0],
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z1],
        [-1, 0, 0],
        rgb,
        mat,
      )
    }
    if (show('py')) {
      this.quad(
        [x1, y1, z0],
        [x0, y1, z0],
        [x0, y1, z1],
        [x1, y1, z1],
        [0, 1, 0],
        rgb,
        mat,
      )
    }
    if (show('ny')) {
      this.quad(
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
        [0, -1, 0],
        rgb,
        mat,
      )
    }
    if (show('pz')) {
      this.quad(
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
        [0, 0, 1],
        rgb,
        mat,
      )
    }
    if (show('nz')) {
      this.quad(
        [x0, y1, z0],
        [x1, y1, z0],
        [x1, y0, z0],
        [x0, y0, z0],
        [0, 0, -1],
        rgb,
        mat,
      )
    }
  }

  /** Appends a tapered prism from bottom and top corner rings ordered [fl, fr, rr, rl]. */
  frustum(
    bot: [Vec3, Vec3, Vec3, Vec3],
    top: [Vec3, Vec3, Vec3, Vec3],
    rgb: Rgb,
    mat: number,
    includeBottom = true,
    includeTop = true,
  ): void {
    const [bfl, bfr, brr, brl] = bot
    const [tfl, tfr, trr, trl] = top
    // Front (+Y), Right (+X), Rear (-Y), Left (-X).
    this.quad(bfr, bfl, tfl, tfr, [0, 1, 0], rgb, mat)
    this.quad(brr, bfr, tfr, trr, [1, 0, 0], rgb, mat)
    this.quad(brl, brr, trr, trl, [0, -1, 0], rgb, mat)
    this.quad(bfl, brl, trl, tfl, [-1, 0, 0], rgb, mat)
    if (includeTop) {
      this.quad(trl, trr, tfr, tfl, [0, 0, 1], rgb, mat)
    }
    if (includeBottom) {
      this.quad(bfl, bfr, brr, brl, [0, 0, -1], rgb, mat)
    }
  }

  /** Appends a wheel aligned to the X axis with smooth tread and a proud silver hubcap. */
  wheel(
    xOuter: number,
    cy: number,
    radius: number,
    width: number,
    segments: number,
    sideSign: 1 | -1,
  ): void {
    const cz = radius
    const xInner = xOuter - sideSign * width
    const treadStart = this.verts.length / 10

    // Smooth radial normals make the octagonal/decagonal tire look rounded under sun light.
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2
      const ny = Math.cos(a)
      const nz = Math.sin(a)
      const py = cy + ny * radius
      const pz = cz + nz * radius
      this.pushVertex([xInner, py, pz], [0, ny, nz], TIRE_RUBBER, MAT_BODY)
      this.pushVertex([xOuter, py, pz], [0, ny, nz], TIRE_RUBBER, MAT_BODY)
    }
    for (let i = 0; i < segments; i++) {
      const i0 = treadStart + i * 2
      const i1 = treadStart + ((i + 1) % segments) * 2
      if (sideSign === 1) {
        this.idxs.push(i0, i1, i1 + 1, i0, i1 + 1, i0 + 1)
      } else {
        this.idxs.push(i0, i1 + 1, i1, i0, i0 + 1, i1 + 1)
      }
    }

    this.discX(xOuter, cy, cz, radius, segments, sideSign, TIRE_RUBBER)
    this.discX(
      xOuter + sideSign * 0.018,
      cy,
      cz,
      radius * 0.56,
      segments,
      sideSign,
      HUBCAP_SILVER,
    )
    this.discX(
      xInner,
      cy,
      cz,
      radius,
      segments,
      -sideSign as 1 | -1,
      TIRE_RUBBER,
    )
  }

  /** Appends a flat circular disc facing along +X or -X. */
  private discX(
    x: number,
    cy: number,
    cz: number,
    radius: number,
    segments: number,
    normalSign: 1 | -1,
    rgb: Rgb,
  ): void {
    const n: Vec3 = [normalSign, 0, 0]
    const center = this.pushVertex([x, cy, cz], n, rgb, MAT_BODY)
    const ringStart = this.verts.length / 10
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2
      this.pushVertex(
        [x, cy + Math.cos(a) * radius, cz + Math.sin(a) * radius],
        n,
        rgb,
        MAT_BODY,
      )
    }
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments
      if (normalSign === 1) {
        this.idxs.push(center, ringStart + i, ringStart + next)
      } else {
        this.idxs.push(center, ringStart + next, ringStart + i)
      }
    }
  }

  /** Emits an outset patch on a quad face, such as a window or recessed accent. */
  patch(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    outset: number,
    hint: Vec3,
    rgb: Rgb,
    mat: number,
  ): void {
    const { corners, normal } = quadPatch(
      a,
      b,
      c,
      d,
      u0,
      u1,
      v0,
      v1,
      outset,
      hint,
    )
    this.quad(corners[0], corners[1], corners[2], corners[3], normal, rgb, mat)
  }

  /** Finalizes accumulated geometry into typed arrays. */
  build(width: number, length: number): VehicleMeshData {
    return {
      vertices: new Float32Array(this.verts),
      indices: new Uint16Array(this.idxs),
      width,
      length,
    }
  }
}

/** Builds a shared transit city bus shell with configurable dimensions, window bays, and AC pod. */
function buildCityBus(spec: {
  length: number
  width: number
  height: number
  wheelRadius: number
  frontAxleY: number
  rearAxleY: number
  bays: number
  frontRake: number
  rearRake: number
  acY0: number
  acY1: number
  acHalfWidth: number
  frontHatch?: [number, number]
}): VehicleMeshData {
  const b = new MeshBuilder()
  const hw = spec.width / 2
  const hl = spec.length / 2
  const skirtBot = 0.42
  const beltZ = 1.24
  const roofZ = spec.height - 0.36
  const roofHw = hw - 0.09
  const frontTopY = hl - spec.frontRake
  const rearTopY = -hl + spec.rearRake

  // Solid dark underbody pan closes the underside at steep viewing angles.
  b.box(
    -hw + 0.04,
    hw - 0.04,
    -hl + 0.06,
    hl - 0.06,
    0.36,
    skirtBot + 0.02,
    CHASSIS_DARK,
    MAT_BODY,
    ['nz', 'px', 'nx'],
  )

  // Lower route-colored body skirt wrapping both sides, front apron, and rear apron.
  b.frustum(
    [
      [-hw + 0.03, hl - 0.02, skirtBot],
      [hw - 0.03, hl - 0.02, skirtBot],
      [hw - 0.03, -hl + 0.02, skirtBot],
      [-hw + 0.03, -hl + 0.02, skirtBot],
    ],
    [
      [-hw, hl, beltZ],
      [hw, hl, beltZ],
      [hw, -hl, beltZ],
      [-hw, -hl, beltZ],
    ],
    ROUTE_FALLBACK,
    MAT_ROUTE,
    false,
    false,
  )

  // Front and rear dark bumpers slightly proud of the lower skirt.
  b.box(
    -hw - 0.015,
    hw + 0.015,
    hl - 0.22,
    hl + 0.06,
    0.36,
    0.6,
    BUMPER_DARK,
    MAT_BODY,
  )
  b.box(
    -hw - 0.015,
    hw + 0.015,
    -hl - 0.06,
    -hl + 0.22,
    0.36,
    0.6,
    BUMPER_DARK,
    MAT_BODY,
  )

  // Crisp pearl-white beltline band separating the route livery from the glasshouse.
  b.box(
    -hw - 0.01,
    hw + 0.01,
    -hl - 0.01,
    hl + 0.01,
    beltZ - 0.02,
    beltZ + 0.1,
    PEARL_WHITE,
    MAT_BODY,
    ['px', 'nx', 'py', 'ny', 'pz'],
  )

  // Upper pearl-white body shell tapering smoothly toward the roofline.
  const upperBot: [Vec3, Vec3, Vec3, Vec3] = [
    [-hw, hl, beltZ + 0.1],
    [hw, hl, beltZ + 0.1],
    [hw, -hl, beltZ + 0.1],
    [-hw, -hl, beltZ + 0.1],
  ]
  const upperTop: [Vec3, Vec3, Vec3, Vec3] = [
    [-roofHw, frontTopY, roofZ],
    [roofHw, frontTopY, roofZ],
    [roofHw, rearTopY, roofZ],
    [-roofHw, rearTopY, roofZ],
  ]
  b.frustum(upperBot, upperTop, PEARL_WHITE, MAT_BODY, false, true)

  // Wide route-colored roof edge trim strips and end caps keep route identity legible top-down.
  const trimInnerX = roofHw - 0.34
  for (const s of [-1, 1] as const) {
    const xInner = s * trimInnerX
    const xOuter = s * (roofHw + 0.05)
    const x0 = Math.min(xInner, xOuter)
    const x1 = Math.max(xInner, xOuter)
    b.box(
      x0,
      x1,
      rearTopY - 0.02,
      frontTopY + 0.02,
      roofZ - 0.08,
      roofZ + 0.035,
      ROUTE_FALLBACK,
      MAT_ROUTE,
      ['pz', s === 1 ? 'px' : 'nx', 'py', 'ny'],
    )
  }
  b.box(
    -trimInnerX,
    trimInnerX,
    frontTopY - 0.4,
    frontTopY + 0.02,
    roofZ - 0.04,
    roofZ + 0.035,
    ROUTE_FALLBACK,
    MAT_ROUTE,
    ['pz', 'py', 'ny'],
  )
  b.box(
    -trimInnerX,
    trimInnerX,
    rearTopY - 0.02,
    rearTopY + 0.36,
    roofZ - 0.04,
    roofZ + 0.035,
    ROUTE_FALLBACK,
    MAT_ROUTE,
    ['pz', 'py', 'ny'],
  )

  // Sloped panoramic front windshield sits slightly proud of the upper front face.
  b.patch(
    upperBot[1],
    upperBot[0],
    upperTop[0],
    upperTop[1],
    0.05,
    0.95,
    0.06,
    0.73,
    0.02,
    [0, 1, 0],
    GLASS_TINT,
    MAT_GLASS,
  )

  // Front LED destination display box (dark bezel + glowing warm-amber strip).
  const ledBezel = quadPatch(
    upperBot[1],
    upperBot[0],
    upperTop[0],
    upperTop[1],
    0.16,
    0.84,
    0.77,
    0.94,
    0.028,
    [0, 1, 0],
  )
  b.quad(
    ledBezel.corners[0],
    ledBezel.corners[1],
    ledBezel.corners[2],
    ledBezel.corners[3],
    ledBezel.normal,
    BEZEL_DARK,
    MAT_BODY,
  )
  b.patch(
    upperBot[1],
    upperBot[0],
    upperTop[0],
    upperTop[1],
    0.22,
    0.78,
    0.81,
    0.9,
    0.044,
    [0, 1, 0],
    LED_AMBER,
    MAT_EMISSIVE,
  )

  // Glossy tinted rear window.
  b.patch(
    upperBot[3],
    upperBot[2],
    upperTop[2],
    upperTop[3],
    0.08,
    0.92,
    0.12,
    0.74,
    0.02,
    [0, -1, 0],
    GLASS_TINT,
    MAT_GLASS,
  )

  // Side window bays separated by crisp white pillars so bay count reads clearly.
  const winStartY = -hl + 0.36
  const winEndY = hl - 0.56
  const sideSpan = winEndY - winStartY
  const pillarW = 0.24
  const baySpan = (sideSpan - pillarW * (spec.bays - 1)) / spec.bays
  for (const s of [-1, 1] as const) {
    const faceBotA = s === 1 ? upperBot[2] : upperBot[0]
    const faceBotB = s === 1 ? upperBot[1] : upperBot[3]
    const faceTopA = s === 1 ? upperTop[2] : upperTop[0]
    const faceTopB = s === 1 ? upperTop[1] : upperTop[3]
    const hint: Vec3 = [s, 0, 0]

    for (let i = 0; i < spec.bays; i++) {
      const y0 = winStartY + i * (baySpan + pillarW)
      const y1 = y0 + baySpan
      // Map world Y along each side face's parameter u so windows stay parallel to pillars.
      const uFromY = (y: number) => {
        const raw = (y + hl) / spec.length
        return s === 1 ? raw : 1 - raw
      }
      const ua = Math.min(uFromY(y0), uFromY(y1))
      const ub = Math.max(uFromY(y0), uFromY(y1))
      b.patch(
        faceBotA,
        faceBotB,
        faceTopB,
        faceTopA,
        ua,
        ub,
        0.06,
        0.74,
        0.02,
        hint,
        GLASS_TINT,
        MAT_GLASS,
      )
    }

    // Side mirrors near front A-pillars, embedded into the tapered body wall.
    const xM0 = s === 1 ? hw - 0.1 : -hw - 0.18
    const xM1 = s === 1 ? hw + 0.18 : -hw + 0.1
    b.box(
      xM0,
      xM1,
      hl - 0.44,
      hl - 0.24,
      beltZ + 0.62,
      beltZ + 1.0,
      MIRROR_DARK,
      MAT_BODY,
    )
  }

  // Sleek beveled rooftop AC pod with twin dark vent grilles.
  const acBaseZ = roofZ
  const acTopZ = spec.height
  const acInset = 0.1
  b.frustum(
    [
      [-spec.acHalfWidth, spec.acY1, acBaseZ],
      [spec.acHalfWidth, spec.acY1, acBaseZ],
      [spec.acHalfWidth, spec.acY0, acBaseZ],
      [-spec.acHalfWidth, spec.acY0, acBaseZ],
    ],
    [
      [-spec.acHalfWidth + acInset, spec.acY1 - 0.22, acTopZ],
      [spec.acHalfWidth - acInset, spec.acY1 - 0.22, acTopZ],
      [spec.acHalfWidth - acInset, spec.acY0 + 0.22, acTopZ],
      [-spec.acHalfWidth + acInset, spec.acY0 + 0.22, acTopZ],
    ],
    ROOF_POD,
    MAT_BODY,
    false,
    true,
  )
  const acMidY = (spec.acY0 + spec.acY1) / 2
  const acHalfLen = (spec.acY1 - spec.acY0) / 2 - 0.36
  for (const offset of [-0.5, 0.5] as const) {
    const vy0 = acMidY + offset * acHalfLen - acHalfLen * 0.34
    const vy1 = acMidY + offset * acHalfLen + acHalfLen * 0.34
    b.box(
      -spec.acHalfWidth + 0.24,
      spec.acHalfWidth - 0.24,
      vy0,
      vy1,
      acTopZ,
      acTopZ + 0.022,
      VENT_DARK,
      MAT_BODY,
      ['pz', 'px', 'nx', 'py', 'ny'],
    )
  }

  if (spec.frontHatch) {
    const [hy0, hy1] = spec.frontHatch
    b.box(-0.46, 0.46, hy0, hy1, roofZ, roofZ + 0.12, ROOF_HATCH, MAT_BODY, [
      'pz',
      'px',
      'nx',
      'py',
      'ny',
    ])
  }

  // Front grille and emissive headlights.
  b.box(-0.62, 0.62, hl, hl + 0.032, 0.66, 0.88, GRILLE_DARK, MAT_BODY, [
    'py',
    'px',
    'nx',
    'pz',
  ])
  for (const s of [-1, 1] as const) {
    const hx0 = Math.min(s * 0.74, s * 1.14)
    const hx1 = Math.max(s * 0.74, s * 1.14)
    b.box(hx0, hx1, hl, hl + 0.04, 0.68, 0.88, HEADLIGHT_WHITE, MAT_EMISSIVE, [
      'py',
      'px',
      'nx',
      'pz',
      'nz',
    ])
  }

  // Rear emissive taillights and flush high-mount brake strip on the sloped rear header.
  for (const s of [-1, 1] as const) {
    const tx0 = Math.min(s * 0.86, s * 1.15)
    const tx1 = Math.max(s * 0.86, s * 1.15)
    b.box(tx0, tx1, -hl - 0.04, -hl, 0.68, 1.06, TAILLIGHT_RED, MAT_EMISSIVE, [
      'ny',
      'px',
      'nx',
      'pz',
      'nz',
    ])
  }
  b.patch(
    upperBot[3],
    upperBot[2],
    upperTop[2],
    upperTop[3],
    0.32,
    0.68,
    0.82,
    0.9,
    0.025,
    [0, -1, 0],
    TAILLIGHT_RED,
    MAT_EMISSIVE,
  )

  // Four wheels resting at z = 0 with silver hubcaps facing outward.
  const wheelOuterX = hw + 0.015
  for (const y of [spec.frontAxleY, spec.rearAxleY]) {
    b.wheel(wheelOuterX, y, spec.wheelRadius, 0.28, 8, 1)
    b.wheel(-wheelOuterX, y, spec.wheelRadius, 0.28, 8, -1)
  }

  return b.build(spec.width, spec.length)
}

/** Builds a full-size 12.4m TransJakarta BRT city bus mesh. */
function buildBrtMesh(): VehicleMeshData {
  return buildCityBus({
    length: 12.4,
    width: 2.55,
    height: 3.25,
    wheelRadius: 0.5,
    frontAxleY: 3.65,
    rearAxleY: -3.45,
    bays: 4,
    frontRake: 0.34,
    rearRake: 0.12,
    acY0: -3.35,
    acY1: 1.65,
    acHalfWidth: 0.82,
    frontHatch: [3.25, 4.15],
  })
}

/** Builds a shorter 10.0m Non-BRT feeder / Metrotrans / Royaltrans city bus mesh. */
function buildStandardBusMesh(): VehicleMeshData {
  return buildCityBus({
    length: 10.0,
    width: 2.45,
    height: 3.05,
    wheelRadius: 0.46,
    frontAxleY: 2.85,
    rearAxleY: -2.75,
    bays: 3,
    frontRake: 0.44,
    rearRake: 0.18,
    acY0: 0.45,
    acY1: 3.05,
    acHalfWidth: 0.74,
  })
}

/** Builds a 5.6m compact Mikrotrans van/car mesh with a sloped hood and raked windshield. */
function buildMikrotransMesh(): VehicleMeshData {
  const b = new MeshBuilder()
  const width = 2.15
  const length = 5.6
  const hw = width / 2
  const hl = length / 2
  const skirtZ = 0.34
  const beltZ = 1.04
  const roofZ = 2.04
  const roofHw = 0.89
  const noseY = hl - 0.04
  const cowlY = 1.68
  const windTopY = 0.9
  const rearBotY = -hl + 0.04
  const rearTopY = -hl + 0.22

  // Dark underbody pan closes the underside.
  b.box(
    -hw + 0.06,
    hw - 0.06,
    rearBotY + 0.04,
    noseY - 0.06,
    0.28,
    skirtZ + 0.02,
    CHASSIS_DARK,
    MAT_BODY,
    ['nz', 'px', 'nx'],
  )

  // Lower route-colored main body section beneath the cabin beltline.
  b.frustum(
    [
      [-hw + 0.04, cowlY, skirtZ],
      [hw - 0.04, cowlY, skirtZ],
      [hw - 0.04, rearBotY, skirtZ],
      [-hw + 0.04, rearBotY, skirtZ],
    ],
    [
      [-hw, cowlY, beltZ],
      [hw, cowlY, beltZ],
      [hw, rearBotY, beltZ],
      [-hw, rearBotY, beltZ],
    ],
    ROUTE_FALLBACK,
    MAT_ROUTE,
    false,
    false,
  )

  // Distinct sloped front hood/bonnet tapering forward toward the nose.
  const hoodBot: [Vec3, Vec3, Vec3, Vec3] = [
    [-hw + 0.1, noseY, skirtZ],
    [hw - 0.1, noseY, skirtZ],
    [hw - 0.04, cowlY, skirtZ],
    [-hw + 0.04, cowlY, skirtZ],
  ]
  const hoodTop: [Vec3, Vec3, Vec3, Vec3] = [
    [-hw + 0.11, noseY, 0.88],
    [hw - 0.11, noseY, 0.88],
    [hw, cowlY, beltZ],
    [-hw, cowlY, beltZ],
  ]
  b.frustum(hoodBot, hoodTop, ROUTE_FALLBACK, MAT_ROUTE, false, true)

  // Front and rear dark bumpers.
  b.box(
    -hw + 0.04,
    hw - 0.04,
    noseY - 0.18,
    hl + 0.05,
    0.29,
    0.52,
    BUMPER_DARK,
    MAT_BODY,
  )
  b.box(
    -hw + 0.02,
    hw - 0.02,
    -hl - 0.05,
    rearBotY + 0.18,
    0.29,
    0.52,
    BUMPER_DARK,
    MAT_BODY,
  )

  // Thin crisp white beltline accent separating lower route body from upper cabin.
  b.box(
    -hw - 0.01,
    hw + 0.01,
    rearBotY - 0.01,
    cowlY + 0.02,
    beltZ - 0.02,
    beltZ + 0.06,
    PEARL_WHITE,
    MAT_BODY,
    ['px', 'nx', 'py', 'ny', 'pz'],
  )

  // White upper cabin with raked car windshield, tumblehome sides, and slightly angled hatch.
  const cabBot: [Vec3, Vec3, Vec3, Vec3] = [
    [-hw + 0.02, cowlY, beltZ + 0.06],
    [hw - 0.02, cowlY, beltZ + 0.06],
    [hw - 0.02, rearBotY, beltZ + 0.06],
    [-hw + 0.02, rearBotY, beltZ + 0.06],
  ]
  const cabTop: [Vec3, Vec3, Vec3, Vec3] = [
    [-roofHw, windTopY, roofZ],
    [roofHw, windTopY, roofZ],
    [roofHw, rearTopY, roofZ - 0.04],
    [-roofHw, rearTopY, roofZ - 0.04],
  ]
  b.frustum(cabBot, cabTop, PEARL_WHITE, MAT_BODY, false, true)

  // Slight roof crown and twin slim route-colored accent rails (no bus AC hump).
  b.box(
    -roofHw + 0.18,
    roofHw - 0.18,
    rearTopY + 0.18,
    windTopY - 0.16,
    roofZ - 0.02,
    roofZ + 0.06,
    PEARL_WHITE,
    MAT_BODY,
    ['pz', 'px', 'nx', 'py', 'ny'],
  )
  for (const s of [-1, 1] as const) {
    const rx0 = Math.min(s * 0.44, s * 0.62)
    const rx1 = Math.max(s * 0.44, s * 0.62)
    b.box(
      rx0,
      rx1,
      -1.9,
      0.4,
      roofZ + 0.05,
      roofZ + 0.14,
      ROUTE_FALLBACK,
      MAT_ROUTE,
      ['pz', 'px', 'nx', 'py', 'ny'],
    )
  }

  // Raked front car windshield.
  b.patch(
    cabBot[1],
    cabBot[0],
    cabTop[0],
    cabTop[1],
    0.07,
    0.93,
    0.08,
    0.88,
    0.02,
    [0, 1, 0.6],
    GLASS_TINT,
    MAT_GLASS,
  )

  // Rear hatch window.
  b.patch(
    cabBot[3],
    cabBot[2],
    cabTop[2],
    cabTop[3],
    0.1,
    0.9,
    0.14,
    0.84,
    0.02,
    [0, -1, 0.2],
    GLASS_TINT,
    MAT_GLASS,
  )

  // Trapezoidal front door window and rectangular rear side window split by a white B-pillar.
  for (const s of [-1, 1] as const) {
    const botA = s === 1 ? cabBot[2] : cabBot[0]
    const botB = s === 1 ? cabBot[1] : cabBot[3]
    const topA = s === 1 ? cabTop[2] : cabTop[0]
    const topB = s === 1 ? cabTop[1] : cabTop[3]
    const hint: Vec3 = [s, 0, 0.2]

    // Parameter u runs rear->front on +X side and front->rear on -X side.
    if (s === 1) {
      b.patch(
        botA,
        botB,
        topB,
        topA,
        0.06,
        0.56,
        0.08,
        0.84,
        0.02,
        hint,
        GLASS_TINT,
        MAT_GLASS,
      )
      b.patch(
        botA,
        botB,
        topB,
        topA,
        0.63,
        0.94,
        0.08,
        0.84,
        0.02,
        hint,
        GLASS_TINT,
        MAT_GLASS,
      )
    } else {
      b.patch(
        botA,
        botB,
        topB,
        topA,
        0.06,
        0.37,
        0.08,
        0.84,
        0.02,
        hint,
        GLASS_TINT,
        MAT_GLASS,
      )
      b.patch(
        botA,
        botB,
        topB,
        topA,
        0.44,
        0.94,
        0.08,
        0.84,
        0.02,
        hint,
        GLASS_TINT,
        MAT_GLASS,
      )
    }

    // Small compact car side mirrors embedded into the door panel.
    const mx0 = s === 1 ? hw - 0.06 : -hw - 0.16
    const mx1 = s === 1 ? hw + 0.16 : -hw + 0.06
    b.box(
      mx0,
      mx1,
      1.24,
      1.42,
      beltZ + 0.12,
      beltZ + 0.28,
      MIRROR_DARK,
      MAT_BODY,
    )
  }

  // Front grille and emissive headlights on the nose face.
  b.patch(
    hoodBot[1],
    hoodBot[0],
    hoodTop[0],
    hoodTop[1],
    0.24,
    0.76,
    0.36,
    0.86,
    0.024,
    [0, 1, 0],
    GRILLE_DARK,
    MAT_BODY,
  )
  b.patch(
    hoodBot[1],
    hoodBot[0],
    hoodTop[0],
    hoodTop[1],
    0.04,
    0.22,
    0.48,
    0.88,
    0.03,
    [0, 1, 0],
    HEADLIGHT_WHITE,
    MAT_EMISSIVE,
  )
  b.patch(
    hoodBot[1],
    hoodBot[0],
    hoodTop[0],
    hoodTop[1],
    0.78,
    0.96,
    0.48,
    0.88,
    0.03,
    [0, 1, 0],
    HEADLIGHT_WHITE,
    MAT_EMISSIVE,
  )

  // Rear emissive taillights.
  for (const s of [-1, 1] as const) {
    const tx0 = Math.min(s * 0.78, s * 1.0)
    const tx1 = Math.max(s * 0.78, s * 1.0)
    b.box(
      tx0,
      tx1,
      rearBotY - 0.04,
      rearBotY,
      0.58,
      0.94,
      TAILLIGHT_RED,
      MAT_EMISSIVE,
      ['ny', 'px', 'nx', 'pz', 'nz'],
    )
  }

  // Four compact car wheels resting at z = 0.
  const wheelOuterX = hw + 0.015
  for (const y of [1.78, -1.78]) {
    b.wheel(wheelOuterX, y, 0.36, 0.24, 8, 1)
    b.wheel(-wheelOuterX, y, 0.36, 0.24, 8, -1)
  }

  return b.build(width, length)
}

/** Maps an API bus type and route code to its 3D vehicle archetype. */
export function classifyVehicle(type: string, routeCode: string): VehicleKind {
  const kind = type.trim().toUpperCase()
  const code = routeCode.trim().toUpperCase()
  if (kind === 'MIKROTRANS' || code.startsWith('JAK.')) {
    return 'mikrotrans'
  }
  if (kind === 'BRT') {
    return 'brt'
  }
  return 'bus'
}

/** Returns cached procedural 3D meshes for all vehicle kinds. */
export function getVehicleMeshes(): Record<VehicleKind, VehicleMeshData> {
  if (!cachedMeshes) {
    cachedMeshes = {
      brt: buildBrtMesh(),
      bus: buildStandardBusMesh(),
      mikrotrans: buildMikrotransMesh(),
    }
  }
  return cachedMeshes
}
