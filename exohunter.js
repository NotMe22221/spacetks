/* ExoHunter: hunt for exoplanets in real NASA light curves.
   Catalog: NASA Exoplanet Archive (data/catalog.json, refreshed nightly by scripts/build_data.py).
   Light curves: TESS / Kepler / K2 FITS files streamed live from NASA's MAST archive (public S3 bucket),
   with saved copies in data/curves/ for instant start and offline demos. */
'use strict';
{
// ------------------------------------------------------------------ utilities
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fin = x => typeof x === 'number' && isFinite(x);
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
const dec = s => { try { return decodeURIComponent(s); } catch { return s.replace(/(%[0-9a-f]{2})+/gi, m => { try { return decodeURIComponent(m); } catch { return ''; } }).replace(/%[0-9a-f]?/gi, ''); } }; // a stray % in a pasted link mustn't break the page
const slug = s => String(s || '').toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const NF = {}, nf = d => NF[d] ||= new Intl.NumberFormat('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }), NF12 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });
const fmt = (x, d = 0) => fin(x) ? nf(d).format(x).replace(/^-(?=0(\.0*)?$)/, '') : '—';
const sig = (x, n = 3) => fin(x) ? NF12.format(Number(x.toPrecision(n))) : '—';
// signed percentage for axis ticks: snaps tiny float residue to 0 so the axis never says "−0%"
const fmtPct = (v, n = 3, step = 0) => { if (step && Math.abs(v) < step * 1e-6) v = 0; return (v > 0 ? '+' : v < 0 ? '−' : '') + sig(Math.abs(v * 100), n) + '%'; };
const median = a => { const b = Float64Array.from(a).sort(); const n = b.length; return n ? (n % 2 ? b[n >> 1] : (b[n / 2 - 1] + b[n / 2]) / 2) : NaN; };
const mad = (a, m) => { if (!a.length) return NaN; m = m ?? median(a); return median(Array.from(a, v => Math.abs(v - m))) * 1.4826; };
const pct = (a, p) => { const b = Float64Array.from(a).sort(); return b.length ? b[clamp(Math.round(p / 100 * (b.length - 1)), 0, b.length - 1)] : NaN; };
const lb = (arr, v) => { let a = 0, b = arr.length; while (a < b) { const m = (a + b) >> 1; if (arr[m] < v) a = m + 1; else b = m; } return a; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MB = b => (b / 1048576).toFixed(b > 1e7 ? 0 : 1) + ' MB';
const jdDate = (jd, o = { month: 'short', day: 'numeric', year: 'numeric' }) => new Date((jd - 2440587.5) * 864e5).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
const C = { cy: '#00e5ff', cy2: '#8cf5ff', amb: '#ffb547', red: '#ff5c72', vio: '#b493ff', pink: '#ff82c9', hz: '#43f0b4', dim: '#a2b6cf', mut: '#7189a6', ink: '#eaf6ff' };
const PCOL = ['#00e5ff', '#ffb547', '#b493ff', '#ff82c9', '#43f0b4', '#7db4ff', '#ffe066', '#ff9b6b', '#9fffe0'];
const MCOL = { 'Transit': C.cy, 'Radial Velocity': C.amb, 'Microlensing': C.vio, 'Imaging': C.pink };
const S3 = 'https://stpubdata.s3.amazonaws.com';
const SESAME = 'https://cds.unistra.fr/cgi-bin/nph-sesame/-oxpIF/S?';
// Orbital periods (days) of the two stars in planet hosts whose stars eclipse each other
const BIN_P = { 'Kepler-16': 41.0792, 'Kepler-34': 27.7958, 'Kepler-35': 20.7337, 'Kepler-38': 18.7953, 'Kepler-47': 7.4484, 'PH1': 20.0002, 'Kepler-413': 10.1161, 'Kepler-453': 27.322, 'Kepler-1647': 11.2588, 'Kepler-1661': 28.1626, 'TOI-1338 A': 14.6086, 'TIC 172900988 Aa': 19.6577, 'Kepler-1660 A': 18.6122 };
const RSUN_RE = 109.08, RSUN_RJ = 9.731, RSUN_AU = 0.00465047;

let toastT;
function toast(msg, ms = 4200) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

const csize = new WeakMap(), credraw = new Map();
const cro = new ResizeObserver(es => {
  const fns = new Set();
  for (const e of es) { const r = e.contentRect, old = csize.get(e.target); csize.set(e.target, [r.width, r.height]); if ((!old || old[0] !== r.width || old[1] !== r.height) && r.width > 0) { const f = credraw.get(e.target); if (f) fns.add(f); } }
  for (const f of fns) f();
});
function watchCanvas(c, redraw) { if (redraw) credraw.set(c, redraw); cro.observe(c); }
function canvas2d(c) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  let sz = csize.get(c); if (!sz || !sz[0]) { if (!sz) cro.observe(c); sz = [c.clientWidth, c.clientHeight]; }
  const w = sz[0] || 300, h = sz[1] || 150;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}
function niceStep(range, target) {
  const raw = range / Math.max(1, target), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
function starRGB(T) { // approximate blackbody colour
  T = clamp(T || 5772, 1500, 40000) / 100; let r, g, b;
  if (T <= 66) { r = 255; g = 99.47 * Math.log(T) - 161.12; b = T <= 19 ? 0 : 138.52 * Math.log(T - 10) - 305.04; }
  else { r = 329.7 * (T - 60) ** -0.1332; g = 288.12 * (T - 60) ** -0.0755; b = 255; }
  return [r, g, b].map(v => Math.round(clamp(v, 0, 255)));
}
const rgb = (a, al = 1) => `rgba(${a[0]},${a[1]},${a[2]},${al})`;

// ------------------------------------------------------------------ state
const S = {
  F: {}, hosts: new Map(), bySlug: new Map(), planets: [], curves: new Map(), fa: new Map(), index: [],
  sectors: {}, kq: {}, cat: null, target: null, lc: null, A: null, sens: 46, sel: null, flat: true,
  view: null, hiPlanet: null, fold: null, bls: null, online: null, loadId: 0, ctrl: null, factI: 0, facts: [],
};

// ------------------------------------------------------------------ animated background + shared frame loop
const anims = new Set();
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sky = (() => {
  const c = $('#sky'), g = c.getContext('2d'); let stars = [], w = 0, h = 0, H = 0;
  function resize() { // new stars only when the width changes: phones resize as their address bar hides
    const dpr = Math.min(devicePixelRatio || 1, 2), nw = innerWidth, nh = innerHeight;
    c.width = nw * dpr; c.height = nh * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (nw !== w || !stars.length) {
      H = Math.max(nh, screen.height || 0);
      stars = Array.from({ length: Math.round(nw * H / 4200) }, () => ({ x: Math.random() * nw, y: Math.random() * H, r: Math.random() ** 3 * 1.7 + 0.25, a: Math.random() * 0.7 + 0.2, p: Math.random() * 6.28, s: Math.random() * 0.7 + 0.2, c: Math.random() < 0.16 ? (Math.random() < 0.5 ? '190,225,255' : '255,222,190') : '255,255,255' }));
    }
    w = nw; h = nh; draw(performance.now());
  }
  function draw(t) {
    g.clearRect(0, 0, w, h);
    for (const s of stars) {
      const y = reduceMotion ? s.y : (s.y + t * 0.0035 * s.s) % H; if (y > h + 2) continue;
      const a = s.a * (reduceMotion ? 1 : 0.62 + 0.38 * Math.sin(t * 0.0011 * s.s + s.p));
      g.fillStyle = `rgba(${s.c},${a.toFixed(3)})`; g.beginPath(); g.arc(s.x, y, s.r, 0, 6.2832); g.fill();
    }
  }
  addEventListener('resize', resize); resize();
  return { draw };
})();
let lastFrame = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden || t - lastFrame < 32) return;
  lastFrame = t;
  if (!reduceMotion) sky.draw(t);
  for (const f of anims) f(t);
}
requestAnimationFrame(frame);
setInterval(() => { const d = new Date(); $('#clock').textContent = 'UTC ' + d.toISOString().slice(11, 19); if (d.getSeconds() % 15 === 0) nextTransit(); }, 1000);
function nextTransit() { // a live countdown to the next time one of this star's planets crosses it, from NASA's timetable
  const el = $('#tnext'), tg = S.target, now = Date.now() / 864e5 + 2440587.5;
  let best = null;
  for (const p of tg?.kind === 'host' ? tg.planets : []) {
    if (!p.tr || !p.P || !p.T0 || tg.cb) continue;
    const n = Math.ceil((now - p.T0) / p.P), at = p.T0 + n * p.P, err = Math.hypot(p.T0e || 0, n * (p.Pe || 0));
    if (err > 0.25 || at - now > 400) continue; // too uncertain (or too far off) to count down to
    if (!best || at < best.at) best = { p, at, err };
  }
  el.hidden = !best; if (!best) return;
  const m = Math.round((best.at - now) * 1440), t = m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 1440)} days`;
  const hSince = (now - (best.at - best.p.P)) * 24, live = best.p.D && hSince < best.p.D / 2; // still inside the last transit
  el.innerHTML = live ? `<i class="dot" style="--c:${C.hz}"></i><span><b>${esc(best.p.n)}</b> is crossing its star <b>right now</b></span>`
    : `<i class="dot"></i><span>Next transit: <b>${esc(best.p.letter || best.p.n)}</b> in <span class="num">${t}</span>${best.err > 1 / 24 ? ` <span title="Uncertainty in NASA's timetable">±${sig(best.err * 24, 1)} h</span>` : ''}</span>`;
  el.title = `${best.p.n} next crosses its star around ${jdDate(best.at)} UTC (NASA Exoplanet Archive timetable)`;
}

// ------------------------------------------------------------------ loading
async function fetchBytes(url, { signal, onProgress } = {}) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url, location.href).host}`);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); onProgress?.(b.length, total); return b; }
  const reader = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(got, total); }
  const out = new Uint8Array(got); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function fetchJSON(url, opts) { return JSON.parse(new TextDecoder().decode(await fetchBytes(url, opts))); }

function ingest(cat) {
  S.cat = cat; cat.fields.forEach((k, i) => S.F[k] = i);
  S.sectors = cat.tess.sectors; S.kq = cat.kepler.quarters;
  const meth = cat.methods, facs = cat.facilities, tels = cat.telescopes || [];
  const starKeys = ['tic', 'hd', 'hip', 'ra', 'dec', 'd', 'V', 'Tm', 'Km', 'spt', 'Ts', 'Rs', 'Ms', 'age', 'met', 'logg', 'rot', 'sd', 'sn', 'pn', 'cb', 'kic', 'epic', 'k2c'];
  for (const r of cat.rows) {
    const p = {}; cat.fields.forEach((k, i) => p[k] = r[i]);
    p.method = meth[p.m] ?? 'Unknown'; p.facility = facs[p.fac] ?? ''; p.telescope = tels[p.tel] ?? '';
    p.letter = p.n.startsWith(p.h) ? p.n.slice(p.h.length).trim() : p.n.split(' ').pop();
    let h = S.hosts.get(p.h);
    if (!h) { h = { kind: 'host', name: p.h, slug: slug(p.h), planets: [] }; S.hosts.set(p.h, h); S.bySlug.set(h.slug, h); }
    for (const k of starKeys) if (h[k] == null && p[k] != null) h[k] = p[k];
    if (p.koi && !h.koi) h.koi = p.koi;
    h.planets.push(p); S.planets.push(p);
  }
  for (const h of S.hosts.values()) {
    h.sectors = cat.tess.hosts[h.name] || null;
    h.planets.sort((a, b) => (a.P || 1e9) - (b.P || 1e9) || a.n.localeCompare(b.n));
    h.planets.forEach((p, i) => p.col = PCOL[i % PCOL.length]);
    h.year = Math.min(...h.planets.map(p => p.y || 9999));
    h.transits = h.planets.some(p => p.tr);
    h.hasLC = !!(h.sectors || h.kic || h.epic);
  }
}

const ALIAS = { 'Proxima Cen': ['Proxima Centauri', 'Proxima'], '51 Peg': ['51 Pegasi'], 'tau Cet': ['Tau Ceti'], "Barnard's star": ['Barnards Star'], 'eps Eri': ['Epsilon Eridani'], 'KOI-351': ['Kepler-90'], 'eps Ind A': ['Epsilon Indi'], 'bet Pic': ['Beta Pictoris'], '55 Cnc': ['55 Cancri'], 'GJ 581': ['Gliese 581'], 'GJ 436': ['Gliese 436'], 'GJ 1214': ['Gliese 1214'], 'GJ 876': ['Gliese 876'], 'GJ 667 C': ['Gliese 667 C'], 'HD 39091': ['Pi Mensae', 'pi Men'], 'TOI-1338 A': ['TOI-1338'], 'ups And': ['Upsilon Andromedae'], '47 UMa': ['47 Ursae Majoris'], 'tau Boo': ['Tau Bootis'], 'gam Cep': ['Gamma Cephei'], 'alf Tau': ['Aldebaran'], 'eps Tau': ['Epsilon Tauri'], 'HD 209458': ['Osiris'], 'Kepler-1660 A': ['Kepler-1660'] };
function buildIndex() {
  const ix = [];
  const add = (key, item) => { const k = norm(key); if (k) ix.push({ k, item }); };
  for (const h of S.hosts.values()) {
    const item = { type: 'host', h, label: h.name }, al = ALIAS[h.name] || [];
    add(h.name, item); if (h.hd) add(h.hd, item); if (h.hip) add(h.hip, item);
    if (h.tic) add('TIC ' + h.tic, item); if (h.kic) add('KIC ' + h.kic, item); if (h.epic) add('EPIC ' + h.epic, item);
    if (h.koi) add(h.koi, item);
    for (const a of al) add(a, item);
    for (const p of h.planets) { const it = { type: 'planet', h, p, label: p.n }; add(p.n, it); for (const a of al) add(a + ' ' + p.letter, it); }
  }
  for (const f of S.fa.values()) {
    const item = { type: 'fa', f, label: f.name };
    add(f.name, item); for (const a of f.aka || []) add(a, item);
  }
  S.index = ix;
}

function search(q) {
  const n = norm(q); if (!n) return [];
  const seen = new Map();
  for (const { k, item } of S.index) {
    let s = 0;
    if (k === n) s = 100; else if (k.startsWith(n)) s = 80 - Math.min(20, (k.length - n.length)); else if (n.length > 2 && k.includes(n)) s = 45 - Math.min(15, k.length - n.length);
    if (!s) continue;
    if (item.type === 'planet') s -= 6;
    if (item.type === 'fa') s += 4;
    const h = item.h;
    if (h) { if (S.curves.has(h.slug)) s += 6; if (h.transits && h.hasLC) s += 3; s += Math.min(4, h.planets.length); }
    const id = item.type + ':' + (item.p?.n || item.h?.name || item.f?.id);
    if (!seen.has(id) || seen.get(id).s < s) seen.set(id, { s, item });
  }
  const res = [...seen.values()].sort((a, b) => b.s - a.s || a.item.label.localeCompare(b.item.label)).slice(0, 9).map(x => x.item);
  return res.length || n.length < 4 ? res : fuzzy(n);
}
function lev(a, b, max) { // edit distance, giving up past max
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let lo = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); lo = Math.min(lo, cur[j]); }
    if (lo > max) return max + 1; prev = cur;
  }
  return prev[b.length];
}
function fuzzy(n) {
  const max = n.length >= 7 ? 2 : 1, out = new Map();
  for (const { k, item } of S.index) {
    if (item.type === 'planet') continue;
    const d = Math.min(lev(n, k, max), k.length > n.length ? lev(n, k.slice(0, n.length), max) + 0.5 : 9);
    if (d > max) continue;
    const id = item.h?.name || item.f?.id, s = d - (item.h && S.curves.has(item.h.slug) ? 0.3 : 0) - (item.type === 'fa' ? 0.3 : 0);
    if (!out.has(id) || out.get(id).s > s) out.set(id, { s, item: { ...item, fuzzy: true } });
  }
  return [...out.values()].sort((a, b) => a.s - b.s).slice(0, 5).map(x => x.item);
}

// ------------------------------------------------------------------ header: catalog + live link
async function checkLink() {
  const chip = $('#linkchip'), txt = $('#linktxt');
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 9000);
    const r = await fetch(`${S3}/?list-type=2&max-keys=1&prefix=tess/public/tid/s0001/`, { signal: ctl.signal });
    clearTimeout(to);
    if (!r.ok) throw new Error(r.status);
    S.online = true; chip.className = 'chip'; txt.textContent = 'Live link to NASA MAST';
    chip.title = 'Light curves stream directly from NASA’s MAST archive (STScI)';
  } catch (e) {
    S.online = false; chip.className = 'chip dead'; txt.textContent = 'MAST unreachable: using saved NASA data';
    chip.title = 'Could not reach NASA’s MAST archive from this browser. Saved copies of real NASA light curves are used instead.';
  }
}

// ------------------------------------------------------------------ light-curve sources
const pad = (x, n) => String(x).padStart(n, '0');
function tessURL(tic, sec) {
  const s = S.sectors[sec], t = pad(tic, 16), ss = pad(sec, 4);
  return `${S3}/tess/public/tid/s${ss}/${t.slice(0, 4)}/${t.slice(4, 8)}/${t.slice(8, 12)}/${t.slice(12)}/${s[0]}-s${ss}-${t}-${s[1]}-s_lc.fits`;
}
const withTimeout = (signal, ms) => AbortSignal.any && AbortSignal.timeout ? AbortSignal.any([signal, AbortSignal.timeout(ms)].filter(Boolean)) : signal;
async function s3list(prefix, signal) {
  const r = await fetch(`${S3}/?list-type=2&prefix=${encodeURIComponent(prefix)}`, { signal: withTimeout(signal, 10000) });
  if (!r.ok) throw new Error('S3 ' + r.status);
  const x = await r.text();
  return [...x.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]);
}
function nTransits(p, a, b) {
  if (!p.tr || p.cb || !p.P || !p.T0 || a == null) return 0; // two-star planets keep no fixed timetable
  return Math.max(0, Math.floor((b - p.T0) / p.P) - Math.ceil((a - p.T0) / p.P) + 1);
}
function pDepth(p, tg) {
  if (p.dep) return p.dep / 100;
  if (p.k) return p.k * p.k;
  if (p.R && (tg.Rs || 1)) return (p.R / RSUN_RE / (tg.Rs || 1)) ** 2;
  return 1e-3;
}
function scoreSource(src, tg) {
  let s = 0;
  for (const p of tg.planets || []) s += nTransits(p, src.a + src.toff, src.b + src.toff) * Math.sqrt(pDepth(p, tg));
  if (src.mission === 'Kepler') s = s * 3 + (tg.cb ? 1 : 0);
  return s + (src.mission === 'TESS' ? src.n / 1e4 : 0) + (src.partial ? -0.5 : 0);
}
async function keplerSources(kic, signal) {
  const k = pad(kic, 9), out = [];
  for (const key of await s3list(`kepler/public/lightcurves/${k.slice(0, 4)}/${k}/`, signal)) {
    const m = key.match(/kplr\d{9}-(\d{13})_llc\.fits$/); const q = m && S.kq[m[1]];
    if (q) out.push({ mission: 'Kepler', seg: `Quarter ${q[0]}${m[1] === '2010009091648' ? ' (first part)' : ''}`, n: q[0], url: `${S3}/${key}`, toff: 2454833, a: q[1], b: q[2], partial: m[1] === '2010009091648' });
  }
  return out;
}
async function k2Sources(epic, camps, signal) {
  const e = pad(epic, 9), out = [];
  for (const c0 of String(camps || '').split(',')) {
    const c = c0.replace(/\D/g, ''); if (!c) continue;
    for (const dir of [`c${c}`, ...(['9', '10', '11'].includes(c) ? [`c${c}1`, `c${c}2`] : [])]) {
      let keys = []; try { keys = await s3list(`k2/public/lightcurves/${dir}/${e.slice(0, 4)}00000/${e.slice(4, 6)}000/ktwo${e}-`, signal); } catch (err) { if (err.name === 'AbortError') throw err; }
      for (const key of keys) if (key.endsWith('_llc.fits')) out.push({ mission: 'K2', seg: `Campaign ${c}`, n: +c, url: `${S3}/${key}`, toff: 2454833, a: null, b: null });
      if (out.length) break;
    }
  }
  return out;
}
async function sourcesFor(tg, signal, onScan) {
  const out = [];
  if (tg.kic) { try { out.push(...await keplerSources(tg.kic, signal)); } catch (e) { if (e.name === 'AbortError') throw e; } }
  if (tg.tic && tg.sectors) for (const s of tg.sectors) { const x = S.sectors[s]; if (x) out.push({ mission: 'TESS', seg: `Sector ${s}`, n: s, url: tessURL(tg.tic, s), toff: 2457000, a: x[2], b: x[3] }); }
  else if (tg.tic && tg.kind !== 'host') out.push(...await scanTess(tg.tic, signal, onScan));
  if (tg.epic && tg.k2c) { try { out.push(...await k2Sources(tg.epic, tg.k2c, signal)); } catch (e) { if (e.name === 'AbortError') throw e; } }
  return out;
}
async function scanTess(tic, signal, onScan) { // any star: ask MAST which TESS sectors hold a 2-minute light curve
  const t = pad(tic, 16), secs = Object.keys(S.sectors).map(Number).sort((a, b) => a - b), out = [];
  let done = 0, i = 0;
  async function worker() {
    while (i < secs.length) {
      const s = secs[i++];
      try {
        const keys = await s3list(`tess/public/tid/s${pad(s, 4)}/${t.slice(0, 4)}/${t.slice(4, 8)}/${t.slice(8, 12)}/${t.slice(12)}/`, signal);
        const k = keys.find(k => k.endsWith('-s_lc.fits'));
        if (k) { const x = S.sectors[s]; out.push({ mission: 'TESS', seg: `Sector ${s}`, n: s, url: `${S3}/${k}`, toff: 2457000, a: x[2], b: x[3] }); }
      } catch (e) { if (e.name === 'AbortError') throw e; }
      onScan?.(++done, secs.length, out.length);
    }
  }
  await Promise.all(Array.from({ length: 10 }, worker));
  return out.sort((a, b) => a.n - b.n);
}

// ------------------------------------------------------------------ FITS reader (binary tables, big-endian)
function fitsHeader(u8, pos) {
  const cards = {}, td = new TextDecoder('ascii');
  for (;;) {
    if (pos + 2880 > u8.length) throw new Error('truncated FITS file');
    const block = td.decode(u8.subarray(pos, pos + 2880)); pos += 2880;
    for (let i = 0; i < 36; i++) {
      const card = block.slice(i * 80, i * 80 + 80), key = card.slice(0, 8).trim();
      if (key === 'END') return [cards, pos];
      if (card.slice(8, 10) !== '= ') continue;
      let v = card.slice(10).trim();
      if (v[0] === "'") cards[key] = v.slice(1, v.indexOf("'", 1)).trim();
      else { v = v.split('/')[0].trim(); const n = Number(v); cards[key] = v !== '' && !isNaN(n) ? n : v; }
    }
  }
}
function readFits(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let [h0, pos] = fitsHeader(u8, 0);
  let n = h0.NAXIS ? 1 : 0; for (let i = 1; i <= (h0.NAXIS || 0); i++) n *= h0['NAXIS' + i];
  pos += Math.ceil(n * Math.abs(h0.BITPIX || 8) / 8 / 2880) * 2880;
  const [h1, p1] = fitsHeader(u8, pos); pos = p1;
  const size = { D: 8, E: 4, J: 4, I: 2, K: 8, B: 1, L: 1, A: 1 }, cols = {}; let off = 0;
  for (let i = 1; i <= h1.TFIELDS; i++) {
    const m = String(h1['TFORM' + i]).trim().match(/^(\d*)([A-Z])/), rep = +(m[1] || 1), code = m[2];
    cols[String(h1['TTYPE' + i]).trim()] = { off, code }; off += (size[code] || 1) * rep;
  }
  const rows = h1.NAXIS2, rl = h1.NAXIS1;
  if (pos + rows * rl > u8.length) throw new Error('truncated FITS table');
  const col = name => {
    const c = cols[name]; if (!c) return null;
    const out = new Float64Array(rows);
    for (let r = 0, o = pos + c.off; r < rows; r++, o += rl)
      out[r] = c.code === 'D' ? dv.getFloat64(o) : c.code === 'E' ? dv.getFloat32(o) : c.code === 'J' ? dv.getInt32(o) : c.code === 'I' ? dv.getInt16(o) : NaN;
    return out;
  };
  return { h0, h1, col };
}
function lcFromFits(u8, src) {
  const F = readFits(u8);
  const T = F.col('TIME'), FL = F.col('PDCSAP_FLUX'), Q = F.col('QUALITY') || F.col('SAP_QUALITY'), CX = F.col('MOM_CENTR1'), CY = F.col('MOM_CENTR2');
  if (!T || !FL) throw new Error('no PDCSAP light curve in file');
  const keep = [];
  for (let i = 0; i < T.length; i++) if (isFinite(T[i]) && isFinite(FL[i]) && !((Q ? Q[i] : 0) & 175)) keep.push(i);
  if (keep.length < 50) throw new Error('almost no good data in this file');
  const med = median(keep.map(i => FL[i]));
  let t = keep.map(i => T[i]), f = keep.map(i => FL[i] / med), cx = CX ? keep.map(i => CX[i]) : null, cy = CY ? keep.map(i => CY[i]) : null;
  const dtMed = median(t.slice(1, 400).map((v, i) => v - t[i]));
  const raw = { t: Float64Array.from(t), f: Float32Array.from(f) };
  let cad = dtMed;
  if (dtMed < 0.005) { // TESS 2-min (or 20 s): bin to 10 min, exactly as the saved copies
    const w = 10 / 1440, t0 = t[0], acc = new Map();
    for (let i = 0; i < t.length; i++) {
      const k = Math.floor((t[i] - t0) / w); let a = acc.get(k); if (!a) acc.set(k, a = [0, 0, 0, 0, 0, 0]);
      a[0] += f[i]; a[1]++; if (cx && isFinite(cx[i]) && isFinite(cy[i])) { a[2] += cx[i]; a[3] += cy[i]; a[4]++; }
    }
    const ks = [...acc.keys()].sort((a, b) => a - b).filter(k => acc.get(k)[1] >= 2);
    t = ks.map(k => t0 + (k + 0.5) * w); f = ks.map(k => acc.get(k)[0] / acc.get(k)[1]);
    if (cx) { cx = ks.map(k => { const a = acc.get(k); return a[4] ? a[2] / a[4] : NaN; }); cy = ks.map(k => { const a = acc.get(k); return a[4] ? a[3] / a[4] : NaN; }); }
    cad = w;
  }
  const mission = src.mission || (F.h0.TELESCOP === 'TESS' ? 'TESS' : F.h0.MISSION || 'Kepler');
  return {
    mission, seg: src.seg, url: src.url, toff: mission === 'TESS' ? 2457000 : 2454833, tsys: mission === 'TESS' ? 'BTJD' : 'BKJD',
    cad, t: Float64Array.from(t), f: Float64Array.from(f), cx: cx && Float64Array.from(cx), cy: cy && Float64Array.from(cy),
    raw, nRaw: keep.length, live: true, bytes: u8.length, when: new Date(), rawCad: dtMed,
  };
}
function decodeSaved(c) {
  const n = c.n, t = new Float64Array(n), f = new Float64Array(n);
  let k = 0; for (let i = 0; i < n; i++) { k += c.dk[i]; t[i] = c.t0 + k * c.cad; f[i] = 1 + c.f[i] / 1e6; }
  const dec = a => a ? Float64Array.from(a, v => v == null ? NaN : v / 1e4) : null;
  return { mission: c.mission, seg: c.seg, url: c.src, toff: c.toff, tsys: c.tsys, cad: c.cad, t, f, cx: dec(c.cx), cy: dec(c.cy), raw: null, nRaw: n, live: false, rawCad: c.mission === 'TESS' ? 2 / 1440 : c.cad };
}

