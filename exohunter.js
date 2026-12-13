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
const slug = s => String(s || '').toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fmt = (x, d = 0) => fin(x) ? x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—';
const sig = (x, n = 3) => fin(x) ? Number(x.toPrecision(n)).toLocaleString('en-US', { maximumFractionDigits: 12 }) : '—';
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
const SESAME = 'https://cds.unistra.fr/cgi-bin/nph-sesame/-oxpI/S?';
const RSUN_RE = 109.08, RSUN_RJ = 9.731, RSUN_AU = 0.00465047;

let toastT;
function toast(msg, ms = 4200) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

function canvas2d(c) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = c.clientWidth || 300, h = c.clientHeight || 150;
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
  const c = $('#sky'), g = c.getContext('2d'); let stars = [], w = 0, h = 0;
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2); w = innerWidth; h = innerHeight;
    c.width = w * dpr; c.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: Math.round(w * h / 4200) }, () => ({ x: Math.random() * w, y: Math.random() * h, r: Math.random() ** 3 * 1.7 + 0.25, a: Math.random() * 0.7 + 0.2, p: Math.random() * 6.28, s: Math.random() * 0.7 + 0.2, c: Math.random() < 0.16 ? (Math.random() < 0.5 ? '190,225,255' : '255,222,190') : '255,255,255' }));
    draw(performance.now());
  }
  function draw(t) {
    g.clearRect(0, 0, w, h);
    for (const s of stars) {
      const a = s.a * (reduceMotion ? 1 : 0.62 + 0.38 * Math.sin(t * 0.0011 * s.s + s.p));
      const y = reduceMotion ? s.y : (s.y + t * 0.0035 * s.s) % h;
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
setInterval(() => { const d = new Date(); $('#clock').textContent = 'UTC ' + d.toISOString().slice(11, 19); }, 1000);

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

function buildIndex() {
  const ix = [];
  const add = (key, item) => { const k = norm(key); if (k) ix.push({ k, item }); };
  for (const h of S.hosts.values()) {
    const item = { type: 'host', h, label: h.name };
    add(h.name, item); if (h.hd) add(h.hd, item); if (h.hip) add(h.hip, item);
    if (h.tic) add('TIC ' + h.tic, item); if (h.kic) add('KIC ' + h.kic, item); if (h.epic) add('EPIC ' + h.epic, item);
    if (h.koi) add(h.koi, item);
    for (const p of h.planets) add(p.n, { type: 'planet', h, p, label: p.n });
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
  return [...seen.values()].sort((a, b) => b.s - a.s || a.item.label.localeCompare(b.item.label)).slice(0, 9).map(x => x.item);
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
async function s3list(prefix, signal) {
  const r = await fetch(`${S3}/?list-type=2&prefix=${encodeURIComponent(prefix)}`, { signal });
  if (!r.ok) throw new Error('S3 ' + r.status);
  const x = await r.text();
  return [...x.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]);
}
function nTransits(p, a, b) {
  if (!p.tr || !p.P || !p.T0 || a == null) return 0;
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
  if (src.mission === 'Kepler') s *= 3;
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
    const T0 = p.T0 - lc.toff, times = [];
    for (let k = Math.ceil((a - T0) / p.P); k <= Math.floor((b - T0) / p.P); k++) {
      const tc = T0 + k * p.P, unc = Math.sqrt((p.T0e || 0) ** 2 + ((p.Pe || 0) * Math.abs(k)) ** 2);
      times.push({ tc, unc, n: k, cov: hasData(lc.t, tc, Math.max(0.02, (p.D || 2) / 48)) });
    }
    out.push({ p, P: p.P, T0, D: p.D || null, dep: pDepth(p, tg), col: p.col, times });
  }
  return out;
}
// Published timetables drift: a tiny error in the period adds up over thousands of orbits.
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
  const sim = A.ev.filter(o => o !== e && o.snr >= 5 && Math.abs(Math.log(o.depth / e.depth)) < Math.log(2.3) && Math.abs(Math.log(o.dur / e.dur)) < Math.log(2.3));
  if (!sim.length) return null;
  const pool = [e, ...sim]; let best = null;
  const t0 = A.t[0], t1 = A.t[A.n - 1];
  for (const o of sim) for (let k = 1; k <= 6; k++) {
    const P = Math.abs(o.tc - e.tc) / k; if (P < 0.2) continue;
    const tol = Math.max(e.dur / 2, A.cad * 1.5, 0.03);
    const mem = pool.filter(x => { const ph = (x.tc - e.tc) / P; return Math.abs(ph - Math.round(ph)) * P < tol; });
    let missed = 0;
    for (let j = Math.ceil((t0 - e.tc) / P); j <= Math.floor((t1 - e.tc) / P); j++) {
      const tc = e.tc + j * P;
      if (hasData(A.t, tc, e.dur / 3 + A.cad) && !mem.some(x => Math.abs(x.tc - tc) < tol)) missed++;
    }
    const sc = mem.length - 0.8 * missed;
    if (mem.length >= 2 && (!best || sc > best.sc + 1e-9)) best = { P, mem, missed, sc };
  }
  return best && best.sc >= 1.2 ? best : null;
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
  return re < 0.8 ? 'smaller than Earth' : re < 1.25 ? 'Earth-size' : re < 2 ? 'a super-Earth' : re < 4 ? 'a mini-Neptune' : re < 6.5 ? 'Neptune-size' : re < 10 ? 'Saturn-size' : re < 16 ? 'Jupiter-size' : re < 25 ? 'a puffed-up giant planet' : 'bigger than any known planet';
}
function sizeText(re) { return re < 15 ? `${sig(re, 2)} × Earth` : `${sig(re / 11.21, 2)} × Jupiter`; }

function vet(e, A, tg, lc, full) {
  const thr = threshold();
  const yes = [], no = [], warn = [];
  const depth = e.depthFit || e.depth, durH = e.dur * 24;
  const Rs = tg.Rs || tg.star?.Rs || null;
  const rc = (Rs || 1) * Math.sqrt(Math.max(depth, 1e-7));
  const re = rc * RSUN_RE, rj = rc * RSUN_RJ;
  const out = { depth, durH, re, rj, Rs, tests: {} };
  // 1. NASA's predicted transit times
  let match = null;
  for (const k of A.known) for (const x of k.times) {
    const tol = Math.max(0.6 * (k.D ? k.D / 24 : e.dur), 3 * x.unc, 1.5 * A.cad, 0.035);
    const d = Math.abs(e.tc - x.tc);
    if (d < tol && (!match || d / tol < match.q)) match = { k, x, d, q: d / tol };
  }
  if (match) {
    const mins = Math.round(match.d * 1440);
    yes.push(match.k.shift ? `A transit of <b>${esc(match.k.p.n)}</b> is due here once NASA's timetable is corrected for drift: in this data its transits come ${shiftTxt(match.k)} than predicted.`
      : `NASA's ephemeris predicts a transit of <b>${esc(match.k.p.n)}</b> right here${mins > 3 ? ` (we see it ${mins} min ${e.tc > match.x.tc ? 'late' : 'early'}, within the uncertainty)` : ' (to within minutes)'}.`);
  }
  // 2. single-measurement blips
  if (e.m === 1 && !match) no.push(`It lasts a single measurement (${Math.round(A.cad * 1440)} min). A planet takes at least half an hour to cross its star; one-point drops are cosmic rays or glitches.`);
  // 3. signal strength
  if (e.snr >= 10) yes.push(`Strong signal: <b>${sig(e.snr, 3)}σ</b> deeper than the noise.`);
  else if (e.snr >= 7.1) yes.push(`Clear signal: <b>${sig(e.snr, 2)}σ</b> (NASA's Kepler pipeline used 7.1σ as its cutoff).`);
  else if (e.snr >= 5) warn.push(`Weak: only ${sig(e.snr, 2)}σ. Noise produces dips like this now and then.`);
  else no.push(`Very weak: ${sig(e.snr, 2)}σ. Random noise makes dips this deep all the time.`);
  // 4. size of whatever blocks the light
  const assume = Rs ? '' : ' (assuming a Sun-size star)';
  if (depth > 0.25 || rj > 3) no.push(`It blocks ${sig(depth * 100, 2)}% of the light, so the blocker would be about <b>${sig(rc / (Rs || 1), 2)}× the star's own width</b>${assume}. ${tg.fa === 'odd' ? 'Far too big for any planet: more like a vast cloud of dust.' : "That's a star, not a planet."}`);
  else if (rj > 2.0) warn.push(`The blocker would be ${sizeText(re)}${assume}, bigger than any known planet. Could be a small star or brown dwarf.`);
  else if (e.snr >= 5) yes.push(`Blocker size: <b>${sizeText(re)}</b>${assume}, ${sizeWord(re)}. That fits a planet.`);
  // 5. shape
  if (e.trap && e.snr >= 12) {
    if (e.trap.fin >= 0.4 && depth > 0.01) warn.push(`V-shaped dip with no flat bottom. Two stars grazing each other often look like this.`);
    else if (e.trap.fin <= 0.2) yes.push(`Flat-bottomed "U" shape: something fully in front of the star, as a planet should be.`);
  }
  // 6. repeats, odd/even, secondary eclipse, duration
  let fam = full ? family(e, A) : null;
  const P = match ? match.k.P : fam?.P;
  if (fam && !match) yes.push(`Repeats: <b>${fam.mem.length} matching dips every ${sig(fam.P, 3)} days</b>${fam.missed ? `, though ${fam.missed} expected repeat${fam.missed > 1 ? 's are' : ' is'} missing` : ''}. Repeating on a clock is how orbits look.`);
  else if (!match && full && e.snr >= 5 && A.t[A.n - 1] - A.t[0] > 3) warn.push(`Seen only once in this data. Planet hunters want at least two (Kepler wanted three) identical dips.`);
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
  if (full && P && e.snr >= 7) {
    const sec = secondary(e, A, P); out.tests.sec = sec;
    if (sec && sec.snr > 5 && (sec.depth > 0.1 * depth || sec.depth > 0.003)) no.push(`A second, shallower dip shows up halfway between (${sig(sec.depth * 100, 2)}% deep). The companion gives off its own light, so it's a star: an eclipsing binary.`);
    else if (sec && sec.snr > 5) yes.push(`A tiny dip at half-orbit (${Math.round(sec.depth * 1e6)} ppm): possibly the planet's own glow vanishing behind the star, as seen for ultra-hot Jupiters.`);
    else if (sec && depth > 0.003) yes.push(`No secondary eclipse halfway around the orbit: the companion is dark, like a planet.`);
  }
  if (P && Rs && (tg.Ms || tg.star?.Ms)) {
    const Ms = tg.Ms || tg.star.Ms, a = Math.cbrt(Ms * (P / 365.25) ** 2);
    const tmax = P * 24 / Math.PI * Math.asin(Math.min(1, Rs * RSUN_AU * (1 + Math.sqrt(depth)) / a));
    out.tests.tmax = tmax;
    if (e.snr >= 7 && durH > 1.8 * tmax && durH > 1.5) warn.push(`Lasts ${sig(durH, 2)} h, but an object circling this star every ${sig(P, 3)} days should cross in at most ${sig(tmax, 2)} h. Something doesn't add up (maybe light from another star).`);
    else if (e.snr >= 7 && durH <= 1.25 * tmax) yes.push(`Its ${sig(durH, 2)}-hour length fits an orbit of ${sig(P, 3)} days around this star.`);
  }
  // 7. centroid motion
  if (full && e.snr >= 8) {
    const cs = centroidShift(e, A, lc); out.tests.cen = cs;
    if (cs && cs.sigma > 6 && cs.shift > 0.003 && !match) warn.push(`The star's image shifts ${Math.round(cs.shift * 1000)} millipixels during the dip (${sig(cs.sigma, 2)}σ). The dimming may be on a neighbouring star blended into the same pixels.`);
    else if (cs && cs.sigma < 3) yes.push(`The star's image doesn't shift during the dip, so the dimming is on this star.`);
  }
  // 8. gaps and stellar variability
  if (e.edge < 0.3 && !match) warn.push(`It sits right at the edge of a data gap, where the spacecraft's data often drifts. Treat it with suspicion.`);
  const variable = (A.posTail > 0.45 * depth && depth > 0.002 && A.posTail > 6 * A.s1) || (A.duty > 0.3 && e.snr < 30);
  if (variable && !match) no.push(`This star brightens about as much as it dims, and dips are everywhere. That's the star itself pulsing or spotted, not something passing in front.`);
  if (e.dur > 1.2 && !match) warn.push(`It lasts ${sig(e.dur, 2)} days. Only a very distant orbit would take this long to cross, and those transits are rare.`);
  if (tg.kind === 'fa') {
    const lab = { eb: 'an eclipsing binary star', puls: 'a pulsating variable star', spots: 'a spotted, rapidly rotating star', odd: 'an irregular variable' }[tg.fa] || 'a variable star';
    no.push(`Astronomers catalogue ${esc(tg.name)} as ${lab}${tg.star?.otype ? ` (SIMBAD type ${esc(tg.star.otype)})` : ''}.`);
  }
  // planets that circle two stars: the stars eclipse each other too, and the planet keeps a loose schedule
  let cbEcl = false, cbNear = null;
  if (tg.cb && !match && e.snr >= 5) {
    const pd = Math.max(0, ...A.known.map(k => k.dep || 0));
    const near = A.known.flatMap(k => k.times.map(x => ({ k, x }))).find(o => Math.abs(o.x.tc - e.tc) < 0.06 * o.k.P);
    if (fam || !pd || depth > 2.5 * pd || !near) { cbEcl = true; no.push(`${esc(tg.name)} is two stars circling each other, and from Earth they take turns eclipsing${fam ? `: matching dips every ${sig(fam.P, 3)} days` : ''}. The planet orbits both of them, so a dip NASA doesn't predict for the planet is the stars eclipsing.`); }
    else { cbNear = near; yes.push(`Close to where ${esc(near.k.p.n)} is expected. A planet circling two stars doesn't keep a strict schedule: its transits arrive hours or even days early or late.`); }
  }
  if (tg.kind === 'star' && tg.otypeText && /binary|variable|pulsat|eclips/i.test(tg.otypeText)) warn.push(`SIMBAD lists this star as ${esc(tg.otypeText.toLowerCase())}.`);

  // verdict
  let cls, title, color, blurb, why;
  const has = (list, re) => list.some(s => re.test(s));
  const eb = !cbEcl && (has(no, /eclipsing binary|two different stars|That's a star/) || (tg.kind === 'fa' && tg.fa === 'eb' && e.snr >= 5));
  let score = 50 + (e.snr >= 10 ? 15 : e.snr >= 7.1 ? 8 : e.snr >= 5 ? -10 : -32) + yes.length * 5 - no.length * 22 - warn.length * 10;
  if (match) {
    cls = 'k'; title = `Transit of ${match.k.p.n}`; color = C.cy; score = clamp(Math.max(score, 88) + 6, 0, 99);
    blurb = `This is a confirmed planet, ${esc(match.k.p.n)}, passing in front of its star exactly when NASA's catalog says it should.`;
  } else if (cbEcl) {
    cls = 'x'; why = 'eb'; title = 'Not a planet: the two stars eclipsing'; color = C.red; score = Math.min(score, 8);
    blurb = `${esc(tg.name)} is a pair of stars. This dip is one star passing in front of the other: the eclipses astronomers had to look past to find the planet.`;
  } else if (cbNear && e.snr >= 7) {
    cls = 'u'; title = `Possibly ${cbNear.k.p.n}, off schedule`; color = C.amb; score = clamp(score, 45, 80);
    blurb = 'Planets that orbit two stars drift from a fixed timetable, so this could be the known planet arriving early or late.';
  } else if (eb) {
    cls = 'x'; why = 'eb'; title = 'False alarm: eclipsing binary'; color = C.red; score = Math.min(score, 8);
    blurb = 'The evidence points to two stars eclipsing each other, not a planet.';
  } else if (variable || (tg.kind === 'fa' && ['puls', 'spots', 'odd'].includes(tg.fa))) {
    cls = 'x'; why = 'var'; color = C.red; score = Math.min(score, 12);
    title = tg.fa === 'odd' ? 'Not a planet: irregular dimming' : 'False alarm: the star itself';
    blurb = tg.fa === 'odd' ? 'These dips never repeat on a schedule and come in odd shapes. No orbiting planet can do that.' : 'The star is changing brightness on its own (pulsations or starspots), so this dip is part of the star’s own rhythm.';
  } else if (e.m === 1 || e.snr < 4.5) {
    cls = 'n'; why = 'noise'; title = e.m === 1 ? 'False alarm: a glitch' : 'Probably just noise'; color = C.mut; score = Math.min(score, 15);
    blurb = e.m === 1 ? 'A one-measurement drop: typically a cosmic-ray hit or an electronics glitch.' : 'This dip is too weak to stand out from the star’s normal flicker.';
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
  Object.assign(out, { cls, title, color, blurb, why, yes, no, warn, score: clamp(Math.round(score), 1, 99), match, fam, P });
  return out;
}

// ------------------------------------------------------------------ sensitivity
const threshold = () => 15 * (3 / 15) ** (S.sens / 100);
function flagged() { const thr = threshold(); return S.A ? S.A.ev.filter(e => e.snr >= thr) : []; }

// ------------------------------------------------------------------ main light-curve chart
const cv = $('#lc');
const M = { l: 66, r: 12, t: 26, b: 36 };
function yRange(A, x0, x1) {
  const [a, b] = idxRange(A.t, x0, x1); const vals = [];
  const step = Math.max(1, Math.floor((b - a) / 3000));
  for (let i = a; i < b; i += step) vals.push(S.flat ? A.r[i] : A.f[i] - 1);
  if (!vals.length) return [-0.01, 0.01];
  let lo = pct(vals, 0.4), hi = pct(vals, 99.6);
  const p50 = pct(vals, 50), p99 = pct(vals, 99); hi = Math.min(hi, p99 + 2 * (p99 - p50)); // flares go off the top
  for (const e of A.ev) if (e.snr >= Math.min(7, threshold()) && e.tc > x0 && e.tc < x1) lo = Math.min(lo, -(e.depthFit || e.depth) * 1.12 + (S.flat ? 0 : median(vals)));
  if (S.sel && S.sel.tc > x0 && S.sel.tc < x1) lo = Math.min(lo, -(S.sel.depthFit || S.sel.depth) * 1.15);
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
  for (let v = Math.ceil(y0 / ys) * ys; v <= y1; v += ys) {
    const y = Y(v); g.strokeStyle = Math.abs(v) < ys / 2 ? 'rgba(0,229,255,.22)' : 'rgba(0,229,255,.07)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(M.l, Math.round(y) + 0.5); g.lineTo(w - M.r, Math.round(y) + 0.5); g.stroke();
    g.fillStyle = C.mut; g.textAlign = 'right'; g.fillText((v > 0 ? '+' : v < 0 ? '−' : '') + sig(Math.abs(v * 100), 3) + '%', M.l - 8, y);
  }
  const tstart = A.t[0], xs = niceStep(x1 - x0, Math.max(3, Math.floor(pw / 95)));
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (let d = Math.ceil((x0 - tstart) / xs) * xs; tstart + d <= x1; d += xs) {
    const x = X(tstart + d); g.strokeStyle = 'rgba(0,229,255,.06)'; g.beginPath(); g.moveTo(Math.round(x) + 0.5, M.t); g.lineTo(Math.round(x) + 0.5, h - M.b); g.stroke();
    g.fillStyle = C.mut; g.fillText(sig(d, 4), x, h - M.b + 6);
  }
  g.fillStyle = C.mut; g.textAlign = 'right'; g.fillText('days', w - M.r, h - M.b + 20);
  g.save(); g.translate(11, M.t + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('brightness change', 0, 0); g.restore();
  g.save(); g.beginPath(); g.rect(M.l, M.t - 20, pw * rv, ph + 20); g.clip();
  // flagged dip bands
  const thr = threshold(), fl = A.ev.filter(e => e.snr >= thr || e === S.sel);
  S.bands = [];
  fl.forEach(e => {
    const col = e.v.color, half = Math.max(e.dur / 2, 3 * (x1 - x0) / pw);
    const xa = X(e.tc - half), xb = X(e.tc + half);
    if (xb < M.l - 20 || xa > w) return;
    const sel = e === S.sel;
    g.fillStyle = col + (sel ? '40' : '22'); g.fillRect(xa, M.t, Math.max(2, xb - xa), ph);
    if (sel) { g.strokeStyle = col; g.lineWidth = 1.5; g.shadowColor = col; g.shadowBlur = 12; g.strokeRect(xa, M.t, Math.max(2, xb - xa), ph); g.shadowBlur = 0; }
    S.bands.push({ e, xa, xb });
  });
  // data
  if (A === S.A && S.lc.raw && !S.flat && (x1 - x0) < 6) {
    const R = S.lc.raw; g.fillStyle = 'rgba(140,245,255,.16)';
    for (let i = lb(R.t, x0); i < R.t.length && R.t[i] <= x1; i++) g.fillRect(X(R.t[i]) - 0.75, Y(R.f[i] - 1) - 0.75, 1.5, 1.5);
  }
  const [a, b] = idxRange(A.t, x0, x1), dense = (b - a) / pw;
  const ps = dense > 3 ? 1.6 : dense > 1 ? 2.2 : 3;
  g.fillStyle = 'rgba(0,229,255,.88)';
  for (let i = a; i < b; i++) { const v = S.flat ? A.r[i] : A.f[i] - 1; g.fillRect(X(A.t[i]) - ps / 2, Y(v) - ps / 2, ps, ps); }
  if (!S.flat) {
    g.strokeStyle = 'rgba(255,181,71,.85)'; g.lineWidth = 1.5; g.beginPath();
    for (let i = a; i < b; i++) { const x = X(A.t[i]), y = Y(A.trend[i] - 1); if (i === a || A.t[i] - A.t[i - 1] > 0.5) g.moveTo(x, y); else g.lineTo(x, y); }
    g.stroke();
  }
  // markers for flagged dips
  let num = 0;
  g.font = '600 11.5px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const e of fl) {
    num++; const x = X(e.tc); if (x < M.l - 10 || x > w) continue; e.num = num;
    const yy = M.t - 10;
    g.fillStyle = e.v.color; g.beginPath(); g.arc(x, yy, 8, 0, 6.2832); g.fill();
    g.fillStyle = '#02101c'; g.fillText(num > 99 ? '•' : num, x, yy + 0.5);
  }
  g.restore();
  // predicted transits from NASA's ephemerides
  g.font = '600 11px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'bottom';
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
  g.fillStyle = 'rgba(205,252,255,.95)'; g.shadowColor = C.cy; g.shadowBlur = 12; g.fill(area); g.restore();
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
  const cap = pw > 560 ? 'Dip strength: drag the line to set your threshold' : 'Dip strength: drag the line';
  g.font = '12px Inter,system-ui,sans-serif'; g.textAlign = 'right'; g.textBaseline = 'top';
  const tw = g.measureText(cap).width; g.fillStyle = 'rgba(2,10,22,.75)'; g.fillRect(w - M.r - tw - 12, 3, tw + 10, 18);
  g.fillStyle = C.dim; g.fillText(cap, w - M.r - 7, 6);
  hd.hidden = false; hd.style.top = yt + 'px'; $('#sighv').textContent = sig(thr, 2) + 'σ';
}
{
  const hd = $('#sigh'); let drag = false, pend = 0, raf = 0;
  const toSens = cy => { const r = sigC.getBoundingClientRect(), thr = clamp(sigScale(r.height, S.A).V(cy - r.top), 3, 15); return 100 * Math.log(thr / 15) / Math.log(3 / 15); };
  const apply = v => { pend = v; if (!raf) raf = requestAnimationFrame(() => { raf = 0; setSens(pend); }); };
  hd.addEventListener('pointerdown', ev => { if (!S.A) return; drag = true; hd.classList.add('drag'); try { hd.setPointerCapture(ev.pointerId); } catch { } ev.preventDefault(); });
  hd.addEventListener('pointermove', ev => { if (drag && S.A) apply(toSens(ev.clientY)); });
  const end = () => { drag = false; hd.classList.remove('drag'); };
  hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
  sigC.addEventListener('click', ev => { if (S.A) setSens(toSens(ev.clientY)); });
}
function setView(x0, x1) {
  const A = S.A; if (!A) return;
  const T0 = A.t[0] - 0.05, T1 = A.t[A.n - 1] + 0.05, minW = Math.max(0.15, A.cad * 12);
  let w = clamp(x1 - x0, minW, T1 - T0); let c = (x0 + x1) / 2;
  c = clamp(c, T0 + w / 2, T1 - w / 2);
  S.view = { x0: c - w / 2, x1: c + w / 2 }; drawLC();
}
const zoom = (k, cx) => { if (!S.view) return; const { x0, x1 } = S.view; cx = cx ?? (x0 + x1) / 2; setView(cx - (cx - x0) * k, cx + (x1 - cx) * k); };
const resetView = () => { if (S.A) setView(S.A.t[0] - 0.05, S.A.t[S.A.n - 1] + 0.05); };
$('#zin').onclick = () => zoom(0.5, S.sel?.tc); $('#zout').onclick = () => zoom(2); $('#zreset').onclick = resetView;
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
  countTo(tile('fl').querySelector('b'), fl.length); countTo(tile('k').querySelector('b'), k); countTo(tile('u').querySelector('b'), u); countTo(tile('x').querySelector('b'), x);
  const lab = (t, one, many, n) => { tile(t).querySelector('em').textContent = n === 1 ? one : many; };
  lab('fl', 'dip flagged', 'dips flagged', fl.length); lab('k', 'planet transit', 'planet transits', k); lab('u', 'unexplained', 'unexplained', u); lab('x', 'false alarm', 'false alarms', x);
  tile('fl').title = 'Dips deeper than your threshold'; tile('k').title = 'Dips that line up with a NASA-predicted transit of a known planet';
  tile('u').title = 'Dips with no known cause: candidates worth a closer look'; tile('x').title = 'Dips that fail the vetting checks: eclipsing stars, star variability, or noise';
  tile('k').classList.toggle('off', !A.known.length);
  if (!A.known.length) tile('k').querySelector('em').textContent = 'no known planets';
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
  const drift = best.shift ? ` Its transits also come ${shiftTxt(best)} than NASA's timetable predicts (small period errors add up over the years), so ExoHunter re-centred them.` : '';
  return `${caught ? 'The others are' : 'They are'} lost in the noise one at a time: each transit of ${esc(best.p.n)} stands only about ${sig(Math.max(x, 0.1), 2)}σ out in this data, ${x > 0.75 * thr ? 'just under' : 'well below'} your ${sig(thr, 2)}σ threshold. ${nb > 1 ? (st >= 6 ? `Stack ${nb === 2 ? 'both' : `all ${nb}`} in the fold panel below to add them up.` : `Even ${nb === 2 ? 'both' : `all ${nb}`} stacked add up to only about ${sig(st, 2)}σ: this telescope can barely see them.`) : 'Stacking many orbits is how planets this small are found.'}${drift}`;
}
function renderDipChips() {
  const fl = flagged(), box = $('#dips');
  if (!S.A) { box.innerHTML = ''; return; }
  if (!fl.length) {
    const tg = S.target, nm = esc(tg.name);
    const why = tg.kind === 'fa' ? ({ puls: `${nm}'s ups and downs are the star itself pulsing: smooth swells, not dips. Switch to <b>Raw</b> to see its rhythm, or drag the threshold line down to see what a careless dip-finder would flag.`, odd: `${nm} wasn't fading during this stretch. Pick another observation above.`, spots: `${nm}'s wiggles are starspots rotating into view, not dips.` }[tg.fa] || '')
      : S.A.known.some(k => k.times.some(z => z.cov)) ? '' : tg.kind === 'host' ? `No transit of ${nm}'s planet${(tg.planets || []).length > 1 ? 's' : ''} was due during this observation.` : `Nothing is passing in front of ${nm} that we can see: a star without dips is the usual answer.`;
    box.innerHTML = `<span class="hint" style="padding:8px 2px">No dips pass ${sig(threshold(), 2)}σ. ${why || 'Drag the threshold line in the dip-strength strip down to flag fainter dips.'}</span>`; return;
  }
  box.innerHTML = fl.slice(0, 150).map((e, i) => `<button type="button" class="dip v-${e.v.cls}" data-i="${S.A.ev.indexOf(e)}" aria-pressed="${e === S.sel}"><b><i class="dot" style="--c:${e.v.color}"></i>Dip ${i + 1}</b><span>${sig(e.depth * 100, 2)}% · ${sig(e.dur * 24, 2)} h · ${sig(e.snr, 2)}σ${e.v.cls === 'k' ? ' · ' + esc(e.v.match.k.p.letter) : ''}</span></button>`).join('') + (fl.length > 150 ? `<span class="hint" style="padding:8px">+${fl.length - 150} more</span>` : '');
}
$('#dips').addEventListener('click', ev => { const b = ev.target.closest('.dip'); if (b) selectDip(S.A.ev[+b.dataset.i], true); });
function renderLegend() {
  const A = S.A; if (!A) { $('#legend').innerHTML = ''; return; }
  $('#legend').innerHTML = `<span><i class="dot" style="--c:${C.cy}"></i>transit of a known planet</span><span><i class="dot" style="--c:${C.amb}"></i>unexplained dip</span><span><i class="dot" style="--c:${C.red}"></i>false alarm</span>` +
    A.known.map(k => `<span><svg width="12" height="10" aria-hidden="true"><path d="M6 0 0 10h12z" fill="${k.col}"/></svg>${esc(k.p.letter)}: NASA-predicted transit</span>`).join('') +
    (S.flat ? '' : `<span><svg width="18" height="4" aria-hidden="true"><path d="M0 2h18" stroke="${C.amb}" stroke-width="2"/></svg>slow trend removed by flattening</span>`);
}
function refreshAll() { renderTally(); renderDipChips(); renderLegend(); drawLC(); if (!S.sel) setInsp(false); }
// the verdict card in the rail and the evidence panel open and close together
function setInsp(on) {
  $('#insp').hidden = !on; $('#vpanel').classList.toggle('empty', !on); if (!on) $('#inh').textContent = 'Verdict';
  if (!on) $('#vemptytxt').innerHTML = !S.A ? (S.noLC ? 'No light curve to analyse for this star.' : 'Waiting for a light curve…')
    : flagged().length ? 'Click a flagged dip in the chart, or one of the dip buttons under it, to get a verdict.'
    : `No dips reach your ${sig(threshold(), 2)}σ threshold. Drag the line in the dip-strength strip down, or slide the threshold toward <b>Sensitive</b>.`;
}
const sensEl = $('#sens');
sensEl.addEventListener('input', () => {
  S.sens = +sensEl.value; try { localStorage.setItem('exo.sens', S.sens); } catch { }
  if (S.A) for (const e of S.A.ev) if (e.snr >= 4) e.v = vet(e, S.A, S.target, S.lc, e.v && e.snr >= 5);
  refreshAll(); if (S.sel) renderInspector();
});
function setSens(v) { // used by the draggable threshold line
  v = clamp(Math.round(v), 0, 100); if (v === S.sens) return;
  sensEl.value = v; sensEl.dispatchEvent(new Event('input'));
}
$('#vflat').onclick = () => { S.flat = true; $('#vflat').setAttribute('aria-pressed', 'true'); $('#vraw').setAttribute('aria-pressed', 'false'); refreshAll(); };
$('#vraw').onclick = () => { S.flat = false; $('#vflat').setAttribute('aria-pressed', 'false'); $('#vraw').setAttribute('aria-pressed', 'true'); refreshAll(); };

function overlay(html) { const o = $('#lcov'); if (html == null) { o.hidden = true; o.innerHTML = ''; } else { o.hidden = false; o.innerHTML = html; } }
function srcLine() {
  const lc = S.lc; if (!lc) { $('#srcline').innerHTML = ''; return; }
  const a = jdDate(lc.t[0] + lc.toff), b = jdDate(lc.t[lc.t.length - 1] + lc.toff);
  const cadTxt = lc.rawCad < 0.0005 ? '20-second' : lc.rawCad < 0.005 ? '2-minute' : '30-minute';
  const badge = lc.live ? `<span class="badge live"><i class="dot"></i>LIVE from NASA MAST</span>` : `<span class="badge cache" title="A saved copy of the official NASA file">Saved NASA copy</span>`;
  $('#srcline').innerHTML = `${badge}<span>${esc(lc.mission)} ${esc(lc.seg)} · ${a} – ${b} · ${fmt(lc.nRaw)} ${cadTxt} measurements${lc.live && lc.bytes ? ` · ${MB(lc.bytes)} FITS` : ''}</span>`;
}
function setLC(lc, keep) {
  const prevSel = keep && S.sel ? S.sel.tc : null, prevView = keep ? S.view : null;
  S.lc = lc; S.A = analyze(lc, S.target); S.sel = null; S.bls = null; S.fold = null;
  srcLine(); overlay(null); if (!keep) scanIn();
  if (prevView && prevView.x1 > lc.t[0] && prevView.x0 < lc.t[lc.t.length - 1]) setView(prevView.x0, prevView.x1); else resetView();
  refreshAll(); renderFold(); $('#foldp').hidden = false;
  if (prevSel != null) { const e = S.A.ev.filter(e => Math.abs(e.tc - prevSel) < Math.max(e.dur, 0.05)).sort((a, b) => b.snr - a.snr)[0]; if (e) selectDip(e); }
  else autoSelect();
  updateSrcSelect();
}
function autoSelect() { // open the strongest flagged dip so the inspector is never empty
  const fl = flagged(); if (!fl.length) { setInsp(false); return; }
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
    return `<option value="${i}"${s.url === cur ? ' selected' : ''}>${esc(s.mission)} ${esc(s.seg)}${when}${nt ? ` · ${nt} predicted transit${nt > 1 ? 's' : ''}` : ''}</option>`;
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
  try {
    const to = setTimeout(() => ctl.abort(), 60000);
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
    return true;
  } catch (e) {
    if (id !== S.loadId) return false;
    if (!quiet) {
      if (S.lc) { overlay(null); toast(`Couldn't stream ${src.seg} from NASA MAST (${e.name === 'AbortError' ? 'timed out' : e.message}). Showing the saved copy.`); updateSrcSelect(); }
      else { S.noLC = true; setInsp(false); overlay(`<b>Couldn't reach NASA MAST</b><span>${esc(e.name === 'AbortError' ? 'The download timed out.' : e.message)}. Check the connection and pick the observation again. The ${S.curves.size} featured stars have saved copies that work without a connection.</span><button class="btn" type="button" id="randbtn3">Show a star with a saved copy</button>`); $('#randbtn3').onclick = () => { const l = [...S.curves.keys()]; go(l[Math.floor(Math.random() * l.length)]); }; }
    }
    return false;
  }
}

// ------------------------------------------------------------------ dip inspector
function selectDip(e, scroll, silent) {
  S.sel = e; if (!e.v || (!e.v.fam && e.snr >= 5)) e.v = vet(e, S.A, S.target, S.lc, true);
  if (S.view && (e.tc < S.view.x0 || e.tc > S.view.x1)) { const w = S.view.x1 - S.view.x0; setView(e.tc - w / 2, e.tc + w / 2); }
  refreshAll(); renderInspector(); setInsp(true);
  const vp = $('#vpanel'), r = vp.getBoundingClientRect();
  if (scroll && !silent && (r.top < 70 || r.bottom > innerHeight)) vp.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
  const chip = document.querySelector('.dip[aria-pressed=true]'), box = $('#dips');
  if (chip) { const l = chip.offsetLeft - box.offsetLeft; if (l < box.scrollLeft || l + chip.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollTo({ left: l - 12, behavior: reduceMotion ? 'auto' : 'smooth' }); }
}
function stepDip(d) {
  const fl = flagged(); if (!fl.length) return;
  const i = fl.indexOf(S.sel); selectDip(fl[(i + d + fl.length) % fl.length]);
}
$('#prevdip').onclick = () => stepDip(-1); $('#nextdip').onclick = () => stepDip(1);
document.addEventListener('keydown', ev => {
  if (ev.target.closest('input,select,textarea') || !S.sel) return;
  if (ev.key === 'ArrowRight' && ev.altKey === false && document.activeElement?.closest('#insp,#lcp')) { stepDip(1); ev.preventDefault(); }
  if (ev.key === 'ArrowLeft' && document.activeElement?.closest('#insp,#lcp')) { stepDip(-1); ev.preventDefault(); }
});
function renderInspector() {
  const e = S.sel, v = e?.v; if (!e) return;
  const fl = flagged(), n = fl.indexOf(e);
  $('#inh').textContent = n >= 0 ? `Dip ${n + 1} of ${fl.length}` : 'Unflagged dip';
  $('#insub').textContent = `Day ${sig(e.tc - S.A.t[0], 3)} · ${jdDate(e.tc + S.lc.toff, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UTC`;
  const vr = $('#verdict'), same = vr._e === e, from = same ? vr._s : 0; vr._e = e; vr._s = v.score;
  vr.style.setProperty('--vc', v.color);
  vr.innerHTML = `<div class="vtop"><div class="gauge" role="img" aria-label="Planet-likeness ${v.score} percent"><svg viewBox="0 0 86 86" aria-hidden="true"><circle class="gt" cx="43" cy="43" r="37"/><circle class="gv" cx="43" cy="43" r="37" pathLength="100" style="stroke-dashoffset:${100 - from}"/></svg><b class="num">${v.score}<small>%</small></b></div>` +
    `<div><div class="vl">${n < 0 ? `Below your ${sig(threshold(), 2)}σ threshold, but here's the analysis` : 'Verdict'}</div><div class="vt">${esc(v.title)}</div><div class="gl">planet-likeness score</div></div></div><p>${v.blurb}</p>`;
  if (!same) { vr.classList.remove('rise'); void vr.offsetWidth; vr.classList.add('rise'); }
  const gv = vr.querySelector('.gv'); gv.getBoundingClientRect(); requestAnimationFrame(() => { gv.style.strokeDashoffset = 100 - v.score; });
  const size = v.re < 25 ? sizeText(v.re) : `${sig(v.re / 109.08, 2)} × Sun`;
  $('#dfacts').innerHTML = `<div><dt>Depth</dt><dd>${sig(v.depth * 100, 2)}%</dd></div><div><dt>Lasts</dt><dd>${sig(v.durH, 2)} h</dd></div><div><dt>Strength</dt><dd>${sig(e.snr, 3)}σ</dd></div>`;
  const li = (arr, cls) => arr.map(s => `<li${cls ? ` class="${cls}"` : ''}>${s}</li>`).join('');
  $('#why').innerHTML = `<div class="yes"><h4>Why it might be a planet</h4><ul>${li(v.yes) || '<li class="none">Nothing convincing.</li>'}</ul></div><div class="no"><h4>Why it might be a false alarm</h4><ul>${li(v.no) + li(v.warn, 'w') || '<li class="none">No red flags found.</li>'}</ul></div>`;
  $('#anicap').textContent = v.cls === 'x' && v.why === 'eb' ? `To scale: a companion star ${sig(Math.sqrt(v.depth), 2)}× as wide as the main star would block this much light.` : v.cls === 'x' && v.why === 'var' ? 'The star itself swells, shrinks or rotates spots into view: no object needs to pass in front.' : v.cls === 'n' ? 'Noise: random flicker in the measurements, nothing passing in front.' : `To scale: a ${size} object crossing a ${S.target.Rs ? sig(S.target.Rs, 2) + '× Sun-size' : 'Sun-size'} star blocks ${sig(v.depth * 100, 2)}% of its light.`;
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
  for (let v = Math.ceil(y0 / ys) * ys; v <= y1; v += ys) { g.strokeStyle = 'rgba(0,229,255,.07)'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke(); g.fillStyle = C.mut; g.fillText((v < 0 ? '−' : '') + sig(Math.abs(v * 100), 2) + '%', L - 6, Y(v)); }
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
  const c = $('#anim'); let t0 = 0;
  function draw(t) {
    const e = S.sel; if (!e || $('#insp').hidden) return;
    const { g, w, h } = canvas2d(c), v = e.v, tg = S.target;
    const R = Math.min(h * 0.36, w * 0.17), cx = w * 0.36, cy = h / 2;
    const col = starRGB(tg.Ts || tg.star?.Ts || 5772);
    const phase = ((t - t0) / 4200) % 1;
    let sx = 0, sr = 1;
    if (v.why === 'var') sr = 1 + 0.05 * Math.sin(phase * 6.283);
    const grd = g.createRadialGradient(cx - R * 0.2, cy - R * 0.2, R * 0.1, cx, cy, R * sr);
    grd.addColorStop(0, '#fff'); grd.addColorStop(0.55, rgb(col)); grd.addColorStop(1, rgb(col.map(x => x * 0.55)));
    g.shadowColor = rgb(col, 0.8); g.shadowBlur = 30; g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R * sr, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    if (v.why === 'var' && tg.fa === 'spots') { g.fillStyle = 'rgba(60,20,0,.45)'; for (const k of [0, 2.1, 4.2]) { const a = phase * 6.283 + k; const x = cx + Math.sin(a) * R * 0.6; if (Math.cos(a) > 0) { g.beginPath(); g.ellipse(x, cy + (k - 2) * R * 0.2, R * 0.16 * Math.cos(a), R * 0.16, 0, 0, 6.2832); g.fill(); } } }
    if (v.cls === 'n' || v.why === 'var' || v.why === 'sys') {
      if (v.cls === 'n' || v.why === 'sys') { g.strokeStyle = 'rgba(162,182,207,.5)'; g.beginPath(); for (let x = w * 0.62; x < w - 12; x += 3) { const y = cy + (Math.random() - 0.5) * 18; x === w * 0.62 ? g.moveTo(x, y) : g.lineTo(x, y); } g.stroke(); }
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
  return { start() { t0 = performance.now(); anims.add(draw); if (reduceMotion) draw(t0 + 2100); } };
})();

// ------------------------------------------------------------------ fold + BLS period search
function foldOptions() {
  const opts = (S.A?.known || []).map(k => ({ id: k.p.n, label: `${k.p.letter} · ${sig(k.P, 4)} d`, P: k.P, T0: k.T0, D: k.D ? k.D / 24 : null, col: k.col }));
  if (S.bls) opts.push({ id: 'bls', label: `Your search · ${sig(S.bls.P, 4)} d`, P: S.bls.P, T0: S.bls.t0, D: S.bls.dur, col: C.vio });
  if (S.sel?.v?.fam && !S.sel.v.match) opts.push({ id: 'fam', label: `Dip repeats · ${sig(S.sel.v.fam.P, 4)} d`, P: S.sel.v.fam.P, T0: S.sel.tc, D: S.sel.dur, col: C.amb });
  return opts;
}
function renderFold() {
  const opts = foldOptions(), bar = $('#foldbar');
  if (!S.fold || !opts.some(o => o.id === S.fold.id)) { // start with the planet whose stacked transits stand out most
    const k = S.A?.known?.length ? S.A.known.reduce((a, b) => stackSNR(b, S.A) > stackSNR(a, S.A) ? b : a) : null;
    const o = (k && opts.find(o => o.id === k.p.n)) || opts[0];
    S.fold = o ? { ...o, whole: S.fold?.whole || false } : null;
  }
  bar.innerHTML = opts.length ? opts.map(o => `<button type="button" class="btn sm" data-f="${esc(o.id)}" aria-pressed="${S.fold?.id === o.id}" style="${S.fold?.id === o.id ? `border-color:${o.col};background:${o.col}22` : ''}">${esc(o.label)}</button>`).join('') + `<div class="seg" role="group" aria-label="Fold range"><button type="button" data-w="0" aria-pressed="${!S.fold?.whole}">Transit</button><button type="button" data-w="1" aria-pressed="${!!S.fold?.whole}">Whole orbit</button></div>` : '<span class="hint">No known period yet: run the search to find one.</span>';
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
  let y0 = pct(ys, 0.3), y1 = pct(ys, 99.7); const pd = (y1 - y0) * 0.1; y0 -= pd; y1 += pd;
  const L = 54, R = 10, T = 14, B = 30, pw = w - L - R, ph = h - T - B;
  const X = x => L + (x + hwin) / (2 * hwin) * pw, Y = v => T + (1 - (v - y0) / (y1 - y0)) * ph;
  g.textAlign = 'right';
  const ysT = niceStep(y1 - y0, 4); for (let v = Math.ceil(y0 / ysT) * ysT; v <= y1; v += ysT) { g.strokeStyle = 'rgba(0,229,255,.07)'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - R, Y(v)); g.stroke(); g.fillStyle = C.mut; g.fillText((v < 0 ? '−' : '') + sig(Math.abs(v * 100), 2) + '%', L - 6, Y(v)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  const unit = F.whole ? 1 : 24, us = niceStep(2 * hwin * unit, 5);
  for (let u = Math.ceil(-hwin * unit / us) * us; u <= hwin * unit; u += us) g.fillText((u > 0 ? '+' : '') + sig(u, 3) + (F.whole ? ' d' : ' h'), X(u / unit), h - B + 6);
  g.fillStyle = 'rgba(0,229,255,.35)';
  for (let i = 0; i < xs.length; i++) g.fillRect(X(xs[i]) - 1, Y(ys[i]) - 1, 2, 2);
  const nb = F.whole ? 120 : 60, bs = new Float64Array(nb), bn = new Float64Array(nb);
  for (let i = 0; i < xs.length; i++) { const k = clamp(Math.floor((xs[i] + hwin) / (2 * hwin) * nb), 0, nb - 1); bs[k] += ys[i]; bn[k]++; }
  g.strokeStyle = F.col; g.lineWidth = 2.6; g.shadowColor = F.col; g.shadowBlur = 10; g.beginPath(); let st = false;
  for (let k = 0; k < nb; k++) if (bn[k] >= 2) { const x = X(-hwin + (k + 0.5) * 2 * hwin / nb), y = Y(bs[k] / bn[k]); st ? g.lineTo(x, y) : g.moveTo(x, y); st = true; }
  g.stroke(); g.shadowBlur = 0;
  if (F.whole) { g.fillStyle = C.dim; g.textBaseline = 'bottom'; g.fillText('a dip out here at the edges = secondary eclipse = binary star', w / 2, T + 16); }
  g.fillStyle = C.dim; g.textAlign = 'left'; g.textBaseline = 'top';
  const kk = A.known.find(k => k.p.n === F.id);
  const nOrb = kk ? kk.times.filter(z => z.cov).length : Math.max(1, Math.round((A.t[A.n - 1] - A.t[0]) / P));
  g.fillText(`${nOrb > 1 ? fmt(nOrb) + ' orbits stacked' : nOrb === 1 ? 'one transit: nothing to stack yet' : 'no transit in this data'}${kk?.shift ? ` · re-timed ${kk.shift > 0 ? '+' : '−'}${sig(Math.abs(kk.shift * 24), 2)} h for drift` : ''}`, L + 8, T + 4);
}
$('#blsgo').onclick = () => runBLS();
async function runBLS() {
  const A = S.A; if (!A) return;
  const id = S.loadId, btn = $('#blsgo'); btn.disabled = true;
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
    if (id !== S.loadId) return;
    $('#blsout').innerHTML = `Testing orbit ${fmt(Math.min(N, i0 + 260))} of ${fmt(N)} (${sig(periods[Math.min(N - 1, i0 + 259)], 3)} days)…`;
    drawBLS(periods, power, Math.min(N, i0 + 260));
    await sleep(16);
  }
  // flatten the rising baseline, then pick the peak
  const sde = new Float64Array(N), win = 260, resid = new Float64Array(N);
  for (let j = 0; j < N; j += 4) { const a = Math.max(0, j - win), b = Math.min(N, j + win), m = median(Array.from(power.subarray(a, b))); for (let q = j; q < Math.min(N, j + 4); q++) resid[q] = power[q] - m; }
  const noise = mad(resid, 0) || 1; for (let j = 0; j < N; j++) sde[j] = resid[j] / noise;
  let bj = 0; for (let j = 1; j < N; j++) if (sde[j] > sde[bj]) bj = j;
  const bi = info[bj], P = periods[bj];
  const t0 = t[0] + (bi.k + bi.wb / 2) / nb * P;
  S.bls = { P, t0, dur: bi.D, depth: bi.depth, sde: sde[bj], periods, sde_all: sde };
  drawBLS(periods, sde, N, bj);
  const known = (A.known || []).map(k => {
    for (const [mult, word] of [[1, 'matches'], [0.5, 'is half of'], [2, 'is double'], [1 / 3, 'is a third of'], [3, 'is triple']]) if (Math.abs(P / (k.P * mult) - 1) < 0.012) return { k, word, mult };
    return null;
  }).filter(Boolean);
  const verdict = sde[bj] < 7 ? `<br>That peak is weak (strength ${sig(sde[bj], 2)}), so there may be no repeating dip here at all.` : '';
  $('#blsout').innerHTML = `Best orbit: <b>${sig(P, 5)} days</b> · depth ${sig(bi.depth * 100, 2)}% · lasts ${sig(bi.D * 24, 2)} h` +
    (known.length ? `<br><span class="ok">✓ ${known.map(x => `${x.word} the period NASA lists for ${esc(x.k.p.n)} (${sig(x.k.P, 6)} d)`).join('; ')}</span>` : A.known.length ? `<br>No match with the known planets: alias, binary, or something new?` : '') + verdict;
  btn.disabled = false; btn.textContent = 'Search again';
  S.fold = { id: 'bls', P, T0: t0, D: bi.D, col: C.vio, whole: false, label: '' }; renderFold();
}
function blsIdle() { const { g, w, h } = canvas2d($('#bc')); g.font = '13px Inter,system-ui,sans-serif'; g.fillStyle = C.mut; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Press the button: the signal for every', w / 2, h / 2 - 10); g.fillText('orbit it tests will be plotted here', w / 2, h / 2 + 10); }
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
function sptColor(tg) { const c = starRGB(tg.Ts || 5772); return [rgb(c.map(v => Math.min(255, v + 40))), rgb(c)]; }
function bright(V) { return !fin(V) ? '' : V < 6 ? 'naked eye' : V < 9 ? 'binoculars' : V < 13 ? 'backyard telescope' : 'big telescope'; }
function factsFor(tg) {
  const out = [];
  if (tg.kind === 'fa') { out.push(esc(tg.blurb)); }
  if (CURATED[tg.slug]) out.push(CURATED[tg.slug]);
  if (tg.kind === 'star') out.push(`No planets are known around ${esc(tg.name)} yet. Scan its light curve: if a dip repeats on a schedule, you might be looking at the first one.`);
  const ly = tg.d ? tg.d * 3.26156 : null;
  if (ly) out.push(ly < 2026 ? `The starlight from ${esc(tg.name)} reaching your eyes tonight left it around <b>${Math.round(2026 - ly)}</b>, about ${fmt(ly)} years ago.` : `${esc(tg.name)} is about <b>${fmt(ly)} light-years</b> away: its light left before ${ly > 4000 ? 'the pyramids were built' : 'the Roman Empire'}.`);
  for (const p of tg.planets || []) {
    if (p.P) out.push(p.P < 1 ? `A year on <b>${esc(p.n)}</b> lasts just <b>${sig(p.P * 24, 3)} hours</b>.` : p.P < 400 ? `A year on <b>${esc(p.n)}</b> lasts <b>${sig(p.P, 3)} Earth days</b>.` : `${esc(p.n)} takes <b>${sig(p.P / 365.25, 3)} Earth years</b> to orbit once.`);
    if (p.Teq) { const c = p.Teq - 273; out.push(`${esc(p.n)} is about <b>${fmt(c)} °C</b>${c > 1538 ? ', hot enough to melt iron' : c > 327 ? ', hot enough to melt lead' : c > 100 ? ', above the boiling point of water' : c > -10 && c < 60 ? ': a temperature where liquid water could exist' : c < -150 ? ', colder than anywhere on Earth' : ''}.`); }
    if (p.R) out.push(`${esc(p.n)} is <b>${p.R < 15 ? sig(p.R, 2) + ' times as wide as Earth' : sig(p.R / 11.21, 2) + ' times as wide as Jupiter'}</b> (${sizeWord(p.R)}).`);
    if (p.jw) out.push(`JWST has observed <b>${esc(p.n)}</b> crossing its star ${p.jw} time${p.jw > 1 ? 's' : ''} to study its atmosphere.`);
    if (p.S && p.S > 0.35 && p.S < 1.75) out.push(`${esc(p.n)} gets about <b>${sig(p.S, 2)}× the sunlight Earth does</b>, inside the zone where liquid water could exist.`);
    if (p.y) out.push(`${esc(p.n)} was found in <b>${p.y}</b>: astronomers ${METHOD_TXT[p.method] || 'used the ' + esc(p.method) + ' method'}${p.facility ? `, using ${esc(p.facility.replace(/ \(.*\)/, ''))}` : ''}.`);
    if (out.length > 14) break;
  }
  if (tg.Ts) out.push(`${esc(tg.name)} glows at <b>${fmt(tg.Ts)} K</b>, ${tg.Ts > 5772 ? sig(tg.Ts / 5772, 2) + '× hotter than' : sig(5772 / tg.Ts, 2) + '× cooler than'} the Sun.`);
  if (tg.cb) out.push(`This system has <b>more than one star</b>: its planet${(tg.planets || []).length > 1 ? 's orbit' : ' orbits'} two suns.`);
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
  sv.style.setProperty('--sc', c1); sv.style.setProperty('--sc2', c2);
  const sz = clamp(46 + Math.log2(tg.Rs || 1) * 13, 24, 78); sv.querySelector('i').style.width = sv.querySelector('i').style.height = sz + 'px';
  const st = tg.star || {};
  const spt = tg.spt || st.spt;
  $('#starcap').innerHTML = `${spt ? `<b>${esc(spt)}</b> star` : 'Star'}${tg.Rs ? `, ${sig(tg.Rs, 2)}× the Sun's width` : ''}${tg.Ts ? `, ${fmt(tg.Ts)} K` : ''}${tg.ra != null ? `<br><span class="num">RA ${sig(tg.ra, 5)}° · Dec ${sig(tg.dec, 4)}°</span>` : ''}`;
  const d = tg.d ?? st.dist, V = tg.V ?? st.V;
  const kv = [
    ['Distance', d ? `${fmt(d * 3.26156)} <small>light-years</small>` : '—'],
    ['Brightness', fin(V) ? `V ${sig(V, 3)} <small>${bright(V)}</small>` : '—'],
  ];
  if (tg.kind === 'host') {
    const disc = tg.planets.reduce((a, p) => (p.y || 9999) < (a.y || 9999) ? p : a, tg.planets[0]);
    kv.push(['Planets', `${tg.planets.length}`], ['First found', `${disc.y || '—'} <small>${esc(disc.method)}</small>`]);
    kv.push(['Temperature', tg.Ts ? `${fmt(tg.Ts)} K` : '—'], ['Mass', tg.Ms ? `${sig(tg.Ms, 2)} <small>× Sun</small>` : '—']);
  } else {
    kv.push(['Type', esc(tg.kind === 'fa' ? tg.label : (tg.otypeText || 'Star'))], ['Spectral type', esc(spt || '—')]);
  }
  $('#tkv').innerHTML = kv.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
  S.facts = factsFor(tg); S.factI = 0; renderFact();
  renderPlanets(tg); orbit.set(tg);
}
function renderPlanets(tg) {
  const box = $('#plist');
  if (tg.kind !== 'host') {
    $('#plh').textContent = 'Planets'; $('#plhint').textContent = '';
    box.innerHTML = `<p class="hint" style="margin:0">${tg.kind === 'fa' ? 'None: these dips come from the star(s) themselves. That’s why it’s in the false alarm gallery.' : 'None known. Every dip you find here is unexplained, so vet it carefully.'}</p>`;
    return;
  }
  $('#plh').textContent = tg.planets.length > 1 ? `${tg.planets.length} planets` : '1 planet';
  $('#plhint').textContent = tg.transits ? 'tap one to highlight its transits' : '';
  box.innerHTML = tg.planets.map((p, i) => {
    const bits = [p.P ? (p.P < 1 ? `${sig(p.P * 24, 3)}-hour orbit` : `${sig(p.P, 3)}-day orbit`) : p.a ? `${sig(p.a, 3)} AU from star` : '', p.R ? `${p.R < 15 ? sig(p.R, 2) + ' R⊕' : sig(p.R / 11.21, 2) + ' R♃'} (${sizeWord(p.R)})` : p.M ? `${p.M > 300 ? sig(p.M / 317.8, 2) + ' M♃' : sig(p.M, 2) + ' M⊕'}${p.Mp ? ' min.' : ''}` : '', p.Teq ? `${fmt(p.Teq)} K` : '', esc(p.method)].filter(Boolean);
    return `<button type="button" class="pl" data-i="${i}" aria-pressed="${S.hiPlanet === p}"><span class="sw" style="--c:${p.col}"></span><span class="pn">${esc(p.n)}</span><span class="py">${p.y || ''}</span><span class="pm">${bits.join(' · ')}${p.tr ? '' : ' · does not transit'}</span></button>`;
  }).join('');
}
$('#plist').addEventListener('click', ev => {
  const b = ev.target.closest('.pl'); if (!b || !S.target.planets) return;
  const p = S.target.planets[+b.dataset.i];
  S.hiPlanet = S.hiPlanet === p ? null : p;
  renderPlanets(S.target); drawLC(); orbit.hi(S.hiPlanet);
  if (S.hiPlanet && S.A) {
    const k = S.A.known.find(k => k.p === p);
    if (k) { S.fold = { id: p.n, P: k.P, T0: k.T0, D: k.D ? k.D / 24 : null, col: k.col, whole: false }; renderFold(); const e = S.A.ev.filter(e => e.v.match?.k === k).sort((a, b) => b.snr - a.snr)[0]; if (e) selectDip(e); }
    else if (!p.tr) toast(`${p.n} doesn't pass in front of its star from our view, so it makes no dips. It was found by ${p.method.toLowerCase()}.`);
    else toast(`No transit of ${p.n} falls inside this observation. Try another sector or quarter.`);
  }
});

const orbit = (() => {
  const c = $('#orbit'); let tg = null, hi = null, list = [], scale = 'linear';
  function set(t) {
    tg = t; hi = null; list = [];
    const ps = (t.planets || []).map(p => ({ p, a: p.a || (p.P && t.Ms ? Math.cbrt(t.Ms * (p.P / 365.25) ** 2) : p.P ? Math.cbrt((p.P / 365.25) ** 2) : null) })).filter(x => x.a);
    const amax = Math.max(...ps.map(x => x.a), 0.01), amin = Math.min(...ps.map(x => x.a), amax);
    scale = amax / amin > 12 ? 'sqrt' : 'linear';
    list = ps.map((x, i) => ({ ...x, th: i * 2.4 + Math.random(), rr: scale === 'sqrt' ? Math.sqrt(x.a / amax) : x.a / amax }));
    $('#orbitp .hint').textContent = !list.length ? (t.kind === 'host' ? 'orbit sizes unknown' : 'no planets to show') : scale === 'sqrt' ? 'distances on a square-root scale' : 'distances to scale';
    anims.add(draw); if (reduceMotion) draw(0);
  }
  let last = 0;
  function draw(time) {
    if (!tg) return;
    const { g, w, h } = canvas2d(c), cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 22;
    const dt = last ? Math.min(100, time - last) : 0; last = time;
    const col = starRGB(tg.Ts || 5772);
    // habitable zone
    if (tg.kind === 'host' && list.length) {
      const L = (tg.Rs || 1) ** 2 * ((tg.Ts || 5772) / 5772) ** 4, amax = Math.max(...list.map(x => x.a));
      const toR = a => (scale === 'sqrt' ? Math.sqrt(a / amax) : a / amax) * R;
      const i0 = toR(0.95 * Math.sqrt(L)), o0 = toR(1.67 * Math.sqrt(L));
      if (i0 < R * 1.6) { g.fillStyle = 'rgba(67,240,180,.08)'; g.beginPath(); g.arc(cx, cy, Math.min(o0, R * 1.6), 0, 6.2832); g.arc(cx, cy, i0, 0, 6.2832, true); g.fill(); if (o0 > 30 && i0 < R) { g.fillStyle = 'rgba(67,240,180,.6)'; g.font = '11.5px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.fillText('habitable zone', cx, cy - Math.min((i0 + o0) / 2, R) + 4); } }
    }
    const sr = clamp(6 + Math.log2((tg.Rs || 1) + 1) * 4, 5, 16);
    g.shadowColor = rgb(col); g.shadowBlur = 24; g.fillStyle = rgb(col.map(v => Math.min(255, v + 30))); g.beginPath(); g.arc(cx, cy, sr, 0, 6.2832); g.fill(); g.shadowBlur = 0;
    const minP = Math.min(...list.map(x => x.p.P || 365 * x.a ** 1.5));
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
  return { set, hi(p) { hi = p; } };
})();

// ------------------------------------------------------------------ target selection + routing
async function selectTarget(tg) {
  const id = ++S.loadId; S.ctrl?.abort();
  S.target = tg; S.lc = null; S.A = null; S.sel = null; S.hiPlanet = null; S.sources = []; S.bls = null; S.fold = null; S.noLC = false;
  document.title = `${tg.name} · ExoHunter`;
  renderDossier(tg); refreshAll(); drawLC(); setInsp(false); $('#foldp').hidden = true;
  $('#blsout').innerHTML = ''; $('#blsgo').textContent = 'Search for a period (BLS)'; $('#blsgo').disabled = false; blsIdle();
  $('#srcline').innerHTML = ''; $('#srcsel').innerHTML = '<option>Finding observations…</option>';
  sky2.mark(tg);
  overlay(`<div class="spinner"></div><b>Loading ${esc(tg.name)}</b><span>Looking up its observations in NASA's archive…</span>`);
  const savedId = tg.kind === 'fa' ? tg.id : tg.slug;
  let shown = false;
  if (S.curves.has(savedId)) {
    try { const c = await fetchJSON(`data/curves/${savedId}.json`); if (id !== S.loadId) return; setLC(decodeSaved(c)); shown = true; } catch (e) { console.warn(e); }
  }
  const ctl = new AbortController(); S.ctrl = ctl;
  let srcs = [];
  try {
    if (S.online !== false || !shown) srcs = await sourcesFor(tg, ctl.signal, (done, tot, found) => { if (!shown && id === S.loadId) overlay(`<div class="spinner"></div><b>Searching NASA's TESS archive</b><span>Checked ${done} of ${tot} sectors · found ${found} light curve${found === 1 ? '' : 's'}</span><div class="bar"><i style="width:${(100 * done / tot).toFixed(0)}%"></i></div>`); });
  } catch (e) { if (id !== S.loadId) return; }
  if (id !== S.loadId) return;
  S.sources = srcs.sort((a, b) => scoreSource(b, tg) - scoreSource(a, tg));
  if (shown) {
    updateSrcSelect();
    const same = srcs.find(s => s.url === S.lc.url);
    if (same && S.online !== false) streamSource(same, id, true); // quietly upgrade the saved copy to a live download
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
    ? `${esc(tg.name)}'s planet${tg.planets.length > 1 ? 's don’t' : ' doesn’t'} pass in front of the star from our point of view, so there are no dips to see. ${tg.planets[0].method === 'Radial Velocity' ? 'It was found by measuring the star wobble instead.' : `It was found by ${esc(tg.planets[0].method.toLowerCase())}.`}`
    : S.online === false ? 'NASA’s MAST archive can’t be reached from this browser right now, and there’s no saved copy for this star.' : 'NASA’s TESS, Kepler and K2 archives have no 2-minute or long-cadence light curve for this star.';
  overlay(`<b>No light curve for ${esc(tg.name)}</b><span>${why}</span><button class="btn" type="button" id="randbtn2">Try a random star with transits</button>`);
  S.noLC = true; setInsp(false);
  $('#randbtn2').onclick = randomStar;
}
function go(hash) { if (location.hash.slice(1) === hash) route(); else location.hash = hash; }
async function route() {
  const h = decodeURIComponent(location.hash.slice(1)).toLowerCase();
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
  S.target = { kind: 'star', name: nice, slug: slug(q), planets: [] }; S.noLC = false; renderDossier(S.target); clearLC();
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
  const aliases = [...x.querySelectorAll('alias')].map(a => a.textContent.trim());
  if (!g('jradeg')) { overlay(`<b>No star called "${esc(q)}"</b><span>SIMBAD doesn't recognise that name. Try another spelling, or a catalogue number like "HD 189733" or "TIC 25155310".</span>`); $('#tkind').innerHTML = '<i class="dot"></i><span>Not found</span>'; S.noLC = true; setInsp(false); return; }
  const ids = new Set(aliases.map(norm)); ids.add(norm(g('oname')));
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
  function show() {
    const v = q.value.trim(); items = search(v); act = items.length ? 0 : -1;
    let html = items.map((it, i) => `<li role="option" id="sg${i}" aria-selected="${i === act}" data-i="${i}"><div><div class="t">${esc(it.label)}</div><div class="s">${sub(it)}</div></div>${tagOf(it)}</li>`).join('');
    if (v.length >= 2) html += `<li role="option" id="sg${items.length}" data-i="${items.length}" aria-selected="${!items.length}"><div><div class="t">Search all stars for "${esc(v)}"</div><div class="s">Look it up in SIMBAD and scan NASA's TESS & Kepler archives</div></div><span class="tag">any star</span></li>`;
    if (!items.length && v.length >= 2) act = 0;
    ul.innerHTML = v ? html : ''; q.setAttribute('aria-expanded', String(!!v));
  }
  function choose(i) {
    const v = q.value.trim(); ul.innerHTML = ''; q.setAttribute('aria-expanded', 'false'); q.blur();
    const it = items[i];
    if (it) { if (it.type === 'planet') { const h = it.h; go(h.slug); setTimeout(() => { if (S.target === h) { S.hiPlanet = it.p; renderPlanets(h); orbit.hi(it.p); drawLC(); } }, 60); } else go(it.type === 'fa' ? it.f.id : it.h.slug); }
    else if (v) go(slug(v));
    q.value = '';
    $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  }
  q.addEventListener('input', show);
  q.addEventListener('focus', () => { if (q.value) show(); });
  q.addEventListener('keydown', ev => {
    const n = ul.children.length;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); if (!n) return; act = (act + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n; [...ul.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === act))); q.setAttribute('aria-activedescendant', 'sg' + act); ul.children[act]?.scrollIntoView({ block: 'nearest' }); }
    else if (ev.key === 'Enter') { ev.preventDefault(); if (q.value.trim()) choose(act < 0 ? items.length : act); }
    else if (ev.key === 'Escape') { ul.innerHTML = ''; q.setAttribute('aria-expanded', 'false'); }
  });
  ul.addEventListener('pointerdown', ev => { const li = ev.target.closest('li'); if (li) { ev.preventDefault(); choose(+li.dataset.i); } });
  document.addEventListener('pointerdown', ev => { if (!ev.target.closest('.search')) { ul.innerHTML = ''; q.setAttribute('aria-expanded', 'false'); } });
}

// ------------------------------------------------------------------ quick picks + false-alarm gallery
function renderPicks() {
  const picks = [['hd-209458', 'first transit seen'], ['trappist-1', '7 Earth-size worlds'], ['kepler-22', 'habitable zone'], ['wasp-12', 'doomed giant'], ['kepler-16', 'two suns'], ['toi-700', 'TESS Earth-size'], ['algol', 'false alarm'], ['boyajians-star', 'mystery dips'], ['polaris', 'any star: the North Star']];
  $('#picks').innerHTML = picks.filter(([s]) => S.bySlug.has(s) || S.fa.has(s) || s === 'polaris').map(([s, d]) => {
    const t = S.bySlug.get(s) || S.fa.get(s), fa = S.fa.has(s);
    return `<button type="button" class="pick" data-s="${s}"><span class="dot" style="--c:${fa ? C.red : s === 'polaris' ? C.amb : C.cy}"></span>${esc(t ? t.name : 'Polaris')} <small>${d}</small></button>`;
  }).join('') + `<button type="button" class="pick" id="randbtn"><span class="dot" style="--c:${C.vio}"></span>Random star <small>surprise me</small></button>`;
}
$('#picks').addEventListener('click', ev => { const b = ev.target.closest('.pick'); if (!b) return; if (b.id === 'randbtn') randomStar(); else go(b.dataset.s); });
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
  const c = $('#skymap'); let base = null, pts = [], mark = null, filt = new Set(), visible = false, W = 0, H = 0;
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
    g.strokeStyle = 'rgba(180,147,255,.16)'; g.lineWidth = Math.max(10, h / 18); g.lineCap = 'round';
    let prev = null; g.beginPath();
    for (let l = 0; l <= 360; l += 2) { const [ra, dec] = gal2eq(l, 0), p = P(ra, dec); if (prev && Math.abs(p[0] - prev[0]) > w / 3) g.moveTo(...p); else if (prev) g.lineTo(...p); else g.moveTo(...p); prev = p; }
    g.stroke(); g.lineCap = 'butt';
    pts = [];
    for (const h of S.hosts.values()) {
      if (h.ra == null) continue; const m = methodOf(h); if (filt.has(m)) continue;
      const [x, y] = P(h.ra, h.dec); pts.push({ x, y, h });
      g.fillStyle = MCOL[m] || C.mut; g.globalAlpha = m === 'Transit' ? 0.75 : 0.9; g.fillRect(x - 1.2, y - 1.2, 2.4, 2.4);
    }
    g.globalAlpha = 1; g.font = '600 12.5px Inter,system-ui,sans-serif'; g.fillStyle = 'rgba(234,246,255,.82)'; g.textAlign = 'left'; g.textBaseline = 'middle';
    const lab = (txt, x, y) => { const tw = g.measureText(txt).width, W = c.clientWidth || c.width; g.fillText(txt, clamp(x, 4, W - tw - 4), y); };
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
      g.font = '700 14px "Exo 2",Inter,system-ui,sans-serif'; g.textAlign = x > W * 0.7 ? 'right' : 'left'; g.textBaseline = 'middle'; g.fillStyle = C.ink;
      g.fillText(mark.name, x + (x > W * 0.7 ? -14 : 14), y - 14);
    }
  }
  function keys() {
    const cnt = {}; for (const h of S.hosts.values()) { const m = methodOf(h); cnt[m] = (cnt[m] || 0) + 1; }
    $('#mkeys').innerHTML = ['Transit', 'Radial Velocity', 'Microlensing', 'Imaging', 'Other'].map(m => `<button type="button" class="mk" data-m="${m}" aria-pressed="${!filt.has(m)}"><i class="dot" style="--c:${MCOL[m] || C.mut}"></i>${m} <b class="num">${fmt(cnt[m] || 0)}</b></button>`).join('');
  }
  $('#mkeys').addEventListener('click', ev => { const b = ev.target.closest('.mk'); if (!b) return; const m = b.dataset.m; filt.has(m) ? filt.delete(m) : filt.add(m); keys(); build(); draw(performance.now()); });
  c.addEventListener('click', ev => {
    const r = c.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 18 ** 2; for (const p of pts) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = p; } }
    if (best) { go(best.h.slug); $('#dossier').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }); }
  });
  c.addEventListener('pointermove', ev => {
    const r = c.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 14 ** 2; for (const p of pts) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = p; } }
    $('#skyhint').textContent = best ? `${best.h.name} · ${best.h.planets.length} planet${best.h.planets.length > 1 ? 's' : ''}${best.h.d ? ' · ' + fmt(best.h.d * 3.26156) + ' ly' : ''}` : 'Each dot is a star with planets';
  });
  new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(c);
  const ro = new ResizeObserver(() => { if (S.hosts.size) { build(); draw(performance.now()); } }); ro.observe(c);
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
  const ro = new ResizeObserver(draw); ro.observe(c);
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
{ const ro = new ResizeObserver(() => { drawLC(); if (S.sel) drawZoom(); drawFold(); if (S.bls) drawBLS(S.bls.periods, S.bls.sde_all, S.bls.periods.length, S.bls.periods.indexOf(S.bls.P)); }); ro.observe(cv); ro.observe($('#fc')); }

