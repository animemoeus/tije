import { memo, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { API } from '#/api'
import { resolveRouteBadgeColors } from '#/mapTime'

// A `bus` event from GET /buses/{bus_body_no}, only the fields shown here.
// The API also sends speed, timestamp and estimated_time_next_stops, but
// they are often 0.
type BusDetail = {
  bus_body_no: string
  route_code: string | null
  route_name: string | null
  trip_headsign: string | null
  route_color: string | null
  route_text_color: string | null
  type: string | null
  prev_stop_name: string | null
  next_stop_name: string | null
  estimated_distance_next_stops: number | null
}

/** Metres as "845 m", or "1,2 km" from 1 km up. */
function formatDistance(m: number) {
  return m < 1000
    ? `${Math.round(m)} m`
    : `${(m / 1000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} km`
}

/** Seconds since the last update, in words. */
function formatAge(s: number) {
  if (s < 5) return 'baru saja'
  if (s < 60) return `${Math.round(s)} detik lalu`
  return `${Math.round(s / 60)} menit lalu`
}

/** Displays elapsed time since seenAt and ticks every second without re-rendering parent cards. */
function RelativeAge({ seenAt }: { seenAt: number }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [seenAt])

  return <>{formatAge(Math.max(0, now - seenAt) / 1000)}</>
}

/** Camera orientation mode active while following a bus. */
export type FollowCameraMode = 'free' | 'chase'

/**
 * Card with the latest details of one bus, kept current by the API's event
 * stream while it stays open. On mobile it can minimize to a compact follow
 * bar without unmounting the stream.
 */
