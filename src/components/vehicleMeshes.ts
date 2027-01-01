/** Archetype keys for procedural 3D transit vehicle meshes. */
export type VehicleKind =
  | 'brt'
  | 'bus'
  | 'mikrotrans'
  | 'lrt'
  | 'lrt_jabodebek'
  | 'mrt'
  | 'krl'
  | 'whoosh'

/** Archetype keys for individual articulated LRT car meshes. */
export type LrtCarKind = 'lrt_car_front' | 'lrt_car_mid' | 'lrt_car_rear'

/** Physical length of a single articulated LRT car body in metres. */
export const LRT_CAR_LENGTH_M = 9.4

/** Center-to-center spacing between adjacent articulated LRT cars in metres. */
export const LRT_CAR_PITCH_M = 9.75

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
let cachedLrtCarMeshes: Record<LrtCarKind, VehicleMeshData> | null = null

/** Converts a hex color string like #rrggbb into normalized RGB floats. */
function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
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
  const abx = b[0] - a[0]
  const aby = b[1] - a[1]
  const abz = b[2] - a[2]
  const acx = c[0] - a[0]
  const acy = c[1] - a[1]
  const acz = c[2] - a[2]
  let nx = aby * acz - abz * acy
  let ny = abz * acx - abx * acz
  let nz = abx * acy - aby * acx
  const len = Math.hypot(nx, ny, nz)
  if (len < 1e-8) {
    nx = 0
    ny = 0
    nz = 1
  } else {
    const inv = 1 / len
    nx *= inv
    ny *= inv
    nz *= inv
  }
  if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) {
    nx = -nx
    ny = -ny
    nz = -nz
  }
  const ox = nx * outset
  const oy = ny * outset
  const oz = nz * outset
  const sample = (u: number, v: number): Vec3 => {
    const p0x = a[0] + (b[0] - a[0]) * u
    const p0y = a[1] + (b[1] - a[1]) * u
    const p0z = a[2] + (b[2] - a[2]) * u
    const p1x = d[0] + (c[0] - d[0]) * u
    const p1y = d[1] + (c[1] - d[1]) * u
    const p1z = d[2] + (c[2] - d[2]) * u
    return [
      p0x + (p1x - p0x) * v + ox,
      p0y + (p1y - p0y) * v + oy,
      p0z + (p1z - p0z) * v + oz,
    ]
  }
  return {
    corners: [sample(u0, v0), sample(u1, v0), sample(u1, v1), sample(u0, v1)],
    normal: [nx, ny, nz],
  }
}

type BoxFace = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz'

/** Accumulates flat- and smooth-shaded geometry into growable typed vertex and index buffers. */
class MeshBuilder {
  private verts = new Float32Array(256 * 10)
  private vertLen = 0
  private idxs = new Uint16Array(512)
  private idxLen = 0

  /** Ensures room for extra floats in the vertex buffer. */
  private ensureVerts(extra: number): void {
    const needed = this.vertLen + extra
    if (needed <= this.verts.length) return
    let next = this.verts.length
    while (next < needed) next *= 2
    const grown = new Float32Array(next)
    grown.set(this.verts.subarray(0, this.vertLen))
    this.verts = grown
  }

  /** Ensures room for extra indices in the index buffer. */
  private ensureIdxs(extra: number): void {
    const needed = this.idxLen + extra
    if (needed <= this.idxs.length) return
    let next = this.idxs.length
    while (next < needed) next *= 2
    const grown = new Uint16Array(next)
    grown.set(this.idxs.subarray(0, this.idxLen))
    this.idxs = grown
  }

