import type { CustomLayerInterface, Map as MlMap } from 'maplibre-gl'
import { getVehicleMeshes } from './vehicleMeshes'
import type { VehicleKind, VehicleMeshData } from './vehicleMeshes'

/** Zoom range where 3D vehicles fade in from transparent to opaque. */
export const VEHICLE_3D_ZOOM: [number, number] = [15.3, 16.0]

/** Data source supplying live vehicle poses to the 3D custom layer. */
export type Bus3DSource = {
  forEachVehicle: (
    visit: (
      id: string,
      lng: number,
      lat: number,
      bearing: number,
      color: string,
      kind: VehicleKind,
    ) => void,
  ) => void
}

/** Control handle returned by {@link createBus3DLayer}. */
export type Bus3DLayerHandle = {
  layer: CustomLayerInterface
  setSelected: (busNo: string | null) => void
  repaint: () => void
}

/** Optional configuration for {@link createBus3DLayer}. */
type Bus3DLayerOptions = {
  id?: string
  minZoom?: number
  fadeEndZoom?: number
  dimOpacity?: number
}

// MapLibre uses the mean spherical Earth radius (src/geo/lng_lat.ts) for Mercator scaling.
const EARTH_RADIUS = 6371008.8
const EARTH_CIRCUMFERENCE = 2 * Math.PI * EARTH_RADIUS
const MAX_MERCATOR_LAT = 85.05112877980659
const DEG_TO_RAD = Math.PI / 180
const BOUNDS_PAD_DEG = 0.002

// Stride constants: vertex has 10 floats, body instance has 9, shadow instance has 11.
const VERTEX_STRIDE_BYTES = 10 * 4
const BODY_INSTANCE_FLOATS = 9
const BODY_INSTANCE_BYTES = BODY_INSTANCE_FLOATS * 4
const SHADOW_INSTANCE_FLOATS = 11
const SHADOW_INSTANCE_BYTES = SHADOW_INSTANCE_FLOATS * 4
const INITIAL_INSTANCE_CAPACITY = 128
const MAX_COLOR_CACHE = 256

const DEFAULT_COLOR: [number, number, number] = [0, 0.337, 0.651]
const VEHICLE_KINDS: Array<VehicleKind> = ['brt', 'bus', 'mikrotrans']

// Key light direction toward top-left (NW + up) in MapLibre Mercator (+X East, +Y South, +Z Up).
const SUN_DIR: [number, number, number] = normalize3(-0.42, -0.52, 0.74)

// Scale curve knots: [zoom, visualScaleMultiplier].
const SCALE_KNOTS: Array<[number, number]> = [
  [15.5, 2.15],
  [16.5, 1.65],
  [17.5, 1.3],
  [18.5, 1.1],
  [19.0, 1.0],
]

const BODY_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec3 a_color;
layout(location = 3) in float a_mat;

layout(location = 4) in vec2 i_offset;
layout(location = 5) in vec2 i_scaleRot;
layout(location = 6) in vec4 i_routeColorAlpha;
layout(location = 7) in float i_selected;

uniform mat4 u_matrix;

out vec3 v_worldPos;
out vec3 v_normal;
out vec3 v_color;
out vec3 v_routeColor;
out float v_alpha;
out float v_mat;
out float v_localZ;
out float v_selected;

