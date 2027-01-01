import type { CustomLayerInterface, Map as MlMap } from 'maplibre-gl'
import { DAY_MINUTES, evaluateMapTimePalette, liftRgbForDark } from '#/mapTime'
import type { Bus3DLighting } from '#/mapTime'
import { BalloonPhysicsWorld, paintBalloonSprite } from './balloonPhysics'
import type {
  BalloonCollisionBody,
  BalloonPose,
  BalloonSprite,
} from './balloonPhysics'
import { getLrtCarMeshes, getVehicleMeshes } from './vehicleMeshes'
import type { LrtCarKind, VehicleKind, VehicleMeshData } from './vehicleMeshes'

/** Zoom range where 3D vehicles fade in from transparent to opaque. */
export const VEHICLE_3D_ZOOM: [number, number] = [15.3, 16.0]

/** Height of the elevated LRT viaduct deck top above ground in real-world metres. */
export const LRT_VIADUCT_DECK_HEIGHT_M = 10.0

/** Height of the elevated LRT viaduct deck bottom (pier top) above ground in real-world metres. */
export const LRT_VIADUCT_DECK_BASE_M = 8.4

/** Zoom where elevated LRT tracks and trains begin lifting off the ground. */
export const LRT_VIADUCT_ZOOM_START = 16.5

/** Zoom where elevated LRT tracks and trains reach full viaduct deck height. */
export const LRT_VIADUCT_ZOOM_FULL = 17.3

/** Returns the real-world elevation in metres for LRT trains at the given zoom level. */
export function lrtElevationForZoom(zoom: number): number {
  if (zoom <= LRT_VIADUCT_ZOOM_START) return 0
  if (zoom >= LRT_VIADUCT_ZOOM_FULL) return LRT_VIADUCT_DECK_HEIGHT_M
  const t =
    (zoom - LRT_VIADUCT_ZOOM_START) /
    (LRT_VIADUCT_ZOOM_FULL - LRT_VIADUCT_ZOOM_START)
  return t * LRT_VIADUCT_DECK_HEIGHT_M
}

/** World pose and structural role for a single articulated vehicle car. */
export type VehicleCarPose = {
  lng: number
  lat: number
  bearing: number
  role: 'front' | 'mid' | 'rear'
  /** Viaduct elevation factor in [0, 1]; defaults to 1 on rail and 0 on buses. */
  elevationFactor?: number
}

/** Data source supplying live vehicle poses to the 3D custom layer. */
export type Bus3DSource = {
  forEachVehicle: (
    visit: (
      id: string,
      lng: number,
      lat: number,
      bearing: number,
      color: string,
      textColor: string,
      label: string,
      kind: VehicleKind,
      pingProgress: number,
      cars?: Array<VehicleCarPose>,
      trail?: Array<{ lng: number; lat: number }>,
      elevationFactor?: number,
    ) => void,
    visualScale: number,
  ) => void
}

/** Control handle returned by {@link createBus3DLayer}. */
export type Bus3DLayerHandle = {
  layer: CustomLayerInterface
  setSelected: (busNo: string | null) => void
  setDimOpacity: (opacity: number) => void
  setLighting: (lighting: Bus3DLighting) => void
  repaint: () => void
  hitTestBalloon: (screenX: number, screenY: number) => Array<string>
}

/** Optional configuration for {@link createBus3DLayer}. */
type Bus3DLayerOptions = {
  id?: string
  minZoom?: number
  fadeEndZoom?: number
  dimOpacity?: number
  occludedOutline?: boolean
}

// MapLibre uses the mean spherical Earth radius (src/geo/lng_lat.ts) for Mercator scaling.
const EARTH_RADIUS = 6371008.8
const EARTH_CIRCUMFERENCE = 2 * Math.PI * EARTH_RADIUS
const MAX_MERCATOR_LAT = 85.05112877980659
const DEG_TO_RAD = Math.PI / 180
const BOUNDS_PAD_DEG = 0.002
const M_PER_PX_Z0 = 78271.517

// Stride constants: vertex has 10 floats, body 10, shadow 14, tether string 12.
const VERTEX_STRIDE_BYTES = 10 * 4
const BODY_INSTANCE_FLOATS = 10
const BODY_INSTANCE_BYTES = BODY_INSTANCE_FLOATS * 4
const SHADOW_INSTANCE_FLOATS = 14
const SHADOW_INSTANCE_BYTES = SHADOW_INSTANCE_FLOATS * 4
const STRING_INSTANCE_FLOATS = 12
const STRING_INSTANCE_BYTES = STRING_INSTANCE_FLOATS * 4
const TRAIL_VERTEX_FLOATS = 7
const TRAIL_VERTEX_BYTES = TRAIL_VERTEX_FLOATS * 4
const INITIAL_TRAIL_CAPACITY_FLOATS = 256 * 6 * TRAIL_VERTEX_FLOATS
const STRING_SEGMENTS = 16
const INITIAL_INSTANCE_CAPACITY = 128
const MAX_COLOR_CACHE = 256
const MAX_BALLOON_TEXTURES = 160
const BALLOON_HIT_PAD_PX = 4

// Pre-zoom to full-3D balloon scale and minimum vertical screen rise (CSS px).
const BALLOON_SCALE_KNOTS: Array<[number, number]> = [
  [15.3, 0.62],
  [16.5, 0.72],
  [17.5, 0.84],
  [18.5, 0.98],
  [19.0, 1.04],
]
const MIN_RISE_PX_KNOTS: Array<[number, number]> = [
  [15.3, 13],
  [16.5, 15],
  [17.5, 18],
  [18.5, 20],
  [19.0, 20],
]

const DEFAULT_COLOR: [number, number, number] = [0, 0.337, 0.651]
const VEHICLE_KINDS: Array<VehicleKind> = [
  'brt',
  'bus',
  'mikrotrans',
  'lrt',
  'lrt_jabodebek',
  'mrt',
  'krl',
  'whoosh',
]
const LRT_CAR_KINDS: Array<LrtCarKind> = [
  'lrt_car_front',
  'lrt_car_mid',
  'lrt_car_rear',
]

/** Maps an articulated car role to its standalone GPU mesh key. */
function roleToCarKind(role: VehicleCarPose['role']): LrtCarKind {
  if (role === 'front') return 'lrt_car_front'
  if (role === 'rear') return 'lrt_car_rear'
  return 'lrt_car_mid'
}

/** Maps an articulated car role to its shadow shader mask code (1=front, 2=mid, 3=rear). */
function roleToShaderCode(role: VehicleCarPose['role']): number {
  if (role === 'front') return 1
  if (role === 'rear') return 3
  return 2
}

// Scale curve knots: [zoom, visualScaleMultiplier].
const SCALE_KNOTS: Array<[number, number]> = [
  [15.5, 2.15],
  [16.5, 1.65],
  [17.5, 1.3],
  [18.5, 1.1],
  [19.0, 1.0],
]

// 8-tap screen-space outline directions for CS-style occluded silhouettes.
const XRAY_OUTLINE_DIRS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.7071, 0.7071],
  [-0.7071, 0.7071],
  [0.7071, -0.7071],
  [-0.7071, -0.7071],
]
const XRAY_SELECTED_BORDER_PX = 2.4
const XRAY_UNSELECTED_BORDER_PX = 1.8

const XRAY_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;

layout(location = 4) in vec3 i_offset;
layout(location = 5) in vec2 i_scaleRot;
layout(location = 6) in vec4 i_routeColorAlpha;
layout(location = 7) in float i_selected;

uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform vec2 u_offsetPx;
uniform vec3 u_cameraPos;
uniform float u_depthBiasMerc;

out vec3 v_routeColor;
out float v_alpha;
out float v_selected;

void main() {
  float scale = i_scaleRot.x;
  float rad = i_scaleRot.y;
  float c = cos(rad);
  float s = sin(rad);

  vec3 rotated = vec3(
    a_pos.x * c + a_pos.y * s,
    a_pos.x * s - a_pos.y * c,
    a_pos.z
  );
  vec3 worldPos = vec3(
    i_offset.x + rotated.x * scale,
    i_offset.y + rotated.y * scale,
    i_offset.z + rotated.z * scale
  );

  vec4 clip = u_matrix * vec4(worldPos, 1.0);
  if (u_depthBiasMerc > 0.0) {
    vec3 toCam = u_cameraPos - worldPos;
    float dist = length(toCam);
    if (dist > 0.000001) {
      // Pull depth along the camera ray so viaduct deck edges do not pass GREATER.
      vec3 biasedWorld =
        worldPos + toCam * (min(u_depthBiasMerc, dist * 0.5) / dist);
      vec4 biasedClip = u_matrix * vec4(biasedWorld, 1.0);
      if (biasedClip.w > 0.0001) {
        clip.z = (biasedClip.z / biasedClip.w) * clip.w;
      }
    }
  }
  clip.xy += u_offsetPx * (2.0 / u_viewport) * clip.w;
  gl_Position = clip;
  v_routeColor = i_routeColorAlpha.rgb;
  v_alpha = i_routeColorAlpha.a;
  v_selected = i_selected;
}
`

const XRAY_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform float u_alphaScale;
uniform float u_whiteMix;
uniform float u_neonGlow;

in vec3 v_routeColor;
in float v_alpha;
in float v_selected;

out vec4 outColor;

void main() {
  float lift = clamp(u_whiteMix + 0.24 * u_neonGlow, 0.0, 0.6);
  vec3 rgb = mix(v_routeColor, vec3(1.0), lift);
  float a = clamp(v_alpha * u_alphaScale, 0.0, 1.0);
  outColor = vec4(rgb * a, a);
}
`

const BODY_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec3 a_color;
layout(location = 3) in float a_mat;

layout(location = 4) in vec3 i_offset;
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
    i_offset.z + rotated.z * scale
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
uniform vec3 u_sunColor;
uniform vec3 u_hemiGround;
uniform vec3 u_hemiSky;
uniform vec3 u_glassSkyLow;
uniform vec3 u_glassSkyHigh;
uniform vec4 u_lightParams;
uniform float u_glassSpecWeight;
uniform float u_neonGlow;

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
    // Emissive lights and LED destination sign glow stronger during dusk and night.
    lit = clamp(v_color * u_lightParams.w, 0.0, 1.0);
  } else if (v_mat < -0.5) {
    // Glossy tinted glass with sky reflection gradient, Fresnel lift, and crisp sun specular.
    vec3 halfVec = normalize(u_sunDir + viewDir);
    vec3 refl = reflect(-viewDir, n);
    float skyFactor = smoothstep(-0.2, 0.8, refl.z);
    vec3 skyTint = mix(u_glassSkyLow, u_glassSkyHigh, skyFactor);
    vec3 base = mix(vec3(0.08, 0.13, 0.2), v_color, 0.35);
    float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
    float spec = pow(max(dot(n, halfVec), 0.0), 48.0);
    float ao = mix(0.84, 1.0, smoothstep(0.0, 1.1, v_localZ));
    lit = (mix(base, skyTint, 0.26 + 0.42 * fresnel) + u_sunColor * (spec * u_glassSpecWeight)) * ao;
  } else {
    // Matte-lacquered diffuse body and trim with hemisphere ambient, night rim glow, and ground AO.
    float matRoute = clamp(v_mat, 0.0, 1.0);
    vec3 base = mix(v_color, v_routeColor, matRoute);
    float rawNdotL = dot(n, u_sunDir);
    float diffuse = max(rawNdotL, 0.0);
    float wrap = rawNdotL * 0.5 + 0.5;
    vec3 hemi = mix(u_hemiGround, u_hemiSky, n.z * 0.5 + 0.5);
    vec3 halfVec = normalize(u_sunDir + viewDir);
    float spec = pow(max(dot(n, halfVec), 0.0), 22.0) * u_lightParams.z;
    float ao = mix(0.72, 1.0, smoothstep(0.0, 0.95, v_localZ));
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 2.2) * (0.36 * u_neonGlow + 0.26 * v_selected);
    vec3 routeGlow = matRoute * v_routeColor * (0.28 * u_neonGlow);
    vec3 bodyLift = base * (0.08 * u_neonGlow);
    vec3 shade = hemi * (u_lightParams.x + 0.16 * wrap) + u_sunColor * (diffuse * u_lightParams.y);
    lit = (base * shade + u_sunColor * spec + mix(v_routeColor, vec3(1.0), 0.45) * rim + routeGlow + bodyLift) * ao;
  }

  lit = clamp(lit, 0.0, 1.0);
  outColor = vec4(lit * v_alpha, v_alpha);
}
`

const SHADOW_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;

layout(location = 1) in vec3 i_offset;
layout(location = 2) in vec2 i_scaleRot;
layout(location = 3) in vec2 i_halfSize;
layout(location = 4) in float i_alpha;
layout(location = 5) in vec3 i_color;
layout(location = 6) in float i_selected;
layout(location = 7) in float i_ping;
layout(location = 8) in float i_carRole;

uniform mat4 u_matrix;
uniform vec2 u_shadowShift;
uniform float u_neonGlow;

out vec2 v_localMeters;
out vec2 v_halfSize;
out float v_alpha;
out vec3 v_color;
out float v_selected;
out float v_ping;
flat out float v_carRole;

void main() {
  float scale = i_scaleRot.x;
  float rad = i_scaleRot.y;
  float c = cos(rad);
  float s = sin(rad);

  // Expand quad past the vehicle footprint so shadows, neon underglow, headlights, and ping pulses never clip.
  float glowPad = mix(0.9, 3.6, u_neonGlow);
  float basePad = i_selected > 0.5 ? max(1.65, glowPad + 0.3) : glowPad;
  float pingPad = i_ping > 0.001 ? 1.0 + i_ping * 3.4 : 0.0;
  float pad = max(basePad, pingPad);
  vec2 extent = i_halfSize + vec2(pad);
  vec2 localPos = a_quad * extent;

  // Offset shadow opposite the active sun direction during daylight; keep neon underglow centered at night.
  float shiftWeight = (1.0 - i_selected) * (1.0 - u_neonGlow);
  float shadowShiftX = u_shadowShift.x * scale;
  float shadowShiftY = u_shadowShift.y * scale;
  vec2 rotated = vec2(
    localPos.x * c + localPos.y * s,
    localPos.x * s - localPos.y * c
  );
  vec3 worldPos = vec3(
    i_offset.x + shadowShiftX * shiftWeight + rotated.x * scale,
    i_offset.y + shadowShiftY * shiftWeight + rotated.y * scale,
    i_offset.z + 0.03 * scale
  );

  gl_Position = u_matrix * vec4(worldPos, 1.0);
  v_localMeters = localPos;
  v_halfSize = i_halfSize;
  v_alpha = i_alpha;
  v_color = i_color;
  v_selected = i_selected;
  v_ping = i_ping;
  v_carRole = i_carRole;
}
`

