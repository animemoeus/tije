export const DEFAULT_THEME_COLOR = '#ffffff'
export const CHRISTMAS_THEME_COLOR = '#fffdfa'
export const DARK_THEME_COLOR = '#18202b'
export const DARK_CHRISTMAS_THEME_COLOR = '#17201c'
export const THEME_STORAGE_KEY = 'tije.theme'

/** Theme mode used by the map UI and basemap. */
export type ThemeMode = 'light' | 'dark'

/** Checks whether the given local date falls in December 1 through January 15. */
export function isChristmasSeason(date: Date = new Date()): boolean {
  const month = date.getMonth()
  return month === 11 || (month === 0 && date.getDate() <= 15)
}

/** Returns the browser theme-color value for a theme and season pair. */
function themeColorFor(theme: ThemeMode, christmas: boolean): string {
  if (theme === 'dark') {
    return christmas ? DARK_CHRISTMAS_THEME_COLOR : DARK_THEME_COLOR
  }
  return christmas ? CHRISTMAS_THEME_COLOR : DEFAULT_THEME_COLOR
}

/** Reads the saved theme preference from localStorage, defaulting to light. */
export function getSavedTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light'
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

/** Applies the theme mode to the document, meta theme-color, and localStorage. */
export function applyTheme(theme: ThemeMode): void {
  if (typeof document === 'undefined') return
  const christmas = isChristmasSeason()
  document.documentElement.dataset.theme = theme
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', themeColorFor(theme, christmas))
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Storage may be blocked or full in private browsing modes.
  }
}

// Inline script run before paint so seasonal and dark tokens apply without a flash.
// It owns meta[name="theme-color"] because React 19 keys hydrated meta tags by
// content and inserts a second tag if the attribute changes before hydration.
export const SEASON_INIT_SCRIPT = `(function(){var d=new Date(),m=d.getMonth(),c=m===11||(m===0&&d.getDate()<=15),k='light';try{if(localStorage.getItem('${THEME_STORAGE_KEY}')==='dark')k='dark';}catch(e){}document.documentElement.dataset.theme=k;if(c)document.documentElement.dataset.season='christmas';var t=document.querySelector('meta[name="theme-color"]');if(!t&&document.head){t=document.createElement('meta');t.setAttribute('name','theme-color');document.head.appendChild(t);}if(t)t.setAttribute('content',k==='dark'?(c?'${DARK_CHRISTMAS_THEME_COLOR}':'${DARK_THEME_COLOR}'):(c?'${CHRISTMAS_THEME_COLOR}':'${DEFAULT_THEME_COLOR}'));})()`