// ------------------------------------------------------------------ analysis: flatten, search, measure
function runMedian(t, f, W, mask, s0, s1, out) {
  const win = []; let lo = s0, hi = s0;
  const ins = v => win.splice(lb(win, v), 0, v), del = v => win.splice(lb(win, v), 1);
  for (let i = s0; i < s1; i++) {
    while (hi < s1 && t[hi] <= t[i] + W / 2) { if (!mask || !mask[hi]) ins(f[hi]); hi++; }
    while (t[lo] < t[i] - W / 2) { if (!mask || !mask[lo]) del(f[lo]); lo++; }
    const m = win.length; out[i] = m >= 4 ? (m % 2 ? win[m >> 1] : (win[m / 2 - 1] + win[m / 2]) / 2) : NaN;
  }
  let last = -1; // fill holes by linear interpolation
  for (let i = s0; i < s1; i++) if (isFinite(out[i])) {
    if (last < 0) for (let j = s0; j < i; j++) out[j] = out[i];
    else for (let j = last + 1; j < i; j++) out[j] = out[last] + (out[i] - out[last]) * (t[j] - t[last]) / (t[i] - t[last]);
    last = i;
  }
  if (last < 0) for (let i = s0; i < s1; i++) out[i] = 1; else for (let j = last + 1; j < s1; j++) out[j] = out[last];
}

function analyze(lc, tg) {
  const t = lc.t, f = lc.f, n = t.length, cad = lc.cad;
  const known = knownTransits(tg, lc);
  const maxD = Math.max(0, ...known.map(k => k.D || 0));
  const W = Math.max(lc.mission === 'TESS' ? 0.9 : 1.25, 3 * maxD / 24);
  const segs = []; let s0 = 0;
  for (let i = 1; i <= n; i++) if (i === n || t[i] - t[i - 1] > 0.5) { if (i - s0 >= 3) segs.push([s0, i]); s0 = i; }
  const segId = new Int32Array(n).fill(-1); segs.forEach(([a, b], k) => { for (let i = a; i < b; i++) segId[i] = k; });
  const trend = new Float64Array(n), r = new Float64Array(n);
  const flatten = mask => { for (const [a, b] of segs) runMedian(t, f, W, mask, a, b, trend); for (let i = 0; i < n; i++) r[i] = segId[i] < 0 ? 0 : f[i] / trend[i] - 1; };
  flatten(null);
  let res = boxSearch(t, r, cad, segId, W);
  const mask = new Uint8Array(n); let masked = 0;
  for (const e of res.ev) if (e.snr >= 7) { const h = Math.max(e.dur * 0.9, 1.5 * cad, 0.3 * (e.hi - e.lo)); for (let i = lb(t, e.lo - h); i < n && t[i] <= e.hi + h; i++) { mask[i] = 1; masked++; } }
  if (masked && masked < n * 0.6) { flatten(mask); res = boxSearch(t, r, cad, segId, W); }
  const s1 = mad(Array.from(r).filter((v, i) => !mask[i]), 0) || mad(r, 0);
  const A = { t, f, r, trend, n, cad, W, segs, segId, known, s1, ...res };
  for (const k of known) retime(k, A);
  const tr = Array.from(trend); A.varAmp = pct(tr, 98) - pct(tr, 2);
  A.posTail = pct(Array.from(r), 99.7);
  for (const e of A.ev) measure(e, A);
  A.ev.sort((a, b) => a.tc - b.tc);
  const strong = A.ev.filter(e => e.snr >= 5).sort((a, b) => b.snr - a.snr).slice(0, 80);
  A.duty = strong.reduce((s, e) => s + e.dur, 0) / Math.max(0.1, t[n - 1] - t[0]);
  for (const e of A.ev) e.v = vet(e, A, tg, lc, strong.includes(e));
  return A;
}

function boxSearch(t, r, cad, segId, W) {
  const n = t.length, cadH = cad * 24;
  const P = new Float64Array(n + 1); for (let i = 0; i < n; i++) P[i + 1] = P[i] + r[i];
  const ms = [...new Set([cadH, 0.5, 1, 1.5, 2, 3, 4, 5, 6.5, 8, 10, 13, 16, 20].filter(D => D >= cadH * 0.99 && D <= W * 24 / 2.3).map(D => Math.max(1, Math.round(D / cadH))))];
  const best = new Float64Array(n), bm = new Int32Array(n), bd = new Float64Array(n), btc = new Float64Array(n), bsd = new Float64Array(n);
  const s1 = mad(r, 0) || 1e-4;
  const sdByM = {};
  for (const m of ms) {
    const means = [], idx = [];
    for (let j = 0; j + m <= n; j++) {
      if (segId[j] < 0 || segId[j] !== segId[j + m - 1]) continue;
      if (t[j + m - 1] - t[j] > (m - 1) * cad * 1.6 + cad * 0.5) continue;
      means.push((P[j + m] - P[j]) / m); idx.push(j);
    }
    if (!means.length) continue;
    const samp = []; for (let k = 0; k < means.length; k += Math.max(1, m >> 1)) samp.push(means[k]);
    const sd = Math.max(mad(samp, 0), 0.7 * s1 / Math.sqrt(m)); sdByM[m] = sd;
    for (let k = 0; k < means.length; k++) {
      const snr = -means[k] / sd, c = idx[k] + ((m - 1) >> 1);
      if (snr > best[c]) { best[c] = snr; bm[c] = m; bd[c] = -means[k]; btc[c] = (t[idx[k]] + t[idx[k] + m - 1]) / 2; bsd[c] = sd; }
    }
  }
  const cand = []; for (let i = 0; i < n; i++) if (best[i] >= 3) cand.push(i);
  cand.sort((a, b) => best[b] - best[a]);
  const ev = [], taken = [];
  const sm = i => (r[Math.max(0, i - 1)] + r[i] + r[Math.min(n - 1, i + 1)]) / 3;
  for (const c of cand) {
    if (ev.length >= 400) break;
    const dur = bm[c] * cad, tc = btc[c];
    let lo = tc - dur / 2, hi = tc + dur / 2;
    if (best[c] >= 6) { // walk out to where the dip really starts and ends
      const thr = Math.max(2 * s1 / Math.sqrt(3), 0.08 * bd[c]);
      let i0 = clamp(lb(t, tc), 0, n - 1), i1 = i0;
      while (i0 > 0 && t[i0] > tc - 1.5 && sm(i0 - 1) < -thr && segId[i0 - 1] === segId[i0]) i0--;
      while (i1 < n - 1 && t[i1] < tc + 1.5 && sm(i1 + 1) < -thr && segId[i1 + 1] === segId[i1]) i1++;
      lo = Math.min(lo, t[i0]); hi = Math.max(hi, t[i1]);
    }
    if (taken.some(([a, b]) => hi > a && lo < b)) continue; // part of a dip we already have
    ev.push({ tc, m: bm[c], dur, boxDur: dur, depth: bd[c], snr: best[c], sd: bsd[c], lo, hi });
    taken.push([lo - dur / 2 - 2 * cad, hi + dur / 2 + 2 * cad]);
  }
  return { ev, best, bm, sdByM, s1box: s1 };
}

function idxRange(t, a, b) { return [lb(t, a), lb(t, b)]; }
function measure(e, A) {
  const { t, r, cad } = A;
  if (e.snr >= 9 && e.m > 1) { // full extent: walk out until the dip ends
    const thr = Math.max(2 * A.s1 / Math.sqrt(3), 0.08 * e.depth);
    const sm = i => (r[Math.max(0, i - 1)] + r[i] + r[Math.min(A.n - 1, i + 1)]) / 3;
    let i0 = lb(t, e.tc), i1 = i0;
    while (i0 > 0 && t[i0] > e.tc - 1.5 && sm(i0 - 1) < -thr && A.segId[i0 - 1] === A.segId[i0]) i0--;
    while (i1 < A.n - 1 && t[i1] < e.tc + 1.5 && sm(i1 + 1) < -thr && A.segId[i1 + 1] === A.segId[i1]) i1++;
    const ext = t[i1] - t[i0] + cad;
    if (ext > e.dur) e.dur = Math.min(ext, 3);
  }
  if (e.snr >= 6 && e.m > 1) e.trap = trapFit(e, A);
  if (e.trap) { e.depthFit = e.trap.depth; e.tcFit = e.trap.tc; }
  // where are we relative to gaps?
  const sg = A.segs[A.segId[clamp(lb(t, e.tc), 0, A.n - 1)]];
  e.edge = sg ? Math.min(e.tc - t[sg[0]], t[sg[1] - 1] - e.tc) : 0;
}
function trapFit(e, A) {
  const { t, r } = A, T0 = e.dur;
  const [a, b] = idxRange(t, e.tc - Math.max(1.6 * T0, T0 + 0.08), e.tc + Math.max(1.6 * T0, T0 + 0.08));
  if (b - a < 8) return null;
  let best = null;
  for (const kT of [0.6, 0.75, 0.9, 1, 1.15, 1.3, 1.5]) for (const fin_ of [0.04, 0.12, 0.2, 0.3, 0.4, 0.5]) for (const kc of [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2]) {
    const T = T0 * kT, tc = e.tc + kc * T0, tau = fin_ * T, flat = T / 2 - tau;
    let sr = 0, ss = 0;
    for (let i = a; i < b; i++) { const x = Math.abs(t[i] - tc), s = x >= T / 2 ? 0 : x <= flat ? 1 : (T / 2 - x) / tau; sr += -r[i] * s; ss += s * s; }
    if (ss <= 0) continue;
    const d = sr / ss; let chi = 0;
    for (let i = a; i < b; i++) { const x = Math.abs(t[i] - tc), s = x >= T / 2 ? 0 : x <= flat ? 1 : (T / 2 - x) / tau; chi += (r[i] + d * s) ** 2; }
    if (d > 0 && (!best || chi < best.chi)) best = { chi, T, tc, fin: fin_, depth: d };
  }
  return best;
}

function knownTransits(tg, lc) {
  const out = []; if (!tg || !tg.planets || !lc) return out;
  const a = lc.t[0], b = lc.t[lc.t.length - 1];
  for (const p of tg.planets) {
    if (!p.tr || !p.P || !p.T0) continue;
    const depOK = !!(p.dep || p.k || p.R);
    // a planet circling two stars wobbles around their centre of mass: its transits shift by hours to days,
    // and NASA's listed epoch is often the stars' eclipse, so there is no timetable to predict from
    if (tg.cb) { out.push({ p, P: p.P, T0: p.T0 - lc.toff, D: p.D || null, dep: pDepth(p, tg), depOK, col: p.col, times: [], loose: true }); continue; }
    const T0 = p.T0 - lc.toff, times = [];
    for (let k = Math.ceil((a - T0) / p.P); k <= Math.floor((b - T0) / p.P); k++) {
      const tc = T0 + k * p.P, unc = Math.sqrt((p.T0e || 0) ** 2 + ((p.Pe || 0) * Math.abs(k)) ** 2);
      times.push({ tc, unc, n: k, cov: hasData(lc.t, tc, Math.max(0.02, (p.D || 2) / 48)) });
    }
    out.push({ p, P: p.P, T0, D: p.D || null, dep: pDepth(p, tg), depOK, col: p.col, times });
  }
  return out;
}
// Published timetables drift: a tiny error in the period adds up over hundreds of orbits.
// If stacking at NASA's predicted times shows nothing but a nearby offset shows a clear, consistent dip, re-centre.
function retime(k, A) {
  const D = (k.D || 2) / 24, cov = k.times.filter(z => z.cov);
  if (cov.length < 2 || !(k.dep > 0)) return;
  const stack = off => {
    let s = 0, n = 0, neg = 0;
    for (const z of cov) { const [a, b] = idxRange(A.t, z.tc + off - D / 2, z.tc + off + D / 2); let s1 = 0; for (let i = a; i < b; i++) s1 += A.r[i]; if (b > a) { s += s1; n += b - a; if (s1 < 0) neg++; } }
    return n ? { off, snr: -s / n / (A.s1 / Math.sqrt(n)), neg, depth: -s / n } : { off, snr: 0, neg: 0, depth: 0 };
  };
  const s0 = stack(0), span = Math.min(0.2 * k.P, 0.5);
  if (s0.snr >= 4) return;
  let best = s0;
  for (let off = -span; off <= span; off += D / 6) { const v = stack(off); if (v.snr > best.snr) best = v; }
  if (best.snr >= 7 && Math.abs(best.off) > D / 2 && best.neg >= 0.6 * cov.length && best.depth < 3 * k.dep) {
    k.shift = best.off; k.T0 += best.off; for (const z of k.times) { z.tc += best.off; z.cov = hasData(A.t, z.tc, Math.max(0.02, D / 2)); }
  }
}
const shiftTxt = k => `${sig(Math.abs(k.shift * 24), 2)} h ${k.shift > 0 ? 'later' : 'earlier'}`;
function hasData(t, tc, hw) { const [a, b] = idxRange(t, tc - hw, tc + hw); return b - a >= 2; }

// ------------------------------------------------------------------ vetting: planet or false alarm?
function family(e, A) { // find a repeating period among similar dips
  const dep = x => x.depthFit || x.depth;
  const sim = A.ev.filter(o => o !== e && o.snr >= 5 && Math.abs(Math.log(dep(o) / dep(e))) < Math.log(2.3) && Math.abs(Math.log(o.dur / e.dur)) < Math.log(2.3));
  if (!sim.length) return null;
  const pool = [e, ...sim]; let best = null;
  const t0 = A.t[0], t1 = A.t[A.n - 1];
  const twin = x => Math.abs(Math.log(dep(x) / dep(e))) < Math.log(1.45) && Math.abs(Math.log(x.dur / e.dur)) < Math.log(1.5);
  for (const o of sim) for (let k = 1; k <= 6; k++) {
    const P = Math.abs(o.tc - e.tc) / k; if (P < 0.2) continue;
    const tol = Math.max(e.dur / 2, A.cad * 1.5, 0.03);
    const mem = pool.filter(x => { const ph = (x.tc - e.tc) / P; return Math.abs(ph - Math.round(ph)) * P < tol; });
    let missed = 0;
    for (let j = Math.ceil((t0 - e.tc) / P); j <= Math.floor((t1 - e.tc) / P); j++) {
      const tc = e.tc + j * P;
      if (hasData(A.t, tc, e.dur / 3 + A.cad) && !mem.some(x => Math.abs(x.tc - tc) < tol)) missed++;
    }
    // three or more on one clock, or a pair of near-identical dips with nothing missing in between
    const ok = mem.length >= 3 || (mem.length === 2 && k === 1 && !missed && mem.every(twin));
    const sc = mem.length - 0.8 * missed;
    if (ok && (!best || sc > best.sc + 1e-9)) best = { P, mem, missed, sc };
  }
  return best && best.sc >= 1.2 ? best : null;
}
// two-star hosts: is this dip on the stars' own eclipse clock?
function eclipseClock(e, A, tg) {
  const Pb = BIN_P[tg.host?.name || tg.name];
  if (!Pb) { const f = family(e, A); return f && f.mem.length >= 3 ? f.P : null; }
  const dep = x => x.depthFit || x.depth, tol = x => Math.max(0.06, 1.2 * x.dur);
  const strong = A.ev.filter(o => o.snr >= 6);
  const twin = (x, pool) => pool.some(o => { if (o === x || Math.abs(Math.log(dep(o) / dep(x))) > Math.log(1.7)) return false; const d = Math.abs(o.tc - x.tc), k = Math.round(d / Pb); return k >= 1 && Math.abs(d - k * Pb) < tol(x); });
  if (twin(e, strong)) return Pb;
  if (!A.clockT) A.clockT = strong.filter(o => twin(o, strong)).map(o => o.tc);
  return A.clockT.some(tc => { const q = (e.tc - tc) / Pb; return Math.abs(q - Math.round(q)) * Pb < tol(e); }) ? Pb : null;
}
function boxAt(A, tc, hw) { const [a, b] = idxRange(A.t, tc - hw, tc + hw); let s = 0; for (let i = a; i < b; i++) s += A.r[i]; return { n: b - a, mean: b > a ? s / (b - a) : 0 }; }
function secondary(e, A, P) {
  let s = 0, n = 0, w = 0;
  for (let j = -200; j <= 200; j++) { const tc = e.tc + (j + 0.5) * P; if (tc < A.t[0] - P || tc > A.t[A.n - 1] + P) continue; const b = boxAt(A, tc, e.dur / 2); if (b.n) { s += b.mean * b.n; n += b.n; w++; } }
  if (n < 3) return null;
  const red = (A.sdByM[e.m] || A.s1 / Math.sqrt(e.m)) / (A.s1 / Math.sqrt(e.m));
  const err = A.s1 / Math.sqrt(n) * Math.max(1, red);
  return { depth: -s / n, snr: -s / n / err, nWin: w };
}
function centroidShift(e, A, lc) {
  if (!lc.cx || !lc.cy) return null;
  const inn = [], out = [];
  const [a, b] = idxRange(A.t, e.tc - 3 * e.dur, e.tc + 3 * e.dur);
  for (let i = a; i < b; i++) { if (!isFinite(lc.cx[i]) || !isFinite(lc.cy[i])) continue; const x = Math.abs(A.t[i] - e.tc); if (x < 0.35 * e.dur) inn.push(i); else if (x > 0.65 * e.dur) out.push(i); }
  if (inn.length < 2 || out.length < 6) return null;
  const mx = a => a.reduce((s, i) => s + lc.cx[i], 0) / a.length, my = a => a.reduce((s, i) => s + lc.cy[i], 0) / a.length;
  const dx = mx(inn) - mx(out), dy = my(inn) - my(out);
  const sx = (mad(out.map(i => lc.cx[i])) || 1e-4) / Math.sqrt(inn.length), sy = (mad(out.map(i => lc.cy[i])) || 1e-4) / Math.sqrt(inn.length);
  return { shift: Math.hypot(dx, dy), sigma: Math.hypot(dx / sx, dy / sy) };
}
function sizeWord(re) {
  return re < 0.8 ? 'smaller than Earth' : re < 1.25 ? 'Earth-size' : re < 2 ? 'a super-Earth' : re < 4 ? 'a mini-Neptune' : re < 6.5 ? 'Neptune-size' : re < 10 ? 'Saturn-size' : re < 16 ? 'Jupiter-size' : re < 26 ? 'a puffed-up giant planet' : 'bigger than any known planet';
}
function sizeText(re) { return re < 15 ? `${sig(re, 2)} × Earth` : `${sig(re / 11.21, 2)} × Jupiter`; }
const ratioTxt = r => r >= 1 ? `${sig(r, 2)}× deeper than` : `${sig(1 / r, 2)}× shallower than`;

function vet(e, A, tg, lc, full) {
  const yes = [], no = [], warn = [];
  const depth = e.depthFit || e.depth, durH = e.dur * 24;
  const Rs = tg.Rs || tg.star?.Rs || null;
  const rc = (Rs || 1) * Math.sqrt(Math.max(depth, 1e-7));
  let re = rc * RSUN_RE; const rj = rc * RSUN_RJ;
  const out = { depth, durH, re, rj, Rs, tests: {} };
  const nm = esc(tg.name);
  // 1. NASA's timetable: is a known planet due here, and is this the depth it makes?
  let match = null, miss = null, near = null;
  for (const k of A.known) for (const x of k.times) {
    const d = Math.abs(e.tc - x.tc), tol = Math.max(0.6 * (k.D ? k.D / 24 : e.dur), 3 * x.unc, 1.5 * A.cad, 0.035);
    const r = depth / k.dep, depthOK = !k.depOK || (r > 1 / 3 && r < 3);
    if (d < tol) {
      if (depthOK && e.snr >= 3.5) { if (!match || d / tol < match.q) match = { k, x, d, q: d / tol, r, weak: e.snr < 5 }; }
      else if (!miss) miss = { k, x, r, weak: e.snr < 3.5 };
      continue;
    }
    // transits tugged early or late by other planets (Kepler-90 g arrives hours off schedule)
    const win = Math.min(0.2 * k.P, Math.max(0.75, 3 * (k.D || 2) / 24));
    if (d < win && e.snr >= 7 && k.depOK && r > 0.5 && r < 2 && (!near || d < near.d)) near = { k, x, d, r };
  }
  if (match) near = null;
  const mk = (match || near)?.k;
  if (match) {
    const mins = Math.round(match.d * 1440), p = match.k.p;
    yes.push(match.k.shift ? `A transit of <b>${esc(p.n)}</b> is due here once NASA's timetable is corrected: in this data its transits come ${shiftTxt(match.k)} than predicted (a tiny error in the published period adds up over hundreds of orbits).`
      : `NASA's timetable predicts a transit of <b>${esc(p.n)}</b> right here${mins > 3 ? ` (we see it ${mins} min ${e.tc > match.x.tc ? 'late' : 'early'}, within the uncertainty)` : ' (to within minutes)'}.`);
    if (match.k.depOK) yes.push(`And it's the right depth: ${sig(depth * 100, 2)}% here, ${sig(match.k.dep * 100, 2)}% expected for ${esc(p.letter || p.n)}.`);
    if (match.weak) warn.push(`On its own this dip is weak (${sig(e.snr, 2)}σ): noise makes dips like this now and then. The timing and the depth are what make it convincing.`);
  } else if (near) {
    const p = near.k.p, h = Math.abs(e.tc - near.x.tc) * 24;
    yes.push(`It arrives ${h < 1.5 ? Math.round(h * 60) + ' minutes' : sig(h, 2) + ' hours'} ${e.tc > near.x.tc ? 'after' : 'before'} NASA's timetable for <b>${esc(p.n)}</b>, with the depth that planet makes (${sig(near.k.dep * 100, 2)}%).`);
    yes.push(`Planets in crowded systems tug on each other, so their transits drift early or late. That is how several planets were discovered.`);
  } else if (miss && e.snr >= 5 && !miss.weak) {
    warn.push(`NASA's timetable has ${esc(miss.k.p.n)} crossing here, but this dip is ${ratioTxt(miss.r)} that planet makes, so something else is (also) going on.`);
  } else if (miss && miss.weak) {
    warn.push(`NASA's timetable has ${esc(miss.k.p.n)} crossing here, but this dip is too faint to tell whether it's the planet.`);
  }
  // 2. single-measurement blips (only meaningful for fast cadences)
  if (e.m === 1 && !match && A.cad < 0.01) no.push(`It lasts a single measurement (${Math.round(A.cad * 1440)} min). Most transits last an hour or more, so one-point drops are usually glitches; tiny white dwarfs are the rare exception.`);
  // 3. signal strength
  if (!match?.weak) {
    if (e.snr >= 10) yes.push(`Strong signal: <b>${sig(e.snr, 3)}σ</b>, far deeper than the star's normal flicker.`);
    else if (e.snr >= 7.1) yes.push(`Clear signal: <b>${sig(e.snr, 2)}σ</b>. Kepler required 7.1σ after adding up all of a planet's transits; one dip this strong is a good start.`);
    else if (e.snr >= 5) warn.push(`Weak: only ${sig(e.snr, 2)}σ. Noise produces dips like this now and then.`);
    else no.push(`Very weak: ${sig(e.snr, 2)}σ. Random noise makes dips this deep all the time.`);
  }
  // 4. size of whatever blocks the light
  const assume = Rs ? '' : ' (assuming a Sun-size star)';
  if (mk && mk.p.R) { re = mk.p.R; yes.push(`Blocker size: <b>${sizeText(re)}</b>, ${sizeWord(re)}: NASA's measured size for ${esc(mk.p.n)}.`); }
  else if (depth > 0.25 || rj > 3) no.push(tg.fa === 'odd' ? `It blocks <b>${sig(depth * 100, 2)}%</b> of the light. That's far too much for any planet: more like a vast cloud of dust or debris.` : `It blocks <b>${sig(depth * 100, 2)}%</b> of the system's light. No planet is big enough to do that: it takes a star.`);
  else if (rj > 2.3) warn.push(`The blocker would be ${sizeText(re)}${assume}: bigger than any known planet, so maybe a small star.`);
  else if (e.snr >= 5) yes.push(`Blocker size: <b>${sizeText(re)}</b>${assume}, ${sizeWord(re)}. That fits a planet.`);
  out.re = re;
  // 5. shape
  if (e.trap && e.snr >= 12) {
    if (e.trap.fin >= 0.4 && depth > 0.01) warn.push(`V-shaped dip with no flat bottom. Two stars grazing each other often look like this.`);
    else if (e.trap.fin <= 0.2) yes.push(`Flat-bottomed "U" shape: something fully in front of the star, as a planet should be.`);
  }
  // 6. repeats, odd/even, secondary eclipse, duration
  const fam = full && !tg.cb ? family(e, A) : null;
  const P = mk ? mk.P : fam?.P;
  if (fam && !match) yes.push(fam.mem.length === 2 ? `Two matching dips <b>${sig(fam.P, 3)} days apart</b>: a hint of an orbit, though two dips can line up by chance.` : `Repeats: <b>${fam.mem.length} matching dips every ${sig(fam.P, 3)} days</b>${fam.missed ? `, though ${fam.missed} expected repeat${fam.missed > 1 ? 's are' : ' is'} missing` : ''}. Repeating on a clock is how orbits look.`);
  else if (!mk && !tg.cb && full && e.snr >= 5 && A.t[A.n - 1] - A.t[0] > 3) warn.push(`Seen only once in this data. Planet hunters want at least two (Kepler wanted three) identical dips.`);
  if (full && fam && fam.mem.length >= 4) {
    const odd = [], even = [];
    for (const x of fam.mem) (Math.round((x.tc - e.tc) / fam.P) % 2 ? odd : even).push(x.depth);
    if (odd.length >= 2 && even.length >= 2) {
      const mo = odd.reduce((a, b) => a + b) / odd.length, me = even.reduce((a, b) => a + b) / even.length;
      const er = Math.hypot(e.sd / Math.sqrt(odd.length), e.sd / Math.sqrt(even.length));
      out.tests.oddeven = { mo, me, s: Math.abs(mo - me) / er };
      if (Math.abs(mo - me) / er > 3.5 && Math.abs(mo - me) / Math.max(mo, me) > 0.15) no.push(`Odd and even dips have different depths (${sig(mo * 100, 2)}% vs ${sig(me * 100, 2)}%): two different stars taking turns eclipsing each other. The real period would be ${sig(2 * fam.P, 3)} days.`);
      else if (e.snr >= 10) yes.push(`Odd and even dips match in depth, so it's the same object passing every time.`);
    }
  }
  if (full && P && e.snr >= 7 && !tg.cb) {
    const sec = secondary(e, A, P); out.tests.sec = sec;
    if (sec && sec.snr > 5 && (sec.depth > 0.1 * depth || sec.depth > 0.003)) no.push(`A second, shallower dip shows up halfway between (${sig(sec.depth * 100, 2)}% deep). The companion gives off its own light, so it's a star: an eclipsing binary.`);
    else if (sec && sec.snr > 5) yes.push(`A tiny dip at half-orbit (${Math.round(sec.depth * 1e6)} ppm): possibly the planet's own glow vanishing behind the star, as seen for ultra-hot Jupiters.`);
    else if (sec && depth > 0.003) yes.push(`No secondary eclipse halfway around the orbit: the companion is dark, like a planet.`);
  }
  if (P && Rs && (tg.Ms || tg.star?.Ms) && !tg.cb) {
    const Ms = tg.Ms || tg.star.Ms, a = Math.cbrt(Ms * (P / 365.25) ** 2);
    const tmax = P * 24 / Math.PI * Math.asin(Math.min(1, Rs * RSUN_AU * (1 + Math.sqrt(depth)) / a));
    out.tests.tmax = tmax;
    if (e.snr >= 7 && durH > 1.8 * tmax && durH > 1.5) warn.push(`Lasts ${sig(durH, 2)} h, but an object circling this star every ${sig(P, 3)} days should cross in at most ${sig(tmax, 2)} h. Something doesn't add up (maybe light from another star).`);
    else if (e.snr >= 7 && durH <= 1.25 * tmax) yes.push(`Its ${sig(durH, 2)}-hour length fits an orbit of ${sig(P, 3)} days around this star.`);
  }
  // 7. does the star's image shift? (skipped for stars bright enough to saturate the camera)
  const Tm = tg.Tm ?? tg.star?.Tm ?? (fin(tg.V ?? tg.star?.V) ? (tg.V ?? tg.star.V) - 0.5 : null);
  if (full && e.snr >= 8 && !(Tm < 7)) {
    const cs = centroidShift(e, A, lc); out.tests.cen = cs;
    const off = cs ? cs.shift * (1 / Math.max(depth, 1e-4) - 1) : 0; // how far from the star the dimming source would sit, in pixels
    if (cs && cs.sigma > 6 && off > 0.5 && !mk) warn.push(`The star's image shifts by ${sig(cs.shift * 100, 2)}% of a pixel during the dip (${sig(cs.sigma, 2)}σ). The dimming may be on a neighbouring star blended into the same pixels.`);
    else if (cs && cs.sigma < 3) yes.push(`The star's image doesn't shift during the dip: no sign that a neighbouring star is the one dimming.`);
  }
  // 8. gaps and stellar variability
  if (e.edge < 0.3 && !mk) warn.push(`It sits right at the edge of a data gap, where the spacecraft's data often drifts. Treat it with suspicion.`);
  const variable = (A.posTail > 0.45 * depth && depth > 0.002 && A.posTail > 6 * A.s1) || (A.duty > 0.3 && e.snr < 30);
  if (variable && !mk) no.push(`This star brightens about as much as it dims, and dips are everywhere. That's the star itself pulsing or spotted, not something passing in front.`);
  if (e.dur > 1.2 && !mk) warn.push(`It lasts ${sig(e.dur, 2)} days. Only a very distant orbit would take this long to cross, and those transits are rare.`);
  if (tg.kind === 'fa') {
    const lab = { eb: 'an eclipsing binary star', puls: 'a pulsating variable star', spots: 'a spotted, rapidly rotating star', odd: 'an irregular variable star' }[tg.fa] || 'a variable star';
    no.push(`Astronomers catalogue ${nm} as ${lab}.`);
    const np = (tg.planets || []).filter(p => !p.tr);
    if (np.length) no.push(`Its known planet, ${esc(np[0].n)}, never passes in front of the stars. It was found by ${esc(np[0].method.toLowerCase())}, not from dips like this one.`);
  }
  // planets that circle two stars: the stars eclipse each other on their own clock; the planet keeps a loose schedule
  let cbEcl = false, cbPl = null;
  if (tg.cb && !mk && e.snr >= 5) {
    const Pc = eclipseClock(e, A, tg), cands = A.known.filter(k => k.loose && k.depOK);
    const pk = cands.sort((a, b) => Math.abs(Math.log(depth / a.dep)) - Math.abs(Math.log(depth / b.dep)))[0], r = pk ? depth / pk.dep : null;
    const big = cands.length ? Math.max(...cands.map(k => k.dep)) : 0;
    if (Pc) { cbEcl = true; no.push(`${nm} is two stars circling each other, and from Earth they take turns eclipsing. This dip repeats on their <b>${sig(Pc, 4)}-day eclipse clock</b>, so it's the stars, not the planet.`); }
    else if (big && depth > 2.5 * big) { cbEcl = true; no.push(`${nm} is two stars that eclipse each other, and this dip is far deeper than any of its planets could make: one star is passing in front of the other.`); }
    else if (pk && r >= 0.4 && r <= 2.5 && e.snr >= 7) {
      cbPl = pk;
      yes.push(`It is off the two stars' ${BIN_P[tg.host?.name || tg.name] ? sig(BIN_P[tg.host?.name || tg.name], 4) + '-day ' : ''}eclipse clock, and about the depth <b>${esc(pk.p.n)}</b> makes (${sig(pk.dep * 100, 2)}%).`);
      yes.push(`A planet circling two stars doesn't keep a fixed timetable: as the stars swing around each other, its transits shift by hours or days. So there's no exact prediction to check, but this fits.`);
      if (pk.p.R) { re = out.re = pk.p.R; }
    }
  }
  if (tg.kind === 'star' && tg.otypeText && /binary|variable|pulsat|eclips/i.test(tg.otypeText)) warn.push(`SIMBAD lists this star as ${esc(tg.otypeText.toLowerCase())}.`);

  // verdict
  let cls, title, color, blurb, why, pl = mk?.p || cbPl?.p || null;
  const has = (list, re) => list.some(s => re.test(s));
  const ebOK = !tg.fa || tg.fa === 'eb';
  const eb = !cbEcl && ebOK && (has(no, /eclipsing binary|two different stars|it takes a star/) || (tg.fa === 'eb' && e.snr >= 5));
  let score = 50 + (e.snr >= 10 ? 15 : e.snr >= 7.1 ? 8 : e.snr >= 5 ? -10 : -32) + yes.length * 5 - no.length * 22 - warn.length * 10;
  if (match && !match.weak) {
    cls = 'k'; title = `Transit of ${match.k.p.n}`; color = C.cy; score = clamp(score + 25, 62, 97);
    blurb = `Right on NASA's timetable for the confirmed planet ${esc(match.k.p.n)}, and the right depth: you're watching it cross its star.`;
  } else if (match) {
    cls = 'k'; title = `Likely ${match.k.p.n}`; color = C.cy; score = clamp(score + 25, 40, 75);
    blurb = `A faint dip right where NASA's timetable puts ${esc(match.k.p.n)}, with about the depth it should have. On its own it would be too weak to trust; the prediction makes it convincing.`;
  } else if (near) {
    cls = 'k'; title = `Likely ${near.k.p.n}, off schedule`; color = C.cy; score = clamp(score + 10, 50, 88);
    blurb = `The right depth for ${esc(near.k.p.n)}, arriving a little off NASA's timetable. Neighbouring planets tug it early or late.`;
  } else if (cbEcl) {
    cls = 'x'; why = 'eb'; title = 'Not a planet: the two stars eclipsing'; color = C.red; score = Math.min(score, 8);
    blurb = `${nm} is a pair of stars. This dip is one star passing in front of the other: the eclipses astronomers had to look past to find the planet.`;
  } else if (cbPl) {
    cls = 'k'; title = `Likely ${cbPl.p.n}, crossing both stars`; color = C.cy; score = clamp(score + 10, 55, 88);
    blurb = `Not one of the stars' eclipses, and the right depth for ${esc(cbPl.p.n)}. Planets that orbit two stars don't keep a fixed timetable, so this can't be checked against a prediction, but it fits.`;
  } else if (eb) {
    cls = 'x'; why = 'eb'; title = 'False alarm: eclipsing binary'; color = C.red; score = Math.min(score, 8);
    blurb = 'The evidence points to two stars eclipsing each other, not a planet.';
  } else if (variable || ['puls', 'spots', 'odd'].includes(tg.fa)) {
    cls = 'x'; why = 'var'; color = C.red; score = Math.min(score, 12);
    title = tg.fa === 'odd' ? 'Not a planet: irregular dimming' : 'False alarm: the star itself';
    blurb = tg.fa === 'odd' ? 'These dips never repeat on a schedule and come in odd shapes. No orbiting planet can do that.' : 'The star is changing brightness on its own (pulsations or starspots), so this dip is part of the star’s own rhythm.';
  } else if (e.m === 1 || e.snr < 4.5) {
    cls = 'n'; why = 'noise'; title = e.m === 1 ? 'False alarm: a glitch' : 'Probably just noise'; color = C.mut; score = Math.min(score, 15);
    blurb = e.m === 1 ? 'A one-measurement drop: usually an instrument or pointing glitch, not something passing in front of the star.' : 'This dip is too weak to stand out from the star’s normal flicker.';
  } else if (e.edge < 0.3 && e.snr < 25) {
    cls = 'x'; why = 'sys'; title = 'Suspicious: data-gap glitch'; color = C.red; score = Math.min(score, 25);
    blurb = 'Right next to a data gap, where spacecraft heating and pointing changes create fake dips.';
  } else if (score >= 62 && e.snr >= 7.1) {
    cls = 'u'; title = 'Planet candidate!'; color = C.amb;
    blurb = 'A strong, planet-shaped dip with no known planet to explain it. This is exactly what planet hunters look for. Next steps would be more transits and a spectrograph.';
  } else {
    cls = e.snr >= 6 ? 'u' : 'n'; title = e.snr >= 6 ? 'Possible planet, needs more data' : 'Probably just noise'; color = e.snr >= 6 ? C.amb : C.mut;
    blurb = e.snr >= 6 ? 'Interesting, but not convincing yet: too weak or seen too few times.' : 'This dip is too weak to stand out from the star’s normal flicker.';
  }
  if (cls !== 'k') pl = null;
  Object.assign(out, { cls, title, color, blurb, why, yes, no, warn, score: clamp(Math.round(score), 1, 99), match, near, fam, P, pl, full: !!full });
  return out;
}

