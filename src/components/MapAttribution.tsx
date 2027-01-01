import { memo } from 'react'

export type MapAttributionVariant = 'transjakarta' | 'lrt' | 'combined'

const LINK_STYLES =
  '[&_a]:text-[var(--ink-soft)] [&_a:hover]:text-[var(--ink)] [&_a:focus-visible]:text-[var(--ink)]'

/**
 * Renders the full map and data attribution links for Transjakarta or LRT views.
 */
export const AttributionLinks = memo(function AttributionLinks({
  variant,
}: {
  variant: MapAttributionVariant
}) {
  if (variant === 'lrt' || variant === 'combined') {
    return (
      <>
        Data jadwal MRT, LRT &amp; Kereta Api oleh{' '}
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
      </>
    )
  }

  return (
    <>
      <a target="_blank" rel="noopener noreferrer" href="https://maplibre.org/">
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
      · Data dari{' '}
      <a
        target="_blank"
        rel="noopener noreferrer"
        href="https://www.openstreetmap.org/copyright"
      >
        OpenStreetMap
      </a>
    </>
  )
})

/**
 * Edge-flush bottom-left attribution strip shown on desktop only when the
 * sidebar is collapsed or hidden in fullscreen mode.
 */
export const MapAttribution = memo(function MapAttribution({
  variant,
}: {
  variant: MapAttributionVariant
}) {
  return (
    <div
      data-keep-bus-info=""
      className="pointer-events-none absolute bottom-0 left-0 right-[9.25rem] z-[5] hidden md:block"
    >
      <p
        aria-label="Atribusi peta dan data"
        className={`pointer-events-auto m-0 inline-block max-w-full rounded-tr-md bg-[var(--surface)]/80 px-2.5 py-1 text-[10px] leading-tight text-[var(--ink-soft)] backdrop-blur-sm ${LINK_STYLES}`}
      >
        <AttributionLinks variant={variant} />
      </p>
    </div>
  )
})
