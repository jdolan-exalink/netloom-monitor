/* AttackMap — frontend */
const $ = (s) => document.querySelector(s);
const KIND_LABEL = { scan: "Escaneo", block: "Bloqueo", drop: "Descarte" };
const KIND_COLOR = { scan: "#f5a524", block: "#c084fc", drop: "#f43f5e" };
const PORT_NAMES = { 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 80: "HTTP", 110: "POP3",
  123: "NTP", 135: "RPC", 139: "NetBIOS", 143: "IMAP", 161: "SNMP", 443: "HTTPS", 445: "SMB", 554: "RTSP",
  1433: "MSSQL", 1723: "PPTP", 1900: "SSDP", 2323: "Telnet alt", 3306: "MySQL", 3389: "RDP", 5060: "SIP",
  5432: "PostgreSQL", 5900: "VNC", 6379: "Redis", 8080: "HTTP alt", 8291: "Winbox", 8728: "RouterOS API",
  8443: "HTTPS alt", 9200: "Elastic", 27017: "MongoDB", 37215: "Huawei HG" };

const state = { hours: 24, device: "", kind: "", arcs: true, home: null, blocked: [], cfg: null };
let map, pointsLayer, arcsLayer, homeMarker, chart, refreshTimer, activeArcs = 0;

const flag = (cc) => cc && cc.length === 2
  ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "🏳";
const fmtN = (n) => (n ?? 0).toLocaleString("es-AR");
const fmtT = (ts) => new Date(ts * 1000).toLocaleTimeString("es-AR", { hour12: false });
const fmtDT = (ts) => new Date(ts * 1000).toLocaleString("es-AR", { hour12: false });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const portLabel = (p, proto) => p == null ? (proto || "–") : `${p}${PORT_NAMES[p] ? " · " + PORT_NAMES[p] : ""}`;

async function api(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
const qs = () => new URLSearchParams({ hours: state.hours, device: state.device, kind: state.kind }).toString();

/* ------------------------------------------------------------------ mapa */
function initMap() {
  map = L.map("map", { worldCopyJump: true, minZoom: 2, zoomControl: true, attributionControl: true })
    .setView([15, 0], 2);
  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a> · IP geo: <a href="https://db-ip.com">DB-IP</a>',
    subdomains: "abcd", maxZoom: 10,
  }).addTo(map);
  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png", {
    subdomains: "abcd", maxZoom: 10, opacity: 0.45, pane: "shadowPane",
  }).addTo(map);
  pointsLayer = L.layerGroup().addTo(map);
  arcsLayer = L.layerGroup().addTo(map);
  const h = state.home;
  homeMarker = L.marker([h.lat, h.lon], {
    icon: L.divIcon({ className: "home-icon", html: "<i></i><b></b>", iconSize: [0, 0] }),
    zIndexOffset: 1000,
  }).bindTooltip(`🛡 ${esc(h.name)}`, { direction: "top" }).addTo(map);
}

function drawPoints(points) {
  pointsLayer.clearLayers();
  if (!points.length) return;
  const max = Math.max(...points.map((p) => p.n));
  for (const p of points) {
    const k = Math.sqrt(p.n / max);
    const color = k > 0.6 ? "#f43f5e" : k > 0.3 ? "#fb923c" : "#f5a524";
    const m = L.circleMarker([p.lat, p.lon], {
      radius: 3 + k * 20, color, weight: 1, fillColor: color, fillOpacity: 0.28 + k * 0.3,
    });
    const ips = p.sample.map((ip) => `<a data-ip="${esc(ip)}">${esc(ip)}</a>`).join("<br>");
    m.bindPopup(`<b>${flag(p.cc)} ${esc(p.city || "")}${p.city ? ", " : ""}${esc(p.country || p.cc || "?")}</b><br>
      ${fmtN(p.n)} eventos · ${fmtN(p.ips)} IPs<br>Último: ${fmtDT(p.last)}<hr style="border-color:#1f2a3a">${ips}${p.ips > 8 ? "<br>…" : ""}`);
    m.bindTooltip(`${flag(p.cc)} ${esc(p.city || p.country || "")} — ${fmtN(p.n)}`, { direction: "top" });
    pointsLayer.addLayer(m);
  }
}

function arcPoints(a, b, steps = 48) {
  let [lat1, lon1] = a; const [lat2, lon2] = b;
  if (lon1 - lon2 > 180) lon1 -= 360; else if (lon2 - lon1 > 180) lon1 += 360;  // camino corto
  const dx = lon2 - lon1, dy = lat2 - lat1, d = Math.hypot(dx, dy);
  const cx = (lon1 + lon2) / 2 - dy * 0.25, cy = (lat1 + lat2) / 2 + dx * 0.25 + d * 0.08;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([u * u * lat1 + 2 * u * t * cy + t * t * lat2, u * u * lon1 + 2 * u * t * cx + t * t * lon2]);
  }
  return pts;
}