// ------------------------------------------------------------------ sensitivity
const threshold = () => 15 * (3 / 15) ** (S.sens / 100);
function flagged() { const thr = threshold(); return S.A ? S.A.ev.filter(e => e.snr >= thr) : []; }

// ------------------------------------------------------------------ main light-curve chart
const cv = $('#lc');
const M = { l: 66, r: 12, t: 26, b: 36 };
function yRange(A, x0, x1) {
  const key = `${x0},${x1},${S.flat},${S.sel?.tc}`;
  if (A.yrKey === key) return A.yr;
  A.yrKey = key; return A.yr = yRange0(A, x0, x1);
}
function yRange0(A, x0, x1) {
  const [a, b] = idxRange(A.t, x0, x1); if (b <= a) return [-0.01, 0.01];
  const val = i => S.flat ? A.r[i] : A.f[i] - 1, pw = Math.max(200, (cv.clientWidth || 900) - M.l - M.r);
  let vals = [];
  if ((b - a) / pw > 1.5) { // dense: judge the range from short averages, so noisy points and flares can't squash the dips
    const nb = clamp(Math.round((b - a) / 3), 50, 1500), w = (x1 - x0) / nb, sum = new Float64Array(nb), cnt = new Uint16Array(nb);
    for (let i = a; i < b; i++) { const v = val(i); if (!fin(v)) continue; const j = Math.min(nb - 1, Math.floor((A.t[i] - x0) / w)); sum[j] += v; cnt[j]++; }
    for (let j = 0; j < nb; j++) if (cnt[j]) vals.push(sum[j] / cnt[j]);
  } else { const step = Math.max(1, Math.floor((b - a) / 3000)); for (let i = a; i < b; i += step) { const v = val(i); if (fin(v)) vals.push(v); } }
  if (!vals.length) return [-0.01, 0.01];
  let lo = pct(vals, 0.4), hi = pct(vals, 99.6);
  const p50 = pct(vals, 50), p99 = pct(vals, 99); hi = Math.min(hi, p99 + 2 * (p99 - p50)); // flares go off the top
  const base = S.flat ? 0 : p50;
  for (const e of A.ev) if (e.snr >= 5 && e.tc > x0 && e.tc < x1) lo = Math.min(lo, -(e.depthFit || e.depth) * 1.12 + base);
  if (S.sel && S.sel.tc > x0 && S.sel.tc < x1) lo = Math.min(lo, -(S.sel.depthFit || S.sel.depth) * 1.15 + base);
  if (hi - lo < 0.001) { const c = (hi + lo) / 2; lo = Math.min(lo, c - 0.0005); hi = Math.max(hi, c + 0.0005); } // a quiet star looks quiet, not like a seismograph
  const padv = (hi - lo) * 0.12 || 1e-3; return [lo - padv, hi + padv * 0.8];
}
function drawLC() {
  const { g, w, h } = canvas2d(cv); const A = S.A;
  if (!A || !S.view) { drawSig(); return; }
  const pw = w - M.l - M.r, ph = h - M.t - M.b, { x0, x1 } = S.view, rv = S.reveal ?? 1, xr = M.l + pw * rv;
  const [y0, y1] = S.yr = yRange(A, x0, x1);
  const X = t => M.l + (t - x0) / (x1 - x0) * pw, Y = v => M.t + (1 - (v - y0) / (y1 - y0)) * ph;
  S.X = X; S.Xi = px => x0 + (px - M.l) / pw * (x1 - x0);
  // grid + axes
  g.font = '12.5px Inter,system-ui,sans-serif'; g.textBaseline = 'middle';
  const ys = niceStep(y1 - y0, 5);
  for (let j = Math.ceil(y0 / ys); j * ys <= y1; j++) {
    const v = j * ys, y = Y(v); g.strokeStyle = j === 0 ? 'rgba(0,229,255,.22)' : 'rgba(0,229,255,.07)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(M.l, Math.round(y) + 0.5); g.lineTo(w - M.r, Math.round(y) + 0.5); g.stroke();
    g.fillStyle = C.mut; g.textAlign = 'right'; g.fillText(fmtPct(v, 3, ys), M.l - 8, y);
  }
  const tstart = A.t[0], xs = niceStep(x1 - x0, Math.max(3, Math.floor(pw / 95)));
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (let d = Math.ceil((x0 - tstart) / xs) * xs; tstart + d <= x1; d += xs) {
    const x = X(tstart + d); g.strokeStyle = 'rgba(0,229,255,.06)'; g.beginPath(); g.moveTo(Math.round(x) + 0.5, M.t); g.lineTo(Math.round(x) + 0.5, h - M.b); g.stroke();
    g.fillStyle = C.mut; g.fillText(sig(d, 4), x, h - M.b + 6);
  }
  g.fillStyle = C.mut; g.textAlign = 'right'; g.fillText('days →', w - M.r, h - M.b + 20);
  g.textAlign = 'left'; g.fillText('↕ brightness, %', 6, h - M.b + 20);
  g.save(); g.beginPath(); g.rect(M.l, M.t - 20, pw * rv, ph + 20); g.clip();
  // flagged dip bands
  const thr = threshold(), fl = A.ev.filter(e => e.snr >= thr || e === S.sel);
  S.bands = [];
  fl.forEach(e => {
    const col = e.v.color, half = Math.max(e.dur / 2, 3 * (x1 - x0) / pw);
    const xa = X(e.tc - half), xb = X(e.tc + half), bw = Math.max(3, xb - xa);
    if (xb < M.l - 20 || xa > w) return;
    const base = S.flat ? 0 : A.trend[clamp(lb(A.t, e.tc), 0, A.n - 1)] - 1;
    const sel = e === S.sel, yd = Math.min(h - M.b, Y(base - (e.depthFit || e.depth)) + 6), top = Math.max(M.t, Y(base) - 8);
    g.fillStyle = col + '0c'; g.fillRect(xa, M.t, bw, ph); // faint column so dips are easy to spot and click
    g.fillStyle = col + (sel ? '3a' : '26'); g.fillRect(xa, top, bw, Math.max(10, yd - top));
    if (sel) {
      const bx = Math.max(6, Math.min(12, bw / 3)), y0b = top - 4, y1b = Math.max(top + 14, yd + 4);
      g.strokeStyle = col; g.lineWidth = 2; g.shadowColor = col; g.shadowBlur = 8; g.beginPath();
      g.moveTo(xa - 4 + bx, y0b); g.lineTo(xa - 4, y0b); g.lineTo(xa - 4, y1b); g.lineTo(xa - 4 + bx, y1b);
      g.moveTo(xb + 4 - bx, y0b); g.lineTo(xb + 4, y0b); g.lineTo(xb + 4, y1b); g.lineTo(xb + 4 - bx, y1b); g.stroke(); g.shadowBlur = 0;
    }
    S.bands.push({ e, xa, xb });
  });
  // data
  if (A === S.A && S.lc.raw && !S.flat && (x1 - x0) < 6) {
    const R = S.lc.raw; g.fillStyle = 'rgba(140,245,255,.16)';
    for (let i = lb(R.t, x0); i < R.t.length && R.t[i] <= x1; i++) g.fillRect(X(R.t[i]) - 0.75, Y(R.f[i] - 1) - 0.75, 1.5, 1.5);
  }
  const [a, b] = idxRange(A.t, x0, x1), dense = (b - a) / pw;
  const ps = dense > 3 ? 1.4 : dense > 1 ? 2 : 3;
  const val = i => S.flat ? A.r[i] : A.f[i] - 1;
  g.fillStyle = dense > 1.5 ? 'rgba(0,229,255,.38)' : 'rgba(0,229,255,.9)';
  for (let i = a; i < b; i++) g.fillRect(X(A.t[i]) - ps / 2, Y(val(i)) - ps / 2, ps, ps);
  if (dense > 1.5) { // a running average, two pixels wide, drawn as a glowing line
    const bin = Math.max(2 * (x1 - x0) / pw, 2.5 * A.cad), gap = Math.max(4 * A.cad, 0.1);
    g.strokeStyle = 'rgba(160,250,255,.95)'; g.lineWidth = 1.5; g.shadowColor = C.cy; g.shadowBlur = 6; g.beginPath();
    let s = 0, n = 0, t0 = A.t[a], tp = -1e9, first = true;
    for (let i = a; i <= b; i++) {
      if (i === b || A.t[i] - t0 >= bin || (n && A.t[i] - A.t[i - 1] > gap)) {
        if (n >= 2) { const x = X(t0 + bin / 2), y = Y(s / n); if (first || t0 - tp > gap + bin) g.moveTo(x, y); else g.lineTo(x, y); first = false; tp = t0; }
        if (i === b) break; s = 0; n = 0; t0 = A.t[i];
      }
      s += val(i); n++;
    }
    g.stroke(); g.shadowBlur = 0;
  }
  if (!S.flat) {
    g.strokeStyle = 'rgba(255,181,71,.85)'; g.lineWidth = 1.5; g.beginPath();
    for (let i = a; i < b; i++) { const x = X(A.t[i]), y = Y(A.trend[i] - 1); if (i === a || A.t[i] - A.t[i - 1] > 0.5) g.moveTo(x, y); else g.lineTo(x, y); }
    g.stroke();
  }
  // markers for flagged dips
  let num = 0, lastX = -1e9;
  g.font = '600 11.5px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const e of fl) {
    num++; const x = X(e.tc); if (x < M.l - 10 || x > w) continue; e.num = num;
    const yy = M.t - 10, crowded = x - lastX < 18 && e !== S.sel;
    g.fillStyle = e.v.color; g.beginPath(); g.arc(x, yy, crowded ? 3 : 8, 0, 6.2832); g.fill();
    if (!crowded) { g.fillStyle = '#02101c'; g.fillText(num > 99 ? '•' : num, x, yy + 0.5); lastX = x; }
  }
  g.restore();
  // predicted transits from NASA's ephemerides
  g.font = '600 12px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'bottom';
  for (const k of A.known) {
    const dim = S.hiPlanet && S.hiPlanet !== k.p;
    for (const x of k.times) {
      const px = X(x.tc); if (px < M.l || px > w - M.r || px > xr) continue;
      const y = h - M.b - 2; g.globalAlpha = dim ? 0.25 : 1;
      g.fillStyle = k.col; g.beginPath(); g.moveTo(px, y - 9); g.lineTo(px - 5.5, y); g.lineTo(px + 5.5, y); g.closePath();
      if (x.cov) g.fill(); else { g.strokeStyle = k.col; g.lineWidth = 1.2; g.stroke(); }
      if (pw / Math.max(1, k.times.length * A.known.length) > 24) g.fillText(k.p.letter, px, y - 11);
      g.globalAlpha = 1;
    }
  }
  if (rv < 1) scanLine(g, xr, 0, h);
  if (S.playT != null) { const px = X(S.playT); if (px >= M.l && px <= w - M.r) scanLine(g, px, M.t - 8, h - M.b + 4); }
  drawSig();
}
function scanLine(g, x, y0, y1) { // the bright sweep that reveals freshly downloaded data
  const gr = g.createLinearGradient(x - 70, 0, x, 0); gr.addColorStop(0, 'rgba(0,229,255,0)'); gr.addColorStop(1, 'rgba(0,229,255,.16)');
  g.fillStyle = gr; g.fillRect(x - 70, y0, 70, y1 - y0);
  g.fillStyle = '#dffcff'; g.shadowColor = C.cy; g.shadowBlur = 16; g.fillRect(x - 1, y0, 2, y1 - y0); g.shadowBlur = 0;
}
function scanIn() {
  if (reduceMotion) { S.reveal = 1; return; }
  const id = S.scanId = (S.scanId || 0) + 1, t0 = performance.now(), d = 1150;
  S.reveal = 0;
  const step = t => { if (id !== S.scanId) return; const k = Math.min(1, (t - t0) / d); S.reveal = k >= 1 ? 1 : 1 - (1 - k) ** 2.2; drawLC(); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

// ------------------------------------------------------------------ dip-strength strip with a draggable threshold line
const sigC = $('#sig'), SG = { t: 8, b: 8, lo: Math.log10(2.2) };
function sigMax(A) { if (!A.bmax) { let m = 0; for (let i = 0; i < A.n; i++) if (A.best[i] > m) m = A.best[i]; A.bmax = clamp(m * 1.3, 18, 30); } return A.bmax; }
function sigScale(h, A) {
  const hi = Math.log10(sigMax(A)), ph = h - SG.t - SG.b;
  return { Y: v => SG.t + (1 - (Math.log10(clamp(v, 2.2, 1e4)) - SG.lo) / (hi - SG.lo)) * ph, V: y => 10 ** (SG.lo + (1 - (y - SG.t) / ph) * (hi - SG.lo)) };
}
function drawSig() {
  const { g, w, h } = canvas2d(sigC), A = S.A, hd = $('#sigh');
  if (!A || !S.view) { hd.hidden = true; return; }
  const pw = w - M.l - M.r, { x0, x1 } = S.view, { Y } = sigScale(h, A), thr = threshold(), rv = S.reveal ?? 1, yt = Y(thr), base = h - SG.b;
  const X = t => M.l + (t - x0) / (x1 - x0) * pw;
  g.font = '11.5px Inter,system-ui,sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const v of [3, 10, 30]) {
    if (v > sigMax(A)) break; const y = Math.round(Y(v)) + 0.5;
    g.strokeStyle = 'rgba(0,229,255,.08)'; g.beginPath(); g.moveTo(M.l, y); g.lineTo(w - M.r, y); g.stroke();
    if (Math.abs(y - yt) > 15) { g.fillStyle = C.mut; g.fillText(v + 'σ', M.l - 8, y); }
  }
  // strongest box-search signal in each pixel column, broken at gaps in the data
  let [a, b] = idxRange(A.t, x0, x1); a = Math.max(0, a - 1); b = Math.min(A.n, b + 1);
  const pts = [], k = pw / (x1 - x0), gap = Math.max(5 * A.cad, 0.04); let lastC = null;
  for (let i = a; i < b; i++) {
    const c = Math.floor((A.t[i] - x0) * k);
    if (c === lastC) { const p = pts[pts.length - 1]; if (A.best[i] > p.v) p.v = A.best[i]; p.t1 = A.t[i]; continue; }
    pts.push({ x: X(A.t[i]), v: A.best[i], t0: A.t[i], t1: A.t[i] }); lastC = c;
  }
  const area = new Path2D(), top = new Path2D();
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j], y = Y(Math.max(p.v, 2.2)), brk = !j || p.t0 - pts[j - 1].t1 > gap;
    if (brk) { if (j) { area.lineTo(pts[j - 1].x, base); area.closePath(); } area.moveTo(p.x, base); top.moveTo(p.x, y); } else top.lineTo(p.x, y);
    area.lineTo(p.x, y);
  }
  if (pts.length) { area.lineTo(pts[pts.length - 1].x, base); area.closePath(); }
  g.save(); g.beginPath(); g.rect(M.l, 0, pw * rv, h); g.clip();
  const grd = g.createLinearGradient(0, SG.t, 0, base); grd.addColorStop(0, 'rgba(0,229,255,.42)'); grd.addColorStop(1, 'rgba(0,229,255,.03)');
  g.fillStyle = grd; g.fill(area); g.strokeStyle = 'rgba(0,229,255,.6)'; g.lineWidth = 1; g.stroke(top);
  g.save(); g.beginPath(); g.rect(M.l, 0, pw, yt); g.clip(); // whatever pokes above the line gets flagged
  g.fillStyle = 'rgba(205,252,255,.7)'; g.shadowColor = C.cy; g.shadowBlur = 4; g.fill(area); g.restore();
  for (const e of A.ev) {
    if (!(e.snr >= thr || e === S.sel) || e.tc < x0 || e.tc > x1) continue;
    const x = X(e.tc), y = Math.max(SG.t, Y(e.snr));
    g.fillStyle = e.v.color; g.shadowColor = e.v.color; g.shadowBlur = 8; g.beginPath(); g.arc(x, y, 3.6, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    if (e === S.sel) { g.strokeStyle = e.v.color; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, 7.5, 0, 6.2832); g.stroke(); }
  }
  g.restore();
  g.strokeStyle = C.cy; g.lineWidth = 1.6; g.setLineDash([7, 5]); g.shadowColor = C.cy; g.shadowBlur = 10;
  g.beginPath(); g.moveTo(M.l, Math.round(yt) + 0.5); g.lineTo(w - M.r, Math.round(yt) + 0.5); g.stroke(); g.setLineDash([]); g.shadowBlur = 0;
  if (rv < 1) scanLine(g, M.l + pw * rv, 0, h);
  hd.hidden = false; hd.style.top = yt + 'px'; $('#sighv').textContent = sig(thr, 2) + 'σ';
  hd.title = 'Drag to set your detection threshold';
}
{
  const hd = $('#sigh'); let drag = false, pend = 0, raf = 0, rect = null;
  const toSens = cy => { const r = rect || sigC.getBoundingClientRect(), thr = clamp(sigScale(r.height, S.A).V(cy - r.top), 3, 15); return 100 * Math.log(thr / 15) / Math.log(3 / 15); };
  const apply = v => { pend = v; if (!raf) raf = requestAnimationFrame(() => { raf = 0; setSens(pend); }); };
  hd.addEventListener('pointerdown', ev => { if (!S.A) return; S.tween = 0; drag = true; rect = sigC.getBoundingClientRect(); hd.classList.add('drag'); try { hd.setPointerCapture(ev.pointerId); } catch { } ev.preventDefault(); });
  hd.addEventListener('pointermove', ev => { if (drag && S.A) apply(toSens(ev.clientY)); });
  const end = () => { if (!drag) return; drag = false; rect = null; hd.classList.remove('drag'); setTimeout(sensDone, 20); };
  hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
  sigC.addEventListener('click', ev => { if (S.A) { S.tween = 0; setSens(toSens(ev.clientY)); sensDone(); } });
}
function setView(x0, x1) {
  const A = S.A; if (!A) return;
  const T0 = A.t[0] - 0.05, T1 = A.t[A.n - 1] + 0.05, minW = Math.max(0.15, A.cad * 12);
  let w = clamp(x1 - x0, minW, T1 - T0); let c = (x0 + x1) / 2;
  c = clamp(c, T0 + w / 2, T1 - w / 2);
  if (sonify?.on) sonify.stop();
  S.view = { x0: c - w / 2, x1: c + w / 2 }; drawLC();
}
const zoom = (k, cx) => { if (!S.view) return; const { x0, x1 } = S.view; cx = cx ?? (x0 + x1) / 2; setView(cx - (cx - x0) * k, cx + (x1 - cx) * k); };
const resetView = () => { if (S.A) setView(S.A.t[0] - 0.05, S.A.t[S.A.n - 1] + 0.05); };
$('#zin').onclick = () => zoom(0.5, S.sel?.tc); $('#zout').onclick = () => zoom(2); $('#zreset').onclick = resetView;