void main() {
  float scale = i_scaleRot.x;
  float rad = i_scaleRot.y;
  float c = cos(rad);
  float s = sin(rad);

  // Local space (+X right, +Y forward, +Z up) mapped to Mercator (+X East, +Y South, +Z up).
  vec3 rotated = vec3(
    a_pos.x * c + a_pos.y * s,
    a_pos.x * s - a_pos.y * c,
    a_pos.z
  );
  vec3 worldPos = vec3(
    i_offset.x + rotated.x * scale,
    i_offset.y + rotated.y * scale,
    rotated.z * scale
  );

  gl_Position = u_matrix * vec4(worldPos, 1.0);
  v_worldPos = worldPos;
  // Rotation is orthogonal so normals transform with the same matrix despite det = -1.
  v_normal = vec3(
    a_normal.x * c + a_normal.y * s,
    a_normal.x * s - a_normal.y * c,
    a_normal.z
  );
  v_color = a_color;
  v_routeColor = i_routeColorAlpha.rgb;
  v_alpha = i_routeColorAlpha.a;
  v_mat = a_mat;
  v_localZ = a_pos.z;
  v_selected = i_selected;
}
`

const BODY_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec3 u_cameraPos;
uniform vec3 u_sunDir;

in vec3 v_worldPos;
in vec3 v_normal;
in vec3 v_color;
in vec3 v_routeColor;
in float v_alpha;
in float v_mat;
in float v_localZ;
in float v_selected;

out vec4 outColor;

void main() {
  vec3 n = normalize(v_normal);
  vec3 viewDir = normalize(u_cameraPos - v_worldPos);
  vec3 lit;

  if (v_mat < -1.5) {
    // Emissive lights and LED destination sign stay bright regardless of sun angle.
    lit = clamp(v_color * 1.06, 0.0, 1.0);
  } else if (v_mat < -0.5) {
    // Glossy tinted glass with sky reflection gradient, Fresnel lift, and crisp sun specular.
    vec3 halfVec = normalize(u_sunDir + viewDir);
    vec3 refl = reflect(-viewDir, n);
    float skyFactor = smoothstep(-0.2, 0.8, refl.z);
    vec3 skyTint = mix(vec3(0.28, 0.34, 0.42), vec3(0.76, 0.87, 0.99), skyFactor);
    vec3 base = mix(vec3(0.08, 0.13, 0.2), v_color, 0.35);
    float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
    float spec = pow(max(dot(n, halfVec), 0.0), 48.0);
    float ao = mix(0.84, 1.0, smoothstep(0.0, 1.1, v_localZ));
    lit = (mix(base, skyTint, 0.26 + 0.42 * fresnel) + vec3(1.0, 0.97, 0.92) * (spec * 0.72)) * ao;
  } else {
    // Matte-lacquered diffuse body and trim with hemisphere ambient and ground-proximity AO.
    vec3 base = mix(v_color, v_routeColor, clamp(v_mat, 0.0, 1.0));
    float rawNdotL = dot(n, u_sunDir);
    float diffuse = max(rawNdotL, 0.0);
    float wrap = rawNdotL * 0.5 + 0.5;
    vec3 hemi = mix(vec3(0.68, 0.66, 0.63), vec3(0.84, 0.9, 0.98), n.z * 0.5 + 0.5);
    vec3 sunColor = vec3(1.0, 0.97, 0.91);
    vec3 halfVec = normalize(u_sunDir + viewDir);
    float spec = pow(max(dot(n, halfVec), 0.0), 22.0) * 0.13;
    float ao = mix(0.72, 1.0, smoothstep(0.0, 0.95, v_localZ));
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 2.5) * v_selected * 0.2;
    vec3 shade = hemi * (0.48 + 0.16 * wrap) + sunColor * (diffuse * 0.58);
    lit = (base * shade + sunColor * spec + mix(v_routeColor, vec3(1.0), 0.5) * rim) * ao;
  }

  lit = clamp(lit, 0.0, 1.0);
  outColor = vec4(lit * v_alpha, v_alpha);
}
`

const SHADOW_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;

layout(location = 1) in vec2 i_offset;
layout(location = 2) in vec2 i_scaleRot;
layout(location = 3) in vec2 i_halfSize;
layout(location = 4) in float i_alpha;
layout(location = 5) in vec3 i_color;
layout(location = 6) in float i_selected;

uniform mat4 u_matrix;

out vec2 v_localMeters;
out vec2 v_halfSize;
out float v_alpha;
out vec3 v_color;
out float v_selected;

void main() {
  float scale = i_scaleRot.x;
  float rad = i_scaleRot.y;
  float c = cos(rad);
  float s = sin(rad);

  // Expand quad past the vehicle footprint so the soft penumbra and selection halo never clip.
  float pad = i_selected > 0.5 ? 1.55 : 0.9;
  vec2 extent = i_halfSize + vec2(pad);
  vec2 localPos = a_quad * extent;

  // Offset shadow slightly opposite the NW key light (SE in Mercator: +X East, +Y South).
  float shadowShiftX = 0.24 * scale;
  float shadowShiftY = 0.24 * scale;
  vec2 rotated = vec2(
    localPos.x * c + localPos.y * s,
    localPos.x * s - localPos.y * c
  );
  vec3 worldPos = vec3(
    i_offset.x + shadowShiftX * (1.0 - i_selected) + rotated.x * scale,
    i_offset.y + shadowShiftY * (1.0 - i_selected) + rotated.y * scale,
    0.03 * scale
  );

  gl_Position = u_matrix * vec4(worldPos, 1.0);
  v_localMeters = localPos;
  v_halfSize = i_halfSize;
  v_alpha = i_alpha;
  v_color = i_color;
  v_selected = i_selected;
}
`

const SHADOW_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_localMeters;
in vec2 v_halfSize;
in float v_alpha;
in vec3 v_color;
in float v_selected;

out vec4 outColor;

float sdRoundRect(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - (halfSize - vec2(radius));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

void main() {
  float radius = min(v_halfSize.x, v_halfSize.y) * 0.45;
  float d = sdRoundRect(v_localMeters, v_halfSize + vec2(0.1), radius);

  float shadowAlpha = smoothstep(0.62, -0.35, d) * (v_selected > 0.5 ? 0.44 : 0.38);
  vec3 shadowColor = vec3(0.06, 0.09, 0.14);
  vec3 rgb = shadowColor * shadowAlpha;
  float a = shadowAlpha;

  if (v_selected > 0.5) {
    // Draw a subtle route-tinted ring outside the contact shadow for the selected bus.
    float haloOuter = smoothstep(1.15, 0.38, d);
    float ring = smoothstep(0.12, 0.36, d) * smoothstep(0.92, 0.56, d);
    vec3 haloColor = mix(v_color, vec3(0.1, 0.45, 0.9), 0.35);
    float haloAlpha = clamp(haloOuter * 0.16 + ring * 0.62, 0.0, 0.72);
    // Composite halo under the darker contact shadow inside the footprint.
    float outA = a + haloAlpha * (1.0 - a);
    rgb = rgb + haloColor * haloAlpha * (1.0 - a);
    a = outA;
  }

  float finalAlpha = a * v_alpha;
  outColor = vec4(rgb * v_alpha, finalAlpha);
}
`

