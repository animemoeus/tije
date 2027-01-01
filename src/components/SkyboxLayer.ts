import type { CustomLayerInterface, Map as MlMap } from 'maplibre-gl'
import type { MapTimePalette, UiTone } from '#/mapTime'

/** Camera pitch where the static follow skybox begins fading in. */
export const SKYBOX_PITCH_START = 35

/** Camera pitch where the static follow skybox reaches full opacity. */
export const SKYBOX_PITCH_FULL = 60

const FADE_DURATION_MS = 300
const MAX_MERCATOR_HORIZON_DEG = 89.25
const DEG_TO_RAD = Math.PI / 180

/** Sky color and lighting inputs consumed by {@link createSkyboxLayer}. */
export type SkyboxPalette = {
  skyColor: string
  horizonColor: string
  fogColor: string
  darkness: number
  uiTone: UiTone
  sunDir: [number, number, number]
  sunColor: [number, number, number]
}

/** Control handle returned by {@link createSkyboxLayer}. */
export type SkyboxLayerHandle = {
  layer: CustomLayerInterface
  setEnabled: (enabled: boolean) => void
  setPalette: (palette: SkyboxPalette) => void
}

/** Extracts skybox inputs from an evaluated 24-hour map time palette. */
export function skyboxPaletteFromMapTime(
  palette: MapTimePalette,
): SkyboxPalette {
  return {
    skyColor: palette.sky.skyColor,
    horizonColor: palette.sky.horizonColor,
    fogColor: palette.sky.fogColor,
    darkness: palette.darkness,
    uiTone: palette.uiTone,
    sunDir: palette.bus3d.sunDir,
    sunColor: palette.bus3d.sunColor,
  }
}

const DEFAULT_PALETTE: SkyboxPalette = {
  skyColor: '#c6dcf4',
  horizonColor: '#eef3f8',
  fogColor: '#eef1f5',
  darkness: 0,
  uiTone: 'light',
  sunDir: [0.55, 0.35, 0.76],
  sunColor: [1, 0.97, 0.91],
}

const VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
out vec2 v_ndc;