// ------------------------------------------------------------------ listen: the light curve as sound
// Pitch follows brightness from left to right across the chart, so every dip is a drop in pitch.
// Flagged dips ring a chime: bright for a planet, mid for unexplained, low for a false alarm.
const sonify = (() => {
  const AC = window.AudioContext || window.webkitAudioContext, btn = $('#listen');
  if (!AC) { btn.hidden = true; return { stop() { }, get on() { return false; } }; }
  let ctx, live = [], raf = 0, on = false, hinted = false;
  const label = () => { btn.setAttribute('aria-pressed', String(on)); btn.querySelector('span').textContent = on ? 'Stop' : 'Listen'; };
  function stop() {
    if (!on) return; on = false; cancelAnimationFrame(raf);
    const t = ctx.currentTime; for (const n of live) { try { n.g?.gain.cancelScheduledValues(t); n.g?.gain.setTargetAtTime(0, t, 0.03); n.o.stop(t + 0.15); } catch { } }
    live = []; S.playT = null; label(); drawLC();
  }
  function chime(at, cls) {
    const notes = cls === 'k' ? [1318.5, 1975.5] : cls === 'u' ? [1046.5] : [196, 293.7], vol = cls === 'x' ? 0.16 : 0.1;
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = at + i * 0.07;
      o.type = cls === 'x' ? 'triangle' : 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0005, t + (cls === 'x' ? 0.45 : 0.9));
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 1); live.push({ o, g });
    });
  }
  function start() {
    const A = S.A; if (!A || !S.view) return;
    ctx ||= new AC(); ctx.resume?.();
    const { x0, x1 } = S.view, [y0, y1] = S.yr || yRange(A, x0, x1), N = 320;
    const dur = clamp((x1 - x0) * 0.3, 4, 9), sum = new Float64Array(N), cnt = new Uint16Array(N);
    const [a, b] = idxRange(A.t, x0, x1);
    for (let i = a; i < b; i++) { const v = S.flat ? A.r[i] : A.f[i] - 1; if (!fin(v)) continue; const j = Math.min(N - 1, Math.floor((A.t[i] - x0) / (x1 - x0) * N)); sum[j] += v; cnt[j]++; }
    if (cnt.reduce((s, c) => s + c, 0) < 10) { toast('Not enough data on screen to play.'); return; }
    const fq = new Float32Array(N), gn = new Float32Array(N); let last = 0.5;
    for (let j = 0; j < N; j++) {
      if (cnt[j]) last = clamp((sum[j] / cnt[j] - y0) / (y1 - y0), 0, 1);
      fq[j] = 196 * 2 ** (2.3 * last); gn[j] = cnt[j] ? 0.075 : 0; // gaps in the data fall silent
    }
    const t0 = ctx.currentTime + 0.08;
    const o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'triangle'; lp.type = 'lowpass'; lp.frequency.value = 2200;
    o.frequency.setValueAtTime(fq[0], t0); o.frequency.setValueCurveAtTime(fq, t0, dur);
    g.gain.setValueAtTime(0, ctx.currentTime); g.gain.setValueCurveAtTime(gn, t0, dur); g.gain.setValueAtTime(0, t0 + dur + 0.01);
    o.connect(lp).connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + dur + 0.05); live.push({ o, g });
    for (const e of flagged()) if (e.tc >= x0 && e.tc <= x1) chime(t0 + (e.tc - x0) / (x1 - x0) * dur, e.v.cls);
    on = true; label();
    if (!hinted) { hinted = true; toast('Pitch follows brightness: every drop is a dip. Chimes mark flagged dips: a bright one for a planet, a low one for a false alarm.', 6500); }
    announce('Playing the light curve as sound. Lower pitch means dimmer starlight.');
    const step = () => {
      if (!on) return; const k = (ctx.currentTime - t0) / dur;
      if (k >= 1) { stop(); return; }
      S.playT = k < 0 ? null : x0 + k * (x1 - x0); drawLC(); raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  btn.onclick = () => on ? stop() : start();
  return { stop, get on() { return on; } };
})();
{ // pointer interaction: tap = pick dip, drag = pan, pinch / ctrl+wheel = zoom
  const ptr = new Map(); let drag = null, pinch = null;
  const pos = ev => { const r = cv.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  cv.addEventListener('pointerdown', ev => {
    ptr.set(ev.pointerId, pos(ev));
    if (ptr.size === 1) drag = { x: pos(ev)[0], v: { ...S.view }, moved: false, id: ev.pointerId };
    if (ptr.size === 2) { const [p, q] = [...ptr.values()]; pinch = { d: Math.abs(p[0] - q[0]) || 1, v: { ...S.view }, c: S.Xi((p[0] + q[0]) / 2) }; drag = null; }
  });
  cv.addEventListener('pointermove', ev => {
    if (!S.A || !S.view) return;
    const [x, y] = pos(ev);
    if (ptr.has(ev.pointerId)) ptr.set(ev.pointerId, [x, y]);
    if (pinch && ptr.size === 2) { const [p, q] = [...ptr.values()]; const k = pinch.d / (Math.abs(p[0] - q[0]) || 1); const c = pinch.c; setView(c - (c - pinch.v.x0) * k, c + (pinch.v.x1 - c) * k); return; }
    if (drag && ptr.has(drag.id)) {
      if (Math.abs(x - drag.x) > 6) { drag.moved = true; try { cv.setPointerCapture(drag.id); } catch { } }
      if (drag.moved) { const dt = (x - drag.x) / (cv.clientWidth - M.l - M.r) * (drag.v.x1 - drag.v.x0); setView(drag.v.x0 - dt, drag.v.x1 - dt); }
      return;
    }
    const t = S.Xi(x); if (x < M.l) { $('#readout').textContent = ''; return; }
    const i = clamp(lb(S.A.t, t), 0, S.A.n - 1);
    const v = S.flat ? S.A.r[i] : S.A.f[i] - 1;
    const over = (S.bands || []).find(b => x >= b.xa - 6 && x <= b.xb + 6);
    cv.style.cursor = over ? 'pointer' : drag ? 'grabbing' : 'crosshair';
    $('#readout').textContent = `day ${sig(S.A.t[i] - S.A.t[0], 4)} · ${v >= 0 ? '+' : '−'}${sig(Math.abs(v * 100), 3)}%` + (over ? ` · dip ${over.e.num || ''}: click to analyse` : '');
  });
  const up = ev => {
    const wasDrag = drag && drag.moved, one = ptr.size === 1 && !pinch;
    ptr.delete(ev.pointerId);
    if (ptr.size < 2) pinch = null;
    if (one && !wasDrag && ev.type === 'pointerup') pickAt(pos(ev)[0]);
    if (!ptr.size) drag = null;
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => { $('#readout').textContent = ''; });
  cv.addEventListener('wheel', ev => { if (!ev.ctrlKey && !ev.metaKey) return; ev.preventDefault(); const t = S.Xi(pos(ev)[0]); zoom(Math.exp(ev.deltaY * 0.01), t); }, { passive: false });
  cv.addEventListener('dblclick', resetView);
}
function pickAt(px) {
  const A = S.A; if (!A || px < M.l) return;
  const t = S.Xi(px), slack = 9 * (S.view.x1 - S.view.x0) / (cv.clientWidth - M.l - M.r);
  const near = A.ev.filter(e => Math.abs(e.tc - t) <= e.dur / 2 + slack).sort((a, b) => b.snr - a.snr);
  const thr = threshold(), pick = near.find(e => e.snr >= thr) || near[0];
  if (pick) { selectDip(pick); return; }
  const i = clamp(lb(A.t, t), 0, A.n - 1);
  toast(`No dip here: at day ${sig(A.t[i] - A.t[0], 3)} the star is within its normal flicker (${sig(Math.max(0, A.best[i]), 2)}σ). Try clicking where the dots drop.`);
}

// ------------------------------------------------------------------ light-curve panel UI
function countTo(el, n) { // readout numbers roll to their new value
  const from = +el.dataset.n || 0; el.dataset.n = n;
  cancelAnimationFrame(el._raf);
  if (reduceMotion || from === n) { el.textContent = fmt(n); return; }
  const t0 = performance.now(), d = 520;
  const step = t => { const k = Math.min(1, (t - t0) / d), q = 1 - (1 - k) ** 3; el.textContent = fmt(Math.round(from + (n - from) * q)); if (k < 1) el._raf = requestAnimationFrame(step); };
  el._raf = requestAnimationFrame(step);
}
const TILES = [['fl', 'dips flagged', '', C.ink], ['k', 'planet transits', 'k', C.cy], ['u', 'unexplained', 'u', C.amb], ['x', 'false alarms', 'x', C.red]];
function renderTally() {
  const thr = threshold(), A = S.A, box = $('#tally');
  sensEl.style.setProperty('--pct', S.sens + '%');
  $('#sensval').innerHTML = `${sig(thr, 2)}<small>σ</small>`;
  $('#sensreset').hidden = Math.abs(S.sens - 46) < 2;
  sensEl.setAttribute('aria-valuetext', `${sig(thr, 2)} sigma`);
  if (!A) { box.innerHTML = '<p class="hint tempty">The readouts fill in once a light curve loads.</p>'; box.dataset.built = ''; return; }
  if (!box.dataset.built) {
    box.innerHTML = `<div class="tiles">${TILES.map(([k, l, c, col]) => `<div class="tile ${c}" data-t="${k}"><b data-n="0">0</b><span><i class="dot" style="--c:${col}"></i><em style="font-style:normal">${l}</em></span></div>`).join('')}</div>` +
      `<div class="caught" hidden><div class="ct"><span>Caught</span><b></b><span>NASA-predicted transits</span></div><div class="bar"><i></i></div></div><div class="tnote"></div>`;
    box.dataset.built = '1';
  }
  const fl = flagged(), k = fl.filter(e => e.v.cls === 'k').length, u = fl.filter(e => e.v.cls === 'u').length, x = fl.length - k - u;
  const pred = A.known.reduce((s, q) => s + q.times.filter(z => z.cov).length, 0);
  const caught = new Set(fl.filter(e => e.v.match).map(e => e.v.match.k.p.n + e.v.match.x.tc.toFixed(3))).size;
  const tile = t => box.querySelector(`[data-t=${t}]`);
  countTo(tile('fl').querySelector('b'), fl.length); const kb = tile('k').querySelector('b'); if (A.known.length) countTo(kb, k); else { cancelAnimationFrame(kb._raf); kb.dataset.n = 0; kb.textContent = '–'; } countTo(tile('u').querySelector('b'), u); countTo(tile('x').querySelector('b'), x);
  const lab = (t, one, many, n) => { tile(t).querySelector('em').textContent = n === 1 ? one : many; };
  lab('fl', 'dip flagged', 'dips flagged', fl.length); lab('k', 'planet transit', 'planet transits', k); lab('u', 'unexplained', 'unexplained', u); lab('x', 'false alarm', 'false alarms', x);
  tile('fl').title = 'Dips deeper than your threshold'; tile('k').title = 'Dips that line up with a NASA-predicted transit of a known planet';
  tile('u').title = 'Dips with no known cause: candidates worth a closer look'; tile('x').title = 'Dips that fail the vetting checks: eclipsing stars, star variability, or noise';
  tile('k').classList.toggle('off', !A.known.length);
  if (!A.known.length) tile('k').querySelector('em').textContent = S.target?.planets?.length ? 'no transiting planets' : 'no known planets';
  const cb = box.querySelector('.caught'); cb.hidden = !pred;
  if (pred) { cb.querySelector('b').textContent = `${caught} of ${pred}`; cb.querySelector('.bar i').style.width = (100 * caught / pred).toFixed(1) + '%'; }
  box.querySelector('.tnote').innerHTML = shallowNote(caught, pred);
}
function expSNR(k, A) { const D = k.D ? k.D / 24 : 0.1; return (k.dep || 0) / (A.s1 / Math.sqrt(Math.max(1, D / A.cad))); }
const stackSNR = (k, A) => expSNR(k, A) * Math.sqrt(Math.max(1, k.times.filter(z => z.cov).length));
function shallowNote(caught, pred) {
  const A = S.A; if (!A || !pred || caught >= pred * 0.75) return '';
  const got = new Set(flagged().filter(e => e.v.match).map(e => e.v.match.k));
  const vis = A.known.filter(k => !got.has(k) && k.times.some(z => z.cov)); if (!vis.length) return '';
  const best = vis.reduce((a, b) => stackSNR(b, A) > stackSNR(a, A) ? b : a), x = expSNR(best, A), thr = threshold();
  if (x >= thr) return '';
  const nb = best.times.filter(z => z.cov).length, st = x * Math.sqrt(nb);
  const drift = best.shift ? ` They also arrive ${shiftTxt(best)} than NASA's timetable says, so ExoHunter re-centred them.` : '';
  return `${caught ? 'The rest are' : 'They are'} too faint one at a time: each transit of ${esc(best.p.n)} is only about ${sig(Math.max(x, 0.1), 2)}σ. ${nb > 1 ? (st >= 6 ? `Stack ${nb === 2 ? 'both' : `all ${nb}`} in the fold panel below to add them up ↓` : `Even stacked, they only reach about ${sig(st, 2)}σ: at the edge of what this telescope can see.`) : 'Stacking many orbits is how planets this small are found.'}${drift}`;
}
function renderDipChips() {
  const fl = flagged(), box = $('#dips');
  if (!S.A) { box.innerHTML = ''; return; }
  if (!fl.length) {
    const tg = S.target, nm = esc(tg.name);
    const why = tg.kind === 'fa' ? ({ puls: `${nm}'s ups and downs are the star itself pulsing: smooth swells, not dips. Switch to <b>Raw</b> to see its rhythm, or drag the threshold line down to see what a careless dip-finder would flag.`, odd: `${nm} wasn't fading during this stretch. Pick another observation above.`, spots: `${nm}'s wiggles are starspots rotating into view, not dips.` }[tg.fa] || '')
      : S.A.known.some(k => k.times.some(z => z.cov) || k.loose) ? '' : tg.kind === 'host' && !tg.transits ? `${esc(tg.planets[0].n)}${tg.planets.length > 1 ? ' and its siblings never pass' : ' never passes'} in front of the star from our viewpoint: ${tg.planets.length > 1 ? 'they were' : 'it was'} found by ${esc(tg.planets[0].method.toLowerCase())}. A flat line is exactly what we expect.` : tg.kind === 'host' ? `No transit of ${nm}'s planet${(tg.planets || []).length > 1 ? 's' : ''} was due during this observation.` : `Nothing is passing in front of ${nm} that we can see: a star without dips is the usual answer.`;
    const canLower = threshold() > 3.05 && S.A.ev.some(e => e.snr >= 3);
    box.innerHTML = `<span class="hint" style="padding:8px 2px">No dips pass ${sig(threshold(), 2)}σ. ${why || (canLower ? 'Drag the threshold line in the dip-strength strip down to flag fainter dips.' : '')}</span>`; return;
  }
  const on = fl.includes(S.sel) ? S.sel : fl[0];
  box.innerHTML = fl.slice(0, 150).map((e, i) => `<button type="button" class="dip v-${e.v.cls}" data-i="${S.A.ev.indexOf(e)}" aria-pressed="${e === S.sel}" tabindex="${e === on ? 0 : -1}" aria-label="Dip ${i + 1}: ${esc(e.v.title)}, ${sig(e.depth * 100, 2)} percent deep, ${sig(e.snr, 2)} sigma"><b><i class="dot" style="--c:${e.v.color}"></i>Dip ${i + 1}</b><span>${sig(e.depth * 100, 2)}% · ${sig(e.dur * 24, 2)} h · ${sig(e.snr, 2)}σ${e.v.pl ? ' · ' + esc(e.v.pl.letter) : ''}</span></button>`).join('') + (fl.length > 150 ? `<span class="hint" style="padding:8px">+${fl.length - 150} more</span>` : '');
}
$('#dips').addEventListener('click', ev => { const b = ev.target.closest('.dip'); if (b) selectDip(S.A.ev[+b.dataset.i], true); });
$('#dips').addEventListener('keydown', ev => {
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(ev.key) || !ev.target.closest('.dip')) return;
  const bs = [...$('#dips').querySelectorAll('.dip')], i = bs.indexOf(ev.target.closest('.dip'));
  const j = ev.key === 'Home' ? 0 : ev.key === 'End' ? bs.length - 1 : clamp(i + (ev.key === 'ArrowRight' ? 1 : -1), 0, bs.length - 1);
  ev.preventDefault(); ev.stopPropagation(); selectDip(S.A.ev[+bs[j].dataset.i]); $('#dips').querySelector('.dip[aria-pressed=true]')?.focus();
});
function renderLegend() {
  const A = S.A; if (!A) { $('#legend').innerHTML = ''; return; }
  $('#legend').innerHTML = `<span><i class="dot" style="--c:${C.cy}"></i>transit of a known planet</span><span><i class="dot" style="--c:${C.amb}"></i>unexplained dip</span><span><i class="dot" style="--c:${C.red}"></i>false alarm</span>` +
    ((ks => ks.length > 2 ? `<span><svg width="${12 + 9 * Math.min(ks.length, 4)}" height="10" aria-hidden="true">${ks.slice(0, 4).map((k, i) => `<path d="M${6 + i * 9} 0 ${i * 9} 10h12z" fill="${k.col}"/>`).join('')}</svg>NASA-predicted transits (colour = planet)</span>` : ks.map(k => `<span><svg width="12" height="10" aria-hidden="true"><path d="M6 0 0 10h12z" fill="${k.col}"/></svg>${esc(k.p.letter)}: NASA-predicted transit</span>`).join(''))(A.known.filter(k => !k.loose))) +
    (S.flat ? '' : `<span><svg width="18" height="4" aria-hidden="true"><path d="M0 2h18" stroke="${C.amb}" stroke-width="2"/></svg>slow trend removed by flattening</span>`) +
    `<span><svg width="22" height="4" aria-hidden="true"><path d="M0 2h22" stroke="${C.cy}" stroke-width="2" stroke-dasharray="5 3"/></svg>your threshold: drag it ↕</span>`;
}
function refreshAll() { renderTally(); renderDipChips(); renderLegend(); drawLC(); if (!S.sel) setInsp(false); }
let annT;
function announce(msg) { clearTimeout(annT); annT = setTimeout(() => { $('#announce').textContent = msg; }, 400); }
const sensOf = thr => 100 * Math.log(thr / 15) / Math.log(3 / 15);
// the verdict card in the rail and the evidence panel open and close together
function setInsp(on) {
  $('#insp').hidden = !on; $('#vpanel').classList.toggle('empty', !on);
  if (on) return;
  $('#inh').textContent = 'Verdict'; $('#mini').hidden = true;
  const box = $('#vemptytxt'), A = S.A;
  if (!A) { box.innerHTML = S.noLC ? 'No light curve to analyse for this star.' : 'Waiting for a light curve…'; return; }
  const fl = flagged(), tg = S.target, nonTr = tg?.kind === 'host' && !tg.transits && tg.planets?.length;
  const nonTrTxt = nonTr ? `${esc(tg.planets.length > 1 ? 'None of ' + tg.name + '’s planets passes' : tg.planets[0].n + ' never passes')} in front of the star from where we sit, so ${tg.planets.length > 1 ? 'they make' : 'it makes'} no dips at all.` : '';
  $('#invite').hidden = S.seen || !fl.length || !!S.sel;
  if (fl.length) {
    const best = [...fl].sort((a, b) => b.snr - a.snr)[0];
    box.innerHTML = `<span>${nonTr ? `${nonTrTxt} The ${fl.length === 1 ? 'dip' : fmt(fl.length) + ' dips'} flagged here must be something else: tap ${fl.length === 1 ? 'it' : 'one'} to find out what.` : `<b>Your move.</b> ${fmt(fl.length)} dip${fl.length === 1 ? '' : 's'} passed your threshold. Tap one in the chart, or a dip button under it, to see whether it’s a planet or a false alarm.`}</span><button class="btn pri" type="button" id="checkbtn">Check dip ${fl.indexOf(best) + 1}, the strongest</button>`;
    $('#checkbtn').onclick = () => selectDip(best, true); return;
  }
  if (nonTr) { box.innerHTML = `<span>${nonTrTxt} ${tg.planets[0].method === 'Radial Velocity' ? `${tg.planets.length > 1 ? 'They were' : 'It was'} found from the star’s wobble instead.` : ''} A flat line is exactly right.</span><button class="btn" type="button" id="trbtn">Show me a planet that does cross its star</button>`; $('#trbtn').onclick = randomStar; return; }
  const thr = threshold(), to = thr > 4.05 && A.ev.some(e => e.snr >= 4) ? 4 : thr > 3.05 && A.ev.some(e => e.snr >= 3) ? 3 : null;
  const st = A.known.filter(k => !k.loose && k.times.filter(z => z.cov).length >= 2).sort((a, b) => stackSNR(b, A) - stackSNR(a, A))[0];
  const nst = st ? st.times.filter(z => z.cov).length : 0;
  const puls = S.target?.fa === 'puls' ? ` The big swings ${S.flat ? 'you can see in the Raw view ' : ''}are the star itself swelling and shrinking: a pulsating star, not anything passing in front. The planet hunt smooths them away, and nothing is left that looks like a dip.` : '';
  box.innerHTML = `<span>No dips reach your ${sig(thr, 2)}σ threshold.${puls || (to ? '' : ' Nothing stands out from this star’s normal flicker.')}</span>` +
    (to ? `<button class="btn pri" type="button" id="lowerbtn">Lower it to ${to}σ and look again</button>` : '') +
    (st ? `<button class="btn" type="button" id="stackbtn">Stack all ${nst} transits of ${esc(st.p.letter || st.p.n)} ↓</button>` : '');
  if (to) $('#lowerbtn').onclick = () => tweenSens(sensOf(to));
  if (st) $('#stackbtn').onclick = () => { S.fold = { id: st.p.n, P: st.P, T0: st.T0, D: st.D ? st.D / 24 : null, col: st.col, whole: false }; renderFold(); $('#foldp').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); };
}
function tweenSens(to, ms = 1100) { // slide the threshold line so people see the dips light up
  const from = S.sens, t0 = performance.now(), id = S.tween = (S.tween || 0) + 1;
  if (reduceMotion) { setSens(to); sensDone(); return; }
  const step = t => { if (S.tween !== id) return; const k = Math.min(1, (t - t0) / ms), q = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2; setSens(from + (to - from) * q); if (k < 1) requestAnimationFrame(step); else sensDone(); };
  requestAnimationFrame(step);
}
const sensEl = $('#sens');
sensEl.addEventListener('input', () => { // cheap updates only, so dragging stays smooth on phones
  S.sens = +sensEl.value; if (!S.A) { renderTally(); return; }
  renderTally(); renderDipChips(); drawLC();
  if (S.sel) inspHead(); else setInsp(false);
});
sensEl.addEventListener('change', () => sensDone());
$('#sensreset').onclick = () => { tweenSens(46, 700); sensEl.focus({ preventScroll: true }); };
function sensDone() { // the slow parts, once the threshold settles
  try { sessionStorage.setItem('exo.sens', S.sens); } catch { }
  if (!S.A) return;
  if (S.sel) renderInspector(); else autoSelect();
  const fl = flagged(), k = fl.filter(e => e.v.cls === 'k').length, x = fl.filter(e => e.v.cls === 'x' || e.v.cls === 'n').length;
  announce(`Threshold ${sig(threshold(), 2)} sigma: ${fl.length} dip${fl.length === 1 ? '' : 's'} flagged, ${k} planet transit${k === 1 ? '' : 's'}, ${x} false alarm${x === 1 ? '' : 's'}.`);
}
function setSens(v) { // used by the draggable threshold line
  v = clamp(Math.round(v), 0, 100); if (v === S.sens) return;
  sensEl.value = v; sensEl.dispatchEvent(new Event('input'));
}
function setFlat(on) { S.flat = on; $('#vflat').setAttribute('aria-pressed', String(on)); $('#vraw').setAttribute('aria-pressed', String(!on)); }
$('#vflat').onclick = () => { S.autoRaw = false; setFlat(true); refreshAll(); };
$('#vraw').onclick = () => { S.autoRaw = false; setFlat(false); refreshAll(); };

function overlay(html) { const o = $('#lcov'); if (html == null) { o.hidden = true; o.innerHTML = ''; } else { o.hidden = false; o.innerHTML = html; } }
function srcLine() {
  const lc = S.lc; if (!lc) { $('#srcline').innerHTML = ''; return; }
  const a = jdDate(lc.t[0] + lc.toff), b = jdDate(lc.t[lc.t.length - 1] + lc.toff);
  const cadTxt = lc.rawCad < 0.0005 ? '20-second' : lc.rawCad < 0.005 ? '2-minute' : '30-minute';
  const badge = lc.live ? `<span class="badge live"><i class="dot"></i>LIVE from NASA MAST</span>` : `<span class="badge cache" title="A saved copy of the official NASA file">Saved NASA copy</span>`;
  const binned = !lc.live && lc.cad > lc.rawCad * 1.5;
  $('#srcline').innerHTML = `${badge}<span>${esc(lc.mission)} ${esc(lc.seg)} · ${a} – ${b} · ${binned ? `${fmt(lc.t.length)} points (official ${cadTxt} data, averaged in ${Math.round(lc.cad * 1440)}-minute bins)` : `${fmt(lc.nRaw)} ${cadTxt} measurements`}${lc.live && lc.bytes ? ` · ${MB(lc.bytes)} file` : ''}</span>`;
}
function bootDone() { const b = $('#boot'); if (!b || b.classList.contains('done')) return; b.classList.add('done'); setTimeout(() => b.remove(), 700); }
function setLC(lc, keep) {
  const prevSel = keep && S.sel ? S.sel.tc : null, prevView = keep ? S.view : null;
  S.lc = lc; S.A = analyze(lc, S.target); S.sel = null;
  if (!keep) { S.bls = null; S.fold = null; blsReset(); } // a quiet upgrade to the live file keeps your period search
  if (!keep) { const puls = S.target?.fa === 'puls'; if (puls || S.autoRaw) { setFlat(!puls); S.autoRaw = puls; } }
  srcLine(); overlay(null); if (!keep) scanIn(); bootDone();
  if (prevView && prevView.x1 > lc.t[0] && prevView.x0 < lc.t[lc.t.length - 1]) setView(prevView.x0, prevView.x1); else if (S.target?.fa === 'puls') setView(lc.t[0] - 0.05, lc.t[0] + 2.4); else resetView();
  $('#foldp').hidden = false; refreshAll(); renderFold();
  if (prevSel != null) { const e = S.A.ev.filter(e => Math.abs(e.tc - prevSel) < Math.max(e.dur, 0.05)).sort((a, b) => b.snr - a.snr)[0]; if (e) selectDip(e, false, true); else autoSelect(); }
  else if (S.seen) autoSelect(); else setInsp(false);
  updateSrcSelect();
  if (S.pendAt != null && lc.t.length) { const tl = S.pendAt - (lc.toff || 0); if (tl >= lc.t[0] - 0.05 && tl <= lc.t[lc.t.length - 1] + 0.05) { S.pendAt = null; openAt(tl); } }
  const pend = S.pend;
  if (!keep && pend) { S.pend = null; if ((S.target.planets || []).includes(pend)) focusPlanet(pend, true); }
  if (!keep) { const fl = flagged(); announce(`${S.target.name}: light curve loaded, ${fl.length} dip${fl.length === 1 ? '' : 's'} flagged.`); }
}
function openAt(tl) { // select the dip nearest a moment (from a shared link), zoomed in a little
  const A = S.A, near = A.ev.filter(e => Math.abs(e.tc - tl) < Math.max(0.3, e.dur)).sort((a, b) => Math.abs(a.tc - tl) - Math.abs(b.tc - tl) || b.snr - a.snr)[0];
  if (!near) { toast('The dip in that link isn’t in this light curve.'); return; }
  if (near.snr < threshold() && near.snr >= 3) { setSens(sensOf(near.snr * 0.97) + 0.5); sensDone(); } // lower the threshold just enough to flag it
  selectDip(near, false, true); const w = Math.max(1.5, near.dur * 12); setView(near.tc - w / 2, near.tc + w / 2);
}
function autoSelect() { // open the strongest flagged dip so the inspector is never empty
  const A = S.A, tg = S.target, edge = e => A.segs.some(([a, b]) => e.tc >= A.t[a] && e.tc <= A.t[b - 1] && (e.tc - A.t[a] < 0.1 || A.t[b - 1] - e.tc < 0.1));
  const fl = flagged().filter(e => !edge(e)); // never open on a glitch at the edge of the data
  if (!fl.length || (tg?.kind === 'host' && !tg.transits)) { setInsp(false); return; }
  const pick = fl.find(e => e.v.cls === 'k') || [...fl].sort((a, b) => b.snr - a.snr)[0];
  selectDip(pick, false, true);
}

// ------------------------------------------------------------------ source selector + live streaming
function updateSrcSelect() {
  const sel = $('#srcsel'), list = S.sources || [];
  const cur = S.lc ? S.lc.url : '';
  let opts = list.map((s, i) => {
    const nt = S.target.planets ? S.target.planets.reduce((n, p) => n + nTransits(p, s.a + s.toff, s.b + s.toff), 0) : 0;
    const when = s.a != null ? ' · ' + jdDate(s.a + s.toff, { month: 'short', year: 'numeric' }) : '';
    const cov = s.url === cur && S.A ? S.A.known.reduce((n, k) => n + k.times.filter(z => z.cov).length, 0) : null;
    return `<option value="${i}"${s.url === cur ? ' selected' : ''}>${esc(s.mission)} ${esc(s.seg)}${when}${nt ? ` · ${nt} predicted transit${nt > 1 ? 's' : ''}${cov != null && cov < nt ? ` (${cov} in the data)` : ''}` : ''}</option>`;
  });
  if (S.lc && !list.some(s => s.url === cur)) opts.unshift(`<option value="saved" selected>${esc(S.lc.mission)} ${esc(S.lc.seg)} (saved copy)</option>`);
  sel.innerHTML = opts.join('') || '<option>No light curves</option>';
  sel.disabled = list.length < 1;
}
$('#srcsel').addEventListener('change', async ev => {
  const v = ev.target.value; if (v === 'saved') return;
  const src = S.sources[+v]; if (src) await streamSource(src, S.loadId);
});
async function streamSource(src, id, quiet) {
  S.ctrl?.abort(); const ctl = S.ctrl = new AbortController();
  if (!quiet) overlay(`<div class="spinner"></div><b>Streaming from NASA MAST</b><span id="dlmsg">${esc(src.mission)} ${esc(src.seg)}: connecting…</span><div class="bar"><i id="dlbar"></i></div>`);
  const to = setTimeout(() => { ctl.timedOut = true; ctl.abort(); }, 60000);
  try {
    const u8 = await fetchBytes(src.url, {
      signal: ctl.signal, onProgress: (got, tot) => {
        if (quiet) return; const m = $('#dlmsg'), b = $('#dlbar');
        if (m) m.textContent = `${src.mission} ${src.seg}: ${MB(got)}${tot ? ' of ' + MB(tot) : ''} of real starlight`;
        if (b && tot) b.style.width = (100 * got / tot).toFixed(1) + '%';
      }
    });
    clearTimeout(to);
    if (id !== S.loadId) return false;
    const lc = lcFromFits(u8, src);
    setLC(lc, quiet);
    if (!quiet) toast(`Downloaded ${MB(u8.length)} from NASA MAST: ${fmt(lc.nRaw)} measurements of ${S.target.name}.`);
    else $('#srcline .badge.live')?.classList.add('flash');
    return true;
  } catch (e) {
    clearTimeout(to);
    if (id !== S.loadId || S.ctrl !== ctl || (e.name === 'AbortError' && !ctl.timedOut)) return false; // you picked something else: not an error
    if (!quiet) {
      const why = e.name === 'AbortError' ? 'The download timed out' : String(e.message || 'The download failed').replace(/\.$/, '');
      if (S.lc) { overlay(null); toast(`Couldn't stream ${src.seg} from NASA MAST (${e.name === 'AbortError' ? 'timed out' : why}). Showing the saved copy.`); updateSrcSelect(); }
      else { S.noLC = true; setInsp(false); overlay(`<b>Couldn't reach NASA MAST</b><span>${esc(why)}. Check the connection and pick the observation again. The ${S.curves.size} featured stars have saved copies that work without a connection.</span><button class="btn" type="button" id="randbtn3">Show a star with a saved copy</button>`); $('#randbtn3').onclick = () => { const l = [...S.curves.keys()]; go(l[Math.floor(Math.random() * l.length)]); }; }
    }
    return false;
  }
}

