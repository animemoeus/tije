import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { Link } from '@tanstack/react-router'
import type {
  ExpressionSpecification,
  GeoJSONFeatureDiff,
  GeoJSONSource,
  Map as MlMap,
  Marker,
} from 'maplibre-gl'
import type { Feature, FeatureCollection, Point } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
// Vite bundles the MapLibre worker so its lookup works after pre-bundling.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { API } from '#/api'
import {
  DAY_MINUTES,
  DEFAULT_MAP_MODE,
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
import type { MapMode, MapTimePalette } from '#/mapTime'
import { applyDocumentTheme, isChristmasSeason } from '#/season'
import { DiscussionEmbed } from 'disqus-react'
import { LrtTrainInfo } from './LrtTrainInfo'
import type { FollowCameraMode } from './LrtTrainInfo'
import {
  LRT_VIADUCT_DECK_BASE_M,
  LRT_VIADUCT_DECK_HEIGHT_M,
  LRT_VIADUCT_ZOOM_FULL,
  LRT_VIADUCT_ZOOM_START,
  VEHICLE_3D_ZOOM,
  createBus3DLayer,
} from './Bus3DLayer'
import { createSkyboxLayer, skyboxPaletteFromMapTime } from './SkyboxLayer'
import type { SkyboxLayerHandle } from './SkyboxLayer'
import type { Bus3DLayerHandle, VehicleCarPose } from './Bus3DLayer'
import { ChristmasSnow } from './ChristmasSnow'
import { CompassControl } from './CompassControl'
import { FullscreenControl } from './FullscreenControl'
import { DevTimeSlider, MapModeControl } from './MapTimeControls'
import {
  LRT_CAR_LENGTH_M,
  LRT_CAR_PITCH_M,
  classifyVehicle,
} from './vehicleMeshes'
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

type LrtRoute = {
  route_code: string
  route_name: string
  operator: string
  route_color: string
  route_text_color: string
  directions: Array<{
    direction: number | string | null
    trip_id: string | null
    headsign: string | null
    path: Array<[number, number]>
    stops?: Array<{
      stop_id: string
      name: string
      lat: number
      lon: number
      type: string
    }>
  }>
}

type LrtOperator = {
  operator: string
  routes: number
}

type LrtStop = {
  stop_id: string
  name: string
  lat: number
  lon: number
  type: string
  operator: string
  routes: Array<string>
  has_pid: boolean
}

type StopEtaArrival = {
  train_id: string | null
  arrival_time: string
  eta_seconds: number
  source: 'pid' | 'schedule'
}

type StopEtaDirection = {
  route_code: string
  route_color: string
  route_text_color: string
  headsign: string
  arrivals: Array<StopEtaArrival>
}

type StopEtaResponse = {
  stop_id: string
  name: string
  operator: string
  updated_at: string
  source: 'pid+schedule' | 'schedule' | 'pid'
  directions: Array<StopEtaDirection>
}

type LrtTrain = {
  train_id: string
  operator: string
  route_code: string
  trip_id: string | null
  trip_headsign: string
  route_color: string
  route_text_color: string
  latitude: number
  longitude: number
  bearing: number
  next_stop_name: string
  vehicle_status: 'in_transit' | 'stopped_at'
  estimated_time_next_stops: number | null
  position_source: 'schedule' | 'schedule+pid'
}

// Heading arrows fade in once zoomed close enough to separate trains.
const ARROW_ZOOM = [12.5, 13.5]
// Trains render as compact dots zoomed out and grow into corridor badges.
const LABEL_ZOOM = [11.5, 12.8]
const LABEL_FADE = [LABEL_ZOOM[1] - 0.5, LABEL_ZOOM[1]]
// Rail lines stay visible enough to read corridors under the trains.
const PICKED_ROUTE_OPACITY = 0.85
const DIM_TRAIN_OPACITY = 0.2
// All LRT stations stay visible at every zoom; bold labels start at 12.5.
const STATION_LABEL_ZOOM = 12.5
// Auto-pitch and 3D building thresholds matching the Transjakarta map.
const MAX_ZOOM = 19
const MAX_PITCH = 85
const FOLLOW_TRAIN_ZOOM = 17.6
const CHASE_TRAIN_ZOOM = 18.5
const CHASE_PITCH = 72
const CHASE_PITCH_FULL_ZOOM = 18.0
const CAMERA_TURN_MS = 300
const FOLLOW_HEADING_STOP_EPS = 0.2
const ZERO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 }
const ZOOM_3D_MIN_LAYER = 16
const ZOOM_3D_START = 16.5
const ZOOM_3D_EXTRUDE_FULL = 17.3
const ZOOM_3D_FULL = 18.5
const MAX_3D_PITCH = 55
// Distinctive rail station accent when zoomed in.
const USER_COLOR = '#1a73e8'
const M_PER_PX_Z0 = 78271.517
// Glide parameters tuned for 1s backend position ticks.
const GLIDE_MS = 1200
const GLIDE_MIN_MS = 600
const GLIDE_MAX_MS = 3000
const GAP_RANGE = [400, 10000]
const JUMP_M = 1500
const JUMP_SPEED = 45
const SNAP_M = 60
const TURN_MS = 150
const SELECTED_SORT_KEY = 2_000_000
const ETA_REFRESH_MS = 30_000
const CHAT_ICON = 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z'
// Mobile bottom sheet drag-to-minimize thresholds (px and px/ms).
const SHEET_DRAG_DEADZONE = 6
const SHEET_DISMISS_MAX = 120
const SHEET_DISMISS_RATIO = 0.3
const SHEET_FLICK_MIN_Y = 24
const SHEET_FLICK_VELOCITY = 0.5
const SHEET_VELOCITY_STALE_MS = 100

/** Ensures a CSS hex color string always starts with `#`. */
function hexColor(raw: string | null | undefined, fallback: string) {
  if (!raw) return `#${fallback}`
  return raw.startsWith('#') ? raw : `#${raw}`
}

/** Shortest signed angle delta from `from` to `to` in degrees, in [-180, 180). */
function shortestAngleDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180
}

/**
 * Target camera pitch in degrees for `zoom`, easing smoothly from 0 at
 * ZOOM_3D_START to MAX_3D_PITCH at ZOOM_3D_FULL.
 */
function autoPitchForZoom(zoom: number): number {
  if (zoom <= ZOOM_3D_START) return 0
  if (zoom >= ZOOM_3D_FULL) return MAX_3D_PITCH
  const t = (zoom - ZOOM_3D_START) / (ZOOM_3D_FULL - ZOOM_3D_START)
  return MAX_3D_PITCH * t * t * (3 - 2 * t)
}

/**
 * Target pitch in degrees for the third-person chase camera, tapering smoothly
 * to flat 2D if the user zooms far out while following a train.
 */
function chasePitchForZoom(zoom: number): number {
  if (zoom <= ZOOM_3D_START) return 0
  if (zoom >= CHASE_PITCH_FULL_ZOOM) return CHASE_PITCH
  const t = (zoom - ZOOM_3D_START) / (CHASE_PITCH_FULL_ZOOM - ZOOM_3D_START)
  return CHASE_PITCH * t * t * (3 - 2 * t)
}

/**
 * Computes camera padding while following a train. Chase mode biases the train
 * toward the lower third so more of the rail ahead stays visible.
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
 * Whether a downward drag of `offset` px on a sheet of `height` px at release
 * `velocity` (px/ms) should minimize the sheet.
 */
function shouldDismissSheet(offset: number, height: number, velocity: number) {
  return (
    offset > Math.min(SHEET_DISMISS_MAX, height * SHEET_DISMISS_RATIO) ||
    (offset > SHEET_FLICK_MIN_Y && velocity > SHEET_FLICK_VELOCITY)
  )
}

type Vec = [number, number]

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

/** Distance in metres between two [lon, lat] points scaled by cos(latitude). */
function metres(a: Vec, b: Vec, k: number) {
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * M_PER_DEG
}

/**
 * Finds the nearest point along `line` ([lon, lat]) to `p`, returning segment
 * index, cumulative distance along the line, and perpendicular offset in metres.
 */
function project(line: Array<Vec>, p: Vec, k: number) {
  let best = { i: 0, along: 0, off: Infinity }
  let run = 0
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = [line[i][0] * k, line[i][1]]
    const [dx, dy] = [line[i + 1][0] * k - ax, line[i + 1][1] - ay]
    const l2 = dx * dx + dy * dy
    const u = l2
      ? Math.min(1, Math.max(0, ((p[0] * k - ax) * dx + (p[1] - ay) * dy) / l2))
      : 0
    const off = Math.hypot(p[0] * k - ax - u * dx, p[1] - ay - u * dy)
    const seg = Math.sqrt(l2)
    if (off < best.off) best = { i, along: run + u * seg, off }
    run += seg
  }
  return {
    i: best.i,
    along: best.along * M_PER_DEG,
    off: best.off * M_PER_DEG,
  }
}

type TrackMetric = {
  pts: Array<Vec>
  cumM: Array<number>
  k: number
}

const BOGIE_HALF_M = 3.2
const TRACK_SNAP_M = 60
const TRAIL_3D_POINTS = 8
const TRAIL_3D_BASE_LENGTH_M = 55
const TRAIL_2D_SEGMENTS = 5
const TRAIL_2D_LENGTH_M = 200
const DRAG_CLICK_SUPPRESS_MS = 400

/** Precomputes [lon, lat] points and cumulative arc lengths in metres for one rail direction. */
function buildTrackMetric(path: Array<[number, number]>): TrackMetric | null {
  if (path.length < 2) return null
  const pts: Array<Vec> = path.map(([lat, lon]) => [lon, lat])
  const k = Math.cos((path[0][0] * Math.PI) / 180)
  const cumM = [0]
  for (let i = 1; i < pts.length; i++) {
    cumM.push(cumM[i - 1] + metres(pts[i - 1], pts[i], k))
  }
  return cumM[cumM.length - 1] > 1 ? { pts, cumM, k } : null
}

/** Builds a lookup map of TrackMetric entries keyed by route/trip, route/headsign, and route/index. */
function buildTrackMetricMap(
  routes: Array<LrtRoute>,
): Map<string, TrackMetric> {
  const out = new Map<string, TrackMetric>()
  for (const r of routes) {
    r.directions.forEach((d, dirIdx) => {
      const metric = buildTrackMetric(d.path)
      if (!metric) return
      if (d.trip_id) out.set(`${r.route_code}|${d.trip_id}`, metric)
      if (d.headsign) out.set(`${r.route_code}|h:${d.headsign}`, metric)
      out.set(`${r.route_code}|#${dirIdx}`, metric)
    })
  }
  return out
}

/**
 * Samples a [lon, lat] point and unit tangent vector in local metres at `distM`
 * along `track`, linearly extrapolating past either terminus so cars stay spaced.
 */
function samplePointAndTangent(
  track: TrackMetric,
  distM: number,
): { pt: Vec; dir: Vec } {
  const { pts, cumM, k } = track
  const lastIdx = pts.length - 1
  const total = cumM[lastIdx]
  if (distM <= 0) {
    let j = 1
    while (j < lastIdx && cumM[j] - cumM[0] < 1e-4) j++
    const segLen = Math.max(1e-4, cumM[j] - cumM[0])
    const dx = pts[j][0] - pts[0][0]
    const dy = pts[j][1] - pts[0][1]
    return {
      pt: [
        pts[0][0] + (dx / segLen) * distM,
        pts[0][1] + (dy / segLen) * distM,
      ],
      dir: [(dx * k) / segLen, dy / segLen],
    }
  }
  if (distM >= total) {
    let j = lastIdx - 1
    while (j > 0 && total - cumM[j] < 1e-4) j--
    const segLen = Math.max(1e-4, total - cumM[j])
    const dx = pts[lastIdx][0] - pts[j][0]
    const dy = pts[lastIdx][1] - pts[j][1]
    const extra = distM - total
    return {
      pt: [
        pts[lastIdx][0] + (dx / segLen) * extra,
        pts[lastIdx][1] + (dy / segLen) * extra,
      ],
      dir: [(dx * k) / segLen, dy / segLen],
    }
  }
  let lo = 1
  let hi = lastIdx
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cumM[mid] < distM) lo = mid + 1
    else hi = mid
  }
  const segLen = Math.max(1e-4, cumM[lo] - cumM[lo - 1])
  const u = (distM - cumM[lo - 1]) / segLen
  const dx = pts[lo][0] - pts[lo - 1][0]
  const dy = pts[lo][1] - pts[lo - 1][1]
  return {
    pt: [pts[lo - 1][0] + dx * u, pts[lo - 1][1] + dy * u],
    dir: [(dx * k) / segLen, dy / segLen],
  }
}

/**
 * Computes per-car articulated poses along `track` using bogie-chord bearings
 * with linear terminus extrapolation. Falls back to a straight line along `heading`.
 */