function fireArc(e) {
  if (!state.arcs || e.lat == null || activeArcs > 40 || document.hidden) return;
  activeArcs++;
  const home = [state.home.lat, state.home.lon];
  const line = L.polyline(arcPoints([e.lat, e.lon], home), { className: `arc ${e.kind}`, interactive: false });
  arcsLayer.addLayer(line);
  line._path?.setAttribute("pathLength", "100");
  const src = L.circleMarker([e.lat, e.lon], { radius: 3, color: KIND_COLOR[e.kind], weight: 1, fillOpacity: 1, interactive: false });
  arcsLayer.addLayer(src);
  setTimeout(() => {
    const hit = L.marker(home, { icon: L.divIcon({ className: "", html: `<div class="hit ${e.kind}"></div>`, iconSize: [0, 0] }), interactive: false });
    arcsLayer.addLayer(hit);
    setTimeout(() => arcsLayer.removeLayer(hit), 1100);
  }, 1300);
  setTimeout(() => { arcsLayer.removeLayer(line); arcsLayer.removeLayer(src); activeArcs--; }, 2700);
}

/* ------------------------------------------------------------- paneles */
function rankList(el, rows, render) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  el.innerHTML = rows.length ? rows.map((r) => {
    const [label, attrs] = render(r);
    return `<li ${attrs || ""}><div class="bar" style="width:${(r.n / max) * 100}%"></div>
      <span>${label}</span><span class="n">${fmtN(r.n)}</span></li>`;
  }).join("") : `<li><span class="sub">Sin datos en el rango</span></li>`;
}

function renderStats(s) {
  $("#k-events").textContent = fmtN(s.totals.events);
  $("#k-ips").textContent = fmtN(s.totals.ips);
  $("#k-countries").textContent = fmtN(s.totals.countries);
  $("#k-ports").textContent = fmtN(s.totals.ports);
  rankList($("#r-countries"), s.countries, (r) => [`${flag(r.cc)} ${esc(r.country || r.cc)} <span class="sub">${fmtN(r.ips)} IPs</span>`]);
  rankList($("#r-ips"), s.ips, (r) => [`${flag(r.cc)} ${esc(r.src)} <span class="sub">${esc(r.org || r.city || "")}</span>`, `data-ip="${esc(r.src)}"`]);
  rankList($("#r-ports"), s.ports, (r) => [`<b>${esc(portLabel(r.dst_port))}</b> <span class="sub">${esc(r.proto || "")}</span>`]);
  rankList($("#r-asns"), s.asns, (r) => [`AS${r.asn} <span class="sub">${esc(r.org || "")} · ${fmtN(r.ips)} IPs</span>`]);
  drawPoints(s.points);
  drawChart(s);
}

function drawChart(s) {
  const buckets = new Map();
  for (const r of s.timeline) {
    if (!buckets.has(r.t)) buckets.set(r.t, { scan: 0, block: 0, drop: 0 });
    buckets.get(r.t)[r.kind] = r.n;
  }
  // rellenar huecos para que el eje sea continuo
  const now = Date.now() / 1000, start = Math.floor((now - state.hours * 3600) / s.bucket) * s.bucket;
  const labels = [], data = { scan: [], block: [], drop: [] };
  for (let t = start; t <= now; t += s.bucket) {
    const b = buckets.get(t) || { scan: 0, block: 0, drop: 0 };
    labels.push(state.hours > 48 ? new Date(t * 1000).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit" })
      : new Date(t * 1000).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false }));
    for (const k of Object.keys(data)) data[k].push(b[k] || 0);
  }
  const datasets = Object.keys(data).map((k) => ({ label: KIND_LABEL[k], data: data[k], backgroundColor: KIND_COLOR[k], borderWidth: 0, stack: "s" }));
  if (!chart) {
    chart = new Chart($("#chart"), {
      type: "bar", data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
        plugins: { legend: { position: "right", labels: { color: "#7d8aa0", boxWidth: 10, font: { size: 11 } } },
          tooltip: { mode: "index", intersect: false } },
        scales: {
          x: { stacked: true, ticks: { color: "#7d8aa0", maxTicksLimit: 12, font: { size: 10 } }, grid: { display: false } },
          y: { stacked: true, ticks: { color: "#7d8aa0", font: { size: 10 } }, grid: { color: "#1a2433" } },
        },
      },
    });
  } else {
    chart.data.labels = labels; chart.data.datasets.forEach((d, i) => (d.data = datasets[i].data)); chart.update();
  }
}

