import type { ExpressionSpecification, Map as MlMap } from 'maplibre-gl'

/** User-selectable display mode for the map and surrounding UI. */
export type MapMode = 'day' | 'night' | 'auto'

/** Resolved light or dark surface polarity derived from the effective time. */
export type UiTone = 'light' | 'dark'

/** Named Indonesian time-of-day phases across the 24-hour cycle. */
export type TimePhase =
  'dini_hari' | 'subuh' | 'pagi' | 'siang' | 'sore' | 'senja' | 'malam'

/** Quick-jump preset rendered in the local development time slider. */
export type DevTimePreset = {
  label: string
  minutes: number
}

/** Lighting uniforms consumed by Bus3DLayer shaders for the active time. */
export type Bus3DLighting = {
  sunDir: [number, number, number]
  sunColor: [number, number, number]
  hemiGround: [number, number, number]
  hemiSky: [number, number, number]
  glassSkyLow: [number, number, number]
  glassSkyHigh: [number, number, number]
  ambientWeight: number
  diffuseWeight: number
  specWeight: number
  glassSpecWeight: number
  emissiveBoost: number
  shadowAlpha: number
  shadowShift: [number, number]
  stringHalo: [number, number, number]
  stringCore: [number, number, number]
  balloonTint: [number, number, number]
}

/** Full set of interpolated colors, sky, light, and 3D uniforms for one minute. */
export type MapTimePalette = {
  background: string
  residential: string
  water: string
  waterway: string
  park: string
  wood: string
  grass: string
  ice: string
  building2d: string
  building2dOutline: string
  building3d: [string, string, string]
  building3dOpacity: number
  aerowayArea: string
  aerowayRunway: string
  aerowayCasing: string
  pier: string
  path: string
  roadMinor: string
  roadMajorSubtle: string
  roadMajorCasing: string
  roadMajorInner: string
  motorwaySubtle: string
  motorwayCasing: string
  motorwayInner: string
  tunnelInner: string
  railway: string
  railwayDash: string
  boundary: string
  labelPrimary: string
  labelSecondary: string
  labelWater: string
  labelHalo: string
  halteColor: string
  stopFill: string
  stopStroke: string
  stopMinorStroke: string
  stopText: string
  stopMinorText: string
  markerRim: string
  routeOpacity: number
  dimRouteOpacity: number
  sky: {
    skyColor: string
    horizonColor: string
    fogColor: string
    skyHorizonBlend: number
    horizonFogBlend: number
    fogGroundBlend: number
  }
  light: {
    color: string
    intensity: number
    position: [number, number, number]
  }
  bus3d: Bus3DLighting
  uiTone: UiTone
  darkness: number
}

export const MAP_MODE_STORAGE_KEY = 'tije.mapMode'
export const DEFAULT_MAP_MODE: MapMode = 'day'
export const DAY_MINUTES = 12 * 60
export const NIGHT_MINUTES = 22 * 60
export const DARK_END_MINUTE = 5 * 60 + 45
export const DARK_START_MINUTE = 17 * 60 + 45
export const ZOOM_3D_START = 16.5

const MINUTES_PER_DAY = 24 * 60
const DEG_TO_RAD = Math.PI / 180

export const DEV_TIME_PRESETS: Array<DevTimePreset> = [
  { label: 'Subuh', minutes: 5 * 60 + 25 },
  { label: 'Pagi', minutes: 7 * 60 + 15 },
  { label: 'Siang', minutes: 12 * 60 },
  { label: 'Sore', minutes: 16 * 60 + 30 },
  { label: 'Senja', minutes: 18 * 60 + 5 },
  { label: 'Malam', minutes: 21 * 60 + 30 },
]

type Rgb = [number, number, number]

type PaletteKeyframe = {
  minute: number
  darkness: number
  background: Rgb
  residential: Rgb
  water: Rgb
  waterway: Rgb
  park: Rgb
  wood: Rgb
  grass: Rgb
  ice: Rgb
  building2d: Rgb
  building2dOutline: Rgb
  building3d: [Rgb, Rgb, Rgb]
  building3dOpacity: number
  aerowayArea: Rgb
  aerowayRunway: Rgb
  aerowayCasing: Rgb
  pier: Rgb
  path: Rgb
  roadMinor: Rgb
  roadMajorSubtle: Rgb
  roadMajorCasing: Rgb
  roadMajorInner: Rgb
  motorwaySubtle: Rgb
  motorwayCasing: Rgb
  motorwayInner: Rgb
  tunnelInner: Rgb
  railway: Rgb
  railwayDash: Rgb
  boundary: Rgb
  routeOpacity: number
  dimRouteOpacity: number
  skyColor: Rgb
  horizonColor: Rgb
  fogColor: Rgb
  skyHorizonBlend: number
  horizonFogBlend: number
  fogGroundBlend: number
  lightColor: Rgb
  lightIntensity: number
  sunAzimuthDeg: number
  sunElevationDeg: number
  sunColor: Rgb
  hemiGround: Rgb
  hemiSky: Rgb
  glassSkyLow: Rgb
  glassSkyHigh: Rgb
  ambientWeight: number
  diffuseWeight: number
  specWeight: number
  glassSpecWeight: number
  emissiveBoost: number
  shadowAlpha: number
  stringHalo: Rgb
  stringCore: Rgb
  balloonTint: Rgb
}

