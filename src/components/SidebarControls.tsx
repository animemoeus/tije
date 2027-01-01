import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'

export const SIDEBAR_DEFAULT = 384
export const SIDEBAR_MIN = 280
export const SIDEBAR_MAX = 560
export const SIDEBAR_STEP = 16
export const SIDEBAR_STEP_LARGE = 48
export const SIDEBAR_STORAGE_KEY = 'tije.sidebar'

export type SidebarPrefs = {
  width: number
  hidden: boolean
}

type DragState = {
  pointerId: number
  startX: number
  startWidth: number
  pendingWidth: number
  lastWidth: number
  rafId: number
  prevCursor: string
  prevUserSelect: string
}

/**
 * Returns the maximum allowed desktop sidebar width for a given viewport width.
 */
export function maxSidebarWidth(viewportWidth: number): number {
  return Math.min(
    SIDEBAR_MAX,
    Math.max(SIDEBAR_MIN, Math.floor(viewportWidth * 0.5)),
  )
}

/**
 * Clamps a requested sidebar width to the valid range for the current viewport.
 */
export function clampSidebarWidth(
  width: number,
  viewportWidth: number,
): number {
  return Math.min(
    maxSidebarWidth(viewportWidth),
    Math.max(SIDEBAR_MIN, Math.round(width)),
  )
}

/**
 * Loads saved desktop sidebar preferences from localStorage, falling back to
 * defaults when storage is unavailable or contains invalid values.
 */
export function loadSidebarPrefs(viewportWidth: number): SidebarPrefs {
  const fallbackWidth = clampSidebarWidth(SIDEBAR_DEFAULT, viewportWidth)
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY)
    if (!raw) return { width: fallbackWidth, hidden: false }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return { width: fallbackWidth, hidden: false }
    }
    const obj = parsed as { width?: unknown; hidden?: unknown }
    const width =
      typeof obj.width === 'number' && Number.isFinite(obj.width)
        ? clampSidebarWidth(obj.width, viewportWidth)
        : fallbackWidth
    const hidden = typeof obj.hidden === 'boolean' ? obj.hidden : false
    return { width, hidden }
  } catch {
    return { width: fallbackWidth, hidden: false }
  }
}

/**
 * Saves desktop sidebar preferences to localStorage, ignoring storage errors.
 */
export function saveSidebarPrefs(prefs: SidebarPrefs): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Storage may be disabled or full in private browsing modes.
  }
}

/**
 * Vertical drag and keyboard handle placed between the desktop sidebar and the
 * map container so the panel can be resized without clipping inside the aside.
 */
export const SidebarResizeHandle = memo(function SidebarResizeHandle({
  width,
  maxWidth,
  hidden,
  onWidthChange,
  onWidthCommit,
  onDragStateChange,
  onReset,
}: {
  width: number
  maxWidth: number
  hidden: boolean
  onWidthChange: (width: number) => void
  onWidthCommit: (width: number) => void
  onDragStateChange: (dragging: boolean) => void
  onReset: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<DragState | null>(null)
  const onWidthChangeRef = useRef(onWidthChange)
  const onWidthCommitRef = useRef(onWidthCommit)
  const onDragStateChangeRef = useRef(onDragStateChange)

  onWidthChangeRef.current = onWidthChange
  onWidthCommitRef.current = onWidthCommit
  onDragStateChangeRef.current = onDragStateChange

  /** Cancels any active drag, restores body styles, and optionally commits the width. */
  const endDrag = useCallback((commit: boolean) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.rafId !== 0) cancelAnimationFrame(drag.rafId)
    document.body.style.cursor = drag.prevCursor
    document.body.style.userSelect = drag.prevUserSelect
    const finalWidth = drag.pendingWidth
    if (finalWidth !== drag.lastWidth) {
      onWidthChangeRef.current(finalWidth)
    }
    if (commit && finalWidth !== drag.startWidth) {
      onWidthCommitRef.current(finalWidth)
    }
    setDragging(false)
    onDragStateChangeRef.current(false)
  }, [])

  useEffect(() => {
    if (hidden) endDrag(false)
  }, [hidden, endDrag])

  useEffect(() => {
    return () => endDrag(false)
  }, [endDrag])

  /** Starts a primary pointer drag and captures subsequent events on the separator. */
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: width,
      pendingWidth: width,
      lastWidth: width,
      rafId: 0,
      prevCursor: document.body.style.cursor,
      prevUserSelect: document.body.style.userSelect,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    setDragging(true)
    onDragStateChangeRef.current(true)
  }

  /** Throttles sidebar width updates to animation frames during pointer drag. */
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const next = clampSidebarWidth(
      drag.startWidth + (e.clientX - drag.startX),
      window.innerWidth,
    )
    if (next === drag.pendingWidth) return
    drag.pendingWidth = next
    if (drag.rafId !== 0) return
    drag.rafId = requestAnimationFrame(() => {
      const active = dragRef.current
      if (!active) return
      active.rafId = 0
      if (active.pendingWidth === active.lastWidth) return
      active.lastWidth = active.pendingWidth
      onWidthChangeRef.current(active.pendingWidth)
    })
  }

  /** Finishes pointer drag on release, cancel, or lost capture. */
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    endDrag(true)
  }

  /** Resizes or resets the desktop sidebar from keyboard navigation keys. */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? SIDEBAR_STEP_LARGE : SIDEBAR_STEP
    let next: number | null = null
    if (e.key === 'ArrowLeft') {
      next = clampSidebarWidth(width - step, window.innerWidth)
    } else if (e.key === 'ArrowRight') {
      next = clampSidebarWidth(width + step, window.innerWidth)
    } else if (e.key === 'Home') {
      next = SIDEBAR_MIN
    } else if (e.key === 'End') {
      next = maxWidth
    } else if (e.key === 'Enter' || e.key === '0') {
      e.preventDefault()
      onReset()
      return
    }
    if (next === null) return
    e.preventDefault()
    if (next === width) return
    onWidthChangeRef.current(next)
    onWidthCommitRef.current(next)
  }

  if (hidden) return null

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Ubah lebar panel samping"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      title="Seret untuk ubah lebar, klik dua kali untuk reset"
      data-keep-bus-info=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className="group relative z-20 -mx-1.5 hidden w-3 shrink-0 cursor-col-resize touch-none select-none items-center justify-center outline-none focus-visible:outline-none md:flex"
    >
      <span
        aria-hidden="true"
        className={
          dragging
            ? 'h-full w-[3px] bg-[var(--accent)]'
            : 'h-full w-0.5 bg-transparent transition-colors duration-150 group-hover:bg-[var(--accent)] group-focus-visible:bg-[var(--accent)]'
        }
      />
    </div>
  )
})

/**
 * Floating edge button inside the map wrapper that collapses or reopens the
 * desktop sidebar.
 */
export const SidebarToggleButton = memo(function SidebarToggleButton({
  hidden,
  controlsId,
  onToggle,
}: {
  hidden: boolean
  controlsId: string
  onToggle: () => void
}) {
  const label = hidden ? 'Tampilkan panel samping' : 'Sembunyikan panel samping'

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!hidden}
      aria-controls={controlsId}
      aria-label={label}
      title={label}
      data-keep-bus-info=""
      className="absolute left-0 top-1/2 z-20 hidden h-12 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-r-xl border border-l-0 border-[var(--line)] bg-[var(--surface)] text-[var(--ink-soft)] shadow-[var(--shadow)] transition-[scale,background-color,color] duration-150 hover:bg-[var(--field)] hover:text-[var(--ink)] active:scale-95 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] md:flex"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={hidden ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
      </svg>
    </button>
  )
})