type InstanceBuffer = {
  data: Float32Array
  count: number
  strideFloats: number
  buffer: WebGLBuffer
  gpuCapacityFloats: number
}

type MeshGpuState = {
  vao: WebGLVertexArrayObject
  vertexBuffer: WebGLBuffer
  indexBuffer: WebGLBuffer
  indexCount: number
  instances: InstanceBuffer
  width: number
  length: number
}

type SelectedVehicle = {
  kind: VehicleKind
  mercX: number
  mercY: number
  scale: number
  bearingRad: number
  r: number
  g: number
  b: number
}

type GlResources = {
  gl: WebGL2RenderingContext
  bodyProgram: WebGLProgram
  bodyMatrixLoc: WebGLUniformLocation | null
  bodyCameraPosLoc: WebGLUniformLocation | null
  bodySunDirLoc: WebGLUniformLocation | null
  shadowProgram: WebGLProgram
  shadowMatrixLoc: WebGLUniformLocation | null
  shadowVao: WebGLVertexArrayObject
  shadowQuadBuffer: WebGLBuffer
  shadowInstances: InstanceBuffer
  meshes: Record<VehicleKind, MeshGpuState>
}

/** Normalizes a 3D vector tuple. */
function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

/** Converts longitude in degrees to Web Mercator X in [0, 1]. */
function mercatorXFromLng(lng: number): number {
  return (180 + lng) / 360
}

/** Converts latitude in degrees to Web Mercator Y in [0, 1]. */
function mercatorYFromLat(lat: number): number {
  const clamped = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat))
  return (
    (180 -
      (180 / Math.PI) *
        Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360))) /
    360
  )
}

/** Returns the length of one metre in Mercator coordinate units at the given latitude. */
function meterInMercator(lat: number): number {
  const clamped = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat))
  return 1 / (EARTH_CIRCUMFERENCE * Math.cos(clamped * DEG_TO_RAD))
}

/** Evaluates smoothstep interpolation between 0 and 1. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Computes the visual scale multiplier for the current zoom level using piecewise linear knots. */
function getVisualScale(zoom: number): number {
  const first = SCALE_KNOTS[0]
  if (zoom <= first[0]) return first[1]
  for (let i = 1; i < SCALE_KNOTS.length; i++) {
    const prev = SCALE_KNOTS[i - 1]
    const next = SCALE_KNOTS[i]
    if (zoom <= next[0]) {
      const t = (zoom - prev[0]) / (next[0] - prev[0])
      return prev[1] + (next[1] - prev[1]) * t
    }
  }
  return SCALE_KNOTS[SCALE_KNOTS.length - 1][1]
}

/** Parses a hex color string into normalized RGB floats using a bounded cache. */
function parseHexColor(
  raw: string,
  cache: Map<string, [number, number, number]>,
): [number, number, number] {
  const cached = cache.get(raw)
  if (cached) return cached

  let hex = raw.trim()
  if (hex.startsWith('#')) hex = hex.slice(1)
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
  }
  let parsed: [number, number, number] = DEFAULT_COLOR
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    parsed = [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ]
  }
  if (cache.size >= MAX_COLOR_CACHE) cache.clear()
  cache.set(raw, parsed)
  return parsed
}

/** Compiles a single WebGL2 shader and returns null on error. */
function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label: string,
): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn(
      `Bus3DLayer shader compile failed (${label}):`,
      gl.getShaderInfoLog(shader),
    )
    gl.deleteShader(shader)
    return null
  }
  return shader
}

/** Links vertex and fragment shaders into a WebGL2 program and cleans up intermediate objects. */
function createProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
  label: string,
): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSource, `${label}:vert`)
  const frag = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    fragSource,
    `${label}:frag`,
  )
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert)
    if (frag) gl.deleteShader(frag)
    return null
  }
  // DOM types omit null, though browsers return null after WebGL context loss.
  const program = gl.createProgram() as WebGLProgram | null
  if (!program) {
    gl.deleteShader(vert)
    gl.deleteShader(frag)
    return null
  }
  gl.attachShader(program, vert)
  gl.attachShader(program, frag)
  gl.linkProgram(program)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn(
      `Bus3DLayer program link failed (${label}):`,
      gl.getProgramInfoLog(program),
    )
    gl.deleteProgram(program)
    return null
  }
  return program
}