// ------------------------------------------------------------------ dip inspector
function selectDip(e, scroll, silent) {
  if (!S.seen && !silent) { S.seen = true; try { localStorage.setItem('exo.seen', '1'); } catch { } }
  S.sel = e; $('#invite').hidden = true; if (!e.v || !e.v.full) e.v = vet(e, S.A, S.target, S.lc, true);
  if (S.view && (e.tc < S.view.x0 || e.tc > S.view.x1)) { const w = S.view.x1 - S.view.x0; setView(e.tc - w / 2, e.tc + w / 2); }
  setInsp(true); refreshAll(); renderInspector(); // open the panel first so its charts draw at full size
  const vp = $('#vpanel'), r = vp.getBoundingClientRect(), mini = $('#mini');
  const miniOn = !mini.hidden && getComputedStyle(mini).display !== 'none';
  if (scroll && !silent && !miniOn && (r.top < 70 || r.bottom > innerHeight)) vp.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
  const chip = document.querySelector('.dip[aria-pressed=true]'), box = $('#dips');
  if (chip) { const l = chip.offsetLeft - box.offsetLeft; if (l < box.scrollLeft || l + chip.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollTo({ left: l - 12, behavior: reduceMotion ? 'auto' : 'smooth' }); }
  if (!silent) announce(`${$('#inh').textContent}: ${e.v.title}. Planet-likeness ${e.v.score} out of 100.`);
}
function stepDip(d) {
  const fl = flagged(); if (!fl.length) return;
  const i = fl.indexOf(S.sel); selectDip(fl[(i + d + fl.length) % fl.length]);
}
$('#prevdip').onclick = () => stepDip(-1); $('#nextdip').onclick = () => stepDip(1);
$('#iprev').onclick = () => stepDip(-1); $('#inext').onclick = () => stepDip(1);
$('#mini').onclick = () => $('#vpanel').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
document.addEventListener('keydown', ev => {
  if (ev.target.closest('input,select,textarea') || !S.sel) return;
  if (ev.key === 'ArrowRight' && ev.altKey === false && document.activeElement?.closest('#insp,#lcp')) { stepDip(1); ev.preventDefault(); }
  if (ev.key === 'ArrowLeft' && document.activeElement?.closest('#insp,#lcp')) { stepDip(-1); ev.preventDefault(); }
});
function inspHead() { // the parts of the verdict that depend on the threshold
  const e = S.sel; if (!e) return;
  const fl = flagged(), n = fl.indexOf(e), lab = n >= 0 ? `Dip ${n + 1} of ${fl.length}` : 'Unflagged dip';
  $('#inh').textContent = lab; $('#ipos').textContent = lab;
  const vl = $('#verdict .vl'); if (vl) vl.textContent = n < 0 ? `Below your ${sig(threshold(), 2)}σ threshold, but here's the analysis` : 'Verdict';
  const mini = $('#mini'); mini.hidden = false; mini.style.setProperty('--vc', e.v.color);
  mini.querySelector('.mt').textContent = `${lab} · ${e.v.title}`; mini.querySelector('.ms').textContent = `${e.v.score}/100`;
}
function renderInspector() {
  const e = S.sel, v = e?.v; if (!e) return;
  $('#insub').textContent = `Day ${sig(e.tc - S.A.t[0], 3)} · ${jdDate(e.tc + S.lc.toff, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UTC`;
  const vr = $('#verdict'), same = vr._e === e, from = same ? vr._s : 0; vr._e = e; vr._s = v.score;
  vr.style.setProperty('--vc', v.color);
  vr.innerHTML = `<div class="vtop"><div class="gauge" role="img" aria-label="Planet-likeness ${v.score} out of 100"><svg viewBox="0 0 86 86" aria-hidden="true"><circle class="gt" cx="43" cy="43" r="37"/><circle class="gv" cx="43" cy="43" r="37" pathLength="100" style="stroke-dashoffset:${100 - from}"/></svg><b class="num">${v.score}<small>/100</small></b></div>` +
    `<div><div class="vl">Verdict</div><div class="vt">${esc(v.title)}</div><div class="gl">planet-likeness score</div></div></div><p>${v.blurb}</p>`;
  inspHead();
  if (!same) { vr.classList.remove('rise'); void vr.offsetWidth; vr.classList.add('rise'); }
  const gv = vr.querySelector('.gv'); gv.getBoundingClientRect(); requestAnimationFrame(() => { gv.style.strokeDashoffset = 100 - v.score; });
  const tg = S.target, size = v.re < 26 ? sizeText(v.re) : `${sig(v.re / 109.08, 2)} × Sun`, pc = sig(v.depth * 100, 2);
  $('#dfacts').innerHTML = `<div><dt>Depth</dt><dd>${pc}%</dd></div><div><dt>Lasts</dt><dd>${sig(v.durH, 2)} h</dd></div><div><dt>Strength</dt><dd>${sig(e.snr, 3)}σ</dd></div>`;
  const list = (its, none) => !its.length ? `<li class="none">${none}</li>` : its.map(([x, cls], i) => `<li${cls ? ` class="${cls}"` : ''}${i >= 3 && its.length > 4 ? ' data-more hidden' : ''}>${x}</li>`).join('') + (its.length > 4 ? `<li class="more"><button class="linkbtn" type="button">+${its.length - 3} more</button></li>` : '');
  const ys = v.yes.map(x => [x]), ns = [...v.no.map(x => [x]), ...v.warn.map(x => [x, 'w'])];
  $('#why').innerHTML = `<p class="wsum"><span class="ok">✓ ${ys.length} sign${ys.length === 1 ? '' : 's'} of a planet</span><span class="bad">✗ ${ns.length} red flag${ns.length === 1 ? '' : 's'}</span></p>` +
    `<div class="yes"><h4>Why it might be a planet</h4><ul>${list(ys, 'Nothing convincing.')}</ul></div><div class="no"><h4>Why it might be a false alarm</h4><ul>${list(ns, 'No red flags found.')}</ul></div>`;
  for (const b of $('#why').querySelectorAll('.more button')) b.onclick = () => { const ul = b.closest('ul'); ul.querySelectorAll('[data-more]').forEach(x => x.hidden = false); b.parentElement.remove(); };
  $('#anicap').textContent = v.cls === 'x' && v.why === 'eb' ? `A companion star passing in front blocks ${pc}% of the system's light. Real stars this close glow too, so each eclipse dims the pair.`
    : v.why === 'var' && tg.fa === 'odd' ? 'Something irregular, perhaps clumps of dust, drifts across the star. No orbiting planet makes dips like these.'
    : v.why === 'var' ? 'The star itself swells, shrinks or rotates spots into view: no object needs to pass in front.'
    : v.cls === 'n' ? 'Noise: random flicker in the measurements, nothing passing in front.'
    : `To scale: a ${size} object crossing a ${tg.Rs ? sig(tg.Rs, 2) + '× Sun-size' : 'Sun-size'} star blocks ${pc}% of its light.`;
  drawZoom(); anim.start();
}
function drawZoom() {
  const c = $('#zc'), { g, w, h } = canvas2d(c), e = S.sel, A = S.A; if (!e) return;
  const hw = Math.max(2.2 * e.dur, 0.25, 8 * A.cad), x0 = e.tc - hw, x1 = e.tc + hw;
  const [a, b] = idxRange(A.t, x0, x1); const vals = []; for (let i = a; i < b; i++) vals.push(A.r[i]);
  const depth = e.depthFit || e.depth;
  let y0 = Math.min(pct(vals, 1), -depth * 1.25), y1 = Math.max(pct(vals, 99.5), depth * 0.25);
  const pad = (y1 - y0) * 0.1; y0 -= pad; y1 += pad;
  const L = 52, R = 10, T = 14, B = 28, pw = w - L - R, ph = h - T - B;
  const X = t => L + (t - x0) / (x1 - x0) * pw, Y = v => T + (1 - (v - y0) / (y1 - y0)) * ph;
  g.font = '12px Inter,system-ui,sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'right';
  const ys = niceStep(y1 - y0, 4);
  for (let j = Math.ceil(y0 / ys); j * ys <= y1; j++) { const v = j * ys; g.strokeStyle = j ? 'rgba(0,229,255,.07)' : 'rgba(0,229,255,.2)'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke(); g.fillStyle = C.mut; g.fillText(fmtPct(v, 2, ys), L - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  const hs = niceStep(hw * 48, 4);
  for (let hh = Math.ceil(-hw * 24 / hs) * hs; hh <= hw * 24; hh += hs) { const x = X(e.tc + hh / 24); g.fillStyle = C.mut; g.fillText((hh > 0 ? '+' : '') + sig(hh, 3) + ' h', x, h - B + 6); }
  // noise band
  g.fillStyle = 'rgba(0,229,255,.06)'; g.fillRect(L, Y(A.s1), pw, Y(-A.s1) - Y(A.s1));
  g.fillStyle = 'rgba(0,229,255,.9)';
  for (let i = a; i < b; i++) g.fillRect(X(A.t[i]) - 1.5, Y(A.r[i]) - 1.5, 3, 3);
  // model
  const tp = e.trap;
  if (tp && e.v.cls !== 'n') {
    g.strokeStyle = e.v.color; g.lineWidth = 2.4; g.shadowColor = e.v.color; g.shadowBlur = 10; g.beginPath();
    const tau = tp.fin * tp.T, pts = [[x0, 0], [tp.tc - tp.T / 2, 0], [tp.tc - tp.T / 2 + tau, -tp.depth], [tp.tc + tp.T / 2 - tau, -tp.depth], [tp.tc + tp.T / 2, 0], [x1, 0]];
    pts.forEach(([t, v], i) => i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))); g.stroke(); g.shadowBlur = 0;
  } else {
    g.strokeStyle = e.v.color; g.lineWidth = 2; g.setLineDash([5, 4]);
    g.strokeRect(X(e.tc - e.boxDur / 2), Y(0), X(e.tc + e.boxDur / 2) - X(e.tc - e.boxDur / 2), Y(-e.depth) - Y(0)); g.setLineDash([]);
  }
}

// transit animation, drawn to scale
const anim = (() => {
  const c = $('#anim'); let t0 = 0, vis = true;
  new IntersectionObserver(es => { vis = es[0].isIntersecting; }).observe(c);
  const rnd = i => { const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
  function draw(t, force) {
    const e = S.sel; if (!e || $('#insp').hidden || (!vis && !force)) return;
    const { g, w, h } = canvas2d(c), v = e.v, tg = S.target;
    const R = Math.min(h * 0.36, w * 0.17), cx = w * 0.36, cy = h / 2;
    const col = starRGB(tg.Ts || tg.star?.Ts || 5772);
    const phase = ((t - t0) / 4200) % 1;
    let sx = 0, sr = 1;
    if (v.why === 'var' && tg.fa !== 'odd') sr = 1 + 0.05 * Math.sin(phase * 6.283);
    const grd = g.createRadialGradient(cx - R * 0.2, cy - R * 0.2, R * 0.1, cx, cy, R * sr);
    grd.addColorStop(0, '#fff'); grd.addColorStop(0.55, rgb(col)); grd.addColorStop(1, rgb(col.map(x => x * 0.55)));
    g.shadowColor = rgb(col, 0.8); g.shadowBlur = 30; g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R * sr, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    if (v.why === 'var' && tg.fa === 'spots') { g.fillStyle = 'rgba(60,20,0,.45)'; for (const k of [0, 2.1, 4.2]) { const a = phase * 6.283 + k; const x = cx + Math.sin(a) * R * 0.6; if (Math.cos(a) > 0) { g.beginPath(); g.ellipse(x, cy + (k - 2) * R * 0.2, R * 0.16 * Math.cos(a), R * 0.16, 0, 0, 6.2832); g.fill(); } } }
    if (v.cls === 'n' || v.why === 'var' || v.why === 'sys') {
      if (v.cls === 'n' || v.why === 'sys') { const f = Math.floor(t / 110); g.strokeStyle = 'rgba(162,182,207,.5)'; g.beginPath(); for (let x = w * 0.62, i = 0; x < w - 12; x += 3, i++) { const y = cy + (rnd(i + f * 97) - 0.5) * 18; i ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
      if (v.why === 'var' && tg.fa === 'odd') { // drifting clumps of dust
        for (let k = 0; k < 4; k++) { const ph = (phase + k * 0.23) % 1, x = cx - R * 2 + ph * R * 4, y = cy + (rnd(k) - 0.5) * R * 0.9; g.fillStyle = `rgba(120,80,50,${0.22 + 0.18 * rnd(k + 9)})`; g.beginPath(); g.ellipse(x, y, R * (0.25 + 0.3 * rnd(k + 3)), R * (0.12 + 0.12 * rnd(k + 5)), rnd(k + 7) * 3, 0, 6.2832); g.fill(); }
      }
      return;
    }
    const k = clamp(Math.sqrt(v.depth), 0.012, 1.2), r = Math.max(1.6, k * R);
    const b = v.match?.k.p.b ?? 0.3;
    const x = cx - R * 1.9 + phase * R * 3.8, y = cy + clamp(b, 0, 1) * R * 0.8;
    if (v.why === 'eb') {
      const g2 = g.createRadialGradient(x, y, 0, x, y, r); g2.addColorStop(0, '#ffd7a0'); g2.addColorStop(1, '#ff6a3d');
      g.shadowColor = '#ff6a3d'; g.shadowBlur = 18; g.fillStyle = g2;
    } else g.fillStyle = '#02060f';
    g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    if (v.why !== 'eb') { g.strokeStyle = 'rgba(140,245,255,.55)'; g.lineWidth = 1; g.stroke(); }
    if (tg.cb && v.why !== 'eb') { // the second sun, off to one side
      const bx = cx + R * 1.28, by = cy - R * 0.42, br = R * 0.42, bc = starRGB(3300), g3 = g.createRadialGradient(bx - br * 0.2, by - br * 0.2, br * 0.1, bx, by, br);
      g3.addColorStop(0, '#fff'); g3.addColorStop(0.55, rgb(bc)); g3.addColorStop(1, rgb(bc.map(q => q * 0.55)));
      g.shadowColor = rgb(bc, 0.8); g.shadowBlur = 22; g.fillStyle = g3; g.beginPath(); g.arc(bx, by, br, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    }
    // reference sizes
    const rs = tg.Rs || 1, ref = [['Jupiter', 0.10045 / rs], ['Earth', 0.009168 / rs]];
    g.font = '12px Inter,system-ui,sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
    let yy = h * 0.3;
    for (const [nm, kk] of ref) { const rr = Math.max(1.2, kk * R); g.fillStyle = nm === 'Earth' ? '#5fa8ff' : '#d9a066'; g.beginPath(); g.arc(w * 0.74, yy, rr, 0, 6.2832); g.fill(); g.fillStyle = C.dim; g.fillText(nm, w * 0.74 + Math.max(rr, 4) + 8, yy); yy += Math.max(rr * 2 + 12, 30); }
    // little live light curve
    const lx0 = w * 0.62, lw = w * 0.34, ly = h * 0.84;
    g.strokeStyle = v.color; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 60; i++) { const ph = i / 60, px = cx - R * 1.9 + ph * R * 3.8, d = Math.hypot(px - cx, y - cy); const cover = d > R + r ? 0 : d < R - r ? Math.min(1, (r / R) ** 2) : Math.min(1, (r / R) ** 2) * (R + r - d) / (2 * r); const yv = ly + Math.min(1, cover / Math.max(v.depth, 1e-4)) * h * 0.1; i ? g.lineTo(lx0 + ph * lw, yv) : g.moveTo(lx0 + ph * lw, yv); }
    g.stroke(); g.fillStyle = '#fff'; g.beginPath(); g.arc(lx0 + phase * lw, ly + (() => { const d = Math.hypot(x - cx, y - cy); const cover = d > R + r ? 0 : d < R - r ? (r / R) ** 2 : (r / R) ** 2 * (R + r - d) / (2 * r); return Math.min(1, cover / Math.max(v.depth, 1e-4)) * h * 0.1; })(), 3, 0, 6.2832); g.fill();
  }
  return { start() { t0 = performance.now(); if (reduceMotion) { anims.delete(draw); requestAnimationFrame(() => draw(t0 + 2100, true)); } else anims.add(draw); } };
})();

// ------------------------------------------------------------------ fold + BLS period search
function foldOptions() {
  const opts = (S.A?.known || []).filter(k => !k.loose).map(k => ({ id: k.p.n, label: `${k.p.letter} · ${sig(k.P, 4)} d`, P: k.P, T0: k.T0, D: k.D ? k.D / 24 : null, col: k.col }));
  const Pb = S.target?.cb && BIN_P[S.target.host?.name || S.target.name];
  if (Pb && S.A) { const deep = S.A.ev.filter(e => e.snr >= 7).sort((a, b) => (b.depthFit || b.depth) - (a.depthFit || a.depth))[0]; if (deep) opts.push({ id: 'bin', label: `The stars' eclipses · ${sig(Pb, 4)} d`, P: Pb, T0: deep.tc, D: deep.dur, col: C.red }); }
  if (S.bls) opts.push({ id: 'bls', label: `Your search · ${sig(S.bls.P, 4)} d`, P: S.bls.P, T0: S.bls.t0, D: S.bls.dur, col: C.vio });
  if (S.sel?.v?.fam && !S.sel.v.match) opts.push({ id: 'fam', label: `Dip repeats · ${sig(S.sel.v.fam.P, 4)} d`, P: S.sel.v.fam.P, T0: S.sel.tc, D: S.sel.dur, col: C.amb });
  return opts;
}
function renderFold() {
  const opts = foldOptions(), bar = $('#foldbar');
  if (!S.fold || !opts.some(o => o.id === S.fold.id)) { // start with the planet whose stacked transits stand out most
    const all = (S.A?.known || []).filter(k => !k.loose), cov = all.filter(k => k.times.some(z => z.cov)), kn = cov.length ? cov : all, k = kn.length ? kn.reduce((a, b) => stackSNR(b, S.A) > stackSNR(a, S.A) ? b : a) : null;
    const o = (k && opts.find(o => o.id === k.p.n)) || opts[0];
    S.fold = o ? { ...o, whole: S.fold?.whole || false } : null;
  }
  bar.innerHTML = opts.length ? opts.map(o => `<button type="button" class="btn sm" data-f="${esc(o.id)}" aria-pressed="${S.fold?.id === o.id}" style="${S.fold?.id === o.id ? `border-color:${o.col};background:${o.col}22` : ''}">${esc(o.label)}</button>`).join('') + `<div class="seg" role="group" aria-label="Fold range"><button type="button" data-w="0" aria-pressed="${!S.fold?.whole}">Transit</button><button type="button" data-w="1" aria-pressed="${!!S.fold?.whole}">Whole orbit</button></div>` : '<span class="hint">No known period yet: press “Find the orbit” to search for one.</span>';
  drawFold();
}
$('#foldbar').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.f) { const o = foldOptions().find(o => o.id === b.dataset.f); if (o) S.fold = { ...o, whole: S.fold?.whole || false }; }
  if (b.dataset.w) S.fold = { ...S.fold, whole: b.dataset.w === '1' };
  renderFold();
});
function drawFold() {
  const c = $('#fc'), { g, w, h } = canvas2d(c), A = S.A, F = S.fold;
  g.font = '13px Inter,system-ui,sans-serif'; g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (!A || !F) { g.fillText('Pick a period to stack every orbit on top of each other', w / 2, h / 2); return; }
  const P = F.P, hwin = F.whole ? P / 2 : Math.min(P / 2, Math.max(2.5 * (F.D || 0.12), 0.1));
  const xs = [], ys = [];
  for (let i = 0; i < A.n; i++) { let ph = ((A.t[i] - F.T0) / P) % 1; if (ph > 0.5) ph -= 1; if (ph < -0.5) ph += 1; const dt = ph * P; if (Math.abs(dt) <= hwin) { xs.push(dt); ys.push(A.r[i]); } }
  if (xs.length < 5) { g.fillText('Not enough data around this period', w / 2, h / 2); return; }
  const nb = F.whole ? 120 : clamp(Math.round(xs.length / 25), 20, 60), bs = new Float64Array(nb), bn = new Float64Array(nb); // fewer, fuller bins when there are few points
  for (let i = 0; i < xs.length; i++) { const k = clamp(Math.floor((xs[i] + hwin) / (2 * hwin) * nb), 0, nb - 1); bs[k] += ys[i]; bn[k]++; }
  const kk = A.known.find(k => k.p.n === F.id), model = kk && !F.whole && kk.depOK && kk.dep && kk.D ? { dep: kk.dep, hw: kk.D / 48 } : null;
  // scale to the stacked average (and NASA's expected dip), not to the noisiest single points
  let y0 = Infinity, y1 = -Infinity; for (let k = 0; k < nb; k++) if (bn[k] >= 2) { const v = bs[k] / bn[k]; y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
  if (!fin(y0)) { y0 = pct(ys, 0.3); y1 = pct(ys, 99.7); }
  if (model) y0 = Math.min(y0, -model.dep); y1 = Math.max(y1, 0);
  if (y1 - y0 < 0.001) { const c = (y0 + y1) / 2; y0 = c - 0.0005; y1 = c + 0.0005; }
  const pd = (y1 - y0) * 0.35; y0 -= pd; y1 += pd;
  const L = 54, R = 10, T = 14, B = 30, pw = w - L - R, ph = h - T - B;
  const X = x => L + (x + hwin) / (2 * hwin) * pw, Y = v => T + (1 - (v - y0) / (y1 - y0)) * ph;
  g.textAlign = 'right';
  const ysT = niceStep(y1 - y0, 4); for (let j = Math.ceil(y0 / ysT); j * ysT <= y1; j++) { const v = j * ysT; g.strokeStyle = j ? 'rgba(0,229,255,.07)' : 'rgba(0,229,255,.2)'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke(); g.fillStyle = C.mut; g.fillText(fmtPct(v, 2, ysT), L - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  const unit = F.whole ? 1 : 24, us = niceStep(2 * hwin * unit, 5);
  for (let u = Math.ceil(-hwin * unit / us) * us; u <= hwin * unit; u += us) g.fillText((u > 0 ? '+' : '') + sig(u, 3) + (F.whole ? ' d' : ' h'), X(u / unit), h - B + 6);
  g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
  g.fillStyle = xs.length > 4000 ? 'rgba(0,229,255,.2)' : 'rgba(0,229,255,.35)';
  for (let i = 0; i < xs.length; i++) g.fillRect(X(xs[i]) - 1, Y(ys[i]) - 1, 2, 2);
  if (model) { // NASA's expected dip, as a dashed box
    g.strokeStyle = 'rgba(234,246,255,.7)'; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.beginPath();
    g.moveTo(L, Y(0)); g.lineTo(X(-model.hw), Y(0)); g.lineTo(X(-model.hw), Y(-model.dep)); g.lineTo(X(model.hw), Y(-model.dep)); g.lineTo(X(model.hw), Y(0)); g.lineTo(w - R, Y(0));
    g.stroke(); g.setLineDash([]);
  }
  g.restore();
  g.strokeStyle = F.col; g.lineWidth = 2.6; g.shadowColor = F.col; g.shadowBlur = 10; g.beginPath(); let st = false;
  for (let k = 0; k < nb; k++) if (bn[k] >= 2) { const x = X(-hwin + (k + 0.5) * 2 * hwin / nb), y = Y(bs[k] / bn[k]); st ? g.lineTo(x, y) : g.moveTo(x, y); st = true; }
  g.stroke(); g.shadowBlur = 0;
  if (F.whole) { g.fillStyle = C.dim; g.textBaseline = 'bottom'; g.fillText('a dip out here at the edges = secondary eclipse = binary star', w / 2, T + 16); }
  g.fillStyle = C.dim; g.textAlign = 'left'; g.textBaseline = 'top';
  if (model) { g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillText('- - NASA’s expected dip', w - R - 6, h - B - 4); g.textAlign = 'left'; g.textBaseline = 'top'; }
  const nOrb = kk ? kk.times.filter(z => z.cov).length : Math.max(1, Math.round((A.t[A.n - 1] - A.t[0]) / P));
  g.fillText(`${nOrb > 1 ? fmt(nOrb) + ' orbits stacked' : nOrb === 1 ? 'one transit: nothing to stack yet' : 'no transit in this data'}${kk?.shift ? ` · re-timed ${kk.shift > 0 ? '+' : '−'}${sig(Math.abs(kk.shift * 24), 2)} h for drift` : ''}`, L + 8, T + 4);
}
$('#blsgo').onclick = () => runBLS();
function blsReset() { S.blsRun = null; $('#blsout').innerHTML = ''; $('#blsgo').textContent = 'Find the orbit'; $('#blsgo').disabled = false; blsIdle(); }
async function runBLS() {
  const A = S.A; if (!A) return;
  const run = S.blsRun = {}, btn = $('#blsgo'); btn.disabled = true;
  const stale = () => { if (run === S.blsRun && A === S.A) return false; if (run === S.blsRun) blsReset(); return true; }; // the light curve changed under us
  const base = A.t[A.n - 1] - A.t[0], Pmin = 0.25, Pmax = Math.min(base / 2, 60);
  if (Pmax <= Pmin * 1.5) { $('#blsout').textContent = 'This observation is too short to search for orbits.'; btn.disabled = false; return; }
  const N = 5200, nb = 220, periods = Float64Array.from({ length: N }, (_, i) => Pmin * (Pmax / Pmin) ** (i / (N - 1)));
  const durs = [1, 1.6, 2.4, 3.5, 5, 7, 10, 14].map(x => x / 24);
  const t = A.t, r = A.r, n = A.n, s1 = A.s1 || 1e-4, power = new Float64Array(N), info = new Array(N);
  const bs = new Float64Array(nb), bn = new Float64Array(nb);
  for (let i0 = 0; i0 < N; i0 += 260) {
    for (let j = i0; j < Math.min(N, i0 + 260); j++) {
      const P = periods[j]; bs.fill(0); bn.fill(0);
      for (let i = 0; i < n; i++) { const k = Math.floor(((t[i] - t[0]) / P % 1) * nb); bs[k] += r[i]; bn[k]++; }
      let bp = 0, bi = null;
      for (const D of durs) {
        const wb = Math.max(1, Math.round(D / P * nb)); if (wb > nb * 0.15) continue;
        let ss = 0, sn = 0; for (let k = 0; k < wb; k++) { ss += bs[k]; sn += bn[k]; }
        for (let k = 0; k < nb; k++) {
          if (sn >= 3) { const p = -ss / Math.sqrt(sn) / s1; if (p > bp) { bp = p; bi = { k, wb, D, depth: -ss / sn }; } }
          ss += bs[(k + wb) % nb] - bs[k]; sn += bn[(k + wb) % nb] - bn[k];
        }
      }
      power[j] = bp; info[j] = bi;
    }
    if (stale()) return;
    $('#blsout').innerHTML = `Testing orbit ${fmt(Math.min(N, i0 + 260))} of ${fmt(N)} (${sig(periods[Math.min(N - 1, i0 + 259)], 3)} days)…`;
    drawBLS(periods, power, Math.min(N, i0 + 260));
    await sleep(16);
  }
  if (stale()) return;
  // flatten the rising baseline, then pick the peak
  const sde = new Float64Array(N), win = 260, resid = new Float64Array(N);
  for (let j = 0; j < N; j += 4) { const a = Math.max(0, j - win), b = Math.min(N, j + win), m = median(Array.from(power.subarray(a, b))); for (let q = j; q < Math.min(N, j + 4); q++) resid[q] = power[q] - m; }
  const noise = mad(resid, 0) || 1; for (let j = 0; j < N; j++) sde[j] = resid[j] / noise;
  // an orbit needs at least two dips: skip peaks that one deep dip (or a gap's edge) builds on its own
  const repeats = j => {
    const P = periods[j], b = info[j]; if (!b) return false; const ep = new Map();
    for (let i = 0; i < n; i++) { const kb = Math.floor(((t[i] - t[0]) / P % 1) * nb); if ((kb - b.k + nb) % nb >= b.wb) continue; const e = Math.floor((t[i] - t[0]) / P), o = ep.get(e) || [0, 0]; o[0] -= r[i]; o[1]++; ep.set(e, o); }
    const parts = [...ep.values()].filter(o => o[1] >= 2 && o[0] > 0).map(o => o[0]), tot = parts.reduce((a, b) => a + b, 0);
    return parts.length >= 2 && Math.max(...parts) <= 0.8 * tot;
  };
  const order = Array.from({ length: N }, (_, j) => j).filter(j => sde[j] > 0).sort((a, b) => sde[b] - sde[a]);
  let bj = order[0] ?? 0, single = true;
  for (let c = 0, tried = 0; c < order.length && tried < 40; c++) {
    const j = order[c]; if (c && Math.abs(Math.log(periods[j] / periods[order[c - 1]])) < 0.002) continue; tried++;
    if (repeats(j)) { bj = j; single = false; break; }
  }
  const bi = info[bj], P = periods[bj];
  const t0 = t[0] + (bi.k + bi.wb / 2) / nb * P;
  S.bls = { P, t0, dur: bi.D, depth: bi.depth, sde: sde[bj], periods, sde_all: sde };
  drawBLS(periods, sde, N, bj);
  const known = (A.known || []).map(k => {
    for (const [mult, word] of [[1, 'matches'], [0.5, 'is half of'], [2, 'is double'], [1 / 3, 'is a third of'], [3, 'is triple']]) if (Math.abs(P / (k.P * mult) - 1) < 0.012) return { k, word, mult };
    return null;
  }).filter(Boolean);
  const Pb = BIN_P[S.target?.host?.name || S.target?.name], isBin = Pb && [1, 0.5, 2].some(m => Math.abs(P / (Pb * m) - 1) < 0.012);
  const verdict = single ? '<br>Only one dip stands out, and one dip can’t reveal an orbit: this period is a guess.' : sde[bj] >= 7 ? '' : known.length ? '<br>Weak on its own, but it lands right on a known planet’s period.' : '<br>That peak barely stands out from the noise, so there may be no repeating dip here at all.';
  $('#blsout').innerHTML = `Best orbit: <b>${sig(P, 5)} days</b> · depth ${sig(bi.depth * 100, 2)}% · lasts ${sig(bi.D * 24, 2)} h` +
    (isBin ? `<br><span class="ok">✓ ${Math.abs(P / Pb - 1) < 0.012 ? 'matches' : P < Pb ? 'is half of' : 'is double'} the two stars’ ${sig(Pb, 4)}-day eclipse cycle: that’s the binary, not a planet</span>` : '') + (known.length ? `<br><span class="ok">✓ ${known.map(x => `${x.word} the period NASA lists for ${esc(x.k.p.n)} (${sig(x.k.P, 6)} d)`).join('; ')}</span>` : A.known.length && !isBin ? `<br>No match with the known planets: alias, binary, or something new?` : '') + verdict;
  btn.disabled = false; btn.textContent = 'Search again';
  announce(`Best orbit ${sig(P, 5)} days.${known.length ? ' It matches ' + known[0].k.p.n + '.' : ''}`);
  S.fold = { id: 'bls', P, T0: t0, D: bi.D, col: C.vio, whole: false, label: '' }; renderFold();
}
function blsIdle() { const { g, w, h } = canvas2d($('#bc')); g.font = '13px Inter,system-ui,sans-serif'; g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Press “Find the orbit”: the signal for every', w / 2, h / 2 - 10); g.fillText('orbit it tests will be plotted here', w / 2, h / 2 + 10); }
function drawBLS(periods, power, upto, best) {
  const c = $('#bc'), { g, w, h } = canvas2d(c);
  const L = 44, R = 10, T = 12, B = 30, pw = w - L - R, ph = h - T - B;
  const lp0 = Math.log(periods[0]), lp1 = Math.log(periods[periods.length - 1]);
  const X = P => L + (Math.log(P) - lp0) / (lp1 - lp0) * pw;
  let mx = 0; for (let j = 0; j < upto; j++) mx = Math.max(mx, power[j]); mx = mx || 1;
  const Y = v => T + (1 - Math.max(0, v) / mx) * ph;
  g.font = '12px Inter,system-ui,sans-serif'; g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'top';
  for (const P of [0.3, 0.5, 1, 2, 3, 5, 10, 20, 30, 50]) if (P >= periods[0] && P <= periods[periods.length - 1]) { const x = X(P); g.strokeStyle = 'rgba(0,229,255,.07)'; g.beginPath(); g.moveTo(x, T); g.lineTo(x, h - B); g.stroke(); g.fillText(P + ' d', x, h - B + 6); }
  for (const k of S.A?.known || []) if (k.P >= periods[0] && k.P <= periods[periods.length - 1]) { const x = X(k.P); g.strokeStyle = k.col; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(x, T); g.lineTo(x, h - B); g.stroke(); g.setLineDash([]); g.fillStyle = k.col; g.fillText(k.p.letter, x, T); }
  g.strokeStyle = C.vio; g.lineWidth = 1.4; g.beginPath();
  for (let j = 0; j < upto; j++) { const x = X(periods[j]), y = Y(power[j]); j ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  if (best != null) { const x = X(periods[best]), y = Y(power[best]); g.fillStyle = '#fff'; g.shadowColor = C.vio; g.shadowBlur = 14; g.beginPath(); g.arc(x, y, 5, 0, 6.2832); g.fill(); g.shadowBlur = 0; g.fillStyle = C.ink; g.textAlign = x > w * 0.7 ? 'right' : 'left'; g.textBaseline = 'middle'; g.fillText(sig(periods[best], 4) + ' d', x + (x > w * 0.7 ? -10 : 10), Math.max(y, T + 10)); }
  g.save(); g.translate(12, T + ph / 2); g.rotate(-Math.PI / 2); g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('signal', 0, 0); g.restore();
}

// ------------------------------------------------------------------ dossier: star, facts, planets, orbits
const METHOD_TXT = {
  'Transit': 'spotted the planet dimming its star as it passed in front',
  'Radial Velocity': 'measured the star wobbling as the planet tugs on it',
  'Microlensing': 'saw the planet’s gravity briefly magnify a background star',
  'Imaging': 'photographed the planet directly',
  'Transit Timing Variations': 'noticed another planet’s transits arriving early and late',
  'Eclipse Timing Variations': 'noticed a binary star’s eclipses shifting in time',
  'Astrometry': 'tracked the star wobbling across the sky',
  'Pulsar Timing': 'timed tiny delays in a pulsar’s radio pulses',
  'Orbital Brightness Modulation': 'saw the system’s brightness rise and fall with the orbit',
  'Disk Kinematics': 'saw the planet disturbing the gas disk around a young star',
  'Pulsation Timing Variations': 'timed shifts in a pulsating star’s rhythm',
};
const CURATED = {
  'hd-209458': 'HD 209458 b was the <b>first exoplanet ever seen crossing its star</b> (1999) and the first with a detected atmosphere. It is losing gas so fast it trails a comet-like tail, earning the nickname "Osiris".',
  'hd-189733': 'HD 189733 b is a deep-blue world where silicate clouds may <b>rain glass sideways</b> in winds of thousands of kilometres per hour.',
  'wasp-12': 'WASP-12 b is so close to its star that it is stretched into an egg shape, and its <b>orbit is shrinking</b>: it is spiralling toward its star.',
  'kelt-9': 'KELT-9 b is one of the <b>hottest planets known</b>: its dayside is hotter than many stars, around 4,300 °C.',
  'trappist-1': 'TRAPPIST-1 has <b>seven Earth-size planets</b>, several in the habitable zone, all packed closer to their star than Mercury is to the Sun.',
  'kepler-22': 'Kepler-22 b was Kepler’s <b>first confirmed planet in the habitable zone</b> of a Sun-like star (2011).',
  'kepler-16': 'Kepler-16 b <b>orbits two stars at once</b>: a real-life Tatooine with double sunsets. Its light curve shows the two stars eclipsing each other too.',
  'kepler-452': 'Kepler-452 b has been called Earth’s <b>older cousin</b>: a 385-day year around a Sun-like star.',
  'kepler-186': 'Kepler-186 f was the <b>first Earth-size planet found in a star’s habitable zone</b> (2014).',
  'toi-700': 'TOI-700 d was <b>TESS’s first Earth-size planet in the habitable zone</b> (2020).',
  '55-cnc': '55 Cancri e is a <b>lava world</b> that circles its star in under 18 hours; its dayside may be an ocean of molten rock.',
  'kepler-10': 'Kepler-10 b was the <b>first rocky planet Kepler confirmed</b> (2011). A year there lasts less than a day.',
  'kepler-11': 'Kepler-11 has <b>six planets</b>, five of which orbit closer to their star than Mercury does to the Sun.',
  'koi-351': 'Kepler-90 (also called KOI-351) has <b>eight known planets</b>, tying our Solar System. The eighth was found with machine learning in 2017.',
  'wasp-39': 'WASP-39 b is where JWST made the <b>first clear detection of carbon dioxide</b> in an exoplanet atmosphere (2022).',
  'k2-18': 'K2-18 b is a habitable-zone sub-Neptune where JWST detected <b>methane and carbon dioxide</b>.',
  'wd-1856-534': 'WD 1856+534 b is a giant planet orbiting a <b>dead white dwarf star</b> every 34 hours, blocking over half of its light.',
  'kepler-1625': 'Kepler-1625 b hosts the most famous <b>exomoon candidate</b>: a possible moon the size of Neptune.',
  'kepler-444': 'Kepler-444’s planets formed about <b>11 billion years ago</b>, when the universe was a fifth of its current age.',
  'kepler-78': 'Kepler-78 b is an Earth-size <b>lava world</b> whipping around its star every 8.5 hours.',
  'kepler-1520': 'Kepler-1520 b is <b>evaporating</b>: it trails a dusty tail, so each transit has a different depth.',
  'hd-39091': 'Pi Mensae c (host HD 39091) was the <b>first planet announced by TESS</b>, in 2018.',
  'toi-1338-a': 'TOI-1338 b <b>circles two stars</b>. It was spotted in 2019 by a high-school intern at NASA Goddard.',
  'kepler-47': 'Kepler-47 was the first system found with <b>several planets orbiting two stars</b>.',
  'kepler-37': 'Kepler-37 b is <b>barely bigger than our Moon</b>, one of the smallest planets ever found.',
  'gj-436': 'GJ 436 b is trailed by a <b>giant cloud of escaping hydrogen</b>, like a comet’s tail.',
  'wasp-17': 'WASP-17 b is one of the <b>puffiest planets known</b>: about twice Jupiter’s width with half its mass.',
  'wasp-107': 'WASP-107 b is as wide as Jupiter but has <b>the density of cotton candy</b>.',
  'wasp-76': 'On WASP-76 b iron vaporises on the dayside and may <b>rain down as liquid iron</b> on the night side.',
  'au-mic': 'AU Microscopii is only about <b>22 million years old</b>, still surrounded by a dusty debris disk, with starspots and flares.',
  'kepler-36': 'Kepler-36’s two planets have wildly different densities yet pass within <b>about five Earth–Moon distances</b> of each other.',
};
const SPT_COL = { O: '#9bb0ff', B: '#9fc3ff', A: '#d5e0ff', F: '#fff2d6', G: '#ffd27a', K: '#ffad5c', M: '#ff7a45', L: '#ff5a3a', T: '#ff4a6a', D: '#e8f0ff' };
const hexMix = (a, b, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
function sptColor(tg) {
  const m = /[OBAFGKMLTD]/.exec(String(tg.spt || tg.star?.spt || '')), T = tg.Ts || tg.star?.Ts;
  const cls = m ? m[0] : T ? (T > 30000 ? 'O' : T > 10000 ? 'B' : T > 7500 ? 'A' : T > 6000 ? 'F' : T > 5200 ? 'G' : T > 3700 ? 'K' : 'M') : 'G';
  return [hexMix(SPT_COL[cls], '#ffffff', 0.5), SPT_COL[cls]];
}
// conservative habitable zone (Kopparapu et al. 2013): starlight at the inner (runaway greenhouse) and outer (maximum greenhouse) edges, in Earth units
const KOP = [[1.0385, 1.2456e-4, 1.4612e-8, -7.6345e-12, -1.7511e-15], [0.3507, 5.9578e-5, 1.6707e-9, -3.0058e-12, -5.1925e-16]];
function hzFlux(Ts) { const T = clamp(Ts || 5772, 2600, 7200) - 5780; return KOP.map(([S0, a, b, c, d]) => S0 + a * T + b * T ** 2 + c * T ** 3 + d * T ** 4); }
const lumOf = tg => (tg.Rs || 1) ** 2 * ((tg.Ts || 5772) / 5772) ** 4;
function semiMajor(p, tg) { return p.a || (p.P ? Math.cbrt((tg.Ms || 1) * (p.P / 365.25) ** 2) : null); }
function flux(p, tg) { if (p.S) return p.S; const a = semiMajor(p, tg); return a && tg.Rs && tg.Ts ? lumOf(tg) / a ** 2 : null; }
function bright(V) { return !fin(V) ? '' : V < 6 ? 'naked eye' : V < 9 ? 'binoculars' : V < 13 ? 'backyard telescope' : 'big telescope'; }
function plainSpt(spt) { // "G0 V" -> "Sun-like yellow star"
  if (!spt) return '';
  if (/^(D[ABOQZC]|WD)/.test(spt)) return 'White dwarf';
  const m = spt.match(/[OBAFGKM]/); if (!m) return '';
  const lum = /IV/.test(spt) ? 'sub' : /(^|[^IV])III/.test(spt) ? 'giant' : /(^|[^IV])I(a|b|ab)?\b|Ia|Ib/.test(spt) && !/V/.test(spt) ? 'super' : 'dwarf';
  const col = { O: 'Blue', B: 'Blue-white', A: 'White', F: 'Yellow-white', G: 'Yellow', K: 'Orange', M: 'Red' }[m[0]];
  if (lum === 'giant') return `${col} giant star`; if (lum === 'super') return `${col} supergiant`;
  if (m[0] === 'G' && lum === 'dwarf') return 'Sun-like yellow star';
  if (m[0] === 'M' && lum === 'dwarf') return 'Red dwarf';
  return `${col} star`;
}
function factsFor(tg) {
  const out = [], ps = tg.planets || [], nm = esc(tg.name), Y = new Date().getUTCFullYear();
  if (tg.kind === 'fa') out.push(esc(tg.blurb));
  if (CURATED[tg.slug]) out.push(CURATED[tg.slug]);
  if (tg.kind === 'star') out.push(`No planets are known around ${nm} yet. If its light curve shows a dip that repeats on a schedule, that could be the first one.`);
  if (ps.length && tg.Ts) {
    const [si, so] = hzFlux(tg.Ts), hz = ps.filter(p => { const f = flux(p, tg); return f && f <= si && f >= so; });
    if (hz.length) out.push(`<b>${hz.map(p => esc(p.n)).join(', ').replace(/, ([^,]*)$/, ' and $1')}</b> ${hz.length > 1 ? 'orbit' : 'orbits'} in ${nm}'s <b>habitable zone</b>, getting between ${sig(so, 2)}× and ${sig(si, 2)}× the sunlight Earth gets: the range where a rocky planet could keep liquid water on its surface.`);
  }
  const ly = tg.d ? tg.d * 3.26156 : null;
  if (ly) {
    const yr = Math.round(Y - ly), when = ly >= 4590 ? 'before the Great Pyramid of Giza was built' : ly >= Y + 27 ? 'before the Roman Empire began' : yr >= 1 ? `around the year ${yr}` : `around ${1 - yr} BC`;
    out.push(`${nm} is about <b>${fmt(ly)} light-years</b> away: the starlight reaching Earth tonight left it ${when}.`);
  }
  const per = ps.map(p => {
    const f = [], n = esc(p.n);
    if (p.contr) f.push(`${n} is flagged in NASA's archive as <b>disputed</b>: some astronomers doubt that it's real.`);
    if (p.y) f.push(`${n} was found in <b>${p.y}</b>: astronomers ${METHOD_TXT[p.method] || 'used the ' + esc(p.method) + ' method'}${p.facility ? `, using ${esc(p.facility.replace(/ \(.*\)/, ''))}` : ''}.`);
    if (p.P) f.push(p.P < 1 ? `A year on <b>${n}</b> lasts just <b>${sig(p.P * 24, 3)} hours</b>.` : p.P < 400 ? `A year on <b>${n}</b> lasts <b>${sig(p.P, 3)} Earth days</b>.` : `${n} takes <b>${sig(p.P / 365.25, 3)} Earth years</b> to orbit once.`);
    if (p.R) f.push(`${n} is <b>${p.R < 15 ? sig(p.R, 2) + ' times as wide as Earth' : sig(p.R / 11.21, 2) + ' times as wide as Jupiter'}</b> (${sizeWord(p.R)}).`);
    if (p.Teq) { const c = Math.round(p.Teq - 273); f.push(`${n}'s equilibrium temperature is about <b>${c < 0 ? '−' + fmt(-c) : fmt(c)} °C</b>${c > 1538 ? ', hot enough to melt iron' : c > 327 ? ', hot enough to melt lead' : ''}. That's what a bare, airless planet would reach; for Earth it's −18 °C, and our air warms us to about 15 °C.`); }
    if (p.jw) f.push(`JWST has <b>${p.jw} approved transit observation${p.jw > 1 ? 's' : ''}</b> of ${n}, to study its atmosphere.`);
    return f;
  });
  for (let i = 0; out.length < 18 && per.some(f => f.length > i); i++) for (const f of per) if (f[i] && out.length < 18) out.push(f[i]);
  if (tg.Ts) { const d = Math.round(Math.abs(tg.Ts / 5772 - 1) * 100); out.push(`${nm} glows at <b>${fmt(tg.Ts)} K</b>, ${d < 3 ? 'about as hot as the Sun’s surface' : `${d}% ${tg.Ts > 5772 ? 'hotter' : 'cooler'} than the Sun’s surface (5,772 K)`}.`); }
  if (tg.cb) out.push(`This system has <b>two stars</b>: its planet${ps.length > 1 ? 's orbit' : ' orbits'} both of them, so there are double sunsets.`);
  return [...new Set(out)];
}
function renderFact() { $('#fact').innerHTML = S.facts.length ? S.facts[S.factI % S.facts.length] : ''; }
$('#nextfact').onclick = () => { S.factI++; const f = $('#fact'); f.classList.remove('rise'); void f.offsetWidth; f.classList.add('rise'); renderFact(); };

function renderDossier(tg) {
  const k = $('#tkind');
  if (tg.kind === 'host') { k.className = 'kind'; k.innerHTML = `<i class="dot"></i><span>Planet host · ${tg.planets.length} planet${tg.planets.length > 1 ? 's' : ''}${tg.sn > 1 ? ` · ${tg.sn}-star system` : ''}</span>`; }
  else if (tg.kind === 'fa') { k.className = 'kind fa'; k.innerHTML = `<i class="dot"></i><span>False alarm · ${esc(tg.label)}</span>`; }
  else { k.className = 'kind st'; k.innerHTML = `<i class="dot"></i><span>Star · no known planets${tg.otypeText ? ' · ' + esc(tg.otypeText) : ''}</span>`; }
  $('#tname').textContent = tg.name;
  const hud = $('#dossier'); if (hud.dataset.t !== tg.name) { hud.dataset.t = tg.name; hud.classList.remove('swap'); void hud.offsetWidth; hud.classList.add('swap'); }
  for (const b of document.querySelectorAll('.pick[data-s]')) b.classList.toggle('on', b.dataset.s === (tg.kind === 'fa' ? tg.id : tg.slug));
  const al = [tg.hd, tg.hip, tg.koi, tg.tic && 'TIC ' + tg.tic, tg.kic && 'KIC ' + tg.kic, tg.epic && 'EPIC ' + tg.epic, ...(tg.aka || [])].filter(x => x && x !== tg.name);
  $('#talt').textContent = [...new Set(al)].slice(0, 6).join(' · ');
  const [c1, c2] = sptColor(tg), sv = $('#starviz');
  sv.title = (tg.spt || tg.star?.spt) ? `Coloured by spectral type ${tg.spt || tg.star?.spt}` : 'Coloured by temperature';
  sv.style.setProperty('--sc', c1); sv.style.setProperty('--sc2', c2);
  const sz = clamp(46 + Math.log2(tg.Rs || 1) * 13, 24, 78); sv.querySelector('i').style.width = sv.querySelector('i').style.height = sz + 'px';
  const st = tg.star || {};
  const spt = tg.spt || st.spt;
  const T = tg.Ts || st.Ts, words = plainSpt(spt) || (T ? (T < 3900 ? 'Red dwarf' : T < 5300 ? 'Orange star' : T < 6000 ? 'Sun-like yellow star' : T < 7500 ? 'Yellow-white star' : T < 10000 ? 'White star' : 'Blue-white star') : '');
  $('#starcap').innerHTML = `<b>${esc(words || 'Star')}</b>${spt ? `<span class="spt" title="Spectral type"> ${esc(spt)}</span>` : ''}${tg.Rs ? `<span class="sw">, ${sig(tg.Rs, 2)}× the Sun's width</span>` : ''}${tg.Ts ? `, <span class="nw">${fmt(tg.Ts)} K</span>` : ''}`;
  $('#starcap').title = tg.ra != null ? `Sky position: RA ${sig(tg.ra, 5)}°, Dec ${sig(tg.dec, 4)}°` : '';
  const d = tg.d ?? st.dist, V = tg.V ?? st.V;
  const kv = [
    ['Distance', d ? `${fmt(d * 3.26156)} <small>light-years</small>` : '—'],
    ['To see it', fin(V) ? `<span class="w">${bright(V).replace(/^./, c => c.toUpperCase())}</span> <small>magnitude ${sig(V, 3)}</small>` : '—'],
  ];
  if (tg.kind === 'host') {
    const disc = tg.planets.reduce((a, p) => (p.y || 9999) < (a.y || 9999) ? p : a, tg.planets[0]);
    kv.push(['Planets', `${tg.planets.length}`], ['First found', `${disc.y || '—'} <small>${esc(disc.method)}</small>`]);
    kv.push(['Temperature', tg.Ts ? `${fmt(tg.Ts)} K` : '—'], ['Mass', tg.Ms ? `${sig(tg.Ms, 2)} <small>× Sun</small>` : '—']);
  } else {
    kv.push(['Type', esc(tg.kind === 'fa' ? tg.label : (tg.otypeText || 'Star'))], ['Star', words ? `<span class="w">${esc(words)}</span> <small>${esc(spt)}</small>` : '—']);
    if (tg.planets?.length) kv.push(['Planets', `${tg.planets.length} <small>never transits</small>`]);
  }
  const rows = kv.filter(([, b]) => b !== '—');
  $('#tkv').style.setProperty('--n', rows.length);
  $('#tkv').innerHTML = rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
  S.facts = factsFor(tg); S.factI = 0; renderFact();
  renderPlanets(tg); orbit.set(tg); nextTransit();
}
function renderPlanets(tg) {
  const box = $('#plist'), ps = tg.planets || [];
  if (!ps.length) {
    $('#plh').textContent = 'Planets'; $('#plhint').textContent = '';
    box.innerHTML = `<p class="hint" style="margin:0">${tg.kind === 'fa' ? 'None: these dips come from the star(s) themselves. That’s why it’s in the false alarm gallery.' : 'None known. Any dip you find here has no known planet to explain it, so vet it carefully.'}</p>`;
    return;
  }
  $('#plh').textContent = ps.length > 1 ? `${ps.length} planets` : '1 planet';
  $('#plhint').textContent = ps.some(p => p.tr) ? 'tap one to find its transits' : '';
  const x = (v, one) => `${sig(v, 2)}× ${one}`;
  box.innerHTML = (tg.kind === 'fa' ? '<p class="hint" style="margin:0 0 4px">The dips here are the stars eclipsing each other. This planet never crosses in front of them.</p>' : '') + ps.map((p, i) => {
    const bits = [p.P ? (p.P < 1 ? `${sig(p.P * 24, 3)}-hour orbit` : `${sig(p.P, 3)}-day orbit`) : p.a ? `${sig(p.a, 3)} AU from star` : '', p.R ? `${p.R < 15 ? x(p.R, 'Earth') : x(p.R / 11.21, 'Jupiter')} wide` : p.M ? `${p.M > 300 ? x(p.M / 317.8, 'Jupiter') : x(p.M, 'Earth')} mass${p.Mp ? ' (min.)' : ''}` : '', p.Teq ? `${fmt(p.Teq)} K` : '', esc(p.method)].filter(Boolean);
    return `<button type="button" class="pl" data-i="${i}" aria-pressed="${S.hiPlanet === p}"><span class="sw" style="--c:${p.col}"></span><span class="pn">${esc(p.n)}${p.contr ? ' <span class="disp">disputed</span>' : ''}</span><span class="py">${p.y || ''}</span><span class="pm">${bits.join(' · ')}${p.tr ? '' : ' · does not transit'}</span></button>`;
  }).join('');
}
$('#plist').addEventListener('click', ev => {
  const b = ev.target.closest('.pl'); if (!b || !S.target.planets) return;
  const p = S.target.planets[+b.dataset.i];
  if (S.hiPlanet === p) { S.hiPlanet = null; renderPlanets(S.target); drawLC(); orbit.hi(null); return; }
  focusPlanet(p);
});
function focusPlanet(p, quiet) { // highlight a planet, stack its orbits, and open its best transit
  S.hiPlanet = p; renderPlanets(S.target); orbit.hi(p); drawLC();
  const A = S.A; if (!A) return;
  const k = A.known.find(k => k.p === p), mine = A.ev.filter(e => e.v?.pl === p).sort((a, b) => b.snr - a.snr);
  if (k && !k.loose) { S.fold = { id: p.n, P: k.P, T0: k.T0, D: k.D ? k.D / 24 : null, col: k.col, whole: false }; renderFold(); }
  if (mine.length) { selectDip(mine[0], !quiet); return; }
  if (k && !k.loose) {
    const covd = k.times.filter(z => z.cov);
    for (const z of covd) {
      const e = A.ev.filter(e => Math.abs(e.tc - z.tc) < Math.max((k.D || 2) / 48, 0.05)).sort((a, b) => b.snr - a.snr)[0];
      if (e) { selectDip(e, !quiet); if (e.snr < threshold()) toast(`This transit of ${p.n} is below your threshold, but here's the analysis.`); return; }
    }
    toast(covd.length ? `${p.n}'s transits are too faint to see one at a time here. Stack them in the fold panel below.` : `No transit of ${p.n} falls inside this observation. Try another sector or quarter.`);
    return;
  }
  if (k?.loose) toast(`${p.n} orbits two stars, so its transits don't keep a fixed timetable. Look for a dip that is off the stars' eclipse clock.`);
  else if (!p.tr) toast(`${p.n} doesn't pass in front of its star from our view, so it makes no dips. It was found by ${p.method.toLowerCase()}.`);
  else toast(`No transit of ${p.n} falls inside this observation. Try another sector or quarter.`);
}

const orbit = (() => {
  const c = $('#orbit'); let tg = null, hi = null, list = [], scale = 'linear', vis = true, binTh = 0;
  new IntersectionObserver(es => { vis = es[0].isIntersecting; }).observe(c);
  function set(t) {
    tg = t; hi = null; list = [];
    const ps = (t.planets || []).map(p => ({ p, a: semiMajor(p, t) })).filter(x => x.a);
    const amax = Math.max(...ps.map(x => x.a), 0.01), amin = Math.min(...ps.map(x => x.a), amax);
    scale = amax / amin > 12 ? 'sqrt' : 'linear';
    list = ps.map((x, i) => ({ ...x, th: i * 2.4 + Math.random(), rr: scale === 'sqrt' ? Math.sqrt(x.a / amax) : x.a / amax }));
    $('#orbitp .hint').textContent = scale === 'sqrt' ? 'distances on a square-root scale' : 'distances to scale';
    $('#orbitp').hidden = !list.length;
    if (reduceMotion) requestAnimationFrame(() => draw(0, true));
  }
  if (!reduceMotion) anims.add(t => draw(t));
  let last = 0;
  function draw(time, force) {
    if (!tg || !list.length || (!vis && !force)) return;
    const { g, w, h } = canvas2d(c), cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 22;
    const dt = last ? Math.min(100, time - last) : 0; last = time;
    const col = starRGB(tg.Ts || 5772);
    // habitable zone
    if (tg.kind === 'host' && list.length) {
      const L = lumOf(tg), amax = Math.max(...list.map(x => x.a)), [si, so] = hzFlux(tg.Ts);
      const toR = a => (scale === 'sqrt' ? Math.sqrt(a / amax) : a / amax) * R;
      const i0 = toR(Math.sqrt(L / si)), o0 = toR(Math.sqrt(L / so));
      if (i0 < R * 1.6) { g.fillStyle = 'rgba(67,240,180,.08)'; g.beginPath(); g.arc(cx, cy, Math.min(o0, R * 1.6), 0, 6.2832); g.arc(cx, cy, i0, 0, 6.2832, true); g.fill(); if (o0 > 30 && i0 < R) { g.fillStyle = 'rgba(67,240,180,.6)'; g.font = '11.5px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.fillText('habitable zone', cx, cy - Math.min((i0 + o0) / 2, R) + 4); } }
    }
    const sr = clamp(6 + Math.log2((tg.Rs || 1) + 1) * 4, 5, 16);
    const minP = Math.min(...list.map(x => x.p.P || 365 * x.a ** 1.5));
    const star = (x, y, r, c) => { g.shadowColor = rgb(c); g.shadowBlur = 24; g.fillStyle = rgb(c.map(v => Math.min(255, v + 30))); g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill(); g.shadowBlur = 0; };
    if (tg.cb) { // two suns circling their shared centre
      const Pb = BIN_P[tg.name] || minP / 5, amax = Math.max(...list.map(x => x.a)), ab = Math.cbrt((tg.Ms || 0.8) * 1.4 * (Pb / 365.25) ** 2);
      const rb = Math.max(sr * 1.6, (scale === 'sqrt' ? Math.sqrt(ab / amax) : ab / amax) * R);
      if (!reduceMotion) binTh += dt / 1000 * 6.2832 / clamp(4.5 * (Pb / minP) ** 0.5, 2.5, 60);
      g.strokeStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.arc(cx, cy, rb * 0.7, 0, 6.2832); g.stroke();
      star(cx + Math.cos(binTh) * rb * 0.3, cy + Math.sin(binTh) * rb * 0.3, sr * 0.85, col);
      star(cx - Math.cos(binTh) * rb * 0.7, cy - Math.sin(binTh) * rb * 0.7, sr * 0.5, starRGB(3300));
    } else star(cx, cy, sr, col);
    g.font = '600 12px Inter,system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const x of list) {
      const r = Math.max(sr + 6, x.rr * R), on = !hi || hi === x.p;
      g.strokeStyle = on ? x.p.col + '66' : 'rgba(255,255,255,.07)'; g.lineWidth = hi === x.p ? 2 : 1; g.beginPath(); g.arc(cx, cy, r, 0, 6.2832); g.stroke();
      const P = x.p.P || 365.25 * x.a ** 1.5;
      if (!reduceMotion) x.th += dt / 1000 * 6.2832 / clamp(4.5 * (P / minP) ** 0.5, 4.5, 60);
      const px = cx + Math.cos(x.th) * r, py = cy + Math.sin(x.th) * r * 0.999;
      const pr = clamp(Math.sqrt(x.p.R || (x.p.M ? Math.cbrt(x.p.M) * 1.5 : 2)) * 1.6, 2.5, 9);
      g.globalAlpha = on ? 1 : 0.35; g.fillStyle = x.p.col; g.shadowColor = x.p.col; g.shadowBlur = hi === x.p ? 16 : 8;
      g.beginPath(); g.arc(px, py, pr, 0, 6.2832); g.fill(); g.shadowBlur = 0;
      if (list.length <= 9) { g.fillStyle = C.ink; g.fillText(x.p.letter, px + pr + 4, py); }
      g.globalAlpha = 1;
    }
    if (!list.length) { g.fillStyle = C.mut; g.textAlign = 'center'; g.font = '14px Inter,system-ui,sans-serif'; g.fillText(tg.kind === 'host' ? 'Orbit sizes not measured yet' : 'No orbiting planets known', cx, cy + sr + 26); }
  }
  return { set, hi(p) { hi = p; if (reduceMotion) draw(0, true); } };
})();

// ------------------------------------------------------------------ target selection + routing
async function selectTarget(tg) {
  const id = ++S.loadId; S.ctrl?.abort(); sonify.stop(); $('#toast').classList.remove('on');
  S.target = tg; S.lc = null; S.A = null; S.sel = null; S.hiPlanet = null; S.sources = []; S.bls = null; S.fold = null; S.noLC = false;
  document.title = `${tg.name} · ExoHunter`;
  renderDossier(tg); refreshAll(); drawLC(); setInsp(false); $('#foldp').hidden = true;
  blsReset();
  $('#srcline').innerHTML = ''; $('#srcsel').innerHTML = '<option>Finding observations…</option>';
  sky2.mark(tg);
  overlay(`<div class="spinner"></div><b>Loading ${esc(tg.name)}</b><span>Looking up its observations in NASA's archive…</span>`);
  const savedId = tg.kind === 'fa' ? tg.id : tg.slug;
  let shown = false;
  if (S.curves.has(savedId)) {
    try {
      const pre = S.prefetch?.id === savedId ? await S.prefetch.p : null; S.prefetch = null;
      const c = pre || await fetchJSON(`data/curves/${savedId}.json`); if (id !== S.loadId) return; setLC(decodeSaved(c)); shown = true;
    } catch (e) { console.warn(e); }
  }
  const ctl = new AbortController(); S.ctrl = ctl;
  let srcs = [];
  try {
    if (S.online !== false || !shown) srcs = await sourcesFor(tg, ctl.signal, (done, tot, found) => { if (!shown && id === S.loadId) overlay(`<div class="spinner"></div><b>Searching NASA's TESS archive</b><span>Checked ${done} of ${tot} sectors · found ${found} light curve${found === 1 ? '' : 's'}</span><div class="bar"><i style="width:${(100 * done / tot).toFixed(0)}%"></i></div>`); });
  } catch (e) { if (id !== S.loadId) return; }
  if (id !== S.loadId) return;
  S.sources = srcs.sort((a, b) => scoreSource(b, tg) - scoreSource(a, tg));
  if (S.pendAt != null) { // a shared link to a dip in another observation
    const want = srcs.find(s => s.a != null && S.pendAt >= s.a + s.toff - 0.05 && S.pendAt <= s.b + s.toff + 0.05);
    if (want) { updateSrcSelect(); await streamSource(want, id); return; }
    S.pendAt = null; if (shown) toast('The observation in that link isn’t available, so here is the default one.');
  }
  if (shown) {
    updateSrcSelect();
    const same = srcs.find(s => s.url === S.lc.url);
    const nc = navigator.connection, thin = nc && (nc.saveData || /(^|-)(2g|3g)$/.test(nc.effectiveType || ''));
    if (same && S.online !== false && !thin) streamSource(same, id, true); // quietly upgrade the saved copy to a live download
    return;
  }
  if (srcs.length) {
    updateSrcSelect();
    const due = s => (tg.planets || []).reduce((n, p) => n + nTransits(p, s.a + s.toff, s.b + s.toff), 0);
    for (let i = 0; i < Math.min(3, srcs.length); i++) {
      if (!await streamSource(srcs[i], id) || id !== S.loadId) return;
      const A = S.A, pred = A.known.reduce((n, k) => n + k.times.length, 0), cov = A.known.reduce((n, k) => n + k.times.filter(z => z.cov).length, 0);
      const next = srcs[i + 1];
      if (!pred || cov || !next || !(due(next) > 0)) return;
      toast(`The predicted transits in ${srcs[i].seg} fell in a data gap. Trying ${next.mission} ${next.seg}…`);
    }
    return;
  }
  $('#srcsel').innerHTML = '<option>No light curves</option>'; $('#srcsel').disabled = true;
  const why = tg.kind === 'host' && !tg.transits
    ? `${esc(tg.name)}'s planet${tg.planets.length > 1 ? 's don’t' : ' doesn’t'} pass in front of the star from our point of view, so there are no dips to see. ${tg.planets[0].method === 'Radial Velocity' ? `${tg.planets.length > 1 ? 'They were' : 'It was'} found by measuring the star's wobble instead.` : `${tg.planets.length > 1 ? 'They were' : 'It was'} found by ${esc(tg.planets[0].method.toLowerCase())}.`}`
    : S.online === false ? 'NASA’s MAST archive can’t be reached from this browser right now, and there’s no saved copy for this star.' : 'NASA’s TESS, Kepler and K2 archives have no 2-minute or long-cadence light curve for this star.';
  overlay(`<b>No light curve for ${esc(tg.name)}</b><span>${why}</span><button class="btn" type="button" id="randbtn2">Try a random star with transits</button>`);
  S.noLC = true; setInsp(false);
  $('#randbtn2').onclick = randomStar;
}
function go(hash) { if (dec(location.hash.slice(1)).toLowerCase() === hash.toLowerCase()) route(); else location.hash = hash; }
async function route() {
  let h = dec(location.hash.slice(1)).toLowerCase(); const at = h.indexOf('@');
  S.pendAt = null; if (at > 0) { const v = parseFloat(h.slice(at + 1)); h = h.slice(0, at); if (fin(v)) S.pendAt = v; }
  if (h === 'play') { game.open(); if (!S.target) return selectTarget(S.bySlug.get('hd-209458') || [...S.hosts.values()][0]); return; }
  if (!h) return selectTarget(S.bySlug.get('hd-209458') || [...S.hosts.values()][0]);
  if (S.fa.has(h)) return selectTarget(S.fa.get(h));
  if (S.bySlug.has(h)) return selectTarget(S.bySlug.get(h));
  const m = h.match(/^(tic|kic|epic)-?(\d+)$/);
  await resolveStar(m ? `${m[1].toUpperCase()} ${m[2]}` : h.replace(/-/g, ' '));
}
addEventListener('hashchange', route);
$('#home').onclick = ev => { ev.preventDefault(); go('hd-209458'); window.scrollTo({ top: 0, behavior: 'smooth' }); };

const OTYPE = { 'EB*': 'Eclipsing binary', 'SB*': 'Spectroscopic binary', '**': 'Double star', 'RR*': 'RR Lyrae variable', 'dS*': 'Delta Scuti pulsator', 'Ce*': 'Cepheid variable', 'cC*': 'Cepheid variable', 'V*': 'Variable star', 'BY*': 'Spotted (BY Dra) variable', 'RS*': 'RS CVn active binary', 'Ro*': 'Rotating variable', 'PM*': 'Fast-moving nearby star', 'WD*': 'White dwarf', 'LP*': 'Long-period variable', 'Mi*': 'Mira variable', 'RG*': 'Red giant', 'HB*': 'Horizontal-branch star', 's*r': 'Red supergiant', 's*b': 'Blue supergiant', 'Y*O': 'Young star', 'TT*': 'T Tauri star', 'Er*': 'Eruptive variable', 'Pl?': 'Planet candidate host', '*': 'Star', 'MS*': 'Main-sequence star', 'gD*': 'Gamma Doradus pulsator', 'El*': 'Ellipsoidal variable', 'Be*': 'Be star', 'BS*': 'Blue straggler', 'HS*': 'Hot subdwarf', 'C*': 'Carbon star', 'Em*': 'Emission-line star', 'Pe*': 'Peculiar star' };
function clearLC() {
  S.ctrl?.abort(); S.lc = S.A = S.sel = S.bls = S.fold = null; S.sources = [];
  refreshAll(); srcLine(); setInsp(false); $('#foldp').hidden = true;
  $('#srcsel').innerHTML = '<option>No light curve yet</option>'; $('#srcsel').disabled = true;
}
async function resolveStar(q) {
  const id = ++S.loadId, nice = q.replace(/\b\w/g, c => c.toUpperCase());
  S.target = { kind: 'star', name: nice, slug: slug(q), planets: [] }; S.noLC = false; renderDossier(S.target); clearLC(); sonify.stop();
  document.title = `${nice} · ExoHunter`;
  overlay(`<div class="spinner"></div><b>Looking up "${esc(q)}"</b><span>Asking the CDS Sesame / SIMBAD name resolver…</span>`);
  $('#tkind').innerHTML = '<i class="dot"></i><span>Resolving…</span>';
  let x;
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(SESAME + encodeURIComponent(q), { signal: ctl.signal }); clearTimeout(to);
    x = new DOMParser().parseFromString(await r.text(), 'text/xml');
  } catch (e) {
    if (id !== S.loadId) return;
    overlay(`<b>Couldn't look up "${esc(q)}"</b><span>The SIMBAD name service isn't reachable from here. All ${fmt(S.planets.length)} NASA-archive planets are still in the search list, and ${S.curves.size} featured stars have saved light curves that work without a connection.</span>`);
    $('#tkind').innerHTML = '<i class="dot"></i><span>Not found</span>'; S.noLC = true; setInsp(false); return;
  }
  if (id !== S.loadId) return;
  const g = tag => x.querySelector(tag)?.textContent?.trim();
  const aliases = [...x.querySelectorAll('alias')].map(a => a.textContent.trim().replace(/^(NAME|V\*|\*\*|\*)\s+/, ''));
  if (!g('jradeg')) {
    const dym = fuzzy(norm(q)).slice(0, 3);
    overlay(`<b>No star called "${esc(q)}"</b><span>SIMBAD doesn't recognise that name. Try another spelling, or a catalogue number like "HD 189733" or "TIC 25155310".</span>${dym.length ? `<div class="dym">${dym.map((it, i) => `<button class="btn${i ? '' : ' pri'}" type="button" data-go="${esc(it.type === 'fa' ? it.f.id : it.h.slug)}">Did you mean ${esc(it.label)}?</button>`).join('')}</div>` : ''}`);
    $('#lcov').querySelectorAll('[data-go]').forEach(b => { b.onclick = () => go(b.dataset.go); });
    $('#tkind').innerHTML = '<i class="dot"></i><span>Not found</span>'; S.noLC = true; setInsp(false); return;
  }
  const ids = new Set(aliases.map(norm)); ids.add(norm(g('oname')?.replace(/^(NAME|V\*|\*\*|\*)\s+/, '')));
  for (const h of S.hosts.values()) for (const p of h.planets) if (ids.has(norm(p.n))) { S.pend = p; location.replace('#' + h.slug); return; }
  if (/^Pl/.test(g('otype') || '')) { // a planet NASA doesn't list under this name: try its star
    const hostIds = new Set([...ids].map(i => i.replace(/[b-k]$/, '')));
    for (const h of S.hosts.values()) if (hostIds.has(norm(h.name)) || (h.hd && hostIds.has(norm(h.hd)))) { location.replace('#' + h.slug); return; }
  }
  for (const h of S.hosts.values()) if (ids.has(norm(h.name)) || (h.hd && ids.has(norm(h.hd))) || (h.hip && ids.has(norm(h.hip))) || (h.tic && ids.has('tic' + h.tic)) || (h.kic && ids.has('kic' + h.kic))) { location.replace('#' + h.slug); return; }
  for (const f of S.fa.values()) if (ids.has(norm(f.name)) || (f.star?.tic && ids.has('tic' + f.star.tic))) { location.replace('#' + f.id); return; }
  const num = pfx => { const a = aliases.find(a => a.startsWith(pfx + ' ')); return a ? +a.split(' ')[1] : null; };
  const plx = +g('plx v') || null, otype = g('otype');
  const tg = {
    kind: 'star', name: nice, slug: slug(q), tic: num('TIC'), kic: num('KIC'), ra: +g('jradeg'), dec: +g('jdedeg'),
    d: plx && plx > 0 ? 1000 / plx : null, spt: g('spType'), otype, otypeText: OTYPE[otype] || otype,
    aka: [g('oname')?.replace(/^\* /, ''), ...aliases.filter(a => /^(HD|HIP|HR|Gaia DR3) /.test(a))].filter(Boolean).slice(0, 4),
    hd: aliases.find(a => a.startsWith('HD ')), V: (() => { const m = [...x.querySelectorAll('mag')].find(m => m.getAttribute('band') === 'V'); return m ? +m.querySelector('v')?.textContent : null; })(),
    planets: [],
  };
  if (tg.spt) { const T = { O: 35000, B: 15000, A: 8500, F: 6500, G: 5700, K: 4500, M: 3300 }[tg.spt[0]]; if (T) tg.Ts = T; }
  if (id === S.loadId) S.loadId--; // let selectTarget take over this load
  selectTarget(tg);
}

function randomStar() {
  const pool = [...S.hosts.values()].filter(h => S.online === false ? S.curves.has(h.slug) : h.transits && (h.sectors || h.kic) && h.planets.some(p => p.tr && pDepth(p, h) > 0.003));
  const h = pool[Math.floor(Math.random() * pool.length)]; if (h) go(h.slug);
}

// ------------------------------------------------------------------ search box
{
  const q = $('#q'), ul = $('#sugg'); let items = [], act = -1;
  const tagOf = it => {
    if (it.type === 'fa') return '<span class="tag fa">false alarm</span>';
    const h = it.h; if (!h.hasLC && !S.curves.has(h.slug)) return '<span class="tag no">no light curve</span>';
    if (!h.transits) return '<span class="tag no">doesn’t transit</span>';
    return `<span class="tag">${h.kic ? 'Kepler' : h.sectors ? 'TESS' : 'K2'} light curve</span>`;
  };
  const sub = it => it.type === 'fa' ? esc(it.f.label) : it.type === 'planet' ? `planet of ${esc(it.h.name)}${it.p.y ? ' · found ' + it.p.y : ''} · ${esc(it.p.method)}` : `star · ${it.h.planets.length} planet${it.h.planets.length > 1 ? 's' : ''}${it.h.d ? ' · ' + fmt(it.h.d * 3.26156) + ' ly' : ''}`;
  function fit() { if (!ul.children.length || !window.visualViewport) return; const top = ul.getBoundingClientRect().top; ul.style.maxHeight = Math.max(150, visualViewport.height + visualViewport.offsetTop - top - 10) + 'px'; }
  function show() {
    const v = q.value.trim(); items = search(v); act = items.length ? 0 : -1;
    let html = items.map((it, i) => `<li role="option" id="sg${i}" aria-selected="${i === act}" data-i="${i}"><div><div class="t">${it.fuzzy ? 'Did you mean ' : ''}${esc(it.label)}${it.fuzzy ? '?' : ''}</div><div class="s">${sub(it)}</div></div>${tagOf(it)}</li>`).join('');
    if (v.length >= 2) html += `<li role="option" id="sg${items.length}" data-i="${items.length}" aria-selected="${!items.length}"><div><div class="t">Search all stars for "${esc(v)}"</div><div class="s">Look it up in SIMBAD and scan NASA's TESS & Kepler archives</div></div><span class="tag">any star</span></li>`;
    if (!items.length && v.length >= 2) act = 0;
    ul.innerHTML = v ? html : ''; q.setAttribute('aria-expanded', String(!!v));
    if (act >= 0 && v) q.setAttribute('aria-activedescendant', 'sg' + act); else q.removeAttribute('aria-activedescendant');
    fit();
  }
  const close = () => { ul.innerHTML = ''; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); };
  function choose(i) {
    const v = q.value.trim(), it = items[i]; close();
    if (it) {
      if (it.type === 'planet') { if (S.target === it.h && S.A) focusPlanet(it.p); else { S.pend = it.p; go(it.h.slug); } }
      else go(it.type === 'fa' ? it.f.id : it.h.slug);
    } else if (v) { if (!slug(v)) { toast(`Nothing matches “${v}”. Try a star or planet name, like Kepler-22 or TRAPPIST-1.`); return; } go(slug(v)); }
    q.value = ''; q.blur();
    $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    $('#tname').focus({ preventScroll: true });
  }
  q.addEventListener('input', show);
  q.addEventListener('focus', () => { if (q.value) show(); });
  q.addEventListener('keydown', ev => {
    const n = ul.children.length;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); if (!n) return; act = (act + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n; [...ul.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === act))); q.setAttribute('aria-activedescendant', 'sg' + act); ul.children[act]?.scrollIntoView({ block: 'nearest' }); }
    else if (ev.key === 'Enter') { ev.preventDefault(); if (q.value.trim()) choose(act < 0 ? items.length : act); }
    else if (ev.key === 'Escape') close();
  });
  ul.addEventListener('pointerdown', ev => { if (ev.pointerType === 'mouse') ev.preventDefault(); }); // keep focus in the box; touch must be free to scroll the list
  ul.addEventListener('click', ev => { const li = ev.target.closest('li'); if (li) choose(+li.dataset.i); });
  document.addEventListener('pointerdown', ev => { if (!ev.target.closest('.search')) close(); });
  window.visualViewport?.addEventListener('resize', fit);
}

// ------------------------------------------------------------------ quick picks + false-alarm gallery
function renderPicks() {
  const picks = [['hd-209458', 'first transit seen'], ['algol', 'false alarm'], ['trappist-1', '7 Earth-size worlds'], ['kepler-16', 'two suns'], ['polaris', 'any star: the North Star'], ['wasp-12', 'doomed giant'], ['kepler-22', 'habitable zone'], ['boyajians-star', 'mystery dips']];
  $('#picks').innerHTML = `<button type="button" class="pick playpick" data-play><span class="dot" style="--c:${C.hz}"></span>Play <small>planet or not?</small></button>` + picks.filter(([s]) => S.bySlug.has(s) || S.fa.has(s) || s === 'polaris').map(([s, d]) => {
    const t = S.bySlug.get(s) || S.fa.get(s), fa = S.fa.has(s);
    return `<button type="button" class="pick" data-s="${s}"><span class="dot" style="--c:${fa ? C.red : s === 'polaris' ? C.amb : C.cy}"></span>${esc(t ? t.name : 'Polaris')} <small>${d}</small></button>`;
  }).join('') + `<button type="button" class="pick" id="randbtn"><span class="dot" style="--c:${C.vio}"></span>Random star <small>surprise me</small></button>`;
}
$('#picks').addEventListener('click', ev => { const b = ev.target.closest('.pick'); if (!b || b.hasAttribute('data-play')) return; if (b.id === 'randbtn') randomStar(); else go(b.dataset.s); });
function renderGallery() {
  const fas = [...S.fa.values()];
  $('#gal').innerHTML = fas.map(f => `<button type="button" class="card" data-s="${f.id}"><span class="lab">${esc(f.label)}</span><h3>${esc(f.name)}</h3><p>${esc(f.blurb)}</p><canvas data-spark="${f.id}" aria-hidden="true"></canvas></button>`).join('');
  $('#gal').querySelectorAll('canvas').forEach(c => {
    const f = S.fa.get(c.dataset.spark), sp = f.spark || []; if (!sp.length) return;
    const { g, w, h } = canvas2d(c), lo = Math.min(...sp), hi = Math.max(...sp);
    g.strokeStyle = C.red; g.lineWidth = 1.6; g.shadowColor = C.red; g.shadowBlur = 8; g.beginPath();
    sp.forEach((v, i) => { const x = i / (sp.length - 1) * w, y = 4 + (1 - (v - lo) / (hi - lo || 1)) * (h - 8); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  });
}
$('#gal').addEventListener('click', ev => { const b = ev.target.closest('.card'); if (b) { go(b.dataset.s); $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }); } });

// ------------------------------------------------------------------ sky map
const sky2 = (() => {
  const c = $('#skymap'); let base = null, pts = [], mark = null, peek = null, filt = new Set(), visible = false, W = 0, H = 0;
  const touch = matchMedia('(hover: none)');
  const hammer = (ra, dec) => { let l = (ra > 180 ? ra - 360 : ra) * Math.PI / 180; l = -l; const b = dec * Math.PI / 180, z = Math.sqrt(1 + Math.cos(b) * Math.cos(l / 2)); return [2 * Math.SQRT2 * Math.cos(b) * Math.sin(l / 2) / z, Math.SQRT2 * Math.sin(b) / z]; };
  const gal2eq = (l, b) => { // galactic -> equatorial (J2000), degrees
    const r = Math.PI / 180, lr = l * r, br = b * r, ra0 = 192.85948 * r, de0 = 27.12825 * r, l0 = 122.93192 * r;
    const sd = Math.sin(br) * Math.sin(de0) + Math.cos(br) * Math.cos(de0) * Math.cos(l0 - lr);
    const de = Math.asin(sd), y = Math.cos(br) * Math.sin(l0 - lr), x = Math.sin(br) * Math.cos(de0) - Math.cos(br) * Math.sin(de0) * Math.cos(l0 - lr);
    return [((Math.atan2(y, x) + ra0) / r + 360) % 360, de / r];
  };
  const methodOf = h => { const m = h.planets[0].method; return MCOL[m] ? m : 'Other'; };
  function build() {
    const { g, w, h } = canvas2d(c); W = w; H = h;
    const sx = w / 5.9, sy = h / 2.95, P = (ra, dec) => { const [x, y] = hammer(ra, dec); return [w / 2 + x * sx, h / 2 - y * sy]; };
    g.strokeStyle = 'rgba(0,229,255,.28)'; g.lineWidth = 1.2; g.beginPath(); g.ellipse(w / 2, h / 2, 2 * Math.SQRT2 * sx, Math.SQRT2 * sy, 0, 0, 6.2832); g.stroke();
    g.fillStyle = 'rgba(0,30,60,.35)'; g.fill();
    g.strokeStyle = 'rgba(0,229,255,.07)'; g.lineWidth = 1;
    for (let dec = -60; dec <= 60; dec += 30) { g.beginPath(); for (let ra = 0; ra <= 360; ra += 4) { const [x, y] = P(ra === 360 ? 180.001 : (ra + 180.001) % 360, dec); ra ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
    for (let ra = 0; ra < 360; ra += 60) { g.beginPath(); for (let dec = -90; dec <= 90; dec += 3) { const [x, y] = P(ra + 0.001, dec); dec > -90 ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
    // Milky Way band
    g.save(); g.beginPath(); g.ellipse(w / 2, h / 2, 2 * Math.SQRT2 * sx, Math.SQRT2 * sy, 0, 0, 6.2832); g.clip();
    if ('filter' in g) g.filter = `blur(${Math.max(4, h / 40)}px)`;
    g.strokeStyle = 'rgba(180,147,255,.2)'; g.lineWidth = Math.max(12, h / 12); g.lineCap = 'round';
    let prev = null; g.beginPath();
    for (let l = 0; l <= 360; l += 2) { const [ra, dec] = gal2eq(l, 0), p = P(ra, dec); if (prev && Math.abs(p[0] - prev[0]) > w / 3) g.moveTo(...p); else if (prev) g.lineTo(...p); else g.moveTo(...p); prev = p; }
    g.stroke(); g.lineCap = 'butt'; if ('filter' in g) g.filter = 'none'; g.restore();
    pts = []; const ds = w < 600 ? 1.8 : 2.4;
    for (const h of S.hosts.values()) {
      if (h.ra == null) continue; const m = methodOf(h); if (filt.has(m)) continue;
      const [x, y] = P(h.ra, h.dec); pts.push({ x, y, h });
      g.fillStyle = MCOL[m] || C.mut; g.globalAlpha = m === 'Transit' ? 0.75 : 0.9; g.fillRect(x - ds / 2, y - ds / 2, ds, ds);
    }
    g.globalAlpha = 1; g.font = '600 15px "Barlow Condensed",Inter,system-ui,sans-serif'; g.fillStyle = 'rgba(234,246,255,.9)'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.strokeStyle = 'rgba(2,6,15,.85)'; g.lineWidth = 4; g.lineJoin = 'round';
    const lab = (txt, x, y) => { const tw = g.measureText(txt).width, xx = clamp(x, 4, w - tw - 4); g.strokeText(txt, xx, y); g.fillText(txt, xx, y); };
    const kf = P(290.67, 44.5); lab('Kepler field', kf[0] + 16, kf[1] - 10);
    const gc = P(266.4, -28.9); g.fillStyle = 'rgba(200,180,255,.9)'; lab('Milky Way centre', gc[0] + 12, gc[1] + 16);
    base = g.getImageData(0, 0, c.width, c.height);
    S.skyP = P;
  }
  function draw(t) {
    if (!visible || !base) return;
    const g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.putImageData(base, 0, 0);
    const dpr = c.width / W; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (mark && mark.ra != null && S.skyP) {
      const [x, y] = S.skyP(mark.ra, mark.dec), k = reduceMotion ? 0.5 : (t / 1400) % 1;
      g.strokeStyle = `rgba(255,255,255,${1 - k})`; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 6 + k * 18, 0, 6.2832); g.stroke();
      g.fillStyle = '#fff'; g.shadowColor = C.cy; g.shadowBlur = 14; g.beginPath(); g.arc(x, y, 4.5, 0, 6.2832); g.fill(); g.shadowBlur = 0;
      g.font = '700 17px "Barlow Condensed",Inter,system-ui,sans-serif'; g.textAlign = x > W * 0.7 ? 'right' : 'left'; g.textBaseline = 'middle'; g.fillStyle = C.ink;
      g.strokeStyle = 'rgba(2,6,15,.85)'; g.lineWidth = 4; g.lineJoin = 'round'; g.strokeText(mark.name, x + (x > W * 0.7 ? -14 : 14), y - 14); g.fillText(mark.name, x + (x > W * 0.7 ? -14 : 14), y - 14);
    }
    if (peek && S.skyP) { const [x, y] = S.skyP(peek.ra, peek.dec); g.strokeStyle = C.amb; g.lineWidth = 2; g.setLineDash([3, 3]); g.beginPath(); g.arc(x, y, 9, 0, 6.2832); g.stroke(); g.setLineDash([]); }
  }
  function keys() {
    const cnt = {}; for (const h of S.hosts.values()) { const m = methodOf(h); cnt[m] = (cnt[m] || 0) + 1; }
    $('#mkeys').innerHTML = ['Transit', 'Radial Velocity', 'Microlensing', 'Imaging', 'Other'].map(m => `<button type="button" class="mk" data-m="${m}" aria-pressed="${!filt.has(m)}"><i class="dot" style="--c:${MCOL[m] || C.mut}"></i>${m} <b class="num">${fmt(cnt[m] || 0)}</b></button>`).join('');
  }
  $('#mkeys').addEventListener('click', ev => { const b = ev.target.closest('.mk'); if (!b) return; const m = b.dataset.m; filt.has(m) ? filt.delete(m) : filt.add(m); keys(); build(); draw(performance.now()); });
  c.addEventListener('click', ev => {
    const r = c.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 18 ** 2; for (const p of pts) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = p; } }
    if (!best) return;
    if (touch.matches && peek !== best.h) { // first tap on a phone: preview, second tap or the button opens it
      peek = best.h; const h = best.h;
      $('#skyhint').innerHTML = `${esc(h.name)} · ${h.planets.length} planet${h.planets.length > 1 ? 's' : ''} <button class="btn sm" type="button" id="skyopen">Open →</button>`;
      $('#skyopen').onclick = () => { peek = null; go(h.slug); $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }); };
      return;
    }
    peek = null; go(best.h.slug); $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
  });
  c.addEventListener('pointermove', ev => {
    const r = c.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 14 ** 2; for (const p of pts) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = p; } }
    if (touch.matches) return;
    $('#skyhint').textContent = best ? `${best.h.name} · ${best.h.planets.length} planet${best.h.planets.length > 1 ? 's' : ''}${best.h.d ? ' · ' + fmt(best.h.d * 3.26156) + ' ly' : ''}` : 'Each dot is a star with planets';
  });
  new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(c);
  watchCanvas(c, () => { if (S.hosts.size) { build(); draw(performance.now()); } });
  anims.add(draw);
  return { init() { keys(); build(); }, mark(t) { mark = t; } };
})();

