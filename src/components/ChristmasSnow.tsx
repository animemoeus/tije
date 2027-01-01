import { memo } from 'react'
import type { CSSProperties } from 'react'

type Flake = {
  left: string
  size: number
  duration: number
  delay: number
  drift: number
  opacity: number
}

type FlakeStyle = CSSProperties & {
  '--fall-duration': string
  '--fall-delay': string
  '--flake-drift': string
  '--flake-opacity': string
}

// Static flake specs keep SSR and client renders identical, and negative delays
// spread flakes across the viewport as soon as the map opens.
const FLAKES: Array<Flake> = [
  { left: '4%', size: 5, duration: 16, delay: -3, drift: 18, opacity: 0.56 },
  { left: '9%', size: 4, duration: 19, delay: -14, drift: -14, opacity: 0.44 },
  { left: '14%', size: 6, duration: 13, delay: -8, drift: 22, opacity: 0.62 },
  { left: '19%', size: 5, duration: 21, delay: -17, drift: -20, opacity: 0.5 },
  { left: '24%', size: 7, duration: 12, delay: -5, drift: 16, opacity: 0.68 },
  { left: '29%', size: 4, duration: 18, delay: -11, drift: -24, opacity: 0.42 },
  { left: '34%', size: 6, duration: 15, delay: -2, drift: 12, opacity: 0.6 },
  { left: '39%', size: 5, duration: 22, delay: -16, drift: -18, opacity: 0.48 },
  { left: '44%', size: 4, duration: 14, delay: -9, drift: 26, opacity: 0.52 },
  { left: '49%', size: 7, duration: 17, delay: -19, drift: -12, opacity: 0.66 },
  { left: '54%', size: 5, duration: 20, delay: -6, drift: 20, opacity: 0.46 },
  { left: '59%', size: 6, duration: 13, delay: -13, drift: -28, opacity: 0.64 },
  { left: '64%', size: 4, duration: 16, delay: -4, drift: 14, opacity: 0.44 },
  { left: '69%', size: 7, duration: 19, delay: -15, drift: -22, opacity: 0.65 },
  { left: '74%', size: 5, duration: 15, delay: -10, drift: 28, opacity: 0.54 },
  { left: '79%', size: 6, duration: 21, delay: -18, drift: -16, opacity: 0.58 },
  { left: '83%', size: 4, duration: 12, delay: -7, drift: 10, opacity: 0.43 },
  { left: '87%', size: 6, duration: 18, delay: -12, drift: -26, opacity: 0.6 },
  { left: '92%', size: 5, duration: 14, delay: -3, drift: 24, opacity: 0.52 },
  { left: '96%', size: 7, duration: 20, delay: -16, drift: -10, opacity: 0.67 },
]

/** Renders a non-interactive CSS snowfall overlay for the Christmas season. */
export const ChristmasSnow = memo(function ChristmasSnow() {
  return (
    <div className="christmas-snow" aria-hidden="true">
      {FLAKES.map((flake) => {
        const style: FlakeStyle = {
          left: flake.left,
          width: `${flake.size}px`,
          height: `${flake.size}px`,
          '--fall-duration': `${flake.duration}s`,
          '--fall-delay': `${flake.delay}s`,
          '--flake-drift': `${flake.drift}px`,
          '--flake-opacity': String(flake.opacity),
        }
        return (
          <span key={flake.left} className="christmas-flake" style={style} />
        )
      })}
    </div>
  )
})