const SHADOW_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform float u_shadowAlpha;
uniform float u_neonGlow;

in vec2 v_localMeters;
in vec2 v_halfSize;
in float v_alpha;
in vec3 v_color;
in float v_selected;
in float v_ping;
flat in float v_carRole;

out vec4 outColor;

float sdRoundRect(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - (halfSize - vec2(radius));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

void main() {
  float radius = min(v_halfSize.x, v_halfSize.y) * 0.45;
  float d = sdRoundRect(v_localMeters, v_halfSize + vec2(0.1), radius);

  float targetAlpha = v_selected > 0.5 ? min(0.75, u_shadowAlpha + 0.06) : u_shadowAlpha;
  float shadowAlpha = (1.0 - smoothstep(-0.35, 0.62, d)) * targetAlpha;
  vec3 shadowColor = vec3(0.06, 0.09, 0.14);
  vec3 rgb = shadowColor * shadowAlpha;
  float a = shadowAlpha;

  if (u_neonGlow > 0.01) {
    // Route-colored neon underglow around the footprint outside the core shadow.
    // Use 1.0 - smoothstep(lo, hi, x) because GLSL ES 3.00 leaves edge0 >= edge1 undefined.
    float outerMask = smoothstep(-0.15, 0.12, d);
    float underHalo = (1.0 - smoothstep(-0.05, 2.0, d)) * outerMask;
    float underEdge = (1.0 - smoothstep(0.02, 0.55, abs(d - 0.16))) * outerMask;
    float underStrength = clamp((underHalo * 0.34 + underEdge * 0.32) * u_neonGlow, 0.0, 0.72);
    vec3 neonColor = mix(v_color, vec3(1.0), 0.14);

    // Warm twin-lobe headlight beam on single vehicles (0) and front cars (1) only.
    float showHead = v_carRole < 1.5 ? 1.0 : 0.0;
    float frontDist = v_localMeters.y - (v_halfSize.y - 0.15);
    float coneHalfW = v_halfSize.x * 0.95 + max(frontDist, 0.0) * 0.6;
    float beamEnvelope =
      smoothstep(-0.05, 0.25, frontDist) *
      (1.0 - smoothstep(0.15, 3.55, frontDist)) *
      (1.0 - smoothstep(coneHalfW * 0.18, coneHalfW, abs(v_localMeters.x)));
    float lampOffset = v_halfSize.x * 0.52;
    float twinBias = 0.65 + 0.35 * max(
      1.0 - smoothstep(0.0, 0.65, abs(v_localMeters.x - lampOffset)),
      1.0 - smoothstep(0.0, 0.65, abs(v_localMeters.x + lampOffset))
    );
    float headStrength = clamp(beamEnvelope * twinBias * 0.78 * u_neonGlow, 0.0, 0.78) * showHead;

    // Soft red taillight wash on single vehicles (0) and rear cars (3) only.
    float showTail = (v_carRole < 0.5 || v_carRole > 2.5) ? 1.0 : 0.0;
    float rearDist = -(v_localMeters.y + v_halfSize.y - 0.2);
    float tailHalfW = v_halfSize.x * 0.95 + max(rearDist, 0.0) * 0.38;
    float taillight =
      smoothstep(0.0, 0.18, rearDist) *
      (1.0 - smoothstep(0.08, 1.55, rearDist)) *
      (1.0 - smoothstep(tailHalfW * 0.2, tailHalfW, abs(v_localMeters.x)));
    float tailStrength = taillight * 0.32 * u_neonGlow * showTail;

    // Add glow energy slightly brighter than its alpha for an additive neon feel under premultiplied blending.
    vec3 glowRgb =
      neonColor * underStrength * 1.18 +
      vec3(1.0, 0.95, 0.74) * headStrength * 1.35 +
      vec3(1.0, 0.22, 0.18) * tailStrength * 1.18;
    float glowAlpha = clamp((underStrength + headStrength + tailStrength) * 0.76, 0.0, 0.88);
    rgb = rgb + glowRgb * (1.0 - a * 0.45);
    a = clamp(a + glowAlpha * (1.0 - a), 0.0, 1.0);
  }

  if (v_selected > 0.5) {
    // Draw a subtle route-tinted ring outside the contact shadow for the selected bus.
    float haloOuter = 1.0 - smoothstep(0.38, 1.25, d);
    float ring = smoothstep(0.12, 0.36, d) * (1.0 - smoothstep(0.56, 0.95, d));
    vec3 haloColor = mix(v_color, vec3(1.0), 0.28 * u_neonGlow);
    float haloAlpha = clamp(haloOuter * (0.18 + 0.12 * u_neonGlow) + ring * (0.62 + 0.18 * u_neonGlow), 0.0, 0.82);
    // Composite halo under the darker contact shadow inside the footprint.
    float outA = a + haloAlpha * (1.0 - a);
    rgb = rgb + haloColor * haloAlpha * (1.0 - a);
    a = outA;
  }

  if (v_ping > 0.001 && v_ping < 1.0) {
    // Expanding ground-level ring drawn on GPS updates, composited under the shadow.
    float ringDist = mix(0.1, 3.2, v_ping);
    float ringWidth = mix(0.45, 0.85, v_ping);
    float pulse = 1.0 - smoothstep(0.0, ringWidth, abs(d - ringDist));
    float pingAlpha = pulse * (1.0 - v_ping) * 0.72;
    vec3 pingColor = mix(v_color, vec3(1.0), 0.18);
    float outA = a + pingAlpha * (1.0 - a);
    rgb = rgb + pingColor * pingAlpha * (1.0 - a);
    a = outA;
  }

  float finalAlpha = a * v_alpha;
  outColor = vec4(rgb * v_alpha, finalAlpha);
}
`

const STRING_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_seg; // (t, side)

layout(location = 1) in vec3 i_p0;
layout(location = 2) in vec3 i_p1;
layout(location = 3) in vec3 i_p2;
layout(location = 4) in float i_alpha;
layout(location = 5) in float i_selected;
layout(location = 6) in float i_liftPx;

uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_stringScale;

out float v_distPx;
out float v_t;
flat out float v_coreHalfPx;
flat out float v_haloHalfPx;
out float v_alpha;
out float v_selected;

vec3 evalBezier(vec3 p0, vec3 p1, vec3 p2, float t) {
  float inv = 1.0 - t;
  return inv * inv * p0 + 2.0 * inv * t * p1 + t * t * p2;
}

vec4 projectLifted(vec3 worldPos, float t, float liftPx) {
  vec4 clip = u_matrix * vec4(worldPos, 1.0);
  // Lift smoothly from 0 at roof anchor (t=0) to liftPx at balloon knot (t=1).
  clip.y += (liftPx * t) * (2.0 / u_viewport.y) * clip.w;
  return clip;
}

void main() {
  float t = a_seg.x;
  float side = a_seg.y;

  // Symmetric central difference depends only on t so adjacent segments share identical normals.
  float tA = max(0.0, t - 0.002);
  float tB = min(1.0, t + 0.002);
  vec4 clipCur = projectLifted(evalBezier(i_p0, i_p1, i_p2, t), t, i_liftPx);
  vec4 clipA = projectLifted(evalBezier(i_p0, i_p1, i_p2, tA), tA, i_liftPx);
  vec4 clipB = projectLifted(evalBezier(i_p0, i_p1, i_p2, tB), tB, i_liftPx);

  vec2 screenA = (clipA.xy / max(clipA.w, 0.0001)) * u_viewport * 0.5;
  vec2 screenB = (clipB.xy / max(clipB.w, 0.0001)) * u_viewport * 0.5;
  vec2 dir = screenB - screenA;
  float len = length(dir);
  vec2 tangent = len > 0.0001 ? dir / len : vec2(0.0, 1.0);
  vec2 normal = vec2(-tangent.y, tangent.x);

  float coreHalfPx = mix(0.5, 0.65, i_selected) * u_stringScale;
  float haloHalfPx = mix(1.05, 1.3, i_selected) * u_stringScale;
  // Pad the ribbon quad so the AA falloff never clips against triangle edges.
  float quadHalfPx = haloHalfPx + 2.0;
  vec2 offsetNdc = normal * side * quadHalfPx * (2.0 / u_viewport);

  gl_Position = vec4(clipCur.xy + offsetNdc * clipCur.w, clipCur.z, clipCur.w);
  v_distPx = side * quadHalfPx;
  v_t = t;
  v_coreHalfPx = coreHalfPx;
  v_haloHalfPx = haloHalfPx;
  v_alpha = i_alpha;
  v_selected = i_selected;
}
`

const STRING_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec3 u_stringHalo;
uniform vec3 u_stringCore;

in float v_distPx;
in float v_t;
flat in float v_coreHalfPx;
flat in float v_haloHalfPx;
in float v_alpha;
in float v_selected;

out vec4 outColor;

void main() {
  float d = abs(v_distPx);
  // Analytic derivative gives a consistent sub-pixel AA band at 1x and HiDPI screens.
  float aa = max(fwidth(v_distPx) * 0.75, 0.35);
  float haloCov = 1.0 - smoothstep(v_haloHalfPx - aa, v_haloHalfPx + aa, d);
  float coreCov = 1.0 - smoothstep(v_coreHalfPx - aa, v_coreHalfPx + aa, d);
  float roofCap = smoothstep(0.0, 0.035, v_t);
  vec3 haloColor = u_stringHalo;
  vec3 coreColor = mix(u_stringCore, vec3(1.0) - u_stringHalo, v_selected * 0.22);
  vec3 rgb = mix(haloColor, coreColor, coreCov);
  float baseAlpha = mix(0.65, 0.9, coreCov) * haloCov * roofCap;
  float finalAlpha = baseAlpha * v_alpha;
  outColor = vec4(rgb * finalAlpha, finalAlpha);
}
`

const TRAIL_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_colorAlpha;

uniform mat4 u_matrix;

out vec4 v_colorAlpha;

void main() {
  gl_Position = u_matrix * vec4(a_pos, 1.0);
  v_colorAlpha = a_colorAlpha;
}
`

const TRAIL_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform float u_neonGlow;

in vec4 v_colorAlpha;

out vec4 outColor;

void main() {
  float a = clamp(v_colorAlpha.a, 0.0, 1.0);
  vec3 rgb = clamp(v_colorAlpha.rgb * mix(1.0, 1.32, u_neonGlow), 0.0, 1.0);
  outColor = vec4(rgb * a, a);
}
`

const BALLOON_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_uv;

uniform vec2 u_anchorNdc;
uniform vec2 u_viewport;
uniform vec2 u_sizePx;
uniform float u_knotV;
uniform float u_tilt;

out vec2 v_uv;

void main() {
  float lx = (a_uv.x - 0.5) * u_sizePx.x;
  float ly = (a_uv.y - u_knotV) * u_sizePx.y;
  float c = cos(u_tilt);
  float s = sin(u_tilt);
  vec2 rot = vec2(lx * c - ly * s, lx * s + ly * c);
  vec2 ndcOffset = vec2(rot.x * (2.0 / u_viewport.x), -rot.y * (2.0 / u_viewport.y));
  gl_Position = vec4(u_anchorNdc + ndcOffset, 0.0, 1.0);
  v_uv = a_uv;
}
`

const BALLOON_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform float u_alpha;
uniform vec3 u_tint;

in vec2 v_uv;

out vec4 outColor;

void main() {
  vec4 texel = texture(u_tex, v_uv);
  outColor = vec4(texel.rgb * u_tint * u_alpha, texel.a * u_alpha);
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
  id: string
  kind: VehicleKind
  mercX: number
  mercY: number
  scale: number
  bearingRad: number
  r: number
  g: number
  b: number
  color: string
  textColor: string
  label: string
  ox: number
  oy: number
  oz: number
  roofZ: number
  baseZMerc: number
  elevationM: number
  pingProgress: number
  articulated: boolean
}

type BalloonTexture = {
  tex: WebGLTexture
  widthCss: number
  heightCss: number
  knotYCss: number
  bellyYCss: number
  bellyRxCss: number
  bellyRyCss: number
}

type BalloonDrawItem = {
  id: string
  label: string
  color: string
  textColor: string
  anchorNdcX: number
  anchorNdcY: number
  anchorCssX: number
  anchorCssY: number
  ndcZ: number
  tilt: number
  squash: number
  alpha: number
  selected: number
}

type ProjectedPoint = {
  ndcX: number
  ndcY: number
  ndcZ: number
  clipW: number
}

type FrameVehicle = {
  id: string
  kind: VehicleKind
  offsetX: number
  offsetY: number
  baseZMerc: number
  scale: number
  roofZ: number
  alpha: number
  selected: number
  color: string
  textColor: string
  label: string
}

type ScreenBalloonHit = {
  id: string
  cssX: number
  cssY: number
  rx: number
  ry: number
  tilt: number
}

type GlResources = {
  gl: WebGL2RenderingContext
  bodyProgram: WebGLProgram
  bodyMatrixLoc: WebGLUniformLocation | null
  bodyCameraPosLoc: WebGLUniformLocation | null
  bodySunDirLoc: WebGLUniformLocation | null
  bodySunColorLoc: WebGLUniformLocation | null
  bodyHemiGroundLoc: WebGLUniformLocation | null
  bodyHemiSkyLoc: WebGLUniformLocation | null
  bodyGlassSkyLowLoc: WebGLUniformLocation | null
  bodyGlassSkyHighLoc: WebGLUniformLocation | null
  bodyLightParamsLoc: WebGLUniformLocation | null
  bodyGlassSpecWeightLoc: WebGLUniformLocation | null
  bodyNeonGlowLoc: WebGLUniformLocation | null
  shadowProgram: WebGLProgram
  shadowMatrixLoc: WebGLUniformLocation | null
  shadowShiftLoc: WebGLUniformLocation | null
  shadowAlphaLoc: WebGLUniformLocation | null
  shadowNeonGlowLoc: WebGLUniformLocation | null
  shadowVao: WebGLVertexArrayObject
  shadowQuadBuffer: WebGLBuffer
  shadowInstances: InstanceBuffer
  stringProgram: WebGLProgram
  stringMatrixLoc: WebGLUniformLocation | null
  stringViewportLoc: WebGLUniformLocation | null
  stringScaleLoc: WebGLUniformLocation | null
  stringHaloLoc: WebGLUniformLocation | null
  stringCoreLoc: WebGLUniformLocation | null
  stringVao: WebGLVertexArrayObject
  stringSegBuffer: WebGLBuffer
  stringVertexCount: number
  stringInstances: InstanceBuffer
  stringSelectedInstances: InstanceBuffer
  trailProgram: WebGLProgram
  trailMatrixLoc: WebGLUniformLocation | null
  trailNeonGlowLoc: WebGLUniformLocation | null
  trailVao: WebGLVertexArrayObject
  trailBuffer: WebGLBuffer
  trailData: Float32Array
  trailVertexCount: number
  trailGpuCapacityFloats: number
  balloonProgram: WebGLProgram
  balloonAnchorLoc: WebGLUniformLocation | null
  balloonViewportLoc: WebGLUniformLocation | null
  balloonSizeLoc: WebGLUniformLocation | null
  balloonKnotVLoc: WebGLUniformLocation | null
  balloonTiltLoc: WebGLUniformLocation | null
  balloonTexLoc: WebGLUniformLocation | null
  balloonAlphaLoc: WebGLUniformLocation | null
  balloonTintLoc: WebGLUniformLocation | null
  balloonVao: WebGLVertexArrayObject
  balloonQuadBuffer: WebGLBuffer
  balloonTextures: Map<string, BalloonTexture>
  xrayProgram: WebGLProgram
  xrayMatrixLoc: WebGLUniformLocation | null
  xrayViewportLoc: WebGLUniformLocation | null
  xrayOffsetLoc: WebGLUniformLocation | null
  xrayCameraPosLoc: WebGLUniformLocation | null
  xrayDepthBiasLoc: WebGLUniformLocation | null
  xrayAlphaScaleLoc: WebGLUniformLocation | null
  xrayWhiteMixLoc: WebGLUniformLocation | null
  xrayNeonGlowLoc: WebGLUniformLocation | null
  hasStencil: boolean
  meshes: Record<VehicleKind, MeshGpuState>
  carMeshes: Record<LrtCarKind, MeshGpuState>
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
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.data, 0, usedFloats)
  }
}

