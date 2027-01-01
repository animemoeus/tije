import type { ExpressionSpecification, Map as MlMap } from 'maplibre-gl'
import type { Feature, FeatureCollection, Point } from 'geojson'
import {
  busBadgeIconExpr,
  busHeadingIconExpr,
  contrastTextForHex,
  liftColorForDark,
  resolveRouteBadgeColors,
} from '#/mapTime'
import type { MapTimePalette } from '#/mapTime'
import {
  LRT_VIADUCT_DECK_BASE_M,
  LRT_VIADUCT_DECK_HEIGHT_M,
  VEHICLE_3D_ZOOM,
} from './Bus3DLayer'
import type { VehicleCarPose } from './Bus3DLayer'
import {
  LRT_CAR_LENGTH_M,
  LRT_CAR_PITCH_M,
  classifyVehicle,
} from './vehicleMeshes'
import type { VehicleKind } from './vehicleMeshes'

/** Rail mode identifier shared across route, stop, and train records. */
export type RailMode = 'lrt' | 'mrt' | 'krl' | 'whoosh'

const KRL_ROUTE_CODES = new Set(['BOG', 'NAM', 'CIK', 'RAN', 'TAN', 'TP'])

/** Infers the rail mode from operator name, route code, or stop type. */
export function inferRailMode(
  operator?: string | null,
  routeCode?: string | null,
  stopType?: string | null,
): RailMode {
  const op = (operator ?? '').toLowerCase()
  const code = (routeCode ?? '').toUpperCase()
  if (op.includes('whoosh') || code === 'WHOOSH') return 'whoosh'
  if (op.includes('krl') || KRL_ROUTE_CODES.has(code)) return 'krl'
  if (stopType === 'mrt_station' || op.includes('mrt') || code === 'M1') {
    return 'mrt'
  }
  return 'lrt'
}

/** Normalized rail corridor returned by GET /lrt/routes, /mrt/routes, or /rail/routes. */
export type LrtRoute = {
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
      elevation?: 'elevated' | 'underground'
    }>
  }>
}

/** Operator summary returned by GET /lrt/operators, /mrt/operators, or /rail/operators. */
export type LrtOperator = {
  operator: string
  routes: number
}

/** Station record returned by GET /lrt/stops, /mrt/stops, or /rail/stops. */
export type LrtStop = {
  stop_id: string
  name: string
  lat: number
  lon: number
  type: string
  operator: string
  routes: Array<string>
  has_pid: boolean
  elevation?: 'elevated' | 'underground'
  mode?: RailMode
}

/** Single upcoming arrival row inside a station ETA response. */
export type StopEtaArrival = {
  train_id: string | null
  arrival_time: string
  eta_seconds: number
  source: 'pid' | 'schedule'
}

/** Arrivals grouped by corridor and headsign for a station. */
export type StopEtaDirection = {
  route_code: string
  route_color: string
  route_text_color: string
  headsign: string
  arrivals: Array<StopEtaArrival>
}

/** Payload returned by GET /lrt/stops/{stop_id}/eta. */
export type StopEtaResponse = {
  stop_id: string
  name: string
  operator: string
  updated_at: string
  source: 'pid+schedule' | 'schedule' | 'pid'
  directions: Array<StopEtaDirection>
}

/** Live train record streamed on GET /lrt/trains, /mrt/trains, or /rail/trains. */
export type LrtTrain = {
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
  mode?: RailMode
}

type Vec = [number, number]

/** Elevation transition boundaries in metres along a rail corridor. */
export type TrackElevationProfile = {
  elevatedFirst: boolean
  rampStartM: number
  rampEndM: number
  allUnderground?: boolean
  atGrade?: boolean
}

/** Precomputed polyline vertices and cumulative arc length in metres. */
export type TrackMetric = {
  pts: Array<Vec>
  cumM: Array<number>
  k: number
  elevationProfile?: TrackElevationProfile
}

/** GeoJSON feature properties attached to each rail train point. */
export type TrainProperties = {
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
  mode?: RailMode
}

/** GeoJSON point feature representing one LRT train on the map. */
export type TrainFeature = Feature<Point, TrainProperties>

