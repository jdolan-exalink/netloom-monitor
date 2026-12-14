import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import type { VPNService } from '../../api/types'
import { I18nProvider } from '../../i18n'
import { VpnForm } from './VpnForm'

function renderForm(props?: Partial<Parameters<typeof VpnForm>[0]>) {
  return render(
    <I18nProvider>
      <VpnForm
        devices={[]}
        editingService={null}
        onCancel={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
        {...props}
      />
    </I18nProvider>,
  )
}

describe('VpnForm', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('shows self-hosted quick help and smart TLS defaults per provider', () => {
    renderForm()

    // NetBird is selected by default: self-hosted token steps and AES-256-GCM note.
    expect(screen.getByText('Cómo sacar el token en tu NetBird self-hosted')).toBeTruthy()
    expect(screen.getByText(/AES-256-GCM/)).toBeTruthy()

    // Switching NetBird to user/password needs only URL + user + password (no required IdP URL).
    fireEvent.click(screen.getByRole('tab', { name: 'Usuario y contraseña' }))
    expect(screen.getByText('Conectar NetBird con usuario y contraseña')).toBeTruthy()
    expect(screen.getByPlaceholderText('admin@tuempresa.com')).toBeTruthy()

    // Switch to MikroTik: admin credentials, RouterOS 7 CLI command, self-signed TLS accepted by default.
    fireEvent.click(screen.getByRole('button', { name: /MikroTik WireGuard/i }))
    expect(screen.getByText('Conectar MikroTik WireGuard en 3 pasos')).toBeTruthy()
    expect(screen.getByText('/ip service enable www-ssl')).toBeTruthy()
    const tlsCheckbox = screen.getByRole('checkbox') as HTMLInputElement
    expect(tlsCheckbox.checked).toBe(true)

    // Switch to OPNsense: root/admin user + password and 2FA API key note.
    fireEvent.click(screen.getByRole('button', { name: /OPNsense WireGuard/i }))
    expect(screen.getByText('Conectar OPNsense WireGuard en 2 pasos')).toBeTruthy()
    expect(screen.getByPlaceholderText('root')).toBeTruthy()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)

    // Switch to NetLoom 2.0: admin user + password, verify TLS on by default.
    fireEvent.click(screen.getByRole('button', { name: /NetLoom 2\.0/i }))
    expect(screen.getByText('Conectar NetLoom 2.0 en 2 pasos')).toBeTruthy()
    expect(screen.getByPlaceholderText('admin')).toBeTruthy()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })

  it('offers a one-click self-signed TLS retry when vpnCheck returns tls_error', async () => {
    const checkSpy = vi
      .spyOn(api, 'vpnCheck')
      .mockResolvedValueOnce({
        ok: false,
        error: 'x509: certificate signed by unknown authority',
        error_code: 'tls_error',
        hint: 'El certificado HTTPS no es confiable o es autofirmado. Activá «Aceptar certificado autofirmado» para conectar.',
        online: 0,
        total: 0,
        has_traffic: false,
        took_ms: 12,
        recorded: false,
      })
      .mockResolvedValueOnce({
        ok: true,
        online: 3,
        total: 5,
        has_traffic: true,
        took_ms: 18,
        recorded: false,
      })

    renderForm({ initialKind: 'netloom' })

    fireEvent.change(screen.getByPlaceholderText('https://vpn.tuempresa.com:7777'), {
      target: { value: 'https://vpn.local:7777' },
    })
    fireEvent.change(screen.getByPlaceholderText('admin'), { target: { value: 'admin' } })
    fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'secret' } })

    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }))

    const retryBtn = await screen.findByRole('button', {
      name: 'Aceptar certificado autofirmado y reintentar',
    })
    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledTimes(2)
    })
    expect(checkSpy.mock.calls[0][0].verify_tls).toBe(true)
    expect(checkSpy.mock.calls[1][0].verify_tls).toBe(false)
    expect(await screen.findByText('Conexión correcta: 5 usuarios, 3 en línea')).toBeTruthy()
  })

  it('preserves password auth_mode and lets operators test edits without retyping secrets', async () => {
    const checkSpy = vi.spyOn(api, 'vpnCheck').mockResolvedValue({
      ok: true,
      online: 1,
      total: 2,
      has_traffic: false,
      took_ms: 10,
      recorded: false,
    })

    const editing: VPNService = {
      id: '11111111-1111-1111-1111-111111111111',
      tenant_id: '22222222-2222-2222-2222-222222222222',
      name: 'NetBird Corp',
      kind: 'netbird',
      auth_mode: 'password',
      base_url: 'https://vpn.corp.local',
      verify_tls: true,
      interval_seconds: 60,
      enabled: true,
      last_status: 'ok',
      last_error: '',
      peers_online: 1,
      peers_total: 2,
      rx_bytes: 0,
      tx_bytes: 0,
      capabilities: {},
      peers: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      has_credential: true,
    }

    renderForm({ editingService: editing })

    // Password tab must remain active when editing a password-mode NetBird service.
    const passwordTab = screen.getByRole('tab', { name: 'Usuario y contraseña' })
    expect(passwordTab.getAttribute('aria-selected')).toBe('true')

    // Test button must be enabled without re-typing secrets, sending service_id.
    const testBtn = screen.getByRole('button', { name: 'Probar conexión' }) as HTMLButtonElement
    expect(testBtn.disabled).toBe(false)
    fireEvent.click(testBtn)

    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          service_id: editing.id,
          auth_mode: 'password',
        }),
      )
    })
  })
})