function sampleArticulatedCars(
  at: Vec,
  heading: number,
  track: TrackMetric | null,
  carCount: number,
  visualScale: number,
): Array<VehicleCarPose> {
  const stepM = LRT_CAR_PITCH_M * visualScale
  const bogieHalfM = BOGIE_HALF_M * visualScale
  const cars: Array<VehicleCarPose> = []

  if (track) {
    const proj = project(track.pts, at, track.k)
    if (proj.off < TRACK_SNAP_M) {
      const tangent = samplePointAndTangent(track, proj.along).dir
      const hRad = (heading * Math.PI) / 180
      const dot = tangent[0] * Math.sin(hRad) + tangent[1] * Math.cos(hRad)
      // Flip sampling direction if the fallback polyline runs opposite to train travel.
      const sign = dot >= 0 ? 1 : -1
      for (let i = 0; i < carCount; i++) {
        const role: VehicleCarPose['role'] =
          i === 0 ? 'front' : i === carCount - 1 ? 'rear' : 'mid'
        const d = proj.along + sign * ((carCount - 1) / 2 - i) * stepM
        const fb = samplePointAndTangent(track, d + sign * bogieHalfM).pt
        const rb = samplePointAndTangent(track, d - sign * bogieHalfM).pt
        const carBearing =
          ((Math.atan2((fb[0] - rb[0]) * track.k, fb[1] - rb[1]) * 180) /
            Math.PI +
            360) %
          360
        cars.push({
          lng: (fb[0] + rb[0]) / 2,
          lat: (fb[1] + rb[1]) / 2,
          bearing: carBearing,
          role,
        })
      }
      return cars
    }
  }

  const k = Math.cos((at[1] * Math.PI) / 180)
  const rad = (heading * Math.PI) / 180
  const fwdLon = Math.sin(rad) / (k * M_PER_DEG)
  const fwdLat = Math.cos(rad) / M_PER_DEG
  for (let i = 0; i < carCount; i++) {
    const role: VehicleCarPose['role'] =
      i === 0 ? 'front' : i === carCount - 1 ? 'rear' : 'mid'
    const offsetM = ((carCount - 1) / 2 - i) * stepM
    cars.push({
      lng: at[0] + fwdLon * offsetM,
      lat: at[1] + fwdLat * offsetM,
      bearing: heading,
      role,
    })
  }
  return cars
}

/** Looks up the cached TrackMetric for a train's trip, headsign, or corridor fallback. */
function resolveTrainTrack(
  train: LrtTrain,
  metrics: Map<string, TrackMetric>,
): TrackMetric | null {
  return (
    (train.trip_id
      ? metrics.get(`${train.route_code}|${train.trip_id}`)
      : undefined) ??
    (train.trip_headsign
      ? metrics.get(`${train.route_code}|h:${train.trip_headsign}`)
      : undefined) ??
    metrics.get(`${train.route_code}|#0`) ??
    null
  )
}

/**
 * Samples points along `track` starting at the rear car bumper and extending
 * backward by `lengthM` metres with linear terminus extrapolation.
 */
function sampleRearTrail(
  at: Vec,
  heading: number,
  track: TrackMetric | null,
  carCount: number,
  visualScale: number,
  pointCount: number,
  lengthM: number,
): Array<{ lng: number; lat: number }> {
  const halfConsistM =
    ((carCount - 1) / 2) * LRT_CAR_PITCH_M * visualScale +
    LRT_CAR_LENGTH_M * 0.5 * visualScale
  const out: Array<{ lng: number; lat: number }> = []
  if (track) {
    const proj = project(track.pts, at, track.k)
    if (proj.off < TRACK_SNAP_M) {
      const tangent = samplePointAndTangent(track, proj.along).dir
      const hRad = (heading * Math.PI) / 180
      const dot = tangent[0] * Math.sin(hRad) + tangent[1] * Math.cos(hRad)
      const sign = dot >= 0 ? 1 : -1
      const rearDist = proj.along - sign * halfConsistM
      const step = lengthM / Math.max(1, pointCount - 1)
      for (let i = 0; i < pointCount; i++) {
        const pt = samplePointAndTangent(track, rearDist - sign * step * i).pt
        out.push({ lng: pt[0], lat: pt[1] })
      }
      return out
    }
  }
  const k = Math.cos((at[1] * Math.PI) / 180)
  const rad = (heading * Math.PI) / 180
  const backLon = -Math.sin(rad) / (k * M_PER_DEG)
  const backLat = -Math.cos(rad) / M_PER_DEG
  const step = lengthM / Math.max(1, pointCount - 1)
  for (let i = 0; i < pointCount; i++) {
    const d = halfConsistM + step * i
    out.push({ lng: at[0] + backLon * d, lat: at[1] + backLat * d })
  }
  return out
}

/** Builds tapered 2D trail segments behind every moving (in_transit) LRT train. */
function buildTrailsGeoJSON(
  entries: Iterable<{ feature: TrainFeature; train: LrtTrain }>,
  metrics: Map<string, TrackMetric>,
): FeatureCollection {
  const features: FeatureCollection['features'] = []
  for (const entry of entries) {
    if (entry.train.vehicle_status !== 'in_transit') continue
    const p = entry.feature.properties
    const c = entry.feature.geometry.coordinates
    const track = resolveTrainTrack(entry.train, metrics)
    const carCount = p.kind === 'lrt_jabodebek' ? 6 : 2
    const pts = sampleRearTrail(
      [c[0], c[1]],
      p.bearing,
      track,
      carCount,
      1,
      TRAIL_2D_SEGMENTS + 1,
      TRAIL_2D_LENGTH_M,
    )
    for (let s = 0; s < TRAIL_2D_SEGMENTS; s++) {
      features.push({
        type: 'Feature',
        properties: {
          no: p.no,
          color: p.color,
          darkColor: p.darkColor,
          t: s / Math.max(1, TRAIL_2D_SEGMENTS - 1),
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [pts[s].lng, pts[s].lat],
            [pts[s + 1].lng, pts[s + 1].lat],
          ],
        },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

/** Builds a glide path following the rail polyline when both points snap to it. */
function glidePath(at: Vec, to: Vec, line: Array<Vec> | null, k: number) {
  if (line && line.length > 1) {
    const a = project(line, at, k)
    const b = project(line, to, k)
    const ahead = b.along - a.along
    if (
      a.off < SNAP_M &&
      b.off < SNAP_M &&
      ahead >= -10 &&
      ahead <= 3 * metres(at, to, k) + 160
    )
      return [at, ...line.slice(a.i + 1, b.i + 1), to]
  }
  return [at, to]
}

/** Evaluates a glide position and heading in degrees at time `t`. */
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

/** Creates a glide along `path` with precomputed cumulative segment lengths. */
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

/** Opacity expression fading in over `[inFrom, inTo]` and out over `[outFrom, outTo]`. */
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

/** Deterministic z-order key from a train ID so stacking stays stable across updates. */
function trainSortKey(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) % 1_000_000
}

/** Text size and circle radius (px) sized to fit a corridor code inside a badge. */
function badgeMetrics(label: string) {
  const textSize = label.length <= 2 ? 11 : label.length === 3 ? 10 : 8.5
  const radius = Math.max(11, label.length * textSize * 0.31 + 4)
  return { textSize, radius }
}

type TrainProperties = {
  code: string
  headsign: string
  no: string
  next: string
  color: string
  textColor: string
  darkColor: string
  darkTextColor: string
  bearing: number
  sortKey: number
  label: string
  textSize: number
  radius: number
  kind: VehicleKind
}

type TrainFeature = Feature<Point, TrainProperties>

/** Builds a GeoJSON point feature for one LRT train. */
function trainFeature(t: LrtTrain): TrainFeature {
  const label = t.route_code
  const color = hexColor(t.route_color, '555555')
  const darkColor = liftColorForDark(color)
  return {
    type: 'Feature',
    properties: {
      code: t.route_code,
      headsign: t.trip_headsign,
      no: t.train_id,
      next: t.next_stop_name,
      color,
      textColor: hexColor(t.route_text_color, 'ffffff'),
      darkColor,
      darkTextColor: contrastTextForHex(darkColor),
      bearing: Number.isFinite(t.bearing) ? t.bearing : 0,
      sortKey: trainSortKey(t.train_id),
      label,
      ...badgeMetrics(label),
      kind: classifyVehicle('LRT', t.route_code),
    },
    geometry: {
      type: 'Point',
      coordinates: [t.longitude, t.latitude],
    },
  }
}

/** Converts an array of trains to a GeoJSON FeatureCollection. */
function trainsToGeoJSON(
  trains: Array<LrtTrain>,
): FeatureCollection<Point, TrainProperties> {
  return {
    type: 'FeatureCollection',
    features: trains.map(trainFeature),
  }
}

/** Returns true when two per-route train count maps hold identical entries. */
function sameCounts(a: Map<string, number>, b: Map<string, number>) {
  if (a.size !== b.size) return false
  for (const [k, v] of a) if (b.get(k) !== v) return false
  return true
}

/** Builds a GeoJSON FeatureCollection of rail lines flipped from [lat, lon] to [lon, lat]. */
function toGeoJSON(routes: Array<LrtRoute>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: routes.flatMap((r) => {
      const color = hexColor(r.route_color, '555555')
      const darkColor = liftColorForDark(color)
      return r.directions.map((d) => ({
        type: 'Feature' as const,
        properties: {
          code: r.route_code,
          name: r.route_name,
          color,
          darkColor,
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: d.path.map(([lat, lon]) => [lon, lat]),
        },
      }))
    }),
  }
}

const VIADUCT_SAMPLE_M = 14
const VIADUCT_HALF_WIDTH_M = 3.4
const VIADUCT_MITER_CLAMP = 1.6
const VIADUCT_PIER_SPACING_M = 35
const VIADUCT_PIER_HALF_M = 0.9
const VIADUCT_PIER_GRID_M = 20

/**
 * Downsamples a [lon, lat] polyline so consecutive points sit at least `minM`
 * metres apart while keeping the first and last vertices.
 */
function downsamplePath(pts: Array<Vec>, k: number, minM: number): Array<Vec> {
  if (pts.length <= 2) return pts
  const out: Array<Vec> = [pts[0]]
  let last = pts[0]
  for (let i = 1; i + 1 < pts.length; i++) {
    if (metres(last, pts[i], k) >= minM) {
      out.push(pts[i])
      last = pts[i]
    }
  }
  const end = pts[pts.length - 1]
  if (metres(last, end, k) > 0.5) out.push(end)
  return out
}

/**
 * Builds elevated viaduct deck ribbons and pier pillars for the visible LRT
 * corridors using one representative direction per route.
 */
function buildViaductGeoJSON(routes: Array<LrtRoute>): {
  deck: FeatureCollection
  piers: FeatureCollection
} {
  const deckFeatures: FeatureCollection['features'] = []
  const pierFeatures: FeatureCollection['features'] = []
  const seenPiers = new Set<string>()
  let refLat = -6.225
  let refLon = 106.895
  let hasRef = false
  for (const r of routes) {
    if (r.directions.length === 0 || r.directions[0].path.length === 0) continue
    const first = r.directions[0].path[0]
    if (Number.isFinite(first[0]) && Number.isFinite(first[1])) {
      refLat = first[0]
      refLon = first[1]
      hasRef = true
      break
    }
  }
  if (!hasRef) {
    return {
      deck: { type: 'FeatureCollection', features: [] },
      piers: { type: 'FeatureCollection', features: [] },
    }
  }
  const k = Math.cos((refLat * Math.PI) / 180)
  const toLocal = ([lon, lat]: Vec): [number, number] => [
    (lon - refLon) * k * M_PER_DEG,
    (lat - refLat) * M_PER_DEG,
  ]
  const toLngLat = (x: number, y: number): Vec => [
    refLon + x / (k * M_PER_DEG),
    refLat + y / M_PER_DEG,
  ]

  routes.forEach((r, routeIdx) => {
    if (r.directions.length === 0) return
    const raw = r.directions[0].path
    if (raw.length < 2) return
    const flipped: Array<Vec> = raw.map(([lat, lon]) => [lon, lat])
    const sampled = downsamplePath(flipped, k, VIADUCT_SAMPLE_M)
    if (sampled.length < 2) return
    const local = sampled.map(toLocal)

    // Tiny vertical offset per corridor avoids z-fighting on shared tracks.
    const zOffset = -0.02 * (routeIdx % 3)
    const leftPts: Array<Vec> = []
    const rightPts: Array<Vec> = []
    for (let i = 0; i < local.length; i++) {
      let nx = 0
      let ny = 0
      let nRefX = 0
      let nRefY = 0
      let count = 0
      if (i > 0) {
        const dx = local[i][0] - local[i - 1][0]
        const dy = local[i][1] - local[i - 1][1]
        const len = Math.hypot(dx, dy)
        if (len > 1e-4) {
          const lnx = -dy / len
          const lny = dx / len
          nx += lnx
          ny += lny
          nRefX = lnx
          nRefY = lny
          count += 1
        }
      }
      if (i + 1 < local.length) {
        const dx = local[i + 1][0] - local[i][0]
        const dy = local[i + 1][1] - local[i][1]
        const len = Math.hypot(dx, dy)
        if (len > 1e-4) {
          const lnx = -dy / len
          const lny = dx / len
          nx += lnx
          ny += lny
          if (count === 0) {
            nRefX = lnx
            nRefY = lny
          }
          count += 1
        }
      }
      const nLen = Math.hypot(nx, ny)
      if (nLen < 1e-4) continue
      nx /= nLen
      ny /= nLen
      const dot = nx * nRefX + ny * nRefY
      const miterScale = dot > 0.25 ? Math.min(VIADUCT_MITER_CLAMP, 1 / dot) : 1
      const offset = VIADUCT_HALF_WIDTH_M * miterScale
      leftPts.push(
        toLngLat(local[i][0] + nx * offset, local[i][1] + ny * offset),
      )
      rightPts.push(
        toLngLat(local[i][0] - nx * offset, local[i][1] - ny * offset),
      )
    }
    if (leftPts.length >= 2) {
      deckFeatures.push({
        type: 'Feature',
        properties: {
          code: r.route_code,
          base: LRT_VIADUCT_DECK_BASE_M + zOffset,
          height: LRT_VIADUCT_DECK_HEIGHT_M + zOffset,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [[...leftPts, ...rightPts.reverse(), leftPts[0]]],
        },
      })
    }

    let nextPierDist = 0
    let run = 0
    for (let i = 0; i + 1 < local.length; i++) {
      const [ax, ay] = local[i]
      const [bx, by] = local[i + 1]
      const dx = bx - ax
      const dy = by - ay
      const segLen = Math.hypot(dx, dy)
      if (segLen < 1e-4) continue
      const tx = dx / segLen
      const ty = dy / segLen
      const px = -ty
      const py = tx
      while (nextPierDist <= run + segLen) {
        const u = Math.max(0, Math.min(1, (nextPierDist - run) / segLen))
        const cx = ax + dx * u
        const cy = ay + dy * u
        const cellKey = `${Math.round(cx / VIADUCT_PIER_GRID_M)},${Math.round(cy / VIADUCT_PIER_GRID_M)}`
        if (!seenPiers.has(cellKey)) {
          seenPiers.add(cellKey)
          const h = VIADUCT_PIER_HALF_M
          const c0 = toLngLat(cx - tx * h - px * h, cy - ty * h - py * h)
          const c1 = toLngLat(cx + tx * h - px * h, cy + ty * h - py * h)
          const c2 = toLngLat(cx + tx * h + px * h, cy + ty * h + py * h)
          const c3 = toLngLat(cx - tx * h + px * h, cy - ty * h + py * h)
          pierFeatures.push({
            type: 'Feature',
            properties: { code: r.route_code },
            geometry: {
              type: 'Polygon',
              coordinates: [[c0, c1, c2, c3, c0]],
            },
          })
        }
        nextPierDist += VIADUCT_PIER_SPACING_M
      }
      run += segLen
    }
  })

  return {
    deck: { type: 'FeatureCollection', features: deckFeatures },
    piers: { type: 'FeatureCollection', features: pierFeatures },
  }
}

/** Builds a GeoJSON FeatureCollection of LRT stations. */
function stopsToGeoJSON(stops: Array<LrtStop>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: stops.map((s) => ({
      type: 'Feature' as const,
      properties: {
        stop_id: s.stop_id,
        name: s.name,
        operator: s.operator,
        routes: s.routes.join(','),
        has_pid: s.has_pid,
      },
      geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
    })),
  }
}

/** Formats ETA seconds for compact station popup rows. */
function formatArrivalEta(seconds: number) {
  if (seconds <= 15) return 'Tiba'
  if (seconds < 60) return '< 1 mnt'
  const totalMins = Math.round(seconds / 60)
  if (totalMins < 60) return `${totalMins} mnt`
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  return mins === 0 ? `${hours} jam` : `${hours} jam ${mins} mnt`
}

/** Formats an updated timestamp as HH:MM WIB when possible. */
function formatUpdatedClock(raw: string) {
  if (!raw) return ''
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return raw
  return parsed.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  })
}

