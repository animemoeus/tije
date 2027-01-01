import type { Map as MlMap, Popup } from 'maplibre-gl'

export type PopupAnchorTransform = {
  ax: number
  ay: number
  px: number
  py: number
}

const POPUP_TRANSFORM_RE =
  /^translate\(\s*([+-]?\d*\.?\d+)(%|px)?(?:\s*,\s*([+-]?\d*\.?\d+)(%|px)?)?\s*\)\s+translate\(\s*([+-]?\d*\.?\d+)(px)?(?:\s*,\s*([+-]?\d*\.?\d+)(px)?)?\s*\)$/

/** Normalizes signed zero values to positive zero for clean CSS transforms. */
function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

/** Parses one anchor offset component in percent or zero-length syntax. */
function parseAnchorOffset(raw: string | undefined, unit: string | undefined) {
  if (raw === undefined) return 0
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  if (unit === '%') return normalizeZero(n / 100)
  if (n === 0) return 0
  return null
}

/** Parses one pixel translation component from a MapLibre transform string. */
function parsePixelOffset(raw: string | undefined, unit: string | undefined) {
  if (raw === undefined) return 0
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  if (unit === 'px' || n === 0) return normalizeZero(n)
  return null
}

/**
 * Parses MapLibre's two-translate popup transform into anchor ratios and pixel
 * coordinates. Returns null when the transform is not in that shape.
 */
export function parseMapLibrePopupTransform(
  transform: string,
): PopupAnchorTransform | null {
  const match = transform.trim().match(POPUP_TRANSFORM_RE)
  if (!match) return null
  const ax = parseAnchorOffset(match[1], match[2])
  const ay = parseAnchorOffset(match[3], match[4])
  const px = parsePixelOffset(match[5], match[6])
  const py = parsePixelOffset(match[7], match[8])
  if (ax === null || ay === null || px === null || py === null) return null
  return { ax, ay, px, py }
}

/**
 * Rounds a coordinate to whole CSS pixels for integer DPRs, or to the device
 * pixel grid for fractional DPRs so composited text avoids bilinear blurring.
 */
export function snapToPixel(value: number, dpr = 1): number {
  if (!Number.isFinite(dpr) || dpr <= 0 || Number.isInteger(dpr)) {
    return normalizeZero(Math.round(value))
  }
  return normalizeZero(Math.round(value * dpr) / dpr)
}

/**
 * Converts a MapLibre anchor transform and rendered popup dimensions into a
 * single pixel-snapped translate position relative to the map container.
 */
export function computeSnappedPopupPosition(
  anchor: PopupAnchorTransform,
  size: { width: number; height: number },
  mapOrigin: { left: number; top: number } = { left: 0, top: 0 },
  dpr = 1,
): { x: number; y: number } {
  const rawX = mapOrigin.left + anchor.px + anchor.ax * size.width
  const rawY = mapOrigin.top + anchor.py + anchor.ay * size.height
  return {
    x: normalizeZero(snapToPixel(rawX, dpr) - mapOrigin.left),
    y: normalizeZero(snapToPixel(rawY, dpr) - mapOrigin.top),
  }
}

/**
 * Rewrites MapLibre's percentage popup transform to a pixel-snapped translate
 * after map updates and popup resizes so text and borders stay crisp.
 */
export function attachCrispPopup(map: MlMap, popup: Popup): Popup {
  const el = popup.getElement()

  let lastAnchor: PopupAnchorTransform | null = null

  /** Replaces the current popup transform using the latest anchor and box size. */
  const snap = () => {
    if (!el.isConnected) return
    const parsed = parseMapLibrePopupTransform(el.style.transform)
    if (parsed) lastAnchor = parsed
    if (!lastAnchor) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    const mapRect = map.getContainer().getBoundingClientRect()
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const { x, y } = computeSnappedPopupPosition(lastAnchor, rect, mapRect, dpr)
    el.style.transform = `translate(${x}px, ${y}px)`
  }

  snap()

  const events = ['move', 'idle', 'terrain', 'projectiontransition'] as const
  for (const event of events) {
    map.on(event, snap)
  }

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(snap) : null
  resizeObserver?.observe(el)

  popup.on('close', () => {
    for (const event of events) {
      map.off(event, snap)
    }
    resizeObserver?.disconnect()
  })

  return popup
}
