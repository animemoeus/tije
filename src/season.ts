import type { UiTone } from '#/mapTime'

export const DEFAULT_THEME_COLOR = '#ffffff'
export const CHRISTMAS_THEME_COLOR = '#fffdfa'
export const DARK_THEME_COLOR = '#18202b'
export const DARK_CHRISTMAS_THEME_COLOR = '#17201c'

/** Checks whether the given local date falls in December 1 through January 15. */
export function isChristmasSeason(date: Date = new Date()): boolean {
  const month = date.getMonth()
  return month === 11 || (month === 0 && date.getDate() <= 15)
}

/** Returns the browser theme-color meta value matching polarity and season. */
export function themeColorFor(tone: UiTone, christmas: boolean): string {
  if (tone === 'dark') {
    return christmas ? DARK_CHRISTMAS_THEME_COLOR : DARK_THEME_COLOR
  }
  return christmas ? CHRISTMAS_THEME_COLOR : DEFAULT_THEME_COLOR
}

/** Applies the resolved light or dark theme polarity to the document root and theme-color meta. */
export function applyDocumentTheme(
  tone: UiTone,
  christmas = isChristmasSeason(),
): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = tone
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', themeColorFor(tone, christmas))
  }
}

// Inline script run before paint so seasonal and saved dark tokens apply without a flash.
// Falls back to the legacy tije.theme key when tije.mapMode has not been saved yet.
// It owns meta[name="theme-color"] because React 19 keys hydrated meta tags by
// content and inserts a second tag if the attribute changes before hydration.
export const SEASON_INIT_SCRIPT = `(function(){var d=new Date(),m=d.getMonth(),c=m===11||(m===0&&d.getDate()<=15),k='light';try{var v=localStorage.getItem('tije.mapMode');if(v==='night'){k='dark';}else if(v==='auto'){var n=d.getHours()*60+d.getMinutes();if(n<345||n>=1065)k='dark';}else if(!v&&localStorage.getItem('tije.theme')==='dark'){k='dark';}}catch(e){}document.documentElement.dataset.theme=k;if(c)document.documentElement.dataset.season='christmas';var t=document.querySelector('meta[name="theme-color"]');if(!t&&document.head){t=document.createElement('meta');t.setAttribute('name','theme-color');document.head.appendChild(t);}if(t)t.setAttribute('content',k==='dark'?(c?'${DARK_CHRISTMAS_THEME_COLOR}':'${DARK_THEME_COLOR}'):(c?'${CHRISTMAS_THEME_COLOR}':'${DEFAULT_THEME_COLOR}'));})()`
