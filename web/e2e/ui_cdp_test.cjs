/* MonitorLoom UI E2E via Chrome DevTools Protocol (headless chromium).
 * Run from web/: npm run e2e   (set CHROME_BIN to override the browser path)
 * Screenshots are written to /tmp/opencode/shots/.
 */
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const WebSocket = require('ws')

const APP = 'http://localhost:3000'
// Credentials come from the environment so the same suite runs against the
// seeded demo database and against a wizard-bootstrapped installation.
const EMAIL = process.env.E2E_EMAIL || 'admin'
const PASSWORD = process.env.E2E_PASSWORD || 'admin123'
const VIEWER_EMAIL = process.env.E2E_VIEWER_EMAIL || 'qa-viewer@monitorloom.local'
const VIEWER_PASSWORD = process.env.E2E_VIEWER_PASSWORD || 'qa-pass-12345'
const SHOTS = '/tmp/opencode/shots'
const CHROME = process.env.CHROME_BIN || '/usr/bin/chromium'

const passed = []
const failed = []
const sidecar = {}
function check(name, cond, detail = '') {
  if (cond) { passed.push(name); console.log(`  PASS  ${name}`) }
  else { failed.push(name); console.log(`  FAIL  ${name}  ${detail}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => { try { resolve(JSON.parse(data)) } catch (e) { reject(e) } })
    }).on('error', reject)
  })
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9222',
    '--window-size=1440,900', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' })
  process.on('exit', () => chrome.kill())

  let targets = null
  for (let i = 0; i < 40; i++) {
    try { targets = await getJSON('http://127.0.0.1:9222/json/list'); break } catch { await sleep(250) }
  }
  if (!targets) { console.log('FAIL: chromium devtools no disponible'); chrome.kill(); process.exit(1) }
  const page = targets.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false })
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })

  let seq = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalJS = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
    return r.result.value
  }
  const waitFor = async (expression, timeout = 20000, label = expression) => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      try { if (await evalJS(expression)) return true } catch { /* keep polling */ }
      await sleep(300)
    }
    return false
  }
  const shot = async (name, facts = {}) => {
    const r = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'))
    // Record the DOM state at capture time so the screenshot's meaning does
    // not depend on image inspection alone.
    sidecar[name] = {
      ...facts,
      url: await evalJS('location.href'),
      topbarUser: await evalJS(`(document.querySelector('.user-chip strong') || {}).textContent || ''`),
      footerRole: await evalJS(`(document.querySelector('.tenant-pill small') || {}).textContent || ''`),
      hasEdicion: await evalJS(`document.body.innerText.includes('Edición')`),
      hasAgregar: await evalJS(`document.body.innerText.includes('Agregar dispositivo')`),
      hasUsuariosPanel: await evalJS(`document.body.innerText.includes('Crear usuario')`),
      capturedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(SHOTS, 'sidecar.json'), JSON.stringify(sidecar, null, 2))
  }
  const goto = async (route) => {
    await send('Page.navigate', { url: APP + route })
    await sleep(1200)
  }
  const setField = async (selector, value) => {
    await evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
  }
  const click = async (selector) => evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return false
    el.click()
    return true
  })()`)

  await send('Page.enable')
  await send('Runtime.enable')

  console.log('== C1: login como admin (formulario real) ==')
  await goto('/login')
  check('login page renderiza', await waitFor(`document.body.innerText.includes('Iniciar sesión')`))
  await setField('input[name=identifier]', EMAIL)
  await setField('input[type=password]', PASSWORD)
  await shot('01-login.png')
  await click('form.login-form button[type=submit]')
  check('login navega al dashboard', await waitFor(
    `!!localStorage.getItem('monitorloom.token') && document.body.innerText.includes('Disponibilidad')`))
  await shot('02-dashboard.png')

  console.log('== C1b: cabecera (usuario y tema) ==')
  check('chip de usuario arriba a la derecha', await waitFor(
    `document.querySelector('.user-chip strong')?.textContent === ${JSON.stringify(EMAIL)}`))
  check('rol junto al usuario', await evalJS(
    `!!document.querySelector('.user-chip small')?.textContent`))
  await evalJS(`document.querySelector('.user-chip').click()`)
  check('menú del usuario', await waitFor(
    `document.querySelectorAll('.user-dropdown button').length >= 3`))
  await shot('02b-user-menu.png')
  await evalJS(`document.querySelector('.popover-scrim').click()`)

  await evalJS(`document.querySelector('.theme-picker button').click()`)
  check('selector de tema por muestras de color', await waitFor(
    `document.querySelectorAll('.theme-menu .theme-option').length === 2`))
  await shot('02c-theme-picker.png')
  await evalJS(`document.querySelectorAll('.theme-menu .theme-option')[1].click()`)
  check('cambia a tema claro', await waitFor(
    `document.documentElement.dataset.theme === 'light'`))
  await evalJS(`document.querySelector('.theme-picker button').click()`)
  await evalJS(`document.querySelectorAll('.theme-menu .theme-option')[0].click()`)
  check('vuelve a tema oscuro', await waitFor(
    `document.documentElement.dataset.theme === 'dark'`))

  // EN/ES lives inside the user dropdown (with the sign-out action); the
  // suite runs in ES and flips the language through that menu.
  const setLangUI = async (code) => {
    await evalJS(`(() => {
      if (!document.querySelector('.user-dropdown')) {
        document.querySelector('.user-chip').click()
      }
      return true
    })()`)
    const ready = await waitFor(
      `Array.from(document.querySelectorAll('.user-dropdown .lang-switch button'))
        .some((b) => b.textContent === ${JSON.stringify(code)})`)
    if (!ready) return false
    const clicked = await evalJS(`(() => {
      const target = Array.from(document.querySelectorAll('.user-dropdown .lang-switch button'))
        .find((b) => b.textContent === ${JSON.stringify(code)})
      if (!target) return false
      target.click()
      return true
    })()`)
    await evalJS(`(() => {
      const scrim = document.querySelector('.popover-scrim')
      if (scrim) scrim.click()
      return true
    })()`)
    return clicked
  }

  await evalJS(`document.querySelector('.user-chip').click()`)
  check('el menú de usuario trae idioma y cerrar sesión', await waitFor(
    `!!document.querySelector('.user-dropdown .lang-switch') &&
     !!document.querySelector('.user-dropdown button.danger')`))
  check('el switch de idioma no está suelto en la cabecera', await evalJS(
    `!document.querySelector('.topbar-actions > .lang-switch') &&
     !document.querySelector('.topbar-actions > button[title="Cerrar sesión"]')`))
  await evalJS(`(() => { const scrim = document.querySelector('.popover-scrim'); if (scrim) scrim.click(); return true })()`)

  check('cambia a inglés', await setLangUI('EN') && await waitFor(
    `document.documentElement.lang === 'en'`))
  const navEN = await evalJS(
    `Array.from(document.querySelectorAll('.nav-item')).map((n) => n.textContent).join(' | ')`)
  check('navegación en inglés', navEN.includes('Settings') && navEN.includes('Devices')
    && !navEN.includes('Configuración'), navEN)
  check('vuelve a español', await setLangUI('ES') && await waitFor(
    `document.documentElement.lang === 'es'`))
  // Ensure the viewer fixture exists (fresh installs have no QA users).
  await evalJS(`(async () => {
    const token = localStorage.getItem('monitorloom.token')
    const r = await fetch('/api/v1/users', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ${JSON.stringify(VIEWER_EMAIL)}, password: ${JSON.stringify(VIEWER_PASSWORD)},
        role: 'viewer', display_name: 'QA viewer' }),
    })
    return r.status === 201 || r.status === 409
  })()`)


  // The settings page shows one section at a time behind a side navigation.
  const gotoSection = async (label) => evalJS(`(() => {
    const button = Array.from(document.querySelectorAll('.settings-nav-item'))
      .find((b) => b.textContent.includes(${JSON.stringify(label)}))
    if (!button) return false
    button.click()
    return true
  })()`)

  console.log('== C2: Configuración por secciones ==')
  await goto('/settings')
  check('navegación lateral visible', await waitFor(
    `document.querySelectorAll('.settings-nav-item').length >= 6`))
  check('tres tarjetas de resumen arriba', await waitFor(
    `document.querySelectorAll('.settings-cards .summary-card').length === 3`))
  const pageText = `document.body.innerText.toLowerCase()`
  check('tarjeta de última conexión', await evalJS(
    `${pageText}.includes('última conexión')`))
  check('tarjeta de datos de red', await evalJS(
    `${pageText}.includes('datos de red')`))
  check('tarjeta de túneles VPN', await evalJS(
    `${pageText}.includes('túneles vpn')`))
  await shot('02d-settings-summary.png')
  check('arranca en Mi cuenta', await waitFor(
    `!!document.querySelector('input[name=me-identifier]')`))

  // The settings surface must follow the language too (then back to ES).
  check('Configuración en inglés', await setLangUI('EN') && await waitFor(
    `document.body.innerText.includes('My account')`))
  check('vuelve a español en Configuración', await setLangUI('ES') && await waitFor(
    `document.body.innerText.includes('Mi cuenta')`))
  check('formulario de Mi cuenta presente', await evalJS(
    `!!document.querySelector('input[name=me-current-password]') &&
     !!document.querySelector('input[name=me-new-password]')`))
  await evalJS(`(() => {
    const form = document.querySelector('input[name=me-identifier]').closest('form')
    form.querySelector('button[type=submit]').click()
    return true
  })()`)
  check('Mi cuenta sin cambios lo dice', await waitFor(
    `document.body.innerText.includes('No hay cambios para guardar.')`))

  console.log('== C2b: Mi cuenta cambia el nombre de la sesión ==')
  await setField('input[name=me-name]', 'Admin desde UI')
  await evalJS(`(() => {
    document.querySelector('input[name=me-name]').closest('form')
      .querySelector('button[type=submit]').click()
    return true
  })()`)
  check('Mi cuenta guarda los cambios', await waitFor(
    `document.body.innerText.includes('Datos de la cuenta actualizados.')`))
  check('el nombre nuevo se refleja en la sesión', await waitFor(
    `document.body.innerText.includes('Admin desde UI')`))

  await setField('input[name=me-new-password]', 'qa-cambio-12345')
  await setField('input[name=me-current-password]', 'esta-no-es')
  await evalJS(`(() => {
    document.querySelector('input[name=me-current-password]').closest('form')
      .querySelector('button[type=submit]').click()
    return true
  })()`)
  check('contraseña actual incorrecta se rechaza', await waitFor(
    `document.body.innerText.includes('current password is incorrect')`))
  check('no te saca de la sesión por una contraseña mala', await evalJS(
    `!!localStorage.getItem('monitorloom.token')`))

  await setField('input[name=me-name]', 'admin')
  await setField('input[name=me-new-password]', '')
  await setField('input[name=me-current-password]', '')
  await evalJS(`(() => {
    document.querySelector('input[name=me-current-password]').closest('form')
      .querySelector('button[type=submit]').click()
    return true
  })()`)
  check('nombre restaurado', await waitFor(
    `!document.body.innerText.includes('Admin desde UI')`))
  check('sección Organización', await gotoSection('Organización'))
  check('tenant y sitios listados', await waitFor(
    `document.body.innerText.includes('Tenant') && document.body.innerText.includes('Sitios')`))

  check('sección Usuarios', await gotoSection('Usuarios'))
  check('panel Usuarios visible', await waitFor(
    `document.body.innerText.includes('Crear usuario')`))
  check('usuarios QA listados', await evalJS(
    `document.body.innerText.includes('qa-viewer@monitorloom.local')`))

  check('sección Seguridad', await gotoSection('Seguridad'))
  check('panel Credenciales visible', await waitFor(
    `document.body.innerText.includes('Guardar credencial')`))
  check('panel Auditoría visible', await evalJS(`document.body.innerText.includes('Auditoría')`))
  check('acciones de auditoría listadas', await evalJS(
    `document.body.innerText.includes('authz.denied') ||
     document.body.innerText.includes('credential.created') ||
     document.body.innerText.includes('setup.') ||
     document.body.innerText.includes('mikrotik.')`))

  check('sección Integraciones', await gotoSection('Integrations') || await gotoSection('Integraciones'))
  check('la navegación resalta la sección activa', await evalJS(
    `!!document.querySelector('.settings-nav-item.active') &&
     document.querySelector('.settings-nav-item.active').textContent.includes('Integraciones')`))
  check('MikroTik, OPNsense y The Dude', await waitFor(
    `document.body.innerText.includes('MikroTik') &&
     document.body.innerText.includes('OPNsense') &&
     document.body.innerText.includes('The Dude')`))
  check('tres tarjetas de integración', await evalJS(
    `document.querySelectorAll('.integration-card form').length === 3`))
  await shot('04-integrations.png')

  check('sección Sistema', await gotoSection('Sistema'))
  check('contratos listados', await waitFor(
    `document.body.innerText.includes('/api/v1/*')`))

  await gotoSection('Cuenta')
  await shot('03-settings-admin.png')

  console.log('== C3: crear usuario desde la UI ==')
  await gotoSection('Usuarios')
  const uiEmail = 'qa-ui-created@monitorloom.local'
  await setField('.settings-grid form input[name=new-user]', uiEmail)
  await setField('.settings-grid form input[type=password]', 'qa-ui-pass-123')
  const fields = await evalJS(`document.querySelectorAll('.settings-grid form input').length`)
  if (fields >= 3) await evalJS(`(() => {
    const inputs = document.querySelectorAll('.settings-grid form input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inputs[2], 'QA desde UI')
    inputs[2].dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await evalJS(`(() => {
    const sel = document.querySelector('.settings-grid form select')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
    setter.call(sel, 'technician')
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await click('.settings-grid form button[type=submit]')
  check('usuario creado aparece en la lista', await waitFor(
    `document.body.innerText.includes(${JSON.stringify(uiEmail)})`), 'timeout')
  await shot('04-settings-user-created.png')

  console.log('== C3b: el admin restablece la contraseña de otro usuario ==')
  check('la fila propia no ofrece restablecer', await evalJS(`(() => {
    const row = Array.from(document.querySelectorAll('.detail-list > div'))
      .find((r) => r.textContent.includes(${JSON.stringify(EMAIL)}))
    if (!row) return false
    return !Array.from(row.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Contraseña')
  })()`))
  // Click first, then wait for the DOM: React renders asynchronously, so the
  // input cannot be observed in the same expression as the click.
  const inlineClicked = await waitFor(`(() => {
    const row = Array.from(document.querySelectorAll('.detail-list > div'))
      .find((r) => r.textContent.includes('qa-viewer@monitorloom.local'))
    const button = row && Array.from(row.querySelectorAll('button'))
      .find((b) => b.textContent.trim() === 'Contraseña')
    if (!button || button.disabled) return false
    button.click()
    return true
  })()`)
  const inlineOpened = await waitFor(`!!document.querySelector('.inline-input')`)
  check('formulario inline de contraseña', inlineClicked && inlineOpened,
    inlineClicked && inlineOpened ? '' : `clicked=${inlineClicked} opened=${inlineOpened}`)
  await setField('.inline-input', 'qa-pass-12345')
  await evalJS(`(() => {
    const button = document.querySelector('.detail-row-edit button.primary')
    if (!button) return false
    button.click()
    return true
  })()`)
  check('contraseña restablecida desde la lista', await waitFor(
    `document.body.innerText.includes('Contraseña actualizada para qa-viewer@monitorloom.local')`))
  const resetLogin = await evalJS(`(async () => {
    const r = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'qa-viewer@monitorloom.local', password: 'qa-pass-12345' }),
    })
    return r.status
  })()`)
  check('la contraseña nueva abre sesión', resetLogin === 200, `got ${resetLogin}`)

  console.log('== C4: inventario y mapa con rol admin ==')
  await goto('/devices')
  const deviceCount = await evalJS(`(async () => {
    const r = await fetch('/api/v1/devices', { headers: { Authorization: 'Bearer ' + localStorage.getItem('monitorloom.token') } })
    const d = await r.json()
    return (d.items || []).length
  })()`)
  if (deviceCount > 0) {
    check('inventario lista dispositivos', await waitFor(
      `document.querySelectorAll('.device-list, .device-row, main table tbody tr, main .panel').length > 0`))
  } else {
    console.log('    (inventario vacío — sin importación de Dude todavía: se saltea)')
  }
  check('botón Agregar dispositivo visible', await evalJS(
    `document.body.innerText.includes('Agregar dispositivo')`))
  await shot('05-devices.png', { deviceCount })
  await goto('/maps')
  const mapCount = await evalJS(`document.querySelectorAll('a[href^="/maps/"]').length`)
  if (mapCount >= 1) {
    check('listado de mapas', mapCount >= 1, `maps=${mapCount}`)
    await evalJS(`document.querySelector('a[href^="/maps/"]').click()`)
    check('canvas React Flow con nodos', await waitFor(
      `document.querySelectorAll('.react-flow__node').length >= 3`, 25000))
    const edgeCount = await evalJS(`document.querySelectorAll('.react-flow__edge').length`)
    check('enlaces del mapa renderizados', edgeCount >= 1, `edges=${edgeCount}`)
    await shot('06b-map-links.png', { edgeCount })
    check('modo Edición disponible para rol write', await evalJS(
      `document.body.innerText.includes('Edición')`))
    await shot('06-map-admin.png', { mapCount })
  } else {
    console.log('    (sin mapas todavía — se saltea el canvas; cubierto por e2e:setup)')
  }

  console.log('== C5: login como viewer (rol read-only) ==')
  await evalJS(`localStorage.clear()`)
  await goto('/login')
  await setField('input[name=identifier]', VIEWER_EMAIL)
  await setField('input[type=password]', VIEWER_PASSWORD)
  await click('form.login-form button[type=submit]')
  check('viewer login OK', await waitFor(
    `!!localStorage.getItem('monitorloom.token') && document.body.innerText.includes('Disponibilidad')`))

  await goto('/devices')
  check('viewer carga el inventario (ancla)', await waitFor(
    `document.body.innerText.includes('Inventario único')`))
  check('viewer NO ve Agregar dispositivo', await evalJS(
    `!document.body.innerText.includes('Agregar dispositivo')`))
  await shot('07-devices-viewer.png')

  await goto('/maps')
  if (await evalJS(`document.querySelectorAll('a[href^="/maps/"]').length >= 1`)) {
    await evalJS(`document.querySelector('a[href^="/maps/"]').click()`)
    check('viewer ve el mapa (read)', await waitFor(
      `document.querySelectorAll('.react-flow__node').length >= 3`, 25000))
    check('viewer NO ve botón Edición', await evalJS(
      `!document.body.innerText.includes('Edición')`))
    await shot('08-map-viewer.png')
  } else {
    console.log('    (sin mapas: se saltea el canvas del viewer)')
  }

  await goto('/settings')
  check('viewer carga Configuración (ancla)', await waitFor(
    `document.querySelectorAll('.settings-nav-item').length >= 6`))
  check('viewer ve las tres tarjetas de resumen', await evalJS(
    `document.querySelectorAll('.settings-cards .summary-card').length === 3`))
  check('viewer ve Mi cuenta (cambio propio)', await evalJS(
    `!!document.querySelector('input[name=me-identifier]')`))
  check('viewer NO ve panel Usuarios', await evalJS(
    `!document.body.innerText.includes('Crear usuario')`))
  check('viewer NO ve Credenciales ni Auditoría', await evalJS(
    `!document.body.innerText.includes('Guardar credencial') && !document.body.innerText.includes('Actualizar')`))
  check('viewer abre Usuarios (bloqueado)', await gotoSection('Usuarios'))
  check('viewer ve aviso de permisos', await waitFor(
    `document.body.innerText.includes('Permisos')`))
  check('viewer sigue sin formulario de usuarios', await evalJS(
    `!document.body.innerText.includes('Crear usuario')`))
  check('viewer abre Seguridad (bloqueado)', await gotoSection('Seguridad'))
  check('viewer sin Credenciales ni Auditoría', await evalJS(
    `!document.body.innerText.includes('Guardar credencial') && !document.body.innerText.includes('Actualizar')`))
  await shot('09-settings-viewer.png')

  // viewer attempting a write through the API must get403 from the browser session
  const forbidden = await evalJS(`(async () => {
    const token = localStorage.getItem('monitorloom.token')
    const r = await fetch('/api/v1/users', { headers: { Authorization: 'Bearer ' + token } })
    return r.status
  })()`)
  check('viewer GET /users desde el navegador = 403', forbidden === 403, `got ${forbidden}`)

  ws.close()
  chrome.kill()
  console.log(`\nRESULTADO UI: ${passed.length} PASS / ${failed.length} FAIL`)
  console.log(`Screenshots en ${SHOTS}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error('ERROR:', e); process.exit(1) })
