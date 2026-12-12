import type { MetricPoint } from '../api/types'

interface SparklineProps {
  points: MetricPoint[]
  color?: string
  height?: number
  fill?: boolean
  ariaLabel?: string
}

export function Sparkline({ points, color = 'var(--accent)', height = 56, fill = true, ariaLabel }: SparklineProps) {
  if (points.length < 2) {
    return <div className="sparkline-empty" style={{ height }}>Sin historial suficiente</div>
  }
  const values = points.map((point) => point.v)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const width = 100
  const pad = 3
  const usable = height - pad * 2
  const coords = points.map((point, index) => {
    const x = (index / (points.length - 1)) * width
    const y = pad + usable - ((point.v - min) / span) * usable
    return { x, y }
  })
  const line = coords.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')
  const area = `${line} L${width},${height} L0,${height} Z`
  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      style={{ height }}
      role="img"
      aria-label={ariaLabel ?? 'Serie temporal'}
    >
      {fill ? <path d={area} fill={color} opacity={0.12} /> : null}
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
      <circle cx={coords[coords.length - 1].x} cy={coords[coords.length - 1].y} r={2.2} fill={color} />
    </svg>
  )
}
