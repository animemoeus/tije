export const SITE_URL = 'https://tije.info'
export const SITE_NAME = 'Tije'
export const OG_IMAGE_URL = `${SITE_URL}/og-image.png`
export const OG_IMAGE_WIDTH = '1200'
export const OG_IMAGE_HEIGHT = '630'
export const OG_IMAGE_ALT =
  'Peta live Tije menampilkan rute bus Transjakarta serta koridor MRT Jakarta, LRT Jakarta/Jabodebek, KRL Commuter Line, dan Whoosh lengkap dengan posisi kendaraan dan detail perjalanan'

export const DEFAULT_TITLE =
  'Transjakarta, MRT, LRT & Kereta Api Live – Lacak Bus dan Kereta Real-Time | Tije'
export const DEFAULT_OG_TITLE =
  'Transjakarta, MRT, LRT & Kereta Api Live – Lacak Bus dan Kereta Real-Time'
export const DEFAULT_DESCRIPTION =
  'Lacak posisi bus Transjakarta (BRT, Integrasi, Mikrotrans) serta estimasi posisi MRT Jakarta (M1), LRT Jakarta, LRT Jabodebek, KRL Commuter Line, dan Whoosh dalam satu peta, lengkap dengan jalur, halte, stasiun, dan ETA.'
export const DEFAULT_OG_DESCRIPTION =
  'Pantau bus Transjakarta serta MRT Jakarta (M1), LRT Jakarta, LRT Jabodebek, KRL Commuter Line, dan Whoosh dalam satu peta, lengkap dengan jalur, halte, stasiun, dan estimasi kedatangan.'

// Keep in sync with DEFAULT_TYPES in src/api.ts.
const DEFAULT_TYPE_PARAM = 'BRT,Angkutan Umum Integrasi'

type MapSeoInput = {
  type?: string
  rute?: string
}

type MapSeo = {
  title: string
  description: string
  ogTitle: string
  ogDescription: string
}

/** Splits a comma-separated search param into unique non-empty values. */
function splitParam(value?: string): Array<string> {
  if (!value) return []
  return Array.from(
    new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

/** Formats up to three items in a readable Indonesian list label. */
function formatLabelList(items: Array<string>): string {
  if (items.length <= 3) return items.join(', ')
  return `${items.slice(0, 3).join(', ')} +${items.length - 3} lainnya`
}

/** Builds page and social preview metadata for the map route from URL filters. */
export function buildMapSeo(search?: MapSeoInput): MapSeo {
  const routes = splitParam(search?.rute)
  if (routes.length > 0) {
    const label = formatLabelList(routes)
    const ogTitle = `Rute ${label} – Transjakarta, MRT & LRT Live`
    const description = `Pantau posisi bus Transjakarta dan kereta MRT atau LRT rute ${label} secara langsung di peta Jakarta, lengkap dengan jalur, halte, dan stasiun.`
    return {
      title: `${ogTitle} | ${SITE_NAME}`,
      description,
      ogTitle,
      ogDescription: description,
    }
  }

  const rawType = search?.type?.trim()
  if (rawType && rawType !== 'all' && rawType !== DEFAULT_TYPE_PARAM) {
    const types = splitParam(rawType)
    if (types.length > 0) {
      const label = formatLabelList(types)
      const ogTitle = `${label} Live – Peta Transjakarta, MRT & LRT`
      const description = `Pantau posisi layanan ${label} di peta Jakarta, lengkap dengan jalur rute, halte, dan stasiun.`
      return {
        title: `${ogTitle} | ${SITE_NAME}`,
        description,
        ogTitle,
        ogDescription: description,
      }
    }
  }

  return {
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    ogTitle: DEFAULT_OG_TITLE,
    ogDescription: DEFAULT_OG_DESCRIPTION,
  }
}

/** Serializes factual WebSite and WebApplication JSON-LD for the homepage. */
export function buildStructuredData(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        name: 'Tije – Transjakarta, MRT & LRT Live',
        alternateName: 'Info Tije',
        url: `${SITE_URL}/`,
        inLanguage: 'id-ID',
        description: DEFAULT_DESCRIPTION,
      },
      {
        '@type': 'WebApplication',
        '@id': `${SITE_URL}/#app`,
        name: SITE_NAME,
        alternateName: 'Transjakarta, MRT & LRT Live',
        url: `${SITE_URL}/`,
        applicationCategory: 'TravelApplication',
        operatingSystem: 'All',
        browserRequirements: 'Requires JavaScript and WebGL',
        inLanguage: 'id-ID',
        isAccessibleForFree: true,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'IDR',
        },
        image: OG_IMAGE_URL,
        screenshot: OG_IMAGE_URL,
        description: DEFAULT_DESCRIPTION,
        author: {
          '@type': 'Person',
          name: 'Arter Tendean',
          email: 'mailto:arter@tije.info',
        },
        areaServed: [
          { '@type': 'City', name: 'Jakarta', addressCountry: 'ID' },
          {
            '@type': 'AdministrativeArea',
            name: 'Jabodebek',
            addressCountry: 'ID',
          },
        ],
        featureList: [
          'Pelacakan posisi bus Transjakarta real-time di peta Jakarta',
          'Estimasi posisi MRT Jakarta (M1), LRT Jakarta (LRTJ), LRT Jabodebek (BK, CB), KRL Commuter Line (BOG, NAM, CIK, RAN, TAN, TP), dan Whoosh berbasis jadwal GTFS dan kalibrasi PID Kemenhub',
          'Filter layanan BRT, Angkutan Umum Integrasi, Mikrotrans, Transjabodetabek, Royaltrans, Rusun, Bus Wisata, MRT Jakarta, LRT Jakarta, LRT Jabodebek, KRL Commuter Line, dan Whoosh',
          'Pencarian halte, stasiun MRT/LRT/KRL/Whoosh, kode rute, serta estimasi kedatangan stasiun',
        ],
      },
    ],
  })
}
