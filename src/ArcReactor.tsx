import { useId } from 'react'

export function ArcReactor({ className = '' }: { className?: string }) {
  // Unique gradient ids: a hidden copy of the reactor would otherwise break url(#...) for visible ones.
  const id = useId().replace(/:/g, '')
  const ticks = Array.from({ length: 72 }, (_, index) => index)
  const triangle = '200,128 262,236 138,236'
  return (
    <svg className={`reactor ${className}`} viewBox="0 0 400 400" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-core`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#eafffd" />
          <stop offset="35%" stopColor="#7ff6ec" />
          <stop offset="100%" stopColor="#0f6d72" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-halo`} cx="50%" cy="50%" r="50%">
          <stop offset="55%" stopColor="#35d8d0" stopOpacity="0" />
          <stop offset="100%" stopColor="#35d8d0" stopOpacity=".22" />
        </radialGradient>
      </defs>
      <circle className="rx-halo" cx="200" cy="200" r="196" fill={`url(#${id}-halo)`} />
      <circle className="rx-line" cx="200" cy="200" r="192" />
      <g className="rx-spin-rev">
        {ticks.map((tick) => (
          <line
            key={tick}
            className={tick % 6 === 0 ? 'rx-tick rx-tick-long' : 'rx-tick'}
            x1="200" y1="14" x2="200" y2={tick % 6 === 0 ? 30 : 22}
            transform={`rotate(${tick * 5} 200 200)`}
          />
        ))}
      </g>
      <circle className="rx-dash rx-spin" cx="200" cy="200" r="166" />
      <circle className="rx-seg rx-spin-rev" cx="200" cy="200" r="150" />
      <circle className="rx-amber rx-spin" cx="200" cy="200" r="136" />
      <circle className="rx-line" cx="200" cy="200" r="120" />
      <g className="rx-spin-slow">
        {[30, 150, 270].map((angle) => (
          <line key={angle} className="rx-spoke" x1="200" y1="132" x2="200" y2="82" transform={`rotate(${angle} 200 200)`} />
        ))}
        <circle className="rx-line rx-bright" cx="200" cy="200" r="76" />
      </g>
      <polygon className="rx-triangle" points={triangle} />
      <polygon className="rx-triangle rx-triangle-inner" points="200,152 241,222 159,222" />
      <g className="rx-core">
        <circle cx="200" cy="200" r="58" fill={`url(#${id}-core)`} />
        <text x="200" y="217" textAnchor="middle" className="rx-letter">A</text>
      </g>
    </svg>
  )
}
