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

const { splitServiceTypes } = await import('../src/api.ts')
const {
  buildViaductGeoJSON,
  lrtStopsToGeoJSON,
  sampleArticulatedCars,
  sampleRearTrail,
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

  for (const hex of ['006838', '21409A', 'F26324']) {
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

test('3D vehicle meshes, classification, and balloon anchors cover lrt', () => {
  const meshes = getVehicleMeshes()
  for (const kind of ['brt', 'bus', 'mikrotrans', 'lrt', 'lrt_jabodebek']) {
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
  assert.match(routeMapSrc, /visit\([\s\S]*?,\s*cars,\s*trail,?\s*\)/)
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
  assert.match(routeMapSrc, /<LrtTrainInfo\b/)
  assert.doesNotMatch(routeMapSrc, /to="\/lrt"/)

  const lrtLayerSrc = readSource('src/components/lrtLayer.ts')
  const lrtInfoSrc = readSource('src/components/LrtTrainInfo.tsx')
  assert.doesNotMatch(lrtLayerSrc, /\binnerHTML\b/)
  assert.match(lrtInfoSrc, /\/lrt\/trains\//)
  assert.match(lrtInfoSrc, /md:top-\[5\.25rem\]/)
})

test('splitServiceTypes and lrtLayer pure helpers handle mixed services and viaduct geometry', () => {
  assert.deepEqual(splitServiceTypes([]), {
    all: true,
    tjTypes: [],
    lrtOperators: [],
    tjEnabled: true,
    lrtEnabled: true,
    tjAll: true,
    lrtAll: true,
  })
  assert.deepEqual(splitServiceTypes(['BRT', 'LRT Jakarta']), {
    all: false,
    tjTypes: ['BRT'],
    lrtOperators: ['LRT Jakarta'],
    tjEnabled: true,
    lrtEnabled: true,
    tjAll: false,
    lrtAll: false,
  })
  assert.deepEqual(splitServiceTypes(['LRT Jabodebek']), {
    all: false,
    tjTypes: [],
    lrtOperators: ['LRT Jabodebek'],
    tjEnabled: false,
    lrtEnabled: true,
    tjAll: false,
    lrtAll: false,
  })
  assert.deepEqual(splitServiceTypes(['BRT', 'Mikrotrans']), {
    all: false,
    tjTypes: ['BRT', 'Mikrotrans'],
    lrtOperators: [],
    tjEnabled: true,
    lrtEnabled: false,
    tjAll: false,
    lrtAll: false,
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

test('homepage SEO metadata and sitemap reflect merged Transjakarta and LRT map', () => {
  const def = buildMapSeo()
  assert.match(def.title, /Transjakarta & LRT Live/)
  assert.match(def.description, /LRT Jakarta/)
  assert.match(def.description, /LRT Jabodebek/)

  const filtered = buildMapSeo({ rute: '1,BK' })
  assert.match(filtered.title, /1, BK/)

  const ld = JSON.parse(buildStructuredData())
  assert.equal(ld['@context'], 'https://schema.org')
  assert.ok(Array.isArray(ld['@graph']) && ld['@graph'].length >= 2)
  assert.match(JSON.stringify(ld), /LRT Jakarta/)

  const sitemap = readSource('public/sitemap.xml')
  assert.match(sitemap, /https:\/\/tije\.info\//)
  assert.doesNotMatch(sitemap, /https:\/\/tije\.info\/lrt/)

  const apiSrc = readSource('src/api.ts')
  const seoSrc = readSource('src/seo.ts')
  const defaultTjMatch = apiSrc.match(/DEFAULT_TJ_TYPES\s*=\s*(\[[^\]]+\])/)
  const defaultOpsMatch = apiSrc.match(/LRT_OPERATORS\s*=\s*(\[[^\]]+\])/)
  assert.ok(defaultTjMatch, 'missing DEFAULT_TJ_TYPES in src/api.ts')
  assert.ok(defaultOpsMatch, 'missing LRT_OPERATORS in src/api.ts')
  const expectedTypes = [
    ...(defaultTjMatch[1].match(/'([^']+)'/g)?.map((s) => s.slice(1, -1)) ??
      []),
    ...(defaultOpsMatch[1].match(/'([^']+)'/g)?.map((s) => s.slice(1, -1)) ??
      []),
  ].join(',')
  assert.ok(
    seoSrc.includes(`DEFAULT_TYPE_PARAM =\n  '${expectedTypes}'`) ||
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
  assert.match(searchSrc, /route\.mode === 'lrt' \? 'kereta' : 'bus'/)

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
