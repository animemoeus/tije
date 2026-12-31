import { useEffect, useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { DEFAULT_LRT_OPERATORS } from '#/api'
import {
  DEFAULT_LRT_KEYWORDS,
  LRT_OG_IMAGE_ALT,
  LRT_OG_IMAGE_URL,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  SITE_NAME,
  SITE_URL,
  buildLrtSeo,
  buildLrtStructuredData,
} from '#/seo'
import { LrtMap } from '../components/LrtMap'

// Operators shown when the URL has no ?operator.
const DEFAULT_OPERATOR = DEFAULT_LRT_OPERATORS.join(',')
// Separate localStorage key so LRT filters never touch Transjakarta's saved state.
const SAVED = 'tije.lrt.filter'

type LrtSearch = { operator?: string; rute?: string; stasiun?: 'off' }

/** A non-empty search value as text; the router may parse numeric codes as numbers. */
function text(v: unknown) {
  if (typeof v === 'string') return v || undefined
  return typeof v === 'number' ? String(v) : undefined
}

/** Keeps the known LRT filter keys from a parsed URL or a saved filter. */
function toSearch(s: Record<string, unknown>): LrtSearch {
  return {
    operator: text(s.operator),
    rute: text(s.rute),
    stasiun: s.stasiun === 'off' ? 'off' : undefined,
  }
}

/** Returns the filter saved by an earlier LRT visit, or null when none exists. */
function savedSearch(): LrtSearch | null {
  try {
    const s = toSearch(JSON.parse(localStorage.getItem(SAVED) ?? '{}'))
    return s.operator || s.rute || s.stasiun ? s : null
  } catch {
    // Storage can be blocked or hold invalid JSON; fall back to defaults.
    return null
  }
}

export const Route = createFileRoute('/lrt')({
  validateSearch: toSearch,
  loaderDeps: ({ search }) => ({
    operator: search.operator,
    rute: search.rute,
  }),
  head: ({ match }) => {
    const seo = buildLrtSeo(match.search)
    return {
      meta: [
        { title: seo.title },
        { name: 'description', content: seo.description },
        { name: 'keywords', content: DEFAULT_LRT_KEYWORDS },
        { name: 'author', content: 'Arter Tendean' },
        { name: 'robots', content: 'index, follow' },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: SITE_NAME },
        { property: 'og:locale', content: 'id_ID' },
        { property: 'og:url', content: `${SITE_URL}/lrt` },
        { property: 'og:title', content: seo.ogTitle },
        { property: 'og:description', content: seo.ogDescription },
        { property: 'og:image', content: LRT_OG_IMAGE_URL },
        { property: 'og:image:secure_url', content: LRT_OG_IMAGE_URL },
        { property: 'og:image:type', content: 'image/png' },
        { property: 'og:image:width', content: OG_IMAGE_WIDTH },
        { property: 'og:image:height', content: OG_IMAGE_HEIGHT },
        { property: 'og:image:alt', content: LRT_OG_IMAGE_ALT },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:title', content: seo.ogTitle },
        { name: 'twitter:description', content: seo.ogDescription },
        { name: 'twitter:image', content: LRT_OG_IMAGE_URL },
        { name: 'twitter:image:alt', content: LRT_OG_IMAGE_ALT },
      ],
      links: [{ rel: 'canonical', href: `${SITE_URL}/lrt` }],
      scripts: [
        {
          type: 'application/ld+json',
          children: buildLrtStructuredData(),
        },
      ],
    }
  },
  component: LrtPage,
})

/**
 * Experimental LRT map page. Filters live in the URL so links stay shareable
 * and in localStorage under a separate key from Transjakarta.
 */
function LrtPage() {
  const search = Route.useSearch()
  const { operator = DEFAULT_OPERATOR, rute = '', stasiun } = search
  const navigate = Route.useNavigate()
  const restored = useRef(false)

  useEffect(() => {
    if (!restored.current) {
      restored.current = true
      const saved =
        !search.operator && !search.rute && !search.stasiun && savedSearch()
      if (saved) {
        navigate({ search: saved, replace: true })
        return
      }
    }
    try {
      localStorage.setItem(SAVED, JSON.stringify(search))
    } catch {
      // Ignore storage errors; the URL still preserves the active filter.
    }
  }, [search])

  /** Updates part of the LRT filter while keeping the remaining query keys. */
  const set = (patch: LrtSearch) =>
    navigate({ search: (s) => ({ ...s, ...patch }), replace: true })

  return (
    <main className="h-dvh">
      <LrtMap
        operators={
          operator === 'all' ? [] : operator.split(',').filter(Boolean)
        }
        onOperatorsChange={(ops) => {
          const joined = ops.join(',')
          set({
            operator: joined === DEFAULT_OPERATOR ? undefined : joined || 'all',
          })
        }}
        routes={rute.split(',').filter(Boolean)}
        onRoutesChange={(r) => set({ rute: r.join(',') || undefined })}
        showStations={stasiun !== 'off'}
        onShowStationsChange={(on) => set({ stasiun: on ? undefined : 'off' })}
      />
    </main>
  )
}
