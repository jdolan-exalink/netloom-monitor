/* MonitorLoom setup-wizard E2E via Chrome DevTools Protocol.
 *
 * Preconditions (documented in docs/evidence.md):
 *  - a FRESH stack: `docker compose down -v && docker compose up --build -d`
 *    (GET /api/v1/setup/status must return initialized=false);
 *  - BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD left EMPTY in .env:
 *    otherwise the core creates the default admin / admin123 at boot, the
 *    wizard starts at the MikroTik step and this suite skips;
 *  - the fake MikroTik from /tmp/opencode/fake_mikrotik.py listening on
 *    <FAKE_MK_HOST>:18080 with user monitorloom / fake-pass-123 (reachable
 *    from the core container as well);
 *  - no dude.db/SSH target: the Dude step is asserted to render but is not
 *    executed here (covered by the live lab run).
 *
 * Run from web/: npm run e2e:setup   (CHROME_BIN to override the browser)
 */
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const WebSocket = require('ws')

const APP = 'http://localhost:3000'
const API = 'http://localhost:8080'
const SHOTS = '/tmp/opencode/shots'
const CHROME = process.env.CHROME_BIN || '/usr/bin/chromium'
const FAKE_MK_HOST = process.env.FAKE_MK_HOST || '10.87.0.251'
const FAKE_MK_USER = 'monitorloom'
const FAKE_MK_PASS = 'fake-pass-123'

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
  // --- precondition: fresh install ---------------------------------------
  const status = await getJSON(API + '/api/v1/setup/status')
  if (status.initialized) {
    console.log('SKIP: the installation is already initialized (wipe the DB first)')
    process.exit(2)
  }
  fs.mkdirSync(SHOTS, { recursive: true })

  // The host-side fake MikroTik persists state between runs: reset it so
  // every run starts from an unprepared device (checks fixable, PSD absent).
  const resetCode = await new Promise((resolve) => {
    const req = http.request(
      { host: FAKE_MK_HOST, port: 18080, path: '/__reset', method: 'POST', timeout: 5000 },
      (res) => { res.resume(); resolve(res.statusCode) },
    )
    req.on('error', () => resolve(-1))
    req.on('timeout', () => { req.destroy(); resolve(-1) })
    req.end()
  })
  console.log(`fake mikrotik reset: ${resetCode === 200 ? 'ok' : 'FAILED (' + resetCode + ')'}`)
  if (resetCode !== 200) { console.log('SKIP/FAIL: the fake MikroTik is not reachable'); process.exit(1) }

  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9223',
    '--window-size=1440,900', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' })
  process.on('exit', () => chrome.kill())

  let targets = null
  for (let i = 0; i < 40; i++) {
    try { targets = await getJSON('http://127.0.0.1:9223/json/list'); break } catch { await sleep(250) }
  }
  if (!targets) { console.log('FAIL: chromium devtools unavailable'); chrome.kill(); process.exit(1) }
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
      try { if (await evalJS(expression)) return true } catch { /* poll */ }
      await sleep(300)
    }
    console.log(`    (timeout waiting for: ${label})`)
    return false
  }
  const shot = async (name, facts = {}) => {
    const r = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'))
    sidecar[name] = {
      ...facts,
      url: await evalJS('location.href'),
      capturedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(SHOTS, 'wizard-sidecar.json'), JSON.stringify(sidecar, null, 2))
  }
  const goto = async (route) => {
    await send('Page.navigate', { url: APP + route })
    await sleep(1500)
  }
  const setField = async (root, index, value, tag = 'input') =>
    evalJS(`(() => {
      const root = ${root}
      const el = root.querySelectorAll('${tag}')[${index}]
      if (!el) return false
      const proto = ${tag === 'select' ? 'window.HTMLSelectElement.prototype' : 'window.HTMLInputElement.prototype'}
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event(${tag === 'select' ? '"change"' : '"input"'}, { bubbles: true }))
      return true
    })()`)
  const clickText = async (text) =>
    evalJS(`(() => {
      const el = Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent.trim() === ${JSON.stringify(text)})
      if (!el) return false
      el.click()
      return true
    })()`)

  await send('Page.enable')
  await send('Runtime.enable')

  // Record the check response so failures can be diagnosed from the sidecar.
  await evalJS(`(() => {
    window.__lastCheck = null
    const orig = window.fetch
    window.fetch = async (...args) => {
      const resp = await orig(...args)
      if (String(args[0]).includes('mikrotik/check')) {
        const clone = resp.clone()
        window.__lastCheck = { status: clone.status, body: await clone.text() }
      }
      return resp
    }
    return true
  })()`)

  // ---1) Boot into the wizard --------------------------------------------
  console.log('== W1: fresh install boots into /setup ==')
  await goto('/')
  check('redirected to /setup', await waitFor(`location.pathname === '/setup'`))
  check('admin step renders', await waitFor(
    `document.body.innerText.includes('Creá el administrador') ||
     document.body.innerText.includes('Crear administrador')`))
  await shot('w01-admin-step.png')

  // ---2) Create the first administrator ----------------------------------
  console.log('== W2: create the first administrator ==')
  const adminForm = `Array.from(document.querySelectorAll('form')).find(
    (f) => f.textContent.includes('Crear administrador'))`
  check('admin form found', await evalJS(`!!(${adminForm})`))
  await setField(adminForm, 0, 'Mi ISP E2E')     // tenant
  await setField(adminForm, 1, 'Central')        // site
  await setField(adminForm, 2, 'e2e-admin@monitorloom.local')
  await setField(adminForm, 3, 'e2e-password-1') // min8
  await clickText('Crear administrador')
  check('session issued and mikrotik step reached', await waitFor(
    `!!localStorage.getItem('monitorloom.token') &&
     document.body.innerText.includes('Verificar conexión')`, 25000))
  await shot('w02-after-admin.png')

  // ---3) Audit the (fake) MikroTik ---------------------------------------
  console.log('== W3: MikroTik audit ==')
  const mkForm = `Array.from(document.querySelectorAll('form')).find(
    (f) => f.textContent.includes('Verificar conexión'))`
  check('mikrotik form found', await evalJS(`!!(${mkForm})`))
  // Fields are located through their labels: the form mixes inputs and a
  // disabled mode input, so positional indices are fragile.
  const setLabeled = async (labelText, value) =>
    evalJS(`(() => {
      const root = ${mkForm}
      const label = Array.from(root.querySelectorAll('label')).find(
        (l) => l.textContent.includes(${JSON.stringify(labelText)}))
      if (!label) return false
      const el = label.querySelector('input')
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
  check('host field filled', await setLabeled('Host', FAKE_MK_HOST))
  check('port field filled', await setLabeled('Puerto', '18080'))
  check('user field filled', await setLabeled('Usuario', FAKE_MK_USER))
  check('password field filled', await setLabeled('Contraseña', FAKE_MK_PASS))
  await evalJS(`(() => {
    const root = ${mkForm}
    const sel = root.querySelectorAll('select')[0]
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
    setter.call(sel, 'http')
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await clickText('Verificar conexión')
  const reachOK = await waitFor(
    `document.body.innerText.includes('Alcanzable') &&
     document.body.innerText.includes('Detección de escaneos')`, 25000)
  if (!reachOK) {
    const diag = await evalJS(`({
      check: window.__lastCheck,
      error: (document.querySelector('.form-error') || {}).textContent || null,
      snippet: document.body.innerText.slice(0, 600),
    })`)
    console.log('    W3 DIAG:', JSON.stringify(diag))
    sidecar['w3-diagnosis'] = diag
  }
  check('reachable and checks rendered', reachOK)
  check('proposed changes listed', await evalJS(
    `document.body.innerText.toLowerCase().includes('se aplicará')`))
  check('log buffer flagged as fixable', await evalJS(
    `document.body.innerText.includes('Buffer de logs en memoria')`))
  await shot('w03-audit.png', { step: 'mikrotik-audit' })

  // ---4) Confirmed apply --------------------------------------------------
  console.log('== W4: apply monitoring rules (confirmed) ==')
  await clickText('Aplicar reglas')
  check('inline confirmation shown', await waitFor(
    `document.body.innerText.includes('Esto escribirá reglas en tu MikroTik')`))
  await shot('w04-confirm.png')
  await clickText('Sí, aplicar')
  check('application log rendered', await waitFor(
    `document.body.innerText.toLowerCase().includes('registro de aplicación')`, 25000))
  check('log buffer change applied', await evalJS(
    `document.body.innerText.includes('log_buffer')`))
  await shot('w05-applied.png')

  // ---5) Store the sealed credential -------------------------------------
  console.log('== W5: store the monitoring credential ==')
  await clickText('Siguiente')
  await sleep(800)
  const credForm = `Array.from(document.querySelectorAll('form')).find(
    (f) => f.textContent.includes('Guardar credencial'))`
  check('credential step reached', await evalJS(`!!(${credForm})`))
  // The shared MikroTik form state persists between steps; submit as-is.
  await clickText('Guardar credencial')
  check('credential stored (status flips)', await waitFor(`(async () => {
    const token = localStorage.getItem('monitorloom.token')
    const r = await fetch('/api/v1/setup/status', { headers: { Authorization: 'Bearer ' + token } })
    const s = await r.json()
    return s.mikrotik_configured === true
  })()`, 20000))
  await shot('w06-credential.png')

  // ---6) Dude step renders (not executed: needs an SSH target) -----------
  console.log('== W6: Dude step present (execution deferred to the live lab) ==')
  await clickText('Siguiente')
  await sleep(800)
  check('dude import form renders', await evalJS(
    `document.body.innerText.includes('Importar inventario y mapa')`))
  await shot('w07-dude-step.png')

  // ---7) Ready step --------------------------------------------------------
  console.log('== W7: ready ==')
  await clickText('Siguiente')
  await sleep(800)
  check('ready step offers app entry', await waitFor(
    `document.body.innerText.includes('Ir a Mapas')`))
  const counts = await evalJS(`(async () => {
    const token = localStorage.getItem('monitorloom.token')
    const r = await fetch('/api/v1/setup/status', { headers: { Authorization: 'Bearer ' + token } })
    return await r.json()
  })()`)
  check('status: initialized + mikrotik configured',
    counts && counts.initialized === true && counts.mikrotik_configured === true,
    JSON.stringify(counts))
  await shot('w08-ready.png', { counts })

  ws.close()
  chrome.kill()
  console.log(`\nRESULTADO WIZARD E2E: ${passed.length} PASS / ${failed.length} FAIL`)
  console.log(`Screenshots en ${SHOTS}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error('ERROR:', e); process.exit(1) })
