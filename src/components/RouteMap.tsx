import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type {
  ExpressionSpecification,
  GeoJSONFeatureDiff,
  GeoJSONSource,
  Map as MlMap,
  Marker,
} from 'maplibre-gl'
import type { Feature, FeatureCollection, Point } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
// maplibre resolves its worker next to its own module, which breaks once Vite
// pre-bundles it; let Vite bundle the worker and hand maplibre the URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import {
  API,
  LRT_OPERATORS,
  MRT_OPERATORS,
  RAIL_OPERATORS,
  splitServiceTypes,
} from '#/api'
import {
  DAY_MINUTES,
  DEFAULT_MAP_MODE,
  ZOOM_3D_START,
  applyMapTimePalette,
  applyRouteAndBusGlow,
  busBadgeIconExpr,
  busHeadingIconExpr,
  contrastTextForHex,
  evaluateMapTimePalette,
  getDeviceMinutes,
  getSavedMapMode,
  getTimePhase,
  liftColorForDark,
  resolveEffectiveMinutes,
  resolveRouteBadgeColors,
  saveMapMode,
} from '#/mapTime'
import type { MapMode } from '#/mapTime'
import { applyDocumentTheme, isChristmasSeason } from '#/season'
import { BusInfo } from './BusInfo'
import type { FollowCameraMode } from './BusInfo'
import { LrtTrainInfo } from './LrtTrainInfo'
import { attachCrispPopup } from './mapPopup'
import {
  LRT_VIADUCT_DECK_BASE_M,
  LRT_VIADUCT_ZOOM_FULL,
  LRT_VIADUCT_ZOOM_START,
  VEHICLE_3D_ZOOM,
  createBus3DLayer,
} from './Bus3DLayer'
import type { Bus3DLayerHandle } from './Bus3DLayer'
import {
  ETA_REFRESH_MS,
  LRT_ARROW_ZOOM,
  LRT_LABEL_FADE,
  LRT_STATION_LABEL_ZOOM,
  TRAIL_3D_BASE_LENGTH_M,
  TRAIL_3D_POINTS,
  applyLrtLayerPalette,
  buildTrackMetricMap,
  buildTrailsGeoJSON,
  buildViaductGeoJSON,
  hexColor,
  inferRailMode,
  lrtBadgeMetrics,
  lrtRoutesToGeoJSON,
  lrtStopsToGeoJSON,
  renderStationEta,
  resolveTrainTrack,
  sampleArticulatedCars,
  sampleRearTrail,
  stationCard,
  trainFeature,
  trainsToGeoJSON,
} from './lrtLayer'
import type {
  LrtOperator,
  LrtRoute,
  LrtStop,
  LrtTrain,
  RailMode,
  StopEtaResponse,
  TrackMetric,
  TrainFeature,
} from './lrtLayer'
import type { SkyboxLayerHandle } from './SkyboxLayer'
import { CompassControl } from './CompassControl'
import { FullscreenControl } from './FullscreenControl'
import { AttributionLinks, MapAttribution } from './MapAttribution'
import { MapSearch } from './MapSearch'
import type { SearchRouteItem, SearchStopItem } from './MapSearch'
import { MapModeControl } from './MapTimeControls'
import { classifyVehicle } from './vehicleMeshes'
import type { VehicleKind } from './vehicleMeshes'
import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SidebarResizeHandle,
  SidebarToggleButton,
  clampSidebarWidth,
  loadSidebarPrefs,
  maxSidebarWidth,
  saveSidebarPrefs,
} from './SidebarControls'

const LazyDiscussionEmbed = lazy(() =>
  import('disqus-react').then((m) => ({ default: m.DiscussionEmbed })),
)
const LazyChristmasSnow = lazy(() =>
  import('./ChristmasSnow').then((m) => ({ default: m.ChristmasSnow })),
)
const LazyDevTimeSlider = import.meta.env.DEV
  ? lazy(() =>
      import('./MapTimeControls').then((m) => ({ default: m.DevTimeSlider })),
    )
  : null

type RouteStop = {
  stop_id: string | null
  name: string
  lat: number
  lon: number
  type: string
}
type Route = {
  route_code: string
  route_name: string
  route_color: string
  route_text_color: string
  directions: Array<{
    trip_id: string | null
    headsign: string | null
    path: Array<[number, number]>
    stops?: Array<RouteStop>
  }>
}
type RouteLike = {
  route_code: string
  route_name: string
  route_color: string
  route_text_color: string
  directions: Array<{
    trip_id: string | null
    headsign: string | null
    path: Array<[number, number]>
    stops?: Array<RouteStop>
  }>
}
type IndexedDirection = {
  trip_id: string | null
  headsign: string | null
  path: Array<[number, number]>
  lonLatPath: Array<Vec>
  stops?: Array<RouteStop>
}
type RouteIndex = Map<string, Array<IndexedDirection>>
type SelectedVehicle =
  { kind: 'bus'; id: string } | { kind: 'train'; id: string; mode: RailMode }
type VehiclePickerItem = {
  kind: 'bus' | 'train'
  mode?: RailMode
  no: string
  code: string
  headsign: string
  color: string
  textColor: string
}
type RouteType = { type: string; routes: number }
type Stop = {
  stop_id: string
  name: string
  lat: number
  lon: number
  type: string
  routes: Array<string>
}
type Bus = {
  bus_body_no: string
  route_code: string
  trip_id: string | null
  trip_headsign: string
  route_color: string
  route_text_color: string
  type: string
  latitude: number
  longitude: number
  bearing: number
  next_stop_name: string
}

// Heading arrows fade in between these zooms. Measured on 3,564 live buses
// within 20 km (bus stacks at pools and haltes merged): at zoom 14 nearby
// buses sit ~22 px apart, so the 20 px circles stop overlapping, and at 14.5
// they're ~31 px apart, enough room for an arrow between two buses. Further
// out the arrows would only pile up on top of each other.
const ARROW_ZOOM = [14, 14.5]
// Same measurement: at 13 buses are ~11 px apart, so full circles would pile
// up. Below LABEL_ZOOM[0] buses are small dots; they grow to full circles by
// LABEL_ZOOM[1], where the circles separate, and the route code fades in over
// the last half zoom level.
const LABEL_ZOOM = [13, 14]
// Single Positron basemap tinted dynamically by time of day.
const LIGHT_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'
// Zoom level used when following a selected bus in 3D mode.
const FOLLOW_BUS_ZOOM = 17.6
// Throttle interval (ms) for 2D GeoJSON hit-target updates while 3D models are opaque.
const GEOJSON_3D_THROTTLE_MS = 160
// Throttle interval (ms) for 2D train trail GeoJSON rebuilds during animation.
const TRAIN_TRAILS_THROTTLE_MS = 90
// Padding in degrees around the viewport for culling 2D GeoJSON updates.
const VIEWPORT_PAD_DEG = 0.005
const PICKED_ROUTE_OPACITY = 0.85
// While a bus is selected, everything except it and its route ahead fades to
// these. Follow mode keeps other vehicles clearer for surrounding context.
const DIM_BUS_OPACITY = 0.15
const DIM_BUS_3D_OPACITY = 0.25
const FOLLOW_DIM_BUS_OPACITY = 0.45
const FOLLOW_DIM_BUS_3D_OPACITY = 0.6
// Bus stops show up from this zoom; there are thousands of them. BRT haltes
// are few, so they show at every zoom.
const BUS_STOP_ZOOM = 14
// Stop names appear from this zoom; BRT halte names from HALTE_LABEL_ZOOM.
const STOP_LABEL_ZOOM = 15
const HALTE_LABEL_ZOOM = 13
// Max zoom and thresholds for automatic zoom-driven 3D pitch and buildings.
const MAX_ZOOM = 19
const MAX_PITCH = 85
// Worker checks minzoom against each tile's overscaledZ, while opacity/height stay 0 below ZOOM_3D_START.
const ZOOM_3D_MIN_LAYER = 13
const ZOOM_3D_EXTRUDE_FULL = 17.3
const ZOOM_3D_FULL = 18.5
const MAX_3D_PITCH = 55
// Keep distant pitched tiles detailed enough to retain building geometry toward the horizon.
const TILE_LOD_MAX_ZOOM_LEVELS = 5
const TILE_LOD_COUNT_RATIO = 5
// Low behind-the-bus third-person camera settings while following with heading on.
const CHASE_BUS_ZOOM = 18.5
const CHASE_PITCH = 72
const CHASE_PITCH_FULL_ZOOM = 18.0
const ZERO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 }
// The user's dot and accuracy circle, Google Maps blue.
const USER_COLOR = '#1a73e8'
// Metres per pixel at zoom 0 on the equator, for maplibre's 512 px tiles.
const M_PER_PX_Z0 = 78271.517
// The route code fades in over the last half zoom level before LABEL_ZOOM[1].
const LABEL_FADE = [LABEL_ZOOM[1] - 0.5, LABEL_ZOOM[1]]
// How long the glow around a bus lasts after it reports a new GPS position.
const PING_MS = 1200
// How buses glide between reports, after the bus layer of transit.oyenza.com.
// A glide lasts one report interval of that bus (averaged, held between the
// min and max), so it arrives about when the next report does. Until a bus has
// an interval, it uses GLIDE_MS.
const GLIDE_MS = 3000
const GLIDE_MIN_MS = 1000
const GLIDE_MAX_MS = 5000
// Report gaps outside this range (ms) don't count towards the interval.
const GAP_RANGE = [400, 20000]
// A move farther than JUMP_M, or farther than 250 m at over JUMP_SPEED m/s,
// jumps instead of gliding: a new route snap or a bus back in the feed.
const JUMP_M = 1500
const JUMP_SPEED = 35
// A bus within SNAP_M of its route line glides along the line, so it takes
// the bends instead of cutting across them.
const SNAP_M = 40
// The heading arrow turns towards where the bus is going with this time
// constant (ms), so it swings round instead of snapping.
const TURN_MS = 150
// Time constant (ms) for smoothing camera bearing rotation while following.
const CAMERA_TURN_MS = 300
// Degree tolerance for stopping the animation loop once camera heading aligns.
const FOLLOW_HEADING_STOP_EPS = 0.2
// Opacity of the glow when it starts; it fades to 0 from there.
const PING_OPACITY = 1
// Outer share of the glow's radius that fades out; inside it the colour is solid.
const PING_BLUR = 0.6
// Sort key high enough to keep the selected bus drawn above every other bus.
const SELECTED_SORT_KEY = 2_000_000
// Speech bubble for the discussion tab and button.
const CHAT_ICON = 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z'
// Mobile bottom sheet drag-to-minimize thresholds (px and px/ms).
const SHEET_DRAG_DEADZONE = 6
const SHEET_DISMISS_MAX = 120
const SHEET_DISMISS_RATIO = 0.3
const SHEET_FLICK_MIN_Y = 24
const SHEET_FLICK_VELOCITY = 0.5
const SHEET_VELOCITY_STALE_MS = 100
// Suppress synthetic clicks that fire shortly after dragging the map.
const DRAG_CLICK_SUPPRESS_MS = 400
// LRT gliding reacts faster because backend estimates tick every second.
const LRT_GLIDE_MS = 1200
const LRT_GLIDE_MIN_MS = 600
const LRT_GLIDE_MAX_MS = 3000
const LRT_SNAP_M = 60
const LRT_JUMP_SPEED = 45

/** Formats a SelectedVehicle as its namespaced Bus3DLayer identifier. */
function selected3DId(v: SelectedVehicle | null): string | null {
  return v ? `${v.kind}:${v.id}` : null
}

/** Parses a namespaced Bus3DLayer identifier back into its vehicle kind and id. */
function parse3DId(raw: string): { kind: 'bus' | 'train'; id: string } | null {
  const sep = raw.indexOf(':')
  if (sep <= 0) return null
  const kind = raw.slice(0, sep)
  const id = raw.slice(sep + 1)
  if (!id) return null
  if (kind === 'bus' || kind === 'train') return { kind, id }
  return null
}

/** Shortest signed angle delta from `from` to `to` in degrees, in [-180, 180). */
function shortestAngleDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180
}

/**
 * Target camera pitch in degrees for `zoom`, easing from 0 at ZOOM_3D_START
 * to MAX_3D_PITCH at ZOOM_3D_FULL with a smoothstep curve.
 */
function autoPitchForZoom(zoom: number): number {
  if (zoom <= ZOOM_3D_START) return 0
  if (zoom >= ZOOM_3D_FULL) return MAX_3D_PITCH
  const t = (zoom - ZOOM_3D_START) / (ZOOM_3D_FULL - ZOOM_3D_START)
  return MAX_3D_PITCH * t * t * (3 - 2 * t)
}

/**
 * Target pitch in degrees for the third-person chase camera, tapering down
 * smoothly to flat 2D if the user zooms far out while following a bus.
 */
function chasePitchForZoom(zoom: number): number {
  if (zoom <= ZOOM_3D_START) return 0
  if (zoom >= CHASE_PITCH_FULL_ZOOM) return CHASE_PITCH
  const t = (zoom - ZOOM_3D_START) / (CHASE_PITCH_FULL_ZOOM - ZOOM_3D_START)
  return CHASE_PITCH * t * t * (3 - 2 * t)
}

/**
 * Computes camera padding while following a bus. Chase mode biases the bus to
 * the lower third so more of the route ahead stays visible.
 */
function followPadding(m: MlMap, mode: FollowCameraMode, sheetExpanded = true) {
  const canvas = m.getCanvas()
  const canvasW = Math.max(1, canvas.clientWidth)
  const canvasH = Math.max(1, canvas.clientHeight)
  const desktop = matchMedia('(min-width: 768px)').matches
  const chase = mode === 'chase'
  if (desktop) {
    return {
      top: chase
        ? Math.round(Math.max(60, Math.min(canvasH * 0.44, canvasH - 220)))
        : 60,
      right: 60,
      bottom: 60,
      left: Math.min(380, Math.round(canvasW * 0.42)),
    }
  }
  if (!sheetExpanded) {
    const bottom = Math.min(Math.round(canvasH * 0.28), 196)
    return {
      top: chase
        ? Math.round(
            Math.max(80, Math.min(canvasH * 0.36, canvasH - bottom - 160)),
          )
        : 80,
      right: 24,
      bottom,
      left: 24,
    }
  }
  const bottom = Math.round(canvasH * 0.45 + 32)
  return {
    top: chase
      ? Math.round(
          Math.max(80, Math.min(canvasH * 0.3, canvasH - bottom - 140)),
        )
      : 80,
    right: 40,
    bottom,
    left: 40,
  }
}

/**
 * Whether a downward drag of `offset` px on a sheet of `height` px at
 * release `velocity` (px/ms) should minimize the sheet.
 */
function shouldDismissSheet(offset: number, height: number, velocity: number) {
  return (
    offset > Math.min(SHEET_DISMISS_MAX, height * SHEET_DISMISS_RATIO) ||
    (offset > SHEET_FLICK_MIN_Y && velocity > SHEET_FLICK_VELOCITY)
  )
}

/**
 * Paint for the 2D ping glows at time `now` (performance.now()): each glow grows
 * out of its bus, fades over PING_MS, and fades out across VEHICLE_3D_ZOOM so
 * Bus3DLayer renders the 3D ground ring cleanly instead.
 */
function pingPaint(now: number) {
  const p: ExpressionSpecification = [
    'min',
    1,
    ['/', ['-', now, ['get', 't0']], PING_MS],
  ]
  return {
    radius: [
      'interpolate',
      ['linear'],
      ['zoom'],
      10,
      ['+', 2.5, ['*', p, 8]],
      LABEL_ZOOM[1],
      ['+', ['get', 'radius'], ['*', p, 16]],
    ] as ExpressionSpecification,
    opacity: [
      'interpolate',
      ['linear'],
      ['zoom'],
      VEHICLE_3D_ZOOM[0],
      ['*', PING_OPACITY, ['-', 1, p]],
      VEHICLE_3D_ZOOM[1],
      0,
    ] as ExpressionSpecification,
  }
}

/** Zoom-responsive line width expression for Transjakarta route corridors. */
function routeWidthExpression(extra = 0): ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    10,
    1.8 + extra,
    13,
    3 + extra,
    16,
    4.5 + extra,
    18.5,
    7 + extra,
  ]
}

/** Zoom-responsive line width expression for the focused route ahead of a bus. */
function focusWidthExpression(extra = 0): ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    10,
    3 + extra,
    13,
    5 + extra,
    16,
    6.5 + extra,
    18.5,
    9.5 + extra,
  ]
}

type Vec = [number, number]
/**
 * A bus moving along `path` ([lon, lat], from where it was drawn to its new
 * position) over `ms` from `t0`. `len` is the distance in metres from the
 * start to each point, `k` the cos(latitude) that scales longitude to metres,
 * `iv` the bus's averaged report interval, `h` the heading drawn and `moved`
 * whether it has ever glided.
 */
type Glide = {
  path: Array<Vec>
  len: Array<number>
  k: number
  t0: number
  ms: number
  iv: number
  h: number
  moved: boolean
}

const M_PER_DEG = 111320

/** Distance in metres between two [lon, lat] points `k` = cos(latitude) apart. */
function metres(a: Vec, b: Vec, k: number) {
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * M_PER_DEG
}

/**
 * The point of `line` ([lon, lat]) nearest to `p`: the segment it's on, how
 * far along the line that is and how far `p` is off it, in metres.
 */
function project(line: Array<Vec>, p: Vec, k: number) {
  let bestI = 0
  let bestAlong = 0
  let bestOff = Infinity
  let run = 0
  const px = p[0] * k
  const py = p[1]
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]
    const b = line[i + 1]
    const ax = a[0] * k
    const ay = a[1]
    const dx = b[0] * k - ax
    const dy = b[1] - ay
    const l2 = dx * dx + dy * dy
    const u = l2
      ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2))
      : 0
    const off = Math.hypot(px - ax - u * dx, py - ay - u * dy)
    const seg = Math.sqrt(l2)
    if (off < bestOff) {
      bestI = i
      bestAlong = run + u * seg
      bestOff = off
    }
    run += seg
  }
  return {
    i: bestI,
    along: bestAlong * M_PER_DEG,
    off: bestOff * M_PER_DEG,
  }
}

/**
 * The way from `at` to `to`: along the route `line` when both sit on it and
 * `to` is a believable distance ahead, otherwise straight.
 */
function glidePath(
  at: Vec,
  to: Vec,
  line: Array<Vec> | null,
  k: number,
  snapM = SNAP_M,
  slackM = 120,
) {
  if (line && line.length > 1) {
    const a = project(line, at, k)
    const b = project(line, to, k)
    const ahead = b.along - a.along
    if (
      a.off < snapM &&
      b.off < snapM &&
      ahead >= -10 &&
      ahead <= 3 * metres(at, to, k) + slackM
    )
      return [at, ...line.slice(a.i + 1, b.i + 1), to]
  }
  return [at, to]
}

/**
 * Where a glide is at time `t` (performance.now()) and its heading there in
 * degrees, null once it has arrived. It moves at a steady pace: easing each
 * stretch would make the bus slow to a stop at every report and then rush.
 */
function glideAt(g: Glide, t: number): { at: Vec; heading: number | null } {
  const { path, len, k } = g
  const total = len[len.length - 1]
  const p = g.ms ? Math.min(1, Math.max(0, (t - g.t0) / g.ms)) : 1
  if (p >= 1 || total < 1.5) return { at: path[path.length - 1], heading: null }
  const d = p * total
  let i = 1
  while (i < len.length - 1 && len[i] < d) i++
  const [a, b] = [path[i - 1], path[i]]
  const u = len[i] > len[i - 1] ? (d - len[i - 1]) / (len[i] - len[i - 1]) : 1
  const heading = (Math.atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180) / Math.PI
  return {
    at: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u],
    heading: (heading + 360) % 360,
  }
}

/** A glide along `path`, with the distances `glideAt` walks. */
function makeGlide(
  path: Array<Vec>,
  k: number,
  rest: Omit<Glide, 'path' | 'len' | 'k'>,
): Glide {
  const len = [0]
  for (let i = 1; i < path.length; i++)
    len.push(len[i - 1] + metres(path[i - 1], path[i], k))
  return { path, len, k, ...rest }
}

/** Opacity fading in over `[inFrom, inTo]` and back out over `[outFrom, outTo]`. */
function fadeInOut(
  [inFrom, inTo]: Array<number>,
  [outFrom, outTo]: Array<number>,
  full: number | ExpressionSpecification = 1,
): ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    inFrom,
    0,
    inTo,
    full,
    outFrom,
    full,
    outTo,
    0,
  ]
}

/**
 * Deterministic z-order key in [0, 1_000_000) from a bus body number so
 * nearby buses keep a fixed stacking order across position updates.
 */
function busSortKey(no: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < no.length; i++) {
    h ^= no.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) % 1_000_000
}

/** Text size and circle radius (px) that fit `label` inside a bus badge. */
function badgeMetrics(label: string) {
  const textSize = label.length <= 3 ? 11 : 9
  const radius = Math.max(10, label.length * textSize * 0.3 + 4)
  return { textSize, radius }
}

/**
 * Label, text size and circle radius (px) for a bus marker, so the label fits
 * inside the circle. Every Mikrotrans code starts with "JAK.", so the marker
 * drops it (JAK.43B shows as 43B); the full code stays in the popup. Bold
 * text is about 0.6em wide per character.
 */
function markerSize(code: string) {
  const label = code.replace(/^JAK\./, '')
  return { label, ...badgeMetrics(label) }
}

type BusProperties = {
  code: string
  headsign: string
  no: string
  next: string
  color: string
  darkColor: string
  textColor: string
  darkTextColor: string
  bearing: number
  sortKey: number
  label: string
  textSize: number
  radius: number
  kind: VehicleKind
}

type BusFeature = Feature<Point, BusProperties>

/** Builds a GeoJSON point feature for one bus. */
function busFeature(b: Bus): BusFeature {
  const color = `#${b.route_color || '555555'}`
  const darkColor = liftColorForDark(color)
  return {
    type: 'Feature',
    properties: {
      code: b.route_code,
      headsign: b.trip_headsign,
      no: b.bus_body_no,
      next: b.next_stop_name,
      color,
      darkColor,
      textColor: `#${b.route_text_color || 'ffffff'}`,
      darkTextColor: contrastTextForHex(darkColor),
      bearing: Number.isFinite(b.bearing) ? b.bearing : 0,
      sortKey: busSortKey(b.bus_body_no),
      ...markerSize(b.route_code),
      kind: classifyVehicle(b.type, b.route_code),
    },
    geometry: {
      type: 'Point',
      coordinates: [b.longitude, b.latitude],
    },
  }
}

/** One point per bus, with what the bus layers and the popup read. */
function busesToGeoJSON(
  buses: Array<Bus>,
): FeatureCollection<Point, BusProperties> {
  return {
    type: 'FeatureCollection',
    features: buses.map(busFeature),
  }
}

/** Returns true when two per-route bus count maps hold identical entries. */
function sameCounts(a: Map<string, number>, b: Map<string, number>) {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (b.get(k) !== v) return false
  return true
}

/** One line per route direction, with the API's [lat, lon] flipped to [lon, lat]. */
function toGeoJSON(routes: Array<Route>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: routes.flatMap((r) => {
      const color = `#${r.route_color || '555555'}`
      const darkColor = liftColorForDark(color)
      return r.directions.map((d) => ({
        type: 'Feature' as const,
        properties: {
          code: r.route_code,
          name: r.route_name,
          color,
          darkColor,
          mode: 'tj',
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: d.path.map(([lat, lon]) => [lon, lat]),
        },
      }))
    }),
  }
}

/** One point per stop; `halte` marks the BRT haltes, the rest are bus stops. */
function stopsToGeoJSON(stops: Array<Stop>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: stops.map((s) => ({
      type: 'Feature' as const,
      properties: {
        name: s.name,
        routes: s.routes.join(','),
        halte: s.type === 'halte',
      },
      geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
    })),
  }
}

/** Popup content with a bold title over one line of text. */
function textCard(title: string, body: string) {
  const el = document.createElement('div')
  el.innerHTML = '<strong></strong><span></span>'
  el.querySelector('strong')!.textContent = title
  el.querySelector('span')!.textContent = body
  return el
}

/** Normalizes a stop name for case-insensitive matching against bus feeds. */
function normalizeStopName(name: string | null | undefined): string {
  return (name ?? '').trim().toLowerCase()
}

/**
 * Popup content for a stop: what kind it is, how many routes stop there, active
 * buses heading to it, and clickable chips that filter each route. Built with
 * textContent so API values never become markup.
 */
function stopCard(
  name: string,
  halte: boolean,
  codes: Array<string>,
  routes: Array<Route>,
  incomingBuses: number,
  dark: boolean,
  onPickRoute: (code: string) => void,
) {
  const el = document.createElement('div')
  const kind = document.createElement('small')
  kind.className = 'stop-kind'
  kind.textContent = `${halte ? 'Halte BRT' : 'Halte bus'} · ${codes.length} rute`
  const title = document.createElement('strong')
  title.textContent = name
  el.append(kind, title)
  if (incomingBuses > 0) {
    const meta = document.createElement('span')
    meta.className = 'stop-meta'
    meta.textContent = `${incomingBuses} bus sedang menuju halte ini`
    el.append(meta)
  }
  const chips = document.createElement('ul')
  chips.className = 'stop-routes'
  chips.setAttribute('aria-label', 'Rute yang berhenti di sini')
  // Natural order, so 2 comes before 10 and 1A sits next to 1.
  const sorted = [...codes].sort((a, b) =>
    a.localeCompare(b, 'id', { numeric: true }),
  )
  for (const code of sorted) {
    const r = routes.find((x) => x.route_code === code)
    const item = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'stop-route-chip'
    btn.textContent = code
    btn.setAttribute(
      'aria-label',
      `Tampilkan rute ${code}${r ? `, ${r.route_name}` : ''}`,
    )
    if (r) btn.title = r.route_name
    const badge = resolveRouteBadgeColors(
      r?.route_color,
      r?.route_text_color,
      dark,
      '555555',
    )
    btn.style.background = badge.background
    btn.style.color = badge.color
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onPickRoute(code)
    })
    item.append(btn)
    chips.append(item)
  }
  el.append(chips)
  return el
}

/**
 * Popup content listing stacked buses and/or LRT trains at one tap point so
 * the rider can pick which vehicle to inspect. Built with textContent so API
 * values never become markup.
 */
function vehiclePickerCard(
  items: Array<VehiclePickerItem>,
  onPick: (item: VehiclePickerItem) => void,
) {
  const el = document.createElement('div')
  const count = document.createElement('small')
  count.className = 'stop-kind'
  const allBuses = items.every((i) => i.kind === 'bus')
  const allTrains = items.every((i) => i.kind === 'train')
  count.textContent = allBuses
    ? `${items.length} bus di sini`
    : allTrains
      ? `${items.length} kereta di sini`
      : `${items.length} kendaraan di sini`
  const list = document.createElement('div')
  list.className = 'bus-picker'
  for (const item of items) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'bus-picker-item'
    const code = document.createElement('span')
    code.className = 'bus-picker-code'
    code.textContent = item.code
    code.style.background = item.color
    code.style.color = item.textColor
    const headsign = document.createElement('span')
    headsign.className = 'bus-picker-headsign'
    headsign.textContent = item.headsign || item.no
    const no = document.createElement('span')
    no.className = 'bus-picker-no'
    no.textContent = item.no
    btn.append(code, headsign, no)
    btn.addEventListener('click', (e) => {
      // Detaching the popup before bubble would make detail cards see a target outside .maplibregl-map.
      e.stopPropagation()
      onPick(item)
    })
    list.append(btn)
  }
  el.append(count, list)
  return el
}

const KM_PER_DEG = 111.32

type FocusTrip = {
  tail: Array<[number, number]>
  upcomingStops: Array<RouteStop>
  nextStop: RouteStop | null
}

/** Indexes route directions by route code with pre-flipped [lon, lat] paths. */
function buildRouteIndex(routes: Array<RouteLike>): RouteIndex {
  const index: RouteIndex = new Map()
  for (const r of routes) {
    if (index.has(r.route_code)) continue
    index.set(
      r.route_code,
      r.directions.map((d) => ({
        trip_id: d.trip_id,
        headsign: d.headsign,
        path: d.path,
        lonLatPath: d.path.map(([lat, lon]): Vec => [lon, lat]),
        stops: d.stops,
      })),
    )
  }
  return index
}

/**
 * Returns the remaining route polyline tail, upcoming stops, and matched next
 * stop for the selected bus or train so the map keeps its corridor stops clear.
 */
function focusTrip(
  vehicle: {
    route_code: string
    trip_id: string | null
    trip_headsign: string
    latitude: number
    longitude: number
    bearing: number
    next_stop_name: string
  },
  routeIndex: RouteIndex,
): FocusTrip {
  const dir = vehicleDirection(vehicle, routeIndex)
  if (!dir) return { tail: [], upcomingStops: [], nextStop: null }
  const dirStops = dir.stops ?? []
  const nextName = normalizeStopName(vehicle.next_stop_name)
  const nextStopIdx = nextName
    ? dirStops.findIndex((s) => normalizeStopName(s.name) === nextName)
    : -1
  const nextStop = nextStopIdx >= 0 ? dirStops[nextStopIdx] : null
  const upcomingStops =
    nextStopIdx >= 0 ? dirStops.slice(nextStopIdx) : dirStops
  const stopAnchorIndex = nextStop
    ? nearestPoint(dir.path, {
        latitude: nextStop.lat,
        longitude: nextStop.lon,
      }).i
    : -1
  const bearing = Number.isFinite(vehicle.bearing) ? vehicle.bearing : undefined
  const { i } = nearestPoint(dir.path, vehicle, bearing, stopAnchorIndex)
  const tail = dir.lonLatPath.slice(i + 1)
  return { tail, upcomingStops, nextStop }
}