/** Ensures a growable Float32Array instance buffer can hold at least one more instance. */
function ensureInstanceCapacity(
  buf: InstanceBuffer,
  neededInstances: number,
): void {
  const neededFloats = neededInstances * buf.strideFloats
  if (neededFloats <= buf.data.length) return
  let nextFloats =
    buf.data.length || INITIAL_INSTANCE_CAPACITY * buf.strideFloats
  while (nextFloats < neededFloats) nextFloats *= 2
  const grown = new Float32Array(nextFloats)
  grown.set(buf.data)
  buf.data = grown
}

/** Uploads the populated slice of an instance buffer to the GPU, resizing only when needed. */
function uploadInstanceBuffer(
  gl: WebGL2RenderingContext,
  buf: InstanceBuffer,
): void {
  const usedFloats = buf.count * buf.strideFloats
  if (usedFloats === 0) return
  gl.bindBuffer(gl.ARRAY_BUFFER, buf.buffer)
  if (usedFloats > buf.gpuCapacityFloats) {
    gl.bufferData(gl.ARRAY_BUFFER, buf.data, gl.DYNAMIC_DRAW)
    buf.gpuCapacityFloats = buf.data.length
  } else {
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.data.subarray(0, usedFloats))
  }
}

/** Appends one vehicle body instance into the given growable buffer. */
function pushBodyInstance(
  buf: InstanceBuffer,
  offsetX: number,
  offsetY: number,
  scale: number,
  bearingRad: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  selected: number,
): void {
  ensureInstanceCapacity(buf, buf.count + 1)
  const i = buf.count * BODY_INSTANCE_FLOATS
  const d = buf.data
  d[i] = offsetX
  d[i + 1] = offsetY
  d[i + 2] = scale
  d[i + 3] = bearingRad
  d[i + 4] = r
  d[i + 5] = g
  d[i + 6] = b
  d[i + 7] = alpha
  d[i + 8] = selected
  buf.count += 1
}

/** Appends one ground contact shadow instance into the given growable buffer. */
function pushShadowInstance(
  buf: InstanceBuffer,
  offsetX: number,
  offsetY: number,
  scale: number,
  bearingRad: number,
  halfW: number,
  halfL: number,
  alpha: number,
  r: number,
  g: number,
  b: number,
  selected: number,
): void {
  ensureInstanceCapacity(buf, buf.count + 1)
  const i = buf.count * SHADOW_INSTANCE_FLOATS
  const d = buf.data
  d[i] = offsetX
  d[i + 1] = offsetY
  d[i + 2] = scale
  d[i + 3] = bearingRad
  d[i + 4] = halfW
  d[i + 5] = halfL
  d[i + 6] = alpha
  d[i + 7] = r
  d[i + 8] = g
  d[i + 9] = b
  d[i + 10] = selected
  buf.count += 1
}

/** Creates the WebGL2 VAO and buffers for a single vehicle mesh archetype. */
function createMeshGpuState(
  gl: WebGL2RenderingContext,
  mesh: VehicleMeshData,
): MeshGpuState | null {
  const vao = gl.createVertexArray() as WebGLVertexArrayObject | null
  const vertexBuffer = gl.createBuffer() as WebGLBuffer | null
  const indexBuffer = gl.createBuffer() as WebGLBuffer | null
  const instanceGlBuffer = gl.createBuffer() as WebGLBuffer | null
  if (!vao || !vertexBuffer || !indexBuffer || !instanceGlBuffer) {
    if (vao) gl.deleteVertexArray(vao)
    if (vertexBuffer) gl.deleteBuffer(vertexBuffer)
    if (indexBuffer) gl.deleteBuffer(indexBuffer)
    if (instanceGlBuffer) gl.deleteBuffer(instanceGlBuffer)
    return null
  }

  gl.bindVertexArray(vao)

  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 12)
  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 24)
  gl.enableVertexAttribArray(3)
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 36)

  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW)

  const initialData = new Float32Array(
    INITIAL_INSTANCE_CAPACITY * BODY_INSTANCE_FLOATS,
  )
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceGlBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, initialData, gl.DYNAMIC_DRAW)

  gl.enableVertexAttribArray(4)
  gl.vertexAttribPointer(4, 2, gl.FLOAT, false, BODY_INSTANCE_BYTES, 0)
  gl.vertexAttribDivisor(4, 1)

  gl.enableVertexAttribArray(5)
  gl.vertexAttribPointer(5, 2, gl.FLOAT, false, BODY_INSTANCE_BYTES, 8)
  gl.vertexAttribDivisor(5, 1)

  gl.enableVertexAttribArray(6)
  gl.vertexAttribPointer(6, 4, gl.FLOAT, false, BODY_INSTANCE_BYTES, 16)
  gl.vertexAttribDivisor(6, 1)

  gl.enableVertexAttribArray(7)
  gl.vertexAttribPointer(7, 1, gl.FLOAT, false, BODY_INSTANCE_BYTES, 32)
  gl.vertexAttribDivisor(7, 1)

  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)

  return {
    vao,
    vertexBuffer,
    indexBuffer,
    indexCount: mesh.indices.length,
    instances: {
      data: initialData,
      count: 0,
      strideFloats: BODY_INSTANCE_FLOATS,
      buffer: instanceGlBuffer,
      gpuCapacityFloats: initialData.length,
    },
    width: mesh.width,
    length: mesh.length,
  }
}