// Heading arrows fade in once zoomed close enough to separate trains.
export const LRT_ARROW_ZOOM = [12.5, 13.5]
// Trains render as compact dots zoomed out and grow into corridor badges.
export const LRT_LABEL_ZOOM = [11.5, 12.8]
export const LRT_LABEL_FADE = [LRT_LABEL_ZOOM[1] - 0.5, LRT_LABEL_ZOOM[1]]
// LRT stations stay visible at every zoom; bold labels start at 12.5.
export const LRT_STATION_LABEL_ZOOM = 12.5
// 3D train rear trail sampling configuration.
export const TRAIL_3D_POINTS = 8
export const TRAIL_3D_BASE_LENGTH_M = 55
// Station ETA popup refresh interval in milliseconds.
export const ETA_REFRESH_MS = 30_000

const M_PER_DEG = 111320
const BOGIE_HALF_M = 3.2
const TRACK_SNAP_M = 60
const TRAIL_2D_SEGMENTS = 5
const TRAIL_2D_LENGTH_M = 200
const TRAIL_2D_T = Array.from(
  { length: TRAIL_2D_SEGMENTS },
  (_, s) => s / Math.max(1, TRAIL_2D_SEGMENTS - 1),
)
const lrtPropCache = new WeakMap<MlMap, Map<string, string>>()
const VIADUCT_SAMPLE_M = 14
const VIADUCT_HALF_WIDTH_M = 3.4
const VIADUCT_MITER_CLAMP = 1.6
const VIADUCT_PIER_SPACING_M = 35
const VIADUCT_PIER_HALF_M = 0.9
const VIADUCT_PIER_GRID_M = 20
// Linear ramp length between elevated viaduct and underground portal (metres).
const PORTAL_RAMP_M = 300
// Distance kept flat beyond the last elevated station before sloping down.
const PORTAL_MARGIN_M = 40

/** Ensures a CSS hex color string always starts with `#`. */
export function hexColor(raw: string | null | undefined, fallback: string) {
  if (!raw) return `#${fallback}`
  return raw.startsWith('#') ? raw : `#${raw}`
}

/** Distance in metres between two [lon, lat] points scaled by cos(latitude). */
function metres(a: Vec, b: Vec, k: number) {
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * M_PER_DEG
}

/**
 * Finds the nearest point along `line` ([lon, lat]) to `p`, returning segment
 * index, cumulative distance along the line, and perpendicular offset in metres.
 */
function projectOnLine(line: Array<Vec>, p: Vec, k: number) {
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
export function lrtBadgeMetrics(label: string) {
  const textSize = label.length <= 2 ? 11 : label.length === 3 ? 10 : 8.5
  const radius = Math.max(11, label.length * textSize * 0.31 + 4)
  return { textSize, radius }
}

/** Builds a GeoJSON point feature for one rail train. */
export function trainFeature(t: LrtTrain): TrainFeature {
  const mode: RailMode = t.mode ?? inferRailMode(t.operator, t.route_code)
  const label = t.route_code
  const color = hexColor(t.route_color, '555555')
  const darkColor = liftColorForDark(color)
  const vehicleType =
    mode === 'whoosh'
      ? 'Whoosh'
      : mode === 'krl'
        ? 'KRL'
        : mode === 'mrt'
          ? 'MRT'
          : 'LRT'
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
      ...lrtBadgeMetrics(label),
      kind: classifyVehicle(vehicleType, t.route_code),
      mode,
    },
    geometry: {
      type: 'Point',
      coordinates: [t.longitude, t.latitude],
    },
  }
}

/** Converts an array of trains to a GeoJSON FeatureCollection. */
export function trainsToGeoJSON(
  trains: Array<LrtTrain>,
): FeatureCollection<Point, TrainProperties> {
  return {
    type: 'FeatureCollection',
    features: trains.map(trainFeature),
  }
}

/** Builds GeoJSON LineStrings for rail corridors flipped from [lat, lon] to [lon, lat]. */
export function lrtRoutesToGeoJSON(routes: Array<LrtRoute>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: routes.flatMap((r) => {
      const color = hexColor(r.route_color, '555555')
      const darkColor = liftColorForDark(color)
      const mode = inferRailMode(r.operator, r.route_code)
      return r.directions.map((d) => ({
        type: 'Feature' as const,
        properties: {
          code: r.route_code,
          name: r.route_name,
          color,
          darkColor,
          mode,
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: d.path.map(([lat, lon]) => [lon, lat]),
        },
      }))
    }),
  }
}

