import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import type { Map as MlMap } from 'maplibre-gl'

const FOCUS_RING =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

/**
 * Converts a MapLibre bearing into an integer degree from 0 to 359, avoiding
 * negative zero and 360.
 */
function normalizeBearing(deg: number): number {
  const n = Math.round(((deg % 360) + 360) % 360) % 360
  return n === 0 ? 0 : n
}

/**
 * Floating compass button that shows the current map orientation and resets
 * bearing to North on click. Isolated from RouteMap so MapLibre rotate events
 * only re-render this control.
 */
export function CompassControl({
  mapRef,
  ready,
}: {
  mapRef: RefObject<MlMap | null>
  ready: boolean
}) {
  const [bearing, setBearing] = useState(0)

  useEffect(() => {
    const m = mapRef.current
    if (!m || !ready) return
    /** Reads the current map bearing into local state. */
    const sync = () => setBearing(m.getBearing())
    sync()
    m.on('rotate', sync)
    m.on('rotateend', sync)
    return () => {
      m.off('rotate', sync)
      m.off('rotateend', sync)
    }
  }, [mapRef, ready])

  /** Rotates the map back to North, skipping animation for reduced motion. */
  const resetNorth = () => {
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : 350
    mapRef.current?.rotateTo(0, { duration })
  }

  const deg = normalizeBearing(bearing)

  return (
    <button
      type="button"
      onClick={resetNorth}
      aria-label={
        deg === 0
          ? 'Arah peta menghadap Utara'
          : `Reset arah peta ke Utara (${deg}°)`
      }
      title="Reset arah ke Utara"
      className={`fade-in absolute right-3 top-[calc(env(safe-area-inset-top)+4.5rem)] z-10 flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow)] transition-[scale,background-color,box-shadow] duration-150 hover:bg-[var(--field)] active:scale-95 md:bottom-[12rem] md:right-6 md:top-auto md:z-[5] ${
        deg !== 0 ? 'ring-2 ring-[var(--accent)]' : ''
      } ${FOCUS_RING}`}
    >
      {/* No transform transition so crossing 180/-180 never spins backward. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="h-6 w-6"
        style={{ transform: `rotate(${-bearing}deg)` }}
      >
        <path d="M12 2.5 15.5 12h-7Z" fill="var(--festive-red, #d93025)" />
        <path d="M12 21.5 8.5 12h7Z" fill="currentColor" opacity="0.55" />
        <circle cx="12" cy="12" r="1.5" fill="var(--surface)" />
      </svg>
    </button>
  )
}
