import { memo, useEffect, useId, useRef, useState } from 'react'
import { DEV_TIME_PRESETS, formatClockMinutes } from '#/mapTime'
import type { MapMode } from '#/mapTime'

const FOCUS_RING =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]'

/** Sun, moon, or auto-clock icon matching the active map mode. */
function ModeIcon({
  mode,
  isDark,
  className = 'h-4 w-4 shrink-0',
}: {
  mode: MapMode
  isDark: boolean
  className?: string
}) {
  if (mode === 'night' || (mode === 'auto' && isDark)) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
    )
  }
  if (mode === 'auto') {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    )
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
    </svg>
  )
}

/**
 * Floating chip and popover selector letting riders switch between day, night,
 * and automatic device-clock map modes.
 */
export const MapModeControl = memo(function MapModeControl({
  mode,
  phaseLabel,
  isDark,
  onModeChange,
  align = 'center',
}: {
  mode: MapMode
  phaseLabel: string
  isDark: boolean
  onModeChange: (mode: MapMode) => void
  align?: 'center' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    /** Closes the mode popover on outside pointer interaction. */
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    /** Closes the mode popover when pressing Escape. */
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const chipLabel =
    mode === 'day'
      ? 'Siang'
      : mode === 'night'
        ? 'Malam'
        : `Otomatis · ${phaseLabel}`

  const options: Array<{
    value: MapMode
    title: string
    description: string
  }> = [
    { value: 'day', title: 'Siang', description: 'Tampilan terang' },
    { value: 'night', title: 'Malam', description: 'Tampilan gelap' },
    {
      value: 'auto',
      title: 'Otomatis',
      description: `Ikuti jam perangkat · ${phaseLabel}`,
    },
  ]

  return (
    <div ref={rootRef} className="relative min-w-0" data-keep-bus-info="">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Mode peta: ${chipLabel}`}
        title={`Mode peta: ${chipLabel}`}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full shadow-[var(--shadow)] transition-colors duration-150 md:h-10 md:w-10 ${
          open || mode !== 'day'
            ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
            : 'bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--field)]'
        } ${FOCUS_RING}`}
      >
        <ModeIcon
          mode={mode}
          isDark={isDark}
          className="h-[18px] w-[18px] shrink-0"
        />
      </button>

      {open && (
        <div
          id={menuId}
          role="radiogroup"
          aria-label="Mode tampilan peta"
          className={`fade-in absolute top-[calc(100%+0.5rem)] z-30 flex w-60 flex-col gap-1 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-1.5 shadow-[var(--shadow)] ${
            align === 'right'
              ? 'right-0'
              : 'left-1/2 -translate-x-1/2 md:left-auto md:right-0 md:translate-x-0'
          }`}
        >
          {options.map((opt) => {
            const selected = mode === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  onModeChange(opt.value)
                  setOpen(false)
                }}
                className={`flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors duration-150 ${
                  selected
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                    : 'text-[var(--ink)] hover:bg-[var(--field)]'
                } ${FOCUS_RING}`}
              >
                <ModeIcon
                  mode={opt.value}
                  isDark={opt.value === 'auto' ? isDark : opt.value === 'night'}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-tight">
                    {opt.title}
                  </span>
                  <span
                    className={`block text-xs leading-tight ${
                      selected
                        ? 'text-[var(--accent-on-soft)] opacity-80'
                        : 'text-[var(--ink-soft)]'
                    }`}
                  >
                    {opt.description}
                  </span>
                </span>
                {selected && (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="h-4 w-4 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})

/**
 * Local development widget for scrubbing the 24-hour map lighting cycle and
 * jumping to named Indonesian time-of-day presets.
 */
export const DevTimeSlider = memo(function DevTimeSlider({
  minutes,
  phaseLabel,
  isManual,
  mode,
  onMinutesChange,
  onResetLive,
}: {
  minutes: number
  phaseLabel: string
  isManual: boolean
  mode: MapMode
  onMinutesChange: (minutes: number) => void
  onResetLive: () => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const clock = formatClockMinutes(minutes)

  if (collapsed) {
    return (
      <button
        type="button"
        data-keep-bus-info=""
        onClick={() => setCollapsed(false)}
        aria-label={`Buka simulasi waktu (${clock} ${phaseLabel})`}
        className={`absolute bottom-[calc(4rem+env(safe-area-inset-bottom)+1rem)] left-3 z-[6] flex h-11 cursor-pointer items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--surface)] px-3.5 text-xs font-semibold text-[var(--ink)] shadow-[var(--shadow)] transition-colors duration-150 hover:bg-[var(--field)] md:bottom-6 md:left-6 md:h-9 ${FOCUS_RING}`}
      >
        <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--accent-on-soft)]">
          DEV
        </span>
        <span className="tabular-nums">{clock}</span>
        <span className="text-[var(--ink-soft)]">{phaseLabel}</span>
      </button>
    )
  }

  return (
    <section
      aria-label="Kontrol simulasi waktu pengembangan"
      data-keep-bus-info=""
      className="fade-in absolute bottom-[calc(4rem+env(safe-area-inset-bottom)+1rem)] left-3 right-[4.5rem] z-[6] flex flex-col gap-2.5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3 text-[var(--ink)] shadow-[var(--shadow)] md:bottom-6 md:left-6 md:right-auto md:w-80"
    >
      <div className="flex items-center gap-2">
        <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--accent-on-soft)]">
          DEV
        </span>
        <span className="text-sm font-bold tabular-nums">{clock}</span>
        <span className="truncate text-xs font-medium text-[var(--ink-soft)]">
          {phaseLabel}
        </span>
        <span
          className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            isManual
              ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
              : 'bg-[var(--field)] text-[var(--ink-soft)]'
          }`}
        >
          {isManual ? 'Manual' : mode === 'auto' ? 'Live' : 'Tetap'}
        </span>
        {(isManual || mode !== 'auto') && (
          <button
            type="button"
            onClick={onResetLive}
            className={`cursor-pointer rounded-full bg-[var(--field)] px-2 py-1 text-[11px] font-semibold text-[var(--ink)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-on-soft)] ${FOCUS_RING}`}
          >
            Live
          </button>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label="Ciutkan slider waktu"
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--ink-soft)] hover:bg-[var(--field)] hover:text-[var(--ink)] ${FOCUS_RING}`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
          >
            <path d="M5 12h14" />
          </svg>
        </button>
      </div>

      <input
        type="range"
        min={0}
        max={1439}
        step={1}
        value={Math.floor(minutes)}
        aria-label="Simulasi waktu peta"
        onChange={(e) => onMinutesChange(Number(e.target.value))}
        className="dev-time-slider"
      />

      <div className="grid grid-cols-6 gap-1">
        {DEV_TIME_PRESETS.map((preset) => {
          const active = Math.abs(Math.floor(minutes) - preset.minutes) <= 5
          return (
            <button
              key={preset.label}
              type="button"
              onClick={() => onMinutesChange(preset.minutes)}
              className={`min-h-8 cursor-pointer rounded-lg px-1 text-[11px] font-semibold transition-colors duration-150 ${
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                  : 'bg-[var(--field)] text-[var(--ink-soft)] hover:text-[var(--ink)]'
              } ${FOCUS_RING}`}
            >
              {preset.label}
            </button>
          )
        })}
      </div>
    </section>
  )
})