/** Builds a GeoJSON FeatureCollection of rail stations. */
export function lrtStopsToGeoJSON(stops: Array<LrtStop>): FeatureCollection {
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
        type: s.type,
        elevation: s.elevation ?? '',
        mode: s.mode ?? inferRailMode(s.operator, s.routes[0], s.type),
      },
      geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
    })),
  }
}

/** Computes elevated-to-underground portal ramp distances from direction stops. */
function buildElevationProfile(
  pts: Array<Vec>,
  k: number,
  stops?: Array<{
    lat: number
    lon: number
    elevation?: 'elevated' | 'underground'
  }>,
): TrackElevationProfile | undefined {
  if (!stops || stops.length === 0) return undefined
  let minElev = Infinity
  let maxElev = -Infinity
  let minUnder = Infinity
  let maxUnder = -Infinity
  for (const s of stops) {
    if (!s.elevation) continue
    const along = projectOnLine(pts, [s.lon, s.lat], k).along
    if (s.elevation === 'elevated') {
      if (along < minElev) minElev = along
      if (along > maxElev) maxElev = along
    } else {
      if (along < minUnder) minUnder = along
      if (along > maxUnder) maxUnder = along
    }
  }
  if (!Number.isFinite(minUnder)) return undefined
  if (!Number.isFinite(minElev)) {
    return {
      elevatedFirst: false,
      rampStartM: 0,
      rampEndM: 0,
      allUnderground: true,
    }
  }
  // Outbound starts elevated and descends toward the first underground stop.
  if (maxElev < minUnder) {
    const gap = Math.max(0, minUnder - maxElev)
    const rampLen = Math.min(PORTAL_RAMP_M, Math.max(80, gap * 0.5))
    const rampStartM =
      gap >= rampLen + PORTAL_MARGIN_M
        ? maxElev + PORTAL_MARGIN_M
        : maxElev + Math.max(0, (gap - rampLen) * 0.5)
    return {
      elevatedFirst: true,
      rampStartM,
      rampEndM: rampStartM + rampLen,
    }
  }
  // Inbound starts underground and climbs toward the first elevated stop.
  const gap = Math.max(0, minElev - maxUnder)
  const rampLen = Math.min(PORTAL_RAMP_M, Math.max(80, gap * 0.5))
  const rampEndM =
    gap >= rampLen + PORTAL_MARGIN_M
      ? minElev - PORTAL_MARGIN_M
      : minElev - Math.max(0, (gap - rampLen) * 0.5)
  const rampStartM = Math.max(maxUnder, rampEndM - rampLen)
  return {
    elevatedFirst: false,
    rampStartM,
    rampEndM,
  }
}

/**
 * Returns the elevation factor in [0, 1] at `alongM` along `track`. Mixed
 * corridors ramp linearly over ~300m past the portal; elevated-only routes return 1.
 */
export function trackElevationFactor(
  track: TrackMetric | null | undefined,
  alongM: number,
): number {
  const profile = track?.elevationProfile
  if (!profile) return 1
  if (profile.atGrade || profile.allUnderground) return 0
  const span = Math.max(1e-3, profile.rampEndM - profile.rampStartM)
  if (profile.elevatedFirst) {
    if (alongM <= profile.rampStartM) return 1
    if (alongM >= profile.rampEndM) return 0
    return 1 - (alongM - profile.rampStartM) / span
  }
  if (alongM <= profile.rampStartM) return 0
  if (alongM >= profile.rampEndM) return 1
  return (alongM - profile.rampStartM) / span
}

