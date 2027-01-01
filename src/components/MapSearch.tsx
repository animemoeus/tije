import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { resolveRouteBadgeColors } from '#/mapTime'

export type SearchRouteItem = {
  route_code: string
  route_name: string
  route_color: string
  route_text_color: string
  mode?: 'tj' | 'lrt' | 'mrt' | 'krl' | 'whoosh'
}

export type SearchStopItem = {
  stop_id: string
  name: string
  lat: number
  lon: number
  type: string
  routes: Array<string>
  operator?: string
  has_pid?: boolean
  elevation?: 'elevated' | 'underground'
}

type SearchEntry =
  | { kind: 'route'; key: string; route: SearchRouteItem; buses: number }
  | { kind: 'stop'; key: string; stop: SearchStopItem }

type IndexedSearchRoute = {
  route: SearchRouteItem
  codeLower: string
  nameLower: string
}

type IndexedSearchStop = {
  stop: SearchStopItem
  nameLower: string
  isHalte: boolean
}

const MAX_ROUTE_RESULTS = 8
const MAX_STOP_RESULTS = 10
const NUMERIC_COLLATOR = new Intl.Collator('id', { numeric: true })
const TEXT_COLLATOR = new Intl.Collator('id')
const EMPTY_ROUTES: Array<SearchRouteItem> = []
const EMPTY_STOPS: Array<SearchStopItem> = []
const EMPTY_ENTRIES: Array<SearchEntry> = []
const FOCUS_RING =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

/**
 * Ranks matching routes by exact code, code prefix, code substring, then name substring.
 */