/** Creates the WebGL2 VAO and buffers for the instanced ground contact shadow quad. */
function createShadowResources(gl: WebGL2RenderingContext): {
  vao: WebGLVertexArrayObject
  quadBuffer: WebGLBuffer
  instances: InstanceBuffer
} | null {
  const vao = gl.createVertexArray() as WebGLVertexArrayObject | null
  const quadBuffer = gl.createBuffer() as WebGLBuffer | null
  const instanceGlBuffer = gl.createBuffer() as WebGLBuffer | null
  if (!vao || !quadBuffer || !instanceGlBuffer) {
    if (vao) gl.deleteVertexArray(vao)
    if (quadBuffer) gl.deleteBuffer(quadBuffer)
    if (instanceGlBuffer) gl.deleteBuffer(instanceGlBuffer)
    return null
  }

  gl.bindVertexArray(vao)

  const quadVertices = new Float32Array([
    -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
  ])
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, quadVertices, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)

  const initialData = new Float32Array(
    INITIAL_INSTANCE_CAPACITY * SHADOW_INSTANCE_FLOATS,
  )
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceGlBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, initialData, gl.DYNAMIC_DRAW)

  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 0)
  gl.vertexAttribDivisor(1, 1)

  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 8)
  gl.vertexAttribDivisor(2, 1)

  gl.enableVertexAttribArray(3)
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 16)
  gl.vertexAttribDivisor(3, 1)

  gl.enableVertexAttribArray(4)
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 24)
  gl.vertexAttribDivisor(4, 1)

  gl.enableVertexAttribArray(5)
  gl.vertexAttribPointer(5, 3, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 28)
  gl.vertexAttribDivisor(5, 1)

  gl.enableVertexAttribArray(6)
  gl.vertexAttribPointer(6, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 40)
  gl.vertexAttribDivisor(6, 1)

  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)

  return {
    vao,
    quadBuffer,
    instances: {
      data: initialData,
      count: 0,
      strideFloats: SHADOW_INSTANCE_FLOATS,
      buffer: instanceGlBuffer,
      gpuCapacityFloats: initialData.length,
    },
  }
}

/** Releases all WebGL2 programs, VAOs, and buffers owned by this layer. */
function disposeGlResources(res: GlResources): void {
  const { gl } = res
  if (gl.isContextLost()) return
  for (const kind of VEHICLE_KINDS) {
    const mesh = res.meshes[kind]
    gl.deleteVertexArray(mesh.vao)
    gl.deleteBuffer(mesh.vertexBuffer)
    gl.deleteBuffer(mesh.indexBuffer)
    gl.deleteBuffer(mesh.instances.buffer)
  }
  gl.deleteVertexArray(res.shadowVao)
  gl.deleteBuffer(res.shadowQuadBuffer)
  gl.deleteBuffer(res.shadowInstances.buffer)
  gl.deleteProgram(res.bodyProgram)
  gl.deleteProgram(res.shadowProgram)
}

/** Initializes shaders, VAOs, and mesh buffers for the layer. Returns null on failure. */
function initGlResources(gl: WebGL2RenderingContext): GlResources | null {
  if (gl.isContextLost()) return null
  const bodyProgram = createProgram(
    gl,
    BODY_VERTEX_SHADER,
    BODY_FRAGMENT_SHADER,
    'body',
  )
  const shadowProgram = createProgram(
    gl,
    SHADOW_VERTEX_SHADER,
    SHADOW_FRAGMENT_SHADER,
    'shadow',
  )
  if (!bodyProgram || !shadowProgram) {
    if (bodyProgram) gl.deleteProgram(bodyProgram)
    if (shadowProgram) gl.deleteProgram(shadowProgram)
    return null
  }

  const shadow = createShadowResources(gl)
  if (!shadow) {
    gl.deleteProgram(bodyProgram)
    gl.deleteProgram(shadowProgram)
    return null
  }

  const meshData = getVehicleMeshes()
  const meshes = {} as Record<VehicleKind, MeshGpuState>
  const created: Array<MeshGpuState> = []
  for (const kind of VEHICLE_KINDS) {
    const state = createMeshGpuState(gl, meshData[kind])
    if (!state) {
      for (const item of created) {
        gl.deleteVertexArray(item.vao)
        gl.deleteBuffer(item.vertexBuffer)
        gl.deleteBuffer(item.indexBuffer)
        gl.deleteBuffer(item.instances.buffer)
      }
      gl.deleteVertexArray(shadow.vao)
      gl.deleteBuffer(shadow.quadBuffer)
      gl.deleteBuffer(shadow.instances.buffer)
      gl.deleteProgram(bodyProgram)
      gl.deleteProgram(shadowProgram)
      return null
    }
    meshes[kind] = state
    created.push(state)
  }

  return {
    gl,
    bodyProgram,
    bodyMatrixLoc: gl.getUniformLocation(bodyProgram, 'u_matrix'),
    bodyCameraPosLoc: gl.getUniformLocation(bodyProgram, 'u_cameraPos'),
    bodySunDirLoc: gl.getUniformLocation(bodyProgram, 'u_sunDir'),
    shadowProgram,
    shadowMatrixLoc: gl.getUniformLocation(shadowProgram, 'u_matrix'),
    shadowVao: shadow.vao,
    shadowQuadBuffer: shadow.quadBuffer,
    shadowInstances: shadow.instances,
    meshes,
  }
}

