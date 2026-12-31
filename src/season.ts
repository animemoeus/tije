export const DEFAULT_THEME_COLOR = '#ffffff'
export const CHRISTMAS_THEME_COLOR = '#fffdfa'

/** Checks whether the given local date falls in December 1 through January 15. */
export function isChristmasSeason(date: Date = new Date()): boolean {
  const month = date.getMonth()
  return month === 11 || (month === 0 && date.getDate() <= 15)
}

// Inline script run before paint so seasonal tokens apply without a flash.
// It owns meta[name="theme-color"] because React 19 keys hydrated meta tags by
// content and inserts a second tag if the attribute changes before hydration.
export const SEASON_INIT_SCRIPT = `(function(){var d=new Date(),m=d.getMonth(),c=m===11||(m===0&&d.getDate()<=15);if(c)document.documentElement.dataset.season='christmas';var t=document.querySelector('meta[name="theme-color"]');if(!t&&document.head){t=document.createElement('meta');t.setAttribute('name','theme-color');document.head.appendChild(t);}if(t)t.setAttribute('content',c?'${CHRISTMAS_THEME_COLOR}':'${DEFAULT_THEME_COLOR}');})()`