export const BusInfo = memo(function BusInfo({
  busNo,
  dark = false,
  onClose,
  following = false,
  onToggleFollow,
  cameraMode = 'chase',
  onToggleChase,
  minimized = false,
  hidden = false,
  onMinimize,
  onExpand,
}: {
  busNo: string
  dark?: boolean
  onClose: () => void
  following?: boolean
  onToggleFollow?: () => void
  cameraMode?: FollowCameraMode
  onToggleChase?: () => void
  minimized?: boolean
  hidden?: boolean
  onMinimize?: () => void
  onExpand?: () => void
}) {
  const titleId = useId()
  const [bus, setBus] = useState<BusDetail | null>(null)
  const [status, setStatus] = useState<'loading' | 'done' | 'gone' | 'error'>(
    'loading',
  )
  const [attempt, setAttempt] = useState(0)
  // Date.now() of the last `bus` event, passed to the self-ticking age label.
  const [seenAt, setSeenAt] = useState(0)

  useEffect(() => {
    setBus(null)
    setStatus('loading')
    // A `bus` event comes right away and again each time the bus changes.
    const es = new EventSource(`${API}/buses/${encodeURIComponent(busNo)}`)
    es.addEventListener('bus', (e) => {
      setBus(JSON.parse(e.data) as BusDetail)
      setSeenAt(Date.now())
      setStatus('done')
    })
    // The stream ends after `gone`; close it so EventSource doesn't reconnect.
    es.addEventListener('gone', () => {
      setStatus('gone')
      es.close()
    })
    // While CONNECTING, EventSource is retrying by itself.
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) setStatus('error')
    }
    return () => es.close()
  }, [busNo, attempt])

  const card = useRef<HTMLElement>(null)

  useEffect(() => {
    /** Closes or minimizes the card on Escape, keeping active follow mode intact. */
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (following && onMinimize) {
        if (!minimized) onMinimize()
        return
      }
      onClose()
    }
    // Clicks outside the card close or minimize it. The map is left out: a
    // drag there still ends in a click, so RouteMap handles map clicks
    // through maplibre, which tells a click from a drag.
    const onClick = (e: MouseEvent) => {
      if (minimized && following) return
      const t = e.target as Element
      if (
        !card.current?.contains(t) &&
        !t.closest('.maplibregl-map') &&
        !t.closest('[data-keep-bus-info]')
      ) {
        if (following && onMinimize) onMinimize()
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('click', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('click', onClick)
    }
  }, [onClose, onMinimize, following, minimized])

  const focus =
    'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'
  const badgeStyle = resolveRouteBadgeColors(
    bus?.route_color,
    bus?.route_text_color,
    dark,
    '5f6368',
  )
  const color = badgeStyle.background
  const hasStops = !!bus && !!(bus.prev_stop_name || bus.next_stop_name)
  const canMinimize = following && !!onMinimize

  if (minimized) {
    const compactTitle =
      status === 'gone'
        ? 'Bus tidak terlacak'
        : status === 'error'
          ? 'Gagal memuat info bus'
          : bus?.next_stop_name
            ? `Ke ${bus.next_stop_name}`
            : bus?.trip_headsign
              ? `Menuju ${bus.trip_headsign}`
              : bus?.route_name || `Bus ${busNo}`
    const distance =
      status === 'done' && bus?.estimated_distance_next_stops
        ? formatDistance(bus.estimated_distance_next_stops)
        : null
    const compactSubtitle: ReactNode =
      status === 'done' && bus ? (
        compactTitle === `Bus ${bus.bus_body_no}` ? (
          distance ? (
            `${distance} · ${following ? 'Mengikuti bus' : 'Dipilih'}`
          ) : following ? (
            'Mengikuti bus'
          ) : (
            <>
              Diperbarui <RelativeAge seenAt={seenAt} />
            </>
          )
        ) : (
          `${distance ? `${distance} · ` : ''}Bus ${bus.bus_body_no}`
        )
      ) : status === 'loading' ? (
        'Memuat posisi…'
      ) : (
        `Bus ${busNo}`
      )

    return (
      <section
        ref={card}
        role="region"
        aria-labelledby={titleId}
        className={`sheet-up absolute inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom)+0.75rem)] z-20 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 text-[var(--ink)] shadow-[var(--shadow)] md:hidden motion-reduce:animate-none ${hidden ? 'max-md:hidden' : ''}`}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onExpand}
            aria-label="Lihat detail bus"
            className={`flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-1 py-0.5 text-left transition-colors duration-150 hover:bg-[var(--field)] ${focus}`}
          >
            {bus?.route_code && (
              <span
                className="flex h-8 min-w-9 shrink-0 items-center justify-center rounded-lg px-2 text-sm font-bold tabular-nums"
                style={badgeStyle}
              >
                {bus.route_code}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span
                id={titleId}
                className="block truncate text-sm font-bold leading-tight"
              >
                {compactTitle}
              </span>
              {status === 'done' && bus ? (
                <span className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--ink-soft)]">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full bg-[#1e8e3e]"
                  />
                  <span className="truncate tabular-nums">
                    {compactSubtitle}
                  </span>
                </span>
              ) : (
                <span className="mt-0.5 block truncate text-xs text-[var(--ink-soft)]">
                  {compactSubtitle}
                </span>
              )}
            </span>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-5 w-5 shrink-0 text-[var(--ink-soft)]"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={
              following ? 'Berhenti mengikuti bus' : 'Tutup informasi bus'
            }
            className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors duration-150 hover:bg-[var(--field)] hover:text-[var(--ink)] ${focus}`}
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

        {(following ? onToggleChase : onToggleFollow) && (
          <div className="mt-2 flex items-center gap-2">
            {following
              ? onToggleChase && (
                  <button
                    type="button"
                    data-keep-bus-info=""
                    aria-pressed={cameraMode === 'chase'}
                    onClick={onToggleChase}
                    className={`inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold transition-colors duration-150 ${
                      cameraMode === 'chase'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                        : 'bg-[var(--field)] text-[var(--ink)] hover:brightness-95'
                    } ${focus}`}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-4 w-4 shrink-0"
                      fill={cameraMode === 'chase' ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M12 3 19 20l-7-3.5L5 20 12 3Z" />
                    </svg>
                    <span className="truncate">Arah ke depan</span>
                  </button>
                )
              : onToggleFollow && (
                  <button
                    type="button"
                    data-keep-bus-info=""
                    onClick={onToggleFollow}
                    className={`inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-soft)] px-4 text-sm font-semibold text-[var(--accent-on-soft)] transition-colors duration-150 hover:brightness-95 ${focus}`}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-4 w-4 shrink-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.2}
                      strokeLinecap="round"
                    >
                      <circle cx="12" cy="12" r="6" />
                      <circle cx="12" cy="12" r="2.2" fill="none" />
                      <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
                    </svg>
                    Ikuti lagi
                  </button>
                )}
          </div>
        )}
      </section>
    )
  }

  return (
    <section
      ref={card}
      role="dialog"
      aria-labelledby={titleId}
      // On phones a bottom sheet resting on the tab bar; on desktop a card below top-left search.
      className={`sheet-up absolute inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 max-h-[60dvh] overflow-y-auto rounded-t-[28px] bg-[var(--surface)] px-5 pb-5 pt-2 text-[var(--ink)] shadow-[0_-2px_12px_rgb(60_64_67/0.18)] md:inset-x-auto md:bottom-auto md:left-6 md:top-[5.25rem] md:max-h-[min(60dvh,calc(100%-6.75rem))] md:w-[clamp(17rem,calc(100%-20.5rem),24rem)] md:max-w-[calc(100%-3rem)] md:rounded-2xl md:p-5 md:shadow-[var(--shadow)] md:[animation:rise-in_300ms_cubic-bezier(0.16,1,0.3,1)_both] motion-reduce:animate-none ${hidden ? 'max-md:hidden' : ''}`}
    >
      <button
        type="button"
        onClick={canMinimize ? onMinimize : onClose}
        aria-label={canMinimize ? 'Perkecil detail bus' : 'Tutup informasi bus'}
        className={`mx-auto mb-1 flex h-8 w-full cursor-pointer items-center justify-center rounded-full md:hidden ${focus} focus-visible:-outline-offset-2`}
      >
        <span
          aria-hidden="true"
          className="h-1 w-9 rounded-full bg-[var(--line)]"
        />
      </button>
      <div className="flex items-start gap-3">
        {bus?.route_code && (
          <span
            className="flex h-9 min-w-10 shrink-0 items-center justify-center rounded-lg px-2.5 text-base font-bold tabular-nums"
            style={badgeStyle}
          >
            {bus.route_code}
          </span>
        )}
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 id={titleId} className="m-0 text-lg font-bold leading-snug">
            {bus?.route_name || `Bus ${busNo}`}
          </h2>
          {/* Shown even when it repeats the route name, so "Pluit" alone
              never leaves the direction unclear. */}
          {bus?.trip_headsign && (
            <p className="m-0 mt-0.5 text-sm text-[var(--ink-soft)]">
              Menuju {bus.trip_headsign}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={canMinimize ? onMinimize : onClose}
          aria-label={
            canMinimize ? 'Perkecil detail bus' : 'Tutup informasi bus'
          }
          className={`-mr-1.5 -mt-1 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors duration-150 hover:bg-[var(--field)] hover:text-[var(--ink)] ${focus}`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {canMinimize ? (
              <path d="m6 9 6 6 6-6" />
            ) : (
              <path d="M6 6l12 12M18 6 6 18" />
            )}
          </svg>
        </button>
      </div>

      <div aria-live="polite" className="mt-4">
        {status === 'loading' && (
          <div
            aria-label="Memuat informasi bus…"
            className="flex flex-col gap-3"
          >
            <span className="h-5 w-3/4 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
            <span className="h-5 w-1/2 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
          </div>
        )}
        {status === 'gone' && (
          <p className="fade-in m-0">
            Bus ini sudah tidak terlacak. Mungkin sudah selesai beroperasi.
          </p>
        )}
        {status === 'error' && (
          <div role="alert" className="fade-in flex flex-col items-start gap-3">
            <p className="m-0">Gagal memuat informasi bus.</p>
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className={`h-10 cursor-pointer rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-ink)] transition-[filter,scale] duration-150 hover:brightness-110 active:scale-95 ${focus}`}
            >
              Coba lagi
            </button>
          </div>
        )}
        {status === 'done' && bus && (
          <div className="fade-in">
            {/* Where the bus is between two haltes, drawn as a strip of
                the route in its own colour, like Citymapper's line view. */}
            {hasStops && (
              <ol aria-label="Posisi bus" className="m-0 list-none p-0">
                <li className="relative flex min-h-9 items-start gap-3 pb-2">
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-[9px] top-3 w-1 opacity-40"
                    style={{ background: color }}
                  />
                  {/* Each marker sits in a 22px column centred on the rail. */}
                  <span
                    aria-hidden="true"
                    className="relative flex w-[22px] shrink-0 justify-center pt-1"
                  >
                    <span className="h-3 w-3 rounded-full border-2 border-[var(--line)] bg-[var(--surface)]" />
                  </span>
                  <span className="text-sm text-[var(--ink-soft)]">
                    <span className="sr-only">Halte sebelumnya: </span>
                    {bus.prev_stop_name ?? 'Halte sebelumnya tidak diketahui'}
                  </span>
                </li>
                <li className="relative flex min-h-11 items-center gap-3 pb-2">
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-[9px] top-0 w-1"
                    style={{ background: color }}
                  />
                  <span
                    aria-hidden="true"
                    className="relative h-[22px] w-[22px] shrink-0 rounded-full border-[3px] border-[var(--surface)] shadow-[0_1px_3px_rgb(60_64_67/0.4)]"
                    style={{ background: color }}
                  />
                  <span className="text-sm font-semibold">
                    Bus di sini
                    {!!bus.estimated_distance_next_stops && (
                      <span className="font-normal text-[var(--ink-soft)]">
                        {' '}
                        ·{' '}
                        <span className="tabular-nums">
                          {formatDistance(bus.estimated_distance_next_stops)}
                        </span>{' '}
                        ke halte berikutnya
                      </span>
                    )}
                  </span>
                </li>
                <li className="relative flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="absolute left-[9px] top-0 h-2 w-1"
                    style={{ background: color }}
                  />
                  <span
                    aria-hidden="true"
                    className="relative flex w-[22px] shrink-0 justify-center pt-1"
                  >
                    <span
                      className="h-4 w-4 rounded-full border-[3px] bg-[var(--surface)]"
                      style={{ borderColor: color }}
                    />
                  </span>
                  <span>
                    <span className="block text-xs font-semibold text-[var(--ink-soft)]">
                      Halte berikutnya
                    </span>
                    <span className="block text-base font-bold leading-snug">
                      {bus.next_stop_name ?? 'Tidak diketahui'}
                    </span>
                  </span>
                </li>
              </ol>
            )}
            {onToggleFollow && (
              <div
                className={`flex flex-wrap items-center gap-2 ${hasStops ? 'mt-4' : 'mt-1'}`}
              >
                <button
                  type="button"
                  data-keep-bus-info=""
                  aria-pressed={following}
                  onClick={onToggleFollow}
                  className={`inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors duration-150 md:h-10 ${
                    following
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                      : 'bg-[var(--field)] text-[var(--ink)] hover:brightness-95'
                  } ${focus}`}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="h-4 w-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                  >
                    <circle cx="12" cy="12" r="6" />
                    <circle
                      cx="12"
                      cy="12"
                      r="2.2"
                      fill={following ? 'currentColor' : 'none'}
                    />
                    <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
                  </svg>
                  {following ? 'Mengikuti bus' : 'Ikuti bus'}
                </button>
                {following && onToggleChase && (
                  <button
                    type="button"
                    data-keep-bus-info=""
                    aria-pressed={cameraMode === 'chase'}
                    title={
                      cameraMode === 'chase'
                        ? 'Matikan arah kamera ke depan'
                        : 'Aktifkan arah kamera ke depan'
                    }
                    onClick={onToggleChase}
                    className={`fade-in inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors duration-150 md:h-10 ${
                      cameraMode === 'chase'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                        : 'bg-[var(--field)] text-[var(--ink)] hover:brightness-95'
                    } ${focus}`}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-4 w-4"
                      fill={cameraMode === 'chase' ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M12 3 19 20l-7-3.5L5 20 12 3Z" />
                    </svg>
                    Arah ke depan
                  </button>
                )}
              </div>
            )}
            <p
              className={`m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--ink-soft)] ${hasStops || onToggleFollow ? 'mt-4 border-t border-[var(--line)] pt-3' : ''}`}
            >
              <span>
                <span className="font-semibold text-[var(--ink)]">
                  Bus {bus.bus_body_no}
                </span>
                {bus.type && ` · ${bus.type}`}
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-[#1e8e3e]"
                />
                Diperbarui <RelativeAge seenAt={seenAt} />
              </span>
            </p>
          </div>
        )}
      </div>
    </section>
  )
})