/**
 * Extracts the camera eye position in Relative-to-Center Mercator space from the
 * inverse of the shifted column-major projection matrix (solving M * eye = [0, 0, -1, 0]).
 */
function extractCameraPosFromMatrix(m: Float64Array, out: Float32Array): void {
  const m00 = m[0]
  const m10 = m[1]
  const m30 = m[3]
  const m01 = m[4]
  const m11 = m[5]
  const m31 = m[7]
  const m02 = m[8]
  const m12 = m[9]
  const m32 = m[11]
  const m03 = m[12]
  const m13 = m[13]
  const m33 = m[15]

  // Cofactors of row 2 of M give column 2 of inv(M) up to a shared sign/determinant factor
  // that cancels out when dividing by homogeneous w.
  const x = -(
    m01 * (m12 * m33 - m32 * m13) -
    m02 * (m11 * m33 - m31 * m13) +
    m03 * (m11 * m32 - m31 * m12)
  )
  const y =
    m00 * (m12 * m33 - m32 * m13) -
    m02 * (m10 * m33 - m30 * m13) +
    m03 * (m10 * m32 - m30 * m12)
  const z = -(
    m00 * (m11 * m33 - m31 * m13) -
    m01 * (m10 * m33 - m30 * m13) +
    m03 * (m10 * m31 - m30 * m11)
  )
  const w =
    m00 * (m11 * m32 - m31 * m12) -
    m01 * (m10 * m32 - m30 * m12) +
    m02 * (m10 * m31 - m30 * m11)

  if (Math.abs(w) < 1e-24) {
    out[0] = 0
    out[1] = 0
    out[2] = 1
    return
  }

  const cx = x / w
  const cy = y / w
  const cz = z / w
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) {
    out[0] = 0
    out[1] = 0
    out[2] = 1
    return
  }
  out[0] = cx
  out[1] = cy
  out[2] = cz
}

/** Shifts column 3 of a column-major 4x4 matrix by (ox, oy, 0) in float64 for RTE precision. */
function buildRteMatrix(
  raw: ArrayLike<number>,
  ox: number,
  oy: number,
  out64: Float64Array,
  out32: Float32Array,
): void {
  for (let i = 0; i < 12; i++) {
    out64[i] = raw[i]
  }
  out64[12] = raw[0] * ox + raw[4] * oy + raw[12]
  out64[13] = raw[1] * ox + raw[5] * oy + raw[13]
  out64[14] = raw[2] * ox + raw[6] * oy + raw[14]
  out64[15] = raw[3] * ox + raw[7] * oy + raw[15]
  for (let i = 0; i < 16; i++) {
    out32[i] = out64[i]
  }
}

/** Restores the default WebGL2 state expected by MapLibre after a custom layer draws. */
function restoreGlState(gl: WebGL2RenderingContext): void {
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)
  gl.colorMask(true, true, true, true)
  gl.depthMask(true)
  gl.depthFunc(gl.LEQUAL)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
}

/** Resets per-frame instance counts and selection scratch state before collecting vehicles. */
function resetFrameBuffers(
  res: GlResources,
  selected: SelectedVehicle & { visible: boolean },
): void {
  for (const kind of VEHICLE_KINDS) {
    res.meshes[kind].instances.count = 0
  }
  res.shadowInstances.count = 0
  selected.visible = false
}

/**
 * Creates a MapLibre v6 WebGL2 3D custom layer that renders instanced live vehicles
 * with Relative-to-Center coordinates, contact shadows, and selection dimming.
 */