{ // a shorter search prompt when the box is narrow
  const q = $('#q'), full = q.placeholder, fit = () => { q.placeholder = q.clientWidth < 560 ? 'Search any star or planet…' : full; };
  fit(); new ResizeObserver(fit).observe(q);
}
$('#evbtn').onclick = () => $('#insp').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
document.addEventListener('keydown', ev => { // "/" jumps to the search box, like most search-heavy sites
  if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.target.closest('input,select,textarea,[contenteditable]')) return;
  ev.preventDefault(); $('#q').focus(); $('#q').select();
});

// ------------------------------------------------------------------ boot
window.ExoHunter = { get state() { return S; }, go, threshold }; // for curious people with the browser console open
(async () => {
  try { const v = localStorage.getItem('exo.sens'); if (v != null && isFinite(+v)) { S.sens = +v; sensEl.value = v; } } catch { }
  renderTally();
  const bar = $('#bootbar'), msg = $('#bootmsg');
  let cat;
  try {
    cat = await fetchJSON('data/catalog.json', { onProgress: (got, tot) => { bar.style.width = (tot && got <= tot ? 100 * got / tot : Math.min(95, got / 2.2e4)).toFixed(0) + '%'; msg.textContent = `Downloading the NASA Exoplanet Archive catalog… ${MB(got)}`; } });
  } catch (e) {
    msg.innerHTML = `Couldn't load <b>data/catalog.json</b> (${esc(e.message)}). Serve this folder from a web server (GitHub Pages works) rather than opening the file directly.`;
    return;
  }
  bar.style.width = '100%';
  ingest(cat);
  try { const ix = await fetchJSON('data/curves/index.json'); for (const c of ix.curves) { S.curves.set(c.id, c); if (c.kind === 'fa') S.fa.set(c.id, { kind: 'fa', id: c.id, slug: c.id, name: c.name, label: c.label, fa: c.fa, blurb: c.blurb, aka: c.aka, star: c.star, spark: c.spark, tic: c.star?.tic, kic: c.star?.kic, ra: c.star?.ra, dec: c.star?.dec, d: c.star?.dist, V: c.star?.V, spt: c.star?.spt, planets: [] }); } } catch (e) { console.warn('no saved curves', e); }
  buildIndex();
  const gen = new Date(cat.generated);
  $('#npl').textContent = fmt(S.planets.length); $('#nst').textContent = fmt(S.hosts.size);
  $('#catchip').title = `NASA Exoplanet Archive, synced ${gen.toUTCString().replace(' GMT', ' UTC')}`;
  $('#exph').textContent = `Every known exoplanet: ${fmt(S.planets.length)} and counting`;
  $('#expp').textContent = `From the NASA Exoplanet Archive, synced ${gen.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })} at ${gen.toISOString().slice(11, 16)} UTC. Tap the map to jump to the nearest planet host.`;
  $('#foot').textContent = `Catalog: ${fmt(S.planets.length)} confirmed planets around ${fmt(S.hosts.size)} stars; ${fmt(Object.keys(cat.tess.hosts).length)} hosts have TESS 2-minute light curves.`;
  renderPicks(); renderGallery(); sky2.init(); timeline.init(); renderNewest();
  for (const f of S.fa.values()) if (f.tic && !f.sectors) f.sectors = null;
  checkLink();
  await route();
  $('#boot').classList.add('done'); setTimeout(() => $('#boot').remove(), 700);
})();
}