/** Parses a #rrggbb hex string into normalized RGB floats in [0, 1]. */
function rgb(hex: string): Rgb {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

/** Converts normalized RGB floats back into a #rrggbb hex string. */
function toHex(c: Rgb): string {
  const channel = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(c[0])}${channel(c[1])}${channel(c[2])}`
}

/** Linearly interpolates between two numbers. */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Linearly interpolates between two normalized RGB colors. */
function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}

/** Normalizes any minute value into the [0, 1440) range. */
function wrapMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return DAY_MINUTES
  return ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
}

/** Computes a normalized light direction vector in Mercator (+X East, +Y South, +Z Up). */
function sunDirFromAngles(
  azimuthDeg: number,
  elevationDeg: number,
): [number, number, number] {
  const az = azimuthDeg * DEG_TO_RAD
  const el = elevationDeg * DEG_TO_RAD
  const horiz = Math.cos(el)
  // Azimuth 0 is North (-Y), 90 is East (+X), 180 is South (+Y), 270 is West (-X).
  const x = Math.sin(az) * horiz
  const y = -Math.cos(az) * horiz
  const z = Math.sin(el)
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

/** Shared high-contrast text and halo tokens split cleanly by polarity. */
const LIGHT_LABELS = {
  labelPrimary: '#1f2933',
  labelSecondary: '#4b5563',
  labelWater: '#3c5a8a',
  labelHalo: '#ffffff',
  stopFill: '#ffffff',
  stopStroke: '#5f6368',
  stopMinorStroke: '#6b7280',
  stopText: '#0d1b2a',
  stopMinorText: '#4a5866',
  markerRim: '#ffffff',
}

const DARK_LABELS = {
  labelPrimary: '#e5ecf4',
  labelSecondary: '#9fb0c4',
  labelWater: '#7ea6d9',
  labelHalo: '#0f1621',
  stopFill: '#18202b',
  stopStroke: '#94a3b8',
  stopMinorStroke: '#64748b',
  stopText: '#f1f5f9',
  stopMinorText: '#9fb0c4',
  markerRim: '#0f141b',
}

const NIGHT_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 1,
  background: rgb('#101722'),
  residential: rgb('#141d2b'),
  water: rgb('#0f2338'),
  waterway: rgb('#16314c'),
  park: rgb('#142620'),
  wood: rgb('#12221c'),
  grass: rgb('#152822'),
  ice: rgb('#1f2c3c'),
  building2d: rgb('#1b2534'),
  building2dOutline: rgb('#253347'),
  building3d: [rgb('#1e293b'), rgb('#28364b'), rgb('#364963')],
  building3dOpacity: 0.9,
  aerowayArea: rgb('#161f2e'),
  aerowayRunway: rgb('#273347'),
  aerowayCasing: rgb('#1d2738'),
  pier: rgb('#1b2534'),
  path: rgb('#202b3d'),
  roadMinor: rgb('#233043'),
  roadMajorSubtle: rgb('#2b3b52'),
  roadMajorCasing: rgb('#182232'),
  roadMajorInner: rgb('#31435c'),
  motorwaySubtle: rgb('#344864'),
  motorwayCasing: rgb('#182232'),
  motorwayInner: rgb('#3e5575'),
  tunnelInner: rgb('#243247'),
  railway: rgb('#304158'),
  railwayDash: rgb('#151e2c'),
  boundary: rgb('#3f5169'),
  routeOpacity: 0.44,
  dimRouteOpacity: 0.14,
  skyColor: rgb('#09101c'),
  horizonColor: rgb('#1c2a40'),
  fogColor: rgb('#121a28'),
  skyHorizonBlend: 0.55,
  horizonFogBlend: 0.6,
  fogGroundBlend: 0.42,
  lightColor: rgb('#a9c3ed'),
  lightIntensity: 0.28,
  sunAzimuthDeg: 320,
  sunElevationDeg: 42,
  sunColor: rgb('#8fb0e3'),
  hemiGround: rgb('#212836'),
  hemiSky: rgb('#3b4c68'),
  glassSkyLow: rgb('#0c121b'),
  glassSkyHigh: rgb('#23334d'),
  ambientWeight: 0.72,
  diffuseWeight: 0.36,
  specWeight: 0.16,
  glassSpecWeight: 0.48,
  emissiveBoost: 1.38,
  shadowAlpha: 0.52,
  stringHalo: rgb('#243246'),
  stringCore: rgb('#b7c7de'),
  balloonTint: rgb('#d8e2f0'),
}

const DAWN_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.68,
  background: rgb('#232033'),
  residential: rgb('#29263c'),
  water: rgb('#1d3554'),
  waterway: rgb('#28456b'),
  park: rgb('#1e2f2e'),
  wood: rgb('#1a2a28'),
  grass: rgb('#223431'),
  ice: rgb('#46425c'),
  building2d: rgb('#2d2a42'),
  building2dOutline: rgb('#443c5c'),
  building3d: [rgb('#36314c'), rgb('#4c4161'), rgb('#685272')],
  building3dOpacity: 0.88,
  aerowayArea: rgb('#28253a'),
  aerowayRunway: rgb('#3b3752'),
  aerowayCasing: rgb('#2f2c44'),
  pier: rgb('#2d2a40'),
  path: rgb('#35314b'),
  roadMinor: rgb('#3d3855'),
  roadMajorSubtle: rgb('#4a4263'),
  roadMajorCasing: rgb('#29253a'),
  roadMajorInner: rgb('#5a4e73'),
  motorwaySubtle: rgb('#5d5075'),
  motorwayCasing: rgb('#29253a'),
  motorwayInner: rgb('#735f84'),
  tunnelInner: rgb('#3e3857'),
  railway: rgb('#4d4666'),
  railwayDash: rgb('#28243a'),
  boundary: rgb('#685d82'),
  routeOpacity: 0.4,
  dimRouteOpacity: 0.13,
  skyColor: rgb('#2e345c'),
  horizonColor: rgb('#d98470'),
  fogColor: rgb('#4b4059'),
  skyHorizonBlend: 0.62,
  horizonFogBlend: 0.68,
  fogGroundBlend: 0.46,
  lightColor: rgb('#ffb79a'),
  lightIntensity: 0.36,
  sunAzimuthDeg: 95,
  sunElevationDeg: 14,
  sunColor: rgb('#ffa882'),
  hemiGround: rgb('#3c334a'),
  hemiSky: rgb('#7a6c94'),
  glassSkyLow: rgb('#242238'),
  glassSkyHigh: rgb('#b8797e'),
  ambientWeight: 0.64,
  diffuseWeight: 0.5,
  specWeight: 0.18,
  glassSpecWeight: 0.62,
  emissiveBoost: 1.28,
  shadowAlpha: 0.42,
  stringHalo: rgb('#4a425e'),
  stringCore: rgb('#e8dbe8'),
  balloonTint: rgb('#f2dde3'),
}

const EARLY_SUNRISE_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.38,
  background: rgb('#ede5dc'),
  residential: rgb('#e5dcd3'),
  water: rgb('#a9c7dc'),
  waterway: rgb('#a2c1d8'),
  park: rgb('#cfe0cb'),
  wood: rgb('#bfd4bb'),
  grass: rgb('#d8e6d1'),
  ice: rgb('#f4ede6'),
  building2d: rgb('#e2d9cf'),
  building2dOutline: rgb('#cfc4b9'),
  building3d: [rgb('#e8dfd6'), rgb('#dcd3cd'), rgb('#ccc8d1')],
  building3dOpacity: 0.85,
  aerowayArea: rgb('#f5ede6'),
  aerowayRunway: rgb('#faf4ee'),
  aerowayCasing: rgb('#d7cec4'),
  pier: rgb('#e8dfd6'),
  path: rgb('#e2d9cf'),
  roadMinor: rgb('#dad1c7'),
  roadMajorSubtle: rgb('#d2c8be'),
  roadMajorCasing: rgb('#c7bdb3'),
  roadMajorInner: rgb('#f9f2eb'),
  motorwaySubtle: rgb('#d0c6bc'),
  motorwayCasing: rgb('#c4b9ae'),
  motorwayInner: rgb('#fff8f2'),
  tunnelInner: rgb('#e5dcd2'),
  railway: rgb('#d0c7be'),
  railwayDash: rgb('#f5eee7'),
  boundary: rgb('#aaa099'),
  routeOpacity: 0.3,
  dimRouteOpacity: 0.09,
  skyColor: rgb('#9db9df'),
  horizonColor: rgb('#f4cbb3'),
  fogColor: rgb('#ece0d8'),
  skyHorizonBlend: 0.58,
  horizonFogBlend: 0.65,
  fogGroundBlend: 0.45,
  lightColor: rgb('#ffd2b0'),
  lightIntensity: 0.4,
  sunAzimuthDeg: 92,
  sunElevationDeg: 20,
  sunColor: rgb('#ffc69c'),
  hemiGround: rgb('#6e625a'),
  hemiSky: rgb('#8fa2bd'),
  glassSkyLow: rgb('#3b3d4a'),
  glassSkyHigh: rgb('#e8c7b8'),
  ambientWeight: 0.54,
  diffuseWeight: 0.56,
  specWeight: 0.16,
  glassSpecWeight: 0.72,
  emissiveBoost: 1.14,
  shadowAlpha: 0.39,
  stringHalo: rgb('#ffffff'),
  stringCore: rgb('#334052'),
  balloonTint: rgb('#fff4ea'),
}

const MORNING_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.08,
  background: rgb('#f4f2ec'),
  residential: rgb('#ecebe5'),
  water: rgb('#bcd8e8'),
  waterway: rgb('#b6d4e5'),
  park: rgb('#d7e7d2'),
  wood: rgb('#c8dec0'),
  grass: rgb('#dfedd7'),
  ice: rgb('#faf9f6'),
  building2d: rgb('#ebe8e1'),
  building2dOutline: rgb('#dbd8d0'),
  building3d: [rgb('#eceae3'), rgb('#e0e0df'), rgb('#d0d6e0')],
  building3dOpacity: 0.85,
  aerowayArea: rgb('#fcfbf8'),
  aerowayRunway: rgb('#fffefb'),
  aerowayCasing: rgb('#dfddd6'),
  pier: rgb('#f2f1ec'),
  path: rgb('#eae8e1'),
  roadMinor: rgb('#e1dfd9'),
  roadMajorSubtle: rgb('#d8d6d0'),
  roadMajorCasing: rgb('#d2d0ca'),
  roadMajorInner: rgb('#fffdf9'),
  motorwaySubtle: rgb('#d6d4ce'),
  motorwayCasing: rgb('#ceccc5'),
  motorwayInner: rgb('#ffffff'),
  tunnelInner: rgb('#eceae4'),
  railway: rgb('#dcdad4'),
  railwayDash: rgb('#f8f7f3'),
  boundary: rgb('#b2b2ae'),
  routeOpacity: 0.27,
  dimRouteOpacity: 0.08,
  skyColor: rgb('#b9d6f2'),
  horizonColor: rgb('#f6eadb'),
  fogColor: rgb('#f0efe9'),
  skyHorizonBlend: 0.55,
  horizonFogBlend: 0.65,
  fogGroundBlend: 0.45,
  lightColor: rgb('#fff0d8'),
  lightIntensity: 0.37,
  sunAzimuthDeg: 100,
  sunElevationDeg: 35,
  sunColor: rgb('#ffecd0'),
  hemiGround: rgb('#6e6b64'),
  hemiSky: rgb('#8c9db5'),
  glassSkyLow: rgb('#313a46'),
  glassSkyHigh: rgb('#c9ddf2'),
  ambientWeight: 0.5,
  diffuseWeight: 0.58,
  specWeight: 0.14,
  glassSpecWeight: 0.72,
  emissiveBoost: 1.08,
  shadowAlpha: 0.38,
  stringHalo: rgb('#ffffff'),
  stringCore: rgb('#2f3c4e'),
  balloonTint: rgb('#fffaf2'),
}

const DAY_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0,
  background: rgb('#f2f3f0'),
  residential: rgb('#eaeae6'),
  water: rgb('#c4dbe7'),
  waterway: rgb('#c4dbe7'),
  park: rgb('#dce8d5'),
  wood: rgb('#cde0c4'),
  grass: rgb('#e2ecd8'),
  ice: rgb('#fafafa'),
  building2d: rgb('#eaeae5'),
  building2dOutline: rgb('#dbdbda'),
  building3d: [rgb('#e6e6e1'), rgb('#dcdde2'), rgb('#cdd4e0')],
  building3dOpacity: 0.85,
  aerowayArea: rgb('#ffffff'),
  aerowayRunway: rgb('#ffffff'),
  aerowayCasing: rgb('#e0e0e0'),
  pier: rgb('#f2f3f0'),
  path: rgb('#eaeaea'),
  roadMinor: rgb('#e0e0e0'),
  roadMajorSubtle: rgb('#d9d9d9'),
  roadMajorCasing: rgb('#d5d5d5'),
  roadMajorInner: rgb('#ffffff'),
  motorwaySubtle: rgb('#d9d9d9'),
  motorwayCasing: rgb('#d5d5d5'),
  motorwayInner: rgb('#ffffff'),
  tunnelInner: rgb('#eaeaea'),
  railway: rgb('#dddddd'),
  railwayDash: rgb('#fafafa'),
  boundary: rgb('#b3b3b3'),
  routeOpacity: 0.25,
  dimRouteOpacity: 0.08,
  skyColor: rgb('#c6dcf4'),
  horizonColor: rgb('#eef3f8'),
  fogColor: rgb('#eef1f5'),
  skyHorizonBlend: 0.55,
  horizonFogBlend: 0.65,
  fogGroundBlend: 0.45,
  lightColor: rgb('#fffaf2'),
  lightIntensity: 0.35,
  sunAzimuthDeg: 321,
  sunElevationDeg: 52,
  sunColor: rgb('#fff7e8'),
  hemiGround: rgb('#6e6c67'),
  hemiSky: rgb('#8fa2bc'),
  glassSkyLow: rgb('#2d3744'),
  glassSkyHigh: rgb('#c2defc'),
  ambientWeight: 0.48,
  diffuseWeight: 0.58,
  specWeight: 0.13,
  glassSpecWeight: 0.72,
  emissiveBoost: 1.06,
  shadowAlpha: 0.38,
  stringHalo: rgb('#ffffff'),
  stringCore: rgb('#2b384a'),
  balloonTint: rgb('#ffffff'),
}

const AFTERNOON_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.12,
  background: rgb('#f3ece2'),
  residential: rgb('#ece4d9'),
  water: rgb('#b8d1df'),
  waterway: rgb('#b3ccdc'),
  park: rgb('#d6e3c9'),
  wood: rgb('#c6d7b9'),
  grass: rgb('#dde8cd'),
  ice: rgb('#f9f4ee'),
  building2d: rgb('#ebe3d9'),
  building2dOutline: rgb('#d8cfc4'),
  building3d: [rgb('#ece1d5'), rgb('#e0d5cd'), rgb('#d2cbd1')],
  building3dOpacity: 0.85,
  aerowayArea: rgb('#fcf7f1'),
  aerowayRunway: rgb('#fffaf4'),
  aerowayCasing: rgb('#ddd4ca'),
  pier: rgb('#f0e8de'),
  path: rgb('#e8e0d6'),
  roadMinor: rgb('#dfd7cc'),
  roadMajorSubtle: rgb('#d7cec2'),
  roadMajorCasing: rgb('#cfc6ba'),
  roadMajorInner: rgb('#fffaf2'),
  motorwaySubtle: rgb('#d4cbc0'),
  motorwayCasing: rgb('#ccc2b6'),
  motorwayInner: rgb('#fffcf7'),
  tunnelInner: rgb('#e8e0d6'),
  railway: rgb('#dad2c7'),
  railwayDash: rgb('#f8f2eb'),
  boundary: rgb('#b3a99e'),
  routeOpacity: 0.28,
  dimRouteOpacity: 0.09,
  skyColor: rgb('#b6c8e4'),
  horizonColor: rgb('#f7d5b2'),
  fogColor: rgb('#f0e2d3'),
  skyHorizonBlend: 0.58,
  horizonFogBlend: 0.65,
  fogGroundBlend: 0.45,
  lightColor: rgb('#ffdfb8'),
  lightIntensity: 0.39,
  sunAzimuthDeg: 258,
  sunElevationDeg: 28,
  sunColor: rgb('#ffd29e'),
  hemiGround: rgb('#6e6257'),
  hemiSky: rgb('#8d99b0'),
  glassSkyLow: rgb('#383742'),
  glassSkyHigh: rgb('#e6cdb2'),
  ambientWeight: 0.5,
  diffuseWeight: 0.6,
  specWeight: 0.16,
  glassSpecWeight: 0.74,
  emissiveBoost: 1.1,
  shadowAlpha: 0.39,
  stringHalo: rgb('#ffffff'),
  stringCore: rgb('#343d4d'),
  balloonTint: rgb('#fff3e4'),
}

const LATE_AFTERNOON_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.28,
  background: rgb('#e8dcd1'),
  residential: rgb('#e0d3c8'),
  water: rgb('#9db6cc'),
  waterway: rgb('#96b0c7'),
  park: rgb('#c5d4bd'),
  wood: rgb('#b5c7ae'),
  grass: rgb('#cedcc3'),
  ice: rgb('#f2e6dc'),
  building2d: rgb('#ddd0c5'),
  building2dOutline: rgb('#c8bab0'),
  building3d: [rgb('#e1d0c4'), rgb('#d4c1ba'), rgb('#c2b5be')],
  building3dOpacity: 0.87,
  aerowayArea: rgb('#f2e6dc'),
  aerowayRunway: rgb('#f8ede3'),
  aerowayCasing: rgb('#d0c3b8'),
  pier: rgb('#e3d7cc'),
  path: rgb('#dcd0c5'),
  roadMinor: rgb('#d2c6bc'),
  roadMajorSubtle: rgb('#c9bcb2'),
  roadMajorCasing: rgb('#bfb2a8'),
  roadMajorInner: rgb('#f6eae0'),
  motorwaySubtle: rgb('#c7bab0'),
  motorwayCasing: rgb('#bbb0a6'),
  motorwayInner: rgb('#fbf0e6'),
  tunnelInner: rgb('#dfd2c7'),
  railway: rgb('#c9bdb3'),
  railwayDash: rgb('#efe4db'),
  boundary: rgb('#a39790'),
  routeOpacity: 0.32,
  dimRouteOpacity: 0.1,
  skyColor: rgb('#8fa2c9'),
  horizonColor: rgb('#f2ae88'),
  fogColor: rgb('#e5cfbf'),
  skyHorizonBlend: 0.62,
  horizonFogBlend: 0.66,
  fogGroundBlend: 0.46,
  lightColor: rgb('#ffba8d'),
  lightIntensity: 0.41,
  sunAzimuthDeg: 266,
  sunElevationDeg: 16,
  sunColor: rgb('#ffae7a'),
  hemiGround: rgb('#62524c'),
  hemiSky: rgb('#848ba6'),
  glassSkyLow: rgb('#332c3b'),
  glassSkyHigh: rgb('#e8b295'),
  ambientWeight: 0.54,
  diffuseWeight: 0.58,
  specWeight: 0.18,
  glassSpecWeight: 0.72,
  emissiveBoost: 1.18,
  shadowAlpha: 0.41,
  stringHalo: rgb('#ffffff'),
  stringCore: rgb('#333a4a'),
  balloonTint: rgb('#fdeadd'),
}

const DUSK_FRAME: Omit<PaletteKeyframe, 'minute'> = {
  darkness: 0.68,
  background: rgb('#221f30'),
  residential: rgb('#282438'),
  water: rgb('#1a304d'),
  waterway: rgb('#243e61'),
  park: rgb('#1c2d2a'),
  wood: rgb('#182724'),
  grass: rgb('#20312d'),
  ice: rgb('#413c54'),
  building2d: rgb('#2b273d'),
  building2dOutline: rgb('#403854'),
  building3d: [rgb('#342e47'), rgb('#483c59'), rgb('#664c6b')],
  building3dOpacity: 0.89,
  aerowayArea: rgb('#262236'),
  aerowayRunway: rgb('#39334d'),
  aerowayCasing: rgb('#2d2940'),
  pier: rgb('#2b273b'),
  path: rgb('#332e45'),
  roadMinor: rgb('#3b354f'),
  roadMajorSubtle: rgb('#473f5e'),
  roadMajorCasing: rgb('#262236'),
  roadMajorInner: rgb('#574b6e'),
  motorwaySubtle: rgb('#5a4d70'),
  motorwayCasing: rgb('#262236'),
  motorwayInner: rgb('#735b7e'),
  tunnelInner: rgb('#3c3552'),
  railway: rgb('#4a4361'),
  railwayDash: rgb('#262236'),
  boundary: rgb('#63587a'),
  routeOpacity: 0.42,
  dimRouteOpacity: 0.13,
  skyColor: rgb('#282b52'),
  horizonColor: rgb('#d9765f'),
  fogColor: rgb('#443952'),
  skyHorizonBlend: 0.64,
  horizonFogBlend: 0.66,
  fogGroundBlend: 0.46,
  lightColor: rgb('#ffa88a'),
  lightIntensity: 0.36,
  sunAzimuthDeg: 272,
  sunElevationDeg: 10,
  sunColor: rgb('#ff9873'),
  hemiGround: rgb('#382f45'),
  hemiSky: rgb('#73638a'),
  glassSkyLow: rgb('#201e33'),
  glassSkyHigh: rgb('#b8706e'),
  ambientWeight: 0.66,
  diffuseWeight: 0.48,
  specWeight: 0.18,
  glassSpecWeight: 0.6,
  emissiveBoost: 1.32,
  shadowAlpha: 0.44,
  stringHalo: rgb('#423a54'),
  stringCore: rgb('#e8d9e4'),
  balloonTint: rgb('#f0d8df'),
}

const KEYFRAMES: Array<PaletteKeyframe> = [
  { minute: 0, ...NIGHT_FRAME },
  { minute: 270, ...NIGHT_FRAME, darkness: 0.95 },
  { minute: 325, ...DAWN_FRAME },
  { minute: 355, ...EARLY_SUNRISE_FRAME },
  { minute: 390, ...MORNING_FRAME, darkness: 0.12 },
  {
    minute: 510,
    ...MORNING_FRAME,
    darkness: 0.02,
    sunAzimuthDeg: 108,
    sunElevationDeg: 45,
  },
  { minute: 690, ...DAY_FRAME },
  { minute: 840, ...DAY_FRAME, sunAzimuthDeg: 292, sunElevationDeg: 54 },
  { minute: 990, ...AFTERNOON_FRAME },
  { minute: 1045, ...LATE_AFTERNOON_FRAME },
  { minute: 1085, ...DUSK_FRAME },
  { minute: 1155, ...NIGHT_FRAME },
  { minute: 1440, ...NIGHT_FRAME },
]

const LIGHT_CHRISTMAS = {
  water: rgb('#bcd6e6'),
  park: rgb('#cfe0d3'),
  wood: rgb('#bfd4c5'),
  grass: rgb('#dce7df'),
  building3d: [rgb('#ebe7df'), rgb('#e0dcd4'), rgb('#d3d8de')] as [
    Rgb,
    Rgb,
    Rgb,
  ],
  halteColor: '#146c43',
}

const DARK_CHRISTMAS = {
  water: rgb('#132a36'),
  park: rgb('#162c22'),
  wood: rgb('#13261d'),
  grass: rgb('#183025'),
  building3d: [rgb('#1f2a25'), rgb('#293831'), rgb('#364940')] as [
    Rgb,
    Rgb,
    Rgb,
  ],
  halteColor: '#4ade80',
}

const lastAppliedTone = new WeakMap<MlMap, UiTone>()

/** Reads the saved map mode from localStorage, falling back to legacy tije.theme or day mode. */
export function getSavedMapMode(): MapMode {
  if (typeof window === 'undefined') return DEFAULT_MAP_MODE
  try {
    const raw = localStorage.getItem(MAP_MODE_STORAGE_KEY)
    if (raw === 'day' || raw === 'night' || raw === 'auto') return raw
    if (!raw && localStorage.getItem('tije.theme') === 'dark') return 'night'
  } catch {
    // Storage may be disabled or unavailable in private browsing contexts.
  }
  return DEFAULT_MAP_MODE
}

/** Persists the chosen map mode in localStorage while ignoring storage errors. */
export function saveMapMode(mode: MapMode): void {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(MAP_MODE_STORAGE_KEY, mode)
  } catch {
    // Storage may be blocked or full; keep the mode for the current session.
  }
}

/** Returns the local device time expressed as minutes since midnight. */
export function getDeviceMinutes(date: Date = new Date()): number {
  return date.getHours() * 60 + date.getMinutes()
}

/** Returns true when a minute falls inside the dark-UI window (17:45 to 05:44). */
export function isDarkMinute(minutes: number): boolean {
  const m = wrapMinutes(minutes)
  return m < DARK_END_MINUTE || m >= DARK_START_MINUTE
}

/** Resolves the minute used to evaluate map lighting for the active mode. */
export function resolveEffectiveMinutes(
  mode: MapMode,
  liveMinutes: number,
  devOverrideMinutes: number | null,
): number {
  if (mode === 'day') return DAY_MINUTES
  if (mode === 'night') return NIGHT_MINUTES
  return wrapMinutes(devOverrideMinutes ?? liveMinutes)
}

/** Maps a minute in [0, 1440) to its Indonesian time-of-day phase and label. */
export function getTimePhase(minutes: number): {
  id: TimePhase
  label: string
} {
  const m = wrapMinutes(minutes)
  if (m < 270) return { id: 'dini_hari', label: 'Dini hari' }
  if (m < 360) return { id: 'subuh', label: 'Subuh' }
  if (m < 630) return { id: 'pagi', label: 'Pagi' }
  if (m < 900) return { id: 'siang', label: 'Siang' }
  if (m < 1050) return { id: 'sore', label: 'Sore' }
  if (m < 1140) return { id: 'senja', label: 'Senja' }
  return { id: 'malam', label: 'Malam' }
}

/** Formats minutes since midnight as zero-padded HH:MM clock text. */
export function formatClockMinutes(minutes: number): string {
  const total = Math.floor(wrapMinutes(minutes))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

/** Interpolates the complete map, sky, light, and 3D vehicle palette for a minute. */
export function evaluateMapTimePalette(
  minutes: number,
  christmas = false,
): MapTimePalette {
  const m = wrapMinutes(minutes)
  let a = KEYFRAMES[0]
  let b = KEYFRAMES[KEYFRAMES.length - 1]
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    if (m >= KEYFRAMES[i].minute && m <= KEYFRAMES[i + 1].minute) {
      a = KEYFRAMES[i]
      b = KEYFRAMES[i + 1]
      break
    }
  }
  const span = b.minute - a.minute
  const t = span > 0 ? (m - a.minute) / span : 0

  const darkness = lerp(a.darkness, b.darkness, t)
  // Derive UI polarity from exact minute cutoffs so twilight never flips on float rounding.
  const uiTone: UiTone = isDarkMinute(m) ? 'dark' : 'light'
  const isDark = uiTone === 'dark'

  let water = lerpRgb(a.water, b.water, t)
  let park = lerpRgb(a.park, b.park, t)
  let wood = lerpRgb(a.wood, b.wood, t)
  let grass = lerpRgb(a.grass, b.grass, t)
  let building3d: [Rgb, Rgb, Rgb] = [
    lerpRgb(a.building3d[0], b.building3d[0], t),
    lerpRgb(a.building3d[1], b.building3d[1], t),
    lerpRgb(a.building3d[2], b.building3d[2], t),
  ]

  let halteColor = isDark ? '#60a5fa' : '#0057b8'
  if (christmas) {
    // Blend seasonal tones toward winter light or evergreen night variants.
    const target = isDark ? DARK_CHRISTMAS : LIGHT_CHRISTMAS
    const mix = isDark ? 0.55 : 0.45
    water = lerpRgb(water, target.water, mix)
    park = lerpRgb(park, target.park, mix)
    wood = lerpRgb(wood, target.wood, mix)
    grass = lerpRgb(grass, target.grass, mix)
    building3d = [
      lerpRgb(building3d[0], target.building3d[0], mix * 0.6),
      lerpRgb(building3d[1], target.building3d[1], mix * 0.6),
      lerpRgb(building3d[2], target.building3d[2], mix * 0.6),
    ]
    halteColor = target.halteColor
  }

  // Keep label and halo polarity split so text never fades into mid-grey at twilight.
  const labels = isDark ? DARK_LABELS : LIGHT_LABELS
  const sunAzimuthDeg = lerp(a.sunAzimuthDeg, b.sunAzimuthDeg, t)
  const sunElevationDeg = lerp(a.sunElevationDeg, b.sunElevationDeg, t)
  const sunDir = sunDirFromAngles(sunAzimuthDeg, sunElevationDeg)
  const shadowScale = lerp(
    0.36,
    0.22,
    Math.max(0, Math.min(1, sunElevationDeg / 60)),
  )

  return {
    background: toHex(lerpRgb(a.background, b.background, t)),
    residential: toHex(lerpRgb(a.residential, b.residential, t)),
    water: toHex(water),
    waterway: toHex(lerpRgb(a.waterway, b.waterway, t)),
    park: toHex(park),
    wood: toHex(wood),
    grass: toHex(grass),
    ice: toHex(lerpRgb(a.ice, b.ice, t)),
    building2d: toHex(lerpRgb(a.building2d, b.building2d, t)),
    building2dOutline: toHex(
      lerpRgb(a.building2dOutline, b.building2dOutline, t),
    ),
    building3d: [
      toHex(building3d[0]),
      toHex(building3d[1]),
      toHex(building3d[2]),
    ],
    building3dOpacity: lerp(a.building3dOpacity, b.building3dOpacity, t),
    aerowayArea: toHex(lerpRgb(a.aerowayArea, b.aerowayArea, t)),
    aerowayRunway: toHex(lerpRgb(a.aerowayRunway, b.aerowayRunway, t)),
    aerowayCasing: toHex(lerpRgb(a.aerowayCasing, b.aerowayCasing, t)),
    pier: toHex(lerpRgb(a.pier, b.pier, t)),
    path: toHex(lerpRgb(a.path, b.path, t)),
    roadMinor: toHex(lerpRgb(a.roadMinor, b.roadMinor, t)),
    roadMajorSubtle: toHex(lerpRgb(a.roadMajorSubtle, b.roadMajorSubtle, t)),
    roadMajorCasing: toHex(lerpRgb(a.roadMajorCasing, b.roadMajorCasing, t)),
    roadMajorInner: toHex(lerpRgb(a.roadMajorInner, b.roadMajorInner, t)),
    motorwaySubtle: toHex(lerpRgb(a.motorwaySubtle, b.motorwaySubtle, t)),
    motorwayCasing: toHex(lerpRgb(a.motorwayCasing, b.motorwayCasing, t)),
    motorwayInner: toHex(lerpRgb(a.motorwayInner, b.motorwayInner, t)),
    tunnelInner: toHex(lerpRgb(a.tunnelInner, b.tunnelInner, t)),
    railway: toHex(lerpRgb(a.railway, b.railway, t)),
    railwayDash: toHex(lerpRgb(a.railwayDash, b.railwayDash, t)),
    boundary: toHex(lerpRgb(a.boundary, b.boundary, t)),
    ...labels,
    halteColor,
    routeOpacity: lerp(a.routeOpacity, b.routeOpacity, t),
    dimRouteOpacity: lerp(a.dimRouteOpacity, b.dimRouteOpacity, t),
    sky: {
      skyColor: toHex(lerpRgb(a.skyColor, b.skyColor, t)),
      horizonColor: toHex(lerpRgb(a.horizonColor, b.horizonColor, t)),
      fogColor: toHex(lerpRgb(a.fogColor, b.fogColor, t)),
      skyHorizonBlend: lerp(a.skyHorizonBlend, b.skyHorizonBlend, t),
      horizonFogBlend: lerp(a.horizonFogBlend, b.horizonFogBlend, t),
      fogGroundBlend: lerp(a.fogGroundBlend, b.fogGroundBlend, t),
    },
    light: {
      color: toHex(lerpRgb(a.lightColor, b.lightColor, t)),
      intensity: lerp(a.lightIntensity, b.lightIntensity, t),
      position: [
        1.15,
        ((sunAzimuthDeg % 360) + 360) % 360,
        90 - sunElevationDeg,
      ],
    },
    bus3d: {
      sunDir,
      sunColor: lerpRgb(a.sunColor, b.sunColor, t),
      hemiGround: lerpRgb(a.hemiGround, b.hemiGround, t),
      hemiSky: lerpRgb(a.hemiSky, b.hemiSky, t),
      glassSkyLow: lerpRgb(a.glassSkyLow, b.glassSkyLow, t),
      glassSkyHigh: lerpRgb(a.glassSkyHigh, b.glassSkyHigh, t),
      ambientWeight: lerp(a.ambientWeight, b.ambientWeight, t),
      diffuseWeight: lerp(a.diffuseWeight, b.diffuseWeight, t),
      specWeight: lerp(a.specWeight, b.specWeight, t),
      glassSpecWeight: lerp(a.glassSpecWeight, b.glassSpecWeight, t),
      emissiveBoost: lerp(a.emissiveBoost, b.emissiveBoost, t),
      shadowAlpha: lerp(a.shadowAlpha, b.shadowAlpha, t),
      shadowShift: [-sunDir[0] * shadowScale, -sunDir[1] * shadowScale],
      stringHalo: lerpRgb(a.stringHalo, b.stringHalo, t),
      stringCore: lerpRgb(a.stringCore, b.stringCore, t),
      balloonTint: lerpRgb(a.balloonTint, b.balloonTint, t),
    },
    uiTone,
    darkness,
  }
}

const WATER_LABELS = [
  'waterway_line_label',
  'water_name_point_label',
  'water_name_line_label',
]

const MINOR_LABELS = [
  'highway-name-path',
  'highway-name-minor',
  'highway-name-major',
  'airport',
]

const PRIMARY_LABELS = [
  'label_other',
  'label_village',
  'label_town',
  'label_state',
  'label_city',
  'label_city_capital',
  'label_country_3',
  'label_country_2',
  'label_country_1',
]

/** Builds the icon-image expression for bus heading arrows matching the UI tone. */
export function busHeadingIconExpr(tone: UiTone): ExpressionSpecification {
  return ['concat', `arrow-${tone}-`, ['get', 'color']]
}

/** Builds the icon-image expression for composite bus badges matching the UI tone. */
export function busBadgeIconExpr(tone: UiTone): ExpressionSpecification {
  return [
    'concat',
    `badge|${tone}|`,
    ['get', 'label'],
    '|',
    ['get', 'color'],
    '|',
    ['get', 'textColor'],
  ]
}

/** Route state flags passed when applying a time palette to MapLibre layers. */
export type MapPaletteOptions = {
  hasSelectedBus: boolean
  hasPickedRoutes: boolean
  pickedRouteOpacity?: number
}

/**
 * Applies an evaluated time palette to Positron basemap layers, sky, light,
 * 3D buildings, routes, stops, and 2D bus markers without reloading the style.
 */
export function applyMapTimePalette(
  map: MlMap,
  palette: MapTimePalette,
  options: MapPaletteOptions,
): void {
  const { hasSelectedBus, hasPickedRoutes, pickedRouteOpacity = 0.85 } = options
  const setPaint = (
    layerId: string,
    prop: Parameters<MlMap['setPaintProperty']>[1],
    value: unknown,
  ) => {
    if (map.getLayer(layerId)) {
      map.setPaintProperty(layerId, prop, value as never)
    }
  }

  setPaint('background', 'background-color', palette.background)
  setPaint('landuse_residential', 'fill-color', palette.residential)
  setPaint('water', 'fill-color', palette.water)
  setPaint('waterway', 'line-color', palette.waterway)
  setPaint('park', 'fill-color', palette.park)
  setPaint('landcover_wood', 'fill-color', palette.wood)
  setPaint('landcover_grass', 'fill-color', palette.grass)
  setPaint('landcover_ice_shelf', 'fill-color', palette.ice)
  setPaint('landcover_glacier', 'fill-color', palette.ice)
  setPaint('building', 'fill-color', palette.building2d)
  setPaint('building', 'fill-outline-color', palette.building2dOutline)

  setPaint('aeroway-area', 'fill-color', palette.aerowayArea)
  setPaint('aeroway-runway', 'line-color', palette.aerowayRunway)
  setPaint('aeroway-taxiway', 'line-color', palette.aerowayRunway)
  setPaint('aeroway-runway-casing', 'line-color', palette.aerowayCasing)
  setPaint('road_area_pier', 'fill-color', palette.pier)
  setPaint('road_pier', 'line-color', palette.pier)

  setPaint('highway_path', 'line-color', palette.path)
  setPaint('highway_minor', 'line-color', palette.roadMinor)
  setPaint('highway_major_subtle', 'line-color', palette.roadMajorSubtle)
  setPaint('highway_major_casing', 'line-color', palette.roadMajorCasing)
  setPaint('highway_major_inner', 'line-color', palette.roadMajorInner)
  setPaint('highway_motorway_subtle', 'line-color', palette.motorwaySubtle)
  setPaint('highway_motorway_casing', 'line-color', palette.motorwayCasing)
  setPaint(
    'highway_motorway_bridge_casing',
    'line-color',
    palette.motorwayCasing,
  )
  setPaint('tunnel_motorway_casing', 'line-color', palette.motorwayCasing)
  setPaint('tunnel_motorway_inner', 'line-color', palette.tunnelInner)

  const motorwayInnerExpr: ExpressionSpecification = [
    'interpolate',
    ['linear'],
    ['zoom'],
    5.8,
    palette.motorwaySubtle,
    6,
    palette.motorwayInner,
  ]
  setPaint('highway_motorway_inner', 'line-color', motorwayInnerExpr)
  setPaint('highway_motorway_bridge_inner', 'line-color', motorwayInnerExpr)

  for (const id of ['railway', 'railway_transit', 'railway_service']) {
    setPaint(id, 'line-color', palette.railway)
  }
  setPaint('transit-rail', 'line-color', palette.railway)
  for (const id of [
    'railway_dashline',
    'railway_transit_dashline',
    'railway_service_dashline',
  ]) {
    setPaint(id, 'line-color', palette.railwayDash)
  }
  for (const id of ['boundary_2', 'boundary_3', 'boundary_disputed']) {
    setPaint(id, 'line-color', palette.boundary)
  }

  for (const id of WATER_LABELS) {
    setPaint(id, 'text-color', palette.labelWater)
    setPaint(id, 'text-halo-color', palette.labelHalo)
  }
  for (const id of MINOR_LABELS) {
    setPaint(id, 'text-color', palette.labelSecondary)
    setPaint(id, 'text-halo-color', palette.labelHalo)
  }
  for (const id of PRIMARY_LABELS) {
    setPaint(id, 'text-color', palette.labelPrimary)
    setPaint(id, 'text-halo-color', palette.labelHalo)
  }

  map.setSky({
    'sky-color': palette.sky.skyColor,
    'horizon-color': palette.sky.horizonColor,
    'fog-color': palette.sky.fogColor,
    'sky-horizon-blend': palette.sky.skyHorizonBlend,
    'horizon-fog-blend': palette.sky.horizonFogBlend,
    'fog-ground-blend': palette.sky.fogGroundBlend,
  })
  map.setLight({
    anchor: 'map',
    color: palette.light.color,
    intensity: palette.light.intensity,
    position: palette.light.position,
  })

  setPaint('3d-buildings', 'fill-extrusion-color', [
    'interpolate',
    ['linear'],
    ['coalesce', ['get', 'render_height'], 0],
    0,
    palette.building3d[0],
    40,
    palette.building3d[1],
    120,
    palette.building3d[2],
  ])
  setPaint('3d-buildings', 'fill-extrusion-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    ZOOM_3D_START,
    0,
    ZOOM_3D_START + 0.6,
    palette.building3dOpacity,
  ])

  setPaint('routes-casing', 'line-color', palette.markerRim)
  setPaint('route-ahead-casing', 'line-color', palette.markerRim)
  setPaint(
    'routes',
    'line-opacity',
    hasSelectedBus
      ? palette.dimRouteOpacity
      : hasPickedRoutes
        ? pickedRouteOpacity
        : palette.routeOpacity,
  )

  const halte = (yes: string, no: string): ExpressionSpecification => [
    'case',
    ['get', 'halte'],
    yes,
    no,
  ]
  const halteLabelZoom = 13
  setPaint('stops', 'circle-color', [
    'step',
    ['zoom'],
    palette.stopFill,
    halteLabelZoom,
    halte(palette.halteColor, palette.stopFill),
  ])
  setPaint('stops', 'circle-stroke-color', [
    'step',
    ['zoom'],
    halte(palette.stopStroke, palette.stopMinorStroke),
    halteLabelZoom,
    halte(palette.markerRim, palette.stopMinorStroke),
  ])
  setPaint('stop-focus', 'circle-color', palette.halteColor)
  setPaint('stop-focus', 'circle-stroke-color', palette.halteColor)
  setPaint(
    'stop-label',
    'text-color',
    halte(palette.stopText, palette.stopMinorText),
  )
  setPaint('stop-label', 'text-halo-color', palette.labelHalo)
  setPaint('buses', 'circle-stroke-color', palette.markerRim)

  // Only swap symbol icon-image layouts when polarity flips so slider scrubbing stays fast.
  if (lastAppliedTone.get(map) !== palette.uiTone) {
    lastAppliedTone.set(map, palette.uiTone)
    if (map.getLayer('bus-heading')) {
      map.setLayoutProperty(
        'bus-heading',
        'icon-image',
        busHeadingIconExpr(palette.uiTone),
      )
    }
    if (map.getLayer('bus-badge')) {
      map.setLayoutProperty(
        'bus-badge',
        'icon-image',
        busBadgeIconExpr(palette.uiTone),
      )
    }
    if (map.getLayer('picked-route-arrows')) {
      map.setLayoutProperty(
        'picked-route-arrows',
        'icon-image',
        palette.uiTone === 'dark'
          ? 'route-chevron-dark'
          : 'route-chevron-light',
      )
    }
  }
}