function filterRoutes(
  routes: Array<IndexedSearchRoute>,
  perRoute: Map<string, number>,
  query: string,
): Array<SearchRouteItem> {
  if (!query) {
    const active: Array<{ buses: number; route: SearchRouteItem }> = []
    for (const item of routes) {
      const buses = perRoute.get(item.route.route_code) ?? 0
      if (buses > 0) active.push({ buses, route: item.route })
    }
    active.sort(
      (a, b) =>
        b.buses - a.buses ||
        NUMERIC_COLLATOR.compare(a.route.route_code, b.route.route_code),
    )
    return active.slice(0, 6).map((item) => item.route)
  }
  const scored: Array<{ rank: number; buses: number; route: SearchRouteItem }> =
    []
  for (const item of routes) {
    let rank = -1
    if (item.codeLower === query) rank = 0
    else if (item.codeLower.startsWith(query)) rank = 1
    else if (item.codeLower.includes(query)) rank = 2
    else if (item.nameLower.includes(query)) rank = 3
    if (rank >= 0) {
      scored.push({
        rank,
        buses: perRoute.get(item.route.route_code) ?? 0,
        route: item.route,
      })
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.buses - a.buses ||
      NUMERIC_COLLATOR.compare(a.route.route_code, b.route.route_code),
  )
  return scored.slice(0, MAX_ROUTE_RESULTS).map((s) => s.route)
}

/**
 * Ranks matching stops by BRT halte status and prefix match against the query.
 */
function filterStops(
  stops: Array<IndexedSearchStop>,
  query: string,
): Array<SearchStopItem> {
  if (!query) return EMPTY_STOPS
  const scored: Array<{ rank: number; halte: boolean; stop: SearchStopItem }> =
    []
  for (const item of stops) {
    let rank = -1
    if (item.nameLower === query) rank = 0
    else if (item.nameLower.startsWith(query)) rank = 1
    else if (item.nameLower.includes(query)) rank = 2
    if (rank >= 0) {
      scored.push({
        rank,
        halte: item.isHalte,
        stop: item.stop,
      })
    }
  }
  scored.sort(
    (a, b) =>
      Number(b.halte) - Number(a.halte) ||
      a.rank - b.rank ||
      TEXT_COLLATOR.compare(a.stop.name, b.stop.name),
  )
  return scored.slice(0, MAX_STOP_RESULTS).map((s) => s.stop)
}

/**
 * Google Maps-style inline search box anchored top-left on desktop maps and
 * top modal overlay on mobile. Supports ArrowUp, ArrowDown, Enter, and Escape.
 */
export const MapSearch = memo(function MapSearch({
  open,
  wide,
  dark = false,
  onOpen,
  onClose,
  routes,
  perRoute,
  pickedRoutes = [],
  onClearRoutes,
  stops,
  stopsLoading,
  onSelectRoute,
  onSelectStop,
}: {
  open: boolean
  wide: boolean
  dark?: boolean
  onOpen: () => void
  onClose: () => void
  routes: Array<SearchRouteItem>
  perRoute: Map<string, number>
  pickedRoutes?: Array<SearchRouteItem>
  onClearRoutes?: () => void
  stops: Array<SearchStopItem>
  stopsLoading: boolean
  onSelectRoute: (routeCode: string) => void
  onSelectStop: (stop: SearchStopItem) => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const trimmed = query.trim().toLowerCase()
  const indexedRoutes = useMemo<Array<IndexedSearchRoute>>(
    () =>
      routes.map((route) => ({
        route,
        codeLower: route.route_code.toLowerCase(),
        nameLower: route.route_name.toLowerCase(),
      })),
    [routes],
  )
  const indexedStops = useMemo<Array<IndexedSearchStop>>(
    () =>
      stops.map((stop) => ({
        stop,
        nameLower: stop.name.toLowerCase(),
        isHalte:
          stop.type === 'halte' ||
          stop.type === 'lrt_station' ||
          stop.type === 'mrt_station' ||
          stop.type === 'train_station',
      })),
    [stops],
  )
  // Skip filtering while closed so SSE updates to perRoute do not re-sort routes.
  const matchedRoutes = useMemo(
    () =>
      open ? filterRoutes(indexedRoutes, perRoute, trimmed) : EMPTY_ROUTES,
    [open, indexedRoutes, perRoute, trimmed],
  )
  const matchedStops = useMemo(
    () => (open ? filterStops(indexedStops, trimmed) : EMPTY_STOPS),
    [open, indexedStops, trimmed],
  )
  const entries = useMemo<Array<SearchEntry>>(
    () =>
      open
        ? [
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
          ]
        : EMPTY_ENTRIES,
    [open, matchedRoutes, matchedStops, perRoute],
  )

  useEffect(() => {
    if (!open) return
    setActiveIndex(0)
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open])

  useEffect(() => {
    if (!open || !wide) return
    /** Closes the desktop dropdown when clicking outside the search box. */
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, wide, onClose])

  useEffect(() => {
    if (!open) return
    /** Dismisses search on Escape in the capture phase before dialogs underneath handle it. */
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      inputRef.current?.blur()
      if (!wide) {
        setQuery('')
        setActiveIndex(0)
      }
      onClose()
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [open, wide, onClose])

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

  /** Dispatches selection for one search entry, resets the query, and closes search. */
  const choose = (entry: SearchEntry) => {
    if (entry.kind === 'route') onSelectRoute(entry.route.route_code)
    else onSelectStop(entry.stop)
    setQuery('')
    setActiveIndex(0)
    onClose()
    inputRef.current?.blur()
  }

  /** Closes the mobile search modal and clears the query. */
  const closeMobile = () => {
    setQuery('')
    setActiveIndex(0)
    onClose()
  }

  /** Handles arrow-key highlight movement and Enter selection. */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) onOpen()
      if (entries.length) setActiveIndex((i) => (i + 1) % entries.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) onOpen()
      if (entries.length) {
        setActiveIndex((i) => (i - 1 + entries.length) % entries.length)
      }
      return
    }
    if (e.key === 'Enter' && open && entries[activeIndex]) {
      e.preventDefault()
      choose(entries[activeIndex])
    }
  }

  /** Renders a compact chip to clear active route filters in one click. */
  const renderClearChip = (sizeClass: string) => {
    if (!pickedRoutes.length || !onClearRoutes) return null
    const single = pickedRoutes.length === 1 ? pickedRoutes[0] : null
    const label = single
      ? `Hapus filter rute ${single.route_code}`
      : 'Hapus semua filter rute'
    return (
      <button
        type="button"
        aria-label={label}
        title="Tampilkan semua rute"
        onClick={(e) => {
          e.stopPropagation()
          onClearRoutes()
        }}
        className={`pointer-events-auto inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-soft)] text-xs font-bold text-[var(--accent-on-soft)] transition-[filter,colors] duration-150 hover:brightness-95 ${sizeClass} ${FOCUS_RING}`}
      >
        {single ? (
          <span
            className="min-w-5 rounded-full px-1.5 text-center text-[11px] font-bold leading-5 tabular-nums"
            style={resolveRouteBadgeColors(
              single.route_color,
              single.route_text_color,
              dark,
              '5f6368',
            )}
          >
            {single.route_code}
          </span>
        ) : (
          <span className="whitespace-nowrap pl-1 tabular-nums">
            {pickedRoutes.length} rute
          </span>
        )}
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    )
  }

  /** Renders route and stop search suggestions for both desktop and mobile views. */
  const renderResults = (maxHeightClass: string) => (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="Hasil pencarian halte, stasiun, dan rute"
      className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 ${maxHeightClass}`}
    >
      {!trimmed && pickedRoutes.length > 0 && onClearRoutes && (
        <div className="mb-1 flex items-center justify-between gap-2 border-b border-[var(--line)] px-3 pb-2.5 pt-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--ink-soft)]">
              Filter aktif
            </span>
            {pickedRoutes.slice(0, 3).map((route) => (
              <span
                key={route.route_code}
                className="min-w-5 rounded-md px-1.5 text-center text-[11px] font-bold leading-5 tabular-nums"
                style={resolveRouteBadgeColors(
                  route.route_color,
                  route.route_text_color,
                  dark,
                  '5f6368',
                )}
              >
                {route.route_code}
              </span>
            ))}
            {pickedRoutes.length > 3 && (
              <span className="text-xs font-semibold text-[var(--ink-soft)] tabular-nums">
                +{pickedRoutes.length - 3}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              onClearRoutes()
              setQuery('')
              setActiveIndex(0)
              onClose()
              inputRef.current?.blur()
            }}
            className={`min-h-9 shrink-0 cursor-pointer rounded-full bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-on-soft)] transition-[filter] duration-150 hover:brightness-95 ${FOCUS_RING}`}
          >
            Tampilkan semua
          </button>
        </div>
      )}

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
                id={`${listId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={active}
                data-search-index={idx}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => choose(entries[idx])}
                className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                  active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--field)]'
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
                  {buses}{' '}
                  {route.mode === 'lrt' ||
                  route.mode === 'mrt' ||
                  route.mode === 'krl' ||
                  route.mode === 'whoosh'
                    ? 'kereta'
                    : 'bus'}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {trimmed && matchedStops.length > 0 && (
        <div>
          <p className="m-0 px-3 pb-1 pt-2 text-xs font-semibold text-[var(--ink-soft)]">
            Halte &amp; Stasiun
          </p>
          {matchedStops.map((stop, i) => {
            const idx = matchedRoutes.length + i
            const active = idx === activeIndex
            const isHalte = stop.type === 'halte'
            const isLrt = stop.type === 'lrt_station'
            const isMrt = stop.type === 'mrt_station'
            const isTrain = stop.type === 'train_station'
            const isWhoosh =
              isTrain && (stop.operator ?? '').toLowerCase().includes('whoosh')
            const railBadge = isMrt
              ? resolveRouteBadgeColors('CA2047', 'FFFFFF', dark)
              : isWhoosh
                ? resolveRouteBadgeColors('C7202B', 'FFFFFF', dark)
                : isTrain
                  ? resolveRouteBadgeColors('E3222B', 'FFFFFF', dark)
                  : undefined
            const mrtElevation =
              stop.elevation === 'elevated'
                ? ' · Layang'
                : stop.elevation === 'underground'
                  ? ' · Bawah Tanah'
                  : ''
            return (
              <button
                key={entries[idx].key}
                id={`${listId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={active}
                data-search-index={idx}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => choose(entries[idx])}
                className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                  active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--field)]'
                } ${FOCUS_RING}`}
              >
                <span
                  aria-hidden="true"
                  style={railBadge}
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    railBadge
                      ? ''
                      : isLrt
                        ? dark
                          ? 'bg-[#e2e8f0] text-[#0f172a]'
                          : 'bg-[#1f2937] text-white'
                        : isHalte
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'border border-[var(--line)] bg-[var(--field)] text-[var(--ink-soft)]'
                  }`}
                >
                  {isMrt
                    ? 'M'
                    : isWhoosh
                      ? 'W'
                      : isTrain
                        ? 'K'
                        : isLrt
                          ? 'L'
                          : isHalte
                            ? 'H'
                            : 'B'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {stop.name}
                  </span>
                  <span className="block text-xs text-[var(--ink-soft)]">
                    {isMrt
                      ? `Stasiun MRT · ${stop.operator || 'MRT Jakarta'}${mrtElevation}`
                      : isWhoosh
                        ? `Stasiun Whoosh · ${stop.operator || 'Whoosh'}`
                        : isTrain
                          ? `Stasiun KRL · ${stop.operator || 'KRL Commuter Line'}`
                          : isLrt
                            ? `Stasiun LRT · ${stop.operator || `${stop.routes.length} koridor`}`
                            : `${isHalte ? 'Halte BRT' : 'Halte bus'} · ${stop.routes.length} rute`}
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
            ? 'Memuat daftar halte dan stasiun…'
            : 'Tidak ada halte, stasiun, atau rute yang cocok.'}
        </p>
      )}

      {!trimmed && (
        <p className="m-0 border-t border-[var(--line)] px-3 pb-2 pt-3 text-xs text-[var(--ink-soft)]">
          Ketik nama halte/stasiun (misalnya Tosari, Manggarai, Bundaran HI)
          atau kode rute (misalnya 1, CIK, M1, BK, WHOOSH).
        </p>
      )}
    </div>
  )

  const searchIcon = (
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
  )

  const closeIcon = (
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
  )

  const activeOptionId =
    open && entries[activeIndex] ? `${listId}-opt-${activeIndex}` : undefined

  if (!wide) {
    if (!open) return null
    return (
      <div
        className="fade-in fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] md:hidden"
        data-keep-bus-info=""
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeMobile()
        }}
        onKeyDown={onKeyDown}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Cari halte, stasiun, atau rute"
          className="flex max-h-[min(78dvh,34rem)] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow)]"
        >
          <div className="flex items-center gap-2 border-b border-[var(--line)] px-4 py-2.5">
            {searchIcon}
            <input
              ref={inputRef}
              type="text"
              inputMode="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari halte, stasiun, atau rute…"
              aria-label="Kata kunci halte, stasiun, atau rute"
              className="h-11 min-w-0 flex-1 bg-transparent text-base text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:outline-none"
            />
            <button
              type="button"
              onClick={closeMobile}
              aria-label="Tutup pencarian"
              className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors hover:bg-[var(--field)] hover:text-[var(--ink)] ${FOCUS_RING}`}
            >
              {closeIcon}
            </button>
          </div>

          {renderResults('')}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      data-keep-bus-info=""
      onKeyDown={onKeyDown}
      className={`@container pointer-events-none absolute inset-x-0 top-0 hidden md:block ${open ? 'z-30' : 'z-10'}`}
    >
      <div
        className={`pl-6 ${open ? 'pt-6' : 'pt-[5.25rem] @min-[580px]:pt-6'}`}
      >
        {!open && (
          <div className="inline-flex items-center gap-2 @min-[580px]:hidden">
            <button
              type="button"
              onClick={onOpen}
              aria-label="Cari halte, stasiun, atau rute"
              className={`pointer-events-auto inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--ink)] shadow-[var(--shadow)] transition-colors duration-150 hover:bg-[var(--field)] ${FOCUS_RING}`}
            >
              {searchIcon}
              Cari
            </button>
            {renderClearChip('h-10 pl-2 pr-3 shadow-[var(--shadow)]')}
          </div>
        )}

        <div
          className={`pointer-events-auto overflow-hidden rounded-[24px] border bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow)] transition-colors duration-150 ${
            open
              ? 'w-[min(22rem,calc(100cqi-3rem))] border-[var(--line)] @min-[580px]:w-[clamp(14rem,calc(100cqi-20.5rem),22rem)]'
              : 'hidden w-[clamp(14rem,calc(100cqi-20.5rem),22rem)] border-[var(--line)]/60 @min-[580px]:block'
          }`}
        >
          <div className="flex h-12 items-center gap-2 pl-4 pr-2">
            {searchIcon}
            {!query && renderClearChip('h-7 pl-1 pr-2')}
            <input
              ref={inputRef}
              type="text"
              inputMode="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              value={query}
              onFocus={() => {
                if (!open) onOpen()
              }}
              onChange={(e) => {
                setQuery(e.target.value)
                if (!open) onOpen()
              }}
              placeholder="Cari halte, stasiun, atau rute…"
              aria-label="Cari halte, stasiun, atau rute"
              className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink)] placeholder:text-[var(--ink-soft)] focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setActiveIndex(0)
                  inputRef.current?.focus()
                }}
                aria-label="Hapus pencarian"
                className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors hover:bg-[var(--field)] hover:text-[var(--ink)] ${FOCUS_RING}`}
              >
                {closeIcon}
              </button>
            ) : open ? (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  inputRef.current?.blur()
                }}
                aria-label="Tutup pencarian"
                className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors hover:bg-[var(--field)] hover:text-[var(--ink)] ${FOCUS_RING}`}
              >
                {closeIcon}
              </button>
            ) : (
              <kbd className="mr-2 hidden h-6 min-w-6 shrink-0 items-center justify-center rounded-md border border-[var(--line)] bg-[var(--field)] px-1.5 font-sans text-xs font-semibold text-[var(--ink-soft)] lg:inline-flex">
                /
              </kbd>
            )}
          </div>

          {open && (
            <div className="fade-in flex flex-col border-t border-[var(--line)]">
              {renderResults('max-h-[min(65dvh,28rem)]')}
            </div>
          )}
        </div>
      </div>
    </div>
  )
})