/** Appends one vehicle body instance into the given growable buffer. */
function pushBodyInstance(
  buf: InstanceBuffer,
  offsetX: number,
  offsetY: number,
  baseZMerc: number,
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
  d[i + 2] = baseZMerc
  d[i + 3] = scale
  d[i + 4] = bearingRad
  d[i + 5] = r
  d[i + 6] = g
  d[i + 7] = b
  d[i + 8] = alpha
  d[i + 9] = selected
  buf.count += 1
}

/** Appends one ground contact shadow, ping pulse, and car role mask into the buffer. */
function pushShadowInstance(
  buf: InstanceBuffer,
  offsetX: number,
  offsetY: number,
  baseZMerc: number,
  scale: number,
  bearingRad: number,
  halfW: number,
  halfL: number,
  alpha: number,
  r: number,
  g: number,
  b: number,
  selected: number,
  pingProgress: number,
  carRole: number,
): void {
  ensureInstanceCapacity(buf, buf.count + 1)
  const i = buf.count * SHADOW_INSTANCE_FLOATS
  const d = buf.data
  d[i] = offsetX
  d[i + 1] = offsetY
  d[i + 2] = baseZMerc
  d[i + 3] = scale
  d[i + 4] = bearingRad
  d[i + 5] = halfW
  d[i + 6] = halfL
  d[i + 7] = alpha
  d[i + 8] = r
  d[i + 9] = g
  d[i + 10] = b
  d[i + 11] = selected
  d[i + 12] = pingProgress
  d[i + 13] = carRole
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
  gl.vertexAttribPointer(4, 3, gl.FLOAT, false, BODY_INSTANCE_BYTES, 0)
  gl.vertexAttribDivisor(4, 1)

  gl.enableVertexAttribArray(5)
  gl.vertexAttribPointer(5, 2, gl.FLOAT, false, BODY_INSTANCE_BYTES, 12)
  gl.vertexAttribDivisor(5, 1)

  gl.enableVertexAttribArray(6)
  gl.vertexAttribPointer(6, 4, gl.FLOAT, false, BODY_INSTANCE_BYTES, 20)
  gl.vertexAttribDivisor(6, 1)

  gl.enableVertexAttribArray(7)
  gl.vertexAttribPointer(7, 1, gl.FLOAT, false, BODY_INSTANCE_BYTES, 36)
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
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 0)
  gl.vertexAttribDivisor(1, 1)

  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 12)
  gl.vertexAttribDivisor(2, 1)

  gl.enableVertexAttribArray(3)
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 20)
  gl.vertexAttribDivisor(3, 1)

  gl.enableVertexAttribArray(4)
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 28)
  gl.vertexAttribDivisor(4, 1)

  gl.enableVertexAttribArray(5)
  gl.vertexAttribPointer(5, 3, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 32)
  gl.vertexAttribDivisor(5, 1)

  gl.enableVertexAttribArray(6)
  gl.vertexAttribPointer(6, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 44)
  gl.vertexAttribDivisor(6, 1)

  gl.enableVertexAttribArray(7)
  gl.vertexAttribPointer(7, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 48)
  gl.vertexAttribDivisor(7, 1)

  gl.enableVertexAttribArray(8)
  gl.vertexAttribPointer(8, 1, gl.FLOAT, false, SHADOW_INSTANCE_BYTES, 52)
  gl.vertexAttribDivisor(8, 1)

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

/** Appends one quadratic Bezier tether string instance into the buffer. */
function pushStringInstance(
  buf: InstanceBuffer,
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  p2x: number,
  p2y: number,
  p2z: number,
  alpha: number,
  selected: number,
  liftPx: number,
): void {
  ensureInstanceCapacity(buf, buf.count + 1)
  const i = buf.count * STRING_INSTANCE_FLOATS
  const d = buf.data
  d[i] = p0x
  d[i + 1] = p0y
  d[i + 2] = p0z
  d[i + 3] = p1x
  d[i + 4] = p1y
  d[i + 5] = p1z
  d[i + 6] = p2x
  d[i + 7] = p2y
  d[i + 8] = p2z
  d[i + 9] = alpha
  d[i + 10] = selected
  d[i + 11] = liftPx
  buf.count += 1
}

/** Evaluates a piecewise linear curve defined by ascending [zoom, value] knots. */
function evalKnots(zoom: number, knots: Array<[number, number]>): number {
  const first = knots[0]
  if (zoom <= first[0]) return first[1]
  for (let i = 1; i < knots.length; i++) {
    const prev = knots[i - 1]
    const next = knots[i]
    if (zoom <= next[0]) {
      const t = (zoom - prev[0]) / (next[0] - prev[0])
      return prev[1] + (next[1] - prev[1]) * t
    }
  }
  return knots[knots.length - 1][1]
}

/** Projects a Relative-to-Center 3D point into out; returns false when behind the near plane. */
function projectPoint(
  m: Float64Array,
  x: number,
  y: number,
  z: number,
  out: ProjectedPoint,
): boolean {
  const clipX = m[0] * x + m[4] * y + m[8] * z + m[12]
  const clipY = m[1] * x + m[5] * y + m[9] * z + m[13]
  const clipZ = m[2] * x + m[6] * y + m[10] * z + m[14]
  const clipW = m[3] * x + m[7] * y + m[11] * z + m[15]
  if (clipW <= 0.0001) return false
  out.ndcX = clipX / clipW
  out.ndcY = clipY / clipW
  out.ndcZ = clipZ / clipW
  out.clipW = clipW
  return true
}

/** Uploads a painted balloon sprite into a WebGL2 texture with bounded LRU eviction. */
function getOrCreateBalloonTexture(
  res: GlResources,
  label: string,
  color: string,
  textColor: string,
  dark: boolean,
): BalloonTexture | null {
  const key = `${dark ? 'dark' : 'light'}|${label}|${color}|${textColor}`
  const existing = res.balloonTextures.get(key)
  if (existing) {
    // Refresh insertion order so active routes stay resident under LRU eviction.
    res.balloonTextures.delete(key)
    res.balloonTextures.set(key, existing)
    return existing
  }

  const { gl } = res
  if (res.balloonTextures.size >= MAX_BALLOON_TEXTURES) {
    const oldestKey = res.balloonTextures.keys().next().value
    if (oldestKey !== undefined) {
      const oldest = res.balloonTextures.get(oldestKey)
      if (oldest) gl.deleteTexture(oldest.tex)
      res.balloonTextures.delete(oldestKey)
    }
  }

  const sprite: BalloonSprite = paintBalloonSprite(
    label,
    color,
    textColor,
    dark,
  )
  const tex = gl.createTexture() as WebGLTexture | null
  if (!tex) return null

  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR,
  )
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    sprite.canvas,
  )
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  // WebGL2 generates mipmaps on NPOT textures so pre-zoom downscaling stays sharp.
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.bindTexture(gl.TEXTURE_2D, null)

  const entry: BalloonTexture = {
    tex,
    widthCss: sprite.widthCss,
    heightCss: sprite.heightCss,
    knotYCss: sprite.knotYCss,
    bellyYCss: sprite.bellyYCss,
    bellyRxCss: sprite.bellyRxCss,
    bellyRyCss: sprite.bellyRyCss,
  }
  res.balloonTextures.set(key, entry)
  return entry
}

