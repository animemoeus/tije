import { useCallback, useEffect, useMemo, useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { DEFAULT_TYPES } from '#/api'
import { SITE_URL, buildMapSeo, buildStructuredData } from '#/seo'
import { RouteMap } from '../components/RouteMap'

// Types shown when the URL has no ?type.
const DEFAULT_TYPE = DEFAULT_TYPES.join(',')
// localStorage key of the last filter, so the map reopens the way it was left.
const SAVED = 'tije.filter'

type Search = { type?: string; rute?: string; halte?: 'off' }

/** A non-empty search value as text; the router turns `?rute=9` into the number 9. */
function text(v: unknown) {
  if (typeof v === 'string') return v || undefined
  return typeof v === 'number' ? String(v) : undefined
}

/** Keeps the known filter keys from a parsed URL or a saved filter. */
function toSearch(s: Record<string, unknown>): Search {
  return {
    type: text(s.type),
    rute: text(s.rute),
    halte: s.halte === 'off' ? 'off' : undefined,
  }
}

/** The filter saved by an earlier visit, or null when there is none. */
function savedSearch(): Search | null {
  try {
    const s = toSearch(JSON.parse(localStorage.getItem(SAVED) ?? '{}'))
    return s.type || s.rute || s.halte ? s : null
  } catch {
    // Storage can be blocked or hold junk; the default filter is fine then.
    return null
  }
}

export const Route = createFileRoute('/')({
  // ?type=BRT,Mikrotrans lists the types; no param means DEFAULT_TYPE and
  // 'all' is the explicit "all routes" choice. ?rute=1,9 narrows the map to
  // those routes, and ?halte=off hides the stops.
  validateSearch: toSearch,
  loaderDeps: ({ search }) => ({ type: search.type, rute: search.rute }),
  head: ({ match }) => {
    const seo = buildMapSeo(match.search)
    return {
      meta: [
        { title: seo.title },
        { name: 'description', content: seo.description },
        { property: 'og:title', content: seo.ogTitle },
        { property: 'og:description', content: seo.ogDescription },
        { name: 'twitter:title', content: seo.ogTitle },
        { name: 'twitter:description', content: seo.ogDescription },
      ],
      links: [{ rel: 'canonical', href: `${SITE_URL}/` }],
      scripts: [
        {
          type: 'application/ld+json',
          children: buildStructuredData(),
        },
      ],
    }
  },
  component: App,
})

/**
 * The map page. The filter lives in the URL, so a link shares it, and in
 * localStorage, so opening the app without one brings the last filter back.
 */
function App() {
  const search = Route.useSearch()
  const { type = DEFAULT_TYPE, rute = '', halte } = search
  const navigate = Route.useNavigate()
  const restored = useRef(false)

  useEffect(() => {
    if (!restored.current) {
      restored.current = true
      const saved =
        !search.type && !search.rute && !search.halte && savedSearch()
      if (saved) {
        navigate({ search: saved, replace: true })
        return
      }
    }
    try {
      localStorage.setItem(SAVED, JSON.stringify(search))
    } catch {
      // Not saved; the URL still holds the filter for this visit.
    }
  }, [search])

  /** Changes part of the filter, keeping the rest. */
  const set = useCallback(
    (patch: Search) =>
      navigate({ search: (s) => ({ ...s, ...patch }), replace: true }),
    [navigate],
  )

  const types = useMemo(
    () => (type === 'all' ? [] : type.split(',').filter(Boolean)),
    [type],
  )
  const routes = useMemo(() => rute.split(',').filter(Boolean), [rute])
  /** Updates the selected service types in the URL filter. */
  const onTypesChange = useCallback(
    (t: Array<string>) => {
      const joined = t.join(',')
      set({ type: joined === DEFAULT_TYPE ? undefined : joined || 'all' })
    },
    [set],
  )
  /** Updates the selected route codes in the URL filter. */
  const onRoutesChange = useCallback(
    (r: Array<string>) => set({ rute: r.join(',') || undefined }),
    [set],
  )
  /** Toggles stop visibility in the URL filter. */
  const onShowStopsChange = useCallback(
    (on: boolean) => set({ halte: on ? undefined : 'off' }),
    [set],
  )

  return (
    <main className="h-dvh">
      <RouteMap
        types={types}
        onTypesChange={onTypesChange}
        routes={routes}
        onRoutesChange={onRoutesChange}
        showStops={halte !== 'off'}
        onShowStopsChange={onShowStopsChange}
      />
    </main>
  )
}