function feedRow(e, isNew) {
  const li = document.createElement("li");
  li.dataset.ip = e.src;
  if (isNew) li.className = "new";
  li.innerHTML = `<span class="t">${fmtT(e.ts)}</span><span>${flag(e.cc)}</span>
    <span class="ip"><span class="pill ${e.kind}">${KIND_LABEL[e.kind] || e.kind}</span> ${esc(e.src)}</span>
    <span class="p">${esc(e.proto || "")} ${e.dst_port ?? ""}</span>`;
  li.title = `${e.device} · ${e.country || ""} ${e.city || ""} · ${e.org || ""}`;
  return li;
}

function pushFeed(events) {
  const ul = $("#feed");
  for (const e of events) ul.prepend(feedRow(e, true));
  while (ul.children.length > 300) ul.lastChild.remove();
}

function renderBlocked() {
  const f = $("#b-filter").value.toLowerCase();
  const rows = state.blocked.filter((b) => !f || JSON.stringify(b).toLowerCase().includes(f));
  $("#b-body").innerHTML = rows.slice(0, 1000).map((b) => `<tr data-ip="${esc((b.address || "").split("/")[0])}">
    <td>${esc(b.address)}</td><td>${flag(b.cc)} ${esc(b.cc || "")}</td><td>${esc(b.device)}</td><td>${esc(b.timeout || "–")}</td></tr>`).join("")
    || `<tr><td colspan="4" style="color:#7d8aa0">Sin IPs en las listas</td></tr>`;
  $("#k-blocked").textContent = fmtN(state.blocked.length);
}

function renderStatus(list) {
  $("#devices").innerHTML = list.map((d) => `<span class="chip ${d.ok ? "ok" : d.ok === false ? "err" : ""}"
     title="${esc(d.last_error || "OK")}"><i></i>${esc(d.name)}</span>`).join("");
  $("#s-body").innerHTML = list.map((d) => `<div class="dev"><b>${esc(d.name)}</b> <span class="sub">${esc(d.type)}</span>
    <div class="meta">Estado: ${d.ok ? "✅ conectado" : d.ok === false ? "❌ error" : "⏳ esperando"}
    · Último OK: ${d.last_ok ? fmtDT(d.last_ok) : "nunca"} · IPs en lista: ${fmtN(d.blocked)}</div>
    ${d.last_error ? `<div class="err">${esc(d.last_error)}</div>` : ""}</div>`).join("") || `<div class="dev">No hay equipos configurados</div>`;
}

/* ----------------------------------------------------------- detalle IP */
async function showIp(ip) {
  let d;
  try { d = await api(`/api/ip/${encodeURIComponent(ip)}`); } catch { return; }
  const blocked = d.blocked_on.length
    ? d.blocked_on.map((b) => `<span class="pill block">${esc(b.device)} · ${esc(b.list)} · expira ${esc(b.timeout || "?")}</span>`).join(" ")
    : `<span class="sub">No está en ninguna lista ahora</span>`;
  $("#modal-body").innerHTML = `
    <h2>${flag(d.cc)} ${esc(d.src)}</h2>
    <div class="sub">${esc([d.city, d.country].filter(Boolean).join(", "))} · ${d.asn ? "AS" + d.asn : ""} ${esc(d.org || "")}</div>
    <div class="grid">
      <div><span>Eventos</span><b>${fmtN(d.n)}</b></div>
      <div><span>Puertos distintos</span><b>${fmtN(d.ports.length)}</b></div>
      <div><span>Primera vez</span><b>${fmtDT(d.first)}</b></div>
      <div><span>Última vez</span><b>${fmtDT(d.last)}</b></div>
    </div>
    <p>${blocked}</p>
    <div class="links">
      <a target="_blank" rel="noopener" href="https://www.abuseipdb.com/check/${encodeURIComponent(ip)}">AbuseIPDB</a>
      <a target="_blank" rel="noopener" href="https://www.shodan.io/host/${encodeURIComponent(ip)}">Shodan</a>
      <a target="_blank" rel="noopener" href="https://viz.greynoise.io/ip/${encodeURIComponent(ip)}">GreyNoise</a>
      <a target="_blank" rel="noopener" href="https://ipinfo.io/${encodeURIComponent(ip)}">ipinfo</a>
      <a target="_blank" rel="noopener" href="https://www.virustotal.com/gui/ip-address/${encodeURIComponent(ip)}">VirusTotal</a>
    </div>
    <h3>Puertos</h3>
    <p>${d.ports.map((p) => `<span class="pill drop">${esc(p.proto || "")} ${esc(portLabel(p.dst_port))} ×${p.n}</span>`).join(" ") || "–"}</p>
    <h3>Por equipo</h3>
    <table class="tbl"><tr><th>Equipo</th><th>Tipo</th><th>Eventos</th><th>Último</th></tr>
      ${d.devices.map((x) => `<tr><td>${esc(x.device)}</td><td><span class="pill ${x.kind}">${KIND_LABEL[x.kind]}</span></td><td>${fmtN(x.n)}</td><td>${fmtDT(x.last)}</td></tr>`).join("")}</table>
    <h3>Últimos eventos</h3>
    <table class="tbl"><tr><th>Fecha</th><th>Equipo</th><th>Tipo</th><th>Destino</th><th>Detalle</th></tr>
      ${d.events.map((x) => `<tr><td>${fmtDT(x.ts)}</td><td>${esc(x.device)}</td><td><span class="pill ${x.kind}">${KIND_LABEL[x.kind]}</span></td>
        <td>${esc(x.proto || "")} ${x.dst_port ?? ""}</td><td>${esc(x.detail || "")}</td></tr>`).join("")}</table>`;
  $("#modal").classList.remove("hidden");
  if (d.lat != null) map.flyTo([d.lat, d.lon], Math.max(map.getZoom(), 4), { duration: 0.8 });
}