/** Creates the WebGL2 VAO and buffers for instanced quadratic Bezier tether strings. */
function createStringResources(gl: WebGL2RenderingContext): {
  vao: WebGLVertexArrayObject
  segBuffer: WebGLBuffer
  vertexCount: number
  instances: InstanceBuffer
  selectedInstances: InstanceBuffer
} | null {
  const vao = gl.createVertexArray() as WebGLVertexArrayObject | null
  const segBuffer = gl.createBuffer() as WebGLBuffer | null
  const instanceGlBuffer = gl.createBuffer() as WebGLBuffer | null
  const selectedGlBuffer = gl.createBuffer() as WebGLBuffer | null
  if (!vao || !segBuffer || !instanceGlBuffer || !selectedGlBuffer) {
    if (vao) gl.deleteVertexArray(vao)
    if (segBuffer) gl.deleteBuffer(segBuffer)
    if (instanceGlBuffer) gl.deleteBuffer(instanceGlBuffer)
    if (selectedGlBuffer) gl.deleteBuffer(selectedGlBuffer)
    return null
  }

  gl.bindVertexArray(vao)

  const verts: Array<number> = []
  for (let i = 0; i < STRING_SEGMENTS; i++) {
    const t0 = i / STRING_SEGMENTS
    const t1 = (i + 1) / STRING_SEGMENTS
    verts.push(t0, -1, t0, 1, t1, -1, t1, -1, t0, 1, t1, 1)
  }
  const segData = new Float32Array(verts)
  gl.bindBuffer(gl.ARRAY_BUFFER, segBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, segData, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)

  const initialData = new Float32Array(
    INITIAL_INSTANCE_CAPACITY * STRING_INSTANCE_FLOATS,
  )
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceGlBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, initialData, gl.DYNAMIC_DRAW)

  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 0)
  gl.vertexAttribDivisor(1, 1)

  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 12)
  gl.vertexAttribDivisor(2, 1)

  gl.enableVertexAttribArray(3)
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 24)
  gl.vertexAttribDivisor(3, 1)

  gl.enableVertexAttribArray(4)
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 36)
  gl.vertexAttribDivisor(4, 1)

  gl.enableVertexAttribArray(5)
  gl.vertexAttribPointer(5, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 40)
  gl.vertexAttribDivisor(5, 1)

  gl.enableVertexAttribArray(6)
  gl.vertexAttribPointer(6, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 44)
  gl.vertexAttribDivisor(6, 1)

  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)

  const selectedData = new Float32Array(STRING_INSTANCE_FLOATS)
  gl.bindBuffer(gl.ARRAY_BUFFER, selectedGlBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, selectedData, gl.DYNAMIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)

  return {
    vao,
    segBuffer,
    vertexCount: STRING_SEGMENTS * 6,
    instances: {
      data: initialData,
      count: 0,
      strideFloats: STRING_INSTANCE_FLOATS,
      buffer: instanceGlBuffer,
      gpuCapacityFloats: initialData.length,
    },
    selectedInstances: {
      data: selectedData,
      count: 0,
      strideFloats: STRING_INSTANCE_FLOATS,
      buffer: selectedGlBuffer,
      gpuCapacityFloats: selectedData.length,
    },
  }
}

/** Creates the WebGL2 VAO and quad buffer for screen-space balloon sprites. */
function createBalloonResources(gl: WebGL2RenderingContext): {
  vao: WebGLVertexArrayObject
  quadBuffer: WebGLBuffer
} | null {
  const vao = gl.createVertexArray() as WebGLVertexArrayObject | null
  const quadBuffer = gl.createBuffer() as WebGLBuffer | null
  if (!vao || !quadBuffer) {
    if (vao) gl.deleteVertexArray(vao)
    if (quadBuffer) gl.deleteBuffer(quadBuffer)
    return null
  }
  gl.bindVertexArray(vao)
  const uv = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1])
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  return { vao, quadBuffer }
}

/** Binds the string instance attribute pointers to the given GPU buffer. */
function bindStringInstanceBuffer(
  gl: WebGL2RenderingContext,
  buffer: WebGLBuffer,
): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 0)
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 12)
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, STRING_INSTANCE_BYTES, 24)
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 36)
  gl.vertexAttribPointer(5, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 40)
  gl.vertexAttribPointer(6, 1, gl.FLOAT, false, STRING_INSTANCE_BYTES, 44)
}

/** Creates the WebGL2 VAO and dynamic buffer for curved elevated LRT motion trails. */
function createTrailResources(gl: WebGL2RenderingContext): {
  vao: WebGLVertexArrayObject
  buffer: WebGLBuffer
  data: Float32Array
} | null {
  const vao = gl.createVertexArray() as WebGLVertexArrayObject | null
  const buffer = gl.createBuffer() as WebGLBuffer | null
  if (!vao || !buffer) {
    if (vao) gl.deleteVertexArray(vao)
    if (buffer) gl.deleteBuffer(buffer)
    return null
  }
  const data = new Float32Array(INITIAL_TRAIL_CAPACITY_FLOATS)
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, TRAIL_VERTEX_BYTES, 0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, TRAIL_VERTEX_BYTES, 12)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  return { vao, buffer, data }
}

/** Ensures the dynamic trail vertex array can hold at least neededFloats values. */
function ensureTrailCapacity(res: GlResources, neededFloats: number): void {
  if (neededFloats <= res.trailData.length) return
  let nextFloats = res.trailData.length || INITIAL_TRAIL_CAPACITY_FLOATS
  while (nextFloats < neededFloats) nextFloats *= 2
  const grown = new Float32Array(nextFloats)
  grown.set(res.trailData)
  res.trailData = grown
}

/** Writes one trail vertex [x, y, z, r, g, b, a] into the trail buffer. */
function writeTrailVertex(
  data: Float32Array,
  offset: number,
  x: number,
  y: number,
  z: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  data[offset] = x
  data[offset + 1] = y
  data[offset + 2] = z
  data[offset + 3] = r
  data[offset + 4] = g
  data[offset + 5] = b
  data[offset + 6] = a
}

type TrailScratch = {
  xs: Array<number>
  ys: Array<number>
  zs: Array<number>
  halfWs: Array<number>
  alphas: Array<number>
}

/** Emits tapered ribbon quads along a polyline ordered from rear bumper backward. */
function appendTrailRibbon(
  res: GlResources,
  trail: Array<{ lng: number; lat: number }>,
  originX: number,
  originY: number,
  elevationM: number,
  visualScale: number,
  r: number,
  g: number,
  b: number,
  baseAlpha: number,
  neonGlow: number,
  scratch: TrailScratch,
): void {
  const n = trail.length
  if (n < 2 || baseAlpha <= 0.001) return

  const neededVerts = res.trailVertexCount + (n - 1) * 6
  ensureTrailCapacity(res, neededVerts * TRAIL_VERTEX_FLOATS)

  const { xs, ys, zs, halfWs, alphas } = scratch
  const peakAlpha = baseAlpha * (0.52 + 0.28 * neonGlow)

  for (let i = 0; i < n; i++) {
    const pt = trail[i]
    const oneMeter = meterInMercator(pt.lat)
    const t = i / (n - 1)
    xs[i] = mercatorXFromLng(pt.lng) - originX
    ys[i] = mercatorYFromLat(pt.lat) - originY
    // Unscaled viaduct deck height plus 0.14m keeps the ribbon flush above the deck.
    zs[i] = (elevationM + 0.14) * oneMeter
    halfWs[i] = (0.95 * (1 - t) + 0.15 * t) * oneMeter * visualScale
    alphas[i] = peakAlpha * (1 - t) * (1 - t)
  }

  let prevLx = 0
  let prevLy = 0
  let prevRx = 0
  let prevRy = 0
  let prevIdx = -1

  for (let i = 0; i < n; i++) {
    const iA = Math.max(0, i - 1)
    const iB = Math.min(n - 1, i + 1)
    const dx = xs[iB] - xs[iA]
    const dy = ys[iB] - ys[iA]
    const len = Math.hypot(dx, dy)
    if (len < 1e-12) continue
    const nx = -dy / len
    const ny = dx / len
    const hw = halfWs[i]
    const lx = xs[i] + nx * hw
    const ly = ys[i] + ny * hw
    const rx = xs[i] - nx * hw
    const ry = ys[i] - ny * hw

    if (prevIdx >= 0) {
      let off = res.trailVertexCount * TRAIL_VERTEX_FLOATS
      const d = res.trailData
      writeTrailVertex(
        d,
        off,
        prevLx,
        prevLy,
        zs[prevIdx],
        r,
        g,
        b,
        alphas[prevIdx],
      )
      off += TRAIL_VERTEX_FLOATS
      writeTrailVertex(
        d,
        off,
        prevRx,
        prevRy,
        zs[prevIdx],
        r,
        g,
        b,
        alphas[prevIdx],
      )
      off += TRAIL_VERTEX_FLOATS
      writeTrailVertex(d, off, lx, ly, zs[i], r, g, b, alphas[i])
      off += TRAIL_VERTEX_FLOATS
      writeTrailVertex(d, off, lx, ly, zs[i], r, g, b, alphas[i])
      off += TRAIL_VERTEX_FLOATS
      writeTrailVertex(
        d,
        off,
        prevRx,
        prevRy,
        zs[prevIdx],
        r,
        g,
        b,
        alphas[prevIdx],
      )
      off += TRAIL_VERTEX_FLOATS
      writeTrailVertex(d, off, rx, ry, zs[i], r, g, b, alphas[i])
      res.trailVertexCount += 6
    }

    prevLx = lx
    prevLy = ly
    prevRx = rx
    prevRy = ry
    prevIdx = i
  }
}