/** Converts upcoming route stops into GeoJSON point features. */
function focusStopsToGeoJSON(
  stops: Array<RouteStop>,
  color: string,
  darkColor: string,
  excludeName: string,
): FeatureCollection {
  const skip = normalizeStopName(excludeName)
  return {
    type: 'FeatureCollection',
    features: stops
      .filter((s) => !skip || normalizeStopName(s.name) !== skip)
      .map((s) => ({
        type: 'Feature' as const,
        properties: {
          name: s.name,
          color,
          darkColor,
          halte: s.type === 'halte',
        },
        geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
      })),
  }
}

/** Converts the selected bus's next stop into a single-point GeoJSON collection. */
function nextStopToGeoJSON(
  stop: RouteStop | null,
  color: string,
  darkColor: string,
): FeatureCollection {
  if (!stop) return { type: 'FeatureCollection', features: [] }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature' as const,
        properties: { name: stop.name, color, darkColor },
        geometry: { type: 'Point' as const, coordinates: [stop.lon, stop.lat] },
      },
    ],
  }
}

/**
 * The index of the point of `path` ([lat, lon]) nearest to `pos`, preferring
 * segments aligned with `bearing` and close before `stopAnchorIndex` so loops
 * do not snap onto the return pass.
 */
function nearestPoint(
  path: Array<[number, number]>,
  pos: { latitude: number; longitude: number },
  bearing?: number,
  stopAnchorIndex = -1,
) {
  const cos = Math.cos((pos.latitude * Math.PI) / 180)
  const hasBearing = typeof bearing === 'number' && Number.isFinite(bearing)
  const bx = hasBearing ? Math.sin((bearing * Math.PI) / 180) : 0
  const by = hasBearing ? Math.cos((bearing * Math.PI) / 180) : 0
  let best = { i: 0, d: Infinity, score: Infinity }
  for (let i = 0; i < path.length; i++) {
    const [lat, lon] = path[i]
    const dLat = lat - pos.latitude
    const dLon = lon - pos.longitude
    const d = dLat * dLat + dLon * dLon
    const distM = Math.hypot(dLon * cos, dLat) * M_PER_DEG
    let score = distM
    // Penalize opposite-direction passes on overlapping corridors when close to the line.
    if (hasBearing && distM < 60 && i + 1 < path.length) {
      const [nLat, nLon] = path[i + 1]
      const vx = (nLon - lon) * cos
      const vy = nLat - lat
      const vl = Math.hypot(vx, vy)
      if (vl > 1e-6) {
        const align = (vx / vl) * bx + (vy / vl) * by
        if (align < -0.2) score += 80
        else if (align > 0.3) score -= 12 * align
      }
    }
    if (stopAnchorIndex >= 0 && i > stopAnchorIndex + 4 && distM < 60) {
      score += 50
    }
    if (score < best.score) best = { i, d, score }
  }
  return { i: best.i, d: best.d }
}

/**
 * The direction of its route a vehicle is driving: the one with its trip_id;
 * short trips have their own trip_id, so then the one with its headsign, and
 * failing that the one passing closest to the vehicle.
 */
function vehicleDirection(
  vehicle: {
    route_code: string
    trip_id: string | null
    trip_headsign: string
    latitude: number
    longitude: number
  },
  routeIndex: RouteIndex,
): IndexedDirection | undefined {
  const dirs = routeIndex.get(vehicle.route_code)
  if (!dirs || dirs.length === 0) return undefined
  const nearest = (path: Array<[number, number]>) => nearestPoint(path, vehicle)
  return (
    dirs.find((d) => vehicle.trip_id && d.trip_id === vehicle.trip_id) ??
    dirs.find(
      (d) => vehicle.trip_headsign && d.headsign === vehicle.trip_headsign,
    ) ??
    dirs.reduce<IndexedDirection | undefined>(
      (a, d) => (!a || nearest(d.path).d < nearest(a.path).d ? d : a),
      undefined,
    )
  )
}

type Box = { w: number; s: number; e: number; n: number }

/** Expands `box` in place to include a finite [lon, lat] coordinate. */
function addPoint(box: Box, lon: number, lat: number) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return
  if (lon < box.w) box.w = lon
  if (lon > box.e) box.e = lon
  if (lat < box.s) box.s = lat
  if (lat > box.n) box.n = lat
}

/** Bounding box [[w, s], [e, n]] of finite [lon, lat] points, or null when empty. */
function pathBounds(
  pts: Array<[number, number]>,
): [[number, number], [number, number]] | null {
  const box: Box = { w: Infinity, s: Infinity, e: -Infinity, n: -Infinity }
  for (const [lon, lat] of pts) addPoint(box, lon, lat)
  return Number.isFinite(box.s)
    ? [
        [box.w, box.s],
        [box.e, box.n],
      ]
    : null
}

/** Box around every path point, widened by `km` on each side, as [[w, s], [e, n]]. */
function boundsAround(
  routes: Array<{ directions: Array<{ path: Array<[number, number]> }> }>,
  km: number,
): [[number, number], [number, number]] | null {
  const box: Box = { w: Infinity, s: Infinity, e: -Infinity, n: -Infinity }
  for (const r of routes) {
    for (const d of r.directions) {
      for (const [lat, lon] of d.path) addPoint(box, lon, lat)
    }
  }
  if (!Number.isFinite(box.s)) return null
  const dLat = km / KM_PER_DEG
  const cos = Math.cos((((box.s + box.n) / 2) * Math.PI) / 180)
  const dLon = cos > 0 ? km / (KM_PER_DEG * cos) : NaN
  if (!Number.isFinite(dLon)) return null
  return [
    [box.w - dLon, box.s - dLat],
    [box.e + dLon, box.n + dLat],
  ]
}

/**
 * Chevron pointing north in the route colour with a polarity-matched rim,
 * drawn at 2x; the map rotates it by bearing.
 */
function headingArrow(color: string, rimColor = '#ffffff', glow = false) {
  const size = glow ? 28 : 24
  const pad = glow ? 2 : 0
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  ctx.beginPath()
  ctx.moveTo(6 + pad, 15 + pad)
  ctx.lineTo(12 + pad, 8 + pad)
  ctx.lineTo(18 + pad, 15 + pad)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (glow) {
    ctx.save()
    ctx.shadowColor = color
    ctx.shadowBlur = 6
    ctx.lineWidth = 4.5
    ctx.strokeStyle = color
    ctx.stroke()
    ctx.restore()
    ctx.lineWidth = 5.5
    ctx.strokeStyle = 'rgba(11, 17, 26, 0.72)'
    ctx.stroke()
    ctx.lineWidth = 3.2
    ctx.strokeStyle = color
    ctx.stroke()
    ctx.lineWidth = 1.4
    ctx.strokeStyle = rimColor
    ctx.stroke()
  } else {
    ctx.lineWidth = 7
    ctx.strokeStyle = rimColor
    ctx.stroke()
    ctx.lineWidth = 3.5
    ctx.strokeStyle = color
    ctx.stroke()
  }
  return ctx.getImageData(0, 0, size, size)
}

/**
 * East-pointing chevron drawn at 2x for symbol-placement line layers so arrows
 * follow the route direction.
 */
function routeChevron(color: string, rimColor: string) {
  const size = 24
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  ctx.beginPath()
  ctx.moveTo(9, 6)
  ctx.lineTo(15, 12)
  ctx.lineTo(9, 18)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 5.5
  ctx.strokeStyle = rimColor
  ctx.stroke()
  ctx.lineWidth = 2.75
  ctx.strokeStyle = color
  ctx.stroke()
  return ctx.getImageData(0, 0, size, size)
}

/**
 * Composite bus badge (filled route circle, rim, and centred route code)
 * drawn at 2x so an overlapping front bus hides the label behind it.
 */
function busBadge(
  label: string,
  color: string,
  textColor: string,
  rimColor = '#ffffff',
  glow = false,
) {
  const { textSize, radius } = badgeMetrics(label)
  const scale = 2
  const pad = glow ? 7 : 1
  const size = Math.ceil((radius + 2 + pad) * 2)
  const c = document.createElement('canvas')
  c.width = c.height = size * scale
  const ctx = c.getContext('2d')!
  ctx.scale(scale, scale)
  const cx = size / 2
  if (glow) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cx, radius + 0.5, 0, Math.PI * 2)
    ctx.shadowColor = color
    ctx.shadowBlur = 9
    ctx.fillStyle = color
    ctx.fill()
    ctx.restore()
    ctx.beginPath()
    ctx.arc(cx, cx, radius + 0.8, 0, Math.PI * 2)
    ctx.lineWidth = 1.6
    ctx.strokeStyle = rimColor
    ctx.stroke()
  } else {
    // Stroke centered at radius + 1 so the 2px rim sits outside the fill.
    ctx.beginPath()
    ctx.arc(cx, cx, radius + 1, 0, Math.PI * 2)
    ctx.lineWidth = 2
    ctx.strokeStyle = rimColor
    ctx.stroke()
  }
  ctx.beginPath()
  ctx.arc(cx, cx, radius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.font = `700 ${textSize}px "Plus Jakarta Sans", "Noto Sans", system-ui, sans-serif`
  ctx.fillStyle = textColor
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, cx, cx + 0.5)
  return ctx.getImageData(0, 0, c.width, c.height)
}

/** Small decorative pine tree icon shown during the Christmas season. */
function FestivePineIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
    >
      <path
        d="M12 5 16.5 10.5h-2.1l4.1 4h-2.4l3.9 4H4l3.9-4H5.5l4.1-4H7.5Z"
        fill="var(--accent, #146c43)"
      />
      <rect
        x="10.5"
        y="18.5"
        width="3"
        height="3.2"
        rx="0.7"
        fill="var(--accent, #146c43)"
      />
      <path
        d="M12 1.2 12.9 3.1 14.8 4l-1.9.9L12 6.8l-.9-1.9L9.2 4l1.9-.9Z"
        fill="var(--festive-gold, #b7791f)"
      />
      <circle cx="10.2" cy="12.6" r="1.35" fill="var(--festive-red, #b91c1c)" />
      <circle cx="14.3" cy="16.1" r="1.35" fill="var(--festive-red, #b91c1c)" />
    </svg>
  )
}

/**
 * Map of the routes of the chosen types with their live buses, and the side
 * panel that picks the types and routes. An empty `types` means every type,
 * an empty `routes` every route of those types.
 */