  /** Appends one vertex with scalar position, unit normal, color, and material weight. */
  private pushVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    rgb: Rgb,
    mat: number,
  ): number {
    this.ensureVerts(10)
    const offset = this.vertLen
    const v = this.verts
    v[offset] = px
    v[offset + 1] = py
    v[offset + 2] = pz
    v[offset + 3] = nx
    v[offset + 4] = ny
    v[offset + 5] = nz
    v[offset + 6] = rgb[0]
    v[offset + 7] = rgb[1]
    v[offset + 8] = rgb[2]
    v[offset + 9] = mat
    this.vertLen = offset + 10
    return offset / 10
  }

  /** Appends one triangle index triplet to the index buffer. */
  private pushTri(i0: number, i1: number, i2: number): void {
    this.ensureIdxs(3)
    const offset = this.idxLen
    this.idxs[offset] = i0
    this.idxs[offset + 1] = i1
    this.idxs[offset + 2] = i2
    this.idxLen = offset + 3
  }

  /** Appends a flat-shaded quad oriented along hint without allocating temporary vectors. */
  quad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    hint: Vec3,
    rgb: Rgb,
    mat: number,
  ): void {
    const abx = b[0] - a[0]
    const aby = b[1] - a[1]
    const abz = b[2] - a[2]
    const acx = c[0] - a[0]
    const acy = c[1] - a[1]
    const acz = c[2] - a[2]
    let nx = aby * acz - abz * acy
    let ny = abz * acx - abx * acz
    let nz = abx * acy - aby * acx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) {
      nx = 0
      ny = 0
      nz = 1
    } else {
      const inv = 1 / len
      nx *= inv
      ny *= inv
      nz *= inv
    }
    let p1 = b
    let p3 = d
    if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) {
      nx = -nx
      ny = -ny
      nz = -nz
      p1 = d
      p3 = b
    }
    const i0 = this.pushVertex(a[0], a[1], a[2], nx, ny, nz, rgb, mat)
    const i1 = this.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, rgb, mat)
    const i2 = this.pushVertex(c[0], c[1], c[2], nx, ny, nz, rgb, mat)
    const i3 = this.pushVertex(p3[0], p3[1], p3[2], nx, ny, nz, rgb, mat)
    this.pushTri(i0, i1, i2)
    this.pushTri(i0, i2, i3)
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
    const treadStart = this.vertLen / 10

    // Smooth radial normals make the octagonal/decagonal tire look rounded under sun light.
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2
      const ny = Math.cos(a)
      const nz = Math.sin(a)
      const py = cy + ny * radius
      const pz = cz + nz * radius
      this.pushVertex(xInner, py, pz, 0, ny, nz, TIRE_RUBBER, MAT_BODY)
      this.pushVertex(xOuter, py, pz, 0, ny, nz, TIRE_RUBBER, MAT_BODY)
    }
    for (let i = 0; i < segments; i++) {
      const i0 = treadStart + i * 2
      const i1 = treadStart + ((i + 1) % segments) * 2
      if (sideSign === 1) {
        this.pushTri(i0, i1, i1 + 1)
        this.pushTri(i0, i1 + 1, i0 + 1)
      } else {
        this.pushTri(i0, i1 + 1, i1)
        this.pushTri(i0, i0 + 1, i1 + 1)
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
    const center = this.pushVertex(x, cy, cz, normalSign, 0, 0, rgb, MAT_BODY)
    const ringStart = this.vertLen / 10
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2
      this.pushVertex(
        x,
        cy + Math.cos(a) * radius,
        cz + Math.sin(a) * radius,
        normalSign,
        0,
        0,
        rgb,
        MAT_BODY,
      )
    }
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments
      if (normalSign === 1) {
        this.pushTri(center, ringStart + i, ringStart + next)
      } else {
        this.pushTri(center, ringStart + next, ringStart + i)
      }
    }
  }

  /** Emits an outset patch on a quad face without allocating corner tuples. */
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
    const abx = b[0] - a[0]
    const aby = b[1] - a[1]
    const abz = b[2] - a[2]
    const acx = c[0] - a[0]
    const acy = c[1] - a[1]
    const acz = c[2] - a[2]
    let nx = aby * acz - abz * acy
    let ny = abz * acx - abx * acz
    let nz = abx * acy - aby * acx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) {
      nx = 0
      ny = 0
      nz = 1
    } else {
      const inv = 1 / len
      nx *= inv
      ny *= inv
      nz *= inv
    }
    const dotHint = nx * hint[0] + ny * hint[1] + nz * hint[2]
    const flip = dotHint < 0
    if (flip) {
      nx = -nx
      ny = -ny
      nz = -nz
    }
    const ox = nx * outset
    const oy = ny * outset
    const oz = nz * outset
    /** Interpolates a bilinear (u, v) corner, shifts it along the normal, and appends a vertex. */
    const pushSample = (u: number, v: number): number => {
      const p0x = a[0] + (b[0] - a[0]) * u
      const p0y = a[1] + (b[1] - a[1]) * u
      const p0z = a[2] + (b[2] - a[2]) * u
      const p1x = d[0] + (c[0] - d[0]) * u
      const p1y = d[1] + (c[1] - d[1]) * u
      const p1z = d[2] + (c[2] - d[2]) * u
      return this.pushVertex(
        p0x + (p1x - p0x) * v + ox,
        p0y + (p1y - p0y) * v + oy,
        p0z + (p1z - p0z) * v + oz,
        nx,
        ny,
        nz,
        rgb,
        mat,
      )
    }
    const i0 = pushSample(u0, v0)
    const i1 = pushSample(u1, v0)
    const i2 = pushSample(u1, v1)
    const i3 = pushSample(u0, v1)
    // Match quad() winding check using the outset quad's actual edge cross product.
    const vtx = this.verts
    const o0 = i0 * 10
    const o1 = i1 * 10
    const o2 = i2 * 10
    const e1x = vtx[o1] - vtx[o0]
    const e1y = vtx[o1 + 1] - vtx[o0 + 1]
    const e1z = vtx[o1 + 2] - vtx[o0 + 2]
    const e2x = vtx[o2] - vtx[o0]
    const e2y = vtx[o2 + 1] - vtx[o0 + 1]
    const e2z = vtx[o2 + 2] - vtx[o0 + 2]
    const fnx = e1y * e2z - e1z * e2y
    const fny = e1z * e2x - e1x * e2z
    const fnz = e1x * e2y - e1y * e2x
    if (fnx * nx + fny * ny + fnz * nz < 0) {
      this.pushTri(i0, i3, i2)
      this.pushTri(i0, i2, i1)
    } else {
      this.pushTri(i0, i1, i2)
      this.pushTri(i0, i2, i3)
    }
  }

  /** Finalizes accumulated geometry into exact-sized typed arrays. */
  build(width: number, length: number): VehicleMeshData {
    return {
      vertices: this.verts.slice(0, this.vertLen),
      indices: this.idxs.slice(0, this.idxLen),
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

/** Appends an articulated LRT car body (and optional end noses/collars) to a mesh builder. */
function addLrtCarGeometry(
  b: MeshBuilder,
  carY0: number,
  carY1: number,
  width: number,
  roofHeight: number,
  isRear: boolean,
  isFront: boolean,
  rearCollar: boolean,
  frontCollar: boolean,
): void {
  const hw = width / 2
  const roofHw = hw - 0.14
  const underZ = 0.44
  const skirtBotZ = 0.56
  const beltZ = 1.22
  const roofZ = roofHeight - 0.28
  const acTopZ = roofHeight
  const noseLen = 1.95
  const shoulderLen = 1.05
  const wheelRadius = 0.36
  const wheelX = hw - 0.12

  /** Builds a min/max Y box mirrored symmetrically from a nose base outward along dir. */
  const noseBox = (
    dir: 1 | -1,
    baseY: number,
    x0: number,
    x1: number,
    dA: number,
    dB: number,
    z0: number,
    z1: number,
    rgb: Rgb,
    mat: number,
    faces?: Array<BoxFace>,
  ) => {
    const ya = baseY + dir * dA
    const yb = baseY + dir * dB
    b.box(x0, x1, Math.min(ya, yb), Math.max(ya, yb), z0, z1, rgb, mat, faces)
  }

  /** Builds a frustum ring ordered [fl, fr, rr, rl] with +Y always placed first. */
  const spanRing = (
    yLow: number,
    hwLow: number,
    zLow: number,
    yHigh: number,
    hwHigh: number,
    zHigh: number,
  ): [Vec3, Vec3, Vec3, Vec3] => [
    [-hwHigh, yHigh, zHigh],
    [hwHigh, yHigh, zHigh],
    [hwLow, yLow, zLow],
    [-hwLow, yLow, zLow],
  ]

  /** Builds a nose frustum ring ordered [fl, fr, rr, rl] relative to baseY along dir. */
  const noseRing = (
    dir: 1 | -1,
    baseY: number,
    dInner: number,
    hwInner: number,
    zInner: number,
    dOuter: number,
    hwOuter: number,
    zOuter: number,
  ): [Vec3, Vec3, Vec3, Vec3] => {
    const yInner = baseY + dir * dInner
    const yOuter = baseY + dir * dOuter
    if (dir === 1) {
      return spanRing(yInner, hwInner, zInner, yOuter, hwOuter, zOuter)
    }
    return spanRing(yOuter, hwOuter, zOuter, yInner, hwInner, zInner)
  }

  /** Builds the aerodynamic cab nose extending outward from baseY along dir. */
  const buildEndNose = (dir: 1 | -1, baseY: number) => {
    const dShoulder = shoulderLen
    const dTip = noseLen
    const dTipTop = shoulderLen + 0.2
    const tipInset = 0.06
    const shoulderLowHw = hw - 0.12
    const shoulderBeltHw = hw - 0.1
    const shoulderTopHw = roofHw - 0.1
    const tipLowHw = hw * 0.62
    const tipBeltHw = hw * 0.65
    const tipTopHw = hw * 0.62

    // Lower route-colored nose shoulder and tapered apron.
    const shLowBot = noseRing(
      dir,
      baseY,
      0,
      hw - 0.04,
      skirtBotZ,
      dShoulder,
      shoulderLowHw,
      skirtBotZ,
    )
    const shLowTop = noseRing(
      dir,
      baseY,
      0,
      hw,
      beltZ,
      dShoulder,
      shoulderBeltHw,
      beltZ,
    )
    b.frustum(shLowBot, shLowTop, ROUTE_FALLBACK, MAT_ROUTE, false, false)

    const noseLowBot = noseRing(
      dir,
      baseY,
      dShoulder,
      shoulderLowHw,
      skirtBotZ,
      dTip,
      tipLowHw,
      skirtBotZ,
    )
    const noseLowTop = noseRing(
      dir,
      baseY,
      dShoulder,
      shoulderBeltHw,
      beltZ,
      dTip - tipInset,
      tipBeltHw,
      beltZ,
    )
    b.frustum(noseLowBot, noseLowTop, ROUTE_FALLBACK, MAT_ROUTE, false, true)

    // Dark front/rear coupler apron beneath each nose tip.
    noseBox(
      dir,
      baseY,
      -tipLowHw + 0.02,
      tipLowHw - 0.02,
      dTip - 0.24,
      dTip + 0.08,
      0.38,
      0.66,
      BUMPER_DARK,
      MAT_BODY,
    )

    // Upper shoulder transitioning from main body height into cab brow.
    const shUpBot = noseRing(
      dir,
      baseY,
      0,
      hw,
      beltZ,
      dShoulder,
      shoulderBeltHw,
      beltZ,
    )
    const shUpTop = noseRing(
      dir,
      baseY,
      0,
      roofHw,
      roofZ,
      dShoulder,
      shoulderTopHw,
      roofZ - 0.08,
    )
    b.frustum(shUpBot, shUpTop, PEARL_WHITE, MAT_BODY, false, true)

    // Aerodynamic raked cab section.
    const cabBot = noseRing(
      dir,
      baseY,
      dShoulder,
      shoulderBeltHw,
      beltZ,
      dTip - tipInset,
      tipBeltHw,
      beltZ,
    )
    const cabTop = noseRing(
      dir,
      baseY,
      dShoulder,
      shoulderTopHw,
      roofZ - 0.08,
      dTipTop,
      tipTopHw,
      roofZ - 0.32,
    )
    b.frustum(cabBot, cabTop, PEARL_WHITE, MAT_BODY, false, true)

    // Side cab glass wrapped smoothly onto the nose shoulder flanks.
    for (const s of [-1, 1] as const) {
      const botA = s === 1 ? shUpBot[2] : shUpBot[0]
      const botB = s === 1 ? shUpBot[1] : shUpBot[3]
      const topA = s === 1 ? shUpTop[2] : shUpTop[0]
      const topB = s === 1 ? shUpTop[1] : shUpTop[3]
      b.patch(
        botA,
        botB,
        topB,
        topA,
        0.08,
        0.92,
        0.05,
        0.64,
        0.02,
        [s, dir * 0.15, 0],
        GLASS_TINT,
        MAT_GLASS,
      )
    }

    // Wrap-around dark cab bezel, panoramic windshield, and amber LED headsign.
    const faceBotA = dir === 1 ? cabBot[1] : cabBot[3]
    const faceBotB = dir === 1 ? cabBot[0] : cabBot[2]
    const faceTopA = dir === 1 ? cabTop[0] : cabTop[2]
    const faceTopB = dir === 1 ? cabTop[1] : cabTop[3]
    const faceHint: Vec3 = [0, dir, 0.35]

    const bezel = quadPatch(
      faceBotA,
      faceBotB,
      faceTopA,
      faceTopB,
      0.03,
      0.97,
      0.04,
      0.96,
      0.024,
      faceHint,
    )
    b.quad(
      bezel.corners[0],
      bezel.corners[1],
      bezel.corners[2],
      bezel.corners[3],
      bezel.normal,
      BEZEL_DARK,
      MAT_BODY,
    )
    b.patch(
      faceBotA,
      faceBotB,
      faceTopA,
      faceTopB,
      0.07,
      0.93,
      0.08,
      0.72,
      0.038,
      faceHint,
      GLASS_TINT,
      MAT_GLASS,
    )
    b.patch(
      faceBotA,
      faceBotB,
      faceTopA,
      faceTopB,
      0.2,
      0.8,
      0.79,
      0.9,
      0.044,
      faceHint,
      LED_AMBER,
      MAT_EMISSIVE,
    )

    // Emissive headlights on +Y nose and taillights on -Y nose.
    const lightColor = dir === 1 ? HEADLIGHT_WHITE : TAILLIGHT_RED
    const lBotA = dir === 1 ? noseLowBot[1] : noseLowBot[3]
    const lBotB = dir === 1 ? noseLowBot[0] : noseLowBot[2]
    const lTopA = dir === 1 ? noseLowTop[0] : noseLowTop[2]
    const lTopB = dir === 1 ? noseLowTop[1] : noseLowTop[3]
    const lHint: Vec3 = [0, dir, 0]
    b.patch(
      lBotA,
      lBotB,
      lTopA,
      lTopB,
      0.08,
      0.32,
      0.36,
      0.66,
      0.03,
      lHint,
      lightColor,
      MAT_EMISSIVE,
    )
    b.patch(
      lBotA,
      lBotB,
      lTopA,
      lTopB,
      0.68,
      0.92,
      0.36,
      0.66,
      0.03,
      lHint,
      lightColor,
      MAT_EMISSIVE,
    )
  }

  /** Appends a tapered dark bellows collar past one flat end to seal bends up to 20 degrees. */
  const buildBellowsCollar = (dir: 1 | -1, endY: number) => {
    const lipOut = (LRT_CAR_PITCH_M - LRT_CAR_LENGTH_M) * 0.5 + 0.22
    const innerHw = hw - 0.1
    const outerHw = hw - 0.16
    const botZ = 0.58
    const topZ = roofZ - 0.08
    const bBot = noseRing(
      dir,
      endY,
      -0.06,
      innerHw,
      botZ,
      lipOut,
      outerHw,
      botZ,
    )
    const bTop = noseRing(
      dir,
      endY,
      -0.06,
      innerHw,
      topZ,
      lipOut,
      outerHw,
      topZ,
    )
    b.frustum(bBot, bTop, CHASSIS_DARK, MAT_BODY, true, true)
    // Raised mid rib reinforces the pleated rubber gangway silhouette.
    noseBox(
      dir,
      endY,
      -innerHw + 0.02,
      innerHw - 0.02,
      0.02,
      0.16,
      botZ + 0.02,
      topZ + 0.02,
      BUMPER_DARK,
      MAT_BODY,
      ['px', 'nx', 'pz', 'py', 'ny'],
    )
  }

  const bodyY0 = isRear ? carY0 + noseLen : carY0
  const bodyY1 = isFront ? carY1 - noseLen : carY1
  const bodySpan = bodyY1 - bodyY0
  const midY = (bodyY0 + bodyY1) / 2

  // Solid dark underbody pan closes the underside of each car.
  const panY0 = isRear ? bodyY0 - shoulderLen + 0.06 : bodyY0
  const panY1 = isFront ? bodyY1 + shoulderLen - 0.06 : bodyY1
  b.box(
    -hw + 0.08,
    hw - 0.08,
    panY0,
    panY1,
    underZ,
    skirtBotZ + 0.02,
    CHASSIS_DARK,
    MAT_BODY,
    ['nz', 'px', 'nx'],
  )

  // Lower pearl-white skirt on the straight car body.
  b.frustum(
    spanRing(bodyY0, hw - 0.04, skirtBotZ, bodyY1, hw - 0.04, skirtBotZ),
    spanRing(bodyY0, hw, beltZ, bodyY1, hw, beltZ),
    PEARL_WHITE,
    MAT_BODY,
    false,
    false,
  )

  // Bold route-colored lower livery band running end-to-end along both sides.
  for (const s of [-1, 1] as const) {
    const lx0 = Math.min(s * (hw - 0.02), s * (hw + 0.015))
    const lx1 = Math.max(s * (hw - 0.02), s * (hw + 0.015))
    b.box(
      lx0,
      lx1,
      bodyY0 - 0.01,
      bodyY1 + 0.01,
      0.64,
      1.14,
      ROUTE_FALLBACK,
      MAT_ROUTE,
      [s === 1 ? 'px' : 'nx', 'py', 'ny', 'pz', 'nz'],
    )
  }

  // Upper pearl-white car body tapering slightly into the roof cantrail.
  const bodyUpperBot = spanRing(bodyY0, hw, beltZ, bodyY1, hw, beltZ)
  const bodyUpperTop = spanRing(bodyY0, roofHw, roofZ, bodyY1, roofHw, roofZ)
  b.frustum(bodyUpperBot, bodyUpperTop, PEARL_WHITE, MAT_BODY, false, true)

  // Upper side route stripe and wide roof edge trim keep corridor color visible top-down.
  const trimInnerX = roofHw - 0.36
  for (const s of [-1, 1] as const) {
    const x0 = Math.min(s * trimInnerX, s * (roofHw + 0.045))
    const x1 = Math.max(s * trimInnerX, s * (roofHw + 0.045))
    b.box(
      x0,
      x1,
      bodyY0 - 0.01,
      bodyY1 + 0.01,
      roofZ - 0.22,
      roofZ + 0.035,
      ROUTE_FALLBACK,
      MAT_ROUTE,
      ['pz', s === 1 ? 'px' : 'nx', 'py', 'ny'],
    )
  }
  b.box(
    -trimInnerX,
    trimInnerX,
    bodyY0,
    bodyY0 + 0.42,
    roofZ - 0.02,
    roofZ + 0.035,
    ROUTE_FALLBACK,
    MAT_ROUTE,
    ['pz', 'py', 'ny'],
  )
  b.box(
    -trimInnerX,
    trimInnerX,
    bodyY1 - 0.42,
    bodyY1,
    roofZ - 0.02,
    roofZ + 0.035,
    ROUTE_FALLBACK,
    MAT_ROUTE,
    ['pz', 'py', 'ny'],
  )

  // Continuous dark tinted glass window bands spanning each car side.
  const winPad = 0.16
  for (const s of [-1, 1] as const) {
    const botA = s === 1 ? bodyUpperBot[2] : bodyUpperBot[0]
    const botB = s === 1 ? bodyUpperBot[1] : bodyUpperBot[3]
    const topA = s === 1 ? bodyUpperTop[2] : bodyUpperTop[0]
    const topB = s === 1 ? bodyUpperTop[1] : bodyUpperTop[3]
    const hint: Vec3 = [s, 0, 0]
    const uFromY = (y: number) => {
      const raw = (y - bodyY0) / bodySpan
      return s === 1 ? raw : 1 - raw
    }
    const ua = Math.min(uFromY(bodyY0 + winPad), uFromY(bodyY1 - winPad))
    const ub = Math.max(uFromY(bodyY0 + winPad), uFromY(bodyY1 - winPad))
    b.patch(
      botA,
      botB,
      topB,
      topA,
      ua,
      ub,
      0.04,
      0.64,
      0.02,
      hint,
      GLASS_TINT,
      MAT_GLASS,
    )

    // Subtle slim pearl-white vertical door seams divide each car into three bays.
    for (const frac of [0.33, 0.67]) {
      const seamY = bodyY0 + bodySpan * frac
      const su0 = uFromY(seamY - 0.09)
      const su1 = uFromY(seamY + 0.09)
      b.patch(
        botA,
        botB,
        topB,
        topA,
        Math.min(su0, su1),
        Math.max(su0, su1),
        0.02,
        0.66,
        0.028,
        hint,
        PEARL_WHITE,
        MAT_BODY,
      )
    }
  }

  // Sleek beveled rooftop AC pod with twin dark vent grilles centered on each car.
  const acLen = Math.min(4.8, bodySpan * 0.56)
  const acY0 = midY - acLen / 2
  const acY1 = midY + acLen / 2
  const acHw = 0.72
  b.frustum(
    spanRing(acY0, acHw, roofZ, acY1, acHw, roofZ),
    spanRing(acY0 + 0.24, acHw - 0.1, acTopZ, acY1 - 0.24, acHw - 0.1, acTopZ),
    ROOF_POD,
    MAT_BODY,
    false,
    true,
  )
  const ventOffset = acLen * 0.22
  const ventHalf = acLen * 0.13
  for (const vOff of [-ventOffset, ventOffset]) {
    const vc = midY + vOff
    b.box(
      -acHw + 0.22,
      acHw - 0.22,
      vc - ventHalf,
      vc + ventHalf,
      acTopZ,
      acTopZ + 0.022,
      VENT_DARK,
      MAT_BODY,
      ['pz', 'px', 'nx', 'py', 'ny'],
    )
  }

  // Low roof ventilation hatch beside each AC pod toward the inner gangway.
  const hatchY = isRear ? bodyY1 - 0.95 : bodyY0 + 0.5
  if (bodySpan > 6.2) {
    b.box(
      -0.46,
      0.46,
      hatchY,
      hatchY + 0.75,
      roofZ,
      roofZ + 0.09,
      ROOF_HATCH,
      MAT_BODY,
      ['pz', 'px', 'nx', 'py', 'ny'],
    )
  }

  // Two dark rail bogies per car, each with two steel-rimmed wheel pairs resting at z = 0.
  const bogieSpread = Math.min(2.3, bodySpan * 0.28)
  for (const bogieY of [midY - bogieSpread, midY + bogieSpread]) {
    b.box(
      -hw + 0.16,
      hw - 0.16,
      bogieY - 0.98,
      bogieY + 0.98,
      0.24,
      0.56,
      CHASSIS_DARK,
      MAT_BODY,
    )
    for (const axleOff of [-0.58, 0.58]) {
      const cy = bogieY + axleOff
      b.wheel(wheelX, cy, wheelRadius, 0.18, 8, 1)
      b.wheel(-wheelX, cy, wheelRadius, 0.18, 8, -1)
    }
  }

  if (isRear) buildEndNose(-1, bodyY0)
  if (isFront) buildEndNose(1, bodyY1)
  if (rearCollar) buildBellowsCollar(-1, carY0)
  if (frontCollar) buildBellowsCollar(1, carY1)
}

/** Builds an articulated multi-car LRT consist with aerodynamic end cabs and dark bellows. */
function buildLrtConsistMesh(
  carCount: number,
  carLength: number,
  width: number,
  roofHeight: number,
): VehicleMeshData {
  const b = new MeshBuilder()
  const bellowsLen = carCount >= 4 ? 0.56 : 0.7
  const length = carCount * carLength + (carCount - 1) * bellowsLen
  const hw = width / 2
  const roofZ = roofHeight - 0.28
  const halfTotal = length / 2

  for (let i = 0; i < carCount; i++) {
    const carY0 = -halfTotal + i * (carLength + bellowsLen)
    const carY1 = carY0 + carLength
    addLrtCarGeometry(
      b,
      carY0,
      carY1,
      width,
      roofHeight,
      i === 0,
      i === carCount - 1,
      false,
      false,
    )

    // Dark articulated bellows/gangway connecting adjacent cars with accordion ribs.
    if (i < carCount - 1) {
      const b0 = carY1
      const b1 = b0 + bellowsLen
      const bMid = (b0 + b1) / 2
      b.box(
        -hw + 0.16,
        hw - 0.16,
        b0 - 0.04,
        b1 + 0.04,
        0.58,
        roofZ - 0.12,
        CHASSIS_DARK,
        MAT_BODY,
      )
      for (const rOff of [-bellowsLen * 0.28, 0, bellowsLen * 0.28]) {
        b.box(
          -hw + 0.11,
          hw - 0.11,
          bMid + rOff - 0.07,
          bMid + rOff + 0.07,
          0.6,
          roofZ - 0.09,
          BUMPER_DARK,
          MAT_BODY,
          ['px', 'nx', 'pz', 'py', 'ny'],
        )
      }
      for (const endY of [b0, b1]) {
        b.box(
          -hw + 0.06,
          hw - 0.06,
          endY - 0.06,
          endY + 0.06,
          0.56,
          roofZ - 0.06,
          VENT_DARK,
          MAT_BODY,
          ['px', 'nx', 'pz', 'py', 'ny'],
        )
      }
    }
  }

  return b.build(width, length)
}

/** Builds one standalone articulated LRT car mesh centered at the origin. */
function buildSingleLrtCarMesh(role: LrtCarKind): VehicleMeshData {
  const b = new MeshBuilder()
  const width = 2.65
  const roofHeight = 3.45
  const half = LRT_CAR_LENGTH_M / 2
  const isFront = role === 'lrt_car_front'
  const isRear = role === 'lrt_car_rear'
  addLrtCarGeometry(
    b,
    -half,
    half,
    width,
    roofHeight,
    isRear,
    isFront,
    !isRear,
    !isFront,
  )
  return b.build(width, LRT_CAR_LENGTH_M)
}

/** Returns cached procedural single-car meshes for articulated curve-following LRT trains. */
export function getLrtCarMeshes(): Record<LrtCarKind, VehicleMeshData> {
  if (!cachedLrtCarMeshes) {
    cachedLrtCarMeshes = {
      lrt_car_front: buildSingleLrtCarMesh('lrt_car_front'),
      lrt_car_mid: buildSingleLrtCarMesh('lrt_car_mid'),
      lrt_car_rear: buildSingleLrtCarMesh('lrt_car_rear'),
    }
  }
  return cachedLrtCarMeshes
}

/** Builds a 25.0m two-car LRT Jakarta (Hyundai Rotem) articulated train consist. */
function buildLrtMesh(): VehicleMeshData {
  return buildLrtConsistMesh(2, 12.15, 2.6, 3.4)
}

/** Builds a 58.0m six-car LRT Jabodebek (PT INKA) articulated train consist. */
function buildLrtJabodebekMesh(): VehicleMeshData {
  return buildLrtConsistMesh(6, 9.2, 2.65, 3.45)
}

/** Builds a 60.4m six-car Ratangga MRT Jakarta articulated train consist. */
function buildMrtMesh(): VehicleMeshData {
  return buildLrtConsistMesh(6, 9.6, 2.9, 3.65)
}

/** Builds an eight-car KRL Commuter Line train consist. */
function buildKrlMesh(): VehicleMeshData {
  return buildLrtConsistMesh(8, 9.6, 2.95, 3.85)
}

/** Builds an eight-car Whoosh high-speed train consist with wider CR400AF proportions. */
function buildWhooshMesh(): VehicleMeshData {
  return buildLrtConsistMesh(8, 9.6, 3.36, 4.05)
}

const KRL_ROUTE_CODES = new Set(['BOG', 'NAM', 'CIK', 'RAN', 'TAN', 'TP'])

/** Maps an API bus type and route code to its 3D vehicle archetype. */
export function classifyVehicle(type: string, routeCode: string): VehicleKind {
  const kind = type.trim().toUpperCase()
  const code = routeCode.trim().toUpperCase()
  if (kind === 'WHOOSH' || code === 'WHOOSH') {
    return 'whoosh'
  }
  if (kind === 'KRL' || kind === 'KERETA API' || KRL_ROUTE_CODES.has(code)) {
    return 'krl'
  }
  if (kind === 'MRT' || code === 'M1') {
    return 'mrt'
  }
  if (code === 'BK' || code === 'CB') {
    return 'lrt_jabodebek'
  }
  if (kind === 'LRT' || code === 'LRTJ') {
    return 'lrt'
  }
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
      lrt: buildLrtMesh(),
      lrt_jabodebek: buildLrtJabodebekMesh(),
      mrt: buildMrtMesh(),
      krl: buildKrlMesh(),
      whoosh: buildWhooshMesh(),
    }
  }
  return cachedMeshes
}