void main() {
  v_ndc = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_ndc;
out vec4 fragColor;

uniform vec4 u_proj;
uniform vec2 u_pitch;
uniform vec2 u_bearing;
uniform float u_horizonElev;
uniform float u_alpha;
uniform float u_darkness;
uniform vec3 u_skyColor;
uniform vec3 u_horizonColor;
uniform vec3 u_fogColor;
uniform vec3 u_sunDir;
uniform vec3 u_sunColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

float starLayer(vec3 dir, float scale, float threshold, float radius) {
  vec3 scaled = dir * scale;
  vec3 cell = floor(scaled);
  vec3 fracPos = fract(scaled);
  vec3 rnd = hash33(cell);
  if (rnd.x < threshold) return 0.0;
  // Keep star centers inside the cell margin so discs never clip at borders.
  vec3 starCenter = vec3(0.24) + rnd.yzx * 0.52;
  float dist = length(fracPos - starCenter);
  float core = 1.0 - smoothstep(0.0, radius, dist);
  float brightness = mix(0.55, 1.0, (rnd.x - threshold) / (1.0 - threshold));
  return core * core * brightness;
}

void main() {
  // Reconstruct the camera ray in MapLibre's (east, south, up) world frame.
  float vx = (v_ndc.x + u_proj.z) / u_proj.x;
  float vy = (v_ndc.y + u_proj.w) / u_proj.y;
  float sinP = u_pitch.x;
  float cosP = u_pitch.y;
  vec3 u1 = vec3(vx, -vy * cosP - sinP, vy * sinP - cosP);
  float sinB = u_bearing.x;
  float cosB = u_bearing.y;
  vec3 dir = normalize(vec3(
    u1.x * cosB - u1.y * sinB,
    u1.x * sinB + u1.y * cosB,
    u1.z
  ));

  float h = max(dir.z - u_horizonElev, 0.0);
  float dayPure = 1.0 - smoothstep(0.02, 0.24, u_darkness);
  float nightFactor = smoothstep(0.70, 0.98, u_darkness);
  float twilight = smoothstep(0.18, 0.55, u_darkness) * (1.0 - smoothstep(0.74, 0.95, u_darkness));

  // Preserve mapTime twilight colors while deepening pure night and lifting pure day.
  vec3 zenith = mix(u_skyColor, mix(u_skyColor, vec3(0.28, 0.55, 0.86), 0.72), dayPure);
  zenith = mix(zenith, mix(u_skyColor, vec3(0.02, 0.04, 0.09), 0.55), nightFactor);
  float skyGrad = smoothstep(0.0, mix(0.24, 0.17, nightFactor), h);
  vec3 col = mix(u_horizonColor, zenith, pow(skyGrad, 0.72));

  vec3 sunDir = normalize(u_sunDir);
  float sunDot = max(dot(dir, sunDir), 0.0);

  // Use actual sunColor for daytime and dawn/dusk horizon glow.
  float sunPresence = 1.0 - smoothstep(0.68, 0.92, u_darkness);
  float horizonBand = exp(-h * 11.0);
  col += u_sunColor * (
    pow(sunDot, 10.0) * 0.16 +
    pow(sunDot, 180.0) * 0.52 +
    pow(sunDot, 4.0) * horizonBand * twilight * 0.26
  ) * sunPresence;

  // Derive a static moon direction in the chase-camera sky band for night mode.
  vec2 moonAz = sunDir.xy;
  if (length(moonAz) < 0.05) {
    moonAz = vec2(-0.64, -0.77);
  }
  vec3 moonDir = normalize(vec3(normalize(moonAz), 0.115));
  float moonDot = max(dot(dir, moonDir), 0.0);
  float moonHalo = (pow(moonDot, 18.0) * 0.18 + pow(moonDot, 160.0) * 0.24) * nightFactor;
  float moonDisc = smoothstep(0.99945, 0.99972, moonDot) * smoothstep(0.015, 0.05, h) * nightFactor;

  // Static 360-degree procedural cumulus band shared across day, twilight, and night.
  vec2 cloudUv = dir.xy / (max(dir.z, 0.0) + 0.20) * 1.15;
  float nBase = fbm(cloudUv + vec2(3.2, -1.7));
  float nDetail = fbm(cloudUv * 2.15 + vec2(-4.8, 2.3));
  float density = smoothstep(0.46, 0.78, mix(nBase, nDetail, 0.28));
  float cloudHeightFade = smoothstep(0.015, 0.095, h);
  float maxCloudAlpha = mix(0.72, 0.48, nightFactor);
  maxCloudAlpha = mix(maxCloudAlpha, 0.62, twilight);
  float cloudAlpha = density * cloudHeightFade * maxCloudAlpha;

  // Two-layer static starfield sized so stars stay visible above the haze without aliasing.
  float starMask = smoothstep(0.48, 0.85, u_darkness) * smoothstep(0.025, 0.10, h);
  if (starMask > 0.001) {
    float s1 = starLayer(dir, 68.0, 0.935, 0.13);
    float s2 = starLayer(dir, 128.0, 0.955, 0.11) * 0.55;
    float starTintSeed = hash33(floor(dir * 68.0)).x;
    vec3 starTint = mix(vec3(0.84, 0.91, 1.0), vec3(1.0, 0.95, 0.86), starTintSeed);
    float cloudOcclude = 1.0 - cloudAlpha * 0.85;
    col += starTint * (s1 + s2) * starMask * cloudOcclude * 0.92;
  }

  col += vec3(0.60, 0.74, 0.94) * moonHalo * (1.0 - cloudAlpha * 0.55);
  col += vec3(0.92, 0.95, 1.0) * moonDisc * (1.0 - cloudAlpha * 0.85) * 0.9;

  // Shade clouds with solar light in day/twilight and cool moonlight rims at night.
  float litSample = fbm(cloudUv + sunDir.xy * 0.08 + vec2(3.2, -1.7));
  float moonLitSample = fbm(cloudUv + moonDir.xy * 0.08 + vec2(3.2, -1.7));
  float dayLit = clamp(0.55 + (nBase - litSample) * 2.4 + pow(sunDot, 3.0) * 0.35, 0.0, 1.0);
  float moonLit = clamp(0.32 + (nBase - moonLitSample) * 2.6 + pow(moonDot, 4.0) * 0.55, 0.0, 1.0);

  vec3 dayCloudShade = mix(u_horizonColor, vec3(0.77, 0.83, 0.91), 0.45);
  vec3 dayCloudLit = vec3(0.99, 0.985, 0.975);
  vec3 twilightCloudShade = mix(u_skyColor, u_horizonColor, 0.25) * 0.88;
  vec3 twilightCloudLit = mix(u_horizonColor, u_sunColor, 0.6);
  vec3 nightCloudShade = vec3(0.051, 0.086, 0.149);
  vec3 nightCloudLit = mix(vec3(0.235, 0.337, 0.490), vec3(0.38, 0.50, 0.70), pow(moonDot, 3.0) * 0.45);

  vec3 cloudCol = mix(dayCloudShade, dayCloudLit, dayLit);
  cloudCol = mix(cloudCol, mix(twilightCloudShade, twilightCloudLit, dayLit), twilight);
  cloudCol = mix(cloudCol, mix(nightCloudShade, nightCloudLit, moonLit), nightFactor);
  col = mix(col, cloudCol, cloudAlpha);

  // Blend into fog near the horizon so distant map tiles dissolve cleanly.
  vec3 horizonFog = mix(u_fogColor, u_horizonColor, 0.5);
  float fogBlend = 1.0 - smoothstep(0.0, 0.048, h);
  col = mix(col, horizonFog, fogBlend);

  float outAlpha = clamp(u_alpha, 0.0, 1.0);
  fragColor = vec4(col * outAlpha, outAlpha);
}
`

/** Parses a #rrggbb hex string into normalized RGB floats in [0, 1]. */
function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return [0.93, 0.95, 0.97]
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return [0.93, 0.95, 0.97]
  }
  return [r / 255, g / 255, b / 255]
}

/** Returns smoothstepped skybox opacity for the given camera pitch in degrees. */
export function skyboxOpacityForPitch(pitchDeg: number): number {
  if (pitchDeg <= SKYBOX_PITCH_START) return 0
  if (pitchDeg >= SKYBOX_PITCH_FULL) return 1
  const t =
    (pitchDeg - SKYBOX_PITCH_START) / (SKYBOX_PITCH_FULL - SKYBOX_PITCH_START)
  return t * t * (3 - 2 * t)
}

/** Compiles one WebGL2 shader stage and throws with the info log on failure. */
function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Failed to create skybox shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown shader error'
    gl.deleteShader(shader)
    throw new Error(`Skybox shader compile failed: ${info}`)
  }
  return shader
}

/** Links the skybox vertex and fragment shaders into a WebGL2 program. */
function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
  const program = gl.createProgram()
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'unknown link error'
    gl.deleteProgram(program)
    throw new Error(`Skybox program link failed: ${info}`)
  }
  return program
}

/** Checks whether the user prefers reduced motion before animating opacity fades. */
function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Creates a static 360-degree procedural WebGL2 skybox rendered behind ground
 * tiles, 3D buildings, elevated tracks, and vehicles while following a vehicle.
 */
export function createSkyboxLayer(options?: {
  id?: string
}): SkyboxLayerHandle {
  const id = options?.id ?? 'follow-skybox'
  let map: MlMap | null = null
  let glCtx: WebGL2RenderingContext | null = null
  let program: WebGLProgram | null = null
  let vao: WebGLVertexArrayObject | null = null
  let vbo: WebGLBuffer | null = null
  let uniforms: {
    proj: WebGLUniformLocation | null
    pitch: WebGLUniformLocation | null
    bearing: WebGLUniformLocation | null
    horizonElev: WebGLUniformLocation | null
    alpha: WebGLUniformLocation | null
    darkness: WebGLUniformLocation | null
    skyColor: WebGLUniformLocation | null
    horizonColor: WebGLUniformLocation | null
    fogColor: WebGLUniformLocation | null
    sunDir: WebGLUniformLocation | null
    sunColor: WebGLUniformLocation | null
  } | null = null

  let enabled = false
  let fade = 0
  let fadeFrom = 0
  let fadeStartMs = 0
  let initFailed = false
  let palette: SkyboxPalette = DEFAULT_PALETTE
  let skyRgb = parseHexRgb(DEFAULT_PALETTE.skyColor)
  let horizonRgb = parseHexRgb(DEFAULT_PALETTE.horizonColor)
  let fogRgb = parseHexRgb(DEFAULT_PALETTE.fogColor)

  /** Allocates shader, VAO, and fullscreen triangle buffer once per GL context. */
  const initResources = (gl: WebGL2RenderingContext): boolean => {
    if (glCtx === gl && program && vao && vbo && uniforms) return true
    if (glCtx && glCtx !== gl) disposeResources()
    try {
      const nextProgram = createProgram(gl)
      const nextVao = gl.createVertexArray()
      const nextVbo = gl.createBuffer()
      gl.bindVertexArray(nextVao)
      gl.bindBuffer(gl.ARRAY_BUFFER, nextVbo)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 3, -1, -1, 3]),
        gl.STATIC_DRAW,
      )
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      gl.bindVertexArray(null)
      gl.bindBuffer(gl.ARRAY_BUFFER, null)

      program = nextProgram
      vao = nextVao
      vbo = nextVbo
      uniforms = {
        proj: gl.getUniformLocation(nextProgram, 'u_proj'),
        pitch: gl.getUniformLocation(nextProgram, 'u_pitch'),
        bearing: gl.getUniformLocation(nextProgram, 'u_bearing'),
        horizonElev: gl.getUniformLocation(nextProgram, 'u_horizonElev'),
        alpha: gl.getUniformLocation(nextProgram, 'u_alpha'),
        darkness: gl.getUniformLocation(nextProgram, 'u_darkness'),
        skyColor: gl.getUniformLocation(nextProgram, 'u_skyColor'),
        horizonColor: gl.getUniformLocation(nextProgram, 'u_horizonColor'),
        fogColor: gl.getUniformLocation(nextProgram, 'u_fogColor'),
        sunDir: gl.getUniformLocation(nextProgram, 'u_sunDir'),
        sunColor: gl.getUniformLocation(nextProgram, 'u_sunColor'),
      }
      glCtx = gl
      return true
    } catch {
      return false
    }
  }

  /** Releases all GPU objects owned by this skybox layer. */
  const disposeResources = () => {
    if (glCtx && !glCtx.isContextLost()) {
      if (vao) glCtx.deleteVertexArray(vao)
      if (vbo) glCtx.deleteBuffer(vbo)
      if (program) glCtx.deleteProgram(program)
    }
    glCtx = null
    program = null
    vao = null
    vbo = null
    uniforms = null
  }

  /** Advances fade opacity toward the target state and reports if still animating. */
  const stepFade = (nowMs: number): boolean => {
    const target = enabled ? 1 : 0
    if (Math.abs(fade - target) <= 0.001) {
      fade = target
      return false
    }
    const elapsed = Math.max(0, nowMs - fadeStartMs)
    const t = Math.min(1, elapsed / FADE_DURATION_MS)
    const eased = t * t * (3 - 2 * t)
    fade = fadeFrom + (target - fadeFrom) * eased
    if (t >= 1) {
      fade = target
      return false
    }
    return true
  }

  const layer: CustomLayerInterface = {
    id,
    type: 'custom',
    // Must stay 2D at style index 0 so MapLibre's opaque ground pass depth-masks it.
    renderingMode: '2d',
    /** Captures the map handle and defers shader compilation until the skybox becomes visible. */
    onAdd(addedMap) {
      map = addedMap
      initFailed = false
    },
    /** Draws the skybox when faded in and pitched up, compiling GL resources lazily. */
    render(gl, args) {
      if (!map) return
      if (gl.isContextLost()) {
        disposeResources()
        initFailed = false
        return
      }
      const animating = stepFade(performance.now())
      if (animating) map.triggerRepaint()

      const alpha = fade * skyboxOpacityForPitch(map.getPitch())
      if (alpha <= 0.001 || initFailed) return
      if (!initResources(gl) || !program || !vao || !uniforms) {
        initFailed = true
        return
      }

      const proj = args.projectionMatrix
      if (Math.abs(proj[0]) < 1e-6 || Math.abs(proj[5]) < 1e-6) return

      const pitchDeg = map.getPitch()
      const pitchRad = pitchDeg * DEG_TO_RAD
      const bearingRad = map.getBearing() * DEG_TO_RAD
      const halfAlpha = Math.PI / 2 - pitchRad
      const mercAngle = Math.atan(
        Math.min(
          Math.tan(halfAlpha) * 0.85,
          Math.tan((MAX_MERCATOR_HORIZON_DEG - pitchDeg) * DEG_TO_RAD),
        ),
      )
      const horizonElev = Math.sin(mercAngle - halfAlpha)

      gl.useProgram(program)
      gl.uniform4f(uniforms.proj, proj[0], proj[5], proj[8], proj[9])
      gl.uniform2f(uniforms.pitch, Math.sin(pitchRad), Math.cos(pitchRad))
      gl.uniform2f(uniforms.bearing, Math.sin(bearingRad), Math.cos(bearingRad))
      gl.uniform1f(uniforms.horizonElev, horizonElev)
      gl.uniform1f(uniforms.alpha, alpha)
      gl.uniform1f(uniforms.darkness, palette.darkness)
      gl.uniform3f(uniforms.skyColor, skyRgb[0], skyRgb[1], skyRgb[2])
      gl.uniform3f(
        uniforms.horizonColor,
        horizonRgb[0],
        horizonRgb[1],
        horizonRgb[2],
      )
      gl.uniform3f(uniforms.fogColor, fogRgb[0], fogRgb[1], fogRgb[2])
      gl.uniform3f(
        uniforms.sunDir,
        palette.sunDir[0],
        palette.sunDir[1],
        palette.sunDir[2],
      )
      gl.uniform3f(
        uniforms.sunColor,
        palette.sunColor[0],
        palette.sunColor[1],
        palette.sunColor[2],
      )

      gl.bindVertexArray(vao)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindVertexArray(null)
    },
    /** Disposes skybox GL resources and drops the map reference. */
    onRemove() {
      disposeResources()
      initFailed = false
      map = null
    },
  }

  return {
    layer,
    setEnabled(nextEnabled) {
      if (enabled === nextEnabled) return
      enabled = nextEnabled
      if (prefersReducedMotion()) {
        fade = nextEnabled ? 1 : 0
        fadeFrom = fade
      } else {
        fadeFrom = fade
        fadeStartMs = performance.now()
      }
      map?.triggerRepaint()
    },
    setPalette(nextPalette) {
      palette = nextPalette
      skyRgb = parseHexRgb(nextPalette.skyColor)
      horizonRgb = parseHexRgb(nextPalette.horizonColor)
      fogRgb = parseHexRgb(nextPalette.fogColor)
      if (fade > 0.001 || enabled) map?.triggerRepaint()
    },
  }
}
