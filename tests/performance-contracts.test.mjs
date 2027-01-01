import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
})

const { BalloonPhysicsWorld } =
  await import('../src/components/balloonPhysics.ts')

/** Reads a workspace source file as UTF-8 text. */
function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8')
}

test('Bus3DLayer and SkyboxLayer defer WebGL shader init until needed', () => {
  const bus3dSrc = readSource('src/components/Bus3DLayer.ts')
  const busOnAdd = bus3dSrc.slice(
    bus3dSrc.indexOf('onAdd(addedMap:'),
    bus3dSrc.indexOf('onRemove('),
  )
  assert.doesNotMatch(busOnAdd, /\binitGlResources\(/)
  assert.match(
    bus3dSrc,
    /fadeOpacity <= 0\.001[\s\S]*if \(!resources && !initFailed\)/,
  )
  assert.match(bus3dSrc, /frameVehicleCount > 0 && !isHidden/)
  assert.match(bus3dSrc, /gl\.bufferSubData\(/)
  assert.match(bus3dSrc, /MAX_BALLOON_TEXTURES/)

  const skyboxSrc = readSource('src/components/SkyboxLayer.ts')
  const skyOnAdd = skyboxSrc.slice(
    skyboxSrc.indexOf('onAdd(addedMap:'),
    skyboxSrc.indexOf('onRemove('),
  )
  assert.doesNotMatch(skyOnAdd, /\binitResources\(/)
  assert.match(
    skyboxSrc,
    /if \(alpha <= 0\.001 \|\| initFailed\) return[\s\S]*if \(!initResources\(gl\)/,
  )
})

test('RouteMap lazy-loads optional modules and isolates active glide loops', () => {
  const routeMapSrc = readSource('src/components/RouteMap.tsx')
  assert.match(routeMapSrc, /import\('disqus-react'\)/)
  assert.match(routeMapSrc, /import\('\.\/ChristmasSnow'\)/)
  assert.match(routeMapSrc, /import\('\.\/SkyboxLayer'\)/)
  assert.match(routeMapSrc, /activeBusGlidesRef/)
  assert.match(routeMapSrc, /activeTrainGlidesRef/)
  assert.match(routeMapSrc, /deferred3DBusesRef/)
  assert.match(routeMapSrc, /geoDirtyBusesRef/)
  assert.match(routeMapSrc, /routeIndexRef/)
  assert.match(routeMapSrc, /document\.hidden/)
  assert.match(routeMapSrc, /if \(busFeatures\.current\.size\)/)
  assert.match(routeMapSrc, /import\('maplibre-gl'\)\.then\(/)
})

test('React UI components memoize hot paths and isolate 1s age timers', () => {
  const indexSrc = readSource('src/routes/index.tsx')
  assert.match(indexSrc, /\buseMemo\(/)
  assert.match(indexSrc, /\buseCallback\(/)

  const searchSrc = readSource('src/components/MapSearch.tsx')
  assert.match(searchSrc, /new Intl\.Collator\(/)
  assert.match(searchSrc, /if \(!open\) return/)
  assert.match(searchSrc, /\bmemo\(function MapSearch/)

  for (const file of [
    'src/components/BusInfo.tsx',
    'src/components/LrtTrainInfo.tsx',
  ]) {
    const src = readSource(file)
    assert.match(src, /function RelativeAge/)
    assert.match(src, /\bmemo\(/)
  }

  const mapTimeSrc = readSource('src/mapTime.ts')
  assert.match(mapTimeSrc, /WeakMap<MlMap, Map<string, string>>/)

  const lrtLayerSrc = readSource('src/components/lrtLayer.ts')
  assert.match(lrtLayerSrc, /WeakMap<MlMap, Map<string, string>>/)
})

test('BalloonPhysicsWorld supports scratch pose reuse, bodyCount collisions, and prune throttling', () => {
  const world = new BalloonPhysicsWorld()
  const scratch = { ox: 0, oy: 0, oz: 0, tilt: 0, squash: 0, roofZ: 0 }
  const p1 = world.stepVehicle('B1', 106.82, -6.18, 'brt', 1000, false, scratch)
  const p2 = world.getPose('B1', 'brt', scratch)
  assert.equal(p1, scratch)
  assert.equal(p2, scratch)
  assert.ok(Number.isFinite(p1.oz))

  world.stepVehicle('B2', 106.82001, -6.18, 'brt', 1000, false)
  const bodies = [
    { id: 'B1', anchorX: 10, anchorY: 20, roofZ: 3.2 },
    { id: 'B2', anchorX: 10.5, anchorY: 20, roofZ: 3.2 },
    { id: 'B3', anchorX: 99, anchorY: 99, roofZ: 3.2 },
  ]
  world.resolveCollisions(bodies, 2, false, 2)
  assert.equal(world.getPose('B3', 'brt'), null)

  // First prune establishes lastPruneMs; a call within PRUNE_INTERVAL_MS is skipped.
  world.prune(1000, 100)
  world.prune(1500, 100)
  assert.ok(world.getPose('B1', 'brt'))
  world.prune(15_000, 1000)
  assert.equal(world.getPose('B1', 'brt'), null)
  world.clear()
})