// ------------------------------------------------------------------ discovery timeline
const timeline = (() => {
  const c = $('#tl'), order = ['Transit', 'Radial Velocity', 'Microlensing', 'Imaging', 'Other']; let years = [], bars = [];
  function data() {
    const by = {}; for (const p of S.planets) { if (!p.y) continue; const m = MCOL[p.method] ? p.method : 'Other'; (by[p.y] ||= {})[m] = (by[p.y][m] || 0) + 1; }
    const y0 = Math.min(...Object.keys(by).map(Number)), y1 = Math.max(...Object.keys(by).map(Number));
    years = []; for (let y = y0; y <= y1; y++) years.push({ y, m: by[y] || {}, n: Object.values(by[y] || {}).reduce((a, b) => a + b, 0) });
  }
  function draw() {
    if (!years.length) return;
    const { g, w, h } = canvas2d(c), L = 40, R = 6, T = 22, B = 26, pw = w - L - R, ph = h - T - B;
    const top0 = Math.max(...years.map(y => y.n)), bw = pw / years.length;
    const st = niceStep(top0, 4), mx = Math.ceil(top0 * 1.04 / st) * st; g.font = '12px Inter,system-ui,sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let v = 0; v <= mx; v += st) { const y = T + ph - v / mx * ph; g.strokeStyle = 'rgba(0,229,255,.07)'; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillStyle = C.mut; g.fillText(fmt(v), L - 6, y); }
    bars = [];
    years.forEach((yr, i) => {
      let y = T + ph; const x = L + i * bw;
      for (const m of order) { const v = yr.m[m] || 0; if (!v) continue; const hh = v / mx * ph; g.fillStyle = MCOL[m] || C.mut; g.globalAlpha = 0.9; g.fillRect(x + bw * 0.12, y - hh, Math.max(1, bw * 0.76), hh); y -= hh; }
      g.globalAlpha = 1; bars.push({ x0: x, x1: x + bw, yr });
      if (yr.y % 5 === 0) { g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(yr.y, x + bw / 2, h - B + 6); }
    });
    const top = years.reduce((a, b) => b.n > a.n ? b : a), i = years.indexOf(top), x = L + (i + 0.5) * bw;
    g.fillStyle = C.ink; g.font = '600 12.5px Inter,system-ui,sans-serif'; g.textAlign = x > w * 0.75 ? 'right' : 'center'; g.textBaseline = 'bottom';
    g.fillText(`${top.y}: ${fmt(top.n)} planets`, x, T - 4);
  }
  const read = ev => { const r = c.getBoundingClientRect(), x = ev.clientX - r.left; const b = bars.find(b => x >= b.x0 && x < b.x1); if (b) $('#tlread').textContent = `${b.yr.y}: ${fmt(b.yr.n)} planets` + (b.yr.m.Transit ? ` (${fmt(b.yr.m.Transit)} by transit)` : ''); };
  c.addEventListener('pointermove', read); c.addEventListener('click', read);
  watchCanvas(c, draw);
  function note() {
    const k = (y) => years.find(v => v.y === y)?.n || 0, el = $('#tlnote'); if (!el) return;
    el.textContent = k(2014) > 500 && k(2016) > 1000
      ? `The 2014 and 2016 spikes are Kepler's bulk releases, when statistics confirmed hundreds of its candidates at once (${fmt(k(2014))} and ${fmt(k(2016))} planets). Since 2018, NASA's TESS has taken over the hunt.`
      : 'Hover or tap a bar to see that year.';
  }
  return { init() { data(); draw(); note(); } };
})();

