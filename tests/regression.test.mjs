import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CLARITY_TAG_URL, initClarity } from '../src/clarity.ts'
import {
  MAP_MODE_STORAGE_KEY,
  ROAD_SHIELD_LAYERS,
  applyMapTimePalette,
  evaluateMapTimePalette,
  resolveRouteBadgeColors,
} from '../src/mapTime.ts'
import { buildMapSeo, buildStructuredData } from '../src/seo.ts'
import {
  LRT_CAR_LENGTH_M,
  LRT_CAR_PITCH_M,
  classifyVehicle,
  getLrtCarMeshes,
  getVehicleMeshes,
} from '../src/components/vehicleMeshes.ts'
import {
  SKYBOX_PITCH_FULL,
  SKYBOX_PITCH_START,
  createSkyboxLayer,
  skyboxOpacityForPitch,
  skyboxPaletteFromMapTime,
} from '../src/components/SkyboxLayer.ts'
import {
  computeSnappedPopupPosition,
  parseMapLibrePopupTransform,
  snapToPixel,
} from '../src/components/mapPopup.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Resolve extensionless TypeScript imports and the #/ alias under Node's test runner.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('#/')) {
      const target = path.join(ROOT, 'src', `${specifier.slice(2)}.ts`)
      if (fs.existsSync(target)) {
        return { url: pathToFileURL(target).href, shortCircuit: true }
      }
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://') &&
      !path.extname(specifier)
    ) {
      const base = path.resolve(
        path.dirname(fileURLToPath(context.parentURL)),
        specifier,
      )
      const target = `${base}.ts`
      if (fs.existsSync(target)) {
        return { url: pathToFileURL(target).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('/src/api.ts')) {
      const src = fs
        .readFileSync(fileURLToPath(url), 'utf8')
        .replace(
          'import.meta.env.VITE_API_URL',
          'globalThis.process?.env?.VITE_API_URL',
        )
      return { format: 'module-typescript', source: src, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const {
  DEFAULT_TJ_TYPES,
  DEFAULT_TYPES,
  LRT_OPERATORS,
  MRT_OPERATORS,
  RAIL_OPERATORS,
  splitServiceTypes,
} = await import('../src/api.ts')
const {
  applyLrtLayerPalette,
  buildTrackMetricMap,
  buildTrailsGeoJSON,
  buildViaductGeoJSON,
  inferRailMode,
  lrtRoutesToGeoJSON,
  lrtStopsToGeoJSON,
  renderStationEta,
  resolveTrainTrack,
  sampleArticulatedCars,
  sampleRearTrail,
  stationCard,
  trackElevationFactor,
  trainFeature,
} = await import('../src/components/lrtLayer.ts')

/** Reads a workspace source file as UTF-8 text. */
function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8')
}

/** Parses a #rrggbb hex string into relative WCAG luminance. */
function relativeLuminance(hex) {
  const clean = hex.replace('#', '')
  const channels = [0, 2, 4].map((i) => {
    const v = parseInt(clean.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

/** Computes WCAG contrast ratio between two hex colors. */
function contrastRatio(a, b) {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('dark, light, and neon glow palette contracts', () => {
  assert.equal(MAP_MODE_STORAGE_KEY, 'tije.mapMode')

  const night = evaluateMapTimePalette(22 * 60)
  assert.equal(night.uiTone, 'dark')
  assert.ok(night.bus3d.neonGlow > 0, 'night neonGlow should be positive')

  const day = evaluateMapTimePalette(12 * 60)
  assert.equal(day.uiTone, 'light')
  assert.equal(day.bus3d.neonGlow, 0)

  for (const hex of ['006838', '21409A', 'F26324', 'CA2047']) {
    const badge = resolveRouteBadgeColors(hex, 'FFFFFF', true)
    assert.ok(badge.background.startsWith('#'))
    assert.ok(badge.color.startsWith('#'))
    assert.ok(
      contrastRatio(badge.background, badge.color) >= 3.0,
      `expected >= 3.0 badge contrast for LRT color ${hex} in dark mode, got ${badge.background} / ${badge.color}`,
    )
    assert.ok(
      relativeLuminance(badge.background) >= 0.12,
      `expected lifted dark-mode background for LRT color ${hex}, got ${badge.background}`,
    )
  }

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /<MapModeControl\b/)
  assert.match(routeMapSrc, /\bapplyMapTimePalette\(/)
  assert.match(routeMapSrc, /\bapplyLrtLayerPalette\(/)
  assert.match(routeMapSrc, /\bapplyDocumentTheme\(/)
  assert.match(routeMapSrc, /\.setLighting\(/)

  const layoutCalls = []
  const existingLayers = new Set([...ROAD_SHIELD_LAYERS, 'highway-name-major'])
  const mockMap = {
    getLayer: (id) => (existingLayers.has(id) ? { id } : undefined),
    setPaintProperty: () => {},
    setLayoutProperty: (id, prop, value) => {
      layoutCalls.push([id, prop, value])
    },
    setSky: () => {},
    setLight: () => {},
  }
  applyMapTimePalette(mockMap, day, {
    hasSelectedBus: false,
    hasPickedRoutes: false,
  })
  for (const id of ROAD_SHIELD_LAYERS) {
    assert.ok(
      layoutCalls.some(
        ([layerId, prop, value]) =>
          layerId === id && prop === 'visibility' && value === 'none',
      ),
      `expected ${id} visibility to be set to 'none'`,
    )
  }
  assert.ok(
    !layoutCalls.some(
      ([layerId, prop, value]) =>
        layerId === 'highway-name-major' &&
        prop === 'visibility' &&
        value === 'none',
    ),
    'expected highway-name-major to remain visible',
  )
})

test('3D vehicle meshes, classification, and balloon anchors cover lrt and mrt', () => {
  const meshes = getVehicleMeshes()
  for (const kind of [
    'brt',
    'bus',
    'mikrotrans',
    'lrt',
    'lrt_jabodebek',
    'mrt',
  ]) {
    const mesh = meshes[kind]
    assert.ok(mesh, `missing mesh for ${kind}`)
    assert.ok(mesh.width > 0, `${kind} width must be positive`)
    assert.ok(mesh.length > 0, `${kind} length must be positive`)
    assert.ok(mesh.vertices.length > 0)
    assert.equal(mesh.vertices.length % 10, 0)
    assert.ok(mesh.indices instanceof Uint16Array)
    assert.ok(mesh.indices.length > 0)
    assert.equal(mesh.indices.length % 3, 0)

    const vertexCount = mesh.vertices.length / 10
    for (let i = 0; i < mesh.vertices.length; i++) {
      assert.ok(
        Number.isFinite(mesh.vertices[i]),
        `${kind} vertex float ${i} is not finite`,
      )
    }
    for (let v = 0; v < vertexCount; v++) {
      const nx = mesh.vertices[v * 10 + 3]
      const ny = mesh.vertices[v * 10 + 4]
      const nz = mesh.vertices[v * 10 + 5]
      const len = Math.hypot(nx, ny, nz)
      assert.ok(
        Math.abs(len - 1) < 1e-3,
        `${kind} normal at vertex ${v} is not unit length (${len})`,
      )
    }
    for (let i = 0; i < mesh.indices.length; i++) {
      assert.ok(
        mesh.indices[i] < vertexCount,
        `${kind} index ${mesh.indices[i]} out of bounds (${vertexCount})`,
      )
    }
  }
  assert.ok(
    meshes.lrt_jabodebek.length > meshes.lrt.length * 2,
    `expected 6-car Jabodebek (${meshes.lrt_jabodebek.length}m) > 2x 2-car LRTJ (${meshes.lrt.length}m)`,
  )
  assert.ok(
    Math.abs(meshes.mrt.width - 2.9) < 1e-6,
    `expected MRT Ratangga width 2.9m, got ${meshes.mrt.width}`,
  )
  assert.ok(
    meshes.mrt.length > meshes.lrt_jabodebek.length,
    `expected 6-car MRT (${meshes.mrt.length}m) > Jabodebek (${meshes.lrt_jabodebek.length}m)`,
  )

  assert.equal(classifyVehicle('MRT', 'M1'), 'mrt')
  assert.equal(classifyVehicle('MRT', 'OTHER'), 'mrt')
  assert.equal(classifyVehicle('LRT', 'M1'), 'mrt')
  assert.equal(classifyVehicle('LRT', 'LRTJ'), 'lrt')
  assert.equal(classifyVehicle('LRT', '1'), 'lrt')
  assert.equal(classifyVehicle('LRT', 'BK'), 'lrt_jabodebek')
  assert.equal(classifyVehicle('LRT', 'CB'), 'lrt_jabodebek')
  assert.equal(classifyVehicle('BRT', '1'), 'brt')
  assert.equal(classifyVehicle('Mikrotrans', 'JAK.10'), 'mikrotrans')
  assert.equal(classifyVehicle('Angkutan Umum Integrasi', '1A'), 'bus')

  const balloonSrc = readSource('src/components/balloonPhysics.ts')
  assert.match(balloonSrc, /VEHICLE_ROOF_Z[\s\S]*\blrt\s*:/)
  assert.match(balloonSrc, /VEHICLE_ROOF_Z[\s\S]*\blrt_jabodebek\s*:/)
  assert.match(balloonSrc, /VEHICLE_ROOF_Z[\s\S]*\bmrt\s*:\s*3\.65\b/)

  assert.ok(
    LRT_CAR_PITCH_M > LRT_CAR_LENGTH_M,
    `expected LRT_CAR_PITCH_M (${LRT_CAR_PITCH_M}) > LRT_CAR_LENGTH_M (${LRT_CAR_LENGTH_M})`,
  )
  const carMeshes = getLrtCarMeshes()
  for (const role of ['lrt_car_front', 'lrt_car_mid', 'lrt_car_rear']) {
    const mesh = carMeshes[role]
    assert.ok(mesh, `missing articulated car mesh for ${role}`)
    assert.ok(mesh.width > 0 && mesh.length > 0)
    assert.equal(mesh.vertices.length % 10, 0)
    assert.ok(mesh.indices instanceof Uint16Array)
    assert.equal(mesh.indices.length % 3, 0)
    const vertexCount = mesh.vertices.length / 10
    for (let i = 0; i < mesh.vertices.length; i++) {
      assert.ok(
        Number.isFinite(mesh.vertices[i]),
        `${role} vertex float ${i} is not finite`,
      )
    }
    for (let v = 0; v < vertexCount; v++) {
      const len = Math.hypot(
        mesh.vertices[v * 10 + 3],
        mesh.vertices[v * 10 + 4],
        mesh.vertices[v * 10 + 5],
      )
      assert.ok(
        Math.abs(len - 1) < 1e-3,
        `${role} normal at vertex ${v} is not unit length (${len})`,
      )
    }
    for (let i = 0; i < mesh.indices.length; i++) {
      assert.ok(
        mesh.indices[i] < vertexCount,
        `${role} index ${mesh.indices[i]} out of bounds (${vertexCount})`,
      )
    }
  }

  const layerSrc = readSource('src/components/Bus3DLayer.ts')
  assert.match(layerSrc, /VEHICLE_KINDS[\s\S]*'lrt_jabodebek'/)
  assert.match(layerSrc, /VEHICLE_KINDS[\s\S]*'mrt'/)
  assert.match(layerSrc, /\belevationFactor\?:\s*number\b/)
  assert.match(layerSrc, /\bLRT_VIADUCT_DECK_HEIGHT_M\b/)
  assert.match(layerSrc, /\bVehicleCarPose\b/)
  assert.match(layerSrc, /\bi_carRole\b/)

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  const lrtLayerSrc = readSource('src/components/lrtLayer.ts')
  assert.match(routeMapSrc, /'lrt-viaduct-piers'/)
  assert.match(routeMapSrc, /'lrt-viaduct-deck'/)
  assert.match(routeMapSrc, /'train-trails'/)
  assert.match(routeMapSrc, /'train-trails-glow'/)
  assert.match(routeMapSrc, /\bsuppressMapClickRef\b/)
  assert.match(lrtLayerSrc, /\bexport function sampleArticulatedCars\(/)
  assert.match(
    routeMapSrc,
    /visit\([\s\S]*?,\s*cars,\s*trail,\s*trainElevationFactor,?\s*\)/,
  )
})

test('LRT is merged into RouteMap, /lrt redirects without filter, and LRT popups avoid innerHTML', () => {
  assert.equal(
    fs.existsSync(path.join(ROOT, 'src/components/LrtMap.tsx')),
    false,
    'obsolete LrtMap.tsx should be deleted after merging into RouteMap.tsx',
  )

  const lrtRouteSrc = readSource('src/routes/lrt.tsx')
  assert.match(
    lrtRouteSrc,
    /redirect\(\{\s*to:\s*'\/',\s*replace:\s*true\s*\}\)/,
  )

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /\/lrt\/operators/)
  assert.match(routeMapSrc, /\/lrt\/routes/)
  assert.match(routeMapSrc, /\/lrt\/stops/)
  assert.match(routeMapSrc, /\/lrt\/trains/)
  assert.match(routeMapSrc, /\/mrt\/operators/)
  assert.match(routeMapSrc, /\/mrt\/routes/)
  assert.match(routeMapSrc, /\/mrt\/stops/)
  assert.match(routeMapSrc, /\/mrt\/trains/)
  assert.match(
    routeMapSrc,
    /\{railEnabled && \(\s*<li>\s*Posisi kereta[\s\S]*?estimasi jadwal GTFS yang dikalibrasi dengan PID\s+Kemenhub, bukan GPS langsung di kereta\./,
  )
  assert.match(
    routeMapSrc,
    /selectedVehicle\.mode === 'mrt'[\s\S]*?'\/mrt'[\s\S]*?selectedVehicle\.mode === 'krl' \|\|[\s\S]*?selectedVehicle\.mode === 'whoosh'[\s\S]*?'\/rail'[\s\S]*?'\/lrt'/,
  )
  assert.match(routeMapSrc, /<LrtTrainInfo\b/)
  assert.doesNotMatch(routeMapSrc, /to="\/lrt"/)

  const lrtLayerSrc = readSource('src/components/lrtLayer.ts')
  const lrtInfoSrc = readSource('src/components/LrtTrainInfo.tsx')
  assert.doesNotMatch(lrtLayerSrc, /\binnerHTML\b/)
  assert.match(lrtInfoSrc, /apiPrefix\?:\s*'\/lrt' \| '\/mrt' \| '\/rail'/)
  assert.match(lrtInfoSrc, /\$\{API\}\$\{apiPrefix\}\/trains\//)
  assert.match(lrtInfoSrc, /md:top-\[5\.25rem\]/)
})

test('splitServiceTypes and lrtLayer pure helpers handle mixed services and viaduct geometry', () => {
  assert.deepEqual(splitServiceTypes([]), {
    all: true,
    tjTypes: [],
    lrtOperators: [],
    mrtOperators: [],
    railOperators: [],
    tjEnabled: true,
    lrtEnabled: true,
    mrtEnabled: true,
    railEnabled: true,
    tjAll: true,
    lrtAll: true,
    mrtAll: true,
    railAll: true,
  })
  assert.deepEqual(splitServiceTypes(['BRT', 'LRT Jakarta', 'MRT Jakarta']), {
    all: false,
    tjTypes: ['BRT'],
    lrtOperators: ['LRT Jakarta'],
    mrtOperators: ['MRT Jakarta'],
    railOperators: [],
    tjEnabled: true,
    lrtEnabled: true,
    mrtEnabled: true,
    railEnabled: false,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  })
  assert.deepEqual(splitServiceTypes(['MRT Jakarta']), {
    all: false,
    tjTypes: [],
    lrtOperators: [],
    mrtOperators: ['MRT Jakarta'],
    railOperators: [],
    tjEnabled: false,
    lrtEnabled: false,
    mrtEnabled: true,
    railEnabled: false,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  })
  assert.deepEqual(splitServiceTypes(['LRT Jabodebek']), {
    all: false,
    tjTypes: [],
    lrtOperators: ['LRT Jabodebek'],
    mrtOperators: [],
    railOperators: [],
    tjEnabled: false,
    lrtEnabled: true,
    mrtEnabled: false,
    railEnabled: false,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  })
  assert.deepEqual(splitServiceTypes(['BRT', 'Mikrotrans']), {
    all: false,
    tjTypes: ['BRT', 'Mikrotrans'],
    lrtOperators: [],
    mrtOperators: [],
    railOperators: [],
    tjEnabled: true,
    lrtEnabled: false,
    mrtEnabled: false,
    railEnabled: false,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  })

  const sampleRoute = {
    route_code: 'BK',
    route_name: 'Bekasi Line',
    operator: 'LRT Jabodebek',
    route_color: '006838',
    route_text_color: 'FFFFFF',
    directions: [
      {
        direction: 0,
        trip_id: 't1',
        headsign: 'Jatimulya',
        path: [
          [-6.24588, 106.8873],
          [-6.24688, 106.8903],
          [-6.24788, 106.8933],
        ],
      },
    ],
  }
  const viaduct = buildViaductGeoJSON([sampleRoute])
  assert.equal(viaduct.deck.features.length, 1)
  assert.equal(viaduct.deck.features[0].geometry.type, 'Polygon')
  assert.ok(viaduct.piers.features.length > 0)

  const cars = sampleArticulatedCars([106.8903, -6.24688], 90, null, 6, 1)
  assert.equal(cars.length, 6)
  assert.equal(cars[0].role, 'front')
  assert.equal(cars[5].role, 'rear')
  assert.equal(cars[2].role, 'mid')

  const trail = sampleRearTrail([106.8903, -6.24688], 90, null, 2, 1, 5, 40)
  assert.equal(trail.length, 5)
  assert.ok(trail[4].lng < trail[0].lng)

  const feature = trainFeature({
    train_id: 'BK-1',
    operator: 'LRT Jabodebek',
    route_code: 'BK',
    trip_id: 't1',
    trip_headsign: 'Jatimulya',
    route_color: '006838',
    route_text_color: 'FFFFFF',
    latitude: -6.24688,
    longitude: 106.8903,
    bearing: 90,
    next_stop_name: 'Halim',
    vehicle_status: 'in_transit',
    estimated_time_next_stops: 60,
    position_source: 'schedule+pid',
  })
  assert.equal(feature.properties.kind, 'lrt_jabodebek')
  assert.equal(feature.properties.color, '#006838')

  const stopsFc = lrtStopsToGeoJSON([
    {
      stop_id: 'VEL',
      name: 'Velodrome',
      lat: -6.19213,
      lon: 106.8912,
      type: 'lrt_station',
      operator: 'LRT Jakarta',
      routes: ['LRTJ'],
      has_pid: true,
    },
  ])
  assert.equal(stopsFc.features.length, 1)
  assert.equal(stopsFc.features[0].properties?.stop_id, 'VEL')
})

test('follow camera, drag safety, and dark-mode polish contracts', () => {
  const compassSrc = readSource('src/components/CompassControl.tsx')
  assert.match(compassSrc, /\bonResetNorth\b/)
  assert.match(compassSrc, /data-keep-bus-info/)

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /\bmaxPitch\s*:/)
  assert.match(routeMapSrc, /\bCHASE_PITCH\b/)
  assert.match(routeMapSrc, /\bpointerDownRef\b/)
  assert.match(routeMapSrc, /\blrtHasSnapshotRef\b/)
  assert.match(
    routeMapSrc,
    /const locate = \(\) => \{[\s\S]*?stopFollowVehicle\(\)[\s\S]*?else if \(lastFix\.current\) \{[\s\S]*?stopFollowVehicle\(\)/,
  )

  const lrtInfoSrc = readSource('src/components/LrtTrainInfo.tsx')
  assert.match(lrtInfoSrc, /export type FollowCameraMode\b/)
  assert.match(lrtInfoSrc, /\bminimized\b/)
  assert.match(lrtInfoSrc, /\bdark\s*=\s*false\b/)
  assert.match(lrtInfoSrc, /\bmapDragRef\b/)
  assert.match(lrtInfoSrc, /\bdraggedFromMap\b/)
  assert.match(
    lrtInfoSrc,
    /window\.removeEventListener\('pointercancel', onPointerUp, true\)\s*\}\s*\}, \[\]\)/,
  )
  assert.match(routeMapSrc, /DRAG_CLICK_SUPPRESS_MS = 400/)
})

test('homepage SEO metadata and sitemap reflect merged Transjakarta, MRT, LRT, and train map', () => {
  const def = buildMapSeo()
  assert.match(def.title, /Transjakarta, MRT, LRT & Kereta Api Live/)
  assert.match(def.description, /MRT Jakarta/)
  assert.match(def.description, /LRT Jakarta/)
  assert.match(def.description, /LRT Jabodebek/)
  assert.match(def.description, /KRL Commuter Line/)
  assert.match(def.description, /Whoosh/)

  const filtered = buildMapSeo({ rute: '1,M1,BK' })
  assert.match(filtered.title, /1, M1, BK/)

  const ld = JSON.parse(buildStructuredData())
  assert.equal(ld['@context'], 'https://schema.org')
  assert.ok(Array.isArray(ld['@graph']) && ld['@graph'].length >= 2)
  assert.match(JSON.stringify(ld), /MRT Jakarta/)
  assert.match(JSON.stringify(ld), /LRT Jakarta/)

  const sitemap = readSource('public/sitemap.xml')
  assert.match(sitemap, /https:\/\/tije\.info\//)
  assert.doesNotMatch(sitemap, /https:\/\/tije\.info\/lrt/)

  const apiSrc = readSource('src/api.ts')
  const seoSrc = readSource('src/seo.ts')
  const defaultTjMatch = apiSrc.match(/DEFAULT_TJ_TYPES\s*=\s*(\[[^\]]+\])/)
  assert.ok(defaultTjMatch, 'missing DEFAULT_TJ_TYPES in src/api.ts')
  const expectedTypes = (
    defaultTjMatch[1].match(/'([^']+)'/g)?.map((s) => s.slice(1, -1)) ?? []
  ).join(',')
  assert.ok(
    seoSrc.includes(`DEFAULT_TYPE_PARAM = '${expectedTypes}'`),
    `src/seo.ts DEFAULT_TYPE_PARAM out of sync with src/api.ts (${expectedTypes})`,
  )
})

test('static follow skybox layer contract and map wiring', () => {
  assert.equal(skyboxOpacityForPitch(0), 0)
  assert.equal(skyboxOpacityForPitch(SKYBOX_PITCH_START), 0)
  assert.equal(skyboxOpacityForPitch(SKYBOX_PITCH_FULL), 1)
  assert.equal(skyboxOpacityForPitch(72), 1)
  const midLow = skyboxOpacityForPitch(
    SKYBOX_PITCH_START + (SKYBOX_PITCH_FULL - SKYBOX_PITCH_START) * 0.25,
  )
  const mid = skyboxOpacityForPitch(
    (SKYBOX_PITCH_START + SKYBOX_PITCH_FULL) / 2,
  )
  const midHigh = skyboxOpacityForPitch(
    SKYBOX_PITCH_START + (SKYBOX_PITCH_FULL - SKYBOX_PITCH_START) * 0.75,
  )
  assert.ok(midLow > 0 && midLow < mid && mid < midHigh && midHigh < 1)

  const handle = createSkyboxLayer()
  assert.equal(handle.layer.id, 'follow-skybox')
  assert.equal(handle.layer.type, 'custom')
  assert.equal(handle.layer.renderingMode, '2d')

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /\bcreateSkyboxLayer\(/)
  assert.match(routeMapSrc, /m\.addLayer\(skybox\.layer,\s*firstLayerId\)/)
  assert.match(routeMapSrc, /skyboxPaletteFromMapTime\(/)
  assert.match(routeMapSrc, /skyboxRef\.current\?\.setPalette\(/)
  assert.match(routeMapSrc, /skyboxRef\.current\?\.setEnabled\(followVehicle\)/)

  const daySky = skyboxPaletteFromMapTime(evaluateMapTimePalette(12 * 60))
  assert.equal(daySky.darkness, 0)
  assert.equal(daySky.uiTone, 'light')

  for (const minute of [325, 1085]) {
    const twilightSky = skyboxPaletteFromMapTime(evaluateMapTimePalette(minute))
    assert.ok(
      twilightSky.darkness > 0.5 && twilightSky.darkness < 0.8,
      `expected twilight darkness in (0.5, 0.8) at minute ${minute}, got ${twilightSky.darkness}`,
    )
    assert.ok(
      twilightSky.sunColor[0] > twilightSky.sunColor[2],
      `expected warm sunColor at minute ${minute}, got ${twilightSky.sunColor}`,
    )
  }

  const nightSky = skyboxPaletteFromMapTime(evaluateMapTimePalette(22 * 60))
  assert.equal(nightSky.darkness, 1)
  assert.equal(nightSky.uiTone, 'dark')
  assert.ok(
    relativeLuminance(nightSky.skyColor) < 0.05,
    `expected dark night skyColor luminance < 0.05, got ${nightSky.skyColor}`,
  )
})

/** Creates a minimal fake browser global pair for testing initClarity in Node. */
function createFakeBrowser({
  scripts = [],
  queryMatch = null,
  firstScript = null,
} = {}) {
  const appended = []
  const created = []
  const fakeWindow = {}
  const fakeDocument = {
    scripts,
    querySelector: (selector) =>
      selector.includes('clarity.ms/tag/') ? queryMatch : null,
    createElement: (tag) => {
      const attrs = new Map()
      const el = {
        tagName: tag.toUpperCase(),
        async: false,
        src: '',
        attrs,
        setAttribute: (name, value) => attrs.set(name, value),
        getAttribute: (name) => attrs.get(name) ?? null,
      }
      created.push(el)
      return el
    },
    getElementsByTagName: (tag) => ({
      item: (index) => (tag === 'script' && index === 0 ? firstScript : null),
    }),
    head: {
      appendChild: (el) => {
        appended.push(el)
        scripts.push(el)
        return el
      },
    },
  }
  return { fakeWindow, fakeDocument, appended, created }
}

/** Runs a callback with temporary global window and document values. */
function withFakeGlobals(fakeWindow, fakeDocument, fn) {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  })
  try {
    return fn()
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
    else delete globalThis.window
    if (prevDocument) {
      Object.defineProperty(globalThis, 'document', prevDocument)
    } else {
      delete globalThis.document
    }
  }
}

test('Microsoft Clarity initializes once and stays out of route head scripts', () => {
  assert.equal(initClarity(), false)

  const anchorInserted = []
  const existingNonClarity = {
    src: 'https://example.com/other.js',
    parentNode: {
      insertBefore: (el, ref) => {
        assert.equal(ref, existingNonClarity)
        anchorInserted.push(el)
        firstEnv.fakeDocument.scripts.unshift(el)
        return el
      },
    },
  }
  const firstEnv = createFakeBrowser({
    scripts: [existingNonClarity],
    firstScript: existingNonClarity,
  })
  withFakeGlobals(firstEnv.fakeWindow, firstEnv.fakeDocument, () => {
    assert.equal(initClarity(), true)
    assert.equal(anchorInserted.length, 1)
    assert.equal(firstEnv.appended.length, 0)
    const script = anchorInserted[0]
    assert.equal(script.src, CLARITY_TAG_URL)
    assert.equal(script.async, true)
    assert.equal(script.getAttribute('fetchpriority'), 'low')
    assert.equal(typeof firstEnv.fakeWindow.clarity, 'function')

    firstEnv.fakeWindow.clarity('set', 'route', '1')
    assert.deepEqual(firstEnv.fakeWindow.clarity.q, [['set', 'route', '1']])

    assert.equal(initClarity(), false)
    assert.equal(anchorInserted.length, 1)
    assert.equal(firstEnv.created.length, 1)
  })

  const queryMatchEnv = createFakeBrowser({
    queryMatch: { src: 'https://www.clarity.ms/tag/existing' },
  })
  withFakeGlobals(queryMatchEnv.fakeWindow, queryMatchEnv.fakeDocument, () => {
    assert.equal(initClarity(), false)
    assert.equal(queryMatchEnv.created.length, 0)
  })

  const scriptsMatchEnv = createFakeBrowser({
    scripts: [{ src: 'https://www.clarity.ms/tag/existing' }],
  })
  withFakeGlobals(
    scriptsMatchEnv.fakeWindow,
    scriptsMatchEnv.fakeDocument,
    () => {
      assert.equal(initClarity(), false)
      assert.equal(scriptsMatchEnv.created.length, 0)
    },
  )

  const headFallbackEnv = createFakeBrowser()
  withFakeGlobals(
    headFallbackEnv.fakeWindow,
    headFallbackEnv.fakeDocument,
    () => {
      assert.equal(initClarity(), true)
      assert.equal(headFallbackEnv.appended.length, 1)
      assert.equal(headFallbackEnv.appended[0].src, CLARITY_TAG_URL)
    },
  )

  const rootSrc = readSource('src/routes/__root.tsx')
  assert.doesNotMatch(rootSrc, /clarity\.ms\/tag/)
  assert.match(rootSrc, /import\s+\{\s*initClarity\s*\}\s+from\s+'#\/clarity'/)
  assert.match(
    rootSrc,
    /function RootDocument[\s\S]*?useEffect\(\(\)\s*=>\s*\{[\s\S]*?\binitClarity\(\)/,
  )
})

test('map attribution sits outside sidebar scroll on desktop and adapts cleanly', () => {
  const attrSrc = readSource('src/components/MapAttribution.tsx')
  for (const token of [
    'data-keep-bus-info=""',
    'bottom-0 left-0',
    'hidden md:block',
    'https://maplibre.org/',
    'https://openfreemap.org/',
    'https://www.openmaptiles.org/',
    'https://www.openstreetmap.org/copyright',
    'https://modahub.petakpeta.com/',
    'https://opendatacommons.org/licenses/odbl/1-0/',
  ]) {
    assert.ok(
      attrSrc.includes(token),
      `MapAttribution.tsx missing expected token: ${token}`,
    )
  }
  assert.doesNotMatch(attrSrc, /<button\b/)

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(
    routeMapSrc,
    /\{sidebarHidden && <MapAttribution variant=\{attributionVariant\} \/>\}/,
  )
  assert.match(
    routeMapSrc,
    /className="hidden shrink-0 border-t border-\[var\(--line\)\] bg-\[var\(--surface\)\] px-6 py-2\.5 md:block"[\s\S]*?<AttributionLinks variant=\{attributionVariant\} \/>/,
  )
  assert.match(
    routeMapSrc,
    /<p className="[^"]*md:hidden[^"]*">\s*<AttributionLinks variant=\{attributionVariant\} \/>\s*<\/p>/,
  )
})

test('TransJakarta search sits top-left inline on desktop without colliding with BusInfo', () => {
  const searchSrc = readSource('src/components/MapSearch.tsx')
  for (const token of [
    'role="combobox"',
    'role="listbox"',
    '@container',
    'data-keep-bus-info=""',
    'wide: boolean',
    'onOpen: () => void',
    'pickedRoutes?: Array<SearchRouteItem>',
    'onClearRoutes?: () => void',
    'Tampilkan semua',
    'Hapus filter rute',
    "window.addEventListener('keydown'",
    'e.stopImmediatePropagation()',
    'pt-[5.25rem] @min-[580px]:pt-6',
  ]) {
    assert.ok(
      searchSrc.includes(token),
      `MapSearch.tsx missing expected token: ${token}`,
    )
  }
  assert.doesNotMatch(searchSrc, /transition-\[border-radius/)

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /<MapSearch\b[\s\S]*?wide=\{wide\}/)
  assert.match(routeMapSrc, /<MapSearch\b[\s\S]*?onOpen=\{/)
  assert.match(
    routeMapSrc,
    /<MapSearch\b[\s\S]*?pickedRoutes=\{pickedRouteItems\}/,
  )
  assert.match(
    routeMapSrc,
    /<MapSearch\b[\s\S]*?onClearRoutes=\{handleClearSearchRoutes\}/,
  )
  assert.doesNotMatch(routeMapSrc, /<MapSearch\b[^>]*key=\{stopsVersion\}/)
  assert.match(
    routeMapSrc,
    /aria-label="Cari halte, stasiun, atau rute"[\s\S]*?className=\{`[^`]*md:hidden[^`]*`\}/,
  )
  assert.match(searchSrc, /Stasiun LRT/)
  assert.match(searchSrc, /Stasiun MRT/)
  assert.match(
    searchSrc,
    /route\.mode === 'lrt' \|\|\s*route\.mode === 'mrt' \|\|\s*route\.mode === 'krl' \|\|\s*route\.mode === 'whoosh'\s*\?\s*'kereta'\s*:\s*'bus'/,
  )
  assert.match(searchSrc, /resolveRouteBadgeColors\('CA2047', 'FFFFFF', dark\)/)

  const attrSrc = readSource('src/components/MapAttribution.tsx')
  assert.match(attrSrc, /Data jadwal MRT, LRT &amp; Kereta Api oleh/)

  const busInfoSrc = readSource('src/components/BusInfo.tsx')
  assert.match(busInfoSrc, /md:top-\[5\.25rem\]/)
})

test('mobile compass sits bottom-right above locate button', () => {
  const compassSrc = readSource('src/components/CompassControl.tsx')
  assert.ok(
    compassSrc.includes(
      'bottom-[calc(4rem+env(safe-area-inset-bottom)+4.75rem)] right-3 z-[5]',
    ),
    'CompassControl.tsx should sit above mobile locate button with z-[5]',
  )
  assert.ok(
    compassSrc.includes('md:bottom-[12rem] md:right-6'),
    'CompassControl.tsx should keep desktop positioning',
  )

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.ok(
    routeMapSrc.includes('inset-x-3'),
    'RouteMap.tsx should expand mobile top chip row after moving compass down',
  )
  assert.ok(
    !routeMapSrc.includes('max-w-[calc(100%-4.75rem)]'),
    'RouteMap.tsx still reserves top-right space for the mobile compass',
  )
})

test('TransJakarta Halte toggle button is icon-only with accessible labels', () => {
  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  const match = routeMapSrc.match(
    /<button[^>]*aria-pressed=\{showStops\}[\s\S]*?<\/button>/,
  )
  assert.ok(match, 'missing showStops toggle button in RouteMap.tsx')
  const btn = match[0]
  assert.ok(
    btn.includes('Sembunyikan halte & stasiun') &&
      btn.includes('Tampilkan halte & stasiun'),
    'stop toggle button must expose accessible aria-label for halte and stasiun',
  )
  assert.ok(btn.includes('h-11 w-11'), 'missing mobile circular size h-11 w-11')
  assert.ok(
    btn.includes('md:h-10 md:w-10'),
    'missing desktop circular size md:h-10 md:w-10',
  )
  assert.doesNotMatch(
    btn,
    />\s*Halte\s*</,
    'Halte toggle button should not display visible text label',
  )
  assert.match(routeMapSrc, /justify-between[\s\S]*?align="right"/)
})

test('3D chase view extends building minzoom and tile LOD for distant skyline', () => {
  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  const minZoomMatch = routeMapSrc.match(/const ZOOM_3D_MIN_LAYER = (\d+)/)
  assert.ok(minZoomMatch, 'missing ZOOM_3D_MIN_LAYER in RouteMap.tsx')
  assert.ok(
    Number(minZoomMatch[1]) <= 14,
    `expected ZOOM_3D_MIN_LAYER <= 14 so distant pitched tiles keep buildings, got ${minZoomMatch[1]}`,
  )
  assert.match(
    routeMapSrc,
    /m\.setSourceTileLodParams\(\s*TILE_LOD_MAX_ZOOM_LEVELS,\s*TILE_LOD_COUNT_RATIO,\s*'openmaptiles',?\s*\)/,
  )
})

test('follow bus mode keeps other vehicles clearer than normal selection', () => {
  const layerSrc = readSource('src/components/Bus3DLayer.ts')
  assert.match(layerSrc, /setDimOpacity:\s*\(opacity:\s*number\)\s*=>\s*void/)
  assert.match(
    layerSrc,
    /\bfunction setDimOpacity\(opacity:\s*number\):\s*void/,
  )
  assert.match(layerSrc, /\bsetDimOpacity,/)

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  const readConst = (name) => {
    const match = routeMapSrc.match(new RegExp(`const ${name} = ([\\d.]+)`))
    assert.ok(match, `missing ${name} in RouteMap.tsx`)
    return Number(match[1])
  }
  const dim2D = readConst('DIM_BUS_OPACITY')
  const dim3D = readConst('DIM_BUS_3D_OPACITY')
  const follow2D = readConst('FOLLOW_DIM_BUS_OPACITY')
  const follow3D = readConst('FOLLOW_DIM_BUS_3D_OPACITY')

  assert.ok(
    follow2D > dim2D,
    `expected FOLLOW_DIM_BUS_OPACITY (${follow2D}) > DIM_BUS_OPACITY (${dim2D})`,
  )
  assert.ok(
    follow3D > dim3D,
    `expected FOLLOW_DIM_BUS_3D_OPACITY (${follow3D}) > DIM_BUS_3D_OPACITY (${dim3D})`,
  )
  assert.match(routeMapSrc, /bus3DRef\.current\?\.setDimOpacity\(/)
})

test('3D bus layer supports CS-style occluded X-ray outlines behind buildings', () => {
  const layerSrc = readSource('src/components/Bus3DLayer.ts')
  assert.match(layerSrc, /const XRAY_VERTEX_SHADER =/)
  assert.match(layerSrc, /const XRAY_FRAGMENT_SHADER =/)
  assert.match(layerSrc, /uniform float u_depthBiasMerc;/)
  assert.match(layerSrc, /uniform vec3 u_cameraPos;/)
  assert.match(layerSrc, /occludedOutline\?:\s*boolean/)
  assert.match(layerSrc, /gl\.depthFunc\(gl\.GREATER\)/)
  assert.match(layerSrc, /gl\.enable\(gl\.STENCIL_TEST\)/)
  assert.match(layerSrc, /gl\.stencilOp\(gl\.KEEP,\s*gl\.KEEP,\s*gl\.INCR\)/)
  assert.match(
    layerSrc,
    /function restoreGlState[\s\S]*?gl\.disable\(gl\.STENCIL_TEST\)/,
  )
  assert.match(
    layerSrc,
    /function disposeGlResources[\s\S]*?gl\.deleteProgram\(res\.xrayProgram\)/,
  )

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /occludedOutline:\s*true/)
})

test('map popups snap percentage transforms to crisp pixel coordinates', () => {
  assert.deepEqual(
    parseMapLibrePopupTransform(
      'translate(-50%, -100%) translate(385px, 397px)',
    ),
    { ax: -0.5, ay: -1, px: 385, py: 397 },
  )
  assert.deepEqual(
    parseMapLibrePopupTransform('translate(0px, -100%) translate(48px, 625px)'),
    { ax: 0, ay: -1, px: 48, py: 625 },
  )
  assert.deepEqual(
    parseMapLibrePopupTransform('translate(-50%) translate(120px, 0)'),
    { ax: -0.5, ay: 0, px: 120, py: 0 },
  )
  assert.deepEqual(
    parseMapLibrePopupTransform('translate(-100%, 0) translate(-12.5px, 80px)'),
    { ax: -1, ay: 0, px: -12.5, py: 80 },
  )
  assert.equal(parseMapLibrePopupTransform('translate(282px, 61px)'), null)
  assert.equal(parseMapLibrePopupTransform(''), null)

  assert.equal(Object.is(snapToPixel(-0.2, 1), 0), true)
  assert.equal(snapToPixel(665.9453125, 1), 666)
  assert.equal(snapToPixel(665.9453125, 2), 666)
  assert.equal(snapToPixel(61.3125, 1.25), 61.6)
  assert.equal(Object.is(snapToPixel(-0.1, 1.25), 0), true)

  const bottom = { ax: -0.5, ay: -1, px: 385, py: 397 }
  const size = { width: 206.109375, height: 335.6875 }
  assert.deepEqual(
    computeSnappedPopupPosition(bottom, size, { left: 384, top: 0 }, 1),
    { x: 282, y: 61 },
  )
  assert.deepEqual(
    computeSnappedPopupPosition(bottom, size, { left: 384, top: 0 }, 2),
    { x: 282, y: 61 },
  )
  const fractionalOrigin = computeSnappedPopupPosition(
    bottom,
    size,
    { left: 384.4, top: 0.2 },
    1.25,
  )
  assert.ok(Math.abs(fractionalOrigin.x - 282) < 1e-9)
  assert.ok(Math.abs(fractionalOrigin.y - 61.4) < 1e-9)

  const stylesCss = readSource('src/styles.css')
  assert.match(
    stylesCss,
    /\.maplibregl-map\s+\.maplibregl-popup\s*\{[\s\S]*?will-change:\s*auto;/,
  )
  assert.match(
    stylesCss,
    /button\.stop-route-chip\s*\{[\s\S]*?cursor:\s*pointer;/,
  )

  const lrtLayerSrc = readSource('src/components/lrtLayer.ts')
  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /\battachCrispPopup\(/)
  assert.match(lrtLayerSrc, /chip\.className = 'stop-route-chip'/)
  assert.doesNotMatch(lrtLayerSrc, /\binnerHTML\b/)
})

/** Creates a minimal fake DOM element tree for testing popup builders in Node. */
function createFakeElement(tagName) {
  const attrs = new Map()
  const listeners = new Map()
  return {
    tagName: tagName.toUpperCase(),
    className: '',
    textContent: '',
    title: '',
    type: '',
    style: {},
    children: [],
    setAttribute(name, value) {
      attrs.set(name, String(value))
    },
    getAttribute(name) {
      return attrs.get(name) ?? null
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    click(event = { stopPropagation() {} }) {
      for (const fn of listeners.get('click') ?? []) fn(event)
    },
    append(...nodes) {
      this.children.push(...nodes)
    },
    replaceChildren(...nodes) {
      this.children = [...nodes]
    },
  }
}

/** Collects every textContent value in a fake DOM tree. */
function collectTexts(node) {
  const out = []
  if (node.textContent) out.push(node.textContent)
  for (const child of node.children ?? []) out.push(...collectTexts(child))
  return out
}

/** Flattens a fake DOM tree into an array of nodes. */
function collectNodes(node) {
  const out = [node]
  for (const child of node.children ?? []) out.push(...collectNodes(child))
  return out
}

test('DEFAULT_TYPES, lrtRoutesToGeoJSON, track metrics, and train trails match current contract', () => {
  assert.deepEqual(DEFAULT_TYPES, [...DEFAULT_TJ_TYPES])
  for (const op of [...LRT_OPERATORS, ...MRT_OPERATORS]) {
    assert.equal(
      DEFAULT_TYPES.includes(op),
      false,
      `expected ${op} to be unchecked (absent from DEFAULT_TYPES) by default`,
    )
  }
  assert.deepEqual(splitServiceTypes(DEFAULT_TYPES), {
    all: false,
    tjTypes: [...DEFAULT_TJ_TYPES],
    lrtOperators: [],
    mrtOperators: [],
    railOperators: [],
    tjEnabled: true,
    lrtEnabled: false,
    mrtEnabled: false,
    railEnabled: false,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  })

  const sampleRoutes = [
    {
      route_code: 'BK',
      route_name: 'Lini Bekasi',
      operator: 'LRT Jabodebek',
      route_color: '006838',
      route_text_color: 'FFFFFF',
      directions: [
        {
          direction: 0,
          trip_id: 'bk-t1',
          headsign: 'Jati Mulya',
          path: [
            [-6.24588, 106.8873],
            [-6.24688, 106.8903],
            [-6.24788, 106.8933],
          ],
        },
        {
          direction: 1,
          trip_id: 'bk-short',
          headsign: 'Dukuh Atas',
          path: [[-6.24588, 106.8873]],
        },
      ],
    },
    {
      route_code: 'LRTJ',
      route_name: 'LRT Jakarta',
      operator: 'LRT Jakarta',
      route_color: '#F26324',
      route_text_color: '#FFFFFF',
      directions: [
        {
          direction: 0,
          trip_id: 'lj-t1',
          headsign: 'Manggarai',
          path: [
            [-6.15496, 106.91382],
            [-6.19213, 106.8912],
          ],
        },
      ],
    },
  ]

  const routesFc = lrtRoutesToGeoJSON(sampleRoutes)
  assert.equal(routesFc.features.length, 3)
  assert.equal(routesFc.features[0].geometry.type, 'LineString')
  assert.deepEqual(
    routesFc.features[0].geometry.coordinates[0],
    [106.8873, -6.24588],
  )
  assert.equal(routesFc.features[0].properties?.color, '#006838')
  assert.equal(routesFc.features[0].properties?.mode, 'lrt')
  assert.equal(routesFc.features[2].properties?.color, '#F26324')

  const metrics = buildTrackMetricMap(sampleRoutes)
  assert.ok(metrics.has('BK|bk-t1'))
  assert.ok(metrics.has('BK|h:Jati Mulya'))
  assert.ok(metrics.has('BK|#0'))
  assert.equal(metrics.has('BK|bk-short'), false)

  const movingTrain = {
    train_id: 'BK-1',
    operator: 'LRT Jabodebek',
    route_code: 'BK',
    trip_id: 'bk-t1',
    trip_headsign: 'Jati Mulya',
    route_color: '006838',
    route_text_color: 'FFFFFF',
    latitude: -6.24688,
    longitude: 106.8903,
    bearing: 90,
    next_stop_name: 'Halim',
    vehicle_status: 'in_transit',
    estimated_time_next_stops: 60,
    position_source: 'schedule+pid',
  }
  const stoppedTrain = {
    ...movingTrain,
    train_id: 'BK-2',
    vehicle_status: 'stopped_at',
  }
  assert.equal(resolveTrainTrack(movingTrain, metrics), metrics.get('BK|bk-t1'))
  assert.equal(
    resolveTrainTrack({ ...movingTrain, trip_id: 'unknown' }, metrics),
    metrics.get('BK|h:Jati Mulya'),
  )
  assert.equal(
    resolveTrainTrack(
      { ...movingTrain, trip_id: null, trip_headsign: 'Other' },
      metrics,
    ),
    metrics.get('BK|#0'),
  )
  assert.equal(
    resolveTrainTrack({ ...movingTrain, route_code: 'NOPE' }, metrics),
    null,
  )

  const trails = buildTrailsGeoJSON(
    [
      { feature: trainFeature(movingTrain), train: movingTrain },
      { feature: trainFeature(stoppedTrain), train: stoppedTrain },
    ],
    metrics,
  )
  assert.equal(trails.features.length, 5)
  assert.ok(trails.features.every((f) => f.properties?.no === 'BK-1'))
  assert.equal(trails.features[0].properties?.t, 0)
  assert.equal(trails.features[4].properties?.t, 1)
})

test('MRT elevation profile, viaduct clipping, trainFeature, and stationCard cover both directions', () => {
  // Straight north-south corridor ~3.3 km: Lebak Bulus (0m) -> ASEAN (~1113m) -> Senayan (~2226m) -> Bundaran HI (~3340m).
  const outboundPath = [
    [-6.289, 106.798],
    [-6.279, 106.798],
    [-6.269, 106.798],
    [-6.259, 106.798],
  ]
  const outboundStops = [
    {
      stop_id: 'LBB',
      name: 'Lebak Bulus',
      lat: -6.289,
      lon: 106.798,
      type: 'mrt_station',
      elevation: 'elevated',
    },
    {
      stop_id: 'ASN',
      name: 'ASEAN',
      lat: -6.279,
      lon: 106.798,
      type: 'mrt_station',
      elevation: 'elevated',
    },
    {
      stop_id: 'SNY',
      name: 'Senayan',
      lat: -6.269,
      lon: 106.798,
      type: 'mrt_station',
      elevation: 'underground',
    },
    {
      stop_id: 'BHI',
      name: 'Bundaran HI',
      lat: -6.259,
      lon: 106.798,
      type: 'mrt_station',
      elevation: 'underground',
    },
  ]
  const inboundPath = [...outboundPath].reverse()
  const inboundStops = [...outboundStops].reverse()

  const mrtRoute = {
    route_code: 'M1',
    route_name: 'MRT Jakarta North-South Line',
    operator: 'MRT Jakarta',
    route_color: 'CA2047',
    route_text_color: 'FFFFFF',
    directions: [
      {
        direction: 0,
        trip_id: 'm1-out',
        headsign: 'Bundaran HI',
        path: outboundPath,
        stops: outboundStops,
      },
      {
        direction: 1,
        trip_id: 'm1-in',
        headsign: 'Lebak Bulus',
        path: inboundPath,
        stops: inboundStops,
      },
    ],
  }

  const metrics = buildTrackMetricMap([mrtRoute])
  const outTrack = metrics.get('M1|m1-out')
  const inTrack = metrics.get('M1|m1-in')
  assert.ok(outTrack && inTrack)

  // Outbound: elevated (1) through ASEAN, ramps linearly down over ~300m, underground (0) by Senayan.
  const outTotal = outTrack.cumM[outTrack.cumM.length - 1]
  const outAsean = outTrack.cumM[1]
  const outSenayan = outTrack.cumM[2]
  assert.equal(trackElevationFactor(outTrack, 0), 1)
  assert.equal(trackElevationFactor(outTrack, outAsean), 1)
  const outMidRamp =
    (outTrack.elevationProfile.rampStartM +
      outTrack.elevationProfile.rampEndM) /
    2
  assert.ok(Math.abs(trackElevationFactor(outTrack, outMidRamp) - 0.5) < 1e-6)
  assert.equal(trackElevationFactor(outTrack, outSenayan), 0)
  assert.equal(trackElevationFactor(outTrack, outTotal), 0)

  // Inbound: underground (0) through Senayan, ramps linearly up approaching ASEAN, elevated (1) at ASEAN..Lebak Bulus.
  const inTotal = inTrack.cumM[inTrack.cumM.length - 1]
  const inSenayan = inTrack.cumM[1]
  const inAsean = inTrack.cumM[2]
  assert.equal(trackElevationFactor(inTrack, 0), 0)
  assert.equal(trackElevationFactor(inTrack, inSenayan), 0)
  const inMidRamp =
    (inTrack.elevationProfile.rampStartM + inTrack.elevationProfile.rampEndM) /
    2
  assert.ok(Math.abs(trackElevationFactor(inTrack, inMidRamp) - 0.5) < 1e-6)
  assert.equal(trackElevationFactor(inTrack, inAsean), 1)
  assert.equal(trackElevationFactor(inTrack, inTotal), 1)

  // Elevated-only routes (LRT) always return elevation factor 1.
  assert.equal(trackElevationFactor(null, 500), 1)

  // sampleArticulatedCars populates per-car elevationFactor along mixed corridors.
  const carsElevated = sampleArticulatedCars(
    [106.798, -6.289],
    0,
    outTrack,
    6,
    1,
  )
  assert.equal(carsElevated.length, 6)
  assert.ok(carsElevated.every((c) => c.elevationFactor === 1))
  const carsUnderground = sampleArticulatedCars(
    [106.798, -6.264],
    0,
    outTrack,
    6,
    1,
  )
  assert.ok(carsUnderground.every((c) => c.elevationFactor === 0))

  // buildViaductGeoJSON clips MRT viaduct strictly to the elevated portion (no deck/piers north of portal).
  const viaduct = buildViaductGeoJSON([mrtRoute])
  assert.equal(viaduct.deck.features.length, 1)
  const deckRing = viaduct.deck.features[0].geometry.coordinates[0]
  const maxDeckLat = Math.max(...deckRing.map(([, lat]) => lat))
  assert.ok(
    maxDeckLat < -6.272,
    `expected MRT viaduct clipped south of Senayan (-6.269), got max lat ${maxDeckLat}`,
  )
  for (const pier of viaduct.piers.features) {
    const maxPierLat = Math.max(
      ...pier.geometry.coordinates[0].map(([, lat]) => lat),
    )
    assert.ok(
      maxPierLat < -6.272,
      `expected no MRT viaduct pier in underground segment, got lat ${maxPierLat}`,
    )
  }

  // All-underground route emits zero deck or piers.
  const underViaduct = buildViaductGeoJSON([
    {
      ...mrtRoute,
      directions: [
        {
          direction: 0,
          trip_id: 'u1',
          headsign: 'Bundaran HI',
          path: [
            [-6.269, 106.798],
            [-6.259, 106.798],
          ],
          stops: outboundStops.slice(2),
        },
      ],
    },
  ])
  assert.equal(underViaduct.deck.features.length, 0)
  assert.equal(underViaduct.piers.features.length, 0)

  // trainFeature classifies MRT M1 properly.
  const mrtFeature = trainFeature({
    train_id: 'M1-1',
    operator: 'MRT Jakarta',
    route_code: 'M1',
    trip_id: 'm1-out',
    trip_headsign: 'Bundaran HI',
    route_color: 'CA2047',
    route_text_color: 'FFFFFF',
    latitude: -6.279,
    longitude: 106.798,
    bearing: 0,
    next_stop_name: 'Senayan',
    vehicle_status: 'in_transit',
    estimated_time_next_stops: 90,
    position_source: 'schedule',
    mode: 'mrt',
  })
  assert.equal(mrtFeature.properties.kind, 'mrt')
  assert.equal(mrtFeature.properties.mode, 'mrt')
  assert.equal(mrtFeature.properties.color, '#CA2047')

  // stationCard displays Layang / Bawah Tanah subtitles safely for MRT stations.
  const prevButton = Object.getOwnPropertyDescriptor(
    globalThis,
    'HTMLButtonElement',
  )
  class FakeHTMLButtonElement {}
  const fakeDoc = {
    createElement(tag) {
      const el = createFakeElement(tag)
      if (tag === 'button')
        Object.setPrototypeOf(el, FakeHTMLButtonElement.prototype)
      return el
    },
  }
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeHTMLButtonElement,
    configurable: true,
    writable: true,
  })
  try {
    withFakeGlobals({}, fakeDoc, () => {
      const elevatedCard = stationCard(
        'ASEAN',
        'MRT Jakarta',
        false,
        ['M1'],
        [mrtRoute],
        false,
        undefined,
        'mrt',
        'elevated',
      )
      assert.ok(
        collectTexts(elevatedCard.el).includes(
          'Stasiun MRT · MRT Jakarta · Layang',
        ),
      )
      const undergroundCard = stationCard(
        'Bundaran HI',
        'MRT Jakarta',
        true,
        ['M1'],
        [mrtRoute],
        true,
        undefined,
        'mrt',
        'underground',
      )
      assert.ok(
        collectTexts(undergroundCard.el).includes(
          'Stasiun MRT · MRT Jakarta · Bawah Tanah · PID',
        ),
      )
    })
  } finally {
    if (prevButton) {
      Object.defineProperty(globalThis, 'HTMLButtonElement', prevButton)
    } else {
      delete globalThis.HTMLButtonElement
    }
  }
})

test('renderStationEta, stationCard, and applyLrtLayerPalette stay DOM-safe and toggle state', () => {
  class FakeHTMLButtonElement {}
  const prevButton = Object.getOwnPropertyDescriptor(
    globalThis,
    'HTMLButtonElement',
  )
  const fakeDoc = {
    createElement(tag) {
      const el = createFakeElement(tag)
      if (tag === 'button')
        Object.setPrototypeOf(el, FakeHTMLButtonElement.prototype)
      return el
    },
  }
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeHTMLButtonElement,
    configurable: true,
    writable: true,
  })
  try {
    withFakeGlobals({}, fakeDoc, () => {
      const pickedRoutes = []
      const pickedTrains = []
      const malicious = '<img src=x onerror=alert(1)>'
      const card = stationCard(
        `Velodrome ${malicious}`,
        'LRT Jakarta',
        true,
        ['CB', 'LRTJ', 'BK'],
        [
          {
            route_code: 'LRTJ',
            route_name: 'LRT Jakarta',
            operator: 'LRT Jakarta',
            route_color: 'F26324',
            route_text_color: 'FFFFFF',
            directions: [],
          },
          {
            route_code: 'BK',
            route_name: 'Lini Bekasi',
            operator: 'LRT Jabodebek',
            route_color: '006838',
            route_text_color: 'FFFFFF',
            directions: [],
          },
        ],
        true,
        (code) => pickedRoutes.push(code),
      )

      const cardNodes = collectNodes(card.el)
      const chips = cardNodes.filter((n) => n.className === 'stop-route-chip')
      assert.deepEqual(
        chips.map((c) => c.textContent),
        ['BK', 'CB', 'LRTJ'],
      )
      assert.ok(
        collectTexts(card.el).some((t) => t.includes(malicious)),
        'expected untrusted station name to be preserved as textContent',
      )
      let chipStopped = false
      chips[0].click({
        stopPropagation() {
          chipStopped = true
        },
      })
      assert.equal(chipStopped, true)
      assert.deepEqual(pickedRoutes, ['BK'])

      renderStationEta(
        card.etaBox,
        {
          stop_id: 'ST_VEL',
          name: 'Velodrome',
          operator: 'LRT Jakarta',
          updated_at: '08:03',
          source: 'pid+schedule',
          directions: [
            {
              route_code: 'LRTJ',
              route_color: 'F26324',
              route_text_color: 'FFFFFF',
              headsign: `Manggarai ${malicious}`,
              arrivals: [
                {
                  train_id: 'LRTJ-1',
                  arrival_time: '08:05',
                  eta_seconds: 120,
                  source: 'pid',
                },
                {
                  train_id: null,
                  arrival_time: '08:15',
                  eta_seconds: 720,
                  source: 'schedule',
                },
              ],
            },
          ],
        },
        true,
        (id) => pickedTrains.push(id),
      )

      const etaNodes = collectNodes(card.etaBox)
      const rows = etaNodes.filter((n) => n.className === 'stop-eta-item')
      assert.equal(rows.length, 2)
      assert.equal(rows[0].tagName, 'BUTTON')
      assert.equal(rows[1].tagName, 'DIV')
      assert.ok(
        collectTexts(card.etaBox).some((t) => t.includes(malicious)),
        'expected untrusted headsign to stay inside textContent',
      )
      assert.ok(
        collectTexts(card.etaBox).some((t) =>
          t.includes('PID Kemenhub + jadwal'),
        ),
      )
      let rowStopped = false
      rows[0].click({
        stopPropagation() {
          rowStopped = true
        },
      })
      assert.equal(rowStopped, true)
      assert.deepEqual(pickedTrains, ['LRTJ-1'])

      renderStationEta(
        card.etaBox,
        {
          stop_id: 'ST_VEL',
          name: 'Velodrome',
          operator: 'LRT Jakarta',
          updated_at: '',
          source: 'schedule',
          directions: [],
        },
        false,
        () => {},
      )
      assert.deepEqual(collectTexts(card.etaBox), [
        'Belum ada jadwal kedatangan berikutnya.',
      ])
    })
  } finally {
    if (prevButton) {
      Object.defineProperty(globalThis, 'HTMLButtonElement', prevButton)
    } else {
      delete globalThis.HTMLButtonElement
    }
  }

  const paintCalls = []
  const layoutCalls = []
  const layers = new Set([
    'train-trails',
    'train-trails-glow',
    'trains',
    'train-glow',
    'train-heading',
    'train-badge',
    'lrt-viaduct-piers',
    'lrt-viaduct-deck',
    'lrt-stops',
    'lrt-stop-label',
  ])
  const mockMap = {
    getLayer: (id) => (layers.has(id) ? { id } : undefined),
    setPaintProperty: (id, prop, value) => paintCalls.push([id, prop, value]),
    setLayoutProperty: (id, prop, value) => layoutCalls.push([id, prop, value]),
  }
  applyLrtLayerPalette(mockMap, evaluateMapTimePalette(22 * 60), {
    hasSelection: true,
    selectedTrainId: 'BK-1',
    dimOpacity: 0.3,
  })
  assert.ok(
    paintCalls.some(
      ([id, prop, value]) =>
        id === 'train-trails' &&
        prop === 'line-color' &&
        JSON.stringify(value) === JSON.stringify(['get', 'darkColor']),
    ),
  )
  assert.ok(
    paintCalls.some(
      ([id, prop, value]) =>
        id === 'train-glow' &&
        prop === 'circle-opacity' &&
        JSON.stringify(value).includes('"BK-1"'),
    ),
  )
  assert.ok(
    layoutCalls.some(
      ([id, prop]) => id === 'train-badge' && prop === 'icon-image',
    ),
  )
})

test('master baseline: default unchecked LRT/MRT and MRT-only PID attribution', () => {
  assert.deepEqual(DEFAULT_TYPES, [...DEFAULT_TJ_TYPES])
  assert.ok(!DEFAULT_TYPES.some((t) => LRT_OPERATORS.includes(t)))
  assert.ok(!DEFAULT_TYPES.some((t) => MRT_OPERATORS.includes(t)))

  const def = splitServiceTypes(DEFAULT_TYPES)
  assert.equal(def.tjEnabled, true)
  assert.equal(def.lrtEnabled, false)
  assert.equal(def.mrtEnabled, false)

  const mrtOnly = splitServiceTypes(['MRT Jakarta'])
  assert.equal(mrtOnly.tjEnabled, false)
  assert.equal(mrtOnly.lrtEnabled, false)
  assert.equal(mrtOnly.mrtEnabled, true)
  assert.deepEqual(mrtOnly.mrtOperators, ['MRT Jakarta'])

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(
    routeMapSrc,
    /const railEnabled =\s*serviceFilter\.lrtEnabled \|\|\s*serviceFilter\.mrtEnabled/,
  )
  assert.match(routeMapSrc, /\{railEnabled && \(/)
  assert.match(
    routeMapSrc,
    /const attributionVariant = railEnabled \? 'combined' : 'transjakarta'/,
  )
})

test('Kereta Api (KRL Commuter Line & Whoosh) defaults, dark contrast, 3D meshes, at-grade tracks, and loop resolution', () => {
  assert.deepEqual([...RAIL_OPERATORS], ['KRL Commuter Line', 'Whoosh'])
  assert.ok(!DEFAULT_TYPES.some((t) => RAIL_OPERATORS.includes(t)))

  const def = splitServiceTypes(DEFAULT_TYPES)
  assert.equal(def.railEnabled, false)
  assert.equal(def.railAll, false)
  assert.deepEqual(def.railOperators, [])

  const krlOnly = splitServiceTypes(['KRL Commuter Line'])
  assert.equal(krlOnly.tjEnabled, false)
  assert.equal(krlOnly.lrtEnabled, false)
  assert.equal(krlOnly.mrtEnabled, false)
  assert.equal(krlOnly.railEnabled, true)
  assert.deepEqual(krlOnly.railOperators, ['KRL Commuter Line'])

  const allServices = splitServiceTypes([])
  assert.equal(allServices.railEnabled, true)
  assert.equal(allServices.railAll, true)

  for (const hex of [
    'E3222B',
    '26BAED',
    '00A859',
    '8B4513',
    'FF69B4',
    'C7202B',
  ]) {
    const badge = resolveRouteBadgeColors(hex, 'FFFFFF', true)
    assert.ok(
      contrastRatio(badge.background, badge.color) >= 3.0,
      `expected >= 3.0 badge contrast for rail color ${hex} in dark mode`,
    )
  }

  assert.equal(classifyVehicle('KRL', 'CIK'), 'krl')
  assert.equal(classifyVehicle('Kereta Api', 'BOG'), 'krl')
  assert.equal(classifyVehicle('Whoosh', 'WHOOSH'), 'whoosh')
  assert.equal(classifyVehicle('Kereta Api', 'WHOOSH'), 'whoosh')
  assert.equal(inferRailMode('KRL Commuter Line', 'CIK'), 'krl')
  assert.equal(inferRailMode('Whoosh', 'WHOOSH'), 'whoosh')

  const meshes = getVehicleMeshes()
  for (const kind of ['krl', 'whoosh']) {
    const mesh = meshes[kind]
    assert.ok(mesh, `missing 3D mesh for ${kind}`)
    assert.ok(mesh.width > 0 && mesh.length > 0)
    assert.equal(mesh.vertices.length % 10, 0)
    assert.ok(mesh.indices instanceof Uint16Array)
    assert.equal(mesh.indices.length % 3, 0)
    const vertexCount = mesh.vertices.length / 10
    for (let v = 0; v < vertexCount; v++) {
      const len = Math.hypot(
        mesh.vertices[v * 10 + 3],
        mesh.vertices[v * 10 + 4],
        mesh.vertices[v * 10 + 5],
      )
      assert.ok(Math.abs(len - 1) < 1e-3)
    }
  }
  assert.ok(meshes.whoosh.width > meshes.krl.width)

  const balloonSrc = readSource('src/components/balloonPhysics.ts')
  assert.match(balloonSrc, /VEHICLE_ROOF_Z[\s\S]*\bkrl\s*:\s*3\.85\b/)
  assert.match(balloonSrc, /VEHICLE_ROOF_Z[\s\S]*\bwhoosh\s*:\s*4\.05\b/)

  const cikRoute = {
    route_code: 'CIK',
    route_name: 'Commuter Line Cikarang',
    operator: 'KRL Commuter Line',
    route_color: '26BAED',
    route_text_color: 'FFFFFF',
    directions: [
      {
        direction: 'outbound',
        trip_id: 'CIK_MRI',
        headsign: 'Cikarang',
        path: [
          [-6.132702, 106.828488],
          [-6.210155, 106.849944],
          [-6.255314, 107.145073],
        ],
      },
      {
        direction: 'branch',
        trip_id: 'CIK_PSE',
        headsign: 'Kampung Bandan',
        path: [
          [-6.255314, 107.145073],
          [-6.174423, 106.844574],
          [-6.132702, 106.828488],
        ],
      },
    ],
  }
  const whooshRoute = {
    route_code: 'WHOOSH',
    route_name: 'Halim - Tegalluar',
    operator: 'Whoosh',
    route_color: 'C7202B',
    route_text_color: 'FFFFFF',
    directions: [
      {
        direction: 'outbound',
        trip_id: 'W_1',
        headsign: 'Tegalluar Summarecon',
        path: [
          [-6.2456, 106.8845],
          [-6.9638, 107.7147],
        ],
      },
    ],
  }
  const lrtRoute = {
    route_code: 'LRTJ',
    route_name: 'Kelapa Gading - Manggarai',
    operator: 'LRT Jakarta',
    route_color: 'F26324',
    route_text_color: 'FFFFFF',
    directions: [
      {
        direction: 'outbound',
        trip_id: 'LJ_1',
        headsign: 'Manggarai',
        path: [
          [-6.15496, 106.91382],
          [-6.19213, 106.8912],
          [-6.20865, 106.84569],
        ],
      },
    ],
  }

  // At-grade KRL and Whoosh return elevation factor 0 and emit zero viaduct decks or piers.
  const metrics = buildTrackMetricMap([cikRoute, whooshRoute, lrtRoute])
  assert.equal(trackElevationFactor(metrics.get('CIK|#0'), 500), 0)
  assert.equal(trackElevationFactor(metrics.get('WHOOSH|#0'), 500), 0)
  assert.equal(trackElevationFactor(metrics.get('LRTJ|#0'), 500), 1)

  const railViaduct = buildViaductGeoJSON([cikRoute, whooshRoute])
  assert.equal(railViaduct.deck.features.length, 0)
  assert.equal(railViaduct.piers.features.length, 0)
  const mixedViaduct = buildViaductGeoJSON([cikRoute, whooshRoute, lrtRoute])
  assert.equal(mixedViaduct.deck.features.length, 1)
  assert.equal(mixedViaduct.deck.features[0].properties.code, 'LRTJ')

  // Loop-line track lookup snaps a Pasar Senen train to the Pasar Senen branch rather than Manggarai.
  const pseTrain = {
    train_id: 'CIK-UNKNOWN',
    operator: 'KRL Commuter Line',
    route_code: 'CIK',
    trip_id: 'OTHER_TRIP',
    trip_headsign: 'Kampung Bandan',
    route_color: '26BAED',
    route_text_color: 'FFFFFF',
    latitude: -6.174423,
    longitude: 106.844574,
    bearing: 320,
    next_stop_name: 'Kemayoran',
    vehicle_status: 'in_transit',
    estimated_time_next_stops: 120,
    position_source: 'schedule+pid',
  }
  const snappedTrack = resolveTrainTrack(pseTrain, metrics)
  assert.equal(snappedTrack, metrics.get('CIK|#1'))

  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /\/rail\/operators/)
  assert.match(routeMapSrc, /\/rail\/routes/)
  assert.match(routeMapSrc, /\/rail\/stops/)
  assert.match(routeMapSrc, /\/rail\/trains/)
  assert.match(routeMapSrc, /Kereta Api/)
  assert.match(
    routeMapSrc,
    /stationMode === 'krl' \|\| stationMode === 'whoosh'/,
  )
  // Clicking any 2D train marker must preserve krl/whoosh mode rather than collapsing to lrt.
  assert.doesNotMatch(routeMapSrc, /mode:\s*p\.mode === 'mrt' \? 'mrt' : 'lrt'/)
  assert.match(routeMapSrc, /rawMode === 'whoosh'/)

  const infoSrc = readSource('src/components/LrtTrainInfo.tsx')
  assert.match(infoSrc, /apiPrefix\?: '\/lrt' \| '\/mrt' \| '\/rail'/)

  const searchSrc = readSource('src/components/MapSearch.tsx')
  assert.match(searchSrc, /train_station/)
  assert.match(searchSrc, /Stasiun Whoosh/)
  assert.match(searchSrc, /Stasiun KRL/)

  const attrSrc = readSource('src/components/MapAttribution.tsx')
  assert.match(attrSrc, /MRT, LRT &amp; Kereta Api/)

  const seoSrc = readSource('src/seo.ts')
  assert.match(seoSrc, /KRL Commuter Line/)
  assert.match(seoSrc, /Whoosh/)
})
