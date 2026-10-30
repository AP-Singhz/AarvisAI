export type ReactorState = 'idle' | 'listening' | 'thinking' | 'speaking'

const ticks = Array.from({ length: 60 }, (_, index) => index)

export default function Reactor({ state }: { state: ReactorState }) {
  return (
    <svg className="ph-reactor" data-state={state} viewBox="0 0 400 400" aria-hidden="true">
      <defs>
        <radialGradient id="ph-core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#eafffd" />
          <stop offset="38%" stopColor="#7ff6ec" />
          <stop offset="100%" stopColor="#0f6d72" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="ph-halo" cx="50%" cy="50%" r="50%">
          <stop offset="58%" stopColor="#35d8d0" stopOpacity="0" />
          <stop offset="100%" stopColor="#35d8d0" stopOpacity=".28" />
        </radialGradient>
      </defs>
      <circle className="rx-halo" cx="200" cy="200" r="198" fill="url(#ph-halo)" />
      <circle className="rx-line" cx="200" cy="200" r="190" />
      <g className="rx-ticks">
        {ticks.map((tick) => (
          <line
            key={tick}
            className={tick % 5 === 0 ? 'rx-tick rx-tick-long' : 'rx-tick'}
            x1="200" y1="16" x2="200" y2={tick % 5 === 0 ? 34 : 25}
            transform={`rotate(${tick * 6} 200 200)`}
          />
        ))}
      </g>
      <circle className="rx-dash" cx="200" cy="200" r="160" />
      <circle className="rx-seg" cx="200" cy="200" r="138" />
      <circle className="rx-line" cx="200" cy="200" r="112" />
      <polygon className="rx-tri" points="200,120 270,240 130,240" />
      <polygon className="rx-tri rx-tri-in" points="200,150 247,228 153,228" />
      <g className="rx-core">
        <circle cx="200" cy="200" r="64" fill="url(#ph-core)" />
        <text x="200" y="218" textAnchor="middle" className="rx-letter">A</text>
      </g>
    </svg>
  )
}