function renderNewest() {
  const list = S.planets.filter(p => p.rel).sort((a, b) => b.rel.localeCompare(a.rel) || a.n.localeCompare(b.n)).slice(0, 8);
  $('#newest').innerHTML = list.map(p => `<li><button type="button" data-s="${S.hosts.get(p.h).slug}"><span class="t">${esc(p.n)}</span><span class="d">${new Date(p.rel + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span><span class="s">${esc(p.method)}${p.facility ? ' · ' + esc(p.facility.replace(/ \(.*\)/, '')) : ''}${p.R ? ' · ' + sizeWord(p.R) : ''}</span></button></li>`).join('');
}
$('#newest').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { go(b.dataset.s); $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }); } });

// redraw charts when their boxes change size
watchCanvas(cv, drawLC); watchCanvas(sigC, drawLC); watchCanvas($('#fc'), drawFold);
watchCanvas($('#zc'), () => { if (S.sel) drawZoom(); });
watchCanvas($('#bc'), () => { if (S.bls) drawBLS(S.bls.periods, S.bls.sde_all, S.bls.periods.length, S.bls.periods.indexOf(S.bls.P)); else blsIdle(); });
{ // keep anchored scrolling clear of the sticky header, whatever its height
  const hd = document.querySelector('header'), fit = () => { const st = getComputedStyle(hd).position === 'sticky'; document.documentElement.style.scrollPaddingTop = (st ? hd.offsetHeight + 14 : 14) + 'px'; document.documentElement.style.setProperty('--hh', (st ? hd.offsetHeight : 0) + 'px'); };
  new ResizeObserver(fit).observe(hd); addEventListener('resize', fit);
}

