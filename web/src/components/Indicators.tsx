import type { ReactNode } from 'react'

export function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={`badge status-${status}`}>
      <span className={`dot status-${status}`} />
      {label}
    </span>
  )
}

export function SecurityBadge({ status }: { status: string }) {
  if (status === 'clear') return null
  return (
    <span className={`badge security-${status}`} title="Estado de seguridad independiente de la disponibilidad">
      <span className="shield" aria-hidden="true">▲</span>
      {status === 'incident' ? 'Incidente' : 'Vigilancia'}
    </span>
  )
}

export function SimulatedTag({ source }: { source?: string | null }) {
  if (!source) return null
  const lower = source.toLowerCase()
  if (!lower.includes('simulat') && !lower.startsWith('sim-')) return null
  return <span className="tag-simulated" title="Dato generado por el simulador de la Fase 00">SIMULADO</span>
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <span className={`badge severity-${severity}`}>{severity}</span>
}

export function KindBadge({ kind, children }: { kind: string; children: ReactNode }) {
  return <span className={`badge kind-${kind}`}>{children}</span>
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden="true">◇</div>
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  )
}