/** Formats the combined station ETA source label. */
function formatEtaSourceLabel(source: StopEtaResponse['source']) {
  if (source === 'pid+schedule') return 'PID Kemenhub + jadwal'
  if (source === 'pid') return 'PID Kemenhub'
  return 'Estimasi jadwal'
}

/** Popup content with a bold title over one line of text built via DOM APIs. */
function textCard(title: string, body: string) {
  const el = document.createElement('div')
  const strong = document.createElement('strong')
  strong.textContent = title
  const span = document.createElement('span')
  span.textContent = body
  el.append(strong, span)
  return el
}

/**
 * Renders live station ETA directions into `container` using DOM APIs and
 * textContent so API values never become markup.
 */
function renderStationEta(
  container: HTMLElement,
  data: StopEtaResponse,
  dark: boolean,
  onPickTrain: (trainId: string) => void,
) {
  container.replaceChildren()
  if (!data.directions.length) {
    const empty = document.createElement('p')
    empty.className = 'stop-eta-status'
    empty.textContent = 'Belum ada jadwal kedatangan berikutnya.'
    container.append(empty)
    return
  }

  for (const dir of data.directions) {
    const group = document.createElement('div')
    group.className = 'stop-eta-dir'

    const head = document.createElement('div')
    head.className = 'stop-eta-dir-head'
    const code = document.createElement('span')
    code.className = 'stop-eta-dir-code'
    code.textContent = dir.route_code
    const badgeColors = resolveRouteBadgeColors(
      dir.route_color,
      dir.route_text_color,
      dark,
      '555555',
    )
    code.style.background = badgeColors.background
    code.style.color = badgeColors.color
    const headsign = document.createElement('span')
    headsign.textContent = dir.headsign
      ? `Menuju ${dir.headsign}`
      : dir.route_code
    head.append(code, headsign)
    group.append(head)

    if (!dir.arrivals.length) {
      const none = document.createElement('p')
      none.className = 'stop-eta-status'
      none.textContent = 'Belum ada kereta aktif.'
      group.append(none)
      container.append(group)
      continue
    }

    const list = document.createElement('div')
    list.className = 'stop-eta-list'
    for (const arr of dir.arrivals) {
      const trainId = arr.train_id
      const row = document.createElement(trainId ? 'button' : 'div')
      row.className = 'stop-eta-item'
      if (row instanceof HTMLButtonElement && trainId) {
        row.type = 'button'
        row.addEventListener('click', (e) => {
          // Stop bubbling before detaching the popup so LrtTrainInfo stays open.
          e.stopPropagation()
          onPickTrain(trainId)
        })
      }

      const time = document.createElement('span')
      time.className = 'stop-eta-time'
      time.textContent = `${formatArrivalEta(arr.eta_seconds)} · ${arr.arrival_time}`

      const badge = document.createElement('span')
      badge.className = `stop-eta-badge ${
        arr.source === 'pid' ? 'stop-eta-badge-pid' : 'stop-eta-badge-schedule'
      }`
      badge.textContent = arr.source === 'pid' ? 'PID' : 'Jadwal'

      row.append(time, badge)
      list.append(row)
    }
    group.append(list)
    container.append(group)
  }

  const meta = document.createElement('p')
  meta.className = 'stop-eta-meta'
  const clock = formatUpdatedClock(data.updated_at)
  meta.textContent = clock
    ? `${formatEtaSourceLabel(data.source)} · ${clock}`
    : formatEtaSourceLabel(data.source)
  container.append(meta)
}

/**
 * Builds the station popup skeleton with header, route chips, and a live ETA
 * section that the caller populates and refreshes.
 */
function stationCard(
  name: string,
  operator: string,
  hasPid: boolean,
  codes: Array<string>,
  routes: Array<LrtRoute>,
  dark: boolean,
) {
  const el = document.createElement('div')
  const kind = document.createElement('small')
  kind.className = 'stop-kind'
  kind.textContent = `Stasiun LRT · ${operator}${hasPid ? ' · PID' : ''}`
  const title = document.createElement('strong')
  title.textContent = name

  const chips = document.createElement('ul')
  chips.className = 'stop-routes'
  chips.setAttribute('aria-label', 'Koridor yang berhenti di sini')
  const sorted = [...codes].sort((a, b) =>
    a.localeCompare(b, 'id', { numeric: true }),
  )
  for (const code of sorted) {
    const r = routes.find((x) => x.route_code === code)
    const chip = document.createElement('li')
    chip.textContent = code
    if (r) chip.title = r.route_name
    const badgeColors = resolveRouteBadgeColors(
      r?.route_color,
      r?.route_text_color,
      dark,
      '555555',
    )
    chip.style.background = badgeColors.background
    chip.style.color = badgeColors.color
    chips.append(chip)
  }

  const etaBox = document.createElement('div')
  etaBox.className = 'stop-eta'
  const loading = document.createElement('p')
  loading.className = 'stop-eta-status'
  loading.textContent = 'Memuat jadwal kedatangan…'
  etaBox.append(loading)

  el.append(kind, title, chips, etaBox)
  return { el, etaBox }
}

/**
 * Popup content listing stacked trains at one tap point so riders can pick
 * which train to inspect. Built with textContent so API values stay plain text.
 */
function trainPickerCard(
  trains: Array<{
    no: string
    code: string
    headsign: string
    color: string
    textColor: string
  }>,
  onPick: (no: string) => void,
) {
  const el = document.createElement('div')
  const count = document.createElement('small')
  count.className = 'stop-kind'
  count.textContent = `${trains.length} kereta di sini`
  const list = document.createElement('div')
  list.className = 'bus-picker'
  for (const t of trains) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'bus-picker-item'
    const code = document.createElement('span')
    code.className = 'bus-picker-code'
    code.textContent = t.code
    code.style.background = t.color
    code.style.color = t.textColor
    const headsign = document.createElement('span')
    headsign.className = 'bus-picker-headsign'
    headsign.textContent = t.headsign || t.no
    const no = document.createElement('span')
    no.className = 'bus-picker-no'
    no.textContent = t.no
    btn.append(code, headsign, no)
    btn.addEventListener('click', (e) => {
      // Detaching the popup before bubble would dismiss LrtTrainInfo as an outside click.
      e.stopPropagation()
      onPick(t.no)
    })
    list.append(btn)
  }
  el.append(count, list)
  return el
}

const KM_PER_DEG = 111.32

/** Finds the index and squared degree distance of the path point nearest to a train. */
function nearestPoint(path: Array<[number, number]>, train: LrtTrain) {
  let best = { i: -1, d: Infinity }
  path.forEach(([lat, lon], i) => {
    const d = (lat - train.latitude) ** 2 + (lon - train.longitude) ** 2
    if (d < best.d) best = { i, d }
  })
  return best
}

/** Matches a train to the direction polyline it is currently running on. */
function trainDirection(train: LrtTrain, routes: Array<LrtRoute>) {
  const dirs =
    routes.find((r) => r.route_code === train.route_code)?.directions ?? []
  const nearest = (path: Array<[number, number]>) => nearestPoint(path, train)
  return (
    dirs.find((d) => train.trip_id && d.trip_id === train.trip_id) ??
    dirs.find(
      (d) => train.trip_headsign && d.headsign === train.trip_headsign,
    ) ??
    dirs.reduce<(typeof dirs)[number] | undefined>(
      (a, d) => (!a || nearest(d.path).d < nearest(a.path).d ? d : a),
      undefined,
    )
  )
}