/** Precomputes [lon, lat] points, cumulative metres, and optional elevation profile. */
function buildTrackMetric(
  path: Array<[number, number]>,
  stops?: Array<{
    lat: number
    lon: number
    elevation?: 'elevated' | 'underground'
  }>,
  atGrade = false,
): TrackMetric | null {
  if (path.length < 2) return null
  const pts: Array<Vec> = path.map(([lat, lon]) => [lon, lat])
  const k = Math.cos((path[0][0] * Math.PI) / 180)
  const cumM = [0]
  for (let i = 1; i < pts.length; i++) {
    cumM.push(cumM[i - 1] + metres(pts[i - 1], pts[i], k))
  }
  if (cumM[cumM.length - 1] <= 1) return null
  const elevationProfile: TrackElevationProfile | undefined = atGrade
    ? { elevatedFirst: false, rampStartM: 0, rampEndM: 0, atGrade: true }
    : buildElevationProfile(pts, k, stops)
  return elevationProfile
    ? { pts, cumM, k, elevationProfile }
    : { pts, cumM, k }
}

/** Builds a lookup map of TrackMetric entries keyed by route/trip, route/headsign, and route/index. */
export function buildTrackMetricMap(
  routes: Array<LrtRoute>,
): Map<string, TrackMetric> {
  const out = new Map<string, TrackMetric>()
  for (const r of routes) {
    const mode = inferRailMode(r.operator, r.route_code)
    const atGrade = mode === 'krl' || mode === 'whoosh'
    r.directions.forEach((d, dirIdx) => {
      const metric = buildTrackMetric(d.path, d.stops, atGrade)
      if (!metric) return
      if (d.trip_id) out.set(`${r.route_code}|${d.trip_id}`, metric)
      if (d.headsign) out.set(`${r.route_code}|h:${d.headsign}`, metric)
      out.set(`${r.route_code}|#${dirIdx}`, metric)
    })
  }
  return out
}

/**
 * Writes the [lon, lat] point at `distM` along `track` into `out`, linearly
 * extrapolating past either terminus so consist spacing stays intact.
 */
