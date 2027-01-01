import { memo, useCallback, useEffect, useRef } from 'react'
import type { RefObject } from 'react'

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitFullscreenEnabled?: boolean
  webkitExitFullscreen?: () => Promise<void> | void
}

type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
}

const FALLBACK_TIMEOUT_MS = 250

const FOCUS_RING =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

/** Returns false when the browser explicitly disables the Fullscreen API. */
function isFullscreenEnabled(): boolean {
  const doc = document as Partial<WebkitDocument>
  const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled
  return enabled !== false
}

/** Returns the current fullscreen element across standard and webkit APIs. */
function getFullscreenElement(): Element | null {
  const webkitDoc = document as WebkitDocument
  return document.fullscreenElement ?? webkitDoc.webkitFullscreenElement ?? null
}

/**
 * Requests fullscreen for an element using the standard or webkit API.
 * Returns null when the API is unavailable.
 */
function requestElementFullscreen(el: HTMLElement): Promise<void> | null {
  const webkitEl = el as WebkitElement
  try {
    if (typeof el.requestFullscreen === 'function') {
      return el.requestFullscreen()
    }
    if (typeof webkitEl.webkitRequestFullscreen === 'function') {
      const result = webkitEl.webkitRequestFullscreen()
      return result instanceof Promise ? result : Promise.resolve()
    }
  } catch (err) {
    return Promise.reject(err)
  }
  return null
}

/**
 * Exits document fullscreen using the standard or webkit API.
 * Rejections are ignored because the page may already be outside fullscreen.
 */
function exitDocumentFullscreen(): Promise<void> {
  const webkitDoc = document as WebkitDocument
  try {
    if (typeof document.exitFullscreen === 'function') {
      return document.exitFullscreen().catch(() => undefined)
    }
    if (typeof webkitDoc.webkitExitFullscreen === 'function') {
      const result = webkitDoc.webkitExitFullscreen()
      return result instanceof Promise
        ? result.catch(() => undefined)
        : Promise.resolve()
    }
  } catch {
    return Promise.resolve()
  }
  return Promise.resolve()
}

/**
 * Floating desktop button that toggles fullscreen mode for the map container.
 * Uses the Fullscreen API when available and falls back to parent layout state.
 */
export const FullscreenControl = memo(function FullscreenControl({
  targetRef,
  active,
  onActiveChange,
}: {
  targetRef: RefObject<HTMLDivElement | null>
  active: boolean
  onActiveChange: (active: boolean) => void
}) {
  const fallbackRef = useRef(false)
  const requestTokenRef = useRef(0)
  const fallbackTimerRef = useRef<number | null>(null)
  const onActiveChangeRef = useRef(onActiveChange)

  useEffect(() => {
    onActiveChangeRef.current = onActiveChange
  }, [onActiveChange])

  /** Cancels any pending fullscreen request timer and invalidates its token. */
  const cancelPending = useCallback(() => {
    requestTokenRef.current += 1
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current)
      fallbackTimerRef.current = null
    }
  }, [])

  /** Switches to layout-based fullscreen fallback mode. */
  const enterFallback = useCallback(() => {
    cancelPending()
    fallbackRef.current = true
    onActiveChangeRef.current(true)
  }, [cancelPending])

  useEffect(() => {
    // Capture the element now because React can clear refs before cleanup runs.
    const target = targetRef.current

    /** Syncs active state with native fullscreen changes without exiting fallback mode. */
    const onFullscreenChange = () => {
      const current = getFullscreenElement()
      if (current && current === targetRef.current) {
        cancelPending()
        fallbackRef.current = false
        onActiveChangeRef.current(true)
      } else if (!fallbackRef.current) {
        onActiveChangeRef.current(false)
      }
    }

    document.addEventListener('fullscreenchange', onFullscreenChange)
    document.addEventListener('webkitfullscreenchange', onFullscreenChange)
    return () => {
      cancelPending()
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange)
      try {
        if (target && getFullscreenElement() === target) {
          void exitDocumentFullscreen()
        }
      } catch {
        // Ignore teardown errors when the browser already exited fullscreen.
      }
    }
  }, [cancelPending, targetRef])

  useEffect(() => {
    if (!active) return
    /** Exits fallback fullscreen on Escape when no dialog is open. */
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !fallbackRef.current) return
      if (document.querySelector('[role="dialog"]')) return
      cancelPending()
      fallbackRef.current = false
      onActiveChangeRef.current(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, cancelPending])

  /** Toggles native fullscreen on the target element, falling back to fixed layout. */
  const handleClick = () => {
    if (active) {
      cancelPending()
      if (getFullscreenElement() === targetRef.current) {
        void exitDocumentFullscreen()
      } else {
        fallbackRef.current = false
        onActiveChangeRef.current(false)
      }
      return
    }

    const target = targetRef.current
    if (!target) return
    if (!isFullscreenEnabled()) {
      enterFallback()
      return
    }

    cancelPending()
    const token = requestTokenRef.current
    const result = requestElementFullscreen(target)
    if (!result) {
      enterFallback()
      return
    }

    /** Activates native state if fullscreen took effect, otherwise enters fallback. */
    const settleFallback = () => {
      fallbackTimerRef.current = null
      if (requestTokenRef.current !== token) return
      if (getFullscreenElement() === target) {
        fallbackRef.current = false
        onActiveChangeRef.current(true)
      } else {
        enterFallback()
      }
    }

    // Some embedded webviews leave the fullscreen promise unsettled indefinitely.
    fallbackTimerRef.current = window.setTimeout(
      settleFallback,
      FALLBACK_TIMEOUT_MS,
    )

    result
      .then(() => {
        if (requestTokenRef.current !== token) return
        if (fallbackTimerRef.current !== null) {
          window.clearTimeout(fallbackTimerRef.current)
          fallbackTimerRef.current = null
        }
        if (getFullscreenElement() === target) {
          fallbackRef.current = false
          onActiveChangeRef.current(true)
          return
        }
        // Wait one tick so a queued fullscreenchange event can settle first.
        fallbackTimerRef.current = window.setTimeout(settleFallback, 0)
      })
      .catch(() => {
        if (requestTokenRef.current !== token) return
        enterFallback()
      })
  }

  const label = active ? 'Keluar layar penuh' : 'Masuk layar penuh'

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      data-keep-bus-info=""
      className={`fade-in absolute bottom-[15.75rem] right-6 z-[5] flex h-12 w-12 cursor-pointer items-center justify-center rounded-full shadow-[var(--shadow)] transition-[scale,background-color] duration-150 active:scale-95 max-md:hidden ${
        active
          ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
          : 'bg-[var(--surface)] text-[var(--ink-soft)] hover:bg-[var(--field)] hover:text-[var(--ink)]'
      } ${FOCUS_RING}`}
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
        <path
          d={
            active
              ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5'
              : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
          }
        />
      </svg>
    </button>
  )
})
