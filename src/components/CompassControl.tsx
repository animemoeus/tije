import { memo, useEffect, useState } from 'react'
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
 * Floating compass button that shows the current map bearing and 3D pitch tilt,
 * and resets bearing to North on click. Isolated from RouteMap so camera
 * updates only re-render this control.
 */
export const CompassControl = memo(function CompassControl({
  mapRef,
  ready,
  onResetNorth,
}: {
  mapRef: RefObject<MlMap | null>
  ready: boolean
  onResetNorth?: () => boolean | void
}) {
  const [bearing, setBearing] = useState(0)
  const [pitch, setPitch] = useState(0)

  useEffect(() => {
    const m = mapRef.current
    if (!m || !ready) return
    /** Reads the current map bearing and pitch into local state. */
    const sync = () => {
      const nextBearing = m.getBearing()
      const nextPitch = m.getPitch()
      setBearing((prev) =>
        Math.abs(prev - nextBearing) < 0.05 ? prev : nextBearing,
      )
      setPitch((prev) => (Math.abs(prev - nextPitch) < 0.05 ? prev : nextPitch))
    }
    sync()
    // Zoom updates pitch through setTransformCameraUpdate without always firing pitch events.
    m.on('rotate', sync)
    m.on('rotateend', sync)
    m.on('zoom', sync)
    m.on('zoomend', sync)
    m.on('pitch', sync)
    m.on('pitchend', sync)
    return () => {
      m.off('rotate', sync)
      m.off('rotateend', sync)
      m.off('zoom', sync)
      m.off('zoomend', sync)
      m.off('pitch', sync)
      m.off('pitchend', sync)
    }
  }, [mapRef, ready])

  /** Rotates the map back to North, skipping animation for reduced motion. */
  const resetNorth = () => {
    if (onResetNorth?.() === true) return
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
      data-keep-bus-info=""
      className={`fade-in absolute bottom-[calc(4rem+env(safe-area-inset-bottom)+4.75rem)] right-3 z-[5] flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow)] transition-[scale,background-color,box-shadow] duration-150 hover:bg-[var(--field)] active:scale-95 md:bottom-[12rem] md:right-6 ${
        deg !== 0 ? 'ring-2 ring-[var(--accent)]' : ''
      } ${FOCUS_RING}`}
    >
      {/* No transform transition so crossing 180/-180 never spins backward. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="h-6 w-6"
        style={{
          transform:
            pitch > 0
              ? `perspective(80px) rotateX(${Math.min(pitch * 0.75, 60)}deg) rotate(${-bearing}deg)`
              : `rotate(${-bearing}deg)`,
        }}
      >
        <path d="M12 2.5 15.5 12h-7Z" fill="var(--festive-red, #d93025)" />
        <path d="M12 21.5 8.5 12h7Z" fill="currentColor" opacity="0.55" />
        <circle cx="12" cy="12" r="1.5" fill="var(--surface)" />
      </svg>
    </button>
  )
})