/** Releases all WebGL2 programs, VAOs, textures, and buffers owned by this layer. */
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
  for (const kind of LRT_CAR_KINDS) {
    const mesh = res.carMeshes[kind]
    gl.deleteVertexArray(mesh.vao)
    gl.deleteBuffer(mesh.vertexBuffer)
    gl.deleteBuffer(mesh.indexBuffer)
    gl.deleteBuffer(mesh.instances.buffer)
  }
  gl.deleteVertexArray(res.shadowVao)
  gl.deleteBuffer(res.shadowQuadBuffer)
  gl.deleteBuffer(res.shadowInstances.buffer)
  gl.deleteVertexArray(res.stringVao)
  gl.deleteBuffer(res.stringSegBuffer)
  gl.deleteBuffer(res.stringInstances.buffer)
  gl.deleteBuffer(res.stringSelectedInstances.buffer)
  gl.deleteVertexArray(res.trailVao)
  gl.deleteBuffer(res.trailBuffer)
  gl.deleteVertexArray(res.balloonVao)
  gl.deleteBuffer(res.balloonQuadBuffer)
  for (const entry of res.balloonTextures.values()) {
    gl.deleteTexture(entry.tex)
  }
  res.balloonTextures.clear()
  gl.deleteProgram(res.bodyProgram)
  gl.deleteProgram(res.xrayProgram)
  gl.deleteProgram(res.shadowProgram)
  gl.deleteProgram(res.stringProgram)
  gl.deleteProgram(res.trailProgram)
  gl.deleteProgram(res.balloonProgram)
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
  const xrayProgram = createProgram(
    gl,
    XRAY_VERTEX_SHADER,
    XRAY_FRAGMENT_SHADER,
    'xray',
  )
  const shadowProgram = createProgram(
    gl,
    SHADOW_VERTEX_SHADER,
    SHADOW_FRAGMENT_SHADER,
    'shadow',
  )
  const stringProgram = createProgram(
    gl,
    STRING_VERTEX_SHADER,
    STRING_FRAGMENT_SHADER,
    'string',
  )
  const trailProgram = createProgram(
    gl,
    TRAIL_VERTEX_SHADER,
    TRAIL_FRAGMENT_SHADER,
    'trail',
  )
  const balloonProgram = createProgram(
    gl,
    BALLOON_VERTEX_SHADER,
    BALLOON_FRAGMENT_SHADER,
    'balloon',
  )
  const cleanupPrograms = () => {
    if (bodyProgram) gl.deleteProgram(bodyProgram)
    if (xrayProgram) gl.deleteProgram(xrayProgram)
    if (shadowProgram) gl.deleteProgram(shadowProgram)
    if (stringProgram) gl.deleteProgram(stringProgram)
    if (trailProgram) gl.deleteProgram(trailProgram)
    if (balloonProgram) gl.deleteProgram(balloonProgram)
  }
  if (
    !bodyProgram ||
    !xrayProgram ||
    !shadowProgram ||
    !stringProgram ||
    !trailProgram ||
    !balloonProgram
  ) {
    cleanupPrograms()
    return null
  }

  const shadow = createShadowResources(gl)
  const stringRes = createStringResources(gl)
  const trailRes = createTrailResources(gl)
  const balloonRes = createBalloonResources(gl)
  if (!shadow || !stringRes || !trailRes || !balloonRes) {
    if (shadow) {
      gl.deleteVertexArray(shadow.vao)
      gl.deleteBuffer(shadow.quadBuffer)
      gl.deleteBuffer(shadow.instances.buffer)
    }
    if (stringRes) {
      gl.deleteVertexArray(stringRes.vao)
      gl.deleteBuffer(stringRes.segBuffer)
      gl.deleteBuffer(stringRes.instances.buffer)
      gl.deleteBuffer(stringRes.selectedInstances.buffer)
    }
    if (trailRes) {
      gl.deleteVertexArray(trailRes.vao)
      gl.deleteBuffer(trailRes.buffer)
    }
    if (balloonRes) {
      gl.deleteVertexArray(balloonRes.vao)
      gl.deleteBuffer(balloonRes.quadBuffer)
    }
    cleanupPrograms()
    return null
  }

  const meshData = getVehicleMeshes()
  const carMeshData = getLrtCarMeshes()
  const meshes = {} as Record<VehicleKind, MeshGpuState>
  const carMeshes = {} as Record<LrtCarKind, MeshGpuState>
  const created: Array<MeshGpuState> = []
  const abortMeshes = () => {
    for (const item of created) {
      gl.deleteVertexArray(item.vao)
      gl.deleteBuffer(item.vertexBuffer)
      gl.deleteBuffer(item.indexBuffer)
      gl.deleteBuffer(item.instances.buffer)
    }
    gl.deleteVertexArray(shadow.vao)
    gl.deleteBuffer(shadow.quadBuffer)
    gl.deleteBuffer(shadow.instances.buffer)
    gl.deleteVertexArray(stringRes.vao)
    gl.deleteBuffer(stringRes.segBuffer)
    gl.deleteBuffer(stringRes.instances.buffer)
    gl.deleteBuffer(stringRes.selectedInstances.buffer)
    gl.deleteVertexArray(trailRes.vao)
    gl.deleteBuffer(trailRes.buffer)
    gl.deleteVertexArray(balloonRes.vao)
    gl.deleteBuffer(balloonRes.quadBuffer)
    cleanupPrograms()
  }
  for (const kind of VEHICLE_KINDS) {
    const state = createMeshGpuState(gl, meshData[kind])
    if (!state) {
      abortMeshes()
      return null
    }
    meshes[kind] = state
    created.push(state)
  }
  for (const kind of LRT_CAR_KINDS) {
    const state = createMeshGpuState(gl, carMeshData[kind])
    if (!state) {
      abortMeshes()
      return null
    }
    carMeshes[kind] = state
    created.push(state)
  }

  return {
    gl,
    bodyProgram,
    bodyMatrixLoc: gl.getUniformLocation(bodyProgram, 'u_matrix'),
    bodyCameraPosLoc: gl.getUniformLocation(bodyProgram, 'u_cameraPos'),
    bodySunDirLoc: gl.getUniformLocation(bodyProgram, 'u_sunDir'),
    bodySunColorLoc: gl.getUniformLocation(bodyProgram, 'u_sunColor'),
    bodyHemiGroundLoc: gl.getUniformLocation(bodyProgram, 'u_hemiGround'),
    bodyHemiSkyLoc: gl.getUniformLocation(bodyProgram, 'u_hemiSky'),
    bodyGlassSkyLowLoc: gl.getUniformLocation(bodyProgram, 'u_glassSkyLow'),
    bodyGlassSkyHighLoc: gl.getUniformLocation(bodyProgram, 'u_glassSkyHigh'),
    bodyLightParamsLoc: gl.getUniformLocation(bodyProgram, 'u_lightParams'),
    bodyGlassSpecWeightLoc: gl.getUniformLocation(
      bodyProgram,
      'u_glassSpecWeight',
    ),
    bodyNeonGlowLoc: gl.getUniformLocation(bodyProgram, 'u_neonGlow'),
    shadowProgram,
    shadowMatrixLoc: gl.getUniformLocation(shadowProgram, 'u_matrix'),
    shadowShiftLoc: gl.getUniformLocation(shadowProgram, 'u_shadowShift'),
    shadowAlphaLoc: gl.getUniformLocation(shadowProgram, 'u_shadowAlpha'),
    shadowNeonGlowLoc: gl.getUniformLocation(shadowProgram, 'u_neonGlow'),
    shadowVao: shadow.vao,
    shadowQuadBuffer: shadow.quadBuffer,
    shadowInstances: shadow.instances,
    stringProgram,
    stringMatrixLoc: gl.getUniformLocation(stringProgram, 'u_matrix'),
    stringViewportLoc: gl.getUniformLocation(stringProgram, 'u_viewport'),
    stringScaleLoc: gl.getUniformLocation(stringProgram, 'u_stringScale'),
    stringHaloLoc: gl.getUniformLocation(stringProgram, 'u_stringHalo'),
    stringCoreLoc: gl.getUniformLocation(stringProgram, 'u_stringCore'),
    stringVao: stringRes.vao,
    stringSegBuffer: stringRes.segBuffer,
    stringVertexCount: stringRes.vertexCount,
    stringInstances: stringRes.instances,
    stringSelectedInstances: stringRes.selectedInstances,
    trailProgram,
    trailMatrixLoc: gl.getUniformLocation(trailProgram, 'u_matrix'),
    trailNeonGlowLoc: gl.getUniformLocation(trailProgram, 'u_neonGlow'),
    trailVao: trailRes.vao,
    trailBuffer: trailRes.buffer,
    trailData: trailRes.data,
    trailVertexCount: 0,
    trailGpuCapacityFloats: trailRes.data.length,
    balloonProgram,
    balloonAnchorLoc: gl.getUniformLocation(balloonProgram, 'u_anchorNdc'),
    balloonViewportLoc: gl.getUniformLocation(balloonProgram, 'u_viewport'),
    balloonSizeLoc: gl.getUniformLocation(balloonProgram, 'u_sizePx'),
    balloonKnotVLoc: gl.getUniformLocation(balloonProgram, 'u_knotV'),
    balloonTiltLoc: gl.getUniformLocation(balloonProgram, 'u_tilt'),
    balloonTexLoc: gl.getUniformLocation(balloonProgram, 'u_tex'),
    balloonAlphaLoc: gl.getUniformLocation(balloonProgram, 'u_alpha'),
    balloonTintLoc: gl.getUniformLocation(balloonProgram, 'u_tint'),
    balloonVao: balloonRes.vao,
    balloonQuadBuffer: balloonRes.quadBuffer,
    balloonTextures: new Map(),
    xrayProgram,
    xrayMatrixLoc: gl.getUniformLocation(xrayProgram, 'u_matrix'),
    xrayViewportLoc: gl.getUniformLocation(xrayProgram, 'u_viewport'),
    xrayOffsetLoc: gl.getUniformLocation(xrayProgram, 'u_offsetPx'),
    xrayCameraPosLoc: gl.getUniformLocation(xrayProgram, 'u_cameraPos'),
    xrayDepthBiasLoc: gl.getUniformLocation(xrayProgram, 'u_depthBiasMerc'),
    xrayAlphaScaleLoc: gl.getUniformLocation(xrayProgram, 'u_alphaScale'),
    xrayWhiteMixLoc: gl.getUniformLocation(xrayProgram, 'u_whiteMix'),
    xrayNeonGlowLoc: gl.getUniformLocation(xrayProgram, 'u_neonGlow'),
    hasStencil: (gl.getParameter(gl.STENCIL_BITS) as number) > 0,
    meshes,
    carMeshes,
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
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, null)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)
  gl.colorMask(true, true, true, true)
  gl.enable(gl.DEPTH_TEST)
  gl.depthMask(true)
  gl.depthFunc(gl.LEQUAL)
  gl.disable(gl.STENCIL_TEST)
  gl.stencilMask(0xff)
  gl.stencilFunc(gl.ALWAYS, 0, 0xff)
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
}

/** Resets per-frame instance counts and scratch state before collecting vehicles. */
function resetFrameBuffers(
  res: GlResources,
  selected: SelectedVehicle & { visible: boolean },
  elevationState: { anyRailElevated: boolean },
): void {
  for (const kind of VEHICLE_KINDS) {
    res.meshes[kind].instances.count = 0
  }
  for (const kind of LRT_CAR_KINDS) {
    res.carMeshes[kind].instances.count = 0
  }
  res.shadowInstances.count = 0
  res.stringInstances.count = 0
  res.stringSelectedInstances.count = 0
  res.trailVertexCount = 0
  selected.visible = false
  selected.articulated = false
  elevationState.anyRailElevated = false
}

/**
 * Creates a MapLibre v6 WebGL2 3D custom layer that renders instanced live vehicles
 * with Relative-to-Center coordinates, contact shadows, selection dimming, and
 * physics-driven tethered route balloons.
 */
