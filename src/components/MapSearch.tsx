import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { resolveRouteBadgeColors } from '#/mapTime'

export type SearchRouteItem = {
  route_code: string
  route_name: string
  route_color: string
  route_text_color: string
}

export type SearchStopItem = {
  stop_id: string
  name: string
  lat: number
  lon: number
  type: string
  routes: Array<string>
}

type SearchEntry =
  | { kind: 'route'; key: string; route: SearchRouteItem; buses: number }
  | { kind: 'stop'; key: string; stop: SearchStopItem }

const MAX_ROUTE_RESULTS = 8
const MAX_STOP_RESULTS = 10
const FOCUS_RING =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

/**
 * Ranks matching routes by exact code, code prefix, code substring, then name substring.
 */
function filterRoutes(
  routes: Array<SearchRouteItem>,
  perRoute: Map<string, number>,
  query: string,
): Array<SearchRouteItem> {
  if (!query) {
    return [...routes]
      .filter((r) => (perRoute.get(r.route_code) ?? 0) > 0)
      .sort((a, b) => {
        const diff =
          (perRoute.get(b.route_code) ?? 0) - (perRoute.get(a.route_code) ?? 0)
        return (
          diff ||
          a.route_code.localeCompare(b.route_code, 'id', { numeric: true })
        )
      })
      .slice(0, 6)
  }
  const scored: Array<{ rank: number; buses: number; route: SearchRouteItem }> =
    []
  for (const r of routes) {
    const code = r.route_code.toLowerCase()
    const name = r.route_name.toLowerCase()
    let rank = -1
    if (code === query) rank = 0
    else if (code.startsWith(query)) rank = 1
    else if (code.includes(query)) rank = 2
    else if (name.includes(query)) rank = 3
    if (rank >= 0) {
      scored.push({ rank, buses: perRoute.get(r.route_code) ?? 0, route: r })
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.buses - a.buses ||
      a.route.route_code.localeCompare(b.route.route_code, 'id', {
        numeric: true,
      }),
  )
  return scored.slice(0, MAX_ROUTE_RESULTS).map((s) => s.route)
}

/**
 * Ranks matching stops by BRT halte status and prefix match against the query.
 */
function filterStops(
  stops: Array<SearchStopItem>,
  query: string,
): Array<SearchStopItem> {
  if (!query) return []
  const scored: Array<{ rank: number; halte: boolean; stop: SearchStopItem }> =
    []
  for (const s of stops) {
    const name = s.name.toLowerCase()
    let rank = -1
    if (name === query) rank = 0
    else if (name.startsWith(query)) rank = 1
    else if (name.includes(query)) rank = 2
    if (rank >= 0) {
      scored.push({ rank, halte: s.type === 'halte', stop: s })
    }
  }
  scored.sort(
    (a, b) =>
      Number(b.halte) - Number(a.halte) ||
      a.rank - b.rank ||
      a.stop.name.localeCompare(b.stop.name, 'id'),
  )
  return scored.slice(0, MAX_STOP_RESULTS).map((s) => s.stop)
}

/**
 * Quick search modal for jumping to a stop or filtering a route from in-memory data.
 * Supports ArrowUp, ArrowDown, Enter, and Escape navigation.
 */
export function MapSearch({
  open,
  dark = false,
  onClose,
  routes,
  perRoute,
  stops,
  stopsLoading,
  onSelectRoute,
  onSelectStop,
}: {
  open: boolean
  dark?: boolean
  onClose: () => void
  routes: Array<SearchRouteItem>
  perRoute: Map<string, number>
  stops: Array<SearchStopItem>
  stopsLoading: boolean
  onSelectRoute: (routeCode: string) => void
  onSelectStop: (stop: SearchStopItem) => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const trimmed = query.trim().toLowerCase()
  const matchedRoutes = useMemo(
    () => filterRoutes(routes, perRoute, trimmed),
    [routes, perRoute, trimmed],
  )
  const matchedStops = useMemo(
    () => filterStops(stops, trimmed),
    [stops, trimmed],
  )
  const entries = useMemo<Array<SearchEntry>>(
    () => [
      ...matchedRoutes.map((route) => ({
        kind: 'route' as const,
        key: `route:${route.route_code}`,
        route,
        buses: perRoute.get(route.route_code) ?? 0,
      })),
      ...matchedStops.map((stop, idx) => ({
        kind: 'stop' as const,
        key: `stop:${stop.stop_id || `${stop.lat},${stop.lon}`}:${idx}`,
        stop,
      })),
    ],
    [matchedRoutes, matchedStops, perRoute],
  )

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [trimmed])

  useEffect(() => {
    if (!open) return
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-search-index="${activeIndex}"]`,
    )
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  if (!open) return null

  /** Dispatches selection for one search entry and closes the dialog. */
  const choose = (entry: SearchEntry) => {
    if (entry.kind === 'route') onSelectRoute(entry.route.route_code)
    else onSelectStop(entry.stop)
    onClose()
  }

  /** Handles arrow-key highlight movement, Enter selection, and Escape dismissal. */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (entries.length) setActiveIndex((i) => (i + 1) % entries.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (entries.length) {
        setActiveIndex((i) => (i - 1 + entries.length) % entries.length)
      }
      return
    }
    if (e.key === 'Enter' && entries[activeIndex]) {
      e.preventDefault()
      choose(entries[activeIndex])
    }
  }

  return (
    <div
      className="fade-in fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] md:pt-16"
      data-keep-bus-info=""
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onKeyDown={onKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cari halte atau rute"
        className="flex max-h-[min(78dvh,34rem)] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow)]"
      >
        <div className="flex items-center gap-2 border-b border-[var(--line)] px-4 py-2.5">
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
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari halte atau kode rute…"
            aria-label="Kata kunci halte atau rute"
            className="h-11 min-w-0 flex-1 bg-transparent text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pencarian"
            className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors hover:bg-[var(--field)] hover:text-[var(--ink)] ${FOCUS_RING}`}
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

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-2">
          {!trimmed && (
            <p className="m-0 px-3 pb-1 pt-2 text-xs font-semibold text-[var(--ink-soft)]">
              Rute aktif terbanyak
            </p>
          )}

          {matchedRoutes.length > 0 && (
            <div className="mb-1">
              {trimmed && (
                <p className="m-0 px-3 pb-1 pt-2 text-xs font-semibold text-[var(--ink-soft)]">
                  Rute
                </p>
              )}
              {matchedRoutes.map((route, i) => {
                const idx = i
                const active = idx === activeIndex
                const buses = perRoute.get(route.route_code) ?? 0
                return (
                  <button
                    key={entries[idx].key}
                    type="button"
                    data-search-index={idx}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => choose(entries[idx])}
                    className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--field)]'
                    } ${FOCUS_RING}`}
                  >
                    <span
                      className="min-w-10 shrink-0 rounded-md px-2 py-0.5 text-center text-xs font-bold leading-5 tabular-nums"
                      style={resolveRouteBadgeColors(
                        route.route_color,
                        route.route_text_color,
                        dark,
                        '5f6368',
                      )}
                    >
                      {route.route_code}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                      {route.route_name}
                    </span>
                    <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--ink-soft)]">
                      {buses} bus
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {trimmed && matchedStops.length > 0 && (
            <div>
              <p className="m-0 px-3 pb-1 pt-2 text-xs font-semibold text-[var(--ink-soft)]">
                Halte
              </p>
              {matchedStops.map((stop, i) => {
                const idx = matchedRoutes.length + i
                const active = idx === activeIndex
                const isHalte = stop.type === 'halte'
                return (
                  <button
                    key={entries[idx].key}
                    type="button"
                    data-search-index={idx}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => choose(entries[idx])}
                    className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--field)]'
                    } ${FOCUS_RING}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        isHalte
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'border border-[var(--line)] bg-[var(--field)] text-[var(--ink-soft)]'
                      }`}
                    >
                      {isHalte ? 'H' : 'B'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        {stop.name}
                      </span>
                      <span className="block text-xs text-[var(--ink-soft)]">
                        {isHalte ? 'Halte BRT' : 'Halte bus'} ·{' '}
                        {stop.routes.length} rute
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {trimmed && entries.length === 0 && (
            <p className="m-0 px-3 py-6 text-center text-sm text-[var(--ink-soft)]">
              {stopsLoading
                ? 'Memuat daftar halte…'
                : 'Tidak ada halte atau rute yang cocok.'}
            </p>
          )}

          {!trimmed && (
            <p className="m-0 border-t border-[var(--line)] px-3 pb-2 pt-3 text-xs text-[var(--ink-soft)]">
              Ketik nama halte (misalnya Tosari) atau kode rute (misalnya 1, 9,
              JAK.43B).
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