export function createBus3DLayer(
  source: Bus3DSource,
  options?: Bus3DLayerOptions,
): Bus3DLayerHandle {
  const id = options?.id ?? 'buses-3d'
  const minZoom = options?.minZoom ?? VEHICLE_3D_ZOOM[0]
  const fadeEndZoom = options?.fadeEndZoom ?? VEHICLE_3D_ZOOM[1]
  const dimOpacity = options?.dimOpacity ?? 0.25

  let map: MlMap | null = null
  let selectedId: string | null = null
  let resources: GlResources | null = null
  let initFailed = false

  const colorCache = new Map<string, [number, number, number]>()
  const rteMatrix64 = new Float64Array(16)
  const rteMatrix32 = new Float32Array(16)
  const cameraPos32 = new Float32Array(3)
  const selectedInstanceData = new Float32Array(BODY_INSTANCE_FLOATS)
  const selectedScratch: SelectedVehicle & { visible: boolean } = {
    visible: false,
    kind: 'bus',
    mercX: 0,
    mercY: 0,
    scale: 0,
    bearingRad: 0,
    r: 0,
    g: 0,
    b: 0,
  }

  /** Requests a map repaint only when the camera is zoomed in enough to render 3D vehicles. */
  function repaint(): void {
    if (!map) return
    if (map.getZoom() >= minZoom) {
      map.triggerRepaint()
    }
  }

  /** Sets the currently selected vehicle id and repaints when the selection changes. */
  function setSelected(busNo: string | null): void {
    if (selectedId === busNo) return
    selectedId = busNo
    repaint()
  }

  const layer: CustomLayerInterface = {
    id,
    type: 'custom',
    renderingMode: '3d',

    /** Captures the map handle and compiles WebGL2 shaders and buffers. */
    onAdd(addedMap: MlMap, gl: WebGL2RenderingContext): void {
      map = addedMap
      initFailed = false
      resources = initGlResources(gl)
      if (!resources) initFailed = true
    },

    /** Releases all WebGL2 resources and drops the map reference. */
    onRemove(_removedMap: MlMap, gl: WebGL2RenderingContext): void {
      if (resources) {
        if (resources.gl === gl) disposeGlResources(resources)
        resources = null
      }
      initFailed = false
      map = null
    },

    /** Draws ground contact shadows and instanced 3D vehicle bodies for the current frame. */
    render(gl: WebGL2RenderingContext, renderOptions): void {
      if (!map) return
      if (gl.isContextLost()) {
        resources = null
        initFailed = false
        return
      }

      const zoom = map.getZoom()
      if (zoom < minZoom) return

      if (resources && resources.gl !== gl) {
        resources = null
        initFailed = false
      }
      if (!resources && !initFailed) {
        resources = initGlResources(gl)
        if (!resources) {
          initFailed = true
          return
        }
      }
      if (!resources) return

      const rawMatrix = renderOptions.defaultProjectionData.mainMatrix
      const fadeOpacity = smoothstep(minZoom, fadeEndZoom, zoom)
      if (fadeOpacity <= 0.001) return

      const visualScale = getVisualScale(zoom)
      const hasSelection = selectedId !== null
      const unselectedAlpha = hasSelection
        ? fadeOpacity * dimOpacity
        : fadeOpacity

      const center = map.getCenter()
      const originX = mercatorXFromLng(center.lng)
      const originY = mercatorYFromLat(center.lat)

      const bounds = map.getBounds()
      const minLng = bounds.getWest() - BOUNDS_PAD_DEG
      const maxLng = bounds.getEast() + BOUNDS_PAD_DEG
      const minLat = bounds.getSouth() - BOUNDS_PAD_DEG
      const maxLat = bounds.getNorth() + BOUNDS_PAD_DEG

      resetFrameBuffers(resources, selectedScratch)

      const { meshes, shadowInstances } = resources
      source.forEachVehicle((busId, lng, lat, bearing, color, kind) => {
        if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) return
        const mesh = meshes[kind]
        const mercX = mercatorXFromLng(lng)
        const mercY = mercatorYFromLat(lat)
        const scale = meterInMercator(lat) * visualScale
        const bearingRad = bearing * DEG_TO_RAD
        const rgb = parseHexColor(color, colorCache)

        if (hasSelection && busId === selectedId) {
          selectedScratch.visible = true
          selectedScratch.kind = kind
          selectedScratch.mercX = mercX
          selectedScratch.mercY = mercY
          selectedScratch.scale = scale
          selectedScratch.bearingRad = bearingRad
          selectedScratch.r = rgb[0]
          selectedScratch.g = rgb[1]
          selectedScratch.b = rgb[2]
          return
        }

        const offsetX = mercX - originX
        const offsetY = mercY - originY
        pushShadowInstance(
          shadowInstances,
          offsetX,
          offsetY,
          scale,
          bearingRad,
          mesh.width * 0.5,
          mesh.length * 0.5,
          unselectedAlpha,
          rgb[0],
          rgb[1],
          rgb[2],
          0,
        )
        pushBodyInstance(
          mesh.instances,
          offsetX,
          offsetY,
          scale,
          bearingRad,
          rgb[0],
          rgb[1],
          rgb[2],
          unselectedAlpha,
          0,
        )
      })

      if (selectedScratch.visible) {
        const mesh = meshes[selectedScratch.kind]
        const offsetX = selectedScratch.mercX - originX
        const offsetY = selectedScratch.mercY - originY
        pushShadowInstance(
          shadowInstances,
          offsetX,
          offsetY,
          selectedScratch.scale,
          selectedScratch.bearingRad,
          mesh.width * 0.5,
          mesh.length * 0.5,
          fadeOpacity,
          selectedScratch.r,
          selectedScratch.g,
          selectedScratch.b,
          1,
        )
        selectedInstanceData[0] = offsetX
        selectedInstanceData[1] = offsetY
        selectedInstanceData[2] = selectedScratch.scale
        selectedInstanceData[3] = selectedScratch.bearingRad
        selectedInstanceData[4] = selectedScratch.r
        selectedInstanceData[5] = selectedScratch.g
        selectedInstanceData[6] = selectedScratch.b
        selectedInstanceData[7] = fadeOpacity
        selectedInstanceData[8] = 1
      }

      if (shadowInstances.count === 0) return

      buildRteMatrix(rawMatrix, originX, originY, rteMatrix64, rteMatrix32)
      extractCameraPosFromMatrix(rteMatrix64, cameraPos32)

      // MapLibre Mercator (+Y South) flips handedness, so disable culling and rely on depth test.
      gl.disable(gl.CULL_FACE)
      gl.enable(gl.DEPTH_TEST)
      gl.depthFunc(gl.LEQUAL)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

      // Ground contact shadows drawn first with depth writes disabled.
      gl.depthMask(false)
      gl.useProgram(resources.shadowProgram)
      if (resources.shadowMatrixLoc) {
        gl.uniformMatrix4fv(resources.shadowMatrixLoc, false, rteMatrix32)
      }
      gl.bindVertexArray(resources.shadowVao)
      uploadInstanceBuffer(gl, shadowInstances)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, shadowInstances.count)

      gl.useProgram(resources.bodyProgram)
      if (resources.bodyMatrixLoc) {
        gl.uniformMatrix4fv(resources.bodyMatrixLoc, false, rteMatrix32)
      }
      if (resources.bodyCameraPosLoc) {
        gl.uniform3fv(resources.bodyCameraPosLoc, cameraPos32)
      }
      if (resources.bodySunDirLoc) {
        gl.uniform3f(
          resources.bodySunDirLoc,
          SUN_DIR[0],
          SUN_DIR[1],
          SUN_DIR[2],
        )
      }

      const isFading = fadeOpacity < 0.999

      // Draw the selected vehicle first so its depth protects it from dimmed buses behind it.
      if (selectedScratch.visible) {
        const mesh = meshes[selectedScratch.kind]
        gl.bindVertexArray(mesh.vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.instances.buffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, selectedInstanceData)
        if (isFading) {
          gl.colorMask(false, false, false, false)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          gl.drawElementsInstanced(
            gl.TRIANGLES,
            mesh.indexCount,
            gl.UNSIGNED_SHORT,
            0,
            1,
          )
          gl.colorMask(true, true, true, true)
          gl.depthMask(false)
          gl.depthFunc(gl.EQUAL)
          gl.drawElementsInstanced(
            gl.TRIANGLES,
            mesh.indexCount,
            gl.UNSIGNED_SHORT,
            0,
            1,
          )
        } else {
          gl.colorMask(true, true, true, true)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          gl.drawElementsInstanced(
            gl.TRIANGLES,
            mesh.indexCount,
            gl.UNSIGNED_SHORT,
            0,
            1,
          )
        }
      }

      // Upload non-empty unselected archetype buffers once before drawing.
      let hasUnselected = false
      for (const kind of VEHICLE_KINDS) {
        const mesh = meshes[kind]
        if (mesh.instances.count === 0) continue
        uploadInstanceBuffer(gl, mesh.instances)
        hasUnselected = true
      }

      if (hasUnselected) {
        if (!hasSelection && !isFading) {
          gl.colorMask(true, true, true, true)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          for (const kind of VEHICLE_KINDS) {
            const mesh = meshes[kind]
            if (mesh.instances.count === 0) continue
            gl.bindVertexArray(mesh.vao)
            gl.drawElementsInstanced(
              gl.TRIANGLES,
              mesh.indexCount,
              gl.UNSIGNED_SHORT,
              0,
              mesh.instances.count,
            )
          }
        } else {
          // Two-pass depth prepass keeps only the frontmost translucent surface per pixel.
          gl.colorMask(false, false, false, false)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          for (const kind of VEHICLE_KINDS) {
            const mesh = meshes[kind]
            if (mesh.instances.count === 0) continue
            gl.bindVertexArray(mesh.vao)
            gl.drawElementsInstanced(
              gl.TRIANGLES,
              mesh.indexCount,
              gl.UNSIGNED_SHORT,
              0,
              mesh.instances.count,
            )
          }
          gl.colorMask(true, true, true, true)
          gl.depthMask(false)
          gl.depthFunc(gl.EQUAL)
          for (const kind of VEHICLE_KINDS) {
            const mesh = meshes[kind]
            if (mesh.instances.count === 0) continue
            gl.bindVertexArray(mesh.vao)
            gl.drawElementsInstanced(
              gl.TRIANGLES,
              mesh.indexCount,
              gl.UNSIGNED_SHORT,
              0,
              mesh.instances.count,
            )
          }
        }
      }

      restoreGlState(gl)
    },
  }

  return { layer, setSelected, repaint }
}