{ // a shorter search prompt when the box is narrow
  const q = $('#q'), full = q.placeholder, fit = () => { q.placeholder = q.clientWidth < 560 ? 'Search any star or planet…' : full; };
  fit(); new ResizeObserver(fit).observe(q);
}
$('#sharebtn').onclick = async () => {
  const e = S.sel, tg = S.target; if (!e || !tg || !S.lc) return;
  const url = `${location.origin}${location.pathname}#${tg.kind === 'fa' ? tg.id : tg.slug}@${(e.tc + (S.lc.toff || 0)).toFixed(4)}`;
  try { await navigator.clipboard.writeText(url); toast('Link copied. It opens this star with this dip selected.'); }
  catch { prompt('Copy this link:', url); }
};
$('#evbtn').onclick = () => $('#insp').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
document.addEventListener('keydown', ev => { // "/" jumps to the search box, like most search-heavy sites
  if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.target.closest('input,select,textarea,[contenteditable]')) return;
  ev.preventDefault(); $('#q').focus(); $('#q').select();
});

// ------------------------------------------------------------------ game: "Planet or not?"
// Five real light curves with the star's name hidden. The player decides what made the dips, then sees the answer and the clue.
const game = (() => {
  const POOL = {
    planet: ['hd-209458', 'wasp-12', 'wasp-43', 'wasp-4', 'wasp-17', 'wasp-39', 'wasp-62', 'kelt-9', 'kelt-1', 'hat-p-7', 'hat-p-32', 'tres-3', 'qatar-1', 'xo-3', 'kepler-7', 'kepler-12', 'kepler-5', 'kepler-6', 'kepler-8', 'tres-2', 'kepler-41', 'kepler-76', 'wasp-80', 'gj-436'],
    eb: ['algol', 'kic-10544976', 'kic-5095269', 'kepler-34', 'kepler-35', 'kepler-47'],
    star: ['rr-lyrae', 'boyajians-star'],
  };
  const TRUTH = { planet: 'a planet passing in front of its star', eb: 'two stars eclipsing each other', star: 'the star itself' };
  const COL = { planet: C.cy, eb: C.red, star: C.amb }, ROUNDS = 5;
  const dlg = $('#game'), cv = $('#gc'), opts = [...dlg.querySelectorAll('.gopt')], rev = $('#greveal');
  const used = { planet: new Set(), eb: new Set(), star: new Set() }, cache = new Map();
  let G = null, R = null, anim = 0, opener = null;
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  function take(cat) {
    const pool = POOL[cat].filter(id => S.curves.has(id)); let left = pool.filter(id => !used[cat].has(id));
    if (!left.length) { used[cat].clear(); left = pool; }
    const id = left[Math.floor(Math.random() * left.length)]; used[cat].add(id); return id;
  }
  function prep(id, cat, c) {
    const lc = decodeSaved(c), tg = S.bySlug.get(id) || S.fa.get(id), ok = [];
    for (let i = 0; i < lc.t.length; i++) if (fin(lc.f[i])) ok.push(i);
    const med = median(ok.map(i => lc.f[i])), t = Float64Array.from(ok, i => lc.t[i] - lc.t[ok[0]]), v = Float64Array.from(ok, i => lc.f[i] / med - 1);
    const sv = Float64Array.from(v).sort(), n = sv.length, lo = sv[Math.min(3, n - 1)], hi = sv[Math.max(0, n - 4)];
    let depth = NaN, marks = [];
    try { const A = analyze(lc, tg), fl = A.ev.filter(e => e.snr >= 7.15); if (fl.length) depth = Math.max(...fl.map(e => e.depth)); marks = fl.map(e => e.tc - lc.t[ok[0]]); } catch (e) { console.warn(e); }
    return { id, cat, tg, mission: lc.mission, t, v, lo, hi, marks, depth: fin(depth) ? depth : -lo, days: t[t.length - 1] };
  }
  const load = (id, cat) => { if (!cache.has(id)) cache.set(id, fetchJSON(`data/curves/${id}.json`).then(c => prep(id, cat, c))); return cache.get(id); };
  function draw() {
    const { g, w, h } = canvas2d(cv); if (!R) return;
    const m = { l: 62, r: 14, t: 16, b: 34 }, pw = w - m.l - m.r, ph = h - m.t - m.b, span = R.days || 1;
    let y0 = Math.min(R.lo, 0), y1 = Math.max(R.hi, 0); const pad = (y1 - y0) * 0.08 || 0.001; y0 -= pad; y1 += pad;
    const X = d => m.l + d / span * pw, Y = v => m.t + (1 - (v - y0) / (y1 - y0)) * ph, k = R.k ?? 1, xr = m.l + pw * k;
    g.font = '12.5px Inter,system-ui,sans-serif'; g.textBaseline = 'middle';
    const ys = niceStep(y1 - y0, 5);
    for (let j = Math.ceil(y0 / ys); j * ys <= y1; j++) {
      const y = Y(j * ys); g.strokeStyle = j === 0 ? 'rgba(0,229,255,.22)' : 'rgba(0,229,255,.07)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(m.l, Math.round(y) + 0.5); g.lineTo(w - m.r, Math.round(y) + 0.5); g.stroke();
      g.fillStyle = C.mut; g.textAlign = 'right'; g.fillText(fmtPct(j * ys, 3, ys), m.l - 8, y);
    }
    const xs = niceStep(span, Math.max(3, Math.floor(pw / 90))); g.textAlign = 'center'; g.textBaseline = 'top';
    for (let d = 0; d <= span; d += xs) { g.fillStyle = C.mut; g.fillText(sig(d, 4), X(d), h - m.b + 8); }
    g.textAlign = 'right'; g.fillText('days →', w - m.r, h - m.b + 22);
    const col = R.done ? COL[R.cat] : C.cy;
    g.save(); g.beginPath(); g.rect(m.l, m.t - 4, Math.max(0, xr - m.l), ph + 8); g.clip();
    g.fillStyle = col + '55'; const step = Math.max(1, Math.floor(R.t.length / 9000));
    for (let i = 0; i < R.t.length; i += step) g.fillRect(X(R.t[i]) - 0.8, Y(R.v[i]) - 0.8, 1.6, 1.6);
    const NB = Math.max(50, Math.floor(pw)), sum = new Float64Array(NB), cnt = new Uint16Array(NB);
    for (let i = 0; i < R.t.length; i++) { const j = Math.min(NB - 1, Math.floor(R.t[i] / span * NB)); sum[j] += R.v[i]; cnt[j]++; }
    g.strokeStyle = col; g.lineWidth = 1.6; g.shadowColor = col; g.shadowBlur = 8; g.beginPath(); let pen = false;
    for (let j = 0; j < NB; j++) { if (!cnt[j]) { pen = false; continue; } const x = m.l + (j + 0.5) / NB * pw, y = Y(sum[j] / cnt[j]); if (pen) g.lineTo(x, y); else g.moveTo(x, y); pen = true; }
    g.stroke(); g.shadowBlur = 0; g.restore();
    if (R.done && R.marks.length < 60) { // after the answer: mark the dips the pipeline flagged
      g.fillStyle = col; for (const d of R.marks) { const x = X(d), y = h - m.b - 3; g.beginPath(); g.moveTo(x, y - 8); g.lineTo(x - 5, y); g.lineTo(x + 5, y); g.closePath(); g.fill(); }
    }
    if (k < 1) scanLine(g, xr, m.t - 4, h - m.b + 4);
  }
  watchCanvas(cv, draw);
  function sweep() {
    cancelAnimationFrame(anim); if (reduceMotion) { R.k = 1; draw(); return; }
    const t0 = performance.now(), d = 1000, r = R;
    const step = t => { if (r !== R) return; const k = Math.min(1, (t - t0) / d); R.k = 1 - (1 - k) ** 2.2; draw(); if (k < 1) anim = requestAnimationFrame(step); };
    anim = requestAnimationFrame(step);
  }
  function pips() {
    $('#gpips').innerHTML = G.rounds.map((r, i) => `<i class="${r.ok === true ? 'ok' : r.ok === false ? 'no' : i === G.i ? 'cur' : ''}"></i>`).join('');
    $('#gpips').setAttribute('aria-label', `Score: ${G.score} of ${ROUNDS}`);
  }
  function clue(R) {
    const tg = R.tg, d = sig(R.depth * 100, 2) + '%';
    if (R.cat === 'planet') {
      const p = tg.planets.filter(p => p.tr).sort((a, b) => pDepth(b, tg) - pDepth(a, tg))[0] || tg.planets[0];
      return `Shallow dips, about ${d} deep, flat-bottomed and evenly spaced${p?.P ? `, one every ${sig(p.P, 3)} days` : ''}: the signature of a planet. Even a giant planet blocks only a percent or two of a Sun-like star. This is <b>${esc(p.n)}</b>${p.R ? `, ${p.R >= 8 ? sig(p.R / 11.21, 2) + ' times as wide as Jupiter' : sig(p.R, 2) + ' times as wide as Earth'}` : ''}${p.y ? `, found in ${p.y}` : ''}.`;
    }
    if (R.cat === 'eb') {
      const p = tg.planets?.[0], more = tg.kind === 'fa' ? tg.blurb : `These are its two stars eclipsing each other. A planet circles both of them too, <b>${esc(p?.n || '')}</b>${p?.y ? ` (found in ${p.y})` : ''}, but its own transits are far shallower.`;
      return `Dips about ${d} deep. A planet, even a giant one, blocks only a percent or two of a Sun-like star: dimming this deep takes another star. ${more}`;
    }
    if (tg.fa === 'puls') return `The brightness swings by about ±${sig((R.hi - R.lo) / 2 * 100, 2)}% again and again, with no flat stretch between the dips. Nothing is passing in front: the star itself is swelling and shrinking. ${tg.blurb}`;
    return `Dimming of up to ${sig(-R.lo * 100, 2)}% that comes at odd times, in lumpy, uneven shapes. Planets and companion stars keep a perfect timetable; this doesn't. ${tg.blurb}`;
  }
  async function show(i) {
    G.i = i; const r = G.rounds[i]; R = null; pips(); cancelAnimationFrame(anim);
    $('#gpos').textContent = `Star ${i + 1} of ${ROUNDS}`;
    $('#gq').innerHTML = 'A real NASA light curve, star name hidden. <b>What made these dips?</b>';
    $('#gplay').hidden = false; $('#gend').hidden = true; rev.hidden = true; rev.innerHTML = '';
    opts.forEach(o => { o.disabled = true; o.classList.remove('right', 'wrong'); });
    $('#gload').hidden = false; $('#gcap').textContent = ''; draw();
    let data; try { data = await load(r.id, r.cat); } catch (e) { $('#gload').textContent = 'Couldn’t load this star. Skipping it…'; cache.delete(r.id); r.id = take(r.cat); return show(i); }
    if (!G || G.rounds[G.i] !== r) return;
    R = { ...data, k: 0, done: false }; $('#gload').hidden = true;
    $('#gcap').textContent = `${R.mission} · ${fmt(R.days)} days of brightness measurements`;
    opts.forEach(o => o.disabled = false); sweep();
    const ae = document.activeElement; if (dlg.open && (!dlg.contains(ae) || ae === $('#gclose'))) opts[0].focus({ preventScroll: true });
    const nx = G.rounds[i + 1]; if (nx) load(nx.id, nx.cat).catch(() => { });
  }
  function answer(a) {
    if (!R || R.done || !G) return; const r = G.rounds[G.i], ok = a === R.cat;
    R.done = true; r.ok = ok; if (ok) G.score++; pips(); draw();
    opts.forEach(o => { o.disabled = true; if (o.dataset.a === R.cat) o.classList.add('right'); else if (o.dataset.a === a) o.classList.add('wrong'); });
    const name = R.tg.name, truth = R.id === 'boyajians-star' ? 'irregular dimming, most likely dust around the star' : TRUTH[R.cat], last = G.i === ROUNDS - 1;
    rev.innerHTML = `<div class="gres ${ok ? 'ok' : 'no'}"><em>${ok ? 'Correct!' : 'Not quite.'}</em> It’s <b>${esc(name)}</b>: ${truth}.</div><p>${clue(R)}</p>` +
      `<div class="gbtns"><button class="btn pri" type="button" id="gnext">${last ? 'See your score' : 'Next star →'}</button><button class="btn" type="button" id="gopen">Open ${esc(name)} in ExoHunter</button></div>`;
    rev.hidden = false; $('#gnext').onclick = next; $('#gopen').onclick = () => openStar(R.id); $('#gnext').focus({ preventScroll: true });
    rev.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    announce(`${ok ? 'Correct' : 'Not quite'}. It's ${name}: ${truth}.`);
  }
  function next() { if (G.i < ROUNDS - 1) show(G.i + 1); else end(); }
  function end() {
    R = null; cancelAnimationFrame(anim); G.i = ROUNDS; pips(); $('#gplay').hidden = true; rev.hidden = true;
    const sc = G.score, msg = sc === 5 ? 'Perfect! You vet dips like NASA’s Kepler team.' : sc === 4 ? 'Sharp eyes: you’d make a fine planet hunter.' : sc === 3 ? 'Not bad! The biggest clue is the depth: a planet dims its star by only a percent or two.' : 'Tricky, right? Planets make shallow, evenly spaced dips. Deep dips take another star, and messy wobbles are the star itself.';
    $('#gpos').textContent = 'Final score';
    $('#gend').innerHTML = `<div class="gfinal"><b class="num">${sc}<small>/${ROUNDS}</small></b><p>${msg}</p></div><ol class="glist">${G.rounds.map(r => { const tg = S.bySlug.get(r.id) || S.fa.get(r.id); return `<li class="${r.ok ? 'ok' : 'no'}"><span class="gm" aria-label="${r.ok ? 'right' : 'wrong'}">${r.ok ? '✓' : '✗'}</span><b>${esc(tg?.name || r.id)}</b><span class="gt">${r.id === 'boyajians-star' ? 'dust or the star itself' : TRUTH[r.cat]}</span><button class="btn sm" type="button" data-open="${r.id}">Open</button></li>`; }).join('')}</ol><div class="gbtns"><button class="btn pri" type="button" id="gagain">Play again</button><button class="btn" type="button" id="gdone">Back to hunting</button></div>`;
    $('#gend').hidden = false; $('#gagain').onclick = () => { G = null; start(); }; $('#gdone').onclick = close;
    $('#gend').querySelectorAll('[data-open]').forEach(b => b.onclick = () => openStar(b.dataset.open));
    $('#gagain').focus(); announce(`Final score: ${sc} out of ${ROUNDS}. ${msg}`);
  }
  function start() { const cats = shuffle(['planet', 'planet', 'eb', 'star', Math.random() < 0.5 ? 'planet' : 'eb']); G = { rounds: cats.map(cat => ({ cat, id: take(cat) })), i: 0, score: 0 }; show(0); }
  function open() {
    if (!S.curves.size) { toast('The game needs the saved light curves, which haven’t loaded.'); return; }
    opener = document.activeElement; sonify.stop();
    if (!dlg.open) dlg.showModal();
    if (!G || G.i >= ROUNDS) start(); else if (R) { draw(); opts[0].focus(); }
  }
  function close() { if (dlg.open) dlg.close(); }
  function openStar(id) { G = null; close(); go(id); setTimeout(() => $('#tname').focus({ preventScroll: true }), 60); }
  dlg.addEventListener('close', () => {
    cancelAnimationFrame(anim);
    if (location.hash === '#play') history.replaceState(null, '', '#' + (S.target?.slug || 'hd-209458'));
    if (opener?.isConnected && G) opener.focus({ preventScroll: true });
  });
  dlg.addEventListener('click', ev => { if (ev.target === dlg) close(); }); // a click on the backdrop
  dlg.addEventListener('keydown', ev => { const i = '123'.indexOf(ev.key); if (i >= 0 && !ev.ctrlKey && !ev.metaKey && !ev.altKey && R && !R.done) { ev.preventDefault(); answer(opts[i].dataset.a); } });
  opts.forEach(o => o.onclick = () => answer(o.dataset.a));
  $('#gclose').onclick = close;
  document.addEventListener('click', ev => { if (ev.target.closest('[data-play]')) open(); });
  return { open };
})();

// ------------------------------------------------------------------ boot
window.ExoHunter = { get state() { return S; }, go, threshold, lab: { decodeSaved, analyze, vet } }; // for curious people with the browser console open
(async () => {
  try { S.seen = !!localStorage.getItem('exo.seen'); const v = sessionStorage.getItem('exo.sens'); if (v != null && isFinite(+v)) { S.sens = +v; sensEl.value = v; } } catch { }
  renderTally();
  const bar = $('#bootbar'), msg = $('#bootmsg');
  const ixP = fetchJSON('data/curves/index.json').catch(e => (console.warn('no saved curves', e), null));
  const first = dec(location.hash.slice(1)).toLowerCase() || 'hd-209458';
  if (['hd-209458', 'algol', 'trappist-1', 'kepler-16', 'wasp-12', 'kepler-22', 'boyajians-star'].includes(first)) S.prefetch = { id: first, p: fetchJSON(`data/curves/${first}.json`).catch(() => null) };
  let cat;
  try {
    cat = await fetchJSON('data/catalog.json', { onProgress: (got, tot) => { bar.style.width = (tot && got <= tot ? 100 * got / tot : Math.min(95, got / 2.2e4)).toFixed(0) + '%'; msg.textContent = `Downloading the NASA Exoplanet Archive catalog… ${MB(got)}`; } });
  } catch (e) {
    msg.innerHTML = `Couldn't load <b>data/catalog.json</b> (${esc(e.message)}). Serve this folder from a web server (GitHub Pages works) rather than opening the file directly.`;
    return;
  }
  bar.style.width = '100%'; msg.textContent = 'Reading the catalog…';
  await sleep(0);
  ingest(cat);
  const ix = await ixP;
  if (ix) for (const c of ix.curves) { S.curves.set(c.id, c); if (c.kind === 'fa') S.fa.set(c.id, { kind: 'fa', id: c.id, slug: c.id, name: c.name, label: c.label, fa: c.fa, blurb: c.blurb, aka: c.aka, star: c.star, spark: c.spark, tic: c.star?.tic, kic: c.star?.kic, ra: c.star?.ra, dec: c.star?.dec, d: c.star?.dist, V: c.star?.V, spt: c.star?.spt, planets: [] }); }
  { // false alarms that NASA lists as planet hosts (KIC 5095269 is Kepler-1660, with a planet that never transits)
    const byKic = new Map(), byTic = new Map(); for (const h of S.hosts.values()) { if (h.kic) byKic.set(h.kic, h); if (h.tic) byTic.set(h.tic, h); }
    for (const f of S.fa.values()) { const h = (f.kic && byKic.get(f.kic)) || (f.tic && byTic.get(f.tic)); if (h) { f.host = h; f.planets = h.planets; f.cb = h.cb; for (const k of ['Rs', 'Ms', 'Ts', 'Tm']) f[k] ??= h[k]; } }
  }
  buildIndex();
  const gen = new Date(cat.generated);
  $('#npl').textContent = fmt(S.planets.length); $('#nst').textContent = fmt(S.hosts.size);
  $('#catchip').title = `NASA Exoplanet Archive, synced ${gen.toUTCString().replace(' GMT', ' UTC')}`;
  $('#exph').textContent = `Every known exoplanet: ${fmt(S.planets.length)} and counting`;
  $('#expp').textContent = `From the NASA Exoplanet Archive, synced ${gen.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })} at ${gen.toISOString().slice(11, 16)} UTC. Tap the map to jump to the nearest planet host.`;
  $('#foot').textContent = `Catalog: ${fmt(S.planets.length)} confirmed planets around ${fmt(S.hosts.size)} stars; ${fmt(Object.keys(cat.tess.hosts).length)} hosts have TESS 2-minute light curves.`;
  renderPicks();
  checkLink();
  route(); // the chart has its own loading overlay, so the splash can go now
  bootDone();
  const idle = f => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 1500 }) : setTimeout(f, 200));
  idle(() => { renderGallery(); renderNewest(); idle(() => { sky2.init(); idle(() => timeline.init()); }); });
})();
}
