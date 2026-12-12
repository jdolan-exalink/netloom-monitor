import type { Site, Tenant } from '../../api/types'
import { useT } from '../../i18n'
import { SectionHead } from './common'

interface Props {
  tenant: Tenant | null
  sites: Site[]
}

/** Tenant identity and the sites its addresses resolve against. */
export function OrgSection({ tenant, sites }: Props) {
  const t = useT()
  return (
    <>
      <SectionHead
        title={t('Organización')}
        description={t(
          'El tenant que agrupa todo y sus sitios. Las direcciones IP se resuelven por sitio y tenant: nunca son claves globales.',
        )}
      />
      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>{t('Tenant')}</h2>
          </div>
          <div className="detail-list">
            <div>
              <span>{t('Nombre')}</span>
              <strong>{tenant?.name}</strong>
            </div>
            <div>
              <span>Slug</span>
              <strong className="mono">{tenant?.slug}</strong>
            </div>
            <div>
              <span>Tenant ID</span>
              <strong className="mono">{tenant?.id}</strong>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>{t('Sitios')}</h2>
            <span className="badge">{sites.length}</span>
          </div>
          <div className="detail-list">
            {sites.map((site) => (
              <div key={site.id}>
                <span>{site.name}</span>
                <strong className="mono">{site.id.slice(0, 8)}</strong>
              </div>
            ))}
            {sites.length === 0 ? <div><span>{t('Sin sitios todavía')}</span><strong>—</strong></div> : null}
          </div>
          <p className="hint">{t('Los sitios del wizard se crean en el primer arranque y agrupan dispositivos, mapas y monitores.')}</p>
        </section>
      </div>
    </>
  )
}
