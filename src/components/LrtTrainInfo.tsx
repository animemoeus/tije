import { memo, useEffect, useId, useRef, useState } from 'react'
import { API } from '#/api'
import { resolveRouteBadgeColors } from '#/mapTime'

type UpcomingStop = {
  stop_id: string
  name: string
  arrival_time: string
  eta_seconds: number
  distance_m: number
}

// A `train` event from GET /lrt/trains/{train_id}.
type LrtTrainDetail = {
  train_id: string
  operator: string
  route_code: string
  route_name: string | null
  trip_id: string | null
  trip_headsign: string | null
  route_color: string | null
  route_text_color: string | null
  latitude: number
  longitude: number
  bearing: number
  prev_stop_name: string | null
  next_stop_name: string | null
  vehicle_status: 'in_transit' | 'stopped_at'
  estimated_time_next_stops: number | null
  estimated_distance_next_stops: number | null
  estimated_arrival_next_stop: string | null
  position_source: 'schedule' | 'schedule+pid'
  pid_offset_seconds: number | null
  upcoming_stops: Array<UpcomingStop>
}

// Number of upcoming stations shown before expanding the full list.
const COLLAPSED_STOPS = 4

/** Camera orientation mode active while following a train. */
export type FollowCameraMode = 'free' | 'chase'

/** Formats metres as "680 m" or "1,2 km" starting at 1 km. */
function formatDistance(m: number) {
  return m < 1000
    ? `${Math.round(m)} m`
    : `${(m / 1000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} km`
}

/** Formats remaining ETA seconds into compact Indonesian text. */
function formatEta(seconds: number) {
  if (seconds <= 15) return 'tiba'
  if (seconds < 60) return '< 1 menit'
  return `~${Math.round(seconds / 60)} menit`
}

/** Formats seconds since the last SSE update in Indonesian words. */
function formatAge(s: number) {
  if (s < 5) return 'baru saja'
  if (s < 60) return `${Math.round(s)} detik lalu`
  return `${Math.round(s / 60)} menit lalu`
}

