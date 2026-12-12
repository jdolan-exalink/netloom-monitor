import type { ReactNode } from 'react'
import { Icon } from '../../components/Icons'
import { useT } from '../../i18n'

/** Title + description that opens every settings section. */
export function SectionHead({ title, description }: { title: string; description: string }) {
  return (
    <header className="settings-section-head">
      <h2>{title}</h2>
      <p>{description}</p>
    </header>
  )
}

export type ChipState = 'ok' | 'pending' | 'error'

/** Small status pill shown on integration cards and nav badges. */
export function StatusChip({ state, label }: { state: ChipState; label: string }) {
  return <span className={`integration-status ${state}`}>{label}</span>
}

/** Result block of a probe, save or import: success and failure share one shape. */
export function ResultBox({ kind, title, children }: { kind: 'ok' | 'error'; title: string; children?: ReactNode }) {
  return (
    <div className={`integration-report ${kind}`}>
      <strong>
        <Icon name={kind === 'ok' ? 'check' : 'alert'} size={15} />
        {title}
      </strong>
      {children}
    </div>
  )
}

/** Shown when the signed-in role cannot reach a manage-only section. */
export function LockedSection() {
  const t = useT()
  return (
    <section className="panel" data-section="locked">
      <div className="panel-head">
        <h2>{t('Permisos')}</h2>
      </div>
      <ul className="check-list">
        <li className="done">
          <Icon name="check" size={15} /> {t('Tu rol permite consultar dashboards, mapas, dispositivos y seguridad')}
        </li>
        <li>
          <Icon name="close" size={15} />{' '}
          {t('Administrar usuarios, integraciones y credenciales requiere rol de administrador')}
        </li>
      </ul>
      <p className="hint" style={{ marginTop: 14 }}>
        {t(
          'Pedile a un administrador del tenant que haga el cambio, o que te asigne un rol con permisos de administración.',
        )}
      </p>
    </section>
  )
}
