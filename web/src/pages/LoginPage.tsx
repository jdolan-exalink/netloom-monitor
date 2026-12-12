import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { Icon } from '../components/Icons'
import { useT } from '../i18n'

export function LoginPage() {
  const { user, login } = useAuth()
  const navigate = useNavigate()
  const t = useT()
  const [email, setEmail] = useState('admin')
  const [password, setPassword] = useState('admin123')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  if (user) return <Navigate to="/" replace />

  async function submit(event: FormEvent) {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      await login(email.trim(), password)
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('No se pudo iniciar sesión'))
      setLoading(false)
    }
  }

  return (
    <div className="login-page">
      <div className="login-art" aria-hidden="true">
        <div className="login-grid" />
        <div className="login-orbit orbit-1" />
        <div className="login-orbit orbit-2" />
        <div className="login-orbit orbit-3" />
        <div className="login-node node-a"><span /></div>
        <div className="login-node node-b"><span /></div>
        <div className="login-node node-c"><span /></div>
        <div className="login-copy">
          <span className="eyebrow">Network Monitoring &amp; Security</span>
          <h1>{t('El mapa es el centro de operaciones.')}</h1>
          <p>{t('Descubrimiento, topología, monitoreo, seguridad contextual y alertas en una sola aplicación multiempresa.')}</p>
          <ul>
            <li><Icon name="check" size={16} /> {t('Un inventario, múltiples mapas (Topología + GIS)')}</li>
            <li><Icon name="check" size={16} /> {t('Importación fiel de The Dude + Auto-Descubrimiento')}</li>
            <li><Icon name="check" size={16} /> {t('Telemetría real multi-vendor (ICMP, SNMP, RouterOS, OPNsense)')}</li>
          </ul>
        </div>
      </div>
      <div className="login-panel">
        <div className="login-brand">
          <div className="brand-mark"><span /><span /><span /></div>
          <div>
            <strong>NetLoom Monitor</strong>
            <small>{t('Monitor de Red Interactivo & NOC · v0.0.1')}</small>
          </div>
        </div>
        <form onSubmit={submit} className="login-form">
          <h2>{t('Iniciar sesión')}</h2>
          <p className="muted">{t('Autenticación local con sesión JWT y control de acceso por rol (RBAC).')}</p>
          <label className="field">
            <span>{t('Usuario')}</span>
            <input
              type="text"
              name="identifier"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{t('Contraseña')}</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          {error ? <div className="form-error">{error}</div> : null}
          <button className="button primary wide" type="submit" disabled={loading}>
            {loading ? t('Ingresando…') : t('Ingresar')}
          </button>
        </form>
        <div className="login-demo">
          <strong>{t('Primer arranque')}</strong>
          <p>
            {t(
              'Usuario por defecto {user} con contraseña {password}. Se crea en el primer arranque —o con BOOTSTRAP_ADMIN_EMAIL y BOOTSTRAP_ADMIN_PASSWORD del archivo .env— y se cambia desde Configuración → Mi cuenta.',
              { user: 'admin', password: 'admin123' },
            )}
          </p>
          <p>{t('Inventario y mapas se cargan con dude-import desde la base de The Dude.')}</p>
        </div>
        <div className="login-foot">
          <span>{t('Sin Laravel · Go + PostgreSQL + React Flow 12')}</span>
        </div>
      </div>
    </div>
  )
}