/* ------------------------------------------------------------- refresco */
async function refresh() {
  try {
    const [stats, blocked, status] = await Promise.all([
      api(`/api/stats?${qs()}`), api(`/api/blocked?device=${encodeURIComponent(state.device)}`), api("/api/status")]);
    renderStats(stats);
    state.blocked = blocked; renderBlocked();
    renderStatus(status);
  } catch (e) { console.warn(e); }
}
const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 4000); };

async function loadFeed() {
  const evs = await api(`/api/events?limit=150&device=${encodeURIComponent(state.device)}&kind=${state.kind}`);
  const ul = $("#feed"); ul.innerHTML = "";
  for (const e of evs) ul.append(feedRow(e, false));
}

function bump(id, add) {
  const el = $(id);
  const v = parseInt(el.textContent.replace(/\D/g, "") || "0", 10) + add;
  el.textContent = fmtN(v); el.classList.add("bump"); setTimeout(() => el.classList.remove("bump"), 400);
}

function connectStream() {
  const es = new EventSource("/api/stream");
  es.onopen = () => $("#live").classList.add("on");
  es.onerror = () => $("#live").classList.remove("on");
  es.onmessage = (m) => {
    let evs = JSON.parse(m.data);
    evs = evs.filter((e) => (!state.device || e.device === state.device) && (!state.kind || e.kind === state.kind));
    if (!evs.length) return;
    evs.sort((a, b) => a.ts - b.ts);
    pushFeed(evs);
    bump("#k-events", evs.length);
    evs.forEach((e, i) => setTimeout(() => fireArc(e), i * Math.min(400, 8000 / evs.length)));
    scheduleRefresh();
  };
}

/* ---------------------------------------------------------------- init */
async function init() {
  state.cfg = await api("/api/config");
  state.home = state.cfg.home;
  document.title = $("#title").textContent = state.cfg.title;
  for (const d of state.cfg.devices) $("#f-device").append(new Option(`${d.name} (${d.type})`, d.name));
  if (!state.cfg.geo) $("#geo-warn").classList.remove("hidden");
  initMap();

  $("#f-hours").onchange = (e) => { state.hours = +e.target.value; refresh(); };
  $("#f-device").onchange = (e) => { state.device = e.target.value; refresh(); loadFeed(); };
  $("#f-kind").onchange = (e) => { state.kind = e.target.value; refresh(); loadFeed(); };
  $("#f-arcs").onchange = (e) => { state.arcs = e.target.checked; };
  $("#b-filter").oninput = renderBlocked;
  document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => {
    document.querySelectorAll(".tabs button, .tab").forEach((x) => x.classList.remove("active"));
    b.classList.add("active"); $(`#tab-${b.dataset.tab}`).classList.add("active");
  });
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-ip]");
    if (t && !t.closest("#modal-body")) showIp(t.dataset.ip);
  });
  $("#modal-close").onclick = () => $("#modal").classList.add("hidden");
  $("#modal").onclick = (e) => { if (e.target.id === "modal") $("#modal").classList.add("hidden"); };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#modal").classList.add("hidden"); });

  await Promise.all([refresh(), loadFeed()]);
  connectStream();
  setInterval(refresh, 60000);
}
init();