export function createBus3DLayer(
  source: Bus3DSource,
  options?: Bus3DLayerOptions,
): Bus3DLayerHandle {
  const id = options?.id ?? 'buses-3d'
  const minZoom = options?.minZoom ?? VEHICLE_3D_ZOOM[0]
  const fadeEndZoom = options?.fadeEndZoom ?? VEHICLE_3D_ZOOM[1]
  const occludedOutline = options?.occludedOutline ?? false
  let dimOpacity = options?.dimOpacity ?? 0.25

  let map: MlMap | null = null
  let selectedId: string | null = null
  let lighting: Bus3DLighting = evaluateMapTimePalette(DAY_MINUTES, false).bus3d
  let resources: GlResources | null = null
  let initFailed = false
  let lastFrameMs = 0

  const physics = new BalloonPhysicsWorld()
  const colorCache = new Map<string, [number, number, number]>()
  const rteMatrix64 = new Float64Array(16)
  const rteMatrix32 = new Float32Array(16)
  const cameraPos32 = new Float32Array(3)
  const selectedInstanceData = new Float32Array(BODY_INSTANCE_FLOATS)
  const selectedCars: Array<{
    kind: LrtCarKind
    data: Float32Array
    mercX: number
    mercY: number
    scale: number
    baseZMerc: number
    bearingRad: number
    carRole: number
  }> = []
  let selectedCarCount = 0
  const balloonItems: Array<BalloonDrawItem> = []
  const balloonOrder: Array<BalloonDrawItem> = []
  let balloonItemCount = 0
  const screenBalloons: Array<ScreenBalloonHit> = []
  let screenBalloonCount = 0
  const frameVehicles: Array<FrameVehicle> = []
  let frameVehicleCount = 0
  const collisionBodies: Array<BalloonCollisionBody> = []
  let collisionBodyCount = 0
  const projPoint0: ProjectedPoint = { ndcX: 0, ndcY: 0, ndcZ: 0, clipW: 0 }
  const projPoint2: ProjectedPoint = { ndcX: 0, ndcY: 0, ndcZ: 0, clipW: 0 }
  const poseScratch: BalloonPose = {
    ox: 0,
    oy: 0,
    oz: 0,
    tilt: 0,
    squash: 0,
    roofZ: 0,
  }
  const trailScratch: TrailScratch = {
    xs: [],
    ys: [],
    zs: [],
    halfWs: [],
    alphas: [],
  }
  const elevationState = { anyRailElevated: false }
  const selectedScratch: SelectedVehicle & { visible: boolean } = {
    visible: false,
    id: '',
    kind: 'bus',
    mercX: 0,
    mercY: 0,
    scale: 0,
    bearingRad: 0,
    r: 0,
    g: 0,
    b: 0,
    color: '#0056a6',
    textColor: '#ffffff',
    label: '',
    ox: 0,
    oy: 0,
    oz: 0,
    roofZ: 3.25,
    baseZMerc: 0,
    elevationM: 0,
    pingProgress: 0,
    articulated: false,
  }

  let reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  let reducedMotionMq: MediaQueryList | null = null
  /** Tracks changes to the user's reduced-motion preference. */
  const onReducedMotionChange = (e: MediaQueryListEvent) => {
    reducedMotion = e.matches
  }

  /** Resumes the balloon physics loop when returning to a visible tab. */
  const onVisibilityChange = () => {
    if (!document.hidden && !reducedMotion) repaint()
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

  /** Sets the opacity multiplier for unselected 3D vehicles and repaints when it changes. */
  function setDimOpacity(opacity: number): void {
    const next = Math.max(0, Math.min(1, opacity))
    if (Math.abs(next - dimOpacity) < 1e-4) return
    dimOpacity = next
    repaint()
  }

  /** Updates time-of-day lighting uniforms and triggers a repaint when 3D vehicles are visible. */
  function setLighting(next: Bus3DLighting): void {
    lighting = next
    repaint()
  }

  /** Returns ids of 3D balloons whose rotated ellipse contains the CSS pixel point. */
  function hitTestBalloon(screenX: number, screenY: number): Array<string> {
    const hits: Array<string> = []
    // Traverse in reverse draw order so the topmost visible balloon wins.
    for (let i = screenBalloonCount - 1; i >= 0; i--) {
      const b = screenBalloons[i]
      const dx = screenX - b.cssX
      const dy = screenY - b.cssY
      const c = Math.cos(-b.tilt)
      const s = Math.sin(-b.tilt)
      const ux = dx * c - dy * s
      const uy = dx * s + dy * c
      const rx = b.rx + BALLOON_HIT_PAD_PX
      const ry = b.ry + BALLOON_HIT_PAD_PX
      if ((ux * ux) / (rx * rx) + (uy * uy) / (ry * ry) <= 1) {
        hits.push(b.id)
      }
    }
    return hits
  }

  const layer: CustomLayerInterface = {
    id,
    type: 'custom',
    renderingMode: '3d',

    /** Captures the map handle and defers WebGL2 shader compilation until zoomed into 3D view. */
    onAdd(addedMap: MlMap): void {
      map = addedMap
      initFailed = false
      lastFrameMs = 0
      if (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function'
      ) {
        reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)')
        reducedMotion = reducedMotionMq.matches
        reducedMotionMq.addEventListener('change', onReducedMotionChange)
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange)
      }
    },

    /** Releases all WebGL2 resources and drops the map reference. */
    onRemove(_removedMap: MlMap, gl: WebGL2RenderingContext): void {
      if (reducedMotionMq) {
        reducedMotionMq.removeEventListener('change', onReducedMotionChange)
        reducedMotionMq = null
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      if (resources) {
        if (resources.gl === gl) disposeGlResources(resources)
        resources = null
      }
      physics.clear()
      screenBalloonCount = 0
      balloonItemCount = 0
      balloonOrder.length = 0
      frameVehicleCount = 0
      collisionBodyCount = 0
      initFailed = false
      map = null
    },

    /** Draws contact shadows, 3D vehicle bodies, tether strings, and route balloons. */
    render(gl: WebGL2RenderingContext, renderOptions): void {
      if (!map) return
      if (gl.isContextLost()) {
        resources = null
        initFailed = false
        screenBalloonCount = 0
        return
      }

      const zoom = map.getZoom()
      if (zoom < minZoom) {
        screenBalloonCount = 0
        return
      }

      const fadeOpacity = smoothstep(minZoom, fadeEndZoom, zoom)
      if (fadeOpacity <= 0.001) {
        screenBalloonCount = 0
        return
      }

      if (resources && resources.gl !== gl) {
        resources = null
        initFailed = false
      }
      if (!resources && !initFailed) {
        resources = initGlResources(gl)
        if (!resources) {
          initFailed = true
          screenBalloonCount = 0
          return
        }
      }
      if (!resources) {
        screenBalloonCount = 0
        return
      }

      const rawMatrix = renderOptions.defaultProjectionData.mainMatrix

      const nowMs = performance.now()
      const frameDt =
        lastFrameMs > 0
          ? Math.max(0.001, Math.min(0.05, (nowMs - lastFrameMs) / 1000))
          : 1 / 60
      lastFrameMs = nowMs

      const canvas = map.getCanvas()
      const viewW = Math.max(1, canvas.clientWidth)
      const viewH = Math.max(1, canvas.clientHeight)

      const visualScale = getVisualScale(zoom)
      const preT = smoothstep(minZoom, 18.5, zoom)
      const balloonScale = evalKnots(zoom, BALLOON_SCALE_KNOTS)
      const minRisePx = evalKnots(zoom, MIN_RISE_PX_KNOTS)
      const stringScale = 0.78 + 0.22 * preT
      const swayScale = 0.55 + 0.45 * preT
      const maxTilt = 0.28 + (0.58 - 0.28) * preT
      const hasSelection = selectedId !== null
      const unselectedAlpha = hasSelection
        ? fadeOpacity * dimOpacity
        : fadeOpacity

      const center = map.getCenter()
      const originX = mercatorXFromLng(center.lng)
      const originY = mercatorYFromLat(center.lat)
      const meterPerPx =
        (M_PER_PX_Z0 * Math.cos(center.lat * DEG_TO_RAD)) / Math.pow(2, zoom)
      const collisionRadiusM = Math.max(
        1.6,
        Math.min(4.2, ((14 * balloonScale * meterPerPx) / visualScale) * 0.95),
      )

      const bounds = map.getBounds()
      const minLng = bounds.getWest() - BOUNDS_PAD_DEG
      const maxLng = bounds.getEast() + BOUNDS_PAD_DEG
      const minLat = bounds.getSouth() - BOUNDS_PAD_DEG
      const maxLat = bounds.getNorth() + BOUNDS_PAD_DEG

      resetFrameBuffers(resources, selectedScratch, elevationState)
      selectedCarCount = 0
      balloonItemCount = 0
      screenBalloonCount = 0
      frameVehicleCount = 0
      collisionBodyCount = 0

      buildRteMatrix(rawMatrix, originX, originY, rteMatrix64, rteMatrix32)
      extractCameraPosFromMatrix(rteMatrix64, cameraPos32)

      /** Computes string Bezier endpoints and projects the lifted balloon anchor to screen space. */
      const collectTetherAndBalloon = (
        v: FrameVehicle,
        ox: number,
        oy: number,
        oz: number,
        squash: number,
      ) => {
        const sx = ox * swayScale
        const sy = oy * swayScale
        const p0z = v.baseZMerc + v.roofZ * v.scale
        const p1x = v.offsetX + sx * 0.38 * v.scale
        const p1y = v.offsetY + sy * 0.38 * v.scale
        const p1z = v.baseZMerc + (v.roofZ + oz * 0.58) * v.scale
        const p2x = v.offsetX + sx * v.scale
        const p2y = v.offsetY + sy * v.scale
        const p2z = v.baseZMerc + (v.roofZ + oz) * v.scale

        if (
          !projectPoint(rteMatrix64, v.offsetX, v.offsetY, p0z, projPoint0) ||
          !projectPoint(rteMatrix64, p2x, p2y, p2z, projPoint2)
        ) {
          return
        }

        const a0x = (projPoint0.ndcX * 0.5 + 0.5) * viewW
        const a0y = (1 - (projPoint0.ndcY * 0.5 + 0.5)) * viewH
        const a2x = (projPoint2.ndcX * 0.5 + 0.5) * viewW
        const a2y = (1 - (projPoint2.ndcY * 0.5 + 0.5)) * viewH

        // Softplus lift preserves visible string height in top-down pre-zoom without snapping.
        const risePx = a0y - a2y
        const deficit = minRisePx - risePx
        const extraLiftPx =
          deficit > -8 ? 0.5 * (deficit + Math.hypot(deficit, 3)) : 0
        const liftedNdcY = projPoint2.ndcY + extraLiftPx * (2 / viewH)
        const liftedCssY = a2y - extraLiftPx

        const targetBuf =
          v.selected > 0.5
            ? resources!.stringSelectedInstances
            : resources!.stringInstances
        pushStringInstance(
          targetBuf,
          v.offsetX,
          v.offsetY,
          p0z,
          p1x,
          p1y,
          p1z,
          p2x,
          p2y,
          p2z,
          v.alpha,
          v.selected,
          extraLiftPx,
        )

        const dsx = a2x - a0x
        const dsy = liftedCssY - a0y
        const targetTilt =
          Math.hypot(dsx, dsy) > 0.5 ? Math.atan2(dsx, -dsy) * 0.72 : 0
        const tilt = physics.updateTilt(
          v.id,
          targetTilt,
          frameDt,
          reducedMotion,
          maxTilt,
        )

        let item =
          balloonItemCount < balloonItems.length
            ? balloonItems[balloonItemCount]
            : null
        if (!item) {
          item = {
            id: '',
            label: '',
            color: '',
            textColor: '',
            anchorNdcX: 0,
            anchorNdcY: 0,
            anchorCssX: 0,
            anchorCssY: 0,
            ndcZ: 0,
            tilt: 0,
            squash: 0,
            alpha: 0,
            selected: 0,
          }
          balloonItems.push(item)
        }
        item.id = v.id
        item.label = v.label
        item.color = v.color
        item.textColor = v.textColor
        item.anchorNdcX = projPoint2.ndcX
        item.anchorNdcY = liftedNdcY
        item.anchorCssX = a2x
        item.anchorCssY = liftedCssY
        item.ndcZ = projPoint2.ndcZ
        item.tilt = tilt
        item.squash = squash
        item.alpha = v.alpha
        item.selected = v.selected
        balloonItemCount += 1
      }

      const lrtElevationM = lrtElevationForZoom(zoom)
      const { meshes, carMeshes, shadowInstances } = resources
      source.forEachVehicle(
        (
          busId,
          lng,
          lat,
          bearing,
          color,
          textColor,
          label,
          kind,
          pingProgress,
          cars,
          trail,
          elevationFactor,
        ) => {
          if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) {
            return
          }
          const mesh = meshes[kind]
          const mercX = mercatorXFromLng(lng)
          const mercY = mercatorYFromLat(lat)
          const oneMeter = meterInMercator(lat)
          const scale = oneMeter * visualScale
          const isRail =
            kind === 'lrt' ||
            kind === 'lrt_jabodebek' ||
            kind === 'mrt' ||
            kind === 'krl' ||
            kind === 'whoosh'
          const isElevatedRail =
            kind === 'lrt' || kind === 'lrt_jabodebek' || kind === 'mrt'
          const factor = Math.max(
            0,
            Math.min(1, elevationFactor ?? (isElevatedRail ? 1 : 0)),
          )
          const effectiveElevationM = isRail ? lrtElevationM * factor : 0
          // Real-world viaduct elevation is never multiplied by visualScale so wheels stay on the deck.
          const baseZMerc = effectiveElevationM * oneMeter
          const bearingRad = bearing * DEG_TO_RAD
          const baseRgb = parseHexColor(color, colorCache)
          let r = baseRgb[0]
          let g = baseRgb[1]
          let b = baseRgb[2]
          if (lighting.neonGlow > 0.01) {
            const lifted = liftRgbForDark(baseRgb)
            const mix = lighting.neonGlow
            r += (lifted[0] - r) * mix
            g += (lifted[1] - g) * mix
            b += (lifted[2] - b) * mix
          }
          const pose = physics.stepVehicle(
            busId,
            lng,
            lat,
            kind,
            nowMs,
            reducedMotion,
            poseScratch,
          )
          const hasCars = cars !== undefined && cars.length > 0
          const isSelectedVehicle = hasSelection && busId === selectedId
          if (effectiveElevationM > 0.01) elevationState.anyRailElevated = true
          if (trail && trail.length >= 2) {
            const rearFactor =
              hasCars && cars[cars.length - 1].elevationFactor !== undefined
                ? Math.max(
                    0,
                    Math.min(1, cars[cars.length - 1].elevationFactor!),
                  )
                : factor
            const trailElevationM = isRail ? lrtElevationM * rearFactor : 0
            appendTrailRibbon(
              resources!,
              trail,
              originX,
              originY,
              trailElevationM,
              visualScale,
              r,
              g,
              b,
              isSelectedVehicle ? fadeOpacity : unselectedAlpha,
              lighting.neonGlow,
              trailScratch,
            )
          }

          if (isSelectedVehicle) {
            selectedScratch.visible = true
            selectedScratch.id = busId
            selectedScratch.kind = kind
            selectedScratch.mercX = mercX
            selectedScratch.mercY = mercY
            selectedScratch.scale = scale
            selectedScratch.bearingRad = bearingRad
            selectedScratch.r = r
            selectedScratch.g = g
            selectedScratch.b = b
            selectedScratch.color = color
            selectedScratch.textColor = textColor
            selectedScratch.label = label
            selectedScratch.ox = pose.ox
            selectedScratch.oy = pose.oy
            selectedScratch.oz = pose.oz
            selectedScratch.roofZ = pose.roofZ
            selectedScratch.baseZMerc = baseZMerc
            selectedScratch.elevationM = effectiveElevationM
            selectedScratch.pingProgress = pingProgress
            selectedScratch.articulated = hasCars
            if (hasCars) {
              for (const car of cars) {
                const carKind = roleToCarKind(car.role)
                const carMeter = meterInMercator(car.lat)
                const carScale = carMeter * visualScale
                const carFactor = Math.max(
                  0,
                  Math.min(1, car.elevationFactor ?? factor),
                )
                const carElevM = isRail ? lrtElevationM * carFactor : 0
                if (carElevM > 0.01) elevationState.anyRailElevated = true
                const carBaseZMerc = carElevM * carMeter
                let slot =
                  selectedCarCount < selectedCars.length
                    ? selectedCars[selectedCarCount]
                    : null
                if (!slot) {
                  slot = {
                    kind: carKind,
                    data: new Float32Array(BODY_INSTANCE_FLOATS),
                    mercX: 0,
                    mercY: 0,
                    scale: 0,
                    baseZMerc: 0,
                    bearingRad: 0,
                    carRole: 0,
                  }
                  selectedCars.push(slot)
                }
                slot.kind = carKind
                slot.mercX = mercatorXFromLng(car.lng)
                slot.mercY = mercatorYFromLat(car.lat)
                slot.scale = carScale
                slot.baseZMerc = carBaseZMerc
                slot.bearingRad = car.bearing * DEG_TO_RAD
                slot.carRole = roleToShaderCode(car.role)
                selectedCarCount += 1
              }
            }
            return
          }

          const offsetX = mercX - originX
          const offsetY = mercY - originY
          if (hasCars) {
            for (const car of cars) {
              const carKind = roleToCarKind(car.role)
              const carMesh = carMeshes[carKind]
              const carMeter = meterInMercator(car.lat)
              const carScale = carMeter * visualScale
              const carFactor = Math.max(
                0,
                Math.min(1, car.elevationFactor ?? factor),
              )
              const carElevM = isRail ? lrtElevationM * carFactor : 0
              if (carElevM > 0.01) elevationState.anyRailElevated = true
              const carBaseZMerc = carElevM * carMeter
              const carOffsetX = mercatorXFromLng(car.lng) - originX
              const carOffsetY = mercatorYFromLat(car.lat) - originY
              const carBearingRad = car.bearing * DEG_TO_RAD
              pushShadowInstance(
                shadowInstances,
                carOffsetX,
                carOffsetY,
                carBaseZMerc,
                carScale,
                carBearingRad,
                carMesh.width * 0.5,
                carMesh.length * 0.5,
                unselectedAlpha,
                r,
                g,
                b,
                0,
                0,
                roleToShaderCode(car.role),
              )
              pushBodyInstance(
                carMesh.instances,
                carOffsetX,
                carOffsetY,
                carBaseZMerc,
                carScale,
                carBearingRad,
                r,
                g,
                b,
                unselectedAlpha,
                0,
              )
            }
          } else {
            pushShadowInstance(
              shadowInstances,
              offsetX,
              offsetY,
              baseZMerc,
              scale,
              bearingRad,
              mesh.width * 0.5,
              mesh.length * 0.5,
              unselectedAlpha,
              r,
              g,
              b,
              0,
              hasSelection ? 0 : pingProgress,
              0,
            )
            pushBodyInstance(
              mesh.instances,
              offsetX,
              offsetY,
              baseZMerc,
              scale,
              bearingRad,
              r,
              g,
              b,
              unselectedAlpha,
              0,
            )
          }
          let fv =
            frameVehicleCount < frameVehicles.length
              ? frameVehicles[frameVehicleCount]
              : null
          if (!fv) {
            fv = {
              id: '',
              kind: 'bus',
              offsetX: 0,
              offsetY: 0,
              baseZMerc: 0,
              scale: 0,
              roofZ: 0,
              alpha: 0,
              selected: 0,
              color: '',
              textColor: '',
              label: '',
            }
            frameVehicles.push(fv)
          }
          fv.id = busId
          fv.kind = kind
          fv.offsetX = offsetX
          fv.offsetY = offsetY
          fv.baseZMerc = baseZMerc
          fv.scale = scale
          fv.roofZ = pose.roofZ
          fv.alpha = unselectedAlpha
          fv.selected = 0
          fv.color = color
          fv.textColor = textColor
          fv.label = label
          frameVehicleCount += 1

          let cb =
            collisionBodyCount < collisionBodies.length
              ? collisionBodies[collisionBodyCount]
              : null
          if (!cb) {
            cb = { id: '', anchorX: 0, anchorY: 0, roofZ: 0 }
            collisionBodies.push(cb)
          }
          cb.id = busId
          cb.anchorX = offsetX / scale
          cb.anchorY = offsetY / scale
          cb.roofZ = pose.roofZ + baseZMerc / scale
          collisionBodyCount += 1
        },
        visualScale,
      )

      if (selectedScratch.visible) {
        const offsetX = selectedScratch.mercX - originX
        const offsetY = selectedScratch.mercY - originY
        if (selectedScratch.articulated && selectedCarCount > 0) {
          for (let i = 0; i < selectedCarCount; i++) {
            const slot = selectedCars[i]
            const carMesh = carMeshes[slot.kind]
            const carOffsetX = slot.mercX - originX
            const carOffsetY = slot.mercY - originY
            pushShadowInstance(
              shadowInstances,
              carOffsetX,
              carOffsetY,
              slot.baseZMerc,
              slot.scale,
              slot.bearingRad,
              carMesh.width * 0.5,
              carMesh.length * 0.5,
              fadeOpacity,
              selectedScratch.r,
              selectedScratch.g,
              selectedScratch.b,
              1,
              0,
              slot.carRole,
            )
            slot.data[0] = carOffsetX
            slot.data[1] = carOffsetY
            slot.data[2] = slot.baseZMerc
            slot.data[3] = slot.scale
            slot.data[4] = slot.bearingRad
            slot.data[5] = selectedScratch.r
            slot.data[6] = selectedScratch.g
            slot.data[7] = selectedScratch.b
            slot.data[8] = fadeOpacity
            slot.data[9] = 1
          }
        } else {
          const mesh = meshes[selectedScratch.kind]
          pushShadowInstance(
            shadowInstances,
            offsetX,
            offsetY,
            selectedScratch.baseZMerc,
            selectedScratch.scale,
            selectedScratch.bearingRad,
            mesh.width * 0.5,
            mesh.length * 0.5,
            fadeOpacity,
            selectedScratch.r,
            selectedScratch.g,
            selectedScratch.b,
            1,
            selectedScratch.pingProgress,
            0,
          )
          selectedInstanceData[0] = offsetX
          selectedInstanceData[1] = offsetY
          selectedInstanceData[2] = selectedScratch.baseZMerc
          selectedInstanceData[3] = selectedScratch.scale
          selectedInstanceData[4] = selectedScratch.bearingRad
          selectedInstanceData[5] = selectedScratch.r
          selectedInstanceData[6] = selectedScratch.g
          selectedInstanceData[7] = selectedScratch.b
          selectedInstanceData[8] = fadeOpacity
          selectedInstanceData[9] = 1
        }
        let fv =
          frameVehicleCount < frameVehicles.length
            ? frameVehicles[frameVehicleCount]
            : null
        if (!fv) {
          fv = {
            id: '',
            kind: 'bus',
            offsetX: 0,
            offsetY: 0,
            baseZMerc: 0,
            scale: 0,
            roofZ: 0,
            alpha: 0,
            selected: 0,
            color: '',
            textColor: '',
            label: '',
          }
          frameVehicles.push(fv)
        }
        fv.id = selectedScratch.id
        fv.kind = selectedScratch.kind
        fv.offsetX = offsetX
        fv.offsetY = offsetY
        fv.baseZMerc = selectedScratch.baseZMerc
        fv.scale = selectedScratch.scale
        fv.roofZ = selectedScratch.roofZ
        fv.alpha = fadeOpacity
        fv.selected = 1
        fv.color = selectedScratch.color
        fv.textColor = selectedScratch.textColor
        fv.label = selectedScratch.label
        frameVehicleCount += 1

        let cb =
          collisionBodyCount < collisionBodies.length
            ? collisionBodies[collisionBodyCount]
            : null
        if (!cb) {
          cb = { id: '', anchorX: 0, anchorY: 0, roofZ: 0 }
          collisionBodies.push(cb)
        }
        cb.id = selectedScratch.id
        cb.anchorX = offsetX / selectedScratch.scale
        cb.anchorY = offsetY / selectedScratch.scale
        cb.roofZ =
          selectedScratch.roofZ +
          selectedScratch.baseZMerc / selectedScratch.scale
        collisionBodyCount += 1
      }

      physics.resolveCollisions(
        collisionBodies,
        collisionRadiusM,
        reducedMotion,
        collisionBodyCount,
      )
      for (let i = 0; i < frameVehicleCount; i++) {
        const v = frameVehicles[i]
        const pose = physics.getPose(v.id, v.kind, poseScratch)
        if (!pose) continue
        collectTetherAndBalloon(v, pose.ox, pose.oy, pose.oz, pose.squash)
      }

      physics.prune(nowMs)

      if (shadowInstances.count === 0) return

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
      if (resources.shadowShiftLoc) {
        gl.uniform2f(
          resources.shadowShiftLoc,
          lighting.shadowShift[0],
          lighting.shadowShift[1],
        )
      }
      if (resources.shadowAlphaLoc) {
        gl.uniform1f(resources.shadowAlphaLoc, lighting.shadowAlpha)
      }
      if (resources.shadowNeonGlowLoc) {
        gl.uniform1f(resources.shadowNeonGlowLoc, lighting.neonGlow)
      }
      gl.bindVertexArray(resources.shadowVao)
      uploadInstanceBuffer(gl, shadowInstances)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, shadowInstances.count)

      // Curved elevated motion trails drawn directly after shadows with depth writes off.
      if (resources.trailVertexCount > 0) {
        const usedTrailFloats = resources.trailVertexCount * TRAIL_VERTEX_FLOATS
        gl.useProgram(resources.trailProgram)
        if (resources.trailMatrixLoc) {
          gl.uniformMatrix4fv(resources.trailMatrixLoc, false, rteMatrix32)
        }
        if (resources.trailNeonGlowLoc) {
          gl.uniform1f(resources.trailNeonGlowLoc, lighting.neonGlow)
        }
        gl.bindVertexArray(resources.trailVao)
        gl.bindBuffer(gl.ARRAY_BUFFER, resources.trailBuffer)
        if (usedTrailFloats > resources.trailGpuCapacityFloats) {
          gl.bufferData(gl.ARRAY_BUFFER, resources.trailData, gl.DYNAMIC_DRAW)
          resources.trailGpuCapacityFloats = resources.trailData.length
        } else {
          gl.bufferSubData(
            gl.ARRAY_BUFFER,
            0,
            resources.trailData,
            0,
            usedTrailFloats,
          )
        }
        gl.drawArrays(gl.TRIANGLES, 0, resources.trailVertexCount)
      }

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
          lighting.sunDir[0],
          lighting.sunDir[1],
          lighting.sunDir[2],
        )
      }
      if (resources.bodySunColorLoc) {
        gl.uniform3f(
          resources.bodySunColorLoc,
          lighting.sunColor[0],
          lighting.sunColor[1],
          lighting.sunColor[2],
        )
      }
      if (resources.bodyHemiGroundLoc) {
        gl.uniform3f(
          resources.bodyHemiGroundLoc,
          lighting.hemiGround[0],
          lighting.hemiGround[1],
          lighting.hemiGround[2],
        )
      }
      if (resources.bodyHemiSkyLoc) {
        gl.uniform3f(
          resources.bodyHemiSkyLoc,
          lighting.hemiSky[0],
          lighting.hemiSky[1],
          lighting.hemiSky[2],
        )
      }
      if (resources.bodyGlassSkyLowLoc) {
        gl.uniform3f(
          resources.bodyGlassSkyLowLoc,
          lighting.glassSkyLow[0],
          lighting.glassSkyLow[1],
          lighting.glassSkyLow[2],
        )
      }
      if (resources.bodyGlassSkyHighLoc) {
        gl.uniform3f(
          resources.bodyGlassSkyHighLoc,
          lighting.glassSkyHigh[0],
          lighting.glassSkyHigh[1],
          lighting.glassSkyHigh[2],
        )
      }
      if (resources.bodyLightParamsLoc) {
        gl.uniform4f(
          resources.bodyLightParamsLoc,
          lighting.ambientWeight,
          lighting.diffuseWeight,
          lighting.specWeight,
          lighting.emissiveBoost,
        )
      }
      if (resources.bodyGlassSpecWeightLoc) {
        gl.uniform1f(resources.bodyGlassSpecWeightLoc, lighting.glassSpecWeight)
      }
      if (resources.bodyNeonGlowLoc) {
        gl.uniform1f(resources.bodyNeonGlowLoc, lighting.neonGlow)
      }

      const isFading = fadeOpacity < 0.999

      /** Uploads the selected vehicle single-mesh instance data into slot 0 of its mesh buffer. */
      const uploadSelectedSingle = () => {
        const mesh = meshes[selectedScratch.kind]
        gl.bindVertexArray(mesh.vao)
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.instances.buffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, selectedInstanceData)
        return mesh
      }

      /** Draws every selected articulated car using the currently bound color/depth/stencil masks. */
      const drawSelectedCars = () => {
        for (let i = 0; i < selectedCarCount; i++) {
          const slot = selectedCars[i]
          const carMesh = carMeshes[slot.kind]
          gl.bindVertexArray(carMesh.vao)
          gl.bindBuffer(gl.ARRAY_BUFFER, carMesh.instances.buffer)
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, slot.data)
          gl.drawElementsInstanced(
            gl.TRIANGLES,
            carMesh.indexCount,
            gl.UNSIGNED_SHORT,
            0,
            1,
          )
        }
      }

      /** Uploads all non-empty unselected vehicle and articulated LRT car instance buffers. */
      const uploadUnselectedBatches = (): boolean => {
        let any = false
        for (const kind of VEHICLE_KINDS) {
          const mesh = meshes[kind]
          if (mesh.instances.count === 0) continue
          uploadInstanceBuffer(gl, mesh.instances)
          any = true
        }
        for (const kind of LRT_CAR_KINDS) {
          const mesh = carMeshes[kind]
          if (mesh.instances.count === 0) continue
          uploadInstanceBuffer(gl, mesh.instances)
          any = true
        }
        return any
      }

      /** Draws all non-empty unselected vehicle and articulated LRT car batches. */
      const drawUnselectedBatches = () => {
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
        for (const kind of LRT_CAR_KINDS) {
          const mesh = carMeshes[kind]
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

      /** Restores slot 0 in any unselected buffer overwritten by drawing the selected vehicle. */
      const restoreOverwrittenUnselectedBuffers = () => {
        if (!selectedScratch.visible) return
        if (selectedScratch.articulated && selectedCarCount > 0) {
          for (const kind of LRT_CAR_KINDS) {
            const mesh = carMeshes[kind]
            if (mesh.instances.count === 0) continue
            uploadInstanceBuffer(gl, mesh.instances)
          }
        } else {
          const mesh = meshes[selectedScratch.kind]
          if (mesh.instances.count > 0) {
            uploadInstanceBuffer(gl, mesh.instances)
          }
        }
      }

      /** Draws unselected batches with separate ground and elevated LRT depth biases for X-ray passes. */
      const drawUnselectedXrayBatches = (
        depthBiasLoc: WebGLUniformLocation | null,
        groundBiasMerc: number,
        lrtBiasMerc: number,
      ) => {
        if (depthBiasLoc) gl.uniform1f(depthBiasLoc, groundBiasMerc)
        for (const kind of VEHICLE_KINDS) {
          if (
            kind === 'lrt' ||
            kind === 'lrt_jabodebek' ||
            kind === 'mrt' ||
            kind === 'krl' ||
            kind === 'whoosh'
          ) {
            continue
          }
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
        // At-grade KRL and Whoosh trains use ground depth bias, while LRT/MRT use elevated bias.
        for (const kind of ['krl', 'whoosh'] as const) {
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
        if (depthBiasLoc) gl.uniform1f(depthBiasLoc, lrtBiasMerc)
        for (const kind of ['lrt', 'lrt_jabodebek', 'mrt'] as const) {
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
        for (const kind of LRT_CAR_KINDS) {
          const mesh = carMeshes[kind]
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

      /** Runs one 8-tap screen-space outline ring with the X-ray shader bound. */
      const drawXrayRing = (
        offsetLoc: WebGLUniformLocation | null,
        borderPx: number,
        drawPass: () => void,
      ) => {
        for (const [dx, dy] of XRAY_OUTLINE_DIRS) {
          if (offsetLoc) {
            gl.uniform2f(offsetLoc, dx * borderPx, dy * borderPx)
          }
          drawPass()
        }
      }

      let hasUnselected = false
      let unselectedUploaded = false

      // Draw CS-style occluded silhouettes before normal body depth writes so only buildings trigger GREATER.
      if (occludedOutline && resources.hasStencil) {
        hasUnselected = uploadUnselectedBatches()
        unselectedUploaded = true
        if (selectedScratch.visible || hasUnselected) {
          const pitchRad = map.getPitch() * DEG_TO_RAD
          const centerOneMeter = meterInMercator(center.lat)
          const lrtInteriorBiasMerc = elevationState.anyRailElevated
            ? 0.6 * centerOneMeter
            : 0
          const lrtOutlineBiasMerc = (borderPx: number) =>
            elevationState.anyRailElevated
              ? Math.min(
                  14,
                  1.5 +
                    (borderPx * meterPerPx * 1.35) /
                      Math.max(0.2, Math.cos(pitchRad)),
                ) * centerOneMeter
              : 0

          gl.clearStencil(0)
          gl.stencilMask(0xff)
          gl.clear(gl.STENCIL_BUFFER_BIT)
          gl.enable(gl.STENCIL_TEST)
          gl.colorMask(true, true, true, true)
          gl.depthMask(false)
          gl.depthFunc(gl.GREATER)
          // EQUAL 0 with INCR guarantees each occluded pixel is shaded at most once across interiors and outline taps.
          gl.stencilFunc(gl.EQUAL, 0, 0xff)
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR)

          gl.useProgram(resources.xrayProgram)
          if (resources.xrayMatrixLoc) {
            gl.uniformMatrix4fv(resources.xrayMatrixLoc, false, rteMatrix32)
          }
          if (resources.xrayViewportLoc) {
            gl.uniform2f(resources.xrayViewportLoc, viewW, viewH)
          }
          if (resources.xrayCameraPosLoc) {
            gl.uniform3fv(resources.xrayCameraPosLoc, cameraPos32)
          }
          if (resources.xrayNeonGlowLoc) {
            gl.uniform1f(resources.xrayNeonGlowLoc, lighting.neonGlow)
          }

          if (selectedScratch.visible) {
            const selectedIsElevated = selectedScratch.elevationM > 0.01
            const drawSelectedXray =
              selectedScratch.articulated && selectedCarCount > 0
                ? drawSelectedCars
                : () => {
                    const mesh = meshes[selectedScratch.kind]
                    gl.drawElementsInstanced(
                      gl.TRIANGLES,
                      mesh.indexCount,
                      gl.UNSIGNED_SHORT,
                      0,
                      1,
                    )
                  }
            if (!(selectedScratch.articulated && selectedCarCount > 0)) {
              uploadSelectedSingle()
            }
            if (resources.xrayDepthBiasLoc) {
              gl.uniform1f(
                resources.xrayDepthBiasLoc,
                selectedIsElevated ? lrtInteriorBiasMerc : 0,
              )
            }
            if (resources.xrayOffsetLoc) {
              gl.uniform2f(resources.xrayOffsetLoc, 0, 0)
            }
            if (resources.xrayAlphaScaleLoc) {
              gl.uniform1f(resources.xrayAlphaScaleLoc, 0.16)
            }
            if (resources.xrayWhiteMixLoc) {
              gl.uniform1f(resources.xrayWhiteMixLoc, 0.1)
            }
            drawSelectedXray()
            if (resources.xrayDepthBiasLoc) {
              gl.uniform1f(
                resources.xrayDepthBiasLoc,
                selectedIsElevated
                  ? lrtOutlineBiasMerc(XRAY_SELECTED_BORDER_PX)
                  : 0,
              )
            }
            if (resources.xrayAlphaScaleLoc) {
              gl.uniform1f(resources.xrayAlphaScaleLoc, 0.95)
            }
            if (resources.xrayWhiteMixLoc) {
              gl.uniform1f(resources.xrayWhiteMixLoc, 0.14)
            }
            drawXrayRing(
              resources.xrayOffsetLoc,
              XRAY_SELECTED_BORDER_PX,
              drawSelectedXray,
            )
            restoreOverwrittenUnselectedBuffers()
          }

          if (hasUnselected) {
            const depthBiasLoc = resources.xrayDepthBiasLoc
            const unselectedOutlineBias = lrtOutlineBiasMerc(
              XRAY_UNSELECTED_BORDER_PX,
            )
            if (resources.xrayOffsetLoc) {
              gl.uniform2f(resources.xrayOffsetLoc, 0, 0)
            }
            if (resources.xrayAlphaScaleLoc) {
              gl.uniform1f(resources.xrayAlphaScaleLoc, 0.1)
            }
            if (resources.xrayWhiteMixLoc) {
              gl.uniform1f(resources.xrayWhiteMixLoc, 0.05)
            }
            drawUnselectedXrayBatches(depthBiasLoc, 0, lrtInteriorBiasMerc)
            if (resources.xrayAlphaScaleLoc) {
              gl.uniform1f(resources.xrayAlphaScaleLoc, 0.85)
            }
            if (resources.xrayWhiteMixLoc) {
              gl.uniform1f(resources.xrayWhiteMixLoc, 0.08)
            }
            drawXrayRing(
              resources.xrayOffsetLoc,
              XRAY_UNSELECTED_BORDER_PX,
              () => {
                drawUnselectedXrayBatches(
                  depthBiasLoc,
                  0,
                  unselectedOutlineBias,
                )
              },
            )
          }

          gl.disable(gl.STENCIL_TEST)
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)
          gl.useProgram(resources.bodyProgram)
        }
      }

      // Draw the selected vehicle first so its depth protects it from dimmed vehicles behind it.
      if (selectedScratch.visible) {
        if (selectedScratch.articulated && selectedCarCount > 0) {
          if (isFading) {
            // Depth prepass across all cars prevents X-ray blending between adjacent cars.
            gl.colorMask(false, false, false, false)
            gl.depthMask(true)
            gl.depthFunc(gl.LEQUAL)
            drawSelectedCars()
            gl.colorMask(true, true, true, true)
            gl.depthMask(false)
            gl.depthFunc(gl.EQUAL)
            drawSelectedCars()
          } else {
            gl.colorMask(true, true, true, true)
            gl.depthMask(true)
            gl.depthFunc(gl.LEQUAL)
            drawSelectedCars()
          }
        } else {
          const mesh = uploadSelectedSingle()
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
      }

      if (!unselectedUploaded) {
        hasUnselected = uploadUnselectedBatches()
      } else if (selectedScratch.visible) {
        restoreOverwrittenUnselectedBuffers()
      }

      if (hasUnselected) {
        if (!hasSelection && !isFading) {
          gl.colorMask(true, true, true, true)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          drawUnselectedBatches()
        } else {
          // Two-pass depth prepass keeps only the frontmost translucent surface per pixel.
          gl.colorMask(false, false, false, false)
          gl.depthMask(true)
          gl.depthFunc(gl.LEQUAL)
          drawUnselectedBatches()
          gl.colorMask(true, true, true, true)
          gl.depthMask(false)
          gl.depthFunc(gl.EQUAL)
          drawUnselectedBatches()
        }
      }

      // Curved tether strings drawn with depth testing so distant strings stay behind closer buses.
      if (
        resources.stringInstances.count > 0 ||
        resources.stringSelectedInstances.count > 0
      ) {
        gl.colorMask(true, true, true, true)
        gl.enable(gl.DEPTH_TEST)
        gl.depthMask(false)
        gl.depthFunc(gl.LEQUAL)
        gl.useProgram(resources.stringProgram)
        if (resources.stringMatrixLoc) {
          gl.uniformMatrix4fv(resources.stringMatrixLoc, false, rteMatrix32)
        }
        if (resources.stringViewportLoc) {
          gl.uniform2f(resources.stringViewportLoc, viewW, viewH)
        }
        if (resources.stringScaleLoc) {
          gl.uniform1f(resources.stringScaleLoc, stringScale)
        }
        if (resources.stringHaloLoc) {
          gl.uniform3f(
            resources.stringHaloLoc,
            lighting.stringHalo[0],
            lighting.stringHalo[1],
            lighting.stringHalo[2],
          )
        }
        if (resources.stringCoreLoc) {
          gl.uniform3f(
            resources.stringCoreLoc,
            lighting.stringCore[0],
            lighting.stringCore[1],
            lighting.stringCore[2],
          )
        }
        gl.bindVertexArray(resources.stringVao)

        if (resources.stringInstances.count > 0) {
          uploadInstanceBuffer(gl, resources.stringInstances)
          bindStringInstanceBuffer(gl, resources.stringInstances.buffer)
          gl.drawArraysInstanced(
            gl.TRIANGLES,
            0,
            resources.stringVertexCount,
            resources.stringInstances.count,
          )
        }
        if (resources.stringSelectedInstances.count > 0) {
          uploadInstanceBuffer(gl, resources.stringSelectedInstances)
          bindStringInstanceBuffer(gl, resources.stringSelectedInstances.buffer)
          gl.drawArraysInstanced(
            gl.TRIANGLES,
            0,
            resources.stringVertexCount,
            resources.stringSelectedInstances.count,
          )
        }
      }

      // Sort balloons back-to-front with the selected bus drawn last on top.
      if (balloonItemCount > 0) {
        balloonOrder.length = balloonItemCount
        for (let i = 0; i < balloonItemCount; i++) {
          balloonOrder[i] = balloonItems[i]
        }
        balloonOrder.sort((a, b) => {
          if (a.selected !== b.selected) return a.selected - b.selected
          return b.ndcZ - a.ndcZ
        })

        gl.disable(gl.DEPTH_TEST)
        gl.depthMask(false)
        gl.useProgram(resources.balloonProgram)
        if (resources.balloonViewportLoc) {
          gl.uniform2f(resources.balloonViewportLoc, viewW, viewH)
        }
        if (resources.balloonTexLoc) {
          gl.uniform1i(resources.balloonTexLoc, 0)
        }
        if (resources.balloonTintLoc) {
          gl.uniform3f(
            resources.balloonTintLoc,
            lighting.balloonTint[0],
            lighting.balloonTint[1],
            lighting.balloonTint[2],
          )
        }
        gl.activeTexture(gl.TEXTURE0)
        gl.bindVertexArray(resources.balloonVao)

        const darkBalloon = lighting.neonGlow >= 0.45
        for (let i = 0; i < balloonItemCount; i++) {
          const item = balloonOrder[i]
          const entry = getOrCreateBalloonTexture(
            resources,
            item.label,
            item.color,
            item.textColor,
            darkBalloon,
          )
          if (!entry) continue
          const sizeW = entry.widthCss * balloonScale * (1 + item.squash)
          const sizeH =
            entry.heightCss * balloonScale * (1 - item.squash * 0.72)
          const knotV = entry.knotYCss / entry.heightCss

          gl.bindTexture(gl.TEXTURE_2D, entry.tex)
          if (resources.balloonAnchorLoc) {
            gl.uniform2f(
              resources.balloonAnchorLoc,
              item.anchorNdcX,
              item.anchorNdcY,
            )
          }
          if (resources.balloonSizeLoc) {
            gl.uniform2f(resources.balloonSizeLoc, sizeW, sizeH)
          }
          if (resources.balloonKnotVLoc) {
            gl.uniform1f(resources.balloonKnotVLoc, knotV)
          }
          if (resources.balloonTiltLoc) {
            gl.uniform1f(resources.balloonTiltLoc, item.tilt)
          }
          if (resources.balloonAlphaLoc) {
            gl.uniform1f(resources.balloonAlphaLoc, item.alpha)
          }
          gl.drawArrays(gl.TRIANGLES, 0, 6)

          const by = (entry.bellyYCss - entry.knotYCss) * balloonScale
          const c = Math.cos(item.tilt)
          const s = Math.sin(item.tilt)
          let hit =
            screenBalloonCount < screenBalloons.length
              ? screenBalloons[screenBalloonCount]
              : null
          if (!hit) {
            hit = { id: '', cssX: 0, cssY: 0, rx: 0, ry: 0, tilt: 0 }
            screenBalloons.push(hit)
          }
          hit.id = item.id
          hit.cssX = item.anchorCssX - by * s
          hit.cssY = item.anchorCssY + by * c
          hit.rx = entry.bellyRxCss * balloonScale
          hit.ry = entry.bellyRyCss * balloonScale
          hit.tilt = item.tilt
          screenBalloonCount += 1
        }
      }

      restoreGlState(gl)

      // Keep physics swinging smoothly while 3D vehicles are visible and tab is active.
      const isHidden = typeof document !== 'undefined' && document.hidden
      if (!reducedMotion && frameVehicleCount > 0 && !isHidden) {
        map.triggerRepaint()
      }
    },
  }

  return {
    layer,
    setSelected,
    setDimOpacity,
    setLighting,
    repaint,
    hitTestBalloon,
  }
}