/** Formats the position source label shown in the card footer. */
function formatSource(source: LrtTrainDetail['position_source']) {
  return source === 'schedule+pid' ? 'Estimasi jadwal + PID' : 'Estimasi jadwal'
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

/**
 * Dialog card showing live details for one LRT or MRT train, updated over SSE
 * while open. On mobile it can minimize to a compact follow bar without
 * unmounting the stream.
 */
export const LrtTrainInfo = memo(function LrtTrainInfo({
  trainId,
  apiPrefix = '/lrt',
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
  trainId: string
  apiPrefix?: '/lrt' | '/mrt' | '/rail'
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
  const [train, setTrain] = useState<LrtTrainDetail | null>(null)
  const [status, setStatus] = useState<'loading' | 'done' | 'gone' | 'error'>(
    'loading',
  )
  const [attempt, setAttempt] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [seenAt, setSeenAt] = useState(0)

  useEffect(() => {
    setTrain(null)
    setStatus('loading')
    setExpanded(false)
    const es = new EventSource(
      `${API}${apiPrefix}/trains/${encodeURIComponent(trainId)}`,
    )
    es.addEventListener('train', (e) => {
      try {
        setTrain(JSON.parse(String(e.data)) as LrtTrainDetail)
        setSeenAt(Date.now())
        setStatus('done')
      } catch {
        // Ignore malformed payloads instead of crashing the card.
      }
    })
    // Close after `gone` so EventSource does not reconnect to an ended trip.
    es.addEventListener('gone', () => {
      setStatus('gone')
      es.close()
    })
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) setStatus('error')
    }
    return () => es.close()
  }, [trainId, apiPrefix, attempt])

  const card = useRef<HTMLElement>(null)
  const mapDragRef = useRef<{
    startedOnMap: boolean
    startX: number
    startY: number
    draggedFromMap: boolean
    ignoreNextClick: boolean
    ignoreClickTimer: ReturnType<typeof setTimeout> | null
  }>({
    startedOnMap: false,
    startX: 0,
    startY: 0,
    draggedFromMap: false,
    ignoreNextClick: false,
    ignoreClickTimer: null,
  })

  // Keep pointer tracking outside the key/click effect so follow toggles or inline callbacks never reset an active drag.
  useEffect(() => {
    const drag = mapDragRef.current
    /** Tracks pointer gestures starting on the map so drags released outside never close the card. */
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Element | null
      drag.startedOnMap = !!t?.closest('.maplibregl-map')
      drag.startX = e.clientX
      drag.startY = e.clientY
      drag.draggedFromMap = false
      if (drag.ignoreClickTimer) {
        clearTimeout(drag.ignoreClickTimer)
        drag.ignoreClickTimer = null
      }
      drag.ignoreNextClick = false
    }
    /** Marks the active map gesture as a drag once movement exceeds click deadzone. */
    const onPointerMove = (e: PointerEvent) => {
      if (!drag.startedOnMap || drag.draggedFromMap) return
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 6) {
        drag.draggedFromMap = true
      }
    }
    /** Briefly suppresses the synthetic click that follows a drag ending off the map. */
    const onPointerUp = () => {
      if (drag.startedOnMap && drag.draggedFromMap) {
        drag.ignoreNextClick = true
        if (drag.ignoreClickTimer) clearTimeout(drag.ignoreClickTimer)
        drag.ignoreClickTimer = setTimeout(() => {
          drag.ignoreClickTimer = null
          drag.ignoreNextClick = false
        }, 400)
      }
      drag.startedOnMap = false
      drag.draggedFromMap = false
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerUp, true)
    return () => {
      if (drag.ignoreClickTimer) {
        clearTimeout(drag.ignoreClickTimer)
        drag.ignoreClickTimer = null
      }
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
    }
  }, [])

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
    // Map clicks are handled by MapLibre so drags do not dismiss the card.
    const onClick = (e: MouseEvent) => {
      const drag = mapDragRef.current
      if (drag.ignoreNextClick) {
        drag.ignoreNextClick = false
        if (drag.ignoreClickTimer) {
          clearTimeout(drag.ignoreClickTimer)
          drag.ignoreClickTimer = null
        }
        return
      }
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
    train?.route_color,
    train?.route_text_color,
    dark,
    '5f6368',
  )
  const color = badgeStyle.background
  const hasStops = !!train && !!(train.prev_stop_name || train.next_stop_name)
  const isStopped = train?.vehicle_status === 'stopped_at'
  const upcoming = train?.upcoming_stops ?? []
  const shownUpcoming = expanded ? upcoming : upcoming.slice(0, COLLAPSED_STOPS)
  const canMinimize = following && !!onMinimize

  /** Builds the compact ETA and distance text for the current train row. */
  const currentLine = () => {
    if (!train) return ''
    if (isStopped) return 'Berhenti di stasiun'
    const parts: Array<string> = []
    if (train.estimated_time_next_stops !== null) {
      const etaText = formatEta(train.estimated_time_next_stops)
      parts.push(
        train.estimated_arrival_next_stop
          ? `${etaText} (${train.estimated_arrival_next_stop})`
          : etaText,
      )
    } else if (train.estimated_arrival_next_stop) {
      parts.push(train.estimated_arrival_next_stop)
    }
    if (
      train.estimated_distance_next_stops !== null &&
      train.estimated_distance_next_stops > 0
    ) {
      parts.push(
        `${formatDistance(train.estimated_distance_next_stops)} ke stasiun berikutnya`,
      )
    }
    return parts.join(' · ') || 'Sedang berjalan'
  }

  if (minimized) {
    const compactTitle =
      status === 'gone'
        ? 'Kereta tidak terlacak'
        : status === 'error'
          ? 'Gagal memuat info kereta'
          : train?.next_stop_name
            ? isStopped
              ? `Di ${train.next_stop_name}`
              : `Ke ${train.next_stop_name}`
            : train?.trip_headsign
              ? `Menuju ${train.trip_headsign}`
              : train?.route_name || `Kereta ${trainId}`
    const etaDistanceParts: Array<string> = []
    if (status === 'done' && train) {
      if (isStopped) {
        etaDistanceParts.push('Berhenti')
      } else if (train.estimated_time_next_stops !== null) {
        etaDistanceParts.push(formatEta(train.estimated_time_next_stops))
      } else if (
        train.estimated_distance_next_stops !== null &&
        train.estimated_distance_next_stops > 0
      ) {
        etaDistanceParts.push(
          formatDistance(train.estimated_distance_next_stops),
        )
      }
    }
    const compactSubtitle =
      status === 'done' && train
        ? [...etaDistanceParts, train.train_id].join(' · ')
        : status === 'loading'
          ? 'Memuat posisi…'
          : trainId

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
            aria-label="Lihat detail kereta"
            className={`flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-1 py-0.5 text-left transition-colors duration-150 hover:bg-[var(--field)] ${focus}`}
          >
            {train?.route_code && (
              <span
                className="flex h-8 min-w-10 shrink-0 items-center justify-center rounded-lg px-2 text-xs font-bold tabular-nums"
                style={badgeStyle}
              >
                {train.route_code}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span
                id={titleId}
                className="block truncate text-sm font-bold leading-tight"
              >
                {compactTitle}
              </span>
              {status === 'done' && train ? (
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
              following ? 'Berhenti mengikuti kereta' : 'Tutup informasi kereta'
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
                    className={`inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors duration-150 ${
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
      className={`sheet-up absolute inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 flex max-h-[70dvh] flex-col overflow-hidden rounded-t-[28px] bg-[var(--surface)] px-5 pb-4 pt-2 text-[var(--ink)] shadow-[0_-2px_12px_rgb(60_64_67/0.18)] md:inset-x-auto md:bottom-auto md:left-6 md:top-[5.25rem] md:max-h-[min(70dvh,calc(100%-6.75rem))] md:w-[clamp(17rem,calc(100%-20.5rem),24rem)] md:max-w-[calc(100%-3rem)] md:rounded-2xl md:p-5 md:shadow-[var(--shadow)] md:[animation:rise-in_300ms_cubic-bezier(0.16,1,0.3,1)_both] motion-reduce:animate-none ${hidden ? 'max-md:hidden' : ''}`}
    >
      <button
        type="button"
        onClick={canMinimize ? onMinimize : onClose}
        aria-label={
          canMinimize ? 'Perkecil detail kereta' : 'Tutup informasi kereta'
        }
        className={`mx-auto mb-1 flex h-8 w-full shrink-0 cursor-pointer items-center justify-center rounded-full md:hidden ${focus} focus-visible:-outline-offset-2`}
      >
        <span
          aria-hidden="true"
          className="h-1 w-9 rounded-full bg-[var(--line)]"
        />
      </button>
      {train?.route_code && train.route_code.length >= 5 ? (
        <div className="flex shrink-0 flex-col gap-2">
          <div className="flex items-start justify-between gap-2">
            <span
              className="flex h-8 min-w-12 shrink-0 items-center justify-center rounded-lg px-2.5 text-xs font-bold tabular-nums"
              style={badgeStyle}
            >
              {train.route_code}
            </span>
            <button
              type="button"
              onClick={canMinimize ? onMinimize : onClose}
              aria-label={
                canMinimize
                  ? 'Perkecil detail kereta'
                  : 'Tutup informasi kereta'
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
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 text-base font-bold leading-snug">
              {train.route_name || `Kereta ${trainId}`}
            </h2>
            {train.trip_headsign && (
              <p className="m-0 mt-0.5 text-sm text-[var(--ink-soft)]">
                Menuju {train.trip_headsign}
              </p>
            )}
            <span
              className={`mt-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                isStopped
                  ? 'bg-[#e6f4ea] text-[#137333]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
              }`}
            >
              {isStopped ? 'Berhenti di stasiun' : 'Sedang berjalan'}
            </span>
          </div>
        </div>
      ) : (
        <div className="flex shrink-0 items-start gap-3">
          {train?.route_code && (
            <span
              className="flex h-9 min-w-12 shrink-0 items-center justify-center rounded-lg px-2.5 text-sm font-bold tabular-nums"
              style={badgeStyle}
            >
              {train.route_code}
            </span>
          )}
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id={titleId} className="m-0 text-lg font-bold leading-snug">
              {train?.route_name || `Kereta ${trainId}`}
            </h2>
            {train?.trip_headsign && (
              <p className="m-0 mt-0.5 text-sm text-[var(--ink-soft)]">
                Menuju {train.trip_headsign}
              </p>
            )}
            {train && (
              <span
                className={`mt-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  isStopped
                    ? 'bg-[#e6f4ea] text-[#137333]'
                    : 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                }`}
              >
                {isStopped ? 'Berhenti di stasiun' : 'Sedang berjalan'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={canMinimize ? onMinimize : onClose}
            aria-label={
              canMinimize ? 'Perkecil detail kereta' : 'Tutup informasi kereta'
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
      )}

      <div
        aria-live="polite"
        className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5"
      >
        {status === 'loading' && (
          <div
            aria-label="Memuat informasi kereta…"
            className="flex flex-col gap-3"
          >
            <span className="h-5 w-3/4 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
            <span className="h-5 w-1/2 animate-pulse rounded-md bg-[var(--field)] motion-reduce:animate-none" />
          </div>
        )}
        {status === 'gone' && (
          <p className="fade-in m-0">
            Perjalanan kereta ini sudah selesai atau tidak lagi aktif di jadwal.
          </p>
        )}
        {status === 'error' && (
          <div role="alert" className="fade-in flex flex-col items-start gap-3">
            <p className="m-0">Gagal memuat informasi kereta.</p>
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className={`h-11 cursor-pointer rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-ink)] transition-[filter,scale] duration-150 hover:brightness-110 active:scale-95 md:h-10 ${focus}`}
            >
              Coba lagi
            </button>
          </div>
        )}
        {status === 'done' && train && (
          <div className="fade-in">
            {hasStops && (
              <ol aria-label="Posisi kereta" className="m-0 list-none p-0">
                <li className="relative flex min-h-8 items-start gap-3 pb-1.5">
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-[9px] top-3 w-1 opacity-40"
                    style={{ background: color }}
                  />
                  <span
                    aria-hidden="true"
                    className="relative flex w-[22px] shrink-0 justify-center pt-1"
                  >
                    <span className="h-3 w-3 rounded-full border-2 border-[var(--line)] bg-[var(--surface)]" />
                  </span>
                  <span className="text-sm text-[var(--ink-soft)]">
                    <span className="sr-only">Stasiun sebelumnya: </span>
                    {train.prev_stop_name ?? 'Stasiun awal'}
                  </span>
                </li>
                <li className="relative flex min-h-9 items-center gap-3 pb-1.5">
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
                  <span className="text-sm font-semibold tabular-nums">
                    {currentLine()}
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
                      {isStopped ? 'Stasiun saat ini' : 'Stasiun berikutnya'}
                    </span>
                    <span className="block text-base font-bold leading-snug">
                      {train.next_stop_name ?? 'Tidak diketahui'}
                    </span>
                  </span>
                </li>
              </ol>
            )}

            {onToggleFollow && (
              <div
                className={`flex flex-wrap items-center gap-2 ${hasStops ? 'mt-3' : 'mt-1'}`}
              >
                <button
                  type="button"
                  data-keep-bus-info=""
                  aria-pressed={following}
                  onClick={onToggleFollow}
                  className={`inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors duration-150 md:h-9 ${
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
                  {following ? 'Mengikuti kereta' : 'Ikuti kereta'}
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
                    className={`fade-in inline-flex h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors duration-150 md:h-9 ${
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

            {upcoming.length > 0 && (
              <div className="mt-3 border-t border-[var(--line)] pt-2.5">
                <h3 className="m-0 mb-1.5 text-xs font-bold uppercase tracking-wide text-[var(--ink-soft)]">
                  Estimasi stasiun berikutnya
                </h3>
                <ol className="m-0 flex list-none flex-col gap-1 p-0">
                  {shownUpcoming.map((stop) => (
                    <li
                      key={`${stop.stop_id}-${stop.arrival_time}`}
                      className="flex items-center justify-between gap-3 rounded-lg bg-[var(--field)] px-3 py-1.5 text-sm"
                    >
                      <span className="min-w-0 truncate font-medium">
                        {stop.name}
                      </span>
                      <span className="shrink-0 text-right text-xs font-semibold tabular-nums text-[var(--ink-soft)]">
                        <span className="text-[var(--ink)]">
                          {stop.eta_seconds <= 15
                            ? 'tiba'
                            : stop.eta_seconds < 60
                              ? '< 1 mnt'
                              : `${Math.round(stop.eta_seconds / 60)} mnt`}
                        </span>
                        {` · ${stop.arrival_time}`}
                      </span>
                    </li>
                  ))}
                </ol>
                {upcoming.length > COLLAPSED_STOPS && (
                  <button
                    type="button"
                    onClick={() => setExpanded((v) => !v)}
                    className={`mt-2 flex min-h-11 w-full cursor-pointer items-center justify-center rounded-full border border-[var(--line)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--field)] md:min-h-9 ${focus}`}
                  >
                    {expanded
                      ? 'Tampilkan lebih sedikit'
                      : `Lihat semua (${upcoming.length} stasiun)`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {status === 'done' && train && (
        <div className="mt-3 flex shrink-0 flex-col gap-1 border-t border-[var(--line)] pt-2.5 text-sm text-[var(--ink-soft)]">
          <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold text-[var(--ink)] tabular-nums">
              {train.train_id}
            </span>
            <span>· {train.operator}</span>
          </p>
          <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span>{formatSource(train.position_source)}</span>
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
    </section>
  )
})
