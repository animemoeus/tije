import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { TanStackRouterDevtoolsPanel } from '@tanstack/react-router-devtools'
import { TanStackDevtools } from '@tanstack/react-devtools'

import appCss from '../styles.css?url'
import { SEASON_INIT_SCRIPT } from '#/season'
import {
  DEFAULT_DESCRIPTION,
  DEFAULT_OG_DESCRIPTION,
  DEFAULT_OG_TITLE,
  DEFAULT_TITLE,
  OG_IMAGE_ALT,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_URL,
  OG_IMAGE_WIDTH,
  SITE_NAME,
  SITE_URL,
} from '#/seo'

export const Route = createRootRoute({
  head: ({ matches }) => {
    const isNotFound = matches.some(
      (match) => match.status === 'notFound' || match._notFound,
    )

    const baseMeta = [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      // Installable from the browser menu ("Add to Home Screen") and opened
      // without browser chrome; iOS reads its own meta tags for that.
      // theme-color is managed by SEASON_INIT_SCRIPT so React 19 does not add
      // a duplicate tag after the seasonal color is applied before hydration.
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
      { name: 'apple-mobile-web-app-title', content: SITE_NAME },
      { name: 'application-name', content: SITE_NAME },
    ]

    const seoMeta = isNotFound
      ? [
          { title: 'Halaman Tidak Ditemukan | Tije' },
          { name: 'robots', content: 'noindex, nofollow' },
        ]
      : [
          { title: DEFAULT_TITLE },
          { name: 'description', content: DEFAULT_DESCRIPTION },
          {
            name: 'keywords',
            content:
              'transjakarta live, lacak bus transjakarta, posisi bus real-time, tracking transjakarta, peta transjakarta, rute transjakarta, halte transjakarta, koridor transjakarta, mikrotrans, jaklingko',
          },
          { name: 'author', content: 'Arter Tendean' },
          {
            name: 'robots',
            content: 'index, follow, max-image-preview:large, max-snippet:-1',
          },
          { property: 'og:type', content: 'website' },
          { property: 'og:site_name', content: SITE_NAME },
          { property: 'og:locale', content: 'id_ID' },
          { property: 'og:url', content: `${SITE_URL}/` },
          { property: 'og:title', content: DEFAULT_OG_TITLE },
          { property: 'og:description', content: DEFAULT_OG_DESCRIPTION },
          { property: 'og:image', content: OG_IMAGE_URL },
          { property: 'og:image:secure_url', content: OG_IMAGE_URL },
          { property: 'og:image:type', content: 'image/png' },
          { property: 'og:image:width', content: OG_IMAGE_WIDTH },
          { property: 'og:image:height', content: OG_IMAGE_HEIGHT },
          { property: 'og:image:alt', content: OG_IMAGE_ALT },
          { name: 'twitter:card', content: 'summary_large_image' },
          { name: 'twitter:title', content: DEFAULT_OG_TITLE },
          { name: 'twitter:description', content: DEFAULT_OG_DESCRIPTION },
          { name: 'twitter:image', content: OG_IMAGE_URL },
          { name: 'twitter:image:alt', content: OG_IMAGE_ALT },
        ]

    return {
      meta: [...baseMeta, ...seoMeta],
      links: [
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        {
          rel: 'preconnect',
          href: 'https://fonts.gstatic.com',
          crossOrigin: 'anonymous',
        },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap',
        },
        {
          rel: 'stylesheet',
          href: appCss,
        },
        {
          rel: 'icon',
          type: 'image/png',
          sizes: '64x64',
          href: '/favicon.png',
        },
        { rel: 'manifest', href: '/manifest.webmanifest' },
        {
          rel: 'apple-touch-icon',
          sizes: '180x180',
          href: '/apple-touch-icon.png',
        },
      ],
      scripts: [
        {
          children: SEASON_INIT_SCRIPT,
        },
        {
          // Microsoft Clarity analytics
          children: `(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","yxggzxrs1j");`,
        },
        // Google Analytics (gtag.js)
        {
          async: true,
          src: 'https://www.googletagmanager.com/gtag/js?id=G-DTXJCB3P5R',
        },
        {
          children: `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-DTXJCB3P5R');`,
        },
      ],
    }
  },
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
})

/** Page for any URL the router doesn't know, with a way back to the map. */
function NotFound() {
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="m-0 text-4xl font-extrabold tracking-tight">
        Halaman tidak ditemukan
      </h1>
      <Link
        to="/"
        className="flex h-12 items-center bg-[var(--accent)] px-5 font-bold text-[var(--accent-ink)] no-underline"
      >
        Kembali ke peta
      </Link>
    </main>
  )
}

/** Fallback screen shown inside the document shell when a route crashes. */
function RouteError({ reset }: ErrorComponentProps) {
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="m-0 text-3xl font-extrabold tracking-tight">
        Terjadi kesalahan
      </h1>
      <p className="m-0 max-w-sm text-sm text-[var(--ink-soft)]">
        Peta gagal ditampilkan. Coba lagi atau muat ulang halaman.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="flex h-12 cursor-pointer items-center bg-[var(--accent)] px-5 font-bold text-[var(--accent-ink)]"
        >
          Coba lagi
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="flex h-12 cursor-pointer items-center border border-[var(--line)] bg-[var(--surface)] px-5 font-bold text-[var(--ink)]"
        >
          Muat ulang halaman
        </button>
      </div>
    </main>
  )
}

/** Root HTML shell wrapping the app, devtools, and client scripts. */
function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="relative h-dvh overflow-clip font-sans antialiased [overflow-wrap:anywhere] selection:bg-[var(--accent)] selection:text-[var(--accent-ink)]">
        {children}
        <TanStackDevtools
          config={{
            position: 'bottom-right',
          }}
          plugins={[
            {
              name: 'Tanstack Router',
              render: <TanStackRouterDevtoolsPanel />,
            },
          ]}
        />
        <Scripts />
      </body>
    </html>
  )
}