export function RouteMap({
  types,
  onTypesChange,
  routes,
  onRoutesChange,
  showStops,
  onShowStopsChange,
}: {
  types: Array<string>
  onTypesChange: (types: Array<string>) => void
  routes: Array<string>
  onRoutesChange: (routes: Array<string>) => void
  showStops: boolean
  onShowStopsChange: (show: boolean) => void
}) {
  // Effects depend on this string; the array is new on every render.
  const typeKey = types.join(',')
  const serviceFilter = useMemo(() => splitServiceTypes(types), [typeKey])
  const serviceFilterRef = useRef(serviceFilter)
  serviceFilterRef.current = serviceFilter
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const data = useRef(toGeoJSON([]))
  const routesRef = useRef<Array<Route>>([])
  const lrtRoutesRef = useRef<Array<LrtRoute>>([])
  const mrtRoutesRef = useRef<Array<LrtRoute>>([])
  const railRoutesRef = useRef<Array<LrtRoute>>([])
  const routeIndexRef = useRef<RouteIndex>(new Map())
  const railRouteIndexRef = useRef<RouteIndex>(new Map())
  const trackMetricsRef = useRef(new Map<string, TrackMetric>())
  const viaductRef = useRef<{
    deck: FeatureCollection
    piers: FeatureCollection
  }>({
    deck: { type: 'FeatureCollection', features: [] },
    piers: { type: 'FeatureCollection', features: [] },
  })
  const busData = useRef(busesToGeoJSON([]))
  const trainData = useRef(trainsToGeoJSON([]))
  // Body number -> performance.now() of its last new GPS report.
  const pings = useRef(new Map<string, number>())
  const pingsWasEmptyRef = useRef(true)
  const ringsRef = useRef<
    FeatureCollection<Point, BusProperties & { t0: number }>
  >({ type: 'FeatureCollection', features: [] })
  // Vehicle id -> the glide from where it was drawn to its latest position.
  const glides = useRef(new Map<string, Glide>())
  const trainGlides = useRef(new Map<string, Glide>())
  const activeBusGlidesRef = useRef(new Set<string>())
  const activeTrainGlidesRef = useRef(new Set<string>())
  const geoDirtyBusesRef = useRef(new Set<string>())
  const deferred3DBusesRef = useRef(new Set<string>())
  const lastTrailsFlushRef = useRef(0)
  const trainsDirtyTrailsRef = useRef(false)
  const hiddenSyncPendingRef = useRef({ buses: false, trains: false })
  const busBearingsRef = useRef(new Map<string, number>())
  const trainBearingsRef = useRef(new Map<string, number>())
  // The running animation frame for glides and rings, 0 when idle.
  const frame = useRef(0)
  // Time of the last frame drawn, for turning the heading arrows.
  const lastFrame = useRef(0)
  const [ready, setReady] = useState(false)
  const [typeList, setTypeList] = useState<Array<RouteType>>([])
  const [lrtOperatorList, setLrtOperatorList] = useState<Array<LrtOperator>>([])
  const [mrtOperatorList, setMrtOperatorList] = useState<Array<LrtOperator>>([])
  const [railOperatorList, setRailOperatorList] = useState<Array<LrtOperator>>(
    [],
  )
  const [status, setStatus] = useState<'loading' | 'error' | 'done'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [count, setCount] = useState(0)
  const [tjRouteCodes, setTjRouteCodes] = useState<Set<string>>(new Set())
  const [lrtRouteCodes, setLrtRouteCodes] = useState<Set<string>>(new Set())
  const [mrtRouteCodes, setMrtRouteCodes] = useState<Set<string>>(new Set())
  const [railRouteCodes, setRailRouteCodes] = useState<Set<string>>(new Set())
  const allRouteCodes = useMemo(() => {
    const combined = new Set<string>(tjRouteCodes)
    for (const code of lrtRouteCodes) combined.add(code)
    for (const code of mrtRouteCodes) combined.add(code)
    for (const code of railRouteCodes) combined.add(code)
    return combined
  }, [tjRouteCodes, lrtRouteCodes, mrtRouteCodes, railRouteCodes])
  const fleetRef = useRef(new Map<string, Bus>())
  const lrtFleetRef = useRef(new Map<string, LrtTrain>())
  const mrtFleetRef = useRef(new Map<string, LrtTrain>())
  const railFleetRef = useRef(new Map<string, LrtTrain>())
  const busFeatures = useRef(
    new Map<string, { feature: BusFeature; bus: Bus }>(),
  )
  const trainFeatures = useRef(
    new Map<string, { feature: TrainFeature; train: LrtTrain }>(),
  )
  const bus3DRef = useRef<Bus3DLayerHandle | null>(null)
  const skyboxRef = useRef<SkyboxLayerHandle | null>(null)
  const skyboxPaletteFnRef = useRef<
    | ((
        palette: ReturnType<typeof evaluateMapTimePalette>,
      ) => Parameters<SkyboxLayerHandle['setPalette']>[0])
    | null
  >(null)
  const reducedMotionRef = useRef(false)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    /** Syncs the cached prefers-reduced-motion preference on load and change. */
    const sync = () => {
      reducedMotionRef.current = mq.matches
    }
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const [busCounts, setBusCounts] = useState<{
    perRoute: Map<string, number>
    shown: number
  }>(() => ({ perRoute: new Map(), shown: 0 }))
  const busCountsRef = useRef(busCounts)
  const [trainCounts, setTrainCounts] = useState<{
    perRoute: Map<string, number>
    shown: number
  }>(() => ({ perRoute: new Map(), shown: 0 }))
  const trainCountsRef = useRef(trainCounts)
  const [feed, setFeed] = useState<'connecting' | 'open' | 'closed'>(
    'connecting',
  )
  const [lrtFeed, setLrtFeed] = useState<'connecting' | 'open' | 'closed'>(
    'connecting',
  )
  const [mrtFeed, setMrtFeed] = useState<'connecting' | 'open' | 'closed'>(
    'connecting',
  )
  const [trainApiFeed, setTrainApiFeed] = useState<
    'connecting' | 'open' | 'closed'
  >('connecting')
  // Gate live train counts until each rail SSE snapshot arrives.
  const [lrtHasSnapshot, setLrtHasSnapshot] = useState(false)
  const lrtHasSnapshotRef = useRef(false)
  lrtHasSnapshotRef.current = lrtHasSnapshot
  const [mrtHasSnapshot, setMrtHasSnapshot] = useState(false)
  const mrtHasSnapshotRef = useRef(false)
  mrtHasSnapshotRef.current = mrtHasSnapshot
  const [trainHasSnapshot, setTrainHasSnapshot] = useState(false)
  const trainHasSnapshotRef = useRef(false)
  trainHasSnapshotRef.current = trainHasSnapshot
  const [selectedVehicle, setSelectedVehicle] =
    useState<SelectedVehicle | null>(null)
  const selectedVehicleRef = useRef<SelectedVehicle | null>(null)
  selectedVehicleRef.current = selectedVehicle
  const selectedKey = selected3DId(selectedVehicle) ?? ''
  const [vehicleSheetOpen, setVehicleSheetOpen] = useState(true)
  const vehicleSheetOpenRef = useRef(true)
  vehicleSheetOpenRef.current = vehicleSheetOpen
  const [followVehicle, setFollowVehicle] = useState(false)
  const followVehicleRef = useRef(false)
  followVehicleRef.current = followVehicle
  const [followCamera, setFollowCamera] = useState<FollowCameraMode>('chase')
  const followCameraRef = useRef<FollowCameraMode>('chase')
  followCameraRef.current = followCamera
  const activeCameraModeRef = useRef<FollowCameraMode>('free')
  const followSettledRef = useRef(false)
  const followTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const zoomingRef = useRef(false)
  const rotatingRef = useRef(false)
  const pointerDownRef = useRef(false)
  const draggingRef = useRef(false)
  const suppressMapClickRef = useRef(false)
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  const pitchAnimatingRef = useRef(false)
  const pendingPitchResetRef = useRef(false)
  const pitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastGeoJson3DRef = useRef(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [stopsVersion, setStopsVersion] = useState(0)
  const [stopsLoading, setStopsLoading] = useState(false)
  const openStopPopupRef = useRef<((stop: Stop) => void) | null>(null)
  const openLrtStationPopupRef = useRef<((stop: LrtStop) => void) | null>(null)
  const onRoutesChangeRef = useRef(onRoutesChange)
  onRoutesChangeRef.current = onRoutesChange
  const showStopsRef = useRef(showStops)
  showStopsRef.current = showStops
  const onShowStopsChangeRef = useRef(onShowStopsChange)
  onShowStopsChangeRef.current = onShowStopsChange
  const lastAccuracyRef = useRef<{
    at: [number, number]
    accuracy: number
  } | null>(null)
  // Every route and stop of the chosen services before the route pick narrows what's drawn.
  const [routeList, setRouteList] = useState<Array<Route>>([])
  const [lrtRouteList, setLrtRouteList] = useState<Array<LrtRoute>>([])
  const [mrtRouteList, setMrtRouteList] = useState<Array<LrtRoute>>([])
  const [railRouteList, setRailRouteList] = useState<Array<LrtRoute>>([])
  const stopsRef = useRef<Array<Stop>>([])
  const lrtStopsRef = useRef<Array<LrtStop>>([])
  const mrtStopsRef = useRef<Array<LrtStop>>([])
  const trainStopsRef = useRef<Array<LrtStop>>([])
  // Phone tab bar: 'map' leaves the map clear, the others open their sheet.
  const [tab, setTab] = useState<'map' | 'filter' | 'info' | 'chat'>('map')
  // The sheet's last tab, still shown while the sheet slides away to the map.
  const [sheet, setSheet] = useState<'filter' | 'info' | 'chat'>('filter')
  // Disqus loads only once someone opens the discussion, never during SSR.
  const [chat, setChat] = useState(false)
  // Disqus allows one thread per page, so it mounts in one place: a floating
  // card from md up, the bottom sheet below.
  const [wide, setWide] = useState(false)
  const wideRef = useRef(false)
  wideRef.current = wide
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 48rem)')
    const sync = () => setWide(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const [christmas, setChristmas] = useState(false)
  const [mapMode, setMapMode] = useState<MapMode>(DEFAULT_MAP_MODE)
  // Start with a deterministic midday value so SSR and initial hydration match.
  const [liveMinutes, setLiveMinutes] = useState<number>(DAY_MINUTES)
  const [devMinutes, setDevMinutes] = useState<number | null>(null)
  const [timeHydrated, setTimeHydrated] = useState(false)
  const timeApplyRafRef = useRef(0)

  const effectiveMinutes = resolveEffectiveMinutes(
    mapMode,
    liveMinutes,
    devMinutes,
  )
  const effectiveMinutesRef = useRef(effectiveMinutes)
  effectiveMinutesRef.current = effectiveMinutes

  const phase = useMemo(
    () => getTimePhase(effectiveMinutes),
    [effectiveMinutes],
  )
  const palette = useMemo(
    () => evaluateMapTimePalette(effectiveMinutes, christmas),
    [effectiveMinutes, christmas],
  )
  const paletteRef = useRef(palette)
  paletteRef.current = palette

  useEffect(() => {
    const seasonal = isChristmasSeason()
    const savedMode = getSavedMapMode()
    const nowMinutes = getDeviceMinutes()
    setChristmas(seasonal)
    setMapMode(savedMode)
    setLiveMinutes(nowMinutes)
    effectiveMinutesRef.current = resolveEffectiveMinutes(
      savedMode,
      nowMinutes,
      null,
    )
    paletteRef.current = evaluateMapTimePalette(
      effectiveMinutesRef.current,
      seasonal,
    )
    setTimeHydrated(true)
  }, [])

  useEffect(() => {
    if (!timeHydrated || mapMode !== 'auto' || devMinutes !== null) return
    /** Refreshes the device clock minute while automatic mode is active. */
    const syncClock = () => setLiveMinutes(getDeviceMinutes())
    syncClock()
    const timer = window.setInterval(syncClock, 30_000)
    document.addEventListener('visibilitychange', syncClock)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncClock)
    }
  }, [timeHydrated, mapMode, devMinutes])

  useEffect(() => {
    if (!timeHydrated) return
    applyDocumentTheme(palette.uiTone, christmas)
  }, [timeHydrated, palette.uiTone, christmas])

  useEffect(() => {
    if (!ready) return
    if (timeApplyRafRef.current !== 0) {
      cancelAnimationFrame(timeApplyRafRef.current)
    }
    timeApplyRafRef.current = requestAnimationFrame(() => {
      timeApplyRafRef.current = 0
      const m = map.current
      if (!m) return
      const sel = selectedVehicleRef.current
      const dimOpacity = followVehicleRef.current
        ? FOLLOW_DIM_BUS_OPACITY
        : DIM_BUS_OPACITY
      applyMapTimePalette(m, palette, {
        hasSelectedBus: sel !== null,
        selectedBusId: sel?.kind === 'bus' ? sel.id : '__none__',
        hasPickedRoutes: pickedRef.current.size > 0,
        pickedRouteOpacity: PICKED_ROUTE_OPACITY,
        dimBusOpacity: dimOpacity,
        bus3DZoom: VEHICLE_3D_ZOOM,
      })
      applyLrtLayerPalette(m, palette, {
        hasSelection: sel !== null,
        selectedTrainId: sel?.kind === 'train' ? sel.id : null,
        dimOpacity,
      })
      bus3DRef.current?.setLighting(palette.bus3d)
      const toSkyboxPalette = skyboxPaletteFnRef.current
      if (toSkyboxPalette) {
        skyboxRef.current?.setPalette(toSkyboxPalette(palette))
      }
    })
    return () => {
      if (timeApplyRafRef.current !== 0) {
        cancelAnimationFrame(timeApplyRafRef.current)
        timeApplyRafRef.current = 0
      }
    }
  }, [ready, palette])

  /** Changes the map display mode and persists the rider's choice. */
  const handleMapModeChange = useCallback((next: MapMode) => {
    setMapMode(next)
    saveMapMode(next)
    if (next !== 'auto') setDevMinutes(null)
  }, [])

  /** Overrides the active clock minute for local dev without touching localStorage. */
  const handleDevMinutesChange = useCallback((minutes: number) => {
    setDevMinutes(minutes)
    setMapMode((prev) => (prev !== 'auto' ? 'auto' : prev))
  }, [])

  /** Clears the local dev override and returns automatic mode to the device clock. */
  const handleResetDevTime = useCallback(() => {
    setDevMinutes(null)
    setLiveMinutes(getDeviceMinutes())
    setMapMode('auto')
  }, [])

  const rootRef = useRef<HTMLDivElement>(null)
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT)
  const sidebarWidthRef = useRef(SIDEBAR_DEFAULT)
  sidebarWidthRef.current = sidebarWidth
  const [sidebarHidden, setSidebarHidden] = useState(false)
  const sidebarHiddenRef = useRef(false)
  sidebarHiddenRef.current = sidebarHidden
  const [sidebarResizing, setSidebarResizing] = useState(false)
  const [sidebarReady, setSidebarReady] = useState(false)
  const [maxWidth, setMaxWidth] = useState(SIDEBAR_MAX)
  const [fullscreen, setFullscreen] = useState(false)
  const autoHidSidebarRef = useRef(false)
  const resizeRafRef = useRef(0)

  useEffect(() => {
    const prefs = loadSidebarPrefs(window.innerWidth)
    setSidebarWidth(prefs.width)
    setMaxWidth(maxSidebarWidth(window.innerWidth))
    setSidebarHidden(prefs.hidden)
    // Wait one painted frame before enabling width transitions so restoring
    // saved preferences does not animate from the initial default width.
    let innerRaf = 0
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = requestAnimationFrame(() => setSidebarReady(true))
    })

    /** Keeps the sidebar width within viewport limits when the window resizes. */
    const onResize = () => {
      setMaxWidth(maxSidebarWidth(window.innerWidth))
      setSidebarWidth((prev) => clampSidebarWidth(prev, window.innerWidth))
    }
    window.addEventListener('resize', onResize)
    return () => {
      cancelAnimationFrame(outerRaf)
      cancelAnimationFrame(innerRaf)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  /** Queues a single MapLibre resize call on the next animation frame. */
  const scheduleMapResize = useCallback(() => {
    if (resizeRafRef.current !== 0) cancelAnimationFrame(resizeRafRef.current)
    resizeRafRef.current = requestAnimationFrame(() => {
      resizeRafRef.current = 0
      map.current?.resize()
    })
  }, [])

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== 0) {
        cancelAnimationFrame(resizeRafRef.current)
        resizeRafRef.current = 0
      }
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    scheduleMapResize()
  }, [ready, sidebarWidth, sidebarHidden, fullscreen, scheduleMapResize])

  /** Syncs fullscreen state and temporarily hides the open desktop sidebar without saving it. */
  const handleFullscreenChange = useCallback((next: boolean) => {
    setFullscreen(next)
    if (next) {
      if (wideRef.current && !sidebarHiddenRef.current) {
        autoHidSidebarRef.current = true
        setSidebarHidden(true)
      }
      return
    }
    if (autoHidSidebarRef.current) {
      autoHidSidebarRef.current = false
      setSidebarHidden(false)
    }
  }, [])

  /** Toggles desktop sidebar visibility and persists the preference. */
  const handleToggleSidebar = useCallback(() => {
    autoHidSidebarRef.current = false
    const next = !sidebarHiddenRef.current
    setSidebarHidden(next)
    saveSidebarPrefs({ width: sidebarWidthRef.current, hidden: next })
  }, [])

  /** Updates desktop sidebar width during drag or keyboard adjustment. */
  const handleWidthChange = useCallback((next: number) => {
    setSidebarWidth(next)
  }, [])

  /** Persists a committed desktop sidebar width to localStorage. */
  const handleWidthCommit = useCallback((next: number) => {
    saveSidebarPrefs({ width: next, hidden: sidebarHiddenRef.current })
  }, [])

  /** Resets desktop sidebar width to the default clamped to the viewport. */
  const handleResetSidebar = useCallback(() => {
    const next = clampSidebarWidth(SIDEBAR_DEFAULT, window.innerWidth)
    setSidebarWidth(next)
    saveSidebarPrefs({ width: next, hidden: sidebarHiddenRef.current })
  }, [])

  const sheetRef = useRef<HTMLElement>(null)
  const sheetBodyRef = useRef<HTMLDivElement>(null)
  const sheetDrag = useRef<{
    pointerId: number
    startY: number
    lastY: number
    lastTime: number
    velocity: number
    moved: boolean
  } | null>(null)
  const suppressHandleClick = useRef(false)

  /** Clears inline drag styles so CSS classes control the sheet again. */
  const resetSheetStyle = () => {
    if (!sheetRef.current) return
    sheetRef.current.style.transition = ''
    sheetRef.current.style.translate = ''
  }

  /** Starts tracking a primary pointer drag on the mobile sheet handle. */
  const onHandlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (
      wide ||
      tab === 'map' ||
      !e.isPrimary ||
      (e.pointerType === 'mouse' && e.button !== 0)
    ) {
      return
    }
    const now = performance.now()
    sheetDrag.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      lastTime: now,
      velocity: 0,
      moved: false,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (sheetRef.current) sheetRef.current.style.transition = 'none'
  }

  /** Moves the mobile sheet downward with the captured pointer. */
  const onHandlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = sheetDrag.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dy = Math.max(0, e.clientY - drag.startY)
    if (Math.abs(e.clientY - drag.startY) > SHEET_DRAG_DEADZONE) {
      drag.moved = true
    }
    const now = performance.now()
    const dt = now - drag.lastTime
    if (dt > 0) drag.velocity = (e.clientY - drag.lastY) / dt
    drag.lastY = e.clientY
    drag.lastTime = now
    if (sheetRef.current) sheetRef.current.style.translate = `0 ${dy}px`
  }

  /** Finishes a handle drag, dismissing the sheet or snapping it back. */
  const onHandlePointerEnd = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = sheetDrag.current
    if (!drag || drag.pointerId !== e.pointerId) return
    sheetDrag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const offset = Math.max(0, e.clientY - drag.startY)
    const recentVelocity =
      performance.now() - drag.lastTime < SHEET_VELOCITY_STALE_MS
        ? drag.velocity
        : 0
    const height = sheetRef.current?.offsetHeight || 300
    resetSheetStyle()
    if (drag.moved) {
      // Suppress the synthetic click that follows pointerup after a drag.
      suppressHandleClick.current = true
      setTimeout(() => {
        suppressHandleClick.current = false
      }, 0)
      if (
        e.type === 'pointerup' &&
        shouldDismissSheet(offset, height, recentVelocity)
      ) {
        setTab('map')
      }
    }
  }

  /** Minimizes the mobile sheet on tap or keyboard activation unless just dragged. */
  const onHandleClick = () => {
    if (suppressHandleClick.current) {
      suppressHandleClick.current = false
      return
    }
    setTab('map')
  }

  useEffect(() => {
    // Clear leftover drag styles on tab change, close, or resize to desktop.
    sheetDrag.current = null
    resetSheetStyle()
    const body = sheetBodyRef.current
    if (wide || tab === 'map' || !body) return

    let mode: 'idle' | 'pending' | 'dragging' | 'ignored' = 'idle'
    let startX = 0
    let startY = 0
    let originY = 0
    let lastY = 0
    let lastTime = 0
    let velocity = 0
    let canDrag = false

    /** Records a single touch and whether the sheet body starts at scroll top. */
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        if (mode === 'dragging') resetSheetStyle()
        mode = 'ignored'
        return
      }
      const t = e.touches[0]
      startX = t.clientX
      startY = t.clientY
      canDrag = body.scrollTop <= 0
      mode = 'pending'
    }

    /** Locks into downward sheet drag at scroll top or yields to scrolling. */
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        if (mode === 'dragging') resetSheetStyle()
        mode = 'ignored'
        return
      }
      if (mode === 'idle' || mode === 'ignored') return
      const t = e.touches[0]
      if (mode === 'pending') {
        const dx = t.clientX - startX
        const dy = t.clientY - startY
        if (Math.hypot(dx, dy) <= SHEET_DRAG_DEADZONE) return
        if (!canDrag || body.scrollTop > 0 || dy <= 0 || Math.abs(dx) > dy) {
          mode = 'ignored'
          return
        }
        mode = 'dragging'
        originY = t.clientY
        lastY = t.clientY
        lastTime = performance.now()
        velocity = 0
        if (sheetRef.current) sheetRef.current.style.transition = 'none'
      }
      if (e.cancelable) e.preventDefault()
      const offset = Math.max(0, t.clientY - originY)
      const now = performance.now()
      const dt = now - lastTime
      if (dt > 0) velocity = (t.clientY - lastY) / dt
      lastY = t.clientY
      lastTime = now
      if (sheetRef.current) {
        sheetRef.current.style.translate = `0 ${offset}px`
      }
    }

    /** Finishes a body pull-down gesture, dismissing or snapping back. */
    const onTouchEnd = (e: TouchEvent) => {
      if (mode === 'dragging') {
        const offset = Math.max(0, lastY - originY)
        const recentVelocity =
          performance.now() - lastTime < SHEET_VELOCITY_STALE_MS ? velocity : 0
        const height = sheetRef.current?.offsetHeight || 300
        resetSheetStyle()
        if (
          e.type === 'touchend' &&
          shouldDismissSheet(offset, height, recentVelocity)
        ) {
          setTab('map')
        }
      }
      mode = 'idle'
    }

    body.addEventListener('touchstart', onTouchStart)
    body.addEventListener('touchmove', onTouchMove, { passive: false })
    body.addEventListener('touchend', onTouchEnd)
    body.addEventListener('touchcancel', onTouchEnd)
    return () => {
      body.removeEventListener('touchstart', onTouchStart)
      body.removeEventListener('touchmove', onTouchMove)
      body.removeEventListener('touchend', onTouchEnd)
      body.removeEventListener('touchcancel', onTouchEnd)
      resetSheetStyle()
    }
  }, [tab, wide])
  // The user's own location: its pin, whether a fix is on the way, and a
  // short message when it can't be shown.
  // Like Google Maps: 'searching' until the first fix, then 'follow' keeps
  // the map on the user until they drag it ('free'); the button recentres.
  const userPin = useRef<Marker | null>(null)
  const watchId = useRef<number | null>(null)
  const lastFix = useRef<[number, number] | null>(null)
  const locMode = useRef<'off' | 'searching' | 'follow' | 'free'>('off')
  const [loc, setLoc] = useState(locMode.current)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 5000)
    return () => clearTimeout(timer)
  }, [notice])
  // The servers send only the vehicles of the drawn routes, or every vehicle
  // when all types/operators are chosen. Wait until routes load before opening feeds.
  const busFeedUrl = useMemo(() => {
    if (!serviceFilter.tjEnabled || !tjRouteCodes.size) return ''
    if (serviceFilter.tjAll) return `${API}/buses`
    const codes = [...tjRouteCodes].sort().join(',')
    return `${API}/buses?routes=${encodeURIComponent(codes)}`
  }, [serviceFilter.tjEnabled, serviceFilter.tjAll, tjRouteCodes])
  const lrtFeedUrl = useMemo(() => {
    if (!serviceFilter.lrtEnabled || !lrtRouteCodes.size) return ''
    if (serviceFilter.lrtAll) return `${API}/lrt/trains`
    const codes = [...lrtRouteCodes].sort().join(',')
    return `${API}/lrt/trains?routes=${encodeURIComponent(codes)}`
  }, [serviceFilter.lrtEnabled, serviceFilter.lrtAll, lrtRouteCodes])
  const mrtFeedUrl = useMemo(() => {
    if (!serviceFilter.mrtEnabled || !mrtRouteCodes.size) return ''
    if (serviceFilter.mrtAll) return `${API}/mrt/trains`
    const codes = [...mrtRouteCodes].sort().join(',')
    return `${API}/mrt/trains?routes=${encodeURIComponent(codes)}`
  }, [serviceFilter.mrtEnabled, serviceFilter.mrtAll, mrtRouteCodes])
  const railFeedUrl = useMemo(() => {
    if (!serviceFilter.railEnabled || !railRouteCodes.size) return ''
    if (serviceFilter.railAll) return `${API}/rail/trains`
    const codes = [...railRouteCodes].sort().join(',')
    return `${API}/rail/trains?routes=${encodeURIComponent(codes)}`
  }, [serviceFilter.railEnabled, serviceFilter.railAll, railRouteCodes])

  /** Suppresses synthetic map click events fired right after dragging ends. */
  const markDragClickSuppressed = useCallback((scheduleClear = false) => {
    suppressMapClickRef.current = true
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
    }
    if (scheduleClear) {
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickTimerRef.current = null
        suppressMapClickRef.current = false
      }, DRAG_CLICK_SUPPRESS_MS)
    }
  }, [])

  /** Eases camera pitch, zoom, and padding back from chase mode. */
  const releaseFollowCamera = useCallback(
    (
      m: MlMap,
      padding: { top: number; right: number; bottom: number; left: number },
      durationMs: number,
    ) => {
      if (pitchTimerRef.current) {
        clearTimeout(pitchTimerRef.current)
        pitchTimerRef.current = null
      }
      activeCameraModeRef.current = 'free'
      const targetZoom = Math.min(m.getZoom(), MAX_ZOOM)
      const targetPitch = autoPitchForZoom(targetZoom)
      const duration = reducedMotionRef.current ? 0 : durationMs
      if (duration === 0) {
        pitchAnimatingRef.current = false
        m.easeTo({ zoom: targetZoom, pitch: targetPitch, padding, duration: 0 })
        return
      }
      pitchAnimatingRef.current = true
      m.easeTo({ zoom: targetZoom, pitch: targetPitch, padding, duration })
      pitchTimerRef.current = setTimeout(() => {
        pitchTimerRef.current = null
        pitchAnimatingRef.current = false
      }, duration + 50)
    },
    [],
  )

  /** Stops following the selected vehicle while keeping the chosen camera mode preference. */
  const stopFollowVehicle = useCallback(
    (options?: { easeOut?: boolean; deferReset?: boolean }) => {
      followVehicleRef.current = false
      followSettledRef.current = false
      if (followTimerRef.current) {
        clearTimeout(followTimerRef.current)
        followTimerRef.current = null
      }
      setFollowVehicle(false)
      if (activeCameraModeRef.current === 'free') return
      if (options?.deferReset) {
        // Wait until dragend finishes before restoring pitch/zoom so panning does not jolt.
        activeCameraModeRef.current = 'free'
        pitchAnimatingRef.current = true
        pendingPitchResetRef.current = true
        return
      }
      if (options?.easeOut && map.current) {
        releaseFollowCamera(map.current, ZERO_PADDING, 400)
        return
      }
      activeCameraModeRef.current = 'free'
      pitchAnimatingRef.current = false
      pendingPitchResetRef.current = false
    },
    [releaseFollowCamera],
  )

  /** Sets the follow camera preference to free (manual bearing and normal pitch). */
  const setFreeCamera = useCallback(() => {
    if (followCameraRef.current === 'free') return
    followCameraRef.current = 'free'
    setFollowCamera('free')
  }, [])

  /** Animates follow camera padding when the mobile detail sheet collapses or expands. */
  const updateFollowPadding = useCallback((expanded: boolean) => {
    const m = map.current
    if (!m || !followVehicleRef.current) return
    if (followTimerRef.current) {
      clearTimeout(followTimerRef.current)
      followTimerRef.current = null
    }
    const padding = followPadding(m, followCameraRef.current, expanded)
    const duration = reducedMotionRef.current ? 0 : 280
    followSettledRef.current = false
    if (duration === 0) {
      m.setPadding(padding)
      followSettledRef.current = true
      ensureAnimLoop.current()
      return
    }
    // Pause follow loop updates while MapLibre interpolates padding.
    m.easeTo({ padding, duration })
    followTimerRef.current = setTimeout(() => {
      followTimerRef.current = null
      if (followVehicleRef.current) {
        followSettledRef.current = true
        ensureAnimLoop.current()
      }
    }, duration + 50)
  }, [])

  /** Minimizes the mobile vehicle sheet to the compact follow bar without stopping follow. */
  const minimizeVehicleSheet = useCallback(() => {
    vehicleSheetOpenRef.current = false
    setVehicleSheetOpen(false)
    if (followVehicleRef.current) updateFollowPadding(false)
  }, [updateFollowPadding])

  /** Expands the mobile vehicle sheet back to full details. */
  const expandVehicleSheet = useCallback(() => {
    vehicleSheetOpenRef.current = true
    setVehicleSheetOpen(true)
    if (followVehicleRef.current) updateFollowPadding(true)
  }, [updateFollowPadding])

  /** Selects or clears the active bus or train while resetting follow state. */
  const selectVehicle = useCallback(
    (next: SelectedVehicle | null, options?: { easeOut?: boolean }) => {
      stopFollowVehicle(options)
      vehicleSheetOpenRef.current = true
      setVehicleSheetOpen(true)
      setSelectedVehicle(next)
    },
    [stopFollowVehicle],
  )

  // A new service filter may hide the selected vehicle, so close its card.
  useEffect(() => {
    selectVehicle(null)
  }, [typeKey, selectVehicle])

  /** Opens MapSearch with / or Cmd/Ctrl+K shortcuts outside text inputs. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inField =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
        return
      }
      if (e.key === '/' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    let cancelled = false
    let cleanupCanvas: (() => void) | undefined
    const loadMapLibre = import('maplibre-gl').then(
      ({ Map, Popup, setWorkerUrl }) => ({ Map, Popup, setWorkerUrl }),
    )
    const loadSkybox = import('./SkyboxLayer').then(
      ({ createSkyboxLayer, skyboxPaletteFromMapTime }) => ({
        createSkyboxLayer,
        skyboxPaletteFromMapTime,
      }),
    )
    void Promise.all([loadMapLibre, loadSkybox]).then(
      ([
        { Map, Popup, setWorkerUrl },
        { createSkyboxLayer, skyboxPaletteFromMapTime },
      ]) => {
        if (cancelled || !container.current) return
        skyboxPaletteFnRef.current = skyboxPaletteFromMapTime
        setWorkerUrl(workerUrl)
        const m = new Map({
          container: container.current,
          style: LIGHT_STYLE_URL,
          center: [106.8456, -6.2088],
          zoom: 11,
          maxZoom: MAX_ZOOM,
          maxPitch: MAX_PITCH,
          canvasContextAttributes: { antialias: true },
          attributionControl: false,
          // Allow 2D bearing rotation; pitch follows zoom or chase mode automatically.
          pitchWithRotate: false,
          touchPitch: false,
        })
        // Skip override while easing pitch so camera angles stay exact.
        m.setTransformCameraUpdate(({ zoom }) => {
          if (pitchAnimatingRef.current) {
            return {}
          }
          return {
            pitch:
              activeCameraModeRef.current === 'chase'
                ? chasePitchForZoom(zoom)
                : autoPitchForZoom(zoom),
          }
        })
        // Draw arrows, route chevrons, and composite badges the first time a layer requests them.
        m.setMissingStyleImageResolver((id) => {
          if (m.hasImage(id)) return
          if (id.startsWith('arrow-dark-')) {
            m.addImage(
              id,
              headingArrow(id.slice('arrow-dark-'.length), '#e2e8f0', true),
              { pixelRatio: 2 },
            )
            return
          }
          if (id.startsWith('arrow-light-')) {
            m.addImage(
              id,
              headingArrow(id.slice('arrow-light-'.length), '#ffffff'),
              { pixelRatio: 2 },
            )
            return
          }
          if (id === 'route-chevron-light') {
            m.addImage(id, routeChevron('#ffffff', 'rgb(15 23 42 / 0.45)'), {
              pixelRatio: 2,
            })
            return
          }
          if (id === 'route-chevron-dark') {
            m.addImage(id, routeChevron('#e2e8f0', 'rgb(15 20 27 / 0.72)'), {
              pixelRatio: 2,
            })
            return
          }
          if (id.startsWith('badge|')) {
            const parts = id.split('|')
            if (parts.length !== 5) return
            const [, tone, label, color, textColor] = parts
            const isDarkBadge = tone === 'dark'
            const rim = isDarkBadge ? 'rgba(255, 255, 255, 0.88)' : '#ffffff'
            m.addImage(
              id,
              busBadge(label, color, textColor, rim, isDarkBadge),
              {
                pixelRatio: 2,
              },
            )
          }
        })

        /** Builds all custom sources and layers after the Positron style loads. */
        const setupMapLayers = () => {
          if (cancelled) return
          const christmasMap = isChristmasSeason()
          const initialPalette = evaluateMapTimePalette(
            effectiveMinutesRef.current,
            christmasMap,
          )
          const dark = initialPalette.uiTone === 'dark'
          const halteColor = initialPalette.halteColor
          const haloColor = initialPalette.labelHalo
          const stopTextColor = initialPalette.stopText
          const minorStopTextColor = initialPalette.stopMinorText
          const routeCasingColor = initialPalette.markerRim
          const styleLayers = m.getStyle().layers
          const styleSources = m.getStyle().sources
          const hasOpenMapTiles = 'openmaptiles' in styleSources
          const labels = styleLayers.find((l) => l.type === 'symbol')?.id
          const firstLayerId = styleLayers[0]?.id

          const skybox = createSkyboxLayer()
          skybox.setPalette(skyboxPaletteFromMapTime(initialPalette))
          skybox.setEnabled(followVehicleRef.current)
          skyboxRef.current = skybox
          m.addLayer(skybox.layer, firstLayerId)

          if (hasOpenMapTiles && !m.getLayer('landcover_grass')) {
            m.addLayer(
              {
                id: 'landcover_grass',
                type: 'fill',
                source: 'openmaptiles',
                'source-layer': 'landcover',
                filter: [
                  'in',
                  ['get', 'class'],
                  ['literal', ['grass', 'farmland']],
                ],
                paint: { 'fill-color': initialPalette.grass },
              },
              m.getLayer('water') ? 'water' : labels,
            )
          }

          // Subtle KRL/MRT/LRT rail overlay below 3D buildings when the basemap lacks native rail layers.
          if (hasOpenMapTiles) {
            // No effect at pitch 0; keeps distant pitched tiles at >= z14 buildings in 3D chase mode.
            m.setSourceTileLodParams(
              TILE_LOD_MAX_ZOOM_LEVELS,
              TILE_LOD_COUNT_RATIO,
              'openmaptiles',
            )
            if (!m.getLayer('railway')) {
              m.addLayer(
                {
                  id: 'transit-rail',
                  type: 'line',
                  source: 'openmaptiles',
                  'source-layer': 'transportation',
                  minzoom: 11,
                  filter: [
                    'in',
                    ['get', 'class'],
                    ['literal', ['rail', 'transit']],
                  ],
                  paint: {
                    'line-color': initialPalette.railway,
                    'line-width': [
                      'interpolate',
                      ['linear'],
                      ['zoom'],
                      11,
                      1,
                      15,
                      1.6,
                      18,
                      2.2,
                    ],
                    'line-dasharray': [4, 3],
                    'line-opacity': 0.5,
                  },
                },
                labels,
              )
            }
            m.addLayer(
              {
                id: '3d-buildings',
                type: 'fill-extrusion',
                source: 'openmaptiles',
                'source-layer': 'building',
                minzoom: ZOOM_3D_MIN_LAYER,
                filter: ['!=', ['get', 'hide_3d'], true],
                paint: {
                  'fill-extrusion-color': [
                    'interpolate',
                    ['linear'],
                    ['coalesce', ['get', 'render_height'], 0],
                    0,
                    initialPalette.building3d[0],
                    40,
                    initialPalette.building3d[1],
                    120,
                    initialPalette.building3d[2],
                  ],
                  'fill-extrusion-height': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    ZOOM_3D_START,
                    0,
                    ZOOM_3D_EXTRUDE_FULL,
                    ['coalesce', ['get', 'render_height'], 0],
                  ],
                  'fill-extrusion-base': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    ZOOM_3D_START,
                    0,
                    ZOOM_3D_EXTRUDE_FULL,
                    ['coalesce', ['get', 'render_min_height'], 0],
                  ],
                  'fill-extrusion-opacity': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    ZOOM_3D_START,
                    0,
                    ZOOM_3D_START + 0.6,
                    initialPalette.building3dOpacity,
                  ],
                  'fill-extrusion-vertical-gradient': true,
                },
              },
              labels,
            )
          }

          // Elevated LRT viaduct deck and piers rise above 3D ground level starting at zoom 16.5.
          m.addSource('lrt-viaduct-piers', {
            type: 'geojson',
            data: viaductRef.current.piers,
          })
          m.addLayer(
            {
              id: 'lrt-viaduct-piers',
              type: 'fill-extrusion',
              source: 'lrt-viaduct-piers',
              minzoom: ZOOM_3D_MIN_LAYER,
              paint: {
                'fill-extrusion-color': dark ? '#1e2532' : '#c3cad3',
                'fill-extrusion-base': 0,
                'fill-extrusion-height': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  LRT_VIADUCT_ZOOM_START,
                  0,
                  LRT_VIADUCT_ZOOM_FULL,
                  LRT_VIADUCT_DECK_BASE_M,
                ],
                'fill-extrusion-opacity': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  LRT_VIADUCT_ZOOM_START,
                  0,
                  LRT_VIADUCT_ZOOM_START + 0.5,
                  0.95,
                ],
              },
            },
            labels,
          )
          m.addSource('lrt-viaduct-deck', {
            type: 'geojson',
            data: viaductRef.current.deck,
          })
          m.addLayer(
            {
              id: 'lrt-viaduct-deck',
              type: 'fill-extrusion',
              source: 'lrt-viaduct-deck',
              minzoom: ZOOM_3D_MIN_LAYER,
              paint: {
                'fill-extrusion-color': dark ? '#2d3748' : '#dce1e8',
                'fill-extrusion-base': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  LRT_VIADUCT_ZOOM_START,
                  0,
                  LRT_VIADUCT_ZOOM_FULL,
                  ['get', 'base'],
                ],
                'fill-extrusion-height': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  LRT_VIADUCT_ZOOM_START,
                  0,
                  LRT_VIADUCT_ZOOM_FULL,
                  ['get', 'height'],
                ],
                'fill-extrusion-opacity': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  LRT_VIADUCT_ZOOM_START,
                  0,
                  LRT_VIADUCT_ZOOM_START + 0.5,
                  0.95,
                ],
                'fill-extrusion-vertical-gradient': true,
              },
            },
            labels,
          )

          const motionMs = reducedMotionRef.current ? 0 : 400
          if (hasOpenMapTiles && !m.getLayer('roads-night-glow')) {
            const roadGlowAnchor = m.getLayer('highway_major_casing')
              ? 'highway_major_casing'
              : m.getLayer('highway_major_inner')
                ? 'highway_major_inner'
                : labels
            m.addLayer(
              {
                id: 'roads-night-glow',
                type: 'line',
                source: 'openmaptiles',
                'source-layer': 'transportation',
                minzoom: 10,
                filter: [
                  'in',
                  ['get', 'class'],
                  ['literal', ['motorway', 'trunk', 'primary', 'secondary']],
                ],
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                  'line-color': initialPalette.roadGlowColor,
                  'line-width': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    10,
                    4,
                    13,
                    7,
                    16,
                    12,
                    18.5,
                    18,
                  ],
                  'line-blur': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    10,
                    4,
                    14,
                    6,
                    18,
                    9,
                  ],
                  'line-opacity': initialPalette.roadGlowOpacity,
                },
              },
              roadGlowAnchor,
            )
          }
          m.addSource('routes', { type: 'geojson', data: data.current })
          m.addLayer(
            {
              id: 'routes-glow',
              type: 'line',
              source: 'routes',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': ['get', 'darkColor'],
                'line-width': routeWidthExpression(7.5),
                'line-blur': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10,
                  4.5,
                  14,
                  6.5,
                  18,
                  9.5,
                ],
                'line-opacity': initialPalette.routeGlowOpacity,
                'line-opacity-transition': { duration: motionMs },
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'routes-casing',
              type: 'line',
              source: 'routes',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': routeCasingColor,
                'line-width': routeWidthExpression(3),
                'line-opacity': 0,
                'line-opacity-transition': { duration: motionMs },
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'routes',
              type: 'line',
              source: 'routes',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': ['get', dark ? 'darkColor' : 'color'],
                'line-width': routeWidthExpression(),
                'line-opacity': initialPalette.routeOpacity,
                'line-opacity-transition': { duration: motionMs },
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'picked-route-arrows',
              type: 'symbol',
              source: 'routes',
              layout: {
                visibility: 'none',
                'symbol-placement': 'line',
                'symbol-spacing': 110,
                'icon-image': dark
                  ? 'route-chevron-dark'
                  : 'route-chevron-light',
                'icon-size': 0.72,
                'icon-keep-upright': false,
                'icon-rotation-alignment': 'map',
                'icon-pitch-alignment': 'map',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              },
              paint: {
                'icon-opacity': 0.9,
              },
            },
            labels,
          )

          // The selected bus's route ahead of it, with glow, casing, and direction chevrons.
          m.addSource('focus', { type: 'geojson', data: toGeoJSON([]) })
          m.addLayer(
            {
              id: 'route-ahead-glow',
              type: 'line',
              source: 'focus',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': ['get', 'darkColor'],
                'line-width': focusWidthExpression(11),
                'line-blur': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10,
                  5.5,
                  15,
                  8.5,
                  18.5,
                  12,
                ],
                'line-opacity': initialPalette.focusGlowOpacity,
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'route-ahead-casing',
              type: 'line',
              source: 'focus',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': routeCasingColor,
                'line-width': focusWidthExpression(3.5),
                'line-opacity': dark ? 0.55 : 0.92,
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'route-ahead',
              type: 'line',
              source: 'focus',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': ['get', dark ? 'darkColor' : 'color'],
                'line-width': focusWidthExpression(),
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'route-ahead-core',
              type: 'line',
              source: 'focus',
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: {
                'line-color': '#ffffff',
                'line-width': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10,
                  1.1,
                  14,
                  1.6,
                  18.5,
                  2.6,
                ],
                'line-blur': 0.6,
                'line-opacity': initialPalette.focusCoreOpacity,
              },
            },
            labels,
          )
          m.addLayer(
            {
              id: 'route-arrows',
              type: 'symbol',
              source: 'focus',
              layout: {
                'symbol-placement': 'line',
                'symbol-spacing': 85,
                'icon-image': 'route-chevron-light',
                'icon-size': 0.78,
                'icon-keep-upright': false,
                'icon-rotation-alignment': 'map',
                'icon-pitch-alignment': 'map',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              },
              paint: {
                'icon-opacity': 0.95,
              },
            },
            labels,
          )

          // Stops; the "Halte" chip shows or hides them.
          m.addSource('stops', { type: 'geojson', data: stopsToGeoJSON([]) })
          const halte = (
            yes: number | string,
            no: number | string,
          ): ExpressionSpecification => ['case', ['get', 'halte'], yes, no]
          const stopVis = showStopsRef.current ? 'visible' : 'none'
          m.addLayer(
            {
              id: 'stops',
              type: 'circle',
              source: 'stops',
              filter: [
                'any',
                ['get', 'halte'],
                ['>=', ['zoom'], BUS_STOP_ZOOM],
              ],
              layout: { visibility: stopVis },
              paint: {
                'circle-radius': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  11,
                  halte(2.5, 2),
                  16,
                  halte(7, 4),
                ],
                'circle-color': [
                  'step',
                  ['zoom'],
                  dark ? '#18202b' : '#ffffff',
                  HALTE_LABEL_ZOOM,
                  halte(halteColor, dark ? '#18202b' : '#ffffff'),
                ],
                'circle-stroke-color': [
                  'step',
                  ['zoom'],
                  halte(
                    dark ? '#94a3b8' : '#5f6368',
                    dark ? '#64748b' : '#6b7280',
                  ),
                  HALTE_LABEL_ZOOM,
                  halte(haloColor, dark ? '#94a3b8' : '#6b7280'),
                ],
                'circle-stroke-width': [
                  'step',
                  ['zoom'],
                  1.25,
                  HALTE_LABEL_ZOOM,
                  halte(2, 1.25),
                ],
              },
            },
            labels,
          )
          m.addLayer({
            id: 'stops-hit',
            type: 'circle',
            source: 'stops',
            filter: ['any', ['get', 'halte'], ['>=', ['zoom'], BUS_STOP_ZOOM]],
            layout: { visibility: stopVis },
            paint: { 'circle-radius': 14, 'circle-opacity': 0 },
          })
          m.addSource('stop-focus', { type: 'geojson', data: toGeoJSON([]) })
          m.addLayer({
            id: 'stop-focus',
            type: 'circle',
            source: 'stop-focus',
            paint: {
              'circle-radius': 12,
              'circle-color': halteColor,
              'circle-opacity': 0.18,
              'circle-stroke-color': halteColor,
              'circle-stroke-width': 2,
            },
          })
          m.addLayer({
            id: 'stop-label',
            type: 'symbol',
            source: 'stops',
            minzoom: HALTE_LABEL_ZOOM,
            filter: [
              'any',
              ['get', 'halte'],
              ['>=', ['zoom'], STOP_LABEL_ZOOM],
            ],
            layout: {
              visibility: stopVis,
              'text-field': ['get', 'name'],
              'text-font': [
                'case',
                ['get', 'halte'],
                ['literal', ['Noto Sans Bold']],
                ['literal', ['Noto Sans Regular']],
              ],
              'text-size': halte(12, 11),
              'text-max-width': 8,
              'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
              'text-radial-offset': 0.8,
              'symbol-sort-key': halte(0, 1),
            },
            paint: {
              'text-color': halte(stopTextColor, minorStopTextColor),
              'text-halo-color': haloColor,
              'text-halo-width': 1.5,
            },
          })

          // LRT and MRT stations keep a distinct rail marker style above Transjakarta stops.
          m.addSource('lrt-stops', {
            type: 'geojson',
            data: lrtStopsToGeoJSON([]),
          })
          const lrtStationStroke = dark ? '#e2e8f0' : '#1f2937'
          const mrtStationStroke = dark
            ? liftColorForDark('#CA2047')
            : '#CA2047'
          m.addLayer(
            {
              id: 'lrt-stops',
              type: 'circle',
              source: 'lrt-stops',
              layout: { visibility: stopVis },
              paint: {
                'circle-radius': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10,
                  4,
                  13,
                  5.5,
                  16,
                  7.5,
                ],
                'circle-color': initialPalette.stopFill,
                'circle-stroke-color': [
                  'case',
                  ['==', ['get', 'mode'], 'mrt'],
                  mrtStationStroke,
                  lrtStationStroke,
                ],
                'circle-stroke-width': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10,
                  2,
                  15,
                  3,
                ],
              },
            },
            labels,
          )
          m.addLayer({
            id: 'lrt-stops-hit',
            type: 'circle',
            source: 'lrt-stops',
            layout: { visibility: stopVis },
            paint: { 'circle-radius': 18, 'circle-opacity': 0 },
          })
          m.addLayer({
            id: 'lrt-stop-label',
            type: 'symbol',
            source: 'lrt-stops',
            minzoom: LRT_STATION_LABEL_ZOOM,
            layout: {
              visibility: stopVis,
              'text-field': ['get', 'name'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 12,
              'text-max-width': 9,
              'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
              'text-radial-offset': 0.9,
            },
            paint: {
              'text-color': initialPalette.stopText,
              'text-halo-color': initialPalette.labelHalo,
              'text-halo-width': 1.75,
            },
          })

          // Upcoming stops along the selected bus's route stay bright while others dim.
          m.addSource('focus-stops', { type: 'geojson', data: toGeoJSON([]) })
          m.addLayer({
            id: 'focus-stops',
            type: 'circle',
            source: 'focus-stops',
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                11,
                halte(3.5, 2.5),
                16,
                halte(6.5, 4.5),
              ],
              'circle-color': dark ? '#18202b' : '#ffffff',
              'circle-stroke-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-stroke-width': 2.5,
            },
          })
          m.addLayer({
            id: 'focus-stop-label',
            type: 'symbol',
            source: 'focus-stops',
            minzoom: 12.5,
            layout: {
              'text-field': ['get', 'name'],
              'text-font': ['literal', ['Noto Sans Regular']],
              'text-size': 11,
              'text-max-width': 8,
              'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
              'text-radial-offset': 0.85,
              'symbol-sort-key': 1,
            },
            paint: {
              'text-color': stopTextColor,
              'text-halo-color': haloColor,
              'text-halo-width': 1.75,
            },
          })

          // Distinct marker and label for the selected bus's next_stop_name.
          m.addSource('next-stop', { type: 'geojson', data: toGeoJSON([]) })
          m.addLayer({
            id: 'next-stop-ring',
            type: 'circle',
            source: 'next-stop',
            paint: {
              'circle-radius': 15,
              'circle-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-opacity': dark ? 0.34 : 0.22,
              'circle-blur': dark ? 0.45 : 0,
              'circle-stroke-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-stroke-width': 2,
            },
          })
          m.addLayer({
            id: 'next-stop-dot',
            type: 'circle',
            source: 'next-stop',
            paint: {
              'circle-radius': 7,
              'circle-color': dark ? '#18202b' : '#ffffff',
              'circle-stroke-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-stroke-width': 3.5,
            },
          })
          m.addLayer({
            id: 'next-stop-label',
            type: 'symbol',
            source: 'next-stop',
            layout: {
              'text-field': ['get', 'name'],
              'text-font': ['literal', ['Noto Sans Bold']],
              'text-size': 13,
              'text-max-width': 10,
              'text-anchor': 'bottom',
              'text-offset': [0, -1.25],
              'text-allow-overlap': true,
            },
            paint: {
              'text-color': stopTextColor,
              'text-halo-color': haloColor,
              'text-halo-width': 2.2,
            },
          })

          // How far off the user's location may be, drawn under the buses.
          m.addSource('user-accuracy', { type: 'geojson', data: toGeoJSON([]) })
          m.addLayer({
            id: 'user-accuracy',
            type: 'circle',
            source: 'user-accuracy',
            paint: {
              'circle-color': USER_COLOR,
              'circle-opacity': 0.12,
              'circle-stroke-color': USER_COLOR,
              'circle-stroke-opacity': 0.3,
              'circle-stroke-width': 1,
              'circle-pitch-alignment': 'map',
            },
          })
          if (lastAccuracyRef.current) {
            const { at, accuracy } = lastAccuracyRef.current
            m.getSource<GeoJSONSource>('user-accuracy')?.setData({
              type: 'Feature',
              properties: {},
              geometry: { type: 'Point', coordinates: at },
            })
            const r0 =
              accuracy / (M_PER_PX_Z0 * Math.cos((at[1] * Math.PI) / 180))
            m.setPaintProperty('user-accuracy', 'circle-radius', [
              'interpolate',
              ['exponential', 2],
              ['zoom'],
              0,
              r0,
              22,
              r0 * 2 ** 22,
            ])
          }

          // 2D GPS update glow fades out before 3D mode where Bus3DLayer draws the ground ring.
          m.addSource('pings', {
            type: 'geojson',
            data: busesToGeoJSON([]),
            promoteId: 'no',
          })
          m.addLayer({
            id: 'bus-ping',
            type: 'circle',
            source: 'pings',
            maxzoom: VEHICLE_3D_ZOOM[1],
            paint: {
              'circle-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-blur': PING_BLUR,
              'circle-pitch-alignment': 'map',
            },
          })
          // 2D moving trail ribbons behind LRT trains fade out across VEHICLE_3D_ZOOM.
          m.addSource('train-trails', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          })
          m.addLayer({
            id: 'train-trails-glow',
            type: 'line',
            source: 'train-trails',
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['get', 'darkColor'],
              'line-width': [
                'interpolate',
                ['linear'],
                ['get', 't'],
                0,
                9,
                1,
                2.5,
              ],
              'line-blur': 4,
              'line-opacity': 0,
            },
          })
          m.addLayer({
            id: 'train-trails',
            type: 'line',
            source: 'train-trails',
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['get', dark ? 'darkColor' : 'color'],
              'line-width': [
                'interpolate',
                ['linear'],
                ['get', 't'],
                0,
                4.5,
                1,
                1,
              ],
              'line-opacity': 0,
            },
          })
          const initialBuses = busesToGeoJSON([])
          if (busFeatures.current.size) {
            initialBuses.features = [...busFeatures.current.values()].map(
              (x) => x.feature,
            )
          }
          busData.current = initialBuses
          m.addSource('buses', {
            type: 'geojson',
            data: busData.current,
            promoteId: 'no',
          })
          m.addLayer({
            id: 'bus-glow',
            type: 'circle',
            source: 'buses',
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: {
              'circle-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                10,
                6,
                12,
                9,
                LABEL_ZOOM[0],
                14,
                LABEL_ZOOM[1],
                ['+', ['get', 'radius'], 9],
                VEHICLE_3D_ZOOM[0],
                ['+', ['get', 'radius'], 11],
              ],
              'circle-color': ['get', 'darkColor'],
              'circle-blur': 0.85,
              'circle-opacity': 0,
            },
          })
          m.addLayer({
            id: 'buses',
            type: 'circle',
            source: 'buses',
            maxzoom: LABEL_ZOOM[1],
            layout: {
              'circle-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                11,
                1.75,
                12,
                2.5,
                LABEL_ZOOM[0],
                5,
                LABEL_ZOOM[1],
                ['get', 'radius'],
              ],
              'circle-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-stroke-width': [
                'interpolate',
                ['linear'],
                ['zoom'],
                10,
                0.75,
                LABEL_ZOOM[1],
                2,
              ],
              'circle-stroke-color': initialPalette.busRim,
            },
          })
          const initialTrains = trainsToGeoJSON([])
          if (trainFeatures.current.size) {
            initialTrains.features = [...trainFeatures.current.values()].map(
              (x) => x.feature,
            )
          }
          trainData.current = initialTrains
          m.addSource('trains', {
            type: 'geojson',
            data: trainData.current,
            promoteId: 'no',
          })
          m.addLayer({
            id: 'train-glow',
            type: 'circle',
            source: 'trains',
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: { 'circle-sort-key': ['get', 'sortKey'] },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                10,
                9,
                11.5,
                14,
                12.8,
                ['+', ['get', 'radius'], 9],
              ],
              'circle-color': ['get', 'darkColor'],
              'circle-blur': 0.85,
              'circle-opacity': initialPalette.busGlowOpacity,
            },
          })
          m.addLayer({
            id: 'trains',
            type: 'circle',
            source: 'trains',
            maxzoom: 12.8,
            layout: { 'circle-sort-key': ['get', 'sortKey'] },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                10,
                4,
                11.5,
                6,
                12.8,
                ['get', 'radius'],
              ],
              'circle-color': ['get', dark ? 'darkColor' : 'color'],
              'circle-stroke-width': 2,
              'circle-stroke-color': initialPalette.busRim,
            },
          })
          const bus3D = createBus3DLayer(
            {
              forEachVehicle: (visit, visualScale) => {
                const now = performance.now()
                for (const entry of busFeatures.current.values()) {
                  const p = entry.feature.properties
                  const c = entry.feature.geometry.coordinates
                  const t0 = pings.current.get(p.no)
                  const pingProgress =
                    t0 !== undefined && now - t0 < PING_MS
                      ? Math.max(0, (now - t0) / PING_MS)
                      : 0
                  visit(
                    `bus:${p.no}`,
                    c[0],
                    c[1],
                    p.bearing,
                    p.color,
                    p.textColor,
                    p.label,
                    p.kind,
                    pingProgress,
                  )
                }
                const metrics = trackMetricsRef.current
                for (const entry of trainFeatures.current.values()) {
                  const p = entry.feature.properties
                  const t = entry.train
                  const c = entry.feature.geometry.coordinates
                  const track = resolveTrainTrack(t, metrics)
                  const isAtGrade = p.kind === 'krl' || p.kind === 'whoosh'
                  const carCount = isAtGrade
                    ? 8
                    : p.kind === 'lrt_jabodebek' || p.kind === 'mrt'
                      ? 6
                      : 2
                  const cars = sampleArticulatedCars(
                    [c[0], c[1]],
                    p.bearing,
                    track,
                    carCount,
                    visualScale,
                  )
                  const trainElevationFactor = isAtGrade
                    ? 0
                    : (cars[Math.floor(cars.length / 2)]?.elevationFactor ?? 1)
                  const trail =
                    t.vehicle_status === 'in_transit'
                      ? sampleRearTrail(
                          [c[0], c[1]],
                          p.bearing,
                          track,
                          carCount,
                          visualScale,
                          TRAIL_3D_POINTS,
                          TRAIL_3D_BASE_LENGTH_M * visualScale,
                        )
                      : undefined
                  visit(
                    `train:${p.no}`,
                    c[0],
                    c[1],
                    p.bearing,
                    p.color,
                    p.textColor,
                    p.label,
                    p.kind,
                    0,
                    cars,
                    trail,
                    trainElevationFactor,
                  )
                }
              },
            },
            {
              dimOpacity: followVehicleRef.current
                ? FOLLOW_DIM_BUS_3D_OPACITY
                : DIM_BUS_3D_OPACITY,
              occludedOutline: true,
            },
          )
          bus3D.setSelected(selected3DId(selectedVehicleRef.current))
          bus3D.setLighting(initialPalette.bus3d)
          bus3DRef.current = bus3D
          m.addLayer(bus3D.layer)
          m.addLayer({
            id: 'bus-heading',
            type: 'symbol',
            source: 'buses',
            minzoom: ARROW_ZOOM[0],
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: {
              'icon-image': busHeadingIconExpr(initialPalette.uiTone),
              'icon-rotate': ['get', 'bearing'],
              'icon-rotation-alignment': 'map',
              'icon-pitch-alignment': 'viewport',
              'icon-offset': [
                'interpolate',
                ['linear'],
                ['+', ['get', 'radius'], 5],
                0,
                ['literal', [0, 0]],
                100,
                ['literal', [0, -100]],
              ],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-z-order': 'source',
              'symbol-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'icon-opacity': fadeInOut(ARROW_ZOOM, VEHICLE_3D_ZOOM),
            },
          })
          m.addLayer({
            id: 'bus-badge',
            type: 'symbol',
            source: 'buses',
            minzoom: LABEL_FADE[0],
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: {
              'icon-image': busBadgeIconExpr(initialPalette.uiTone),
              'icon-size': [
                'interpolate',
                ['linear'],
                ['zoom'],
                LABEL_FADE[0],
                0.75,
                LABEL_FADE[1],
                1,
              ],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-z-order': 'source',
              'symbol-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'icon-opacity': fadeInOut(LABEL_FADE, VEHICLE_3D_ZOOM),
            },
          })
          m.addLayer({
            id: 'buses-hit',
            type: 'circle',
            source: 'buses',
            layout: {
              'circle-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                16,
                12,
                18,
                20,
                19,
                26,
              ],
              'circle-opacity': 0,
            },
          })
          // LRT badges and hit targets sit above street buses at transit interchanges.
          m.addLayer({
            id: 'train-heading',
            type: 'symbol',
            source: 'trains',
            minzoom: LRT_ARROW_ZOOM[0],
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: {
              'icon-image': busHeadingIconExpr(initialPalette.uiTone),
              'icon-rotate': ['get', 'bearing'],
              'icon-rotation-alignment': 'map',
              'icon-pitch-alignment': 'viewport',
              'icon-offset': [
                'interpolate',
                ['linear'],
                ['+', ['get', 'radius'], 5],
                0,
                ['literal', [0, 0]],
                100,
                ['literal', [0, -100]],
              ],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-z-order': 'source',
              'symbol-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'icon-opacity': fadeInOut(LRT_ARROW_ZOOM, VEHICLE_3D_ZOOM),
            },
          })
          m.addLayer({
            id: 'train-badge',
            type: 'symbol',
            source: 'trains',
            minzoom: LRT_LABEL_FADE[0],
            maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
            layout: {
              'icon-image': busBadgeIconExpr(initialPalette.uiTone),
              'icon-size': [
                'interpolate',
                ['linear'],
                ['zoom'],
                LRT_LABEL_FADE[0],
                0.78,
                LRT_LABEL_FADE[1],
                1,
              ],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-z-order': 'source',
              'symbol-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'icon-opacity': fadeInOut(LRT_LABEL_FADE, VEHICLE_3D_ZOOM),
            },
          })
          m.addLayer({
            id: 'trains-hit',
            type: 'circle',
            source: 'trains',
            layout: {
              'circle-sort-key': ['get', 'sortKey'],
            },
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                12,
                14,
                16,
                18,
                18,
                24,
                19,
                28,
              ],
              'circle-opacity': 0,
            },
          })
          // The city names sit where every route meets, so they go back on
          // top of the buses. Positron uses label_city*, dark uses place_city*.
          for (const id of [
            'label_city',
            'label_city_capital',
            'place_city',
            'place_city_large',
          ])
            if (m.getLayer(id)) m.moveLayer(id)
          const sel = selectedVehicleRef.current
          const initDim = followVehicleRef.current
            ? FOLLOW_DIM_BUS_OPACITY
            : DIM_BUS_OPACITY
          applyMapTimePalette(m, initialPalette, {
            hasSelectedBus: sel !== null,
            selectedBusId: sel?.kind === 'bus' ? sel.id : '__none__',
            hasPickedRoutes: pickedRef.current.size > 0,
            pickedRouteOpacity: PICKED_ROUTE_OPACITY,
            dimBusOpacity: initDim,
            bus3DZoom: VEHICLE_3D_ZOOM,
          })
          applyLrtLayerPalette(m, initialPalette, {
            hasSelection: sel !== null,
            selectedTrainId: sel?.kind === 'train' ? sel.id : null,
            dimOpacity: initDim,
          })
          setReady(true)
        }

        m.on('style.load', setupMapLayers)
        /** Opens a popup with `el` at `at` and returns it. */
        const popup = (
          at: Parameters<InstanceType<typeof Popup>['setLngLat']>[0],
          el: HTMLElement,
          offset = 0,
        ) =>
          attachCrispPopup(
            m,
            new Popup({ closeButton: false, maxWidth: '260px', offset })
              .setLngLat(at)
              .setDOMContent(el)
              .addTo(m),
          )
        let stopPopup: InstanceType<typeof Popup> | null = null
        let vehiclePopup: InstanceType<typeof Popup> | null = null
        let etaTimer: ReturnType<typeof setInterval> | null = null
        let etaCtrl: AbortController | null = null

        /** Cancels any active LRT station ETA fetch and periodic refresh timer. */
        const clearEtaRefresh = () => {
          if (etaTimer) {
            clearInterval(etaTimer)
            etaTimer = null
          }
          etaCtrl?.abort()
          etaCtrl = null
        }

        /** Collects unique buses and trains hit by a 3D balloon or hit-target circle. */
        const vehicleItemsAtPoint = (point: { x: number; y: number }) => {
          const seen = new Set<string>()
          const items: Array<VehiclePickerItem> = []
          const isDark = paletteRef.current.uiTone === 'dark'
          for (const rawId of bus3DRef.current?.hitTestBalloon(
            point.x,
            point.y,
          ) ?? []) {
            const parsed = parse3DId(rawId)
            if (!parsed) continue
            const key = `${parsed.kind}:${parsed.id}`
            if (seen.has(key)) continue
            if (parsed.kind === 'bus') {
              const entry = busFeatures.current.get(parsed.id)
              if (!entry) continue
              const p = entry.feature.properties
              seen.add(key)
              items.push({
                kind: 'bus',
                no: parsed.id,
                code: p.code,
                headsign: p.headsign,
                color: isDark ? p.darkColor : p.color,
                textColor: isDark ? p.darkTextColor : p.textColor,
              })
            } else {
              const entry = trainFeatures.current.get(parsed.id)
              if (!entry) continue
              const p = entry.feature.properties
              seen.add(key)
              items.push({
                kind: 'train',
                mode:
                  entry.train.mode ??
                  inferRailMode(entry.train.operator, entry.train.route_code),
                no: parsed.id,
                code: p.code,
                headsign: p.headsign,
                color: isDark ? p.darkColor : p.color,
                textColor: isDark ? p.darkTextColor : p.textColor,
              })
            }
          }
          const trainHits = m.getLayer('trains-hit')
            ? m.queryRenderedFeatures([point.x, point.y], {
                layers: ['trains-hit'],
              })
            : []
          for (const f of trainHits) {
            const p = f.properties
            const no = String(p.no ?? '')
            const key = `train:${no}`
            if (!no || seen.has(key)) continue
            seen.add(key)
            const rawMode = String(p.mode ?? '')
            const itemMode: RailMode =
              rawMode === 'mrt' ||
              rawMode === 'krl' ||
              rawMode === 'whoosh' ||
              rawMode === 'lrt'
                ? rawMode
                : inferRailMode(undefined, String(p.code ?? ''))
            items.push({
              kind: 'train',
              mode: itemMode,
              no,
              code: String(p.code ?? ''),
              headsign: String(p.headsign ?? ''),
              color: String((isDark ? p.darkColor : p.color) ?? '#555555'),
              textColor: String(
                (isDark ? p.darkTextColor : p.textColor) ?? '#ffffff',
              ),
            })
          }
          const busHits = m.getLayer('buses-hit')
            ? m.queryRenderedFeatures([point.x, point.y], {
                layers: ['buses-hit'],
              })
            : []
          for (const f of busHits) {
            const p = f.properties
            const no = String(p.no ?? '')
            const key = `bus:${no}`
            if (!no || seen.has(key)) continue
            seen.add(key)
            items.push({
              kind: 'bus',
              no,
              code: String(p.code ?? ''),
              headsign: String(p.headsign ?? ''),
              color: String((isDark ? p.darkColor : p.color) ?? '#555555'),
              textColor: String(
                (isDark ? p.darkTextColor : p.textColor) ?? '#ffffff',
              ),
            })
          }
          return items
        }
        m.on('click', 'routes', (e) => {
          if (suppressMapClickRef.current) return
          // A click on a vehicle, stop, or station over a route goes to it.
          if (vehicleItemsAtPoint(e.point).length) return
          if (
            m.getLayer('lrt-stops-hit') &&
            m.queryRenderedFeatures(e.point, { layers: ['lrt-stops-hit'] })
              .length
          )
            return
          if (
            m.getLayer('stops-hit') &&
            m.queryRenderedFeatures(e.point, { layers: ['stops-hit'] }).length
          )
            return
          const p = e.features?.[0]?.properties
          if (p) popup(e.lngLat, textCard(String(p.code), String(p.name)))
        })
        /** Highlights a Transjakarta stop on the map and opens its interactive route card popup. */
        const showStopPopup = (
          at: [number, number],
          name: string,
          halte: boolean,
          codes: Array<string>,
        ) => {
          vehiclePopup?.remove()
          vehiclePopup = null
          clearEtaRefresh()
          const focus = m.getSource<GeoJSONSource>('stop-focus')
          focus?.setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: at },
          })
          const targetName = normalizeStopName(name)
          let incoming = 0
          if (targetName) {
            for (const b of fleetRef.current.values()) {
              if (normalizeStopName(b.next_stop_name) === targetName) incoming++
            }
          }
          const opened = popup(
            at,
            stopCard(
              name,
              halte,
              codes,
              routesRef.current,
              incoming,
              paletteRef.current.uiTone === 'dark',
              (code) => {
                opened.remove()
                stopFollowVehicle()
                vehicleSheetOpenRef.current = true
                setVehicleSheetOpen(true)
                setSelectedVehicle(null)
                onRoutesChangeRef.current([code])
              },
            ),
            14,
          )
          stopPopup = opened
          opened.on('close', () => {
            if (stopPopup === opened) focus?.setData(toGeoJSON([]))
          })
        }
        /** Highlights a rail station and opens its live ETA card refreshed every 30s. */
        const showLrtStationPopup = (
          at: [number, number],
          stopId: string,
          name: string,
          operator: string,
          hasPid: boolean,
          codes: Array<string>,
          stationMode: RailMode = 'lrt',
          elevation?: 'elevated' | 'underground',
        ) => {
          vehiclePopup?.remove()
          vehiclePopup = null
          clearEtaRefresh()
          const focusSource = m.getSource<GeoJSONSource>('stop-focus')
          focusSource?.setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: at },
          })
          const { el, etaBox } = stationCard(
            name,
            operator,
            hasPid,
            codes,
            railRoutesRef.current,
            paletteRef.current.uiTone === 'dark',
            (code) => {
              opened.remove()
              stopFollowVehicle()
              vehicleSheetOpenRef.current = true
              setVehicleSheetOpen(true)
              setSelectedVehicle(null)
              onRoutesChangeRef.current([code])
            },
            stationMode,
            elevation,
          )
          const opened = popup(at, el, 14)
          stopPopup = opened
          const etaPrefix =
            stationMode === 'mrt'
              ? '/mrt'
              : stationMode === 'krl' || stationMode === 'whoosh'
                ? '/rail'
                : '/lrt'

          /** Fetches live station ETA and renders arrival rows inside the popup. */
          const loadEta = () => {
            etaCtrl?.abort()
            const ctrl = new AbortController()
            etaCtrl = ctrl
            fetch(
              `${API}${etaPrefix}/stops/${encodeURIComponent(stopId)}/eta`,
              {
                signal: ctrl.signal,
              },
            )
              .then((r) => (r.ok ? r.json() : Promise.reject(r)))
              .then((eta: StopEtaResponse) => {
                if (ctrl.signal.aborted || stopPopup !== opened) return
                renderStationEta(
                  etaBox,
                  eta,
                  paletteRef.current.uiTone === 'dark',
                  (trainId) => {
                    opened.remove()
                    focusSource?.setData(toGeoJSON([]))
                    stopFollowVehicle()
                    vehicleSheetOpenRef.current = true
                    setVehicleSheetOpen(true)
                    setSelectedVehicle({
                      kind: 'train',
                      id: trainId,
                      mode: stationMode,
                    })
                  },
                )
              })
              .catch(() => {
                if (ctrl.signal.aborted || stopPopup !== opened) return
                etaBox.replaceChildren()
                const err = document.createElement('p')
                err.className = 'stop-eta-status'
                err.textContent = 'Gagal memuat jadwal kedatangan.'
                etaBox.append(err)
              })
          }

          loadEta()
          etaTimer = setInterval(loadEta, ETA_REFRESH_MS)
          opened.on('close', () => {
            if (stopPopup === opened) {
              clearEtaRefresh()
              focusSource?.setData(toGeoJSON([]))
            }
          })
        }
        openStopPopupRef.current = (stop) => {
          showStopPopup(
            [stop.lon, stop.lat],
            stop.name,
            stop.type === 'halte',
            stop.routes,
          )
        }
        openLrtStationPopupRef.current = (stop) => {
          const stationMode: RailMode =
            stop.mode ?? inferRailMode(stop.operator, stop.routes[0], stop.type)
          showLrtStationPopup(
            [stop.lon, stop.lat],
            stop.stop_id,
            stop.name,
            stop.operator,
            stop.has_pid,
            stop.routes,
            stationMode,
            stop.elevation,
          )
        }
        m.on('click', 'lrt-stops-hit', (e) => {
          if (suppressMapClickRef.current) return
          if (vehicleItemsAtPoint(e.point).length) return
          const f = e.features?.[0]
          if (f?.geometry.type !== 'Point') return
          const stopId = String(f.properties.stop_id ?? '')
          if (!stopId) return
          const rawMode = String(f.properties.mode ?? '')
          const stationMode: RailMode =
            rawMode === 'mrt' ||
            rawMode === 'krl' ||
            rawMode === 'whoosh' ||
            rawMode === 'lrt'
              ? rawMode
              : inferRailMode(
                  String(f.properties.operator ?? ''),
                  String(f.properties.routes ?? '').split(',')[0],
                  String(f.properties.type ?? ''),
                )
          const rawElev = String(f.properties.elevation ?? '')
          const elevation =
            rawElev === 'elevated' || rawElev === 'underground'
              ? rawElev
              : undefined
          showLrtStationPopup(
            f.geometry.coordinates as [number, number],
            stopId,
            String(f.properties.name ?? ''),
            String(
              f.properties.operator ??
                (stationMode === 'mrt'
                  ? 'MRT Jakarta'
                  : stationMode === 'whoosh'
                    ? 'Whoosh'
                    : stationMode === 'krl'
                      ? 'KRL Commuter Line'
                      : 'LRT'),
            ),
            Boolean(f.properties.has_pid),
            String(f.properties.routes ?? '')
              .split(',')
              .filter(Boolean),
            stationMode,
            elevation,
          )
        })
        m.on('click', 'stops-hit', (e) => {
          if (suppressMapClickRef.current) return
          if (vehicleItemsAtPoint(e.point).length) return
          if (
            m.getLayer('lrt-stops-hit') &&
            m.queryRenderedFeatures(e.point, { layers: ['lrt-stops-hit'] })
              .length
          )
            return
          const f = e.features?.[0]
          if (f?.geometry.type !== 'Point') return
          showStopPopup(
            f.geometry.coordinates as [number, number],
            String(f.properties.name),
            Boolean(f.properties.halte),
            String(f.properties.routes).split(',').filter(Boolean),
          )
        })
        // Handle bus, train, and 3D balloon clicks together so overlapping hits fire once.
        m.on('click', (e) => {
          if (suppressMapClickRef.current) return
          setTab('map')
          const items = vehicleItemsAtPoint(e.point)
          if (!items.length) {
            vehiclePopup?.remove()
            vehiclePopup = null
            // On mobile while following, an empty map tap collapses the detail
            // sheet or leaves the compact follow bar active instead of exiting.
            if (!wideRef.current && followVehicleRef.current) {
              if (vehicleSheetOpenRef.current) minimizeVehicleSheet()
              return
            }
            stopFollowVehicle()
            vehicleSheetOpenRef.current = true
            setVehicleSheetOpen(true)
            setSelectedVehicle(null)
            return
          }
          vehiclePopup?.remove()
          vehiclePopup = null
          const pickItem = (item: {
            kind: 'bus' | 'train'
            mode?: RailMode
            no: string
          }) => {
            const cur = selectedVehicleRef.current
            if (cur && cur.kind === item.kind && cur.id === item.no) {
              if (!wideRef.current && !vehicleSheetOpenRef.current) {
                expandVehicleSheet()
              }
              return
            }
            stopFollowVehicle()
            vehicleSheetOpenRef.current = true
            setVehicleSheetOpen(true)
            setSelectedVehicle(
              item.kind === 'train'
                ? { kind: 'train', id: item.no, mode: item.mode ?? 'lrt' }
                : { kind: 'bus', id: item.no },
            )
          }
          if (items.length === 1) {
            pickItem(items[0])
            return
          }
          const opened = popup(
            e.lngLat,
            vehiclePickerCard(items, (item) => {
              opened.remove()
              pickItem(item)
            }),
            12,
          )
          vehiclePopup = opened
          opened.on('close', () => {
            if (vehiclePopup === opened) vehiclePopup = null
          })
        })
        m.on('zoomstart', () => {
          zoomingRef.current = true
        })
        m.on('zoomend', () => {
          zoomingRef.current = false
        })
        m.on('moveend', () => {
          if (followVehicleRef.current && !pitchAnimatingRef.current) {
            followSettledRef.current = true
          }
          // Flush only dirty buses that are now inside the viewport after pan/zoom finishes.
          const busSource = m.getSource<GeoJSONSource>('buses')
          const dirty = geoDirtyBusesRef.current
          if (!busSource || !dirty.size) return
          const curSel = selectedVehicleRef.current
          const selBusId = curSel?.kind === 'bus' ? curSel.id : null
          const b = m.getBounds()
          const minLng = b.getWest() - VIEWPORT_PAD_DEG
          const maxLng = b.getEast() + VIEWPORT_PAD_DEG
          const minLat = b.getSouth() - VIEWPORT_PAD_DEG
          const maxLat = b.getNorth() + VIEWPORT_PAD_DEG
          const updates: Array<GeoJSONFeatureDiff> = []
          for (const no of dirty) {
            const entry = busFeatures.current.get(no)
            if (!entry) {
              dirty.delete(no)
              continue
            }
            const c = entry.feature.geometry.coordinates
            if (
              no !== selBusId &&
              (c[0] < minLng || c[0] > maxLng || c[1] < minLat || c[1] > maxLat)
            ) {
              continue
            }
            dirty.delete(no)
            deferred3DBusesRef.current.delete(no)
            updates.push({
              id: no,
              newGeometry: { type: 'Point', coordinates: c },
              addOrUpdateProperties: [
                { key: 'bearing', value: entry.feature.properties.bearing },
              ],
            })
          }
          if (updates.length) void busSource.updateData({ update: updates })
        })
        const interactiveLayers = [
          'routes',
          'stops-hit',
          'lrt-stops-hit',
          'buses-hit',
          'trains-hit',
        ]
        const canvas = m.getCanvas()
        let hoverRaf = 0
        let lastHoverPoint: { x: number; y: number } | null = null
        let lastCursor = ''
        /** Runs at most one hover hit-test per animation frame and updates cursor only on change. */
        const flushHover = () => {
          hoverRaf = 0
          const pt = lastHoverPoint
          if (
            !pt ||
            pointerDownRef.current ||
            draggingRef.current ||
            zoomingRef.current
          ) {
            return
          }
          const hitBalloon =
            (bus3DRef.current?.hitTestBalloon(pt.x, pt.y).length ?? 0) > 0
          let hit = hitBalloon
          if (!hit) {
            const layers = interactiveLayers.filter((id) => m.getLayer(id))
            hit =
              layers.length > 0 &&
              m.queryRenderedFeatures([pt.x, pt.y], { layers }).length > 0
          }
          const nextCursor = hit ? 'pointer' : ''
          if (nextCursor !== lastCursor) {
            lastCursor = nextCursor
            canvas.style.cursor = nextCursor
          }
        }
        m.on('mousemove', (e) => {
          if (
            pointerDownRef.current ||
            draggingRef.current ||
            zoomingRef.current
          ) {
            return
          }
          lastHoverPoint = e.point
          if (hoverRaf === 0) {
            hoverRaf = requestAnimationFrame(flushHover)
          }
        })
        /** Tracks pointer gestures so drags never jump follow cameras or trigger clicks. */
        const onPointerDown = () => {
          pointerDownRef.current = true
          if (suppressClickTimerRef.current) {
            clearTimeout(suppressClickTimerRef.current)
            suppressClickTimerRef.current = null
          }
          suppressMapClickRef.current = false
        }
        /** Resumes follow camera updates once the pointer gesture finishes. */
        const onPointerUp = () => {
          pointerDownRef.current = false
          if (draggingRef.current || suppressMapClickRef.current) {
            markDragClickSuppressed(true)
          }
        }
        /** Lets the browser restore a dropped WebGL context and warns the user. */
        const onContextLost = (e: Event) => {
          e.preventDefault()
          setNotice(
            'Tampilan peta terganggu. Muat ulang halaman jika peta tetap kosong.',
          )
        }
        /** Clears the WebGL warning and redraws the map once the context returns. */
        const onContextRestored = () => {
          setNotice(null)
          m.triggerRepaint()
        }
        canvas.addEventListener('pointerdown', onPointerDown)
        window.addEventListener('pointerup', onPointerUp)
        window.addEventListener('pointercancel', onPointerUp)
        window.addEventListener('blur', onPointerUp)
        canvas.addEventListener('webglcontextlost', onContextLost)
        canvas.addEventListener('webglcontextrestored', onContextRestored)
        cleanupCanvas = () => {
          if (hoverRaf !== 0) {
            cancelAnimationFrame(hoverRaf)
            hoverRaf = 0
          }
          clearEtaRefresh()
          stopPopup?.remove()
          vehiclePopup?.remove()
          canvas.removeEventListener('pointerdown', onPointerDown)
          window.removeEventListener('pointerup', onPointerUp)
          window.removeEventListener('pointercancel', onPointerUp)
          window.removeEventListener('blur', onPointerUp)
          canvas.removeEventListener('webglcontextlost', onContextLost)
          canvas.removeEventListener('webglcontextrestored', onContextRestored)
        }
        map.current = m
      },
    )
    return () => {
      cancelled = true
      cancelAnimationFrame(frame.current)
      frame.current = 0
      cleanupCanvas?.()
      bus3DRef.current = null
      skyboxRef.current = null
      skyboxPaletteFnRef.current = null
      map.current?.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    skyboxRef.current?.setEnabled(followVehicle)
  }, [followVehicle, ready])

  useEffect(() => {
    if (!busFeedUrl) {
      fleetRef.current = new Map()
      glides.current.clear()
      activeBusGlidesRef.current.clear()
      geoDirtyBusesRef.current.clear()
      deferred3DBusesRef.current.clear()
      busFeatures.current.clear()
      busBearingsRef.current.clear()
      pings.current.clear()
      pingsWasEmptyRef.current = true
      ringsRef.current = { type: 'FeatureCollection', features: [] }
      busData.current = busesToGeoJSON([])
      const empty = { perRoute: new Map<string, number>(), shown: 0 }
      busCountsRef.current = empty
      setBusCounts(empty)
      setFeed('connecting')
      map.current?.getSource<GeoJSONSource>('buses')?.setData(busData.current)
      map.current?.getSource<GeoJSONSource>('pings')?.setData(busData.current)
      if (selectedVehicleRef.current?.kind === 'bus') {
        selectVehicle(null)
      }
      bus3DRef.current?.repaint()
      return
    }
    let es: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let closed = false
    /** Opens an EventSource for the Transjakarta bus feed and resets the connection fleet. */
    const connect = () => {
      clearTimeout(retry)
      retry = undefined
      es?.close()
      const fleet = new Map<string, Bus>()
      setFeed('connecting')
      const source = new EventSource(busFeedUrl)
      es = source
      source.onopen = () => {
        if (!closed && es === source) setFeed('open')
      }
      source.onmessage = (e) => {
        if (closed || es !== source) return
        let msg: {
          type: string
          buses?: Array<Bus>
          upsert?: Array<Partial<Bus> & { bus_body_no: string }>
          remove?: Array<string>
        }
        try {
          msg = JSON.parse(String(e.data)) as typeof msg
        } catch {
          return
        }
        if (msg.type === 'snapshot' && msg.buses) {
          fleet.clear()
          for (const b of msg.buses) fleet.set(b.bus_body_no, b)
        } else if (msg.type === 'delta') {
          for (const no of msg.remove ?? []) fleet.delete(no)
          for (const u of msg.upsert ?? []) {
            if (
              fleet.has(u.bus_body_no) &&
              ('raw_latitude' in u || 'raw_longitude' in u)
            )
              pings.current.set(u.bus_body_no, performance.now())
            fleet.set(u.bus_body_no, {
              ...fleet.get(u.bus_body_no),
              ...u,
            } as Bus)
          }
        } else return
        fleetRef.current = fleet
        syncBuses.current()
      }
      source.onerror = () => {
        if (closed || es !== source) return
        setFeed('closed')
        if (source.readyState === EventSource.CLOSED) {
          source.close()
          clearTimeout(retry)
          retry = setTimeout(connect, 3000)
        }
      }
    }
    /** Reconnects when the browser regains network connectivity. */
    const onOnline = () => {
      if (!closed && es?.readyState !== EventSource.OPEN) connect()
    }
    /** Reconnects when a hidden tab becomes visible again after a drop. */
    const onVisibility = () => {
      if (
        !closed &&
        document.visibilityState === 'visible' &&
        es?.readyState !== EventSource.OPEN
      )
        connect()
    }
    connect()
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      closed = true
      clearTimeout(retry)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      es?.close()
    }
  }, [busFeedUrl, selectVehicle])

  useEffect(() => {
    if (!lrtFeedUrl) {
      lrtFleetRef.current = new Map()
      lrtHasSnapshotRef.current = false
      setLrtHasSnapshot(false)
      setLrtFeed('connecting')
      if (
        selectedVehicleRef.current?.kind === 'train' &&
        selectedVehicleRef.current.mode === 'lrt'
      ) {
        selectVehicle(null)
      }
      syncTrains.current()
      return
    }
    let es: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let closed = false
    /** Opens an EventSource for /lrt/trains and starts from a clean snapshot map. */
    const connect = () => {
      clearTimeout(retry)
      retry = undefined
      es?.close()
      const fleet = new Map<string, LrtTrain>()
      setLrtFeed('connecting')
      lrtHasSnapshotRef.current = false
      setLrtHasSnapshot(false)
      const source = new EventSource(lrtFeedUrl)
      es = source
      source.onopen = () => {
        if (!closed && es === source) setLrtFeed('open')
      }
      source.onmessage = (e) => {
        if (closed || es !== source) return
        let msg: {
          type: string
          trains?: Array<LrtTrain>
          upsert?: Array<Partial<LrtTrain> & { train_id: string }>
          remove?: Array<string>
        }
        try {
          msg = JSON.parse(String(e.data)) as typeof msg
        } catch {
          return
        }
        if (msg.type === 'snapshot' && msg.trains) {
          fleet.clear()
          for (const t of msg.trains)
            fleet.set(t.train_id, { ...t, mode: 'lrt' })
          lrtHasSnapshotRef.current = true
          setLrtHasSnapshot(true)
        } else if (msg.type === 'delta') {
          for (const id of msg.remove ?? []) fleet.delete(id)
          for (const u of msg.upsert ?? []) {
            fleet.set(u.train_id, {
              ...fleet.get(u.train_id),
              ...u,
              mode: 'lrt',
            } as LrtTrain)
          }
        } else return
        lrtFleetRef.current = fleet
        syncTrains.current()
      }
      source.onerror = () => {
        if (closed || es !== source) return
        setLrtFeed('closed')
        if (source.readyState === EventSource.CLOSED) {
          source.close()
          clearTimeout(retry)
          retry = setTimeout(connect, 3000)
        }
      }
    }
    /** Reconnects when the browser regains network connectivity. */
    const onOnline = () => {
      if (!closed && es?.readyState !== EventSource.OPEN) connect()
    }
    /** Reconnects when a hidden tab becomes visible again after a drop. */
    const onVisibility = () => {
      if (
        !closed &&
        document.visibilityState === 'visible' &&
        es?.readyState !== EventSource.OPEN
      )
        connect()
    }
    connect()
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      closed = true
      clearTimeout(retry)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      es?.close()
    }
  }, [lrtFeedUrl, selectVehicle])

  useEffect(() => {
    if (!mrtFeedUrl) {
      mrtFleetRef.current = new Map()
      mrtHasSnapshotRef.current = false
      setMrtHasSnapshot(false)
      setMrtFeed('connecting')
      if (
        selectedVehicleRef.current?.kind === 'train' &&
        selectedVehicleRef.current.mode === 'mrt'
      ) {
        selectVehicle(null)
      }
      syncTrains.current()
      return
    }
    let es: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let closed = false
    /** Opens an EventSource for /mrt/trains and starts from a clean snapshot map. */
    const connect = () => {
      clearTimeout(retry)
      retry = undefined
      es?.close()
      const fleet = new Map<string, LrtTrain>()
      setMrtFeed('connecting')
      mrtHasSnapshotRef.current = false
      setMrtHasSnapshot(false)
      const source = new EventSource(mrtFeedUrl)
      es = source
      source.onopen = () => {
        if (!closed && es === source) setMrtFeed('open')
      }
      source.onmessage = (e) => {
        if (closed || es !== source) return
        let msg: {
          type: string
          trains?: Array<LrtTrain>
          upsert?: Array<Partial<LrtTrain> & { train_id: string }>
          remove?: Array<string>
        }
        try {
          msg = JSON.parse(String(e.data)) as typeof msg
        } catch {
          return
        }
        if (msg.type === 'snapshot' && msg.trains) {
          fleet.clear()
          for (const t of msg.trains)
            fleet.set(t.train_id, { ...t, mode: 'mrt' })
          mrtHasSnapshotRef.current = true
          setMrtHasSnapshot(true)
        } else if (msg.type === 'delta') {
          for (const id of msg.remove ?? []) fleet.delete(id)
          for (const u of msg.upsert ?? []) {
            fleet.set(u.train_id, {
              ...fleet.get(u.train_id),
              ...u,
              mode: 'mrt',
            } as LrtTrain)
          }
        } else return
        mrtFleetRef.current = fleet
        syncTrains.current()
      }
      source.onerror = () => {
        if (closed || es !== source) return
        setMrtFeed('closed')
        if (source.readyState === EventSource.CLOSED) {
          source.close()
          clearTimeout(retry)
          retry = setTimeout(connect, 3000)
        }
      }
    }
    /** Reconnects when the browser regains network connectivity. */
    const onOnline = () => {
      if (!closed && es?.readyState !== EventSource.OPEN) connect()
    }
    /** Reconnects when a hidden tab becomes visible again after a drop. */
    const onVisibility = () => {
      if (
        !closed &&
        document.visibilityState === 'visible' &&
        es?.readyState !== EventSource.OPEN
      )
        connect()
    }
    connect()
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      closed = true
      clearTimeout(retry)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      es?.close()
    }
  }, [mrtFeedUrl, selectVehicle])

  useEffect(() => {
    if (!railFeedUrl) {
      railFleetRef.current = new Map()
      trainHasSnapshotRef.current = false
      setTrainHasSnapshot(false)
      setTrainApiFeed('connecting')
      if (
        selectedVehicleRef.current?.kind === 'train' &&
        (selectedVehicleRef.current.mode === 'krl' ||
          selectedVehicleRef.current.mode === 'whoosh')
      ) {
        selectVehicle(null)
      }
      syncTrains.current()
      return
    }
    let es: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let closed = false
    /** Opens an EventSource for /rail/trains and starts from a clean snapshot map. */
    const connect = () => {
      clearTimeout(retry)
      retry = undefined
      es?.close()
      const fleet = new Map<string, LrtTrain>()
      setTrainApiFeed('connecting')
      trainHasSnapshotRef.current = false
      setTrainHasSnapshot(false)
      const source = new EventSource(railFeedUrl)
      es = source
      source.onopen = () => {
        if (!closed && es === source) setTrainApiFeed('open')
      }
      source.onmessage = (e) => {
        if (closed || es !== source) return
        let msg: {
          type: string
          trains?: Array<LrtTrain>
          upsert?: Array<Partial<LrtTrain> & { train_id: string }>
          remove?: Array<string>
        }
        try {
          msg = JSON.parse(String(e.data)) as typeof msg
        } catch {
          return
        }
        if (msg.type === 'snapshot' && msg.trains) {
          fleet.clear()
          for (const t of msg.trains) {
            fleet.set(t.train_id, {
              ...t,
              mode: inferRailMode(t.operator, t.route_code),
            })
          }
          trainHasSnapshotRef.current = true
          setTrainHasSnapshot(true)
        } else if (msg.type === 'delta') {
          for (const id of msg.remove ?? []) fleet.delete(id)
          for (const u of msg.upsert ?? []) {
            const prev = fleet.get(u.train_id)
            const merged = { ...prev, ...u } as LrtTrain
            fleet.set(u.train_id, {
              ...merged,
              mode: inferRailMode(merged.operator, merged.route_code),
            })
          }
        } else return
        railFleetRef.current = fleet
        syncTrains.current()
      }
      source.onerror = () => {
        if (closed || es !== source) return
        setTrainApiFeed('closed')
        if (source.readyState === EventSource.CLOSED) {
          source.close()
          clearTimeout(retry)
          retry = setTimeout(connect, 3000)
        }
      }
    }
    /** Reconnects when the browser regains network connectivity. */
    const onOnline = () => {
      if (!closed && es?.readyState !== EventSource.OPEN) connect()
    }
    /** Reconnects when a hidden tab becomes visible again after a drop. */
    const onVisibility = () => {
      if (
        !closed &&
        document.visibilityState === 'visible' &&
        es?.readyState !== EventSource.OPEN
      )
        connect()
    }
    connect()
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      closed = true
      clearTimeout(retry)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      es?.close()
    }
  }, [railFeedUrl, selectVehicle])

  // Picked routes currently loaded; picks from disabled services stay in the URL until re-enabled.
  const pickKey = routes.filter((c) => allRouteCodes.has(c)).join(',')
  const picked = useMemo(
    () => new Set(pickKey.split(',').filter(Boolean)),
    [pickKey],
  )
  const pickedRef = useRef(picked)
  pickedRef.current = picked
  const tjRouteCodesRef = useRef(tjRouteCodes)
  tjRouteCodesRef.current = tjRouteCodes
  const lrtRouteCodesRef = useRef(lrtRouteCodes)
  lrtRouteCodesRef.current = lrtRouteCodes
  const mrtRouteCodesRef = useRef(mrtRouteCodes)
  mrtRouteCodesRef.current = mrtRouteCodes
  const railRouteCodesRef = useRef(railRouteCodes)
  railRouteCodesRef.current = railRouteCodes
  const focusRef = useRef<{
    vehicle: SelectedVehicle | null
    color: string
    darkColor: string
    path: Array<[number, number]>
    tail: Array<[number, number]>
    upcomingStops: Array<RouteStop>
    nextStop: RouteStop | null
    lat: number
    lon: number
  }>({
    vehicle: null,
    color: '#555555',
    darkColor: liftColorForDark('#555555'),
    path: [],
    tail: [],
    upcomingStops: [],
    nextStop: null,
    lat: NaN,
    lon: NaN,
  })
  const focusGeoJsonRef = useRef<FeatureCollection>({
    type: 'FeatureCollection',
    features: [],
  })
  const ensureAnimLoop = useRef<() => void>(() => {})
  const syncBuses = useRef<() => void>(() => {})
  const syncTrains = useRef<() => void>(() => {})

  useEffect(() => {
    /** Pauses animation when hidden and flushes deferred SSE syncs on return. */
    const onVisibility = () => {
      if (document.hidden) {
        if (frame.current !== 0) {
          cancelAnimationFrame(frame.current)
          frame.current = 0
        }
        return
      }
      if (hiddenSyncPendingRef.current.buses) {
        hiddenSyncPendingRef.current.buses = false
        syncBuses.current()
      }
      if (hiddenSyncPendingRef.current.trains) {
        hiddenSyncPendingRef.current.trains = false
        syncTrains.current()
      }
      if (
        activeBusGlidesRef.current.size > 0 ||
        activeTrainGlidesRef.current.size > 0 ||
        pings.current.size > 0
      ) {
        ensureAnimLoop.current()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  /** Returns the current coordinates and bearing for the selected bus or train. */
  const getSelectedEntry = useCallback((): {
    coords: [number, number]
    bearing: number
  } | null => {
    const sel = selectedVehicleRef.current
    if (!sel) return null
    if (sel.kind === 'bus') {
      const entry = busFeatures.current.get(sel.id)
      if (!entry) return null
      return {
        coords: entry.feature.geometry.coordinates as [number, number],
        bearing: entry.feature.properties.bearing,
      }
    }
    const entry = trainFeatures.current.get(sel.id)
    if (!entry) return null
    return {
      coords: entry.feature.geometry.coordinates as [number, number],
      bearing: entry.feature.properties.bearing,
    }
  }, [])

  /** Writes focus line, upcoming stops, and next stop sources for the active vehicle. */
  const applyFocusTripSources = useCallback(
    (
      vehicle: SelectedVehicle,
      lon: number,
      lat: number,
      color: string,
      darkColor: string,
      trip: FocusTrip,
      drawnCoords?: [number, number],
    ) => {
      const focusPath: Array<[number, number]> = [[lon, lat], ...trip.tail]
      focusRef.current = {
        vehicle,
        color,
        darkColor,
        path: focusPath,
        tail: trip.tail,
        upcomingStops: trip.upcomingStops,
        nextStop: trip.nextStop,
        lat,
        lon,
      }
      const m = map.current
      m?.getSource<GeoJSONSource>('focus-stops')?.setData(
        focusStopsToGeoJSON(
          trip.upcomingStops,
          color,
          darkColor,
          trip.nextStop?.name ?? '',
        ),
      )
      m?.getSource<GeoJSONSource>('next-stop')?.setData(
        nextStopToGeoJSON(trip.nextStop, color, darkColor),
      )
      const initialFocusPath: Array<[number, number]> =
        drawnCoords && trip.tail.length > 0
          ? [drawnCoords, ...trip.tail]
          : focusPath
      focusGeoJsonRef.current = {
        type: 'FeatureCollection',
        features:
          initialFocusPath.length > 1
            ? [
                {
                  type: 'Feature',
                  properties: { color, darkColor },
                  geometry: {
                    type: 'LineString',
                    coordinates: initialFocusPath,
                  },
                },
              ]
            : [],
      }
      m?.getSource<GeoJSONSource>('focus')?.setData(focusGeoJsonRef.current)
    },
    [],
  )

  /** Clears the focus line, upcoming stops, and next stop ring when nothing is selected. */
  const clearFocusSources = useCallback(() => {
    focusRef.current = {
      vehicle: null,
      color: '#555555',
      darkColor: liftColorForDark('#555555'),
      path: [],
      tail: [],
      upcomingStops: [],
      nextStop: null,
      lat: NaN,
      lon: NaN,
    }
    focusGeoJsonRef.current = { type: 'FeatureCollection', features: [] }
    const m = map.current
    m?.getSource<GeoJSONSource>('focus')?.setData(focusGeoJsonRef.current)
    m?.getSource<GeoJSONSource>('focus-stops')?.setData(toGeoJSON([]))
    m?.getSource<GeoJSONSource>('next-stop')?.setData(toGeoJSON([]))
  }, [])

  /** Starts the shared animation loop when idle so buses and trains advance together. */
  ensureAnimLoop.current = () => {
    const m = map.current
    if (!m || frame.current !== 0 || document.hidden) return
    /** Advances active bus and LRT glides, trails, pings, and follow cameras in one frame. */
    function draw(t: number) {
      if (document.hidden) {
        frame.current = 0
        return
      }
      let busy = false
      const mm = map.current
      if (!mm) {
        frame.current = 0
        return
      }
      const still = reducedMotionRef.current
      const zoom = mm.getZoom()
      const in3D = zoom > VEHICLE_3D_ZOOM[1] + 0.05
      const allowGeoJsonFlush =
        !in3D || t - lastGeoJson3DRef.current >= GEOJSON_3D_THROTTLE_MS
      const bounds = mm.getBounds()
      const minLng = bounds.getWest() - VIEWPORT_PAD_DEG
      const maxLng = bounds.getEast() + VIEWPORT_PAD_DEG
      const minLat = bounds.getSouth() - VIEWPORT_PAD_DEG
      const maxLat = bounds.getNorth() + VIEWPORT_PAD_DEG
      const dt = Math.min(1000, Math.max(0, t - lastFrame.current))
      const turn = 1 - Math.exp(-dt / TURN_MS)
      lastFrame.current = t
      const sel = selectedVehicleRef.current
      const selBusId = sel?.kind === 'bus' ? sel.id : null
      const selTrainId = sel?.kind === 'train' ? sel.id : null
      const busUpdates: Array<GeoJSONFeatureDiff> = []
      const trainUpdates: Array<GeoJSONFeatureDiff> = []
      let anyMoved = false
      let trainsMoved = false
      let selectedMovedAt: Vec | null = null
      let selectedBearing: number | null = null

      for (const no of activeBusGlidesRef.current) {
        const entry = busFeatures.current.get(no)
        const g = glides.current.get(no)
        if (!entry || !g) {
          activeBusGlidesRef.current.delete(no)
          continue
        }
        const { at, heading } = glideAt(g, t)
        const prevCoords = entry.feature.geometry.coordinates
        const coordChanged =
          Math.abs(prevCoords[0] - at[0]) > 1e-7 ||
          Math.abs(prevCoords[1] - at[1]) > 1e-7
        const aim =
          heading ?? (g.moved ? g.h : (busBearingsRef.current.get(no) ?? g.h))
        const diff = ((aim - g.h + 540) % 360) - 180
        g.h = still ? aim : (g.h + diff * turn + 360) % 360
        const bearingChanged =
          Math.abs(entry.feature.properties.bearing - g.h) > 0.1
        if (coordChanged) {
          entry.feature.geometry.coordinates = at
          anyMoved = true
          if (no === selBusId) selectedMovedAt = at
        }
        if (bearingChanged) {
          entry.feature.properties.bearing = g.h
          anyMoved = true
        }
        if (no === selBusId) selectedBearing = g.h
        if (coordChanged || bearingChanged) {
          const inViewport =
            no === selBusId ||
            (at[0] >= minLng &&
              at[0] <= maxLng &&
              at[1] >= minLat &&
              at[1] <= maxLat)
          if (!inViewport) {
            geoDirtyBusesRef.current.add(no)
            deferred3DBusesRef.current.delete(no)
          } else if (allowGeoJsonFlush) {
            geoDirtyBusesRef.current.delete(no)
            deferred3DBusesRef.current.delete(no)
            busUpdates.push({
              id: no,
              ...(coordChanged
                ? { newGeometry: { type: 'Point', coordinates: at } }
                : {}),
              ...(bearingChanged
                ? { addOrUpdateProperties: [{ key: 'bearing', value: g.h }] }
                : {}),
            })
          } else {
            deferred3DBusesRef.current.add(no)
            geoDirtyBusesRef.current.delete(no)
          }
        }
        const stillActive = heading !== null || (!still && Math.abs(diff) > 0.5)
        if (stillActive) busy = true
        else activeBusGlidesRef.current.delete(no)
      }

      for (const id of activeTrainGlidesRef.current) {
        const entry = trainFeatures.current.get(id)
        const g = trainGlides.current.get(id)
        if (!entry || !g) {
          activeTrainGlidesRef.current.delete(id)
          continue
        }
        const { at, heading } = glideAt(g, t)
        const prevCoords = entry.feature.geometry.coordinates
        const coordChanged =
          Math.abs(prevCoords[0] - at[0]) > 1e-7 ||
          Math.abs(prevCoords[1] - at[1]) > 1e-7
        const aim =
          heading ?? (g.moved ? g.h : (trainBearingsRef.current.get(id) ?? g.h))
        const diff = ((aim - g.h + 540) % 360) - 180
        g.h = still ? aim : (g.h + diff * turn + 360) % 360
        const bearingChanged =
          Math.abs(entry.feature.properties.bearing - g.h) > 0.1
        if (coordChanged) {
          entry.feature.geometry.coordinates = at
          anyMoved = true
          trainsMoved = true
          if (id === selTrainId) selectedMovedAt = at
        }
        if (bearingChanged) {
          entry.feature.properties.bearing = g.h
          anyMoved = true
          trainsMoved = true
        }
        if (id === selTrainId) selectedBearing = g.h
        if (coordChanged || bearingChanged) {
          trainUpdates.push({
            id,
            ...(coordChanged
              ? { newGeometry: { type: 'Point', coordinates: at } }
              : {}),
            ...(bearingChanged
              ? { addOrUpdateProperties: [{ key: 'bearing', value: g.h }] }
              : {}),
          })
        }
        const stillActive = heading !== null || (!still && Math.abs(diff) > 0.5)
        if (stillActive) busy = true
        else activeTrainGlidesRef.current.delete(id)
      }

      // Flush in-viewport buses deferred by the 3D throttle without scanning off-screen dirty buses.
      if ((allowGeoJsonFlush || !busy) && deferred3DBusesRef.current.size > 0) {
        for (const no of deferred3DBusesRef.current) {
          deferred3DBusesRef.current.delete(no)
          const entry = busFeatures.current.get(no)
          if (!entry) continue
          const c = entry.feature.geometry.coordinates
          const inViewport =
            no === selBusId ||
            (c[0] >= minLng &&
              c[0] <= maxLng &&
              c[1] >= minLat &&
              c[1] <= maxLat)
          if (!inViewport) {
            geoDirtyBusesRef.current.add(no)
            continue
          }
          busUpdates.push({
            id: no,
            newGeometry: { type: 'Point', coordinates: c },
            addOrUpdateProperties: [
              { key: 'bearing', value: entry.feature.properties.bearing },
            ],
          })
        }
      }

      if (anyMoved) bus3DRef.current?.repaint()
      if (busUpdates.length) {
        if (in3D) lastGeoJson3DRef.current = t
        void mm.getSource<GeoJSONSource>('buses')?.updateData({
          update: busUpdates,
        })
      }
      if (trainUpdates.length) {
        void mm.getSource<GeoJSONSource>('trains')?.updateData({
          update: trainUpdates,
        })
      }
      if (trainsMoved) trainsDirtyTrailsRef.current = true
      if (
        trainsDirtyTrailsRef.current &&
        zoom < VEHICLE_3D_ZOOM[1] + 0.05 &&
        (!busy || t - lastTrailsFlushRef.current >= TRAIN_TRAILS_THROTTLE_MS)
      ) {
        trainsDirtyTrailsRef.current = false
        lastTrailsFlushRef.current = t
        mm.getSource<GeoJSONSource>('train-trails')?.setData(
          buildTrailsGeoJSON(
            trainFeatures.current.values(),
            trackMetricsRef.current,
          ),
        )
      }
      if (selectedMovedAt && focusRef.current.tail.length > 0) {
        const focusFeatures = focusGeoJsonRef.current.features
        if (
          focusFeatures.length > 0 &&
          focusFeatures[0].geometry.type === 'LineString'
        ) {
          focusFeatures[0].geometry.coordinates[0] = selectedMovedAt
          mm.getSource<GeoJSONSource>('focus')?.setData(focusGeoJsonRef.current)
        }
      }
      if (
        sel &&
        followVehicleRef.current &&
        followSettledRef.current &&
        !zoomingRef.current &&
        !rotatingRef.current &&
        !pointerDownRef.current &&
        !draggingRef.current
      ) {
        const coords =
          selectedMovedAt ??
          (sel.kind === 'bus'
            ? busFeatures.current.get(sel.id)?.feature.geometry.coordinates
            : trainFeatures.current.get(sel.id)?.feature.geometry.coordinates)
        const targetBearing =
          selectedBearing ??
          (sel.kind === 'bus'
            ? busFeatures.current.get(sel.id)?.feature.properties.bearing
            : trainFeatures.current.get(sel.id)?.feature.properties.bearing)
        if (coords && typeof targetBearing === 'number') {
          const selAt = coords as [number, number]
          if (followCameraRef.current === 'chase') {
            const curBearing = mm.getBearing()
            const bDiff = shortestAngleDelta(curBearing, targetBearing)
            const camTurn = still
              ? 1
              : 1 - Math.exp(-Math.min(64, dt) / CAMERA_TURN_MS)
            const nextBearing =
              Math.abs(bDiff) < 0.05
                ? targetBearing
                : curBearing + bDiff * camTurn
            if (selectedMovedAt || Math.abs(bDiff) >= 0.05) {
              mm.jumpTo({ center: selAt, bearing: nextBearing })
            }
            busy ||= Math.abs(bDiff) > FOLLOW_HEADING_STOP_EPS
          } else if (selectedMovedAt) {
            mm.jumpTo({ center: selAt })
          }
        }
      }
      const rings = ringsRef.current
      if (rings.features.length) {
        if (zoom < VEHICLE_3D_ZOOM[1]) {
          const ringUpdates: Array<GeoJSONFeatureDiff> = []
          for (const rf of rings.features) {
            const bf = busFeatures.current.get(rf.properties.no)?.feature
            if (!bf) continue
            const c = bf.geometry.coordinates
            if (
              rf.geometry.coordinates[0] !== c[0] ||
              rf.geometry.coordinates[1] !== c[1]
            ) {
              rf.geometry.coordinates = c
              ringUpdates.push({
                id: rf.properties.no,
                newGeometry: { type: 'Point', coordinates: c },
              })
            }
          }
          if (ringUpdates.length) {
            void mm.getSource<GeoJSONSource>('pings')?.updateData({
              update: ringUpdates,
            })
          }
          const { radius, opacity } = pingPaint(t)
          if (mm.getLayer('bus-ping')) {
            mm.setPaintProperty('bus-ping', 'circle-radius', radius)
            mm.setPaintProperty('bus-ping', 'circle-opacity', opacity)
          }
        }
        let hasActivePing = false
        for (const t0 of pings.current.values()) {
          if (t - t0 < PING_MS) {
            hasActivePing = true
            break
          }
        }
        busy ||= hasActivePing
      }
      frame.current = busy ? requestAnimationFrame(draw) : 0
    }
    lastFrame.current = performance.now()
    frame.current = requestAnimationFrame(draw)
  }

  /** Syncs the live Transjakarta fleet to counts, the focus line, and MapLibre via updateData. */
  syncBuses.current = () => {
    if (document.hidden) {
      hiddenSyncPendingRef.current.buses = true
      return
    }
    const codes = tjRouteCodesRef.current
    const pick = pickedRef.current
    const perRoute = new Map<string, number>()
    const shown: Array<Bus> = []
    for (const b of fleetRef.current.values()) {
      if (!codes.has(b.route_code)) continue
      if (!Number.isFinite(b.latitude) || !Number.isFinite(b.longitude)) {
        continue
      }
      perRoute.set(b.route_code, (perRoute.get(b.route_code) ?? 0) + 1)
      if (!pick.size || pick.has(b.route_code)) shown.push(b)
    }
    if (
      shown.length !== busCountsRef.current.shown ||
      !sameCounts(perRoute, busCountsRef.current.perRoute)
    ) {
      const next = { perRoute, shown: shown.length }
      busCountsRef.current = next
      setBusCounts(next)
    }

    const sel = selectedVehicleRef.current
    const selBusId = sel?.kind === 'bus' ? sel.id : null
    const focusBus = selBusId
      ? shown.find((b) => b.bus_body_no === selBusId)
      : undefined
    const focusTripData = focusBus
      ? focusTrip(focusBus, routeIndexRef.current)
      : null

    const still = reducedMotionRef.current
    const now = performance.now()
    const seen = new Set<string>()
    const add: Array<BusFeature> = []
    const update: Array<GeoJSONFeatureDiff> = []
    const remove: Array<string> = []
    const bearings = new Map<string, number>()

    for (const bus of shown) {
      const no = bus.bus_body_no
      seen.add(no)
      const bearing = Number.isFinite(bus.bearing) ? bus.bearing : 0
      bearings.set(no, bearing)
      const to: Vec = [bus.longitude, bus.latitude]
      const k = Math.cos((bus.latitude * Math.PI) / 180)
      const g = glides.current.get(no)
      const last = g?.path[g.path.length - 1]
      const posChanged = !g || last![0] !== to[0] || last![1] !== to[1]
      if (posChanged) {
        const at = g ? glideAt(g, now).at : to
        const gap = g ? now - g.t0 : 0
        const iv =
          gap >= GAP_RANGE[0] && gap <= GAP_RANGE[1]
            ? g!.iv
              ? g!.iv * 0.65 + gap * 0.35
              : gap
            : (g?.iv ?? 0)
        const d = metres(at, to, k)
        const jump =
          still ||
          d > JUMP_M ||
          (d > 250 && d / Math.max(1, gap / 1000) > JUMP_SPEED)
        const dir = jump
          ? undefined
          : vehicleDirection(bus, routeIndexRef.current)
        const line = dir?.lonLatPath ?? null
        glides.current.set(
          no,
          makeGlide(jump ? [to] : glidePath(at, to, line, k), k, {
            t0: now,
            ms: jump
              ? 0
              : Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, iv || GLIDE_MS)),
            iv,
            h: g?.h ?? bearing,
            moved: (g?.moved ?? false) || (!jump && d > 3),
          }),
        )
      }
      const g2 = glides.current.get(no)!
      if (
        posChanged ||
        (!g2.moved && Math.abs(shortestAngleDelta(g2.h, bearing)) > 0.5)
      ) {
        activeBusGlidesRef.current.add(no)
      }
      const at = glideAt(g2, now).at
      const existing = busFeatures.current.get(no)
      if (!existing) {
        const feature = busFeature(bus)
        feature.geometry.coordinates = at
        feature.properties.bearing = g2.h
        busFeatures.current.set(no, { feature, bus })
        geoDirtyBusesRef.current.delete(no)
        deferred3DBusesRef.current.delete(no)
        add.push(feature)
      } else {
        const prevBus = existing.bus
        const prevCoords = existing.feature.geometry.coordinates
        const coordChanged =
          Math.abs(prevCoords[0] - at[0]) > 1e-7 ||
          Math.abs(prevCoords[1] - at[1]) > 1e-7
        if (coordChanged) existing.feature.geometry.coordinates = at
        const propDiffs: Array<{ key: string; value: unknown }> = []
        if (prevBus.route_code !== bus.route_code) {
          const size = markerSize(bus.route_code)
          Object.assign(existing.feature.properties, {
            code: bus.route_code,
            ...size,
          })
          propDiffs.push(
            { key: 'code', value: bus.route_code },
            { key: 'label', value: size.label },
            { key: 'textSize', value: size.textSize },
            { key: 'radius', value: size.radius },
          )
        }
        if (
          prevBus.type !== bus.type ||
          prevBus.route_code !== bus.route_code
        ) {
          const kind = classifyVehicle(bus.type, bus.route_code)
          if (existing.feature.properties.kind !== kind) {
            existing.feature.properties.kind = kind
            propDiffs.push({ key: 'kind', value: kind })
          }
        }
        if (prevBus.trip_headsign !== bus.trip_headsign) {
          existing.feature.properties.headsign = bus.trip_headsign
          propDiffs.push({ key: 'headsign', value: bus.trip_headsign })
        }
        if (prevBus.next_stop_name !== bus.next_stop_name) {
          existing.feature.properties.next = bus.next_stop_name
          propDiffs.push({ key: 'next', value: bus.next_stop_name })
        }
        if (prevBus.route_color !== bus.route_color) {
          const color = `#${bus.route_color || '555555'}`
          const darkColor = liftColorForDark(color)
          const darkTextColor = contrastTextForHex(darkColor)
          existing.feature.properties.color = color
          existing.feature.properties.darkColor = darkColor
          existing.feature.properties.darkTextColor = darkTextColor
          propDiffs.push(
            { key: 'color', value: color },
            { key: 'darkColor', value: darkColor },
            { key: 'darkTextColor', value: darkTextColor },
          )
        }
        if (prevBus.route_text_color !== bus.route_text_color) {
          const textColor = `#${bus.route_text_color || 'ffffff'}`
          existing.feature.properties.textColor = textColor
          propDiffs.push({ key: 'textColor', value: textColor })
        }
        if (Math.abs(existing.feature.properties.bearing - g2.h) > 0.1) {
          existing.feature.properties.bearing = g2.h
          propDiffs.push({ key: 'bearing', value: g2.h })
        }
        existing.bus = bus
        if (coordChanged || propDiffs.length) {
          update.push({
            id: no,
            ...(coordChanged
              ? { newGeometry: { type: 'Point', coordinates: at } }
              : {}),
            ...(propDiffs.length ? { addOrUpdateProperties: propDiffs } : {}),
          })
        }
      }
    }

    busBearingsRef.current = bearings
    for (const no of glides.current.keys())
      if (!seen.has(no)) glides.current.delete(no)
    for (const no of busFeatures.current.keys()) {
      if (!seen.has(no)) {
        busFeatures.current.delete(no)
        activeBusGlidesRef.current.delete(no)
        geoDirtyBusesRef.current.delete(no)
        deferred3DBusesRef.current.delete(no)
        remove.push(no)
      }
    }
    if (
      followVehicleRef.current &&
      selBusId &&
      !busFeatures.current.has(selBusId)
    ) {
      stopFollowVehicle()
    }
    const m = map.current
    const busSource = m?.getSource<GeoJSONSource>('buses')
    if (busSource && (add.length || remove.length || update.length)) {
      void busSource.updateData({
        ...(add.length ? { add } : {}),
        ...(remove.length ? { remove } : {}),
        ...(update.length ? { update } : {}),
      })
      bus3DRef.current?.repaint()
    }
    if (selBusId && focusBus && focusTripData) {
      const focusColor = `#${focusBus.route_color || '555555'}`
      const focusEntry = busFeatures.current.get(selBusId)
      applyFocusTripSources(
        { kind: 'bus', id: selBusId },
        focusBus.longitude,
        focusBus.latitude,
        focusColor,
        liftColorForDark(focusColor),
        focusTripData,
        focusEntry?.feature.geometry.coordinates as
          [number, number] | undefined,
      )
    } else if (selBusId) {
      clearFocusSources()
    } else if (!sel) {
      clearFocusSources()
    }

    for (const [no, t0] of pings.current)
      if (now - t0 >= PING_MS || still) pings.current.delete(no)
    const hasPings = pings.current.size > 0
    if (hasPings || !pingsWasEmptyRef.current) {
      const ringFeatures: Array<
        Feature<Point, BusProperties & { t0: number }>
      > = []
      if (hasPings) {
        for (const [no, t0] of pings.current) {
          const entry = busFeatures.current.get(no)
          if (!entry) continue
          const f = entry.feature
          ringFeatures.push({
            type: 'Feature',
            properties: { ...f.properties, t0 },
            geometry: {
              type: 'Point',
              coordinates: [
                f.geometry.coordinates[0],
                f.geometry.coordinates[1],
              ],
            },
          })
        }
      }
      const rings: FeatureCollection<Point, BusProperties & { t0: number }> = {
        type: 'FeatureCollection',
        features: ringFeatures,
      }
      ringsRef.current = rings
      m?.getSource<GeoJSONSource>('pings')?.setData(rings)
      pingsWasEmptyRef.current = ringFeatures.length === 0
    }
    ensureAnimLoop.current()
  }

  /** Syncs live LRT, MRT, KRL, and Whoosh fleets to counts, trails, focus line, and MapLibre via updateData. */
  syncTrains.current = () => {
    if (document.hidden) {
      hiddenSyncPendingRef.current.trains = true
      return
    }
    const lrtCodes = lrtRouteCodesRef.current
    const mrtCodes = mrtRouteCodesRef.current
    const trainCodes = railRouteCodesRef.current
    const pick = pickedRef.current
    const perRoute = new Map<string, number>()
    const shown: Array<LrtTrain> = []
    for (const [fleet, codes, defaultMode] of [
      [lrtFleetRef.current, lrtCodes, 'lrt'],
      [mrtFleetRef.current, mrtCodes, 'mrt'],
      [railFleetRef.current, trainCodes, 'krl'],
    ] as const) {
      for (const t of fleet.values()) {
        if (!codes.has(t.route_code)) continue
        if (!Number.isFinite(t.latitude) || !Number.isFinite(t.longitude)) {
          continue
        }
        perRoute.set(t.route_code, (perRoute.get(t.route_code) ?? 0) + 1)
        if (!pick.size || pick.has(t.route_code)) {
          shown.push(
            t.mode
              ? t
              : {
                  ...t,
                  mode:
                    defaultMode === 'krl'
                      ? inferRailMode(t.operator, t.route_code)
                      : defaultMode,
                },
          )
        }
      }
    }
    if (
      shown.length !== trainCountsRef.current.shown ||
      !sameCounts(perRoute, trainCountsRef.current.perRoute)
    ) {
      const next = { perRoute, shown: shown.length }
      trainCountsRef.current = next
      setTrainCounts(next)
    }

    const sel = selectedVehicleRef.current
    const selTrainId = sel?.kind === 'train' ? sel.id : null
    const focusTrain = selTrainId
      ? shown.find((t) => t.train_id === selTrainId)
      : undefined
    const selSnapshotReady =
      sel?.kind === 'train' &&
      (sel.mode === 'mrt'
        ? mrtHasSnapshotRef.current
        : sel.mode === 'krl' || sel.mode === 'whoosh'
          ? trainHasSnapshotRef.current
          : lrtHasSnapshotRef.current)
    if (
      selTrainId &&
      selSnapshotReady &&
      !focusTrain &&
      followVehicleRef.current
    ) {
      stopFollowVehicle()
    }
    const focusTripData = focusTrain
      ? focusTrip(focusTrain, railRouteIndexRef.current)
      : null

    const still = reducedMotionRef.current
    const now = performance.now()
    const seen = new Set<string>()
    const add: Array<TrainFeature> = []
    const update: Array<GeoJSONFeatureDiff> = []
    const remove: Array<string> = []
    const bearings = new Map<string, number>()

    for (const train of shown) {
      const id = train.train_id
      seen.add(id)
      const bearing = Number.isFinite(train.bearing) ? train.bearing : 0
      bearings.set(id, bearing)
      const to: Vec = [train.longitude, train.latitude]
      const k = Math.cos((train.latitude * Math.PI) / 180)
      const g = trainGlides.current.get(id)
      const last = g?.path[g.path.length - 1]
      const posChanged = !g || last![0] !== to[0] || last![1] !== to[1]
      if (posChanged) {
        const at = g ? glideAt(g, now).at : to
        const gap = g ? now - g.t0 : 0
        const iv =
          gap >= GAP_RANGE[0] && gap <= 10_000
            ? g!.iv
              ? g!.iv * 0.65 + gap * 0.35
              : gap
            : (g?.iv ?? 0)
        const d = metres(at, to, k)
        const jump =
          still ||
          d > JUMP_M ||
          (d > 250 && d / Math.max(1, gap / 1000) > LRT_JUMP_SPEED)
        const dir = jump
          ? undefined
          : vehicleDirection(train, railRouteIndexRef.current)
        const line = dir?.lonLatPath ?? null
        trainGlides.current.set(
          id,
          makeGlide(
            jump ? [to] : glidePath(at, to, line, k, LRT_SNAP_M, 160),
            k,
            {
              t0: now,
              ms: jump
                ? 0
                : Math.min(
                    LRT_GLIDE_MAX_MS,
                    Math.max(LRT_GLIDE_MIN_MS, iv || LRT_GLIDE_MS),
                  ),
              iv,
              h: g?.h ?? bearing,
              moved: (g?.moved ?? false) || (!jump && d > 3),
            },
          ),
        )
      }
      const g2 = trainGlides.current.get(id)!
      if (
        posChanged ||
        (!g2.moved && Math.abs(shortestAngleDelta(g2.h, bearing)) > 0.5)
      ) {
        activeTrainGlidesRef.current.add(id)
      }
      const at = glideAt(g2, now).at
      const existing = trainFeatures.current.get(id)
      if (!existing) {
        const feature = trainFeature(train)
        feature.geometry.coordinates = at
        feature.properties.bearing = g2.h
        trainFeatures.current.set(id, { feature, train })
        add.push(feature)
      } else {
        const prev = existing.train
        const prevCoords = existing.feature.geometry.coordinates
        const coordChanged =
          Math.abs(prevCoords[0] - at[0]) > 1e-7 ||
          Math.abs(prevCoords[1] - at[1]) > 1e-7
        if (coordChanged) existing.feature.geometry.coordinates = at
        const propDiffs: Array<{ key: string; value: unknown }> = []
        if (prev.route_code !== train.route_code || prev.mode !== train.mode) {
          const mode: RailMode =
            train.mode ?? inferRailMode(train.operator, train.route_code)
          const metrics = lrtBadgeMetrics(train.route_code)
          const vehicleType =
            mode === 'whoosh'
              ? 'Whoosh'
              : mode === 'krl'
                ? 'KRL'
                : mode === 'mrt'
                  ? 'MRT'
                  : 'LRT'
          const nextKind = classifyVehicle(vehicleType, train.route_code)
          Object.assign(existing.feature.properties, {
            code: train.route_code,
            label: train.route_code,
            kind: nextKind,
            mode,
            ...metrics,
          })
          propDiffs.push(
            { key: 'code', value: train.route_code },
            { key: 'label', value: train.route_code },
            { key: 'kind', value: nextKind },
            { key: 'mode', value: mode },
            { key: 'textSize', value: metrics.textSize },
            { key: 'radius', value: metrics.radius },
          )
        }
        if (prev.trip_headsign !== train.trip_headsign) {
          existing.feature.properties.headsign = train.trip_headsign
          propDiffs.push({ key: 'headsign', value: train.trip_headsign })
        }
        if (prev.next_stop_name !== train.next_stop_name) {
          existing.feature.properties.next = train.next_stop_name
          propDiffs.push({ key: 'next', value: train.next_stop_name })
        }
        if (prev.route_color !== train.route_color) {
          const color = hexColor(train.route_color, '555555')
          const darkColor = liftColorForDark(color)
          const darkTextColor = contrastTextForHex(darkColor)
          existing.feature.properties.color = color
          existing.feature.properties.darkColor = darkColor
          existing.feature.properties.darkTextColor = darkTextColor
          propDiffs.push(
            { key: 'color', value: color },
            { key: 'darkColor', value: darkColor },
            { key: 'darkTextColor', value: darkTextColor },
          )
        }
        if (prev.route_text_color !== train.route_text_color) {
          const textColor = hexColor(train.route_text_color, 'ffffff')
          existing.feature.properties.textColor = textColor
          propDiffs.push({ key: 'textColor', value: textColor })
        }
        if (Math.abs(existing.feature.properties.bearing - g2.h) > 0.1) {
          existing.feature.properties.bearing = g2.h
          propDiffs.push({ key: 'bearing', value: g2.h })
        }
        existing.train = train
        if (coordChanged || propDiffs.length) {
          update.push({
            id,
            ...(coordChanged
              ? { newGeometry: { type: 'Point', coordinates: at } }
              : {}),
            ...(propDiffs.length ? { addOrUpdateProperties: propDiffs } : {}),
          })
        }
      }
    }

    trainBearingsRef.current = bearings
    for (const id of trainGlides.current.keys())
      if (!seen.has(id)) trainGlides.current.delete(id)
    for (const id of trainFeatures.current.keys()) {
      if (!seen.has(id)) {
        trainFeatures.current.delete(id)
        activeTrainGlidesRef.current.delete(id)
        remove.push(id)
      }
    }
    const m = map.current
    const trainSource = m?.getSource<GeoJSONSource>('trains')
    if (trainSource && (add.length || remove.length || update.length)) {
      void trainSource.updateData({
        ...(add.length ? { add } : {}),
        ...(remove.length ? { remove } : {}),
        ...(update.length ? { update } : {}),
      })
      bus3DRef.current?.repaint()
    }
    if (m && m.getZoom() < VEHICLE_3D_ZOOM[1] + 0.05) {
      m.getSource<GeoJSONSource>('train-trails')?.setData(
        buildTrailsGeoJSON(
          trainFeatures.current.values(),
          trackMetricsRef.current,
        ),
      )
    }
    if (selTrainId && focusTrain && focusTripData) {
      const focusColor = hexColor(focusTrain.route_color, '555555')
      const focusEntry = trainFeatures.current.get(selTrainId)
      applyFocusTripSources(
        {
          kind: 'train',
          id: selTrainId,
          mode:
            focusTrain.mode ??
            inferRailMode(focusTrain.operator, focusTrain.route_code),
        },
        focusTrain.longitude,
        focusTrain.latitude,
        focusColor,
        liftColorForDark(focusColor),
        focusTripData,
        focusEntry?.feature.geometry.coordinates as
          [number, number] | undefined,
      )
    } else if (selTrainId) {
      clearFocusSources()
    } else if (!sel) {
      clearFocusSources()
    }
    ensureAnimLoop.current()
  }

  useEffect(() => {
    syncBuses.current()
  }, [ready, tjRouteCodes, pickKey, selectedKey])

  useEffect(() => {
    syncTrains.current()
  }, [
    ready,
    lrtRouteCodes,
    mrtRouteCodes,
    railRouteCodes,
    pickKey,
    selectedKey,
  ])

  const { perRoute: tjPerRoute, shown: shownBusCount } = busCounts
  const { perRoute: lrtPerRoute, shown: shownTrainCount } = trainCounts

  // Fade every other route, vehicle, and stop while one bus or train is selected.
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const hasSel = selectedVehicle !== null
    const selBusId = selectedVehicle?.kind === 'bus' ? selectedVehicle.id : null
    const selTrainId =
      selectedVehicle?.kind === 'train' ? selectedVehicle.id : null
    const dimOpacity = followVehicle ? FOLLOW_DIM_BUS_OPACITY : DIM_BUS_OPACITY
    const dim3DOpacity = followVehicle
      ? FOLLOW_DIM_BUS_3D_OPACITY
      : DIM_BUS_3D_OPACITY
    const busOn: ExpressionSpecification = ['==', ['get', 'no'], selBusId ?? '']
    const busDim: number | ExpressionSpecification = hasSel
      ? selBusId
        ? ['case', busOn, 1, dimOpacity]
        : dimOpacity
      : 1
    const trainOn: ExpressionSpecification = [
      '==',
      ['get', 'no'],
      selTrainId ?? '',
    ]
    const trainDim: number | ExpressionSpecification = hasSel
      ? selTrainId
        ? ['case', trainOn, 1, dimOpacity]
        : dimOpacity
      : 1
    const hasPick = picked.size > 0
    applyRouteAndBusGlow(m, paletteRef.current, {
      hasSelectedBus: hasSel,
      selectedBusId: selBusId ?? '__none__',
      hasPickedRoutes: hasPick,
      pickedRouteOpacity: PICKED_ROUTE_OPACITY,
      dimBusOpacity: dimOpacity,
      bus3DZoom: VEHICLE_3D_ZOOM,
    })
    applyLrtLayerPalette(m, paletteRef.current, {
      hasSelection: hasSel,
      selectedTrainId: selTrainId,
      dimOpacity,
    })
    if (m.getLayer('picked-route-arrows')) {
      m.setLayoutProperty(
        'picked-route-arrows',
        'visibility',
        hasPick && picked.size <= 3 && !hasSel ? 'visible' : 'none',
      )
    }
    m.setPaintProperty('buses', 'circle-opacity', busDim)
    m.setPaintProperty('buses', 'circle-stroke-opacity', busDim)
    m.setPaintProperty('trains', 'circle-opacity', trainDim)
    m.setPaintProperty('trains', 'circle-stroke-opacity', trainDim)
    m.setPaintProperty('stops', 'circle-opacity', hasSel ? DIM_BUS_OPACITY : 1)
    m.setPaintProperty(
      'stops',
      'circle-stroke-opacity',
      hasSel ? DIM_BUS_OPACITY : 1,
    )
    m.setPaintProperty(
      'stop-label',
      'text-opacity',
      hasSel ? DIM_BUS_OPACITY : 1,
    )
    m.setPaintProperty(
      'lrt-stops',
      'circle-opacity',
      hasSel ? DIM_BUS_OPACITY : 1,
    )
    m.setPaintProperty(
      'lrt-stops',
      'circle-stroke-opacity',
      hasSel ? DIM_BUS_OPACITY : 1,
    )
    m.setPaintProperty(
      'lrt-stop-label',
      'text-opacity',
      hasSel ? DIM_BUS_OPACITY : 1,
    )
    m.setFilter(
      'bus-ping',
      hasSel ? (selBusId ? busOn : ['==', ['get', 'no'], '']) : null,
    )
    bus3DRef.current?.setSelected(selected3DId(selectedVehicle))
    bus3DRef.current?.setDimOpacity(dim3DOpacity)
    m.setPaintProperty(
      'bus-badge',
      'icon-opacity',
      fadeInOut(LABEL_FADE, VEHICLE_3D_ZOOM, busDim),
    )
    m.setPaintProperty(
      'bus-heading',
      'icon-opacity',
      fadeInOut(ARROW_ZOOM, VEHICLE_3D_ZOOM, busDim),
    )
    m.setPaintProperty(
      'train-badge',
      'icon-opacity',
      fadeInOut(LRT_LABEL_FADE, VEHICLE_3D_ZOOM, trainDim),
    )
    m.setPaintProperty(
      'train-heading',
      'icon-opacity',
      fadeInOut(LRT_ARROW_ZOOM, VEHICLE_3D_ZOOM, trainDim),
    )
    const busSortKeyExpr: ExpressionSpecification = selBusId
      ? ['case', busOn, SELECTED_SORT_KEY, ['get', 'sortKey']]
      : ['get', 'sortKey']
    m.setLayoutProperty('buses', 'circle-sort-key', busSortKeyExpr)
    m.setLayoutProperty('bus-glow', 'circle-sort-key', busSortKeyExpr)
    m.setLayoutProperty('buses-hit', 'circle-sort-key', busSortKeyExpr)
    m.setLayoutProperty('bus-heading', 'symbol-sort-key', busSortKeyExpr)
    m.setLayoutProperty('bus-badge', 'symbol-sort-key', busSortKeyExpr)

    const trainSortKeyExpr: ExpressionSpecification = selTrainId
      ? ['case', trainOn, SELECTED_SORT_KEY, ['get', 'sortKey']]
      : ['get', 'sortKey']
    m.setLayoutProperty('trains', 'circle-sort-key', trainSortKeyExpr)
    m.setLayoutProperty('train-glow', 'circle-sort-key', trainSortKeyExpr)
    m.setLayoutProperty('trains-hit', 'circle-sort-key', trainSortKeyExpr)
    m.setLayoutProperty('train-heading', 'symbol-sort-key', trainSortKeyExpr)
    m.setLayoutProperty('train-badge', 'symbol-sort-key', trainSortKeyExpr)
  }, [selectedKey, followVehicle, picked.size, ready])

  // Frame the newly selected vehicle and its route ahead once per selection change.
  useEffect(() => {
    const m = map.current
    if (!m || !ready || !selectedVehicle) return
    const { vehicle, path, lat, lon } = focusRef.current
    if (!vehicle) return
    if (locMode.current === 'follow') setLocMode('free')
    const desktop = matchMedia('(min-width: 768px)').matches
    const padding = desktop
      ? { top: 60, right: 60, bottom: 60, left: 380 }
      : { top: 40, right: 40, bottom: innerHeight * 0.45 + 56, left: 40 }
    const duration = reducedMotionRef.current ? 0 : 600
    if (path.length > 1) {
      const b = pathBounds(path)
      if (b)
        m.fitBounds(b, {
          padding,
          duration,
          maxZoom: selectedVehicle.kind === 'train' ? 15.5 : 16,
          bearing: m.getBearing(),
        })
    } else if (Number.isFinite(lon) && Number.isFinite(lat)) {
      m.easeTo({ center: [lon, lat], padding, duration })
    }
  }, [selectedKey, ready])

  /** Animates the map camera into free or chase follow mode. */
  const applyFollowCamera = useCallback(
    (mode: FollowCameraMode, durationMs: number) => {
      const m = map.current
      const entry = getSelectedEntry()
      if (!m || !entry) return
      if (pitchTimerRef.current) {
        clearTimeout(pitchTimerRef.current)
        pitchTimerRef.current = null
      }
      if (followTimerRef.current) {
        clearTimeout(followTimerRef.current)
        followTimerRef.current = null
      }
      pendingPitchResetRef.current = false
      activeCameraModeRef.current = mode
      pitchAnimatingRef.current = true
      followSettledRef.current = false
      const at = entry.coords
      const targetBearing = entry.bearing
      const duration = reducedMotionRef.current ? 0 : durationMs
      if (mode === 'chase') {
        m.easeTo({
          center: at,
          zoom: CHASE_BUS_ZOOM,
          pitch: CHASE_PITCH,
          bearing:
            m.getBearing() + shortestAngleDelta(m.getBearing(), targetBearing),
          padding: followPadding(m, 'chase', vehicleSheetOpenRef.current),
          duration,
        })
      } else {
        const targetZoom = Math.min(
          Math.max(m.getZoom(), FOLLOW_BUS_ZOOM),
          MAX_ZOOM,
        )
        m.easeTo({
          center: at,
          zoom: targetZoom,
          pitch: autoPitchForZoom(targetZoom),
          padding: followPadding(m, 'free', vehicleSheetOpenRef.current),
          duration,
        })
      }
      const settle = () => {
        pitchAnimatingRef.current = false
        if (followVehicleRef.current) {
          followSettledRef.current = true
          ensureAnimLoop.current()
        }
      }
      if (duration === 0) {
        settle()
      } else {
        followTimerRef.current = setTimeout(() => {
          followTimerRef.current = null
          settle()
        }, duration + 50)
      }
    },
    [getSelectedEntry],
  )

  /** Toggles live 3D camera follow mode on the currently selected vehicle. */
  const toggleFollowVehicle = useCallback(() => {
    const m = map.current
    if (!m || !selectedVehicleRef.current) return
    if (followVehicleRef.current) {
      stopFollowVehicle({ easeOut: true })
      return
    }
    if (!getSelectedEntry()) return
    if (locMode.current === 'follow') setLocMode('free')
    if (!wideRef.current) {
      vehicleSheetOpenRef.current = false
      setVehicleSheetOpen(false)
    }
    followVehicleRef.current = true
    setFollowVehicle(true)
    applyFollowCamera(followCameraRef.current, 650)
  }, [applyFollowCamera, getSelectedEntry, stopFollowVehicle])

  /** Toggles third-person forward chase camera while following a vehicle. */
  const toggleChaseCamera = useCallback(() => {
    const next: FollowCameraMode =
      followCameraRef.current === 'chase' ? 'free' : 'chase'
    followCameraRef.current = next
    setFollowCamera(next)
    if (followVehicleRef.current) applyFollowCamera(next, 500)
  }, [applyFollowCamera])

  /**
   * Switches off chase camera when the compass is clicked while following.
   * Returns true when this handler also runs the combined reset animation.
   */
  const handleCompassResetNorth = useCallback((): boolean => {
    const m = map.current
    if (followVehicleRef.current && followCameraRef.current !== 'free' && m) {
      if (pitchTimerRef.current) {
        clearTimeout(pitchTimerRef.current)
        pitchTimerRef.current = null
      }
      if (followTimerRef.current) {
        clearTimeout(followTimerRef.current)
        followTimerRef.current = null
      }
      pendingPitchResetRef.current = false
      setFreeCamera()
      activeCameraModeRef.current = 'free'
      pitchAnimatingRef.current = true
      followSettledRef.current = false
      const targetZoom = Math.min(m.getZoom(), MAX_ZOOM)
      const duration = reducedMotionRef.current ? 0 : 400
      m.easeTo({
        bearing: 0,
        zoom: targetZoom,
        pitch: autoPitchForZoom(targetZoom),
        padding: followPadding(m, 'free', vehicleSheetOpenRef.current),
        duration,
      })
      const settle = () => {
        pitchAnimatingRef.current = false
        if (followVehicleRef.current) {
          followSettledRef.current = true
          ensureAnimLoop.current()
        }
      }
      if (duration === 0) {
        settle()
      } else {
        followTimerRef.current = setTimeout(() => {
          followTimerRef.current = null
          settle()
        }, duration + 50)
      }
      return true
    }
    if (followVehicleRef.current) setFreeCamera()
    return false
  }, [setFreeCamera])

  /** Closes the active vehicle detail sheet and eases back out of follow mode. */
  const handleCloseVehicle = useCallback(() => {
    selectVehicle(null, { easeOut: true })
  }, [selectVehicle])

  useEffect(
    () => () => {
      if (followTimerRef.current) clearTimeout(followTimerRef.current)
      if (pitchTimerRef.current) clearTimeout(pitchTimerRef.current)
      if (suppressClickTimerRef.current)
        clearTimeout(suppressClickTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    const ctrl = new AbortController()
    fetch(`${API}/route-types`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { types: Array<RouteType> }) => {
        if (!ctrl.signal.aborted)
          setTypeList(d.types.filter((t) => t.routes > 0))
      })
      .catch(() => {})
    fetch(`${API}/lrt/operators`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { operators: Array<LrtOperator> }) => {
        if (!ctrl.signal.aborted)
          setLrtOperatorList(d.operators.filter((o) => o.routes > 0))
      })
      .catch(() => {})
    fetch(`${API}/mrt/operators`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { operators: Array<LrtOperator> }) => {
        if (!ctrl.signal.aborted)
          setMrtOperatorList(d.operators.filter((o) => o.routes > 0))
      })
      .catch(() => {})
    fetch(`${API}/rail/operators`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { operators: Array<LrtOperator> }) => {
        if (!ctrl.signal.aborted)
          setRailOperatorList(d.operators.filter((o) => o.routes > 0))
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [attempt])

  useEffect(() => {
    if (!ready) return
    const ctrl = new AbortController()
    const sf = serviceFilterRef.current
    setStatus('loading')
    map.current?.setPaintProperty('routes', 'line-opacity', 0)
    if (map.current?.getLayer('routes-glow')) {
      map.current.setPaintProperty('routes-glow', 'line-opacity', 0)
    }

    const tjPromise = sf.tjEnabled
      ? fetch(
          `${API}/routes${
            sf.tjAll ? '' : `?type=${encodeURIComponent(sf.tjTypes.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ routes: Array<Route> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ routes: [] as Array<Route> })

    const lrtPromise = sf.lrtEnabled
      ? fetch(
          `${API}/lrt/routes${
            sf.lrtAll
              ? ''
              : `?operator=${encodeURIComponent(sf.lrtOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ routes: Array<LrtRoute> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ routes: [] as Array<LrtRoute> })

    const mrtPromise = sf.mrtEnabled
      ? fetch(
          `${API}/mrt/routes${
            sf.mrtAll
              ? ''
              : `?operator=${encodeURIComponent(sf.mrtOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ routes: Array<LrtRoute> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ routes: [] as Array<LrtRoute> })

    const railPromise = sf.railEnabled
      ? fetch(
          `${API}/rail/routes${
            sf.railAll
              ? ''
              : `?operator=${encodeURIComponent(sf.railOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ routes: Array<LrtRoute> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ routes: [] as Array<LrtRoute> })

    void Promise.allSettled([
      tjPromise,
      lrtPromise,
      mrtPromise,
      railPromise,
    ]).then(([tjRes, lrtRes, mrtRes, railRes]) => {
      if (ctrl.signal.aborted) return
      const tjFailed = sf.tjEnabled && tjRes.status === 'rejected'
      const lrtFailed = sf.lrtEnabled && lrtRes.status === 'rejected'
      const mrtFailed = sf.mrtEnabled && mrtRes.status === 'rejected'
      const trainFailed = sf.railEnabled && railRes.status === 'rejected'
      const enabledCount =
        Number(sf.tjEnabled) +
        Number(sf.lrtEnabled) +
        Number(sf.mrtEnabled) +
        Number(sf.railEnabled)
      const failedCount =
        Number(tjFailed) +
        Number(lrtFailed) +
        Number(mrtFailed) +
        Number(trainFailed)
      if (enabledCount > 0 && failedCount === enabledCount) {
        setStatus('error')
        return
      }
      const nextTjRoutes =
        tjRes.status === 'fulfilled' ? tjRes.value.routes : []
      const nextLrtRoutes =
        lrtRes.status === 'fulfilled' ? lrtRes.value.routes : []
      const nextMrtRoutes =
        mrtRes.status === 'fulfilled' ? mrtRes.value.routes : []
      const nextTrainRoutes =
        railRes.status === 'fulfilled' ? railRes.value.routes : []
      const failedLabels = [
        tjFailed ? 'Transjakarta' : '',
        lrtFailed ? 'LRT' : '',
        mrtFailed ? 'MRT' : '',
        trainFailed ? 'Kereta Api' : '',
      ].filter(Boolean)
      if (failedLabels.length > 0) {
        setNotice(
          `Data koridor ${failedLabels.join(' & ')} gagal dimuat. Menampilkan layanan lain.`,
        )
      }
      const nextRailRoutes = [
        ...nextLrtRoutes,
        ...nextMrtRoutes,
        ...nextTrainRoutes,
      ]
      routesRef.current = nextTjRoutes
      lrtRoutesRef.current = nextLrtRoutes
      mrtRoutesRef.current = nextMrtRoutes
      railRoutesRef.current = nextRailRoutes
      routeIndexRef.current = buildRouteIndex(nextTjRoutes)
      railRouteIndexRef.current = buildRouteIndex(nextRailRoutes)
      trackMetricsRef.current = buildTrackMetricMap(nextRailRoutes)
      setRouteList(nextTjRoutes)
      setLrtRouteList(nextLrtRoutes)
      setMrtRouteList(nextMrtRoutes)
      setRailRouteList(nextTrainRoutes)
      const m = map.current
      if (m) {
        const curSel = selectedVehicleRef.current
        const curDim = followVehicleRef.current
          ? FOLLOW_DIM_BUS_OPACITY
          : DIM_BUS_OPACITY
        applyRouteAndBusGlow(m, paletteRef.current, {
          hasSelectedBus: curSel !== null,
          selectedBusId: curSel?.kind === 'bus' ? curSel.id : '__none__',
          hasPickedRoutes: pickedRef.current.size > 0,
          pickedRouteOpacity: PICKED_ROUTE_OPACITY,
          dimBusOpacity: curDim,
          bus3DZoom: VEHICLE_3D_ZOOM,
        })
        applyLrtLayerPalette(m, paletteRef.current, {
          hasSelection: curSel !== null,
          selectedTrainId: curSel?.kind === 'train' ? curSel.id : null,
          dimOpacity: curDim,
        })
      }
      const b = boundsAround([...nextTjRoutes, ...nextRailRoutes], 5)
      if (m && b) {
        m.setMaxBounds(b)
        m.fitBounds(b, {
          padding: 0,
          duration: 600,
          bearing: m.getBearing(),
        })
      }
      setCount(nextTjRoutes.length + nextRailRoutes.length)
      setTjRouteCodes(new Set(nextTjRoutes.map((r) => r.route_code)))
      setLrtRouteCodes(new Set(nextLrtRoutes.map((r) => r.route_code)))
      setMrtRouteCodes(new Set(nextMrtRoutes.map((r) => r.route_code)))
      setRailRouteCodes(new Set(nextTrainRoutes.map((r) => r.route_code)))
      setStatus('done')
    })
    return () => ctrl.abort()
  }, [ready, typeKey, attempt])

  /** Draws loaded Transjakarta stops plus LRT and MRT stations, filtered by picked routes. */
  const drawStops = () => {
    const pick = pickedRef.current
    const m = map.current
    m?.getSource<GeoJSONSource>('stops')?.setData(
      stopsToGeoJSON(
        pick.size
          ? stopsRef.current.filter((s) => s.routes.some((c) => pick.has(c)))
          : stopsRef.current,
      ),
    )
    const railStops = [
      ...lrtStopsRef.current,
      ...mrtStopsRef.current,
      ...trainStopsRef.current,
    ]
    m?.getSource<GeoJSONSource>('lrt-stops')?.setData(
      lrtStopsToGeoJSON(
        pick.size
          ? railStops.filter((s) => s.routes.some((c) => pick.has(c)))
          : railStops,
      ),
    )
  }

  const framePending = useRef(false)

  /** Fits the map to the picked routes and corridors, clear of floating controls. */
  const framePick = () => {
    const m = map.current
    const pick = pickedRef.current
    const b =
      m && pick.size
        ? boundsAround(
            [...routesRef.current, ...railRoutesRef.current].filter((r) =>
              pick.has(r.route_code),
            ),
            0.3,
          )
        : null
    if (!m || !b) return
    const desktop = matchMedia('(min-width: 768px)').matches
    m.fitBounds(b, {
      padding: desktop
        ? { top: 140, right: 60, bottom: 60, left: 60 }
        : { top: 130, right: 32, bottom: 88, left: 32 },
      duration: reducedMotionRef.current ? 0 : 600,
      bearing: m.getBearing(),
    })
  }

  // Draws combined routes, viaduct decks/piers, and stops for the active filter.
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const visibleTj = picked.size
      ? routeList.filter((r) => picked.has(r.route_code))
      : routeList
    const railAll = [...lrtRouteList, ...mrtRouteList, ...railRouteList]
    const visibleRail = picked.size
      ? railAll.filter((r) => picked.has(r.route_code))
      : railAll
    data.current = {
      type: 'FeatureCollection',
      features: [
        ...toGeoJSON(visibleTj).features,
        ...lrtRoutesToGeoJSON(visibleRail).features,
      ],
    }
    m.getSource<GeoJSONSource>('routes')?.setData(data.current)
    viaductRef.current = buildViaductGeoJSON(visibleRail)
    m.getSource<GeoJSONSource>('lrt-viaduct-piers')?.setData(
      viaductRef.current.piers,
    )
    m.getSource<GeoJSONSource>('lrt-viaduct-deck')?.setData(
      viaductRef.current.deck,
    )
    drawStops()
  }, [ready, routeList, lrtRouteList, mrtRouteList, railRouteList, pickKey])

  // Frame newly picked routes on the map without re-flying on style theme swaps.
  useEffect(() => {
    const m = map.current
    if (!m || !ready || !picked.size) return
    if (tab !== 'map' && !wide) framePending.current = true
    else framePick()
  }, [ready, routeList, lrtRouteList, mrtRouteList, railRouteList, pickKey])

  useEffect(() => {
    if (tab !== 'map' || !framePending.current) return
    framePending.current = false
    framePick()
  }, [tab])

  // Stops, LRT stations, and MRT stations are toggled together and loaded when MapSearch opens.
  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const sf = serviceFilterRef.current
    const visibility = showStops ? 'visible' : 'none'
    for (const id of [
      'stops',
      'stops-hit',
      'stop-label',
      'lrt-stops',
      'lrt-stops-hit',
      'lrt-stop-label',
    ]) {
      if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', visibility)
    }
    if (!sf.tjEnabled) {
      stopsRef.current = []
      m.getSource<GeoJSONSource>('stops')?.setData(stopsToGeoJSON([]))
    }
    if (!sf.lrtEnabled) {
      lrtStopsRef.current = []
    }
    if (!sf.mrtEnabled) {
      mrtStopsRef.current = []
    }
    if (!sf.railEnabled) {
      trainStopsRef.current = []
    }
    if (!sf.lrtEnabled && !sf.mrtEnabled && !sf.railEnabled) {
      m.getSource<GeoJSONSource>('lrt-stops')?.setData(lrtStopsToGeoJSON([]))
    }
    if (!showStops && !searchOpen) return
    if (
      !showStops &&
      (!sf.tjEnabled || stopsRef.current.length > 0) &&
      (!sf.lrtEnabled || lrtStopsRef.current.length > 0) &&
      (!sf.mrtEnabled || mrtStopsRef.current.length > 0) &&
      (!sf.railEnabled || trainStopsRef.current.length > 0)
    ) {
      return
    }
    const ctrl = new AbortController()
    setStopsLoading(true)
    const tjStopsReq = sf.tjEnabled
      ? fetch(
          `${API}/stops${
            sf.tjAll ? '' : `?type=${encodeURIComponent(sf.tjTypes.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ stops: Array<Stop> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ stops: [] as Array<Stop> })
    const lrtStopsReq = sf.lrtEnabled
      ? fetch(
          `${API}/lrt/stops${
            sf.lrtAll
              ? ''
              : `?operator=${encodeURIComponent(sf.lrtOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ stops: Array<LrtStop> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ stops: [] as Array<LrtStop> })
    const mrtStopsReq = sf.mrtEnabled
      ? fetch(
          `${API}/mrt/stops${
            sf.mrtAll
              ? ''
              : `?operator=${encodeURIComponent(sf.mrtOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ stops: Array<LrtStop> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ stops: [] as Array<LrtStop> })
    const trainStopsReq = sf.railEnabled
      ? fetch(
          `${API}/rail/stops${
            sf.railAll
              ? ''
              : `?operator=${encodeURIComponent(sf.railOperators.join(','))}`
          }`,
          { signal: ctrl.signal },
        ).then((r) =>
          r.ok
            ? (r.json() as Promise<{ stops: Array<LrtStop> }>)
            : Promise.reject(r),
        )
      : Promise.resolve({ stops: [] as Array<LrtStop> })

    void Promise.allSettled([
      tjStopsReq,
      lrtStopsReq,
      mrtStopsReq,
      trainStopsReq,
    ])
      .then(([tjRes, lrtRes, mrtRes, trainRes]) => {
        if (ctrl.signal.aborted) return
        if (tjRes.status === 'fulfilled') stopsRef.current = tjRes.value.stops
        if (lrtRes.status === 'fulfilled') {
          lrtStopsRef.current = lrtRes.value.stops.map((s) => ({
            ...s,
            mode: 'lrt' as const,
          }))
        }
        if (mrtRes.status === 'fulfilled') {
          mrtStopsRef.current = mrtRes.value.stops.map((s) => ({
            ...s,
            mode: 'mrt' as const,
          }))
        }
        if (trainRes.status === 'fulfilled') {
          trainStopsRef.current = trainRes.value.stops.map((s) => ({
            ...s,
            mode: inferRailMode(s.operator, s.routes[0], s.type),
          }))
        }
        if (
          (sf.tjEnabled && tjRes.status === 'rejected') ||
          (sf.lrtEnabled && lrtRes.status === 'rejected') ||
          (sf.mrtEnabled && mrtRes.status === 'rejected') ||
          (sf.railEnabled && trainRes.status === 'rejected')
        ) {
          setNotice('Sebagian daftar halte atau stasiun gagal dimuat.')
        }
        setStopsVersion((v) => v + 1)
        drawStops()
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setStopsLoading(false)
      })
    return () => ctrl.abort()
  }, [ready, typeKey, showStops, searchOpen, attempt])

  /** Opens the search overlay. */
  const handleOpenSearch = useCallback(() => {
    setSearchOpen(true)
  }, [])

  /** Closes the search overlay. */
  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false)
  }, [])

  /** Flies to a halte or rail station selected from search and opens its popup. */
  const handleSelectSearchStop = useCallback(
    (stop: SearchStopItem) => {
      if (!showStopsRef.current) onShowStopsChangeRef.current(true)
      selectVehicle(null)
      const m = map.current
      if (!m) return
      const duration = reducedMotionRef.current ? 0 : 600
      m.flyTo({
        center: [stop.lon, stop.lat],
        zoom: Math.max(m.getZoom(), 16.5),
        duration,
      })
      if (
        stop.type === 'lrt_station' ||
        stop.type === 'mrt_station' ||
        stop.type === 'train_station'
      ) {
        const pool =
          stop.type === 'mrt_station'
            ? mrtStopsRef.current
            : stop.type === 'train_station'
              ? trainStopsRef.current
              : lrtStopsRef.current
        const matched = pool.find((s) => s.stop_id === stop.stop_id)
        if (matched) openLrtStationPopupRef.current?.(matched)
        return
      }
      openStopPopupRef.current?.(stop)
    },
    [selectVehicle],
  )

  /** Filters the map to a single route or corridor selected from search. */
  const handleSelectSearchRoute = useCallback(
    (routeCode: string) => {
      selectVehicle(null)
      onRoutesChangeRef.current([routeCode])
    },
    [selectVehicle],
  )

  /** Clears all active route filters from search or mobile filter chips. */
  const handleClearSearchRoutes = useCallback(() => {
    onRoutesChangeRef.current([])
  }, [])

  const searchRoutes = useMemo<Array<SearchRouteItem>>(
    () => [
      ...railRouteList.map((r) => ({
        route_code: r.route_code,
        route_name: r.route_name,
        route_color: r.route_color,
        route_text_color: r.route_text_color,
        mode: inferRailMode(r.operator, r.route_code),
      })),
      ...mrtRouteList.map((r) => ({
        route_code: r.route_code,
        route_name: r.route_name,
        route_color: r.route_color,
        route_text_color: r.route_text_color,
        mode: 'mrt' as const,
      })),
      ...lrtRouteList.map((r) => ({
        route_code: r.route_code,
        route_name: r.route_name,
        route_color: r.route_color,
        route_text_color: r.route_text_color,
        mode: 'lrt' as const,
      })),
      ...routeList.map((r) => ({
        route_code: r.route_code,
        route_name: r.route_name,
        route_color: r.route_color,
        route_text_color: r.route_text_color,
        mode: 'tj' as const,
      })),
    ],
    [railRouteList, mrtRouteList, lrtRouteList, routeList],
  )
  const searchStops = useMemo<Array<SearchStopItem>>(
    () => [
      ...trainStopsRef.current,
      ...mrtStopsRef.current,
      ...lrtStopsRef.current,
      ...stopsRef.current,
    ],
    [stopsVersion, routeList, lrtRouteList, mrtRouteList, railRouteList],
  )
  const mergedPerRoute = useMemo(() => {
    const out = new Map<string, number>()
    for (const [k, v] of lrtPerRoute) out.set(k, v)
    for (const [k, v] of tjPerRoute) out.set(k, v)
    return out
  }, [lrtPerRoute, tjPerRoute])

  const pickedRouteItems = useMemo(
    () => searchRoutes.filter((r) => picked.has(r.route_code)),
    [searchRoutes, picked],
  )

  const focus =
    'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'
  /** The Disqus thread; called only in the browser, since it reads window. */
  const discussion = () => (
    <Suspense
      fallback={
        <p className="m-0 text-sm text-[var(--ink-soft)]">Memuat diskusi…</p>
      }
    >
      <LazyDiscussionEmbed
        shortname="transjakarta"
        config={{
          // One thread for the whole map, whatever ?type is set.
          url: `${window.location.origin}/`,
          identifier: 'peta-rute',
          title: 'Rute Transjakarta',
          language: 'id',
        }}
      />
    </Suspense>
  )
  const tjServiceNames = typeList.map((t) => t.type)
  const lrtServiceNames = lrtOperatorList.length
    ? lrtOperatorList.map((o) => o.operator)
    : [...LRT_OPERATORS]
  const mrtServiceNames = mrtOperatorList.length
    ? mrtOperatorList.map((o) => o.operator)
    : [...MRT_OPERATORS]
  const trainServiceNames = railOperatorList.length
    ? railOperatorList.map((o) => o.operator)
    : [...RAIL_OPERATORS]
  const allServiceNames = [
    ...tjServiceNames,
    ...lrtServiceNames,
    ...mrtServiceNames,
    ...trainServiceNames,
  ]
  const shown = types.length ? types : allServiceNames
  /** Adds or drops one service type or operator; picking every option collapses to "all". */
  const toggleType = (name: string) => {
    const next = shown.includes(name)
      ? shown.filter((s) => s !== name)
      : allServiceNames.filter((x) => x === name || shown.includes(x))
    const allLoaded =
      typeList.length > 0 &&
      lrtOperatorList.length > 0 &&
      mrtOperatorList.length > 0 &&
      railOperatorList.length > 0
    onTypesChange(
      allLoaded && next.length === allServiceNames.length ? [] : next,
    )
  }
  /** Adds or drops one route or corridor from the pick. */
  const toggleRoute = (code: string) =>
    onRoutesChange(
      picked.has(code)
        ? [...picked].filter((c) => c !== code)
        : [...picked, code],
    )
  const availableTrain = railRouteList
    .filter((r) => lrtPerRoute.has(r.route_code) || picked.has(r.route_code))
    .sort((a, b) =>
      a.route_code.localeCompare(b.route_code, 'id', { numeric: true }),
    )
  const availableMrt = mrtRouteList
    .filter((r) => lrtPerRoute.has(r.route_code) || picked.has(r.route_code))
    .sort((a, b) =>
      a.route_code.localeCompare(b.route_code, 'id', { numeric: true }),
    )
  const availableLrt = lrtRouteList
    .filter((r) => lrtPerRoute.has(r.route_code) || picked.has(r.route_code))
    .sort((a, b) =>
      a.route_code.localeCompare(b.route_code, 'id', { numeric: true }),
    )
  const availableTj = routeList
    .filter((r) => tjPerRoute.has(r.route_code) || picked.has(r.route_code))
    .sort((a, b) =>
      a.route_code.localeCompare(b.route_code, 'id', { numeric: true }),
    )
  const available = [
    ...availableTrain,
    ...availableMrt,
    ...availableLrt,
    ...availableTj,
  ]
  const routeTotal = picked.size || count
  const pickedHasTj = [...picked].some((c) => tjRouteCodes.has(c))
  const pickedHasLrt = [...picked].some((c) => lrtRouteCodes.has(c))
  const pickedHasMrt = [...picked].some((c) => mrtRouteCodes.has(c))
  const pickedHasTrain = [...picked].some((c) => railRouteCodes.has(c))
  const showingTj = serviceFilter.tjEnabled && (!picked.size || pickedHasTj)
  const showingLrt = serviceFilter.lrtEnabled && (!picked.size || pickedHasLrt)
  const showingMrt = serviceFilter.mrtEnabled && (!picked.size || pickedHasMrt)
  const showingTrain =
    serviceFilter.railEnabled && (!picked.size || pickedHasTrain)
  const showingRail = showingLrt || showingMrt || showingTrain
  const railHasAnySnapshot =
    (showingLrt && lrtHasSnapshot) ||
    (showingMrt && mrtHasSnapshot) ||
    (showingTrain && trainHasSnapshot)
  const railAnyFeedOpen =
    (showingLrt && lrtFeed === 'open') ||
    (showingMrt && mrtFeed === 'open') ||
    (showingTrain && trainApiFeed === 'open')
  const railLabels = [
    showingTrain ? 'Kereta Api' : '',
    showingMrt ? 'MRT' : '',
    showingLrt ? 'LRT' : '',
  ].filter(Boolean)
  const railLabel = railLabels.join(' & ') || 'Kereta'
  /** Hides a panel section on phones unless tab `t` is open. */
  const onTab = (t: typeof sheet) => (sheet === t ? '' : 'max-md:hidden')

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    // Dragging the map lets go of the user and any followed vehicle; zooming doesn't.
    const letGo = () => {
      draggingRef.current = true
      markDragClickSuppressed(false)
      if (locMode.current === 'follow') {
        locMode.current = 'free'
        setLoc('free')
      }
      if (followVehicleRef.current) stopFollowVehicle({ deferReset: true })
    }
    /** Eases pitch, zoom, and padding back once a drag from chase mode ends. */
    const onDragEnd = () => {
      draggingRef.current = false
      markDragClickSuppressed(true)
      if (!pendingPitchResetRef.current) return
      pendingPitchResetRef.current = false
      releaseFollowCamera(m, ZERO_PADDING, 350)
    }
    /** Tracks active rotation and switches to free mode on manual user rotate. */
    const onRotateStart = (e: { originalEvent?: Event }) => {
      rotatingRef.current = true
      if (
        e.originalEvent &&
        followVehicleRef.current &&
        followCameraRef.current !== 'free'
      ) {
        setFreeCamera()
        activeCameraModeRef.current = 'free'
        pitchAnimatingRef.current = true
        pendingPitchResetRef.current = true
      }
    }
    /** Clears active rotation tracking and eases pitch back after a manual rotate. */
    const onRotateEnd = () => {
      rotatingRef.current = false
      if (!pendingPitchResetRef.current) return
      pendingPitchResetRef.current = false
      releaseFollowCamera(
        m,
        followVehicleRef.current
          ? followPadding(m, 'free', vehicleSheetOpenRef.current)
          : ZERO_PADDING,
        350,
      )
    }
    m.on('dragstart', letGo)
    m.on('dragend', onDragEnd)
    m.on('rotatestart', onRotateStart)
    m.on('rotateend', onRotateEnd)
    return () => {
      m.off('dragstart', letGo)
      m.off('dragend', onDragEnd)
      m.off('rotatestart', onRotateStart)
      m.off('rotateend', onRotateEnd)
    }
  }, [
    ready,
    stopFollowVehicle,
    setFreeCamera,
    releaseFollowCamera,
    markDragClickSuppressed,
  ])

  useEffect(
    () => () => {
      if (watchId.current !== null)
        navigator.geolocation.clearWatch(watchId.current)
    },
    [],
  )

  /** Sets the locate mode in the ref the callbacks read and in state. */
  const setLocMode = (mode: typeof locMode.current) => {
    locMode.current = mode
    setLoc(mode)
  }

  /** Stops watching the user's position and takes the dot off the map. */
  const stopLocating = () => {
    if (watchId.current !== null)
      navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
    lastFix.current = null
    lastAccuracyRef.current = null
    userPin.current?.remove()
    userPin.current = null
    map.current
      ?.getSource<GeoJSONSource>('user-accuracy')
      ?.setData(toGeoJSON([]))
    setLocMode('off')
  }

  /**
   * Moves the dot and accuracy circle to a new fix. The first fix flies the
   * map there; later ones keep it centred while following. A fix outside the
   * map's bounds (the routes shown plus 5 km) stops locating with a message.
   */
  const onFix = async ({ coords }: GeolocationPosition) => {
    const m = map.current
    if (!m || watchId.current === null) return
    const at: [number, number] = [coords.longitude, coords.latitude]
    if (m.getMaxBounds()?.contains(at) === false) {
      stopLocating()
      setNotice('Lokasi Anda di luar jangkauan rute yang ditampilkan.')
      return
    }
    lastFix.current = at
    lastAccuracyRef.current = { at, accuracy: coords.accuracy }
    if (!userPin.current) {
      const { Marker } = await import('maplibre-gl')
      const el = document.createElement('div')
      el.className = 'user-pin'
      el.setAttribute('role', 'img')
      el.setAttribute('aria-label', 'Lokasi Anda')
      userPin.current = new Marker({ element: el })
    }
    userPin.current.setLngLat(at).addTo(m)
    userPin.current.getElement().classList.remove('user-pin-stale')
    m.getSource<GeoJSONSource>('user-accuracy')?.setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: at },
    })
    // Metres to pixels: one pixel covers M_PER_PX_Z0 * cos(lat) metres at
    // zoom 0 and half that with each zoom level.
    const r0 =
      coords.accuracy /
      (M_PER_PX_Z0 * Math.cos((coords.latitude * Math.PI) / 180))
    m.setPaintProperty('user-accuracy', 'circle-radius', [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      0,
      r0,
      22,
      r0 * 2 ** 22,
    ])
    const duration = reducedMotionRef.current ? 0 : undefined
    if (locMode.current === 'searching') {
      setLocMode('follow')
      // Close enough to see the buses with their heading arrows.
      m.flyTo({ center: at, zoom: Math.max(m.getZoom(), 16), duration })
    } else if (locMode.current === 'follow') {
      m.easeTo({ center: at, duration: duration ?? 500 })
    }
  }

  /** A refused lookup stops locating; a lost signal greys the dot out. */
  const onFixError = (err: GeolocationPositionError) => {
    if (err.code === err.PERMISSION_DENIED) {
      stopLocating()
      setNotice(
        'Akses lokasi ditolak. Izinkan lokasi untuk situs ini di pengaturan browser.',
      )
    } else if (locMode.current === 'searching') {
      stopLocating()
      setNotice('Lokasi Anda tidak bisa ditemukan. Coba lagi sebentar lagi.')
    } else {
      userPin.current?.getElement().classList.add('user-pin-stale')
    }
  }

  /**
   * The locate button. The first tap asks the browser for the location and
   * starts following it; after the user drags the map away, a tap brings
   * the map back to them.
   */
  const locate = () => {
    if (locMode.current === 'off') {
      if (!('geolocation' in navigator)) {
        setNotice('Perangkat ini tidak mendukung lokasi.')
        return
      }
      stopFollowVehicle()
      setNotice(null)
      setLocMode('searching')
      watchId.current = navigator.geolocation.watchPosition(
        (pos) => void onFix(pos),
        onFixError,
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
      )
    } else if (lastFix.current) {
      stopFollowVehicle()
      setLocMode('follow')
      map.current?.easeTo({
        center: lastFix.current,
        zoom: Math.max(map.current.getZoom(), 16),
      })
    }
  }

  // Filter chips, Google Maps style: outlined when off, tinted with a tick
  // when on. The native checkbox inside keeps keyboards and screen readers.
  const chip = `relative inline-flex h-11 justify-center whitespace-nowrap cursor-pointer select-none items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--field)] has-[:checked]:border-transparent has-[:checked]:bg-[var(--accent-soft)] has-[:checked]:text-[var(--accent-on-soft)] has-[:disabled]:cursor-default md:h-9 md:px-3 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent)]`
  const tick = (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="-ml-1 hidden h-4 w-4 peer-checked:block"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 12 5 5 9-10" />
    </svg>
  )
  const busCount = shownBusCount.toLocaleString('id-ID')
  const trainCount = shownTrainCount.toLocaleString('id-ID')
  const enabledFeedStates: Array<'connecting' | 'open' | 'closed'> = []
  if (serviceFilter.tjEnabled) enabledFeedStates.push(feed)
  if (serviceFilter.lrtEnabled) enabledFeedStates.push(lrtFeed)
  if (serviceFilter.mrtEnabled) enabledFeedStates.push(mrtFeed)
  if (serviceFilter.railEnabled) enabledFeedStates.push(trainApiFeed)
  const combinedFeed: 'connecting' | 'open' | 'closed' =
    enabledFeedStates.length > 0 && enabledFeedStates.every((s) => s === 'open')
      ? 'open'
      : enabledFeedStates.some((s) => s === 'open')
        ? 'open'
        : enabledFeedStates.length > 0 &&
            enabledFeedStates.every((s) => s === 'closed')
          ? 'closed'
          : 'connecting'
  const liveState = (
    <p
      aria-live="polite"
      className="m-0 flex shrink-0 items-center gap-2 text-sm font-semibold"
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full ${
          combinedFeed === 'open'
            ? 'bg-[#1e8e3e]'
            : combinedFeed === 'closed'
              ? 'bg-[#d93025]'
              : 'animate-pulse bg-[#f29900] motion-reduce:animate-none'
        }`}
      />
      <span className="sr-only">Data kendaraan: </span>
      {combinedFeed === 'open'
        ? 'Terhubung'
        : combinedFeed === 'closed'
          ? 'Menyambung ulang…'
          : 'Menyambungkan…'}
    </p>
  )
  const railEnabled =
    serviceFilter.lrtEnabled ||
    serviceFilter.mrtEnabled ||
    serviceFilter.railEnabled
  const attributionVariant = railEnabled ? 'combined' : 'transjakarta'
  const retry = (
    <button
      type="button"
      onClick={() => setAttempt((a) => a + 1)}
      className={`h-10 shrink-0 cursor-pointer rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-ink)] transition-[filter,scale] duration-150 hover:brightness-110 active:scale-95 ${focus}`}
    >
      Coba lagi
    </button>
  )

  return (
    <div
      ref={rootRef}
      className={`h-full bg-[var(--ground)] md:flex ${fullscreen ? 'fixed inset-0 z-40' : 'relative'}`}
    >
      {/* On phones the panel is a bottom sheet over a full-screen map that
          opens from the tab bar, one section per tab. */}
      <aside
        id="desktop-sidebar"
        ref={sheetRef}
        inert={wide && sidebarHidden ? true : undefined}
        aria-hidden={(wide && sidebarHidden) || undefined}
        style={wide ? { width: sidebarHidden ? 0 : sidebarWidth } : undefined}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === 'width') {
            map.current?.resize()
          }
        }}
        className={`absolute inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 flex max-h-[70dvh] flex-col overflow-clip rounded-t-[28px] bg-[var(--surface)] shadow-[0_-2px_12px_rgb(60_64_67/0.18)] md:static md:max-h-none md:shrink-0 md:rounded-none md:border-[var(--line)] md:shadow-none max-md:transition-[translate,visibility] motion-reduce:transition-none ${
          wide ? '' : 'md:w-96'
        } ${wide && sidebarHidden ? 'md:border-r-0' : 'md:border-r'} ${
          wide && !sidebarResizing && sidebarReady
            ? 'md:transition-[width] md:duration-200 md:ease-out'
            : ''
        } ${
          // Slides down behind the tab bar, then hides so it can't take focus.
          tab === 'map'
            ? 'max-md:invisible max-md:translate-y-full max-md:duration-200 max-md:ease-in'
            : 'max-md:duration-300 max-md:ease-[cubic-bezier(0.16,1,0.3,1)]'
        }`}
      >
        <button
          type="button"
          aria-label="Tutup panel"
          onClick={onHandleClick}
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerEnd}
          onPointerCancel={onHandlePointerEnd}
          className={`flex h-11 w-full shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing md:hidden ${focus} focus-visible:-outline-offset-3`}
        >
          <span
            aria-hidden="true"
            className="h-1 w-9 rounded-full bg-[var(--line)]"
          />
        </button>

        <div
          ref={sheetBodyRef}
          style={wide ? { width: sidebarWidth } : undefined}
          className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-5 pb-6 md:gap-7 md:p-6"
        >
          <header className="max-md:hidden">
            <div className="flex items-center gap-2">
              <h1 className="m-0 text-xl font-bold leading-tight">
                Tije
                <span className="sr-only">
                  {' '}
                  – Peta Live Bus Transjakarta, MRT, LRT &amp; Kereta Api
                  Real-Time
                </span>
              </h1>
              <span
                aria-hidden="true"
                className="christmas-only items-center"
                title="Edisi Natal"
              >
                <FestivePineIcon className="h-5 w-5" />
              </span>
            </div>
            <p className="m-0 text-sm text-[var(--ink-soft)]">
              Bus Transjakarta, MRT, LRT &amp; Kereta Api di peta
            </p>
          </header>

          <fieldset className={`m-0 border-0 p-0 ${onTab('filter')}`}>
            <legend className="mb-3 text-base font-bold">Layanan</legend>
            <div className="flex flex-col gap-3">
              <div>
                <p className="m-0 mb-1.5 text-xs font-semibold text-[var(--ink-soft)]">
                  Transjakarta
                </p>
                <div className="flex flex-wrap gap-2">
                  {typeList.map((t) => {
                    const on = shown.includes(t.type)
                    return (
                      <label key={t.type} className={chip}>
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={on}
                          // The last ticked service stays; an empty choice would mean all.
                          disabled={on && shown.length === 1}
                          onChange={() => toggleType(t.type)}
                        />
                        {tick}
                        {t.type}
                        <span className="font-medium tabular-nums opacity-70">
                          {t.routes}
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>
              <div>
                <p className="m-0 mb-1.5 text-xs font-semibold text-[var(--ink-soft)]">
                  MRT
                </p>
                <div className="flex flex-wrap gap-2">
                  {mrtServiceNames.map((opName) => {
                    const opMeta = mrtOperatorList.find(
                      (o) => o.operator === opName,
                    )
                    const on = shown.includes(opName)
                    return (
                      <label key={opName} className={chip}>
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={on}
                          disabled={on && shown.length === 1}
                          onChange={() => toggleType(opName)}
                        />
                        {tick}
                        {opName}
                        {opMeta && (
                          <span className="font-medium tabular-nums opacity-70">
                            {opMeta.routes}
                          </span>
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
              <div>
                <p className="m-0 mb-1.5 text-xs font-semibold text-[var(--ink-soft)]">
                  LRT
                </p>
                <div className="flex flex-wrap gap-2">
                  {lrtServiceNames.map((opName) => {
                    const opMeta = lrtOperatorList.find(
                      (o) => o.operator === opName,
                    )
                    const on = shown.includes(opName)
                    return (
                      <label key={opName} className={chip}>
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={on}
                          disabled={on && shown.length === 1}
                          onChange={() => toggleType(opName)}
                        />
                        {tick}
                        {opName}
                        {opMeta && (
                          <span className="font-medium tabular-nums opacity-70">
                            {opMeta.routes}
                          </span>
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
              <div>
                <p className="m-0 mb-1.5 text-xs font-semibold text-[var(--ink-soft)]">
                  Kereta Api
                </p>
                <div className="flex flex-wrap gap-2">
                  {trainServiceNames.map((opName) => {
                    const opMeta = railOperatorList.find(
                      (o) => o.operator === opName,
                    )
                    const on = shown.includes(opName)
                    return (
                      <label key={opName} className={chip}>
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={on}
                          disabled={on && shown.length === 1}
                          onChange={() => toggleType(opName)}
                        />
                        {tick}
                        {opName}
                        {opMeta && (
                          <span className="font-medium tabular-nums opacity-70">
                            {opMeta.routes}
                          </span>
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
            </div>
          </fieldset>

          <fieldset className={`m-0 border-0 p-0 ${onTab('filter')}`}>
            <legend className="text-base font-bold">Rute</legend>
            <p className="mb-3 mt-1 text-sm text-[var(--ink-soft)]">
              Rute dan koridor yang sedang aktif beserta jumlah kendaraannya.
              Pilih untuk melihat rute itu saja.
            </p>
            {available.length ? (
              // Equal cells, so the order reads left to right, then down.
              <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
                <label className={chip}>
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={!picked.size}
                    disabled={!picked.size}
                    onChange={() => onRoutesChange([])}
                  />
                  {tick}
                  Semua
                </label>
                {available.map((r) => {
                  const isMrt = mrtRouteCodes.has(r.route_code)
                  const isLrt = lrtRouteCodes.has(r.route_code)
                  const isTrain = railRouteCodes.has(r.route_code)
                  const isRail = isMrt || isLrt || isTrain
                  const unitLabel = isRail ? 'kereta' : 'bus'
                  const showCount = isMrt
                    ? mrtHasSnapshot
                    : isLrt
                      ? lrtHasSnapshot
                      : isTrain
                        ? trainHasSnapshot
                        : true
                  return (
                    <label
                      key={r.route_code}
                      className={`${chip} ${r.route_code.length > 4 ? 'col-span-2' : ''}`}
                      title={r.route_name}
                    >
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={picked.has(r.route_code)}
                        onChange={() => toggleRoute(r.route_code)}
                      />
                      {tick}
                      <span
                        className="min-w-6 shrink-0 whitespace-nowrap rounded-md px-1.5 text-center text-xs font-bold leading-5 tabular-nums"
                        style={resolveRouteBadgeColors(
                          r.route_color,
                          r.route_text_color,
                          palette.uiTone === 'dark',
                          '5f6368',
                        )}
                      >
                        {r.route_code}
                      </span>
                      <span className="sr-only">{r.route_name},</span>
                      {showCount && (
                        <span className="font-medium tabular-nums opacity-70">
                          {mergedPerRoute.get(r.route_code) ?? 0}
                          <span className="sr-only"> {unitLabel}</span>
                        </span>
                      )}
                    </label>
                  )
                })}
              </div>
            ) : (
              <p className="m-0 text-sm text-[var(--ink-soft)]">
                {status === 'done' && combinedFeed === 'open'
                  ? 'Belum ada kendaraan aktif di layanan ini.'
                  : 'Menunggu data kendaraan…'}
              </p>
            )}
          </fieldset>

          <section aria-label="Ringkasan" className={onTab('info')}>
            {status === 'error' ? (
              <div className="fade-in flex flex-col items-start gap-3">
                <p className="m-0">
                  Gagal memuat rute dari <code>{API}</code>. Periksa koneksi,
                  lalu coba lagi.
                </p>
                {retry}
              </div>
            ) : status === 'loading' ? (
              <div aria-label="Memuat rute…" className="flex flex-col gap-2.5">
                <span className="h-6 w-48 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
                <span className="h-4 w-full animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
              </div>
            ) : (
              <div className="fade-in">
                <p className="m-0 text-lg font-bold tabular-nums">
                  {showingTj && showingRail
                    ? `${busCount} bus${railHasAnySnapshot ? ` & ${trainCount} kereta` : ''} aktif di ${routeTotal} rute`
                    : showingRail
                      ? railAnyFeedOpen && railHasAnySnapshot
                        ? `${trainCount} kereta aktif di ${routeTotal} koridor`
                        : `${routeTotal} koridor di peta`
                      : feed === 'open'
                        ? `${busCount} bus aktif di ${routeTotal} rute`
                        : `${routeTotal} rute di peta`}
                </p>
                <p className="mb-0 mt-1 text-sm text-[var(--ink-soft)]">
                  {count === 0
                    ? 'Tidak ada rute untuk layanan ini. Pilih layanan lain.'
                    : 'Pilih bus, kereta, garis rute, halte, atau stasiun di peta untuk melihat detailnya.'}
                </p>
              </div>
            )}
          </section>

          <section
            aria-label="Diskusi"
            className={`md:hidden ${onTab('chat')}`}
          >
            <h2 className="m-0 text-base font-bold">Diskusi</h2>
            {chat && !wide && (
              <div className="mt-3 min-h-40">{discussion()}</div>
            )}
          </section>

          <footer
            className={`flex flex-col gap-3 border-t border-[var(--line)] pt-5 md:mt-auto ${onTab('info')}`}
          >
            <p className="christmas-only-block m-0 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-on-soft)]">
              <FestivePineIcon className="h-4 w-4 shrink-0" />
              <span>Edisi Natal · Selamat Natal dan Tahun Baru</span>
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4 text-sm leading-snug text-[var(--ink-soft)]">
              <li>
                Posisi bus di peta memiliki jeda sekitar 1 sampai 5 detik dari
                lokasi aslinya.
              </li>
              <li>
                Beberapa bus mungkin tidak muncul di peta karena fitur lokasi
                pada bus tidak aktif.
              </li>
              {railEnabled && (
                <li>
                  Posisi kereta{' '}
                  {[
                    serviceFilter.mrtEnabled ? 'MRT' : '',
                    serviceFilter.lrtEnabled ? 'LRT' : '',
                    serviceFilter.railEnabled ? 'KRL/Whoosh' : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}{' '}
                  adalah estimasi jadwal GTFS yang dikalibrasi dengan PID
                  Kemenhub, bukan GPS langsung di kereta.
                </li>
              )}
            </ul>
            <p className="m-0 text-sm leading-snug text-[var(--ink-soft)]">
              Dibuat oleh{' '}
              <span className="font-semibold text-[var(--ink)]">
                Arter Tendean
              </span>
              . Bukan aplikasi resmi Transjakarta
              {(() => {
                const others = [
                  serviceFilter.mrtEnabled ? 'PT MRT Jakarta' : '',
                  serviceFilter.lrtEnabled
                    ? 'PT LRT Jakarta, PT KAI (LRT Jabodebek)'
                    : '',
                  serviceFilter.railEnabled
                    ? 'KAI Commuter, KCIC (Whoosh)'
                    : '',
                ].filter(Boolean)
                if (!others.length) return ''
                if (others.length === 1) return ` maupun ${others[0]}`
                return `, ${others.slice(0, -1).join(', ')}, maupun ${others[others.length - 1]}`
              })()}
              , dan tanpa dana APBN. Saran atau laporan:{' '}
              <a href="mailto:arter@tije.info" className="font-semibold">
                arter@tije.info
              </a>
              {' · '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://status.tije.info/"
                className="font-semibold"
              >
                Status layanan
              </a>
            </p>
            <p className="m-0 text-xs leading-relaxed text-[var(--ink-soft)] md:hidden [&_a]:text-[var(--ink-soft)] [&_a:hover]:text-[var(--ink)]">
              <AttributionLinks variant={attributionVariant} />
            </p>
          </footer>
        </div>
        <div
          style={wide ? { width: sidebarWidth } : undefined}
          className="hidden shrink-0 border-t border-[var(--line)] bg-[var(--surface)] px-6 py-2.5 md:block"
        >
          <p
            aria-label="Atribusi peta dan data"
            className="m-0 text-[11px] leading-snug text-[var(--ink-soft)] [&_a]:text-[var(--ink-soft)] [&_a:hover]:text-[var(--ink)] [&_a:focus-visible]:text-[var(--ink)]"
          >
            <AttributionLinks variant={attributionVariant} />
          </p>
        </div>
      </aside>

      <SidebarResizeHandle
        width={sidebarWidth}
        maxWidth={maxWidth}
        hidden={sidebarHidden}
        onWidthChange={handleWidthChange}
        onWidthCommit={handleWidthCommit}
        onDragStateChange={setSidebarResizing}
        onReset={handleResetSidebar}
      />

      {/* The fade sits here, not on the map container: maplibre adds its own
          classes there, and a changing className would wipe them. */}
      <div
        className={`relative h-full transition-opacity duration-500 motion-reduce:transition-none md:min-w-0 md:flex-1 ${ready ? 'opacity-100' : 'opacity-0'}`}
      >
        <div
          ref={container}
          // maplibre sets position: relative on its container, so size it
          // with h-full rather than absolute inset-0.
          className="h-full w-full"
          role="region"
          aria-label="Peta rute Transjakarta, MRT, LRT, dan Kereta Api"
        />
        <SidebarToggleButton
          hidden={sidebarHidden}
          controlsId="desktop-sidebar"
          onToggle={handleToggleSidebar}
        />
        {christmas && (
          <Suspense fallback={null}>
            <LazyChristmasSnow />
          </Suspense>
        )}
        {sidebarHidden && <MapAttribution variant={attributionVariant} />}
        <MapSearch
          open={searchOpen}
          wide={wide}
          dark={palette.uiTone === 'dark'}
          onOpen={handleOpenSearch}
          onClose={handleCloseSearch}
          routes={searchRoutes}
          perRoute={mergedPerRoute}
          pickedRoutes={pickedRouteItems}
          onClearRoutes={handleClearSearchRoutes}
          stops={searchStops}
          stopsLoading={stopsLoading}
          onSelectRoute={handleSelectSearchRoute}
          onSelectStop={handleSelectSearchStop}
        />
        {selectedVehicle?.kind === 'bus' && (
          <BusInfo
            busNo={selectedVehicle.id}
            dark={palette.uiTone === 'dark'}
            following={followVehicle}
            onToggleFollow={toggleFollowVehicle}
            cameraMode={followCamera}
            onToggleChase={toggleChaseCamera}
            minimized={!wide && !vehicleSheetOpen}
            hidden={!wide && tab !== 'map'}
            onMinimize={!wide ? minimizeVehicleSheet : undefined}
            onExpand={!wide ? expandVehicleSheet : undefined}
            onClose={handleCloseVehicle}
          />
        )}
        {selectedVehicle?.kind === 'train' && (
          <LrtTrainInfo
            trainId={selectedVehicle.id}
            apiPrefix={
              selectedVehicle.mode === 'mrt'
                ? '/mrt'
                : selectedVehicle.mode === 'krl' ||
                    selectedVehicle.mode === 'whoosh'
                  ? '/rail'
                  : '/lrt'
            }
            dark={palette.uiTone === 'dark'}
            following={followVehicle}
            onToggleFollow={toggleFollowVehicle}
            cameraMode={followCamera}
            onToggleChase={toggleChaseCamera}
            minimized={!wide && !vehicleSheetOpen}
            hidden={!wide && tab !== 'map'}
            onMinimize={!wide ? minimizeVehicleSheet : undefined}
            onExpand={!wide ? expandVehicleSheet : undefined}
            onClose={handleCloseVehicle}
          />
        )}
        {LazyDevTimeSlider && (wide || !selectedVehicle) && (
          <Suspense fallback={null}>
            <LazyDevTimeSlider
              minutes={effectiveMinutes}
              phaseLabel={phase.label}
              isManual={devMinutes !== null}
              mode={mapMode}
              onMinutesChange={handleDevMinutesChange}
              onResetLive={handleResetDevTime}
            />
          </Suspense>
        )}
      </div>

      {/* Floating top bar: what's on the map and the feed state. Across the
          top under the notch on phones, top right of the map from md up. */}
      <div className="fade-in absolute inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-10 flex min-h-12 items-center gap-3 rounded-full bg-[var(--surface)] py-1.5 pl-5 pr-4 shadow-[var(--shadow)] md:inset-x-auto md:right-6 md:top-6">
        {status === 'error' ? (
          <>
            <span role="alert" className="min-w-0 flex-1 text-sm font-semibold">
              Gagal memuat rute
            </span>
            <span className="-mr-2.5">{retry}</span>
          </>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="christmas-only shrink-0 items-center"
            >
              <FestivePineIcon className="h-4 w-4" />
            </span>
            <p
              aria-hidden="true"
              className="m-0 min-w-0 flex-1 truncate text-[15px] font-semibold tabular-nums"
            >
              {status === 'loading' ? (
                <span className="text-[var(--ink-soft)]">Memuat rute…</span>
              ) : (
                <>
                  {showingTj && showingRail ? (
                    <>
                      {feed === 'open' ? `${busCount} bus` : 'Bus'}
                      {' · '}
                      {railHasAnySnapshot
                        ? `${trainCount} kereta`
                        : railAnyFeedOpen
                          ? 'memuat kereta…'
                          : railLabel}
                    </>
                  ) : showingRail ? (
                    <>
                      {railAnyFeedOpen && railHasAnySnapshot
                        ? `${trainCount} kereta · `
                        : railAnyFeedOpen
                          ? 'Memuat kereta… · '
                          : null}
                      <span className="text-[var(--ink-soft)]">
                        {picked.size === 1
                          ? `Koridor ${pickKey}`
                          : `${routeTotal} koridor`}
                      </span>
                    </>
                  ) : (
                    <>
                      {feed === 'open' && `${busCount} bus · `}
                      <span className="text-[var(--ink-soft)]">
                        {picked.size === 1
                          ? `Rute ${pickKey}`
                          : `${routeTotal} rute`}
                      </span>
                    </>
                  )}
                </>
              )}
            </p>
            {liveState}
          </>
        )}
      </div>

      {/* Search, stop layer toggle, and map time mode selector under the top bar. */}
      <div className="fade-in pointer-events-none absolute inset-x-3 top-[calc(env(safe-area-inset-top)+4.5rem)] z-10 flex items-start justify-between gap-2 md:left-auto md:right-6 md:top-[5.25rem]">
        <div className="pointer-events-auto flex min-w-0 flex-wrap items-center gap-2 md:hidden">
          <button
            type="button"
            data-keep-bus-info=""
            aria-label="Cari halte, stasiun, atau rute"
            onClick={() => setSearchOpen(true)}
            className={`flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--ink)] shadow-[var(--shadow)] transition-colors duration-150 hover:bg-[var(--field)] ${focus}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            Cari
          </button>
          {pickedRouteItems.length > 0 && (
            <button
              type="button"
              data-keep-bus-info=""
              aria-label={
                pickedRouteItems.length === 1
                  ? `Hapus filter rute ${pickedRouteItems[0].route_code}`
                  : 'Hapus semua filter rute'
              }
              onClick={handleClearSearchRoutes}
              className={`flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-soft)] pl-2 pr-3 text-xs font-bold text-[var(--accent-on-soft)] shadow-[var(--shadow)] transition-[filter] duration-150 hover:brightness-95 ${focus}`}
            >
              {pickedRouteItems.length === 1 ? (
                <span
                  className="min-w-6 rounded-full px-1.5 text-center text-xs font-bold leading-6 tabular-nums"
                  style={resolveRouteBadgeColors(
                    pickedRouteItems[0].route_color,
                    pickedRouteItems[0].route_text_color,
                    palette.uiTone === 'dark',
                    '5f6368',
                  )}
                >
                  {pickedRouteItems[0].route_code}
                </span>
              ) : (
                <span className="whitespace-nowrap pl-1 text-sm tabular-nums">
                  {pickedRouteItems.length} rute
                </span>
              )}
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-4 w-4 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
        <div className="pointer-events-auto ml-auto flex shrink-0 items-center gap-2">
          <MapModeControl
            mode={mapMode}
            phaseLabel={phase.label}
            isDark={palette.uiTone === 'dark'}
            onModeChange={handleMapModeChange}
            align="right"
          />
          <button
            type="button"
            data-keep-bus-info=""
            aria-pressed={showStops}
            aria-label={
              showStops
                ? 'Sembunyikan halte & stasiun'
                : 'Tampilkan halte & stasiun'
            }
            title={
              showStops
                ? 'Sembunyikan halte & stasiun'
                : 'Tampilkan halte & stasiun'
            }
            onClick={() => onShowStopsChange(!showStops)}
            className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full shadow-[var(--shadow)] transition-colors duration-150 md:h-10 md:w-10 ${showStops ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--field)]'} ${focus}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-[18px] w-[18px]"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 21v-8m0 0a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Desktop zoom, Google Maps style: one rounded column of + and −.
          Phones pinch instead. */}
      <div className="absolute bottom-[5.25rem] right-6 z-[5] flex flex-col overflow-hidden rounded-full bg-[var(--surface)] shadow-[var(--shadow)] max-md:hidden">
        {(
          [
            ['Perbesar', 'M12 5v14M5 12h14', 1],
            ['Perkecil', 'M5 12h14', -1],
          ] as const
        ).map(([label, icon, step]) => (
          <button
            key={label}
            type="button"
            data-keep-bus-info=""
            aria-label={label}
            onClick={() =>
              step > 0 ? map.current?.zoomIn() : map.current?.zoomOut()
            }
            className={`flex h-12 w-12 cursor-pointer items-center justify-center text-[var(--ink-soft)] transition-colors duration-150 hover:bg-[var(--field)] hover:text-[var(--ink)] ${focus} focus-visible:-outline-offset-3`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-6 w-6"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
            >
              <path d={icon} />
            </svg>
          </button>
        ))}
      </div>

      {/* Locate button, bottom right; on phones it sits above the tab bar and
          slips under an open sheet or bus card. */}
      <button
        type="button"
        onClick={locate}
        aria-label={
          loc === 'free' ? 'Kembali ke lokasi saya' : 'Tampilkan lokasi saya'
        }
        aria-pressed={loc === 'follow'}
        className={`absolute bottom-[calc(4rem+env(safe-area-inset-bottom)+1rem)] right-3 z-[5] flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-[var(--surface)] shadow-[var(--shadow)] transition-[scale,background-color] duration-150 hover:bg-[var(--field)] active:scale-95 md:bottom-6 md:right-6 ${loc === 'off' ? 'text-[var(--ink-soft)]' : 'text-[var(--accent)]'} ${focus}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className={`h-6 w-6 ${loc === 'searching' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
        >
          <circle cx="12" cy="12" r="7" />
          {/* Filled while the map follows the user, hollow otherwise. */}
          <circle
            cx="12"
            cy="12"
            r="3"
            fill={loc === 'follow' ? 'currentColor' : 'none'}
          />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
        </svg>
      </button>

      {/* Desktop discussion: a button left of the locate button and a card
          floating on the right side of the map. */}
      <button
        type="button"
        onClick={() => setChat((c) => !c)}
        aria-label={chat ? 'Tutup diskusi' : 'Buka diskusi'}
        aria-expanded={chat && wide}
        aria-controls="diskusi"
        className={`absolute bottom-6 right-[5.25rem] z-[5] flex h-12 w-12 cursor-pointer items-center justify-center rounded-full shadow-[var(--shadow)] transition-[scale,background-color] duration-150 active:scale-95 max-md:hidden ${chat ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'bg-[var(--surface)] text-[var(--ink-soft)] hover:bg-[var(--field)]'} ${focus}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-6 w-6"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={CHAT_ICON} />
        </svg>
      </button>
      {chat && wide && (
        <div
          id="diskusi"
          role="dialog"
          aria-label="Diskusi"
          onKeyDown={(e) => e.key === 'Escape' && setChat(false)}
          className="fade-in absolute bottom-[5.5rem] right-[5.25rem] top-[9rem] z-20 flex w-[min(26rem,calc(100%-6.5rem))] flex-col rounded-2xl bg-[var(--surface)] shadow-[var(--shadow)]"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--line)] py-2 pl-5 pr-2">
            <h2 className="m-0 text-base font-bold">Diskusi</h2>
            <button
              type="button"
              onClick={() => setChat(false)}
              aria-label="Tutup diskusi"
              className={`flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] hover:bg-[var(--field)] ${focus}`}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-3">
            {discussion()}
          </div>
        </div>
      )}

      {/* Desktop fullscreen toggle above the compass button. */}
      <FullscreenControl
        targetRef={rootRef}
        active={fullscreen}
        onActiveChange={handleFullscreenChange}
      />

      {/* Compass button resets map bearing to North. */}
      <CompassControl
        mapRef={map}
        ready={ready}
        onResetNorth={handleCompassResetNorth}
      />

      {/* Snackbar: centred above the locate button or compact bus bar on
          phones, left of the bottom-right buttons from md up. */}
      <p
        role="status"
        className="pointer-events-none absolute inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom)+8.5rem)] z-20 m-0 flex justify-center md:bottom-6 md:left-auto md:right-[9.25rem] md:max-w-sm md:justify-end"
      >
        {notice && (
          <span className="fade-in rounded-lg bg-[#303134] px-4 py-3 text-sm font-medium text-white shadow-[var(--shadow)]">
            {notice}
          </span>
        )}
      </p>

      <nav
        aria-label="Menu"
        className="absolute inset-x-0 bottom-0 z-30 flex select-none border-t border-[var(--line)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {(
          [
            [
              'map',
              'Peta',
              'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14m6-12v14',
            ],
            ['filter', 'Rute', 'M4 6h16M7 12h10m-7 6h4'],
            ['chat', 'Diskusi', CHAT_ICON],
            [
              'info',
              'Info',
              'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-10v6m0-9.5v.5',
            ],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            // Tapping the open tab again closes its sheet. BusInfo closes
            // itself on any tap outside it, so tabs never sit under a card.
            onClick={() => {
              setTab(tab === id ? 'map' : id)
              if (id !== 'map') setSheet(id)
              if (id === 'chat') setChat(true)
            }}
            className={`group flex h-16 flex-1 cursor-pointer flex-col items-center justify-center gap-1 text-xs font-semibold transition-colors duration-150 ${tab === id ? 'text-[var(--ink)]' : 'text-[var(--ink-soft)]'} outline-none`}
          >
            {/* Material-style pill behind the active tab's icon; it also
                carries the focus ring. */}
            <span
              className={`flex h-8 w-14 items-center justify-center rounded-full transition-colors duration-200 group-focus-visible:outline-3 group-focus-visible:outline-[var(--accent)] ${tab === id ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : ''}`}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
                strokeWidth={tab === id ? 2.25 : 1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={icon} />
              </svg>
            </span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  )
}