function samplePointInto(track: TrackMetric, distM: number, out: Vec): void {
  const { pts, cumM } = track
  const lastIdx = pts.length - 1
  const total = cumM[lastIdx]
  if (distM <= 0) {
    let j = 1
    while (j < lastIdx && cumM[j] - cumM[0] < 1e-4) j++
    const segLen = Math.max(1e-4, cumM[j] - cumM[0])
    const dx = pts[j][0] - pts[0][0]
    const dy = pts[j][1] - pts[0][1]
    out[0] = pts[0][0] + (dx / segLen) * distM
    out[1] = pts[0][1] + (dy / segLen) * distM
    return
  }
  if (distM >= total) {
    let j = lastIdx - 1
    while (j > 0 && total - cumM[j] < 1e-4) j--
    const segLen = Math.max(1e-4, total - cumM[j])
    const dx = pts[lastIdx][0] - pts[j][0]
    const dy = pts[lastIdx][1] - pts[j][1]
    const extra = distM - total
    out[0] = pts[lastIdx][0] + (dx / segLen) * extra
    out[1] = pts[lastIdx][1] + (dy / segLen) * extra
    return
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
  out[0] = pts[lo - 1][0] + (pts[lo][0] - pts[lo - 1][0]) * u
  out[1] = pts[lo - 1][1] + (pts[lo][1] - pts[lo - 1][1]) * u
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
export function sampleArticulatedCars(
  at: Vec,
  heading: number,
  track: TrackMetric | null,
  carCount: number,
  visualScale: number,
): Array<VehicleCarPose> {
  const stepM = LRT_CAR_PITCH_M * visualScale
  const bogieHalfM = BOGIE_HALF_M * visualScale
  const cars = new Array<VehicleCarPose>(carCount)

  if (track) {
    const proj = projectOnLine(track.pts, at, track.k)
    if (proj.off < TRACK_SNAP_M) {
      const tangent = samplePointAndTangent(track, proj.along).dir
      const hRad = (heading * Math.PI) / 180
      const dot = tangent[0] * Math.sin(hRad) + tangent[1] * Math.cos(hRad)
      // Flip sampling direction if the fallback polyline runs opposite to train travel.
      const sign = dot >= 0 ? 1 : -1
      const fb: Vec = [0, 0]
      const rb: Vec = [0, 0]
      const halfCount = (carCount - 1) / 2
      for (let i = 0; i < carCount; i++) {
        const role: VehicleCarPose['role'] =
          i === 0 ? 'front' : i === carCount - 1 ? 'rear' : 'mid'
        const d = proj.along + sign * (halfCount - i) * stepM
        samplePointInto(track, d + sign * bogieHalfM, fb)
        samplePointInto(track, d - sign * bogieHalfM, rb)
        const carBearing =
          ((Math.atan2((fb[0] - rb[0]) * track.k, fb[1] - rb[1]) * 180) /
            Math.PI +
            360) %
          360
        cars[i] = {
          lng: (fb[0] + rb[0]) / 2,
          lat: (fb[1] + rb[1]) / 2,
          bearing: carBearing,
          role,
          elevationFactor: trackElevationFactor(track, d),
        }
      }
      return cars
    }
  }

  const k = Math.cos((at[1] * Math.PI) / 180)
  const rad = (heading * Math.PI) / 180
  const fwdLon = Math.sin(rad) / (k * M_PER_DEG)
  const fwdLat = Math.cos(rad) / M_PER_DEG
  const halfCount = (carCount - 1) / 2
  for (let i = 0; i < carCount; i++) {
    const role: VehicleCarPose['role'] =
      i === 0 ? 'front' : i === carCount - 1 ? 'rear' : 'mid'
    const offsetM = (halfCount - i) * stepM
    cars[i] = {
      lng: at[0] + fwdLon * offsetM,
      lat: at[1] + fwdLat * offsetM,
      bearing: heading,
      role,
    }
  }
  return cars
}

/** Looks up the cached TrackMetric for a train, choosing the closest branch on loop routes. */
export function resolveTrainTrack(
  train: LrtTrain,
  metrics: Map<string, TrackMetric>,
): TrackMetric | null {
  if (train.trip_id) {
    const exact = metrics.get(`${train.route_code}|${train.trip_id}`)
    if (exact) return exact
  }
  const at: Vec = [train.longitude, train.latitude]
  const branchPrefix = `${train.route_code}|#`
  let best: TrackMetric | null = null
  let bestOff = Infinity
  if (Number.isFinite(at[0]) && Number.isFinite(at[1])) {
    for (const [key, metric] of metrics) {
      if (!key.startsWith(branchPrefix)) continue
      const off = projectOnLine(metric.pts, at, metric.k).off
      if (off < bestOff) {
        bestOff = off
        best = metric
      }
    }
    if (best) return best
  }
  return (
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
export function sampleRearTrail(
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
  const out = new Array<{ lng: number; lat: number }>(pointCount)
  const step = lengthM / Math.max(1, pointCount - 1)
  if (track) {
    const proj = projectOnLine(track.pts, at, track.k)
    if (proj.off < TRACK_SNAP_M) {
      const tangent = samplePointAndTangent(track, proj.along).dir
      const hRad = (heading * Math.PI) / 180
      const dot = tangent[0] * Math.sin(hRad) + tangent[1] * Math.cos(hRad)
      const sign = dot >= 0 ? 1 : -1
      const rearDist = proj.along - sign * halfConsistM
      const pt: Vec = [0, 0]
      for (let i = 0; i < pointCount; i++) {
        samplePointInto(track, rearDist - sign * step * i, pt)
        out[i] = { lng: pt[0], lat: pt[1] }
      }
      return out
    }
  }
  const k = Math.cos((at[1] * Math.PI) / 180)
  const rad = (heading * Math.PI) / 180
  const backLon = -Math.sin(rad) / (k * M_PER_DEG)
  const backLat = -Math.cos(rad) / M_PER_DEG
  for (let i = 0; i < pointCount; i++) {
    const d = halfConsistM + step * i
    out[i] = { lng: at[0] + backLon * d, lat: at[1] + backLat * d }
  }
  return out
}

/** Builds tapered 2D trail segments behind every moving (in_transit) LRT train. */
export function buildTrailsGeoJSON(
  entries: Iterable<{ feature: TrainFeature; train: LrtTrain }>,
  metrics: Map<string, TrackMetric>,
): FeatureCollection {
  const features: FeatureCollection['features'] = []
  const at: Vec = [0, 0]
  for (const entry of entries) {
    if (entry.train.vehicle_status !== 'in_transit') continue
    const p = entry.feature.properties
    const c = entry.feature.geometry.coordinates
    at[0] = c[0]
    at[1] = c[1]
    const track = resolveTrainTrack(entry.train, metrics)
    const carCount =
      p.kind === 'krl' || p.kind === 'whoosh'
        ? 8
        : p.kind === 'lrt_jabodebek' || p.kind === 'mrt'
          ? 6
          : 2
    const pts = sampleRearTrail(
      at,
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
          t: TRAIL_2D_T[s],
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

/** Slices a track polyline to the distance interval [startM, endM] in metres. */
function sliceTrackPath(
  track: TrackMetric,
  startM: number,
  endM: number,
): Array<Vec> {
  const total = track.cumM[track.cumM.length - 1]
  const lo = Math.max(0, startM)
  const hi = Math.min(total, endM)
  if (hi - lo <= 1) return []
  const out: Array<Vec> = [samplePointAndTangent(track, lo).pt]
  for (let i = 0; i < track.pts.length; i++) {
    const d = track.cumM[i]
    if (d > lo && d < hi) out.push(track.pts[i])
  }
  out.push(samplePointAndTangent(track, hi).pt)
  return out
}

/**
 * Builds elevated viaduct deck ribbons and pier pillars for the visible LRT
 * and MRT corridors, clipping mixed routes to their elevated segment only.
 */
export function buildViaductGeoJSON(routes: Array<LrtRoute>): {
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
    const mode = inferRailMode(r.operator, r.route_code)
    if (mode === 'krl' || mode === 'whoosh') return
    const dir = r.directions[0]
    const raw = dir.path
    if (raw.length < 2) return
    let flipped: Array<Vec> = raw.map(([lat, lon]) => [lon, lat])
    const metric = buildTrackMetric(raw, dir.stops)
    const profile = metric?.elevationProfile
    if (metric && profile) {
      if (profile.atGrade || profile.allUnderground) return
      const total = metric.cumM[metric.cumM.length - 1]
      flipped = profile.elevatedFirst
        ? sliceTrackPath(metric, 0, profile.rampStartM)
        : sliceTrackPath(metric, profile.rampEndM, total)
      if (flipped.length < 2) return
    }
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

/**
 * Renders live station ETA directions into `container` using DOM APIs and
 * textContent so API values never become markup.
 */
export function renderStationEta(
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
 * Builds the station popup skeleton with header, corridor chips, and a live ETA
 * section that the caller populates and refreshes.
 */
export function stationCard(
  name: string,
  operator: string,
  hasPid: boolean,
  codes: Array<string>,
  routes: Array<LrtRoute>,
  dark: boolean,
  onPickRoute?: (code: string) => void,
  stationMode: RailMode = 'lrt',
  elevation?: 'elevated' | 'underground',
) {
  const el = document.createElement('div')
  const kind = document.createElement('small')
  kind.className = 'stop-kind'
  if (stationMode === 'mrt') {
    const parts = ['Stasiun MRT', operator]
    if (elevation === 'elevated') parts.push('Layang')
    else if (elevation === 'underground') parts.push('Bawah Tanah')
    if (hasPid) parts.push('PID')
    kind.textContent = parts.join(' · ')
  } else if (stationMode === 'whoosh') {
    kind.textContent = `Stasiun Whoosh · ${operator}${hasPid ? ' · PID' : ''}`
  } else if (stationMode === 'krl') {
    kind.textContent = `Stasiun KRL · ${operator}${hasPid ? ' · PID' : ''}`
  } else {
    kind.textContent = `Stasiun LRT · ${operator}${hasPid ? ' · PID' : ''}`
  }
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
    const item = document.createElement('li')
    const chip = document.createElement(onPickRoute ? 'button' : 'span')
    chip.className = 'stop-route-chip'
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
    if (chip instanceof HTMLButtonElement && onPickRoute) {
      chip.type = 'button'
      chip.setAttribute(
        'aria-label',
        `Tampilkan koridor ${code}${r ? `, ${r.route_name}` : ''}`,
      )
      chip.addEventListener('click', (e) => {
        e.stopPropagation()
        onPickRoute(code)
      })
    }
    item.append(chip)
    chips.append(item)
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

/** Palette and dimming flags scoped exclusively to LRT-owned MapLibre layers. */
export type LrtLayerPaletteOptions = {
  hasSelection: boolean
  selectedTrainId: string | null
  dimOpacity: number
}

/** Serializes a MapLibre paint or layout property value for cache comparison. */
function serializeStyleValue(value: unknown): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value)
  }
  return JSON.stringify(value)
}

/**
 * Syncs only LRT-owned layers (viaduct, trails, trains, LRT stations) with the
 * resolved palette and vehicle selection state. Shared route and Transjakarta
 * layers stay managed by applyMapTimePalette.
 */
export function applyLrtLayerPalette(
  m: MlMap,
  palette: MapTimePalette,
  options: LrtLayerPaletteOptions,
) {
  const { hasSelection, selectedTrainId, dimOpacity } = options
  const isDark = palette.uiTone === 'dark'
  const colorProp = isDark ? 'darkColor' : 'color'
  let cache = lrtPropCache.get(m)
  if (!cache) {
    cache = new Map()
    lrtPropCache.set(m, cache)
  }
  const setPaint = (
    layerId: string,
    prop: Parameters<MlMap['setPaintProperty']>[1],
    value: unknown,
  ) => {
    if (!m.getLayer(layerId)) return
    const key = `${layerId}|p|${prop}`
    const serialized = serializeStyleValue(value)
    if (cache.get(key) === serialized) return
    cache.set(key, serialized)
    m.setPaintProperty(layerId, prop, value as never)
  }
  const setLayout = (
    layerId: string,
    prop: Parameters<MlMap['setLayoutProperty']>[1],
    value: unknown,
  ) => {
    if (!m.getLayer(layerId)) return
    const key = `${layerId}|l|${prop}`
    const serialized = serializeStyleValue(value)
    if (cache.get(key) === serialized) return
    cache.set(key, serialized)
    m.setLayoutProperty(layerId, prop, value as never)
  }

  const trailBase = isDark ? 0.72 : 0.45
  const trailGlowBase = isDark ? 0.34 : 0
  const trailScale: number | ExpressionSpecification = hasSelection
    ? selectedTrainId
      ? ['case', ['==', ['get', 'no'], selectedTrainId], 1, dimOpacity]
      : dimOpacity
    : 1

  setPaint('train-trails', 'line-color', ['get', colorProp])
  setPaint('train-trails-glow', 'line-color', ['get', 'darkColor'])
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

  const trainGlowValue: ExpressionSpecification = hasSelection
    ? selectedTrainId
      ? [
          'case',
          ['==', ['get', 'no'], selectedTrainId],
          Math.min(0.9, palette.busGlowOpacity * 1.35),
          palette.busGlowOpacity * dimOpacity,
        ]
      : ['literal', palette.busGlowOpacity * dimOpacity]
    : ['literal', palette.busGlowOpacity]
  setPaint('train-glow', 'circle-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    VEHICLE_3D_ZOOM[0],
    trainGlowValue,
    VEHICLE_3D_ZOOM[1],
    0,
  ])

  setLayout('train-heading', 'icon-image', busHeadingIconExpr(palette.uiTone))
  setLayout('train-badge', 'icon-image', busBadgeIconExpr(palette.uiTone))

  const stationStroke = isDark ? '#e2e8f0' : '#1f2937'
  const mrtStationStroke = isDark ? liftColorForDark('#CA2047') : '#CA2047'
  const krlStationStroke = isDark ? liftColorForDark('#E3222B') : '#E3222B'
  const whooshStationStroke = isDark ? liftColorForDark('#C7202B') : '#C7202B'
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
  setPaint('lrt-stops', 'circle-color', palette.stopFill)
  setPaint('lrt-stops', 'circle-stroke-color', [
    'match',
    ['get', 'mode'],
    'mrt',
    mrtStationStroke,
    'krl',
    krlStationStroke,
    'whoosh',
    whooshStationStroke,
    stationStroke,
  ])
  setPaint('lrt-stop-label', 'text-color', palette.stopText)
  setPaint('lrt-stop-label', 'text-halo-color', palette.labelHalo)
}