/** Returns the remaining rail polyline ahead of `train` as [lon, lat] points. */
function pathAhead(
  train: LrtTrain,
  routes: Array<LrtRoute>,
): Array<[number, number]> {
  const dir = trainDirection(train, routes)
  if (!dir) return []
  const { i } = nearestPoint(dir.path, train)
  return [
    [train.longitude, train.latitude],
    ...dir.path.slice(i + 1).map(([lat, lon]): [number, number] => [lon, lat]),
  ]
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

/** Bounding box around all route points widened by `km` on each side. */
function boundsAround(
  routes: Array<LrtRoute>,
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

/** Draws a north-pointing heading chevron in the corridor color, glowing on dark basemaps. */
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

/** Draws a composite corridor badge at 2x scale so front trains cleanly occlude rear labels. */
function trainBadge(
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

/** Syncs LRT-specific train and station layers with the resolved light or dark palette. */
function applyLrtLayerPalette(
  m: MlMap,
  palette: MapTimePalette,
  selectedTrain: string | null,
) {
  const isDark = palette.uiTone === 'dark'
  const colorProp = isDark ? 'darkColor' : 'color'
  const setPaint = (
    layerId: string,
    prop: Parameters<MlMap['setPaintProperty']>[1],
    value: unknown,
  ) => {
    if (m.getLayer(layerId)) m.setPaintProperty(layerId, prop, value as never)
  }

  setPaint('routes', 'line-color', ['get', colorProp])
  setPaint('route-ahead', 'line-color', ['get', colorProp])
  setPaint('train-trails', 'line-color', ['get', colorProp])
  setPaint('train-trails-glow', 'line-color', ['get', 'darkColor'])
  const trailBase = isDark ? 0.72 : 0.45
  const trailGlowBase = isDark ? 0.34 : 0
  const trailScale: number | ExpressionSpecification = selectedTrain
    ? ['case', ['==', ['get', 'no'], selectedTrain], 1, DIM_TRAIN_OPACITY]
    : 1
  setPaint('train-trails', 'line-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    VEHICLE_3D_ZOOM[0],
    ['*', trailBase, ['-', 1, ['*', ['get', 't'], 0.85]], trailScale],
    VEHICLE_3D_ZOOM[1],
    0,
  ])
  setPaint('train-trails-glow', 'line-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    VEHICLE_3D_ZOOM[0],
    ['*', trailGlowBase, ['-', 1, ['*', ['get', 't'], 0.85]], trailScale],
    VEHICLE_3D_ZOOM[1],
    0,
  ])
  setPaint('trains', 'circle-color', ['get', colorProp])
  setPaint('trains', 'circle-stroke-color', palette.busRim)
  setPaint('train-glow', 'circle-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    VEHICLE_3D_ZOOM[0],
    selectedTrain
      ? [
          'case',
          ['==', ['get', 'no'], selectedTrain],
          Math.min(0.9, palette.busGlowOpacity * 1.35),
          palette.busGlowOpacity * DIM_TRAIN_OPACITY,
        ]
      : palette.busGlowOpacity,
    VEHICLE_3D_ZOOM[1],
    0,
  ])
  if (m.getLayer('train-heading')) {
    m.setLayoutProperty(
      'train-heading',
      'icon-image',
      busHeadingIconExpr(palette.uiTone),
    )
  }
  if (m.getLayer('train-badge')) {
    m.setLayoutProperty(
      'train-badge',
      'icon-image',
      busBadgeIconExpr(palette.uiTone),
    )
  }
  const stationStroke = isDark ? '#e2e8f0' : '#1f2937'
  setPaint(
    'lrt-viaduct-piers',
    'fill-extrusion-color',
    isDark ? '#1e2532' : '#c3cad3',
  )
  setPaint(
    'lrt-viaduct-deck',
    'fill-extrusion-color',
    isDark ? '#2d3748' : '#dce1e8',
  )
  setPaint('stops', 'circle-color', palette.stopFill)
  setPaint('stops', 'circle-stroke-color', stationStroke)
  setPaint('stop-focus', 'circle-color', palette.halteColor)
  setPaint('stop-focus', 'circle-stroke-color', palette.halteColor)
  setPaint('stop-label', 'text-color', palette.stopText)
  setPaint('stop-label', 'text-halo-color', palette.labelHalo)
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
 * Isolated experimental LRT map using only /lrt/* endpoints. Displays
 * schedule-based train estimates calibrated with Kemenhub PID, rail lines,
 * and station popups with live ETA refresh.
 */
export function LrtMap({
  operators,
  onOperatorsChange,
  routes,
  onRoutesChange,
  showStations,
  onShowStationsChange,
}: {
  operators: Array<string>
  onOperatorsChange: (operators: Array<string>) => void
  routes: Array<string>
  onRoutesChange: (routes: Array<string>) => void
  showStations: boolean
  onShowStationsChange: (show: boolean) => void
}) {
  const operatorKey = operators.join(',')
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const data = useRef(toGeoJSON([]))
  const viaductRef = useRef<{
    deck: FeatureCollection
    piers: FeatureCollection
  }>({
    deck: { type: 'FeatureCollection', features: [] },
    piers: { type: 'FeatureCollection', features: [] },
  })
  const routesRef = useRef<Array<LrtRoute>>([])
  const trackMetricsRef = useRef(new Map<string, TrackMetric>())
  const trainData = useRef(trainsToGeoJSON([]))
  const glides = useRef(new Map<string, Glide>())
  const frame = useRef(0)
  const lastFrame = useRef(0)
  const [ready, setReady] = useState(false)
  const [operatorList, setOperatorList] = useState<Array<LrtOperator>>([])
  const [status, setStatus] = useState<'loading' | 'error' | 'done'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [count, setCount] = useState(0)
  const [routeCodes, setRouteCodes] = useState<Set<string>>(new Set())
  const fleetRef = useRef(new Map<string, LrtTrain>())
  const trainFeatures = useRef(
    new Map<string, { feature: TrainFeature; train: LrtTrain }>(),
  )
  const train3DRef = useRef<Bus3DLayerHandle | null>(null)
  const skyboxRef = useRef<SkyboxLayerHandle | null>(null)
  const [trainCounts, setTrainCounts] = useState<{
    perRoute: Map<string, number>
    shown: number
  }>(() => ({ perRoute: new Map(), shown: 0 }))
  const trainCountsRef = useRef(trainCounts)
  const [feed, setFeed] = useState<'connecting' | 'open' | 'closed'>(
    'connecting',
  )
  // Gate live train counts until the first SSE snapshot arrives to avoid flashing 0.
  const [hasSnapshot, setHasSnapshot] = useState(false)
  const hasSnapshotRef = useRef(false)
  hasSnapshotRef.current = hasSnapshot
  const [selectedTrain, setSelectedTrain] = useState<string | null>(null)
  const [trainSheetOpen, setTrainSheetOpen] = useState(true)
  const trainSheetOpenRef = useRef(true)
  const [followTrain, setFollowTrain] = useState(false)
  const followTrainRef = useRef(false)
  const [followCamera, setFollowCamera] = useState<FollowCameraMode>('chase')
  const followCameraRef = useRef<FollowCameraMode>('chase')
  const activeCameraModeRef = useRef<FollowCameraMode>('free')
  const followSettledRef = useRef(false)
  const followTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pitchAnimatingRef = useRef(false)
  const pitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingPitchResetRef = useRef(false)
  const zoomingRef = useRef(false)
  const rotatingRef = useRef(false)
  const draggingRef = useRef(false)
  // Pause camera jumpTo while a pointer is down so drags never abort on desktop or touch.
  const pointerDownRef = useRef(false)
  // Suppress MapLibre's synthetic click fired right after releasing a drag gesture.
  const suppressMapClickRef = useRef(false)
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  const [routeList, setRouteList] = useState<Array<LrtRoute>>([])
  const stopsRef = useRef<Array<LrtStop>>([])
  const [tab, setTab] = useState<'map' | 'filter' | 'info' | 'chat'>('map')
  const [sheet, setSheet] = useState<'filter' | 'info' | 'chat'>('filter')
  const [chat, setChat] = useState(false)
  const [wide, setWide] = useState(false)
  const wideRef = useRef(false)
  wideRef.current = wide
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 48rem)')
    /** Syncs viewport breakpoint for Disqus single-mount placement. */
    const sync = () => setWide(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const [christmas, setChristmas] = useState(false)
  const [mapMode, setMapMode] = useState<MapMode>(DEFAULT_MAP_MODE)
  // Deterministic midday start avoids SSR/hydration mismatches before reading localStorage.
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
      applyMapTimePalette(m, palette, {
        hasSelectedBus: selectedTrainRef.current !== null,
        selectedBusId: selectedTrainRef.current,
        hasPickedRoutes: pickedRef.current.size > 0,
        pickedRouteOpacity: PICKED_ROUTE_OPACITY,
        dimBusOpacity: DIM_TRAIN_OPACITY,
        bus3DZoom: VEHICLE_3D_ZOOM,
      })
      applyLrtLayerPalette(m, palette, selectedTrainRef.current)
      train3DRef.current?.setLighting(palette.bus3d)
      skyboxRef.current?.setPalette(skyboxPaletteFromMapTime(palette))
    })
    return () => {
      if (timeApplyRafRef.current !== 0) {
        cancelAnimationFrame(timeApplyRafRef.current)
        timeApplyRafRef.current = 0
      }
    }
  }, [ready, palette])

  /** Changes the map display mode and persists the rider's choice. */
  const handleMapModeChange = (next: MapMode) => {
    setMapMode(next)
    saveMapMode(next)
    if (next !== 'auto') setDevMinutes(null)
  }

  /** Overrides the active clock minute for local dev without touching localStorage. */
  const handleDevMinutesChange = (minutes: number) => {
    setDevMinutes(minutes)
    if (mapMode !== 'auto') setMapMode('auto')
  }

  /** Clears the local dev override and returns automatic mode to the device clock. */
  const handleResetDevTime = () => {
    setDevMinutes(null)
    setLiveMinutes(getDeviceMinutes())
    setMapMode('auto')
  }
  const rootRef = useRef<HTMLDivElement>(null)
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT)
  const [sidebarHidden, setSidebarHidden] = useState(false)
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
    let innerRaf = 0
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = requestAnimationFrame(() => setSidebarReady(true))
    })

    /** Keeps the sidebar width inside viewport limits when resized. */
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

  /** Syncs fullscreen state and temporarily hides the open desktop sidebar. */
  const handleFullscreenChange = (next: boolean) => {
    setFullscreen(next)
    if (next) {
      if (wide && !sidebarHidden) {
        autoHidSidebarRef.current = true
        setSidebarHidden(true)
      }
      return
    }
    if (autoHidSidebarRef.current) {
      autoHidSidebarRef.current = false
      setSidebarHidden(false)
    }
  }

  /** Toggles desktop sidebar visibility and persists the preference. */
  const handleToggleSidebar = () => {
    autoHidSidebarRef.current = false
    const next = !sidebarHidden
    setSidebarHidden(next)
    saveSidebarPrefs({ width: sidebarWidth, hidden: next })
  }

  /** Updates desktop sidebar width during drag or keyboard adjustment. */
  const handleWidthChange = (next: number) => {
    setSidebarWidth(next)
  }

  /** Persists a committed desktop sidebar width to localStorage. */
  const handleWidthCommit = (next: number) => {
    saveSidebarPrefs({ width: next, hidden: sidebarHidden })
  }

  /** Resets desktop sidebar width to the default clamped to the viewport. */
  const handleResetSidebar = () => {
    const next = clampSidebarWidth(SIDEBAR_DEFAULT, window.innerWidth)
    setSidebarWidth(next)
    saveSidebarPrefs({ width: next, hidden: sidebarHidden })
  }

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

  const allOperators = operators.length === 0
  const feedUrl = useMemo(() => {
    if (!routeCodes.size) return ''
    if (allOperators) return `${API}/lrt/trains`
    const codes = [...routeCodes].sort().join(',')
    return `${API}/lrt/trains?routes=${encodeURIComponent(codes)}`
  }, [routeCodes, allOperators])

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
      const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : durationMs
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

  /** Stops following the selected train while keeping the chosen camera mode preference. */
  const stopFollowTrain = useCallback(
    (options?: { easeOut?: boolean; deferReset?: boolean }) => {
      followTrainRef.current = false
      followSettledRef.current = false
      if (followTimerRef.current) {
        clearTimeout(followTimerRef.current)
        followTimerRef.current = null
      }
      setFollowTrain(false)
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

  /** Animates follow camera padding when the mobile train sheet collapses or expands. */
  const updateFollowPadding = useCallback((expanded: boolean) => {
    const m = map.current
    if (!m || !followTrainRef.current) return
    if (followTimerRef.current) {
      clearTimeout(followTimerRef.current)
      followTimerRef.current = null
    }
    const padding = followPadding(m, followCameraRef.current, expanded)
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : 280
    followSettledRef.current = false
    if (duration === 0) {
      m.setPadding(padding)
      followSettledRef.current = true
      syncTrains.current()
      return
    }
    // Pause follow loop updates while MapLibre interpolates padding.
    m.easeTo({ padding, duration })
    followTimerRef.current = setTimeout(() => {
      followTimerRef.current = null
      if (followTrainRef.current) {
        followSettledRef.current = true
        syncTrains.current()
      }
    }, duration + 50)
  }, [])

  /** Keeps post-drag clicks suppressed until a short delay after the drag finishes. */
  const markDragClickSuppressed = useCallback((scheduleClear = true) => {
    suppressMapClickRef.current = true
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current)
      suppressClickTimerRef.current = null
    }
    if (!scheduleClear) return
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickTimerRef.current = null
      suppressMapClickRef.current = false
    }, DRAG_CLICK_SUPPRESS_MS)
  }, [])

  /** Minimizes the mobile train sheet to the compact follow bar without stopping follow. */
  const minimizeTrainSheet = useCallback(() => {
    trainSheetOpenRef.current = false
    setTrainSheetOpen(false)
    if (followTrainRef.current) updateFollowPadding(false)
  }, [updateFollowPadding])

  /** Expands the mobile train sheet back to full train details. */
  const expandTrainSheet = useCallback(() => {
    trainSheetOpenRef.current = true
    setTrainSheetOpen(true)
    if (followTrainRef.current) updateFollowPadding(true)
  }, [updateFollowPadding])

  // Close the train detail card when the operator filter changes.
  useEffect(() => {
    stopFollowTrain()
    trainSheetOpenRef.current = true
    setTrainSheetOpen(true)
    setSelectedTrain(null)
  }, [operatorKey, stopFollowTrain])

  useEffect(() => {
    let cancelled = false
    let cleanupCanvas: (() => void) | undefined
    let stopPopup: { remove: () => void } | null = null
    let trainPopup: { remove: () => void } | null = null
    let etaCtrl: AbortController | null = null
    let etaTimer: ReturnType<typeof setInterval> | null = null

    /** Cancels active station ETA requests and the 30-second refresh timer. */
    const clearEtaRefresh = () => {
      etaCtrl?.abort()
      etaCtrl = null
      if (etaTimer !== null) {
        clearInterval(etaTimer)
        etaTimer = null
      }
    }

    void import('maplibre-gl').then(({ Map, Popup, setWorkerUrl }) => {
      if (cancelled || !container.current) return
      setWorkerUrl(workerUrl)
      const m = new Map({
        container: container.current,
        style: 'https://tiles.openfreemap.org/styles/positron',
        center: [106.895, -6.225],
        zoom: 11.2,
        maxZoom: MAX_ZOOM,
        maxPitch: MAX_PITCH,
        canvasContextAttributes: { antialias: true },
        attributionControl: false,
        pitchWithRotate: false,
        touchPitch: false,
      })
      m.setTransformCameraUpdate(({ zoom }) => {
        if (pitchAnimatingRef.current) return {}
        return {
          pitch:
            activeCameraModeRef.current === 'chase'
              ? chasePitchForZoom(zoom)
              : autoPitchForZoom(zoom),
        }
      })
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
        if (id.startsWith('badge|')) {
          const parts = id.split('|')
          if (parts.length !== 5) return
          const [, tone, label, color, textColor] = parts
          const isDarkBadge = tone === 'dark'
          const rim = isDarkBadge ? 'rgba(255, 255, 255, 0.88)' : '#ffffff'
          m.addImage(
            id,
            trainBadge(label, color, textColor, rim, isDarkBadge),
            {
              pixelRatio: 2,
            },
          )
        }
      })
      m.on('load', () => {
        if (cancelled) return
        const christmasMap = isChristmasSeason()
        const initialPalette = evaluateMapTimePalette(
          effectiveMinutesRef.current,
          christmasMap,
        )
        const dark = initialPalette.uiTone === 'dark'
        const stationStroke = dark ? '#e2e8f0' : '#1f2937'
        const waterColor = initialPalette.water
        const parkColor = initialPalette.park
        const woodColor = initialPalette.wood
        const grassColor = initialPalette.grass
        m.setPaintProperty('water', 'fill-color', waterColor)
        m.setPaintProperty('waterway', 'line-color', waterColor)
        m.setPaintProperty('park', 'fill-color', parkColor)
        m.setPaintProperty('landcover_wood', 'fill-color', woodColor)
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
            paint: { 'fill-color': grassColor },
          },
          'water',
        )
        const labels = m.getStyle().layers.find((l) => l.type === 'symbol')?.id
        const firstLayerId = m.getStyle().layers[0]?.id

        const skybox = createSkyboxLayer()
        skybox.setPalette(skyboxPaletteFromMapTime(initialPalette))
        skybox.setEnabled(followTrainRef.current)
        skyboxRef.current = skybox
        m.addLayer(skybox.layer, firstLayerId)
        m.setLight({
          anchor: 'viewport',
          color: '#ffffff',
          intensity: 0.35,
          position: [1.15, 210, 30],
        })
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
                christmasMap ? '#ebe7df' : '#e6e6e1',
                40,
                christmasMap ? '#e0dcd4' : '#dcdde2',
                120,
                christmasMap ? '#d3d8de' : '#cdd4e0',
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
                0.85,
              ],
              'fill-extrusion-vertical-gradient': true,
            },
          },
          labels,
        )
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
        const motionMs = matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 0
          : 400
        if (
          'openmaptiles' in m.getStyle().sources &&
          !m.getLayer('roads-night-glow')
        ) {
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
              'line-width': 11,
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
              'line-color': initialPalette.markerRim,
              'line-width': 7,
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
              'line-width': 4,
              'line-opacity': initialPalette.routeOpacity,
              'line-opacity-transition': { duration: motionMs },
            },
          },
          labels,
        )
        m.addSource('focus', { type: 'geojson', data: toGeoJSON([]) })
        m.addLayer(
          {
            id: 'route-ahead-glow',
            type: 'line',
            source: 'focus',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['get', 'darkColor'],
              'line-width': 16,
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
              'line-color': initialPalette.markerRim,
              'line-width': 9,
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
              'line-width': 6,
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
              'line-width': 2,
              'line-opacity': initialPalette.focusCoreOpacity,
            },
          },
          labels,
        )
        m.addSource('stops', { type: 'geojson', data: stopsToGeoJSON([]) })
        m.addLayer(
          {
            id: 'stops',
            type: 'circle',
            source: 'stops',
            layout: { visibility: 'none' },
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
              'circle-stroke-color': stationStroke,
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
        // Larger invisible circle around each station for reliable mobile taps.
        m.addLayer({
          id: 'stops-hit',
          type: 'circle',
          source: 'stops',
          layout: { visibility: 'none' },
          paint: { 'circle-radius': 18, 'circle-opacity': 0 },
        })
        m.addSource('stop-focus', { type: 'geojson', data: toGeoJSON([]) })
        m.addLayer({
          id: 'stop-focus',
          type: 'circle',
          source: 'stop-focus',
          paint: {
            'circle-radius': 13,
            'circle-color': initialPalette.halteColor,
            'circle-opacity': 0.16,
            'circle-stroke-color': initialPalette.halteColor,
            'circle-stroke-width': 2.5,
          },
        })
        m.addLayer({
          id: 'stop-label',
          type: 'symbol',
          source: 'stops',
          minzoom: STATION_LABEL_ZOOM,
          layout: {
            visibility: 'none',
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
        m.addSource('trains', {
          type: 'geojson',
          data: trainData.current,
          promoteId: 'no',
        })
        m.addLayer({
          id: 'train-glow',
          type: 'circle',
          source: 'trains',
          maxzoom: VEHICLE_3D_ZOOM[1],
          layout: { 'circle-sort-key': ['get', 'sortKey'] },
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['zoom'],
              10,
              9,
              LABEL_ZOOM[0],
              14,
              LABEL_ZOOM[1],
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
          maxzoom: LABEL_ZOOM[1],
          layout: {
            'circle-sort-key': ['get', 'sortKey'],
          },
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['zoom'],
              10,
              4,
              LABEL_ZOOM[0],
              6,
              LABEL_ZOOM[1],
              ['get', 'radius'],
            ],
            'circle-color': ['get', dark ? 'darkColor' : 'color'],
            'circle-stroke-width': 2,
            'circle-stroke-color': initialPalette.busRim,
          },
        })
        const train3D = createBus3DLayer(
          {
            forEachVehicle: (visit, visualScale) => {
              const metrics = trackMetricsRef.current
              for (const entry of trainFeatures.current.values()) {
                const p = entry.feature.properties
                const t = entry.train
                const c = entry.feature.geometry.coordinates
                const track = resolveTrainTrack(t, metrics)
                const carCount = p.kind === 'lrt_jabodebek' ? 6 : 2
                const cars = sampleArticulatedCars(
                  [c[0], c[1]],
                  p.bearing,
                  track,
                  carCount,
                  visualScale,
                )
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
                  p.no,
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
                )
              }
            },
          },
          { dimOpacity: 0.25 },
        )
        train3D.setSelected(selectedTrainRef.current)
        train3D.setLighting(initialPalette.bus3d)
        train3DRef.current = train3D
        m.addLayer(train3D.layer)
        m.addLayer({
          id: 'train-heading',
          type: 'symbol',
          source: 'trains',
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
          id: 'train-badge',
          type: 'symbol',
          source: 'trains',
          minzoom: LABEL_FADE[0],
          maxzoom: VEHICLE_3D_ZOOM[1] + 0.05,
          layout: {
            'icon-image': busBadgeIconExpr(initialPalette.uiTone),
            'icon-size': [
              'interpolate',
              ['linear'],
              ['zoom'],
              LABEL_FADE[0],
              0.78,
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
        applyMapTimePalette(m, initialPalette, {
          hasSelectedBus: selectedTrainRef.current !== null,
          selectedBusId: selectedTrainRef.current,
          hasPickedRoutes: pickedRef.current.size > 0,
          pickedRouteOpacity: PICKED_ROUTE_OPACITY,
          dimBusOpacity: DIM_TRAIN_OPACITY,
          bus3DZoom: VEHICLE_3D_ZOOM,
        })
        applyLrtLayerPalette(m, initialPalette, selectedTrainRef.current)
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
        for (const id of ['label_city', 'label_city_capital'])
          if (m.getLayer(id)) m.moveLayer(id)
        setReady(true)
      })

      /** Opens a MapLibre popup with `el` anchored at `at`. */
      const popup = (
        at: Parameters<InstanceType<typeof Popup>['setLngLat']>[0],
        el: HTMLElement,
        offset = 0,
        popupMaxWidth = '280px',
      ) =>
        new Popup({ closeButton: false, maxWidth: popupMaxWidth, offset })
          .setLngLat(at)
          .setDOMContent(el)
          .addTo(m)

      /** Collects unique trains hit by a 3D balloon or the invisible trains-hit layer. */
      const trainItemsAtPoint = (point: { x: number; y: number }) => {
        const seen = new Set<string>()
        const items: Array<{
          no: string
          code: string
          headsign: string
          color: string
          textColor: string
        }> = []
        for (const no of train3DRef.current?.hitTestBalloon(point.x, point.y) ??
          []) {
          if (!no || seen.has(no)) continue
          const entry = trainFeatures.current.get(no)
          if (!entry) continue
          const p = entry.feature.properties
          seen.add(no)
          items.push({
            no,
            code: p.code,
            headsign: p.headsign,
            color: paletteRef.current.uiTone === 'dark' ? p.darkColor : p.color,
            textColor:
              paletteRef.current.uiTone === 'dark'
                ? p.darkTextColor
                : p.textColor,
          })
        }
        const hits = m.getLayer('trains-hit')
          ? m.queryRenderedFeatures([point.x, point.y], {
              layers: ['trains-hit'],
            })
          : []
        for (const f of hits) {
          const p = f.properties
          const no = String(p.no ?? '')
          if (!no || seen.has(no)) continue
          seen.add(no)
          const isDark = paletteRef.current.uiTone === 'dark'
          items.push({
            no,
            code: String(p.code ?? ''),
            headsign: String(p.headsign ?? ''),
            color: String(
              isDark
                ? (p.darkColor ?? p.color ?? '#555555')
                : (p.color ?? '#555555'),
            ),
            textColor: String(
              isDark
                ? (p.darkTextColor ?? '#ffffff')
                : (p.textColor ?? '#ffffff'),
            ),
          })
        }
        return items
      }

      m.on('click', 'routes', (e) => {
        if (suppressMapClickRef.current) return
        if (trainItemsAtPoint(e.point).length) return
        if (
          m.getLayer('stops-hit') &&
          m.queryRenderedFeatures(e.point, { layers: ['stops-hit'] }).length
        )
          return
        const p = e.features?.[0]?.properties
        if (p) popup(e.lngLat, textCard(String(p.code), String(p.name)))
      })

      m.on('click', 'stops-hit', (e) => {
        if (suppressMapClickRef.current) return
        if (trainItemsAtPoint(e.point).length) return
        trainPopup?.remove()
        trainPopup = null
        clearEtaRefresh()
        const f = e.features?.[0]
        if (f?.geometry.type !== 'Point') return
        const stopId = String(f.properties.stop_id ?? '')
        if (!stopId) return
        const at = f.geometry.coordinates as [number, number]
        const focusSource = m.getSource<GeoJSONSource>('stop-focus')
        focusSource?.setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: at },
        })
        const { el, etaBox } = stationCard(
          String(f.properties.name ?? ''),
          String(f.properties.operator ?? 'LRT'),
          Boolean(f.properties.has_pid),
          String(f.properties.routes ?? '')
            .split(',')
            .filter(Boolean),
          routesRef.current,
          paletteRef.current.uiTone === 'dark',
        )
        const opened = popup(at, el, 14, '280px')
        stopPopup = opened

        /** Fetches live station ETA and renders arrival rows inside the popup. */
        const loadEta = () => {
          etaCtrl?.abort()
          const ctrl = new AbortController()
          etaCtrl = ctrl
          fetch(`${API}/lrt/stops/${encodeURIComponent(stopId)}/eta`, {
            signal: ctrl.signal,
          })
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
                  stopFollowTrain()
                  trainSheetOpenRef.current = true
                  setTrainSheetOpen(true)
                  setSelectedTrain(trainId)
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
            stopPopup = null
            clearEtaRefresh()
            focusSource?.setData(toGeoJSON([]))
          }
        })
      })

      m.on('click', (e) => {
        if (suppressMapClickRef.current) return
        setTab('map')
        const items = trainItemsAtPoint(e.point)
        if (!items.length) {
          trainPopup?.remove()
          trainPopup = null
          if (!wideRef.current && followTrainRef.current) {
            if (trainSheetOpenRef.current) minimizeTrainSheet()
            return
          }
          stopFollowTrain()
          trainSheetOpenRef.current = true
          setTrainSheetOpen(true)
          setSelectedTrain(null)
          return
        }
        trainPopup?.remove()
        trainPopup = null
        if (items.length === 1) {
          if (items[0].no === selectedTrainRef.current) {
            if (!wideRef.current && !trainSheetOpenRef.current)
              expandTrainSheet()
            return
          }
          stopFollowTrain()
          trainSheetOpenRef.current = true
          setTrainSheetOpen(true)
          setSelectedTrain(items[0].no)
          return
        }
        const opened = popup(
          e.lngLat,
          trainPickerCard(items, (no) => {
            opened.remove()
            if (no === selectedTrainRef.current) {
              if (!wideRef.current && !trainSheetOpenRef.current)
                expandTrainSheet()
              return
            }
            stopFollowTrain()
            trainSheetOpenRef.current = true
            setTrainSheetOpen(true)
            setSelectedTrain(no)
          }),
          12,
        )
        trainPopup = opened
        opened.on('close', () => {
          if (trainPopup === opened) trainPopup = null
        })
      })

      m.on('zoomstart', () => {
        zoomingRef.current = true
      })
      m.on('zoomend', () => {
        zoomingRef.current = false
      })
      m.on('moveend', () => {
        if (followTrainRef.current && !pitchAnimatingRef.current) {
          followSettledRef.current = true
        }
      })

      const interactiveLayers = ['routes', 'stops-hit', 'trains-hit']
      m.on('mousemove', (e) => {
        const layers = interactiveLayers.filter((id) => m.getLayer(id))
        const hitBalloon =
          (train3DRef.current?.hitTestBalloon(e.point.x, e.point.y).length ??
            0) > 0
        const hitLayer =
          layers.length > 0 &&
          m.queryRenderedFeatures(e.point, { layers }).length > 0
        m.getCanvas().style.cursor = hitBalloon || hitLayer ? 'pointer' : ''
      })

      const canvas = m.getCanvas()
      /** Pauses follow camera jumpTo while a pointer gesture is active on the map. */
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
      /** Warns when WebGL drops its rendering context and lets the browser restore it. */
      const onContextLost = (e: Event) => {
        e.preventDefault()
        setNotice(
          'Tampilan peta terganggu. Muat ulang halaman jika peta tetap kosong.',
        )
      }
      /** Clears the WebGL warning and requests a repaint when restored. */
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
        canvas.removeEventListener('pointerdown', onPointerDown)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerUp)
        window.removeEventListener('blur', onPointerUp)
        canvas.removeEventListener('webglcontextlost', onContextLost)
        canvas.removeEventListener('webglcontextrestored', onContextRestored)
      }
      map.current = m
    })

    return () => {
      cancelled = true
      clearEtaRefresh()
      stopPopup?.remove()
      trainPopup?.remove()
      cancelAnimationFrame(frame.current)
      cleanupCanvas?.()
      train3DRef.current = null
      skyboxRef.current = null
      map.current?.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    skyboxRef.current?.setEnabled(followTrain)
  }, [followTrain, ready])

  useEffect(() => {
    if (!feedUrl) {
      hasSnapshotRef.current = false
      setHasSnapshot(false)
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
      setFeed('connecting')
      hasSnapshotRef.current = false
      setHasSnapshot(false)
      const source = new EventSource(feedUrl)
      es = source
      source.onopen = () => {
        if (!closed && es === source) setFeed('open')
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
          for (const t of msg.trains) fleet.set(t.train_id, t)
          hasSnapshotRef.current = true
          setHasSnapshot(true)
        } else if (msg.type === 'delta') {
          for (const id of msg.remove ?? []) fleet.delete(id)
          for (const u of msg.upsert ?? []) {
            fleet.set(u.train_id, {
              ...fleet.get(u.train_id),
              ...u,
            } as LrtTrain)
          }
        } else return
        fleetRef.current = fleet
        syncTrains.current()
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

    /** Reconnects when the browser regains network access. */
    const onOnline = () => {
      if (!closed && es?.readyState !== EventSource.OPEN) connect()
    }
    /** Reconnects when a hidden tab becomes visible after a drop. */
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
  }, [feedUrl])

  const pickKey = routes.filter((c) => routeCodes.has(c)).join(',')
  const picked = useMemo(
    () => new Set(pickKey.split(',').filter(Boolean)),
    [pickKey],
  )
  const pickedRef = useRef(picked)
  pickedRef.current = picked
  const routeCodesRef = useRef(routeCodes)
  routeCodesRef.current = routeCodes
  const selectedTrainRef = useRef(selectedTrain)
  selectedTrainRef.current = selectedTrain
  const focusRef = useRef<{
    train: LrtTrain | undefined
    color: string
    darkColor: string
    path: Array<[number, number]>
    tail: Array<[number, number]>
  }>({
    train: undefined,
    color: '#555555',
    darkColor: liftColorForDark('#555555'),
    path: [],
    tail: [],
  })
  const syncTrains = useRef<() => void>(() => {})

  /** Syncs the live LRT fleet to counts, the focus line, and MapLibre sources. */
  syncTrains.current = () => {
    const codes = routeCodesRef.current
    const pick = pickedRef.current
    const perRoute = new Map<string, number>()
    const shown: Array<LrtTrain> = []
    for (const t of fleetRef.current.values()) {
      if (!codes.has(t.route_code)) continue
      if (!Number.isFinite(t.latitude) || !Number.isFinite(t.longitude)) {
        continue
      }
      perRoute.set(t.route_code, (perRoute.get(t.route_code) ?? 0) + 1)
      if (!pick.size || pick.has(t.route_code)) shown.push(t)
    }
    if (
      shown.length !== trainCountsRef.current.shown ||
      !sameCounts(perRoute, trainCountsRef.current.perRoute)
    ) {
      const next = { perRoute, shown: shown.length }
      trainCountsRef.current = next
      setTrainCounts(next)
    }

    const sel = selectedTrainRef.current
    const focusTrain = sel ? shown.find((t) => t.train_id === sel) : undefined
    if (
      sel &&
      hasSnapshotRef.current &&
      !focusTrain &&
      followTrainRef.current
    ) {
      stopFollowTrain()
    }
    const focusColor = focusTrain
      ? hexColor(focusTrain.route_color, '555555')
      : '#555555'
    const focusDarkColor = liftColorForDark(focusColor)
    const focusPath = focusTrain ? pathAhead(focusTrain, routesRef.current) : []
    const focusTail = focusPath.slice(1)
    focusRef.current = {
      train: focusTrain,
      color: focusColor,
      darkColor: focusDarkColor,
      path: focusPath,
      tail: focusTail,
    }
    const m = map.current
    m?.getSource<GeoJSONSource>('focus')?.setData({
      type: 'FeatureCollection',
      features:
        focusTrain && focusPath.length > 1
          ? [
              {
                type: 'Feature',
                properties: {
                  color: focusColor,
                  darkColor: focusDarkColor,
                },
                geometry: { type: 'LineString', coordinates: focusPath },
              },
            ]
          : [],
    })

    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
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
      const g = glides.current.get(id)
      const last = g?.path[g.path.length - 1]
      if (!g || last![0] !== to[0] || last![1] !== to[1]) {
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
        const dir = jump ? undefined : trainDirection(train, routesRef.current)
        const line = dir?.path.map(([lat, lon]): Vec => [lon, lat]) ?? null
        glides.current.set(
          id,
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
      const g2 = glides.current.get(id)!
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
        if (prev.route_code !== train.route_code) {
          const metrics = badgeMetrics(train.route_code)
          const nextKind = classifyVehicle('LRT', train.route_code)
          Object.assign(existing.feature.properties, {
            code: train.route_code,
            label: train.route_code,
            kind: nextKind,
            ...metrics,
          })
          propDiffs.push(
            { key: 'code', value: train.route_code },
            { key: 'label', value: train.route_code },
            { key: 'kind', value: nextKind },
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

    for (const id of glides.current.keys())
      if (!seen.has(id)) glides.current.delete(id)
    for (const id of trainFeatures.current.keys()) {
      if (!seen.has(id)) {
        trainFeatures.current.delete(id)
        remove.push(id)
      }
    }
    trainData.current.features = [...trainFeatures.current.values()].map(
      (x) => x.feature,
    )
    const trainSource = m?.getSource<GeoJSONSource>('trains')
    if (trainSource && (add.length || remove.length || update.length)) {
      void trainSource.updateData({
        ...(add.length ? { add } : {}),
        ...(remove.length ? { remove } : {}),
        ...(update.length ? { update } : {}),
      })
      train3DRef.current?.repaint()
    }
    if (m && m.getZoom() < VEHICLE_3D_ZOOM[1] + 0.05) {
      m.getSource<GeoJSONSource>('train-trails')?.setData(
        buildTrailsGeoJSON(
          trainFeatures.current.values(),
          trackMetricsRef.current,
        ),
      )
    }

    cancelAnimationFrame(frame.current)
    if (!m || !trainSource) return

    /** Advances active train glides along their polylines on each frame. */
    function draw(t: number) {
      let busy = false
      const dt = Math.min(1000, t - lastFrame.current)
      const turn = 1 - Math.exp(-dt / TURN_MS)
      lastFrame.current = t
      const selId = selectedTrainRef.current
      const frameUpdates: Array<GeoJSONFeatureDiff> = []
      let selectedMovedAt: Vec | null = null
      for (const [id, entry] of trainFeatures.current) {
        const g = glides.current.get(id)
        if (!g) continue
        const { at, heading } = glideAt(g, t)
        const prevCoords = entry.feature.geometry.coordinates
        const coordChanged =
          Math.abs(prevCoords[0] - at[0]) > 1e-7 ||
          Math.abs(prevCoords[1] - at[1]) > 1e-7
        // Keep the track tangent bearing while stopped at a station so chase camera stays aligned.
        const aim = heading ?? (g.moved ? g.h : (bearings.get(id) ?? g.h))
        const diff = ((aim - g.h + 540) % 360) - 180
        g.h = still ? aim : (g.h + diff * turn + 360) % 360
        const bearingChanged =
          Math.abs(entry.feature.properties.bearing - g.h) > 0.1
        if (coordChanged) {
          entry.feature.geometry.coordinates = at
          if (id === selId) selectedMovedAt = at
        }
        if (bearingChanged) entry.feature.properties.bearing = g.h
        if (coordChanged || bearingChanged) {
          frameUpdates.push({
            id,
            ...(coordChanged
              ? { newGeometry: { type: 'Point', coordinates: at } }
              : {}),
            ...(bearingChanged
              ? { addOrUpdateProperties: [{ key: 'bearing', value: g.h }] }
              : {}),
          })
        }
        busy ||= heading !== null || Math.abs(diff) > 0.5
      }
      const mm = map.current
      if (frameUpdates.length) {
        void mm?.getSource<GeoJSONSource>('trains')?.updateData({
          update: frameUpdates,
        })
        if (mm && mm.getZoom() < VEHICLE_3D_ZOOM[1] + 0.05) {
          mm.getSource<GeoJSONSource>('train-trails')?.setData(
            buildTrailsGeoJSON(
              trainFeatures.current.values(),
              trackMetricsRef.current,
            ),
          )
        }
        train3DRef.current?.repaint()
      }
      // Keep the route-ahead line attached to the gliding selected train.
      if (mm && selectedMovedAt && focusRef.current.tail.length > 0) {
        mm.getSource<GeoJSONSource>('focus')?.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                color: focusRef.current.color,
                darkColor: focusRef.current.darkColor,
              },
              geometry: {
                type: 'LineString',
                coordinates: [selectedMovedAt, ...focusRef.current.tail],
              },
            },
          ],
        })
      }
      if (
        mm &&
        selId &&
        followTrainRef.current &&
        followSettledRef.current &&
        !zoomingRef.current &&
        !rotatingRef.current &&
        !pointerDownRef.current &&
        !draggingRef.current
      ) {
        const selEntry = trainFeatures.current.get(selId)
        if (selEntry) {
          const selAt = selEntry.feature.geometry.coordinates as [
            number,
            number,
          ]
          const mode = followCameraRef.current
          if (mode === 'chase') {
            const targetBearing = selEntry.feature.properties.bearing
            const curBearing = mm.getBearing()
            const bDiff = shortestAngleDelta(curBearing, targetBearing)
            // Clamp camera dt so the first frame after a pause never snaps abruptly.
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
      frame.current = busy && mm ? requestAnimationFrame(draw) : 0
    }
    frame.current = requestAnimationFrame(draw)
  }

  useEffect(() => {
    syncTrains.current()
  }, [ready, routeCodes, pickKey, selectedTrain])

  const { perRoute, shown: shownCount } = trainCounts

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const on: ExpressionSpecification = [
      '==',
      ['get', 'no'],
      selectedTrain ?? '',
    ]
    const dim: number | ExpressionSpecification = selectedTrain
      ? ['case', on, 1, DIM_TRAIN_OPACITY]
      : 1
    applyRouteAndBusGlow(m, paletteRef.current, {
      hasSelectedBus: selectedTrain !== null,
      selectedBusId: selectedTrain,
      hasPickedRoutes: pickedRef.current.size > 0,
      pickedRouteOpacity: PICKED_ROUTE_OPACITY,
      dimBusOpacity: DIM_TRAIN_OPACITY,
      bus3DZoom: VEHICLE_3D_ZOOM,
    })
    applyLrtLayerPalette(m, paletteRef.current, selectedTrain)
    m.setPaintProperty('trains', 'circle-opacity', dim)
    m.setPaintProperty('trains', 'circle-stroke-opacity', dim)
    m.setPaintProperty(
      'stops',
      'circle-opacity',
      selectedTrain ? DIM_TRAIN_OPACITY : 1,
    )
    m.setPaintProperty(
      'stops',
      'circle-stroke-opacity',
      selectedTrain ? DIM_TRAIN_OPACITY : 1,
    )
    m.setPaintProperty(
      'stop-label',
      'text-opacity',
      selectedTrain ? DIM_TRAIN_OPACITY : 1,
    )
    train3DRef.current?.setSelected(selectedTrain)
    m.setPaintProperty(
      'train-badge',
      'icon-opacity',
      fadeInOut(LABEL_FADE, VEHICLE_3D_ZOOM, dim),
    )
    m.setPaintProperty(
      'train-heading',
      'icon-opacity',
      fadeInOut(ARROW_ZOOM, VEHICLE_3D_ZOOM, dim),
    )
    const sortKey: ExpressionSpecification = selectedTrain
      ? ['case', on, SELECTED_SORT_KEY, ['get', 'sortKey']]
      : ['get', 'sortKey']
    m.setLayoutProperty('trains', 'circle-sort-key', sortKey)
    m.setLayoutProperty('train-glow', 'circle-sort-key', sortKey)
    m.setLayoutProperty('trains-hit', 'circle-sort-key', sortKey)
    m.setLayoutProperty('train-heading', 'symbol-sort-key', sortKey)
    m.setLayoutProperty('train-badge', 'symbol-sort-key', sortKey)

    const { train, path } = focusRef.current
    if (!train || followTrainRef.current) return
    if (locMode.current === 'follow') setLocMode('free')
    const desktop = matchMedia('(min-width: 768px)').matches
    const padding = desktop
      ? { top: 60, right: 60, bottom: 60, left: 380 }
      : { top: 40, right: 40, bottom: innerHeight * 0.45 + 56, left: 40 }
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : 600
    if (path.length > 1) {
      const b = pathBounds(path)
      if (b)
        m.fitBounds(b, {
          padding,
          duration,
          maxZoom: 15.5,
          bearing: m.getBearing(),
        })
    } else if (
      Number.isFinite(train.longitude) &&
      Number.isFinite(train.latitude)
    ) {
      m.easeTo({ center: [train.longitude, train.latitude], padding, duration })
    }
  }, [selectedTrain, ready])

  /** Animates the map camera into free or chase follow mode. */
  const applyFollowCamera = (mode: FollowCameraMode, durationMs: number) => {
    const m = map.current
    const sel = selectedTrainRef.current
    if (!m || !sel) return
    const entry = trainFeatures.current.get(sel)
    if (!entry) return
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
    const at = entry.feature.geometry.coordinates as [number, number]
    const targetBearing = entry.feature.properties.bearing
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : durationMs
    if (mode === 'chase') {
      m.easeTo({
        center: at,
        zoom: CHASE_TRAIN_ZOOM,
        pitch: CHASE_PITCH,
        bearing:
          m.getBearing() + shortestAngleDelta(m.getBearing(), targetBearing),
        padding: followPadding(m, 'chase', trainSheetOpenRef.current),
        duration,
      })
    } else {
      const targetZoom = Math.min(
        Math.max(m.getZoom(), FOLLOW_TRAIN_ZOOM),
        MAX_ZOOM,
      )
      m.easeTo({
        center: at,
        zoom: targetZoom,
        pitch: autoPitchForZoom(targetZoom),
        padding: followPadding(m, 'free', trainSheetOpenRef.current),
        duration,
      })
    }
    /** Marks the follow camera as settled once the transition finishes. */
    const settle = () => {
      pitchAnimatingRef.current = false
      if (followTrainRef.current) {
        followSettledRef.current = true
        syncTrains.current()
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
  }

  /** Toggles live 3D camera follow mode on the currently selected train. */
  const toggleFollowTrain = () => {
    const m = map.current
    const sel = selectedTrainRef.current
    if (!m || !sel) return
    if (followTrainRef.current) {
      stopFollowTrain({ easeOut: true })
      return
    }
    if (!trainFeatures.current.has(sel)) return
    if (locMode.current === 'follow') setLocMode('free')
    // Minimize before computing padding so mobile follow starts with a wide map view.
    if (!wideRef.current) {
      trainSheetOpenRef.current = false
      setTrainSheetOpen(false)
    }
    followTrainRef.current = true
    setFollowTrain(true)
    applyFollowCamera(followCameraRef.current, 650)
  }

  /** Toggles third-person forward chase camera while following a train. */
  const toggleChaseCamera = () => {
    const next: FollowCameraMode =
      followCameraRef.current === 'chase' ? 'free' : 'chase'
    followCameraRef.current = next
    setFollowCamera(next)
    if (followTrainRef.current) applyFollowCamera(next, 500)
  }

  /**
   * Switches off chase camera when the compass is clicked while following.
   * Returns true when this handler also runs the combined reset animation.
   */
  const handleCompassResetNorth = (): boolean => {
    const m = map.current
    if (followTrainRef.current && followCameraRef.current !== 'free' && m) {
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
      const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : 400
      m.easeTo({
        bearing: 0,
        zoom: targetZoom,
        pitch: autoPitchForZoom(targetZoom),
        padding: followPadding(m, 'free', trainSheetOpenRef.current),
        duration,
      })
      /** Marks the follow camera as settled once north reset finishes. */
      const settle = () => {
        pitchAnimatingRef.current = false
        if (followTrainRef.current) {
          followSettledRef.current = true
          syncTrains.current()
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
    if (followTrainRef.current) setFreeCamera()
    return false
  }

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
    fetch(`${API}/lrt/operators`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { operators: Array<LrtOperator> }) => {
        if (!ctrl.signal.aborted) setOperatorList(d.operators)
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [attempt])

  useEffect(() => {
    if (!ready) return
    const ctrl = new AbortController()
    setStatus('loading')
    map.current?.setPaintProperty('routes', 'line-opacity', 0)
    if (map.current?.getLayer('routes-glow')) {
      map.current.setPaintProperty('routes-glow', 'line-opacity', 0)
    }
    const qs = operatorKey ? `?operator=${encodeURIComponent(operatorKey)}` : ''
    fetch(`${API}/lrt/routes${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { routes: Array<LrtRoute> }) => {
        if (ctrl.signal.aborted) return
        routesRef.current = d.routes
        trackMetricsRef.current = buildTrackMetricMap(d.routes)
        setRouteList(d.routes)
        const m = map.current
        if (m) {
          applyRouteAndBusGlow(m, paletteRef.current, {
            hasSelectedBus: selectedTrainRef.current !== null,
            selectedBusId: selectedTrainRef.current,
            hasPickedRoutes: pickedRef.current.size > 0,
            pickedRouteOpacity: PICKED_ROUTE_OPACITY,
            dimBusOpacity: DIM_TRAIN_OPACITY,
            bus3DZoom: VEHICLE_3D_ZOOM,
          })
        }
        const b = boundsAround(d.routes, 5)
        if (m && b) {
          m.setMaxBounds(b)
          m.fitBounds(b, {
            padding: 40,
            duration: matchMedia('(prefers-reduced-motion: reduce)').matches
              ? 0
              : 600,
            bearing: m.getBearing(),
          })
        }
        setCount(d.routes.length)
        setRouteCodes(new Set(d.routes.map((r) => r.route_code)))
        setStatus('done')
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setStatus('error')
      })
    return () => ctrl.abort()
  }, [ready, operatorKey, attempt])

  /** Draws loaded stations, narrowing to picked corridors when selected. */
  const drawStops = () => {
    const pick = pickedRef.current
    map.current
      ?.getSource<GeoJSONSource>('stops')
      ?.setData(
        stopsToGeoJSON(
          pick.size
            ? stopsRef.current.filter((s) => s.routes.some((c) => pick.has(c)))
            : stopsRef.current,
        ),
      )
  }

  const framePending = useRef(false)

  /** Fits the map viewport to the picked LRT corridors. */
  const framePick = () => {
    const m = map.current
    const pick = pickedRef.current
    const b =
      m && pick.size
        ? boundsAround(
            routesRef.current.filter((r) => pick.has(r.route_code)),
            0.5,
          )
        : null
    if (!m || !b) return
    const desktop = matchMedia('(min-width: 768px)').matches
    m.fitBounds(b, {
      padding: desktop
        ? { top: 140, right: 60, bottom: 60, left: 60 }
        : { top: 130, right: 32, bottom: 88, left: 32 },
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : 600,
      bearing: m.getBearing(),
    })
  }

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const visibleRoutes = picked.size
      ? routeList.filter((r) => picked.has(r.route_code))
      : routeList
    data.current = toGeoJSON(visibleRoutes)
    viaductRef.current = buildViaductGeoJSON(visibleRoutes)
    m.getSource<GeoJSONSource>('routes')?.setData(data.current)
    m.getSource<GeoJSONSource>('lrt-viaduct-piers')?.setData(
      viaductRef.current.piers,
    )
    m.getSource<GeoJSONSource>('lrt-viaduct-deck')?.setData(
      viaductRef.current.deck,
    )
    applyRouteAndBusGlow(m, paletteRef.current, {
      hasSelectedBus: selectedTrainRef.current !== null,
      selectedBusId: selectedTrainRef.current,
      hasPickedRoutes: picked.size > 0,
      pickedRouteOpacity: PICKED_ROUTE_OPACITY,
      dimBusOpacity: DIM_TRAIN_OPACITY,
      bus3DZoom: VEHICLE_3D_ZOOM,
    })
    drawStops()
    if (!picked.size) return
    if (tab !== 'map' && !wide) framePending.current = true
    else framePick()
  }, [ready, routeList, pickKey])

  useEffect(() => {
    if (tab !== 'map' || !framePending.current) return
    framePending.current = false
    framePick()
  }, [tab])

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const visibility = showStations ? 'visible' : 'none'
    m.setLayoutProperty('stops', 'visibility', visibility)
    m.setLayoutProperty('stops-hit', 'visibility', visibility)
    m.setLayoutProperty('stop-label', 'visibility', visibility)
    if (!showStations) return
    const ctrl = new AbortController()
    const qs = operatorKey ? `?operator=${encodeURIComponent(operatorKey)}` : ''
    fetch(`${API}/lrt/stops${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d: { stops: Array<LrtStop> }) => {
        if (ctrl.signal.aborted) return
        stopsRef.current = d.stops
        drawStops()
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setNotice('Gagal memuat stasiun LRT.')
      })
    return () => ctrl.abort()
  }, [ready, operatorKey, showStations, attempt])

  const focus =
    'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'
  /** Disqus embed mounted only on the active layout container. */
  const discussion = () => (
    <DiscussionEmbed
      shortname="transjakarta"
      config={{
        url: `${window.location.origin}/lrt`,
        identifier: 'peta-lrt',
        title: 'LRT Live (Beta)',
        language: 'id',
      }}
    />
  )
  const shown = operators.length
    ? operators
    : operatorList.map((op) => op.operator)
  /** Toggles one operator; selecting all operators clears the filter param. */
  const toggleOperator = (op: string) => {
    const next = shown.includes(op)
      ? shown.filter((s) => s !== op)
      : operatorList
          .map((x) => x.operator)
          .filter((x) => x === op || shown.includes(x))
    onOperatorsChange(next.length === operatorList.length ? [] : next)
  }
  /** Adds or removes a corridor code from the active filter. */
  const toggleRoute = (code: string) =>
    onRoutesChange(
      picked.has(code)
        ? [...picked].filter((c) => c !== code)
        : [...picked, code],
    )
  const available = [...routeList].sort((a, b) =>
    a.route_code.localeCompare(b.route_code, 'id', { numeric: true }),
  )
  const routeTotal = picked.size || count
  /** Hides a panel section on phones unless tab `t` is open. */
  const onTab = (t: typeof sheet) => (sheet === t ? '' : 'max-md:hidden')

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    /** Releases user and train follow modes when the user drags the map. */
    const letGo = () => {
      draggingRef.current = true
      markDragClickSuppressed(false)
      if (locMode.current === 'follow') {
        locMode.current = 'free'
        setLoc('free')
      }
      if (followTrainRef.current) stopFollowTrain({ deferReset: true })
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
        followTrainRef.current &&
        followCameraRef.current !== 'free'
      ) {
        setFreeCamera()
        activeCameraModeRef.current = 'free'
        pitchAnimatingRef.current = true
        pendingPitchResetRef.current = true
      }
    }
    /** Clears rotation tracking and eases pitch back after a manual rotate. */
    const onRotateEnd = () => {
      rotatingRef.current = false
      if (!pendingPitchResetRef.current) return
      pendingPitchResetRef.current = false
      releaseFollowCamera(
        m,
        followTrainRef.current
          ? followPadding(m, 'free', trainSheetOpenRef.current)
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
    stopFollowTrain,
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

  /** Updates locate mode in both ref and React state. */
  const setLocMode = (mode: typeof locMode.current) => {
    locMode.current = mode
    setLoc(mode)
  }

  /** Stops geolocation watching and removes the user pin from the map. */
  const stopLocating = () => {
    if (watchId.current !== null)
      navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
    lastFix.current = null
    userPin.current?.remove()
    userPin.current = null
    map.current
      ?.getSource<GeoJSONSource>('user-accuracy')
      ?.setData(toGeoJSON([]))
    setLocMode('off')
  }

  /** Updates the user marker and accuracy circle on a new GPS fix. */
  const onFix = async ({ coords }: GeolocationPosition) => {
    const m = map.current
    if (!m || watchId.current === null) return
    const at: [number, number] = [coords.longitude, coords.latitude]
    if (m.getMaxBounds()?.contains(at) === false) {
      stopLocating()
      setNotice('Lokasi Anda di luar jangkauan koridor LRT yang ditampilkan.')
      return
    }
    lastFix.current = at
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
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : undefined
    if (locMode.current === 'searching') {
      setLocMode('follow')
      m.flyTo({ center: at, zoom: Math.max(m.getZoom(), 15), duration })
    } else if (locMode.current === 'follow') {
      m.easeTo({ center: at, duration: duration ?? 500 })
    }
  }

  /** Handles denied permission or temporary geolocation errors. */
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

  /** Starts watching the user's location or re-centers on the last fix. */
  const locate = () => {
    if (locMode.current === 'off') {
      if (!('geolocation' in navigator)) {
        setNotice('Perangkat ini tidak mendukung lokasi.')
        return
      }
      stopFollowTrain()
      setNotice(null)
      setLocMode('searching')
      watchId.current = navigator.geolocation.watchPosition(
        (pos) => void onFix(pos),
        onFixError,
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
      )
    } else if (lastFix.current) {
      stopFollowTrain()
      setLocMode('follow')
      map.current?.easeTo({
        center: lastFix.current,
        zoom: Math.max(map.current.getZoom(), 15),
      })
    }
  }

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
  const trainCount = shownCount.toLocaleString('id-ID')
  const liveState = (
    <p
      aria-live="polite"
      className="m-0 flex shrink-0 items-center gap-2 text-sm font-semibold"
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full ${
          feed === 'open'
            ? 'bg-[#1e8e3e]'
            : feed === 'closed'
              ? 'bg-[#d93025]'
              : 'animate-pulse bg-[#f29900] motion-reduce:animate-none'
        }`}
      />
      <span className="sr-only">Data LRT: </span>
      {feed === 'open'
        ? 'Terhubung'
        : feed === 'closed'
          ? 'Menyambung ulang…'
          : 'Menyambungkan…'}
    </p>
  )
  const retry = (
    <button
      type="button"
      onClick={() => setAttempt((a) => a + 1)}
      className={`h-11 shrink-0 cursor-pointer rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-ink)] transition-[filter,scale] duration-150 hover:brightness-110 active:scale-95 md:h-10 ${focus}`}
    >
      Coba lagi
    </button>
  )

  return (
    <div
      ref={rootRef}
      className={`h-full bg-[var(--ground)] md:flex ${fullscreen ? 'fixed inset-0 z-40' : 'relative'}`}
    >
      <aside
        id="lrt-desktop-sidebar"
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
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="m-0 shrink-0 whitespace-nowrap text-xl font-bold leading-tight">
                Tije · LRT
              </h1>
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-[#fef7e0] px-2.5 py-0.5 text-xs font-bold text-[#8a5300]">
                Eksperimental
              </span>
              <span
                aria-hidden="true"
                className="christmas-only items-center"
                title="Edisi Natal"
              >
                <FestivePineIcon className="h-5 w-5" />
              </span>
            </div>
            <p className="m-0 mt-1 text-sm text-[var(--ink-soft)]">
              LRT Jakarta dan LRT Jabodebek
            </p>
            <Link
              to="/"
              className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--field)] px-3 text-xs font-semibold text-[var(--ink)] no-underline transition-colors duration-150 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-on-soft)]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
              Peta Transjakarta
            </Link>
          </header>

          <fieldset className={`m-0 border-0 p-0 ${onTab('filter')}`}>
            <legend className="mb-3 text-base font-bold">Operator</legend>
            <div className="flex flex-wrap gap-2">
              {operatorList.map((op) => {
                const on = shown.includes(op.operator)
                return (
                  <label key={op.operator} className={chip}>
                    <input
                      type="checkbox"
                      className="peer sr-only"
                      checked={on}
                      disabled={on && shown.length === 1}
                      onChange={() => toggleOperator(op.operator)}
                    />
                    {tick}
                    {op.operator}
                    <span className="font-medium tabular-nums opacity-70">
                      {op.routes}
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <fieldset className={`m-0 border-0 p-0 ${onTab('filter')}`}>
            <legend className="text-base font-bold">Koridor</legend>
            <p className="mb-3 mt-1 text-sm text-[var(--ink-soft)]">
              Jumlah kereta aktif per koridor. Pilih untuk menampilkan koridor
              itu saja.
            </p>
            {available.length ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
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
                {available.map((r) => (
                  <label
                    key={r.route_code}
                    className={chip}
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
                      className="min-w-7 rounded-md px-1.5 text-center text-xs font-bold leading-5 tabular-nums"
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
                    {hasSnapshot && (
                      <span className="font-medium tabular-nums opacity-70">
                        {perRoute.get(r.route_code) ?? 0}
                        <span className="sr-only"> kereta</span>
                      </span>
                    )}
                  </label>
                ))}
              </div>
            ) : (
              <p className="m-0 text-sm text-[var(--ink-soft)]">
                {status === 'loading'
                  ? 'Memuat koridor…'
                  : 'Belum ada koridor yang tersedia.'}
              </p>
            )}
          </fieldset>

          <section aria-label="Ringkasan" className={onTab('info')}>
            {status === 'error' ? (
              <div className="fade-in flex flex-col items-start gap-3">
                <p className="m-0">
                  Gagal memuat koridor LRT dari <code>{API}</code>. Periksa
                  koneksi, lalu coba lagi.
                </p>
                {retry}
              </div>
            ) : status === 'loading' ? (
              <div
                aria-label="Memuat koridor LRT…"
                className="flex flex-col gap-2.5"
              >
                <span className="h-6 w-48 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
                <span className="h-4 w-full animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
              </div>
            ) : (
              <div className="fade-in">
                <p className="m-0 text-lg font-bold tabular-nums">
                  {feed === 'open' && hasSnapshot
                    ? `${trainCount} kereta aktif di ${routeTotal} koridor`
                    : feed === 'open'
                      ? `Memuat kereta di ${routeTotal} koridor…`
                      : `${routeTotal} koridor di peta`}
                </p>
                <p className="mb-0 mt-1 text-sm text-[var(--ink-soft)]">
                  Pilih kereta, garis koridor, atau stasiun di peta untuk
                  melihat estimasi kedatangan.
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
            <div className="flex flex-col gap-2 md:hidden">
              <span className="inline-flex w-fit shrink-0 whitespace-nowrap items-center rounded-full bg-[#fef7e0] px-2.5 py-0.5 text-xs font-bold text-[#8a5300]">
                Eksperimental
              </span>
              <Link
                to="/"
                className="flex min-h-11 items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--field)] px-3.5 text-sm font-semibold text-[var(--ink)] no-underline transition-colors duration-150 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-on-soft)]"
              >
                <span>Peta Transjakarta</span>
                <span className="text-xs font-medium text-[var(--ink-soft)]">
                  Kembali
                </span>
              </Link>
            </div>
            <p className="christmas-only-block m-0 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-on-soft)]">
              <FestivePineIcon className="h-4 w-4 shrink-0" />
              <span>Edisi Natal · Selamat Natal dan Tahun Baru</span>
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4 text-sm leading-snug text-[var(--ink-soft)]">
              <li>
                Posisi kereta adalah estimasi berbasis jadwal GTFS yang
                dikalibrasi dengan PID Kemenhub, bukan GPS langsung di kereta.
              </li>
              <li>
                Waktu tiba dapat berbeda dari kondisi lapangan saat terjadi
                gangguan atau perubahan headway.
              </li>
            </ul>
            <p className="m-0 text-sm leading-snug text-[var(--ink-soft)]">
              Bukan aplikasi resmi PT LRT Jakarta maupun PT KAI (LRT Jabodebek).
            </p>
            <p className="m-0 text-xs leading-relaxed text-[var(--ink-soft)] [&_a]:text-[var(--ink-soft)] [&_a:hover]:text-[var(--ink)]">
              Data jadwal LRT oleh{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://modahub.petakpeta.com/"
              >
                ModaHub by PetakPeta
              </a>{' '}
              (lisensi{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://opendatacommons.org/licenses/odbl/1-0/"
              >
                ODbL 1.0
              </a>
              ) · Kalibrasi PID Kemenhub ·{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://maplibre.org/"
              >
                MapLibre
              </a>{' '}
              ·{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://openfreemap.org/"
              >
                OpenFreeMap
              </a>{' '}
              ·{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://www.openmaptiles.org/"
              >
                ©&nbsp;OpenMapTiles
              </a>{' '}
              ·{' '}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href="https://www.openstreetmap.org/copyright"
              >
                OpenStreetMap
              </a>
            </p>
          </footer>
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

      <div
        className={`relative h-full transition-opacity duration-500 motion-reduce:transition-none md:min-w-0 md:flex-1 ${ready ? 'opacity-100' : 'opacity-0'}`}
      >
        <div
          ref={container}
          className="h-full w-full"
          role="region"
          aria-label="Peta LRT Jakarta dan Jabodebek"
        />
        <SidebarToggleButton
          hidden={sidebarHidden}
          controlsId="lrt-desktop-sidebar"
          onToggle={handleToggleSidebar}
        />
        {christmas && <ChristmasSnow />}
        {selectedTrain && (
          <LrtTrainInfo
            trainId={selectedTrain}
            dark={palette.uiTone === 'dark'}
            following={followTrain}
            onToggleFollow={toggleFollowTrain}
            cameraMode={followCamera}
            onToggleChase={toggleChaseCamera}
            minimized={!wide && !trainSheetOpen}
            hidden={tab !== 'map'}
            onMinimize={!wide ? minimizeTrainSheet : undefined}
            onExpand={!wide ? expandTrainSheet : undefined}
            onClose={() => {
              stopFollowTrain({ easeOut: true })
              trainSheetOpenRef.current = true
              setTrainSheetOpen(true)
              setSelectedTrain(null)
            }}
          />
        )}
        {import.meta.env.DEV && (wide || !selectedTrain) && (
          <DevTimeSlider
            minutes={effectiveMinutes}
            phaseLabel={phase.label}
            isManual={devMinutes !== null}
            mode={mapMode}
            onMinutesChange={handleDevMinutesChange}
            onResetLive={handleResetDevTime}
          />
        )}
      </div>

      <div className="fade-in absolute inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-10 flex min-h-12 items-center gap-3 rounded-full bg-[var(--surface)] py-1.5 pl-5 pr-4 shadow-[var(--shadow)] md:inset-x-auto md:right-6 md:top-6">
        {status === 'error' ? (
          <>
            <span role="alert" className="min-w-0 flex-1 text-sm font-semibold">
              Gagal memuat koridor LRT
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
                <span className="text-[var(--ink-soft)]">Memuat koridor…</span>
              ) : (
                <>
                  {feed === 'open' && hasSnapshot
                    ? `${trainCount} kereta · `
                    : feed === 'open'
                      ? 'Memuat kereta… · '
                      : null}
                  <span className="text-[var(--ink-soft)]">
                    {picked.size === 1
                      ? `Koridor ${pickKey}`
                      : `${routeTotal} koridor`}
                  </span>
                </>
              )}
            </p>
            {liveState}
          </>
        )}
      </div>

      <div className="fade-in absolute left-3 top-[calc(env(safe-area-inset-top)+4.5rem)] z-10 flex max-w-[calc(100%-4.75rem)] flex-wrap items-center gap-2 md:left-auto md:right-6 md:top-[5.25rem] md:max-w-none md:flex-nowrap">
        <div className="order-last md:order-first">
          <MapModeControl
            mode={mapMode}
            phaseLabel={phase.label}
            isDark={palette.uiTone === 'dark'}
            onModeChange={handleMapModeChange}
          />
        </div>
        <button
          type="button"
          data-keep-bus-info=""
          aria-pressed={showStations}
          onClick={() => onShowStationsChange(!showStations)}
          className={`flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-sm font-semibold shadow-[var(--shadow)] transition-colors duration-150 md:h-10 ${showStations ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--field)]'} ${focus}`}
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
            {showStations ? (
              <path d="m5 12 5 5 9-10" />
            ) : (
              <path d="M12 21v-8m0 0a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z" />
            )}
          </svg>
          Stasiun
        </button>
      </div>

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
          <circle
            cx="12"
            cy="12"
            r="3"
            fill={loc === 'follow' ? 'currentColor' : 'none'}
          />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
        </svg>
      </button>

      <button
        type="button"
        onClick={() => setChat((c) => !c)}
        aria-label={chat ? 'Tutup diskusi' : 'Buka diskusi'}
        aria-expanded={chat && wide}
        aria-controls="diskusi-lrt"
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
          id="diskusi-lrt"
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

      <FullscreenControl
        targetRef={rootRef}
        active={fullscreen}
        onActiveChange={handleFullscreenChange}
      />

      <CompassControl
        mapRef={map}
        ready={ready}
        onResetNorth={handleCompassResetNorth}
      />

      <p
        role="status"
        className={`pointer-events-none absolute inset-x-3 z-20 m-0 flex justify-center md:bottom-6 md:left-auto md:right-[9.25rem] md:max-w-sm md:justify-end ${
          !wide && selectedTrain && !trainSheetOpen && tab === 'map'
            ? 'bottom-[calc(4rem+env(safe-area-inset-bottom)+8.5rem)]'
            : 'bottom-[calc(4rem+env(safe-area-inset-bottom)+4.5rem)]'
        }`}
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
            onClick={() => {
              setTab(tab === id ? 'map' : id)
              if (id !== 'map') setSheet(id)
              if (id === 'chat') setChat(true)
            }}
            className={`group flex h-16 flex-1 cursor-pointer flex-col items-center justify-center gap-1 text-xs font-semibold transition-colors duration-150 ${tab === id ? 'text-[var(--ink)]' : 'text-[var(--ink-soft)]'} outline-none`}
          >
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
