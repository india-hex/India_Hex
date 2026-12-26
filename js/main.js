/* global h3 */
// Boot + orchestration. State lives in the store (store.js); this file reacts to it:
//   cells   (which hexagons: resolution, selected place or viewport)  -> updateCells()
//   colours (lens values -> scale -> fills / unit colours / 3D)       -> recolour()
//   chrome  (sidebar, controls) re-render from state.
// Adding a feature = add state + a subscriber; nothing else needs to know.
import './whole.js';
import { createStore, readHash, writeHash } from './store.js';
import { initShards, xfetch } from './data/shards.js';
import * as ENV from './data/env.js';
import { openEnv, SCOPE, switchEnv, lockEnv, envName, decorateEnv, routeFor, setViewSource } from './data/env.js';
import { initHexStore, cellSet, findCell, chunksFor, manifest, values as hexRaw } from './data/hexstore.js';
import { loadUnits, unit, LEVEL_FIELD } from './data/units.js';
import { initLens, lensOf, hexValues, unitValues, resAvailable, indiaBreaks, indiaRange, seriesById } from './lens.js';
import { MapView } from './map/view.js';
import { loadVectorStyle } from './map/overlays.js';
import { rampFor, scaleFromValues, scaleFromBreaks, colourOf, position, rgba, fmtValue, periodLabel } from './scales.js';
import { initPanel, renderPanel } from './ui/panel.js';
import { initControls, renderLens, updateLegend, renderTimeline, defaultCompareValue } from './ui/controls.js';
import { initSearch } from './ui/search.js';
import { initPrefetch } from './prefetch.js';
import { initStatusBar } from './ui/statusbar.js';
import { initBooths, boothView, boothColour, leadAt, boothMinZoom, electionById, electionFor, electionOfLens, electionsOf, detailFor } from './booths.js';
import { initMeasure } from './ui/measure.js';
import { initPanels } from './ui/panels.js';
import { plainLatLng } from './ui/geo.js';
import { expandSeries, initResults } from './ui/results.js';
import { expandNation, nationPart } from './data/nation.js';
import { seatBehind, seatLine, seatFigures } from './data/seatfill.js';
import { initHexNames, nameSets, namesOfState, loadNames, nameNow, nameAt } from './data/hexnames.js';
const EX = () => import('./ui/exporter.js'); // loaded on first export only

const $ = (s) => document.querySelector(s);

// ---- boot ---------------------------------------------------------------------------------------
// India's config; in a team environment (hash e=, data/env.js) that environment's own, once unlocked
const cfg = await openEnv(await (ENV.appConfig || fetch('config.json', { cache: 'no-cache' }).then((r) => r.json()))); // no appConfig: an env.js of the version before (whole.js)
document.title = SCOPE.env ? `${SCOPE.env.label}${SCOPE.env.badge ? ` ${SCOPE.env.badge}` : ''} · ${cfg.site.title}` : cfg.site.title;
decorateEnv();
// the three-column layout (js/poc, css/poc.css), India and team environments alike: set before the map is sized
if (SCOPE.columns) document.documentElement.classList.add('poc-ui');
document.documentElement.style.setProperty('--side-w', `${cfg.ui.sidebar_width || 392}px`);
if (cfg.ui.accent) document.documentElement.style.setProperty('--accent', cfg.ui.accent);
initShards(cfg);
expandSeries(cfg); // AC/PC results map series (unit-only) from config.json "results"
if (!SCOPE.env) expandNation(cfg); // all-India Lok Sabha layers: the states' own Lok Sabha hexagon layers, joined in the browser
initHexStore(cfg.version, cfg.chunks, cfg.hex.res_base);
initLens(cfg);
initBooths(cfg);
const geoData = {};
const fetchGeo = (level) => (geoData[level] ||= xfetch(`data/boundaries/${level}.json?v=${cfg.version}`).then((r) => { if (!r.ok) throw new Error(`${r.status} boundaries/${level}.json`); return r.text(); }));
// a team environment's first-view boundaries are already downloading (env.js): read them beside the units, the map
// style and the map's own start-up (India reads its own once the map is up, as before, not to slow the basemap)
if (SCOPE.env) for (const l of new Set(['state', readHash().level, cfg.defaults.level])) if (cfg.boundaries.levels[l]) fetchGeo(l).catch(() => {});
const [U, vs] = await Promise.all([loadUnits(cfg.version), loadVectorStyle(cfg.overlays.vector_style)]);
initHexNames(cfg);

const D = cfg.defaults;
const DEFAULTS = {
  level: D.level, res: D.hex === 'off' || D.hex === 'auto' ? D.hex : +D.hex, scope: D.scope || 'sel', sel: null, hex: null,
  basemap: D.basemap, overlays: D.overlays || [], var: D.variable || 'none', year: null, mode: 'value', from: null,
  density: false, scale: D.scale === 'india' ? 'india' : 'relative', threeD: false, compare: null, view: null,
  pins: '', catch: '', bel: '', booth: null, lines: [], lw: { ac: 1, pc: 1 }, fp: false, hexNames: false, env: '',
};
let linkNote = ''; // about a layer the link names and this build does not have: said once the map is up
const hash = sanitize(knownLayers(readHash()));

/**
 * A link may name a layer that is not here: an old link, or India's link to a place in a team environment. Then the map
 * shows the same measure under its id here (a series' other names, `aka`), else the layer that took its place (config
 * "replaced": old id -> id), else no layer, without the year and view chosen for it. The last two are said (linkNote).
 */
function knownLayers(h) {
  const out = { ...h };
  const here = (id) => {
    if (id === 'none' || seriesById(id)) return id;
    const same = cfg.variables.find((s) => s.aka?.includes(id));
    if (same) return same.id;
    const next = seriesById(cfg.replaced?.[id]);
    linkNote ||= next ? `The map layer in this link is no longer in the ${SCOPE.name} data. The map shows “${next.label}” instead.`
      : `The map layer in this link is not in the ${SCOPE.name} data. Pick another one from the list of variables.`;
    return next?.id || null;
  };
  if (out.var && !(out.var = here(out.var))) for (const k of ['var', 'year', 'mode', 'from', 'density']) delete out[k];
  if (out.compare?.kind === 'variable') { const id = here(out.compare.value); if (id) out.compare = { ...out.compare, value: id }; else delete out.compare; }
  return out;
}

/** Drop URL values this build doesn't know (old or hand-edited links) so they fall back to defaults. */
function sanitize(h) {
  const ok = {
    level: (v) => !!cfg.boundaries.levels[v],
    res: (v) => v === 'off' || v === 'auto' || cfg.hex.resolutions.includes(v),
    scope: (v) => v === 'sel' || v === 'view',
    var: (v) => v === 'none' || cfg.variables.some((s) => s.id === v),
    basemap: (v) => cfg.basemaps.some((b) => b.id === v),
    mode: (v) => v === 'value' || v === 'change',
    scale: (v) => v === 'relative' || v === 'india',
    year: (v) => Number.isFinite(v), from: (v) => Number.isFinite(v),
    compare: (v) => !!v && ['year', 'variable', 'basemap'].includes(v.kind),
    view: (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
    hex: (v) => typeof v === 'string' && h3.isValidCell(v),
    pins: (v) => ['', 'on', 'off'].includes(v),
    catch: (v) => ['', 'off', 'line', 'fill'].includes(v),
    bel: (v) => v === '' || !!electionById(v),
    booth: (v) => !!v && !!electionById(v.el),
    lines: (v) => Array.isArray(v) && v.every((l) => !!cfg.boundaries.levels[l]),
    lw: (v) => !!v && Object.entries(v).every(([l, x]) => !!cfg.boundaries.levels[l] && x >= 0.5 && x <= 4),
    fp: (v) => typeof v === 'boolean',
    hexNames: () => nameSets().length > 0,
  };
  const out = { ...h };
  for (const [k, test] of Object.entries(ok)) if (k in out && !test(out[k])) delete out[k];
  if (out.overlays) out.overlays = out.overlays.filter((o) => cfg.overlays.groups?.[o] || cfg.overlays.raster?.[o]);
  return out;
}
const PINS_KEY = SCOPE.id ? `indiahex.pins.${SCOPE.id}` : 'indiahex.pins'; // pinned places are per environment
let pins = [];
try { pins = JSON.parse(localStorage.getItem(PINS_KEY) || '[]'); } catch { /* private mode */ }
if (!SCOPE.id) { // a pin holds a unit's number, and districts are numbered anew with each list of districts: pins of another list go
  try {
    const v = cfg.districts?.v || '';
    if ((localStorage.getItem('indiahex.pins.districts') || '') !== v) {
      pins = pins.filter((p) => !p.startsWith('district:'));
      localStorage.setItem(PINS_KEY, JSON.stringify(pins));
      localStorage.setItem('indiahex.pins.districts', v);
    }
  } catch { /* private mode */ }
}
let theme = D.theme || 'light';
try { theme = localStorage.getItem('indiahex.theme') || theme; } catch { /* ignore */ }
let lw0 = DEFAULTS.lw; // boundary widths: the link's, else this browser's last choice
try { const saved = JSON.parse(localStorage.getItem('indiahex.lw') || 'null'); if (saved && typeof saved === 'object') lw0 = { ...lw0, ...saved }; } catch { /* ignore */ }

let sel0 = null;
if (hash.sel) {
  const code = (k) => k.split('|', 2).join('|'); // STATE|code: a renamed district keeps it, so its older links still open it
  const u = U[hash.sel.level]?.find((x) => x.key === hash.sel.key)
    || (hash.sel.level === 'district' ? U.district.find((x) => code(x.key) === code(hash.sel.key)) : null);
  if (u) sel0 = { level: hash.sel.level, id: u.id };
}
const S = createStore({
  ...DEFAULTS, lw: lw0, ...hash, ...(hash.lw ? { lw: { ...DEFAULTS.lw, ...hash.lw } } : {}), sel: sel0, env: cfg.env,
  here: null, measuring: false,
  opacity: D.opacity ?? 0.72, theme, mask: !!D.dim_outside_selection, labels: true, stateLines: true, hexLines: true, lineScale: 1,
  pinned: pins, panel: 'place', tab: 'ac', filter: '', limit: 50, comparePos: 0.5,
});

const isMobile = () => window.matchMedia('(max-width: 820px)').matches;
const HOME = SCOPE.bbox; // all of India, or the environment's area
const homePadding = () => (isMobile() ? { top: 92, bottom: (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--peek')) || 132) + 58, left: 16, right: 56 } : 30);
let initView = { bounds: [[HOME[0], HOME[1]], [HOME[2], HOME[3]]], fitBoundsOptions: { padding: homePadding() } };
if (hash.view && hash.view.length === 3 && hash.view.every(Number.isFinite)) initView = { zoom: hash.view[0], center: [hash.view[2], hash.view[1]] };
const view = new MapView('map', { cfg, vs, view: initView });
// switching between India and a team environment keeps the map where it is (data/env.js switchEnv)
setViewSource(() => { const m = view.map; return m ? [+m.getZoom().toFixed(2), +m.getCenter().lat.toFixed(4), +m.getCenter().lng.toFixed(4)] : null; });
window.indiaHex = { S, view, cfg, ensureGeo: (l) => ensureGeo(l) }; // read by elections/footprint.js and the test tools (tools/)

const ctx = { cfg, S, view, cview: null, rt: { hexHint: '', curState: -1 }, geo: {}, act: {} }; // geo: each level's boundaries, as text
let st0Ready = false;
window.indiaHex.ctx = ctx;
const rt = ctx.rt;

// ---- helpers ------------------------------------------------------------------------------------
const views = () => (ctx.cview ? [view, ctx.cview] : [view]);
let toastTimer;
let toastKept = 0; // until then the message on show stays: notes of what the map is loading neither cover nor clear it
function toast(msg, { spin = false, ttl = 0, keep = false } = {}) {
  if (!ttl && Date.now() < toastKept) return;
  toastKept = keep ? Date.now() + ttl : 0;
  const el = $('#toast');
  clearTimeout(toastTimer);
  if (!msg) { el.hidden = true; return; }
  el.innerHTML = `${spin ? '<span class="spin"></span>' : ''}<span>${msg}</span>`;
  el.hidden = false;
  if (ttl) toastTimer = setTimeout(() => { el.hidden = true; }, ttl);
}

/** Copy, say so, and show a tick in the button that was pressed. */
function copyText(text, said, btn) {
  const failed = () => toast("Couldn't copy to the clipboard", { ttl: 2500 });
  if (!navigator.clipboard) { failed(); return; }
  navigator.clipboard.writeText(text).then(() => {
    toast(said, { ttl: 1800 });
    if (!btn?.isConnected) return;
    clearTimeout(+btn.dataset.done);
    btn.dataset.done = setTimeout(() => { delete btn.dataset.done; }, 1400);
  }, failed);
}

function padding() {
  const own = ctx.poc?.padding?.(); // team environments (js/poc): clear of their map bar
  if (own) return own;
  if (isMobile()) return { top: 60, bottom: Math.round(window.innerHeight * 0.5) + 20, left: 20, right: 60 };
  const lens = $('#lens');
  return { top: 40, bottom: 110, left: lens.classList.contains('closed') ? 40 : lens.offsetWidth + 40, right: 70 };
}
function fit(b, opts = {}) {
  view.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: padding(), maxZoom: 13.5, duration: 900, ...opts });
}

// ---- boundaries ---------------------------------------------------------------------------------
const geoLoading = {};
function ensureGeo(level) {
  if (!geoLoading[level]) {
    geoLoading[level] = fetchGeo(level).then((text) => {
      ctx.geo[level] = text;
      views().forEach((v) => v.setBoundaryData(level, text));
      return text;
    });
  }
  return geoLoading[level];
}
/** One unit's outline out of a level's GeoJSON text, without parsing the rest of it. */
function outlineOf(level, id) {
  const text = ctx.geo[level];
  const start = '{"type":"Feature","id":';
  const a = text.indexOf(`${start}${id},`);
  if (a >= 0) {
    const b = text.indexOf(`,${start}`, a);
    try { return JSON.parse(text.slice(a, b < 0 ? text.lastIndexOf(']') : b)); } catch { /* laid out otherwise */ }
  }
  return JSON.parse(text).features.find((f) => f.id === id);
}

// ---- cells ---------------------------------------------------------------------------------------
let cellTok = 0;
function viewBBox(pad = 0.08) {
  const b = view.map.getBounds();
  const w = b.getWest(); const e = b.getEast(); const s = b.getSouth(); const n = b.getNorth();
  const dx = (e - w) * pad; const dy = (n - s) * pad;
  return [Math.max(w - dx, 60), Math.max(s - dy, 0), Math.min(e + dx, 105), Math.min(n + dy, 40)];
}

/** Resolution for 'auto' in view scope, or null when zoomed out past the first threshold. */
function autoResForView() {
  const z = view.map.getZoom();
  let res = null;
  for (const [r, minz] of Object.entries(cfg.hex.auto_zoom)) if (z >= minz && cfg.hex.resolutions.includes(+r)) res = Math.max(res ?? 0, +r);
  return res;
}
function autoResForUnit(u) {
  const max = cfg.hex.auto_max_cells || 90000;
  for (const r of [...cfg.hex.resolutions].sort((a, b) => b - a)) if ((u.h8 || 0) / 7 ** (8 - r) <= max) return r;
  return cfg.hex.resolutions[0];
}

/** ctx.busy: how many updates of the map are under way (prefetch.js waits for them). */
function working(p) {
  ctx.busy = (ctx.busy || 0) + 1;
  return p.finally(() => { ctx.busy -= 1; });
}

/**
 * Load the hexagons the map should show. A resolution the viewer picks (H6, H7, H8) is always the one drawn, for any
 * place and for the whole country, wherever the variable is published at it; `hex.auto_max_cells`, `auto_zoom` and
 * `max_cells_view` only steer the Auto setting. moved: only the map's position changed.
 */
function updateCells(moved = false) { return working(cellsNow(moved)); }
async function cellsNow(moved) {
  const t = ++cellTok;
  const st = S.get();
  rt.notice = '';
  if (st.res === 'off') { ctx.cs = null; rt.hexHint = ''; rt.shownRes = null; return recolour(); }
  const lens = lensOf(st);
  rt.unitOnly = unitOnly(lens);
  if (rt.unitOnly) { ctx.cs = null; rt.shownRes = null; rt.hexHint = 'no hexagons for this variable · AC and PC results'; return recolour(); }
  const useView = st.scope === 'view' || !st.sel;
  let res; let cs = null;
  const fallback = (r) => { let x = r; while (x > cfg.hex.resolutions[0] && !resAvailable(lens, x)) x--; if (x !== r) rt.notice = `${lens.label}${lens.year ? ` ${periodLabel(lens.year, false, lens.series.period)}` : ''} is published down to H${x}`; return x; };
  const viewRes = useView ? (st.res === 'auto' ? autoResForView() : st.res) : null;
  if (useView && viewRes == null) rt.notice = 'zoom in for hexagons';
  if (useView && viewRes != null) {
    res = fallback(viewRes);
    const bb = viewBBox();
    // estimate from the chunks that actually exist (sea and neighbours have none)
    const m = await manifest(res);
    const est = (await chunksFor(res, bb)).length * (m.n / m.parents.length);
    const auto = st.res === 'auto';
    let r = res; let n = est;
    while (auto && SCOPE.env && !st.sel && n > cfg.hex.max_cells_view && r > cfg.hex.resolutions[0] && resAvailable(lens, r - 1)) { r--; n /= 7; }
    if (!auto || n <= cfg.hex.max_cells_view) {
      if (r !== res) rt.notice = `zoom in for H${res}`;
      res = r;
      if (t === cellTok) toast(`Loading H${res} hexagons…`, { spin: true });
      cs = await cellSet(res, bb, { clip: viewBBox(0.15), reuse: ctx.cs });
    } else rt.notice = st.sel ? 'zoom in to see all · showing selection' : `zoom in for H${res}`;
  }
  if (!cs && st.sel) {
    const u = unit(st.sel);
    res = fallback(st.res === 'auto' ? autoResForUnit(u) : st.res);
    toast(`Loading H${res} hexagons for ${esc(u.name)}…`, { spin: true });
    cs = await cellSet(res, u.bbox, { filter: { field: LEVEL_FIELD[st.sel.level], id: st.sel.id }, reuse: ctx.cs });
  }
  if (t !== cellTok) return;
  toast('');
  const same = moved && !!cs && cs === ctx.cs && cs === view.hexCs; // a large set that already covers the new position
  ctx.cs = cs;
  rt.shownRes = cs ? cs.res : null;
  if (cs && !cs.n && st.sel) rt.notice = `no H${cs.res} cell has its centre in ${unit(st.sel).name}; try a finer level`;
  rt.hexHint = cs && cs.n ? `H${cs.res} · ${cs.n.toLocaleString('en-IN')} cell${cs.n === 1 ? '' : 's'}` : rt.notice;
  if (cs && cs.n && rt.notice) rt.hexHint = `H${cs.res} · ${cs.n.toLocaleString('en-IN')} · ${rt.notice}`;
  if (!same) await recolour();
}
let cellTimer;
let onlyMoved = true; // every call waiting on the timer came from a map move
const updateCellsSoon = (ms = 200, moved = false) => {
  clearTimeout(cellTimer);
  onlyMoved &&= moved;
  cellTimer = setTimeout(() => {
    const m = onlyMoved;
    onlyMoved = true;
    const t = cellTok + 1;
    updateCells(m).catch((e) => { console.error(e); if (t === cellTok) toast('The hexagons could not be loaded. Check the connection and try again.', { ttl: 6000 }); });
  }, ms);
};

// ---- colouring ------------------------------------------------------------------------------------
let colTok = 0;
let ver = 0;

function inSelMask(cs, st) {
  if (!st.sel) return null;
  const field = LEVEL_FIELD[st.sel.level];
  if (cs.maskOf?.field === field && cs.maskOf.id === st.sel.id) return cs.maskOf.m; // the same place as before
  const f = cs[field];
  const id = st.sel.id;
  const m = new Uint8Array(cs.n);
  for (let i = 0; i < m.length; i++) m[i] = f[i] === id ? 1 : 0;
  cs.maskOf = { field, id, m };
  return m;
}

/** The colour scale of a set, kept while nothing it depends on changes. */
let bulkScale = null;
function hexScale(vals, cs, lens, st, mask) {
  if (vals.partial) return makeScale(vals, cs, lens, st, mask); // a file did not load: worked out again next time
  const key = JSON.stringify([lens.id, lens.year, lens.mode, lens.from, lens.density, st.scale, mask ? st.sel : null]);
  if (bulkScale?.cs !== cs || bulkScale.key !== key) bulkScale = { cs, key, sc: makeScale(vals, cs, lens, st, mask) };
  return bulkScale.sc;
}

function makeScale(vals, cs, lens, st, mask) {
  const ramp = rampFor(lens);
  if (lens.categorical || lens.fixedBreaks) return scaleFromValues(vals, lens, ramp); // same in every scale mode
  if (st.scale === 'india') {
    const b = indiaBreaks(lens, cs.res);
    if (b) return scaleFromBreaks(b, lens, ramp, indiaRange(lens, cs.res));
  }
  let pool = vals;
  if (mask) {
    let n = 0;
    for (let i = 0; i < mask.length; i++) n += mask[i];
    if (n < mask.length) { pool = new Float32Array(n); for (let i = 0, j = 0; i < mask.length; i++) if (mask[i]) pool[j++] = vals[i]; }
  }
  return scaleFromValues(pool, lens, ramp) || scaleFromValues(vals, lens, ramp);
}

// No-data (NA) cells and units: faint grey on India; in a team environment a pale tone, hatched up close
// (map/bulkhex.js), so it never reads as a party's grey ("Others")
const NA_TONE = SCOPE.env ? { rgb: [236, 233, 226], k: 0.8 } : { rgb: [128, 128, 128], k: 0.75 };
const naCss = (opacity) => `rgba(${NA_TONE.rgb.join(', ')}, ${(opacity * NA_TONE.k).toFixed(3)})`;
/** The no-data class's name, the same in the legend and the tooltip. */
const naText = (lens) => ctx.poc?.naText?.(lens) || lens.naLabel || (SCOPE.env && lens.states ? 'No booth data' : 'No data (NA)');

/**
 * RGBA per cell. drawn (optional): {na: NA cells drawn, present: category codes drawn} for the legend;
 * hatch (optional): collects the NA cells of the selection (team environments hatch them).
 */
function fills(vals, sc, cs, st, mask, naAcs, hatch, drawn) {
  const n = cs.n;
  const px = new Uint32Array(n); // one colour per cell, written as one number (red, green, blue, opacity in memory order)
  const word = (c, a) => new Uint32Array(Uint8Array.of(c[0], c[1], c[2], a).buffer)[0];
  const a1 = Math.round(st.opacity * 255);
  const a0 = Math.round(st.opacity * 255 * 0.32);
  const rgb = sc ? sc.colors.map((c) => (c ? rgba(c) : null)) : []; // one per class or category
  const nk = rgb.length;
  const faint = (k, a) => (sc.faintFirst && k === 0 && sc.breaks.length ? Math.round(a * 0.3) : a);
  const has = Uint8Array.from(rgb, (c) => (c ? 1 : 0));
  const seen = new Uint8Array(nk);
  // the colour of each class inside the selection, then outside it
  const inside = Uint32Array.from(rgb, (c, k) => (c ? word(c, faint(k, a1)) : 0));
  const outside = Uint32Array.from(rgb, (c, k) => (c ? word(c, faint(k, a0)) : 0));
  const na1 = word(NA_TONE.rgb, Math.round(a1 * NA_TONE.k));
  const na0 = word(NA_TONE.rgb, Math.round(a0 * NA_TONE.k));
  const cat = !!sc?.cat;
  const br = Float64Array.from((!cat && sc?.breaks) || []);
  const nb = br.length;
  const v = vals && sc ? vals : null;
  const flag = vals?.na || null;
  for (let i = 0; i < n; i++) {
    if (v) {
      const x = v[i];
      if (x - x === 0) { // a finite number
        let k = 0;
        if (cat) k = x;
        else while (k < nb && x >= br[k]) k++; // the class, as scales.js classIndex
        if (k < nk && has[k]) { seen[k] = 1; px[i] = mask && !mask[i] ? outside[k] : inside[k]; continue; }
      }
    }
    // NA (the cell's flag, or its AC's booth data incomplete) (other missing cells stay clear)
    if ((flag && flag[i]) || (naAcs && naAcs.has(cs.a[i]))) {
      px[i] = mask && !mask[i] ? na0 : na1;
      if (hatch && (!mask || mask[i])) hatch.push(i);
      if (drawn) drawn.na++;
    }
  }
  if (drawn && cat) seen.forEach((on, k) => { if (on) drawn.present.add(k); });
  return new Uint8Array(px.buffer);
}

function elevations(vals, sc, cs) {
  const k = { 6: 2.6, 7: 1.5, 8: 1 }[cs.res] || 1;
  const e = new Float32Array(cs.n);
  for (let i = 0; i < cs.n; i++) e[i] = Number.isFinite(vals[i]) ? 30 + position(vals[i], sc) * cfg.hex.extrude_scale * k : 0;
  return e;
}

/** A unit-only series (AC/PC results): no hexagon files; the map draws its units. */
const unitOnly = (lens) => !lens.none && !!lens.series.unit_levels;
/** State ids of a state-scoped (election) lens, or null. */
const scopedStates = (lens) => (lens.states ? new Set(U.state.filter((u) => lens.states.includes(u.key)).map((u) => u.id)) : null);
const scopeName = (lens) => { const ns = U.state.filter((u) => lens.states.includes(u.key)).map((u) => u.name); return ns.length > 3 ? `${ns.length} states` : ns.join(' and '); };

/** ACs whose missing cells are drawn grey for this lens (incomplete booth data), or null. */
function naAcsOf(lens) {
  const extra = ctx.poc?.naAcs?.(lens) || null; // team environments (js/poc): seats a party did not contest in both elections
  const by = lens.naLabel && lens.series.na_acs;
  if (!by) return extra;
  const ids = [...(by[String(lens.year)] || []), ...(lens.mode === 'change' ? by[String(lens.from)] || [] : []), ...(extra || [])];
  return ids.length ? new Set(ids) : null;
}

/** Colour one view: hexes if drawn, otherwise the unit choropleth. */
async function paint(v, lens, st) {
  const cs = ctx.cs;
  const mask = cs ? inSelMask(cs, st) : null;
  const scoped = lens.none ? null : scopedStates(lens);
  const vals = cs && !lens.none ? await hexValues(cs, lens) : null;
  const uvals = !lens.none && (!vals) ? await unitValues(st.level, lens, U) : null;
  return (shared) => {
    let sc = null;
    let scopeLabel = '';
    let coverage = null;
    if (vals) {
      let fin = 0; let n = 0;
      const inScope = scoped ? Uint8Array.from(U.state, (u) => (scoped.has(u.id) ? 1 : 0)) : null; // by state id
      for (let i = 0, s = cs.s; i < cs.n; i++) if ((!mask || mask[i]) && (!inScope || inScope[s[i]])) { n++; if (vals[i] - vals[i] === 0) fin++; }
      coverage = { fin, n, scoped: scoped ? scopeName(lens) : '' };
      sc = shared || hexScale(vals, cs, lens, st, mask);
      scopeLabel = st.sel ? unit(st.sel).name : 'the hexagons in view';
      const naAcs = naAcsOf(lens);
      const hatch = SCOPE.env ? [] : null;
      const drawn = { na: 0, present: new Set() };
      const fill = fills(vals, sc, cs, st, mask, naAcs, hatch, sc ? drawn : null);
      // the legend lists what is drawn: the NA swatch only with NA cells, categories only with cells of theirs
      if (sc && !shared) { sc.na = drawn.na ? naText(lens) : ''; sc.present = sc.cat ? drawn.present : null; } // a shared scale keeps the main map's
      v.setHexes({ cs, fill, elev: st.threeD ? elevations(vals, sc, cs) : null, threeD: st.threeD, lines: st.hexLines, version: ++ver, hatch, cat: !!sc?.cat });
      if (st.threeD && cs.bulk && !v.hexSolid && rt.flatFor !== cs) {
        rt.flatFor = cs;
        toast('Too many hexagons to stand up in 3D, so they are drawn flat: zoom in, pick a place or a larger hexagon size', { ttl: 6000 });
      }
      v.setUnitColours(st.level, null);
    } else {
      v.setHexes({ cs, fill: cs && mask ? outlineFill(cs, mask) : null, elev: null, threeD: false, lines: true, version: ++ver });
      if (uvals) {
        const ramp = rampFor(lens);
        const stId = st.sel ? (st.sel.level === 'state' ? st.sel.id : unit(st.sel).st) : -1;
        const pool = U[st.level].filter((u) => st.scale === 'india' || stId < 0 || u.st === stId || st.level === 'state').map((u) => uvals[u.id]);
        sc = shared || scaleFromValues(pool, lens, ramp);
        if (st.scale === 'india' && sc) sc.rel = false;
        scopeLabel = `${cfg.boundaries.levels[st.level].label}${stId >= 0 && st.level !== 'state' && st.scale !== 'india' ? ` in ${U.state[stId].name}` : scoped ? ` in ${scopeName(lens)}` : ` across ${SCOPE.name}`}`;
        const colours = new Map();
        // team environments: an election unit with no value has no booth data: drawn and listed as NA
        const naUnits = SCOPE.env && sc && lens.states ? U[st.level].filter((u) => (!scoped || scoped.has(st.level === 'state' ? u.id : u.st)) && (!Number.isFinite(uvals[u.id]) || !!ctx.poc?.naUnit?.(lens, st.level, u))) : [];
        const present = new Set();
        if (sc) U[st.level].forEach((u) => { const c = colourOf(uvals[u.id], sc); if (c) { colours.set(u.id, c); present.add(uvals[u.id]); } });
        for (const u of naUnits) colours.set(u.id, naCss(1));
        if (sc && !shared) { sc.na = naUnits.length ? naText(lens) : ''; sc.present = sc.cat ? present : null; }
        v.setUnitColours(st.level, colours);
      } else v.setUnitColours(st.level, null);
    }
    return { sc, scopeLabel, coverage };
  };
}

function outlineFill(cs, mask) {
  // Outline-only mode in "everything in view": faintly shade the selected place's cells.
  const out = new Uint8Array(cs.n * 4);
  for (let i = 0; i < cs.n; i++) if (mask[i]) { out[4 * i] = 242; out[4 * i + 1] = 196; out[4 * i + 2] = 109; out[4 * i + 3] = 34; }
  return out;
}

function recolour() { return working(coloursNow()); }
async function coloursNow() {
  const t = ++colTok;
  const st = S.get();
  const lens = lensOf(st);
  const applyMain = await paint(view, lens, st);
  let applyCmp = null;
  if (ctx.cview && st.compare) {
    const c = st.compare;
    const lens2 = c.kind === 'year' ? lensOf(st, { year: +c.value }) : c.kind === 'variable' ? lensOf(st, { var: c.value, mode: 'value', density: false }) : lens;
    applyCmp = await paint(ctx.cview, lens2, st);
    rt.cmpLens = lens2;
  }
  if (t !== colTok) return;
  const { sc, scopeLabel, coverage } = applyMain();
  // comparing years: one shared scale so colours mean the same on both sides
  rt.cmpSc = applyCmp ? applyCmp(st.compare.kind === 'year' ? sc : null).sc : null;
  rt.legend = { sc, lens, scopeLabel, coverage, scopeName: !lens.none && lens.states ? scopeName(lens) : '' };
  applyBooths();
  hexLabels?.update();
  updateLegend();
  renderPanel();
}

// ---- names of hexagons ---------------------------------------------------------------------------
// drawn on the map by map/hexlabels.js, loaded when the Labels menu's switch is first on
let hexLabels = null;
let labelsP = null;
async function showHexNames() {
  if (S.get().hexNames && !labelsP) labelsP = import('./map/hexlabels.js').then((m) => { hexLabels = new m.HexLabels(ctx, views); ctx.hexLabels = hexLabels; });
  await labelsP;
  hexLabels?.update();
  ctx.act.namesHint?.();
}

/** Its name for the hover text; its file is loaded when the pointer rests on a hexagon, and the name then added. */
let nameTimer;
function hexTipName(i) {
  clearTimeout(nameTimer);
  const set = namesOfState(ctx.cs.s[i]);
  if (!set) return '';
  const id = ctx.cs.id(i);
  const line = (n) => (n ? `<div class="t2 hx-name">${esc(n.full)}</div>` : '');
  const now = nameNow(set, id);
  if (now === undefined) {
    nameTimer = setTimeout(() => loadNames(set, [id]).then(() => {
      const at = $('#tip [data-hx]');
      if (at?.dataset.hx === id && !$('#tip .hx-name')) at.insertAdjacentHTML('beforebegin', line(nameNow(set, id)));
    }).catch(() => {}), 150);
  }
  return line(now);
}

// ---- booth pins and catchments ----------------------------------------------------------------------
const AC_BY_NO = new Map(U.ac.map((a) => [`${U.state[a.st]?.key}|${a.no}`, a]));
const acOf = (stateKey, no) => AC_BY_NO.get(`${stateKey}|${no}`) || null;
/** An election whose AC numbers are the website's ACs (config booths: keyed false = another seat map, e.g. Assam's 2023 seats). */
const keyedEl = (el) => !!el && el.keyed !== false;
// AC names of elections on other seats, from their detail files: `${election}|${ac}` -> name (null while loading)
const seatNames = new Map();
function seatName(el, no) {
  const k = `${el.id}|${no}`;
  if (!seatNames.has(k)) {
    seatNames.set(k, null);
    detailFor(el, no).then((d) => seatNames.set(k, d?.ac_name || null));
  }
  return seatNames.get(k);
}
const curStateKey = () => (rt.curState >= 0 ? U.state[rt.curState]?.key : null);

/** Pins and catchments on both maps, coloured like the hexagons (compare side: its own lens). */
function applyBooths() {
  const st = S.get();
  const lens = lensOf(st);
  const bv = boothView(st, lens, curStateKey());
  const shown = rt.booth?.el?.id;
  rt.booth = bv;
  if (bv?.el?.id !== shown) renderLens();   // the Layers panel names the election: it was drawn before this one was known
  views().forEach((v, i) => {
    const l = i === 0 ? lens : rt.cmpLens || lens;
    const bvi = i === 0 ? bv : boothView(st, l, curStateKey());
    v.setBooths(bvi ? { ...bvi, colour: boothColour(bvi.el, l, i === 0 ? rt.legend?.sc : rt.cmpSc || rt.legend?.sc), opacity: st.opacity, minzoom: boothMinZoom() } : null);
  });
  highlightBooths();
  updateAcDetailSoon();
}

/** Selected location: a catchment's own; a booth's from its detail file (fetched once). */
async function selectedLoc(st) {
  const b = st.booth;
  if (!b) return null;
  if (b.k === 'c') return b.id;
  if (rt.boothSel?.uid === b.id && rt.boothSel.el === b.el) return rt.boothSel.loc;
  const d = await detailFor(electionById(b.el), b.ac);
  const row = d?.booth.get(b.id);
  rt.boothSel = { el: b.el, uid: b.id, loc: row ? row.loc : null };
  return rt.boothSel.loc;
}

function highlightBooths() {
  const st = S.get();
  selectedLoc(st).then((sel) => {
    const cur = S.get();
    const selLoc = cur.booth && rt.booth && cur.booth.el === rt.booth.el.id ? sel : null;
    views().forEach((v) => v.setBoothHighlight(rt.boothHover ?? null, selLoc));
  });
}

// detailed AC outlines in view (the national AC layer is simplified to ~90 m)
const acdCache = new Map();
let acdTimer;
const updateAcDetailSoon = () => { clearTimeout(acdTimer); acdTimer = setTimeout(updateAcDetail, 300); };
async function updateAcDetail() {
  const bv = rt.booth;
  // not under the pins of an election on other seats: the website's AC outlines are not its ACs
  const on = bv && keyedEl(bv.el) && (bv.pins || bv.catchMode !== 'off') && view.map.getZoom() >= 11.5;
  if (!on) { views().forEach((v) => v.setAcDetail([])); return; }
  const b = view.map.getBounds();
  const st = U.state.find((u) => u.key === bv.el.state);
  const ids = U.ac.filter((a) => a.st === st?.id && a.bbox[0] <= b.getEast() && a.bbox[2] >= b.getWest() && a.bbox[1] <= b.getNorth() && a.bbox[3] >= b.getSouth()).slice(0, 80).map((a) => a.id);
  const feats = (await Promise.all(ids.map((id) => {
    if (!acdCache.has(id)) {
      acdCache.set(id, xfetch(`data/detail/ac/${id}.json?v=${cfg.version}`).then((r) => (r.ok ? r.json() : null))
        .then((g) => (g ? { type: 'Feature', id, properties: {}, geometry: g } : null)).catch(() => null));
    }
    return acdCache.get(id);
  }))).filter(Boolean);
  if (rt.booth === bv) views().forEach((v) => v.setAcDetail(feats));
}

/** Booth and catchment hover text. */
function boothTip(kind, f) {
  const bv = rt.booth;
  const el = bv.el;
  const p = f.properties;
  // the AC's name: the website's AC of that number, or (an election on other seats) its own from the detail file
  const acName = keyedEl(el) ? acOf(el.state, p.ac_no)?.name : seatName(el, p.ac_no);
  const lens = lensOf(S.get());
  const col = boothColour(el, lens, rt.legend?.sc);
  let val = '';
  if (col.kind === 'field' && p[col.field] != null) {
    const x = (p[col.field] + (col.plus ? p[col.plus] ?? 0 : 0)) / col.factor;
    val = `${esc(lens.label)}: <b>${col.field === 'margin_pm' ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)} pp` : `${(x * 100).toFixed(1)}%`}</b>`;
  } else if (col.kind === 'bloc') {
    const l = col.label(p);
    val = l ? `Leading alliance: <b>${esc(l)}</b>` : 'No votes';
  } else {
    const c = leadAt(el, p);
    val = c ? `Leading: <b>${esc(c.label)}</b>` : 'No votes';
  }
  const head = kind === 'pin'
    ? `<div class="t1">Booth ${esc(p.booth)}</div><div class="t2">${acName ? esc(acName) : `AC ${p.ac_no}`} · ${p.n_booths > 1 ? `${p.n_booths} booths here` : 'one booth here'}</div>`
    : `<div class="t1">Polling location${p.pop === 0 ? ' · empty land' : ''}</div><div class="t2">${acName ? esc(acName) : `AC ${p.ac_no}`} · area its booths serve</div>`;
  return `${head}<div class="t3">${val}</div><div class="t2">${esc(el.state_name)} ${esc(el.label)}</div>`;
}

const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Which part of the booth layers is under the pointer, in pick order (null: none). */
function boothTarget(point, hexHit) {
  const bp = view.pickBooth(point, window.matchMedia('(pointer: coarse)').matches);
  if (bp.pin) return { kind: 'pin', f: bp.pin };
  if (bp.catch && (rt.booth?.catchMode === 'fill' || !hexHit)) return { kind: 'catch', f: bp.catch };
  return null;
}

// "current state": the selection's, else the clicked hexagon's, else the one at the view centre
let curTok = 0;
async function updateCurState() {
  const t = ++curTok;
  const st = S.get();
  let s = -1;
  if (st.sel) s = st.sel.level === 'state' ? st.sel.id : unit(st.sel).st;
  else if (st.hex) s = (await findCell(st.hex).catch(() => null))?.s ?? -1;
  else if (view.map.getZoom() >= 5) {
    const c = view.map.getCenter();
    s = (await findCell(h3.latLngToCell(c.lat, c.lng, 6)).catch(() => null))?.s ?? -1;
  }
  if (t !== curTok || s === rt.curState) return;
  rt.curState = s;
  applyBooths();
  renderLens();
  renderPanel();
}

// ---- selection ------------------------------------------------------------------------------------
async function showSelection() {
  const st = S.get();
  if (!st.sel) { views().forEach((v) => v.setSelection(null, false)); return; }
  const { level, id } = st.sel;
  await ensureGeo(level);
  const f = outlineOf(level, id);
  rt.selFeat = f;
  views().forEach((v) => v.setSelection(f, st.mask));
  xfetch(`data/detail/${level}/${id}.json?v=${cfg.version}`).then((r) => (r.ok ? r.json() : null)).then((geom) => {
    const cur = S.get().sel;
    if (geom && cur && cur.level === level && cur.id === id) {
      rt.selFeat = { type: 'Feature', id, properties: {}, geometry: geom };
      views().forEach((v) => v.setSelection(rt.selFeat, S.get().mask));
    }
  }).catch(() => {});
}

function select(level, id, { fly = true } = {}) {
  const st = S.get();
  const patch = { sel: { level, id }, hex: null, filter: '', limit: 50, panel: 'place' };
  if (level === 'state' && st.level === 'state') patch.level = rt.drill || 'ac';
  else if (level !== 'state' && st.level !== level) patch.level = level;
  if (level === 'state') patch.tab = (patch.level || st.level) === 'state' ? 'ac' : (patch.level || st.level);
  S.set(patch);
  if (fly) fit(U[level][id].bbox);
  if (isMobile()) $('#side').classList.remove('peek');
}

function clearSelection() {
  S.set({ sel: null, hex: null, panel: 'place', filter: '' });
  fit(HOME, { maxZoom: SCOPE.id ? 7 : 5 });
}

// ---- hex info (sidebar band) -------------------------------------------------------------------------
const hexInfoCache = new Map();
/**
 * The clicked hexagon: its units, and the featured series. When the map shows an election series,
 * also every series of that election (its group) for the year on the map.
 */
async function hexInfo(h3id) {
  const st = S.get();
  const lens = lensOf(st);
  const scoped = !lens.none && lens.states ? lens : null;
  const c = await findCell(h3id);
  const el = c ? electionFor(U.state[c.s]?.key, st, lens) : null;
  const key = `${h3id}|${scoped ? `${lens.id}|${lens.year}` : ''}|${el ? el.id : ''}`;
  if (hexInfoCache.has(key)) return hexInfoCache.get(key);
  if (!c) return null;
  const cs = { res: c.res, n: 1, parts: [{ c: c.chunk, idx: [c.i], at: 0, n: 1 }], area: h3.cellArea(h3id, 'km2') };
  const [lat, lng] = h3.cellToLatLng(h3id);
  let group = null;
  // an all-India layer: the figures of the hexagon's own state's Lok Sabha layers (none where it has no map)
  const own = scoped && lens.series.nation ? nationPart(lens.series, U.state[c.s]?.key, lens.year) : null;
  if (scoped && (!lens.series.nation || own)) {
    const gname = own ? own.group : lens.group;
    const ss = cfg.variables.filter((s) => s.group === gname && !s.nation && (s.res_years[String(c.res)] || []).includes(lens.year));
    const vals = await Promise.all(ss.map((s) => hexRaw(cs, s, lens.year)));
    group = { name: gname, year: lens.year, figs: ss.map((s, j) => ({ s, v: vals[j] ? vals[j][0] : NaN, year: lens.year })) };
  }
  // ... coloured by its seat's official result there: that result, named as the seat's (data/seatfill.js)
  const seat = scoped && lens.series.nation && !own ? await seatFigures(lens.series, lens.year, c) : null;
  const figs = (await Promise.all(cfg.featured.map(async (id) => {
    const s = seriesById(id);
    const ys = s.res_years[String(c.res)];
    if (!ys) return null;
    const y = ys.includes(s.default_year) ? s.default_year : ys[ys.length - 1];
    const v = await hexRaw(cs, s, y);
    return { s, v: v ? v[0] : NaN, year: y };
  }))).filter(Boolean);
  // the election in effect here (variable on the map, chip, or the latest): booths, electors, votes
  let elect = null;
  if (el && !(group && electionById(el.id)?.prefix && lens.id.startsWith(el.prefix))) {
    const ss = ['booths', 'electors', 'votes'].map((b) => seriesById(`${el.prefix}${b}`)).filter((s) => s && (s.res_years[String(c.res)] || []).includes(el.year));
    const vals = await Promise.all(ss.map((s) => hexRaw(cs, s, el.year)));
    elect = { el, figs: ss.map((s, j) => ({ s, v: vals[j] ? vals[j][0] : NaN, year: el.year })) };
  }
  const info = { ...c, area: cs.area, lat, lng, figs, group, elect, seat };
  hexInfoCache.set(key, info);
  return info;
}

async function goToHex(h3id, outside = '') {
  if (outside && SCOPE.env) { // of a state this environment does not cover: the view of India, with the state and the hexagon chosen
    const res = h3.getResolution(h3id);
    switchEnv('', { sel: `state:${outside}`, hex: { id: h3id, res, at: [{ 6: 9.5, 7: 11.5, 8: 13.5 }[res], ...h3.cellToLatLng(h3id).map((x) => +x.toFixed(5))] } });
    return;
  }
  const c = await findCell(h3id);
  if (!c) { toast(`That hexagon is not in this dataset (H6–H8 cells inside ${SCOPE.name} only)`, { ttl: 4000 }); return; }
  const lvl = c.a >= 0 ? 'ac' : c.d >= 0 ? 'district' : 'state';
  const id = lvl === 'ac' ? c.a : lvl === 'district' ? c.d : c.s;
  const [lat, lng] = h3.cellToLatLng(h3id);
  const zoom = { 6: 9.5, 7: 11.5, 8: 13.5 }[c.res];
  // the whole website locked: a hexagon of a state a team environment covers opens there, still selected
  const to = !SCOPE.env && SCOPE.locked ? routeFor(U.state[c.s]?.key, cfg.environments) : null;
  if (to) { switchEnv(to.id, { sel: `${lvl}:${U[lvl][id].key}`, hex: { id: h3id, res: c.res, at: [zoom, +lat.toFixed(5), +lng.toFixed(5)] } }); return; }
  S.set({ res: c.res });
  select(lvl, id, { fly: false });
  S.set({ hex: h3id });
  view.map.flyTo({ center: [lng, lat], zoom });
}

// ---- compare (swipe) --------------------------------------------------------------------------------
async function setCompare(on) {
  const mapB = $('#mapB');
  if (on && !ctx.cview) {
    mapB.hidden = false;
    const c = view.map.getCenter();
    const cv = new MapView('mapB', { cfg, vs, interactive: false, view: { center: [c.lng, c.lat], zoom: view.map.getZoom(), pitch: view.map.getPitch() } });
    await cv.ready;
    if (!S.get().compare) { cv.map.remove(); mapB.hidden = true; return; } // switched off while it loaded
    ctx.cview = cv; // only once its layers exist: views() feeds every update to it from here on
    for (const [level, text] of Object.entries(ctx.geo)) ctx.cview.setBoundaryData(level, text);
    mirror();
    view.map.on('move', syncCompare);
    $('#swipe').hidden = false;
    positionSwipe();
    recolour();
  } else if (!on && ctx.cview) {
    view.map.off('move', syncCompare);
    ctx.cview.map.remove();
    ctx.cview = null;
    mapB.hidden = true;
    $('#swipe').hidden = true;
  }
}
function syncCompare() {
  if (!ctx.cview) return;
  const m = view.map;
  ctx.cview.map.jumpTo({ center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() });
}
function positionSwipe() {
  const st = S.get();
  const pct = st.comparePos * 100;
  $('#mapB').style.clipPath = `inset(0 0 0 ${pct}%)`;
  $('#swipe').style.left = `${pct}%`;
  const bar = $('#compareBar');
  bar.style.left = `calc(${pct}% + ${(100 - pct) / 2}% )`;
  bar.style.transform = 'translateX(-50%)';
}
function mirror() {
  const cv = ctx.cview;
  if (!cv) return;
  const st = S.get();
  const bmId = st.compare?.kind === 'basemap' ? st.compare.value : st.basemap;
  cv.setBasemap(cfg.basemaps.find((b) => b.id === bmId) || cfg.basemaps[0]);
  cv.setOverlays(effectiveOverlays(st, bmId));
  cv.setLevel(st.level, st.stateLines, st.lines);
  cv.setFillOpacity(st.opacity);
  cv.setLineWidths(st.lw);
  cv.setLineScale(st.lineScale);
  cv.setLabels(U[st.level], cfg.boundaries.levels[st.level].label_minzoom, st.labels);
  cv.setSelection(st.sel ? rt.selFeat : null, st.mask);
  cv.setHexSelection(st.hex);
  hexLabels?.mirror(cv);
}

// ---- basemap / overlays ---------------------------------------------------------------------------
function effectiveOverlays(st, bmId) {
  const off = cfg.basemaps.find((b) => b.id === bmId)?.overlays_off || [];
  return st.overlays.filter((o) => !off.includes(o));
}

// ---- actions used by UI modules ------------------------------------------------------------------
ctx.act = {
  select, clearSelection, goToHex, hexInfo, toast, acOf,
  // seats: for an AC's, PC's or district's own figures. An election on other seats (keyed false) has none, so unless
  // it is on the map or chosen, the state's latest election on the website's seats stands in for it
  electionHere: (stateId, seats = false) => {
    const key = U.state[stateId]?.key; const st = S.get(); const lens = lensOf(st);
    const el = electionFor(key, st, lens);
    if (!seats || !el || keyedEl(el) || electionOfLens(lens)?.id === el.id || st.bel === el.id) return el;
    return electionsOf(key).filter(keyedEl).pop() || el;
  },
  /** Pick a variable; one of another state (elections) flies there. */
  pickVar(id) {
    const st = S.get();
    S.set({ var: id, mode: 'value', density: false });
    const s = seriesById(id);
    if (s?.unit_levels && !s.unit_levels.includes(st.level)) { // results: to the AC (Assembly) or PC (Lok Sabha) level
      const ls = cfg.results?.elections.find((e) => e.key === s.results)?.house === 'LS';
      S.set({ level: ls && s.unit_levels.includes('pc') ? 'pc' : s.unit_levels[0] });
    }
    if (!s?.states?.length || s.nation) return; // an all-India layer (data/nation.js) keeps the view
    const ids = U.state.filter((u) => s.states.includes(u.key)).map((u) => u.id);
    if (!ids.length || ids.includes(rt.curState)) return;
    if (st.sel) select('state', ids[0]);
    else fit(U.state[ids[0]].bbox);
  },
  /** An election chip: with an election variable on the map, the same measure in that election. */
  pickElection(id) {
    const el = electionById(id);
    const st = S.get();
    const lens = lensOf(st);
    if (!el) return;
    if (!lens.none && lens.states && lens.series.menu) {
      const cur = cfg.booths.elections.find((e) => e.prefix && lens.id.startsWith(e.prefix));
      const bare = cur ? lens.id.slice(cur.prefix.length) : '';
      const same = seriesById(`${el.prefix}${bare}`);
      const next = same && same.years.includes(el.year) ? same : seriesById(`${el.prefix}lead`);
      if (next) { S.set({ var: next.id, year: el.year, bel: id }); return; }
    }
    // no election on the map: the chip picks the election (layers stay as switched) and flies there
    S.set({ bel: id });
    const target = U.state.find((u) => u.key === el.state);
    if (target && target.id !== rt.curState) { if (st.sel) select('state', target.id); else fit(target.bbox); }
  },
  selectBooth(el, k, id, ac) { S.set({ booth: { el, k, id: +id, ac: +ac }, hex: null, panel: 'place' }); if (isMobile()) $('#side').classList.remove('peek'); },
  prefetchYear(y) {
    const st = S.get();
    if (ctx.cs) hexValues(ctx.cs, lensOf(st, { year: y })).catch(() => {});
  },
  async tool(id) {
    const st = S.get();
    const m = view.map;
    if (id === 'zin') m.zoomIn();
    else if (id === 'zout') m.zoomOut();
    else if (id === 'home') clearSelection();
    else if (id === 'full') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.(); }
    else if (id === '3d') S.set({ threeD: !st.threeD });
    else if (id === 'compare') { const k = (lensOf(st).years || []).length >= 2 ? 'year' : 'basemap'; S.set({ compare: st.compare ? null : { kind: k, value: defaultCompareValue(k, st) } }); }
    else if (id === 'png') {
      toast('Preparing image…', { spin: true });
      const lens = lensOf(st);
      const place = st.sel ? unit(st.sel).name : SCOPE.name;
      await (await EX()).png(ctx, { title: lens.none ? place : `${place}: ${lens.title}`, subtitle: [lens.none ? 'Boundaries' : lens.unitLabel || (lens.format === 'pct' ? '%' : ''), ctx.cs ? `H${ctx.cs.res} hexagons` : '', new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }), lens.none ? '' : lens.markNote || ''].filter(Boolean).join(' · ') });
      toast('');
    } else if (id === 'locate') locate();
    else if (id === 'measure') S.set({ measuring: !st.measuring });
    else if (id === 'north') m.easeTo({ bearing: 0, pitch: st.threeD ? (cfg.hex.pitch_3d ?? 52) : 0, duration: 600 });
  },
  run(action, data, btn) {
    const st = S.get();
    if (action === 'zoom' && st.sel) fit(unit(st.sel).bbox);
    else if (action === 'copy') copyText(location.href, 'Link copied', btn);
    else if (action === 'copyhex') copyText(st.hex, 'Hexagon ID copied', btn);
    else if (action === 'copyname') copyText(`${nameAt(st.hex)?.full ?? ''}\t${st.hex}`, 'Name and hexagon ID copied', btn); // two columns in a spreadsheet
    else if (action === 'copycoord') {
      const text = plainLatLng(+data.lng, +data.lat);
      copyText(text, `Copied ${text}`, btn);
    }
    else if (action === 'closehex') S.set({ hex: null, here: null });
    else if (action === 'closebooth') S.set({ booth: null });
    else if (action === 'booth') ctx.act.selectBooth(data.el, data.k, data.id, data.ac);
    else if (action === 'more') S.set({ limit: 100000 });
    else if (action === 'pin' && st.sel) {
      const key = `${st.sel.level}:${st.sel.id}`;
      S.set({ pinned: st.pinned.includes(key) ? st.pinned.filter((p) => p !== key) : [...st.pinned, key].slice(-8) });
    } else if (action === 'unpin') S.set({ pinned: st.pinned.filter((p) => p !== data.pin) });
    else if (action === 'compare') S.set({ panel: 'compare' });
    else if (action === 'back') S.set({ panel: 'place' });
    else if (action === 'about') S.set({ panel: 'about' });
    else if (action === 'csv' && rt.list) {
      const { level, rows, lens } = rt.list;
      const cat = lens.categorical; // categorical lists are grouped by category, not ranked
      // shares are written as fractions (0–1), as stored; the header says so rather than "%"
      const unitCol = lens.format === 'pct' && !lens.pctChange ? (lens.mode === 'change' ? 'change in share, 0–1' : 'share, 0–1') : lens.unitLabel;
      EX().then((m) => m.csv(`${st.sel ? unit(st.sel).name : SCOPE.name}_${level}_${lens.id}`, [...(cat ? [] : ['rank']), 'name', 'number', 'state', 'key', `${lens.title}${unitCol ? ` (${unitCol})` : ''}`],
        rows.map((r, i) => [...(cat ? [] : [i + 1]), r.u.name, r.u.no ?? '', U.state[r.u.st]?.name ?? r.u.name, r.u.key, Number.isFinite(r.v) ? (cat ? lens.series.categories[r.v].label : r.v) : ''])));
    } else if (action === 'csvcompare' && rt.compareRows) {
      const { pins: ps, rows } = rt.compareRows;
      EX().then((m) => m.csv('pinned_places', ['variable', 'year', ...ps.map((p) => unit(p).name)], rows.map((r) => [r.s.label, periodLabel(r.y, false, r.s.period), ...r.vals.map((v) => (v == null ? '' : r.s.type === 'categorical' ? r.s.categories[v]?.label ?? '' : v))])));
    } else if (action === 'geojson') downloadHexes();
  },
};

const EXPORT_MAX = 500000; // cells in one downloaded file (about 250 MB): any state at H8 fits
function downloadHexes() {
  const st = S.get();
  const cs = ctx.cs;
  if (!cs || !cs.n) { toast('Turn on hexagons first', { ttl: 2500 }); return; }
  if (cs.n > EXPORT_MAX) { toast(`${cs.n.toLocaleString('en-IN')} hexagons are too many for one file: pick a place or a larger hexagon size`, { ttl: 5000 }); return; }
  const lens = lensOf(st);
  const mask = inSelMask(cs, st);
  Promise.all([hexValues(cs, lens), namesFor(cs, mask)]).then(([vals, names]) => {
    const feats = [];
    for (let i = 0; i < cs.n; i++) {
      if (mask && !mask[i]) continue;
      const id = cs.id(i);
      const ring = h3.cellToBoundary(id, true); ring.push(ring[0]);
      feats.push({
        type: 'Feature',
        properties: { h3_index: id, ...(names ? { hexagon_name: nameAt(id)?.full ?? null } : {}), resolution: cs.res, state: U.state[cs.s[i]]?.key ?? null, ac: U.ac[cs.a[i]]?.key ?? null, pc: U.pc[cs.p[i]]?.key ?? null, district: U.district[cs.d[i]]?.key ?? null, ...(vals ? { [lens.id + (lens.year ? `_${lens.year}` : '') + (lens.mode === 'change' ? `_change_from_${lens.from}` : '') + (lens.density ? '_per_km2' : '')]: Number.isFinite(vals[i]) ? vals[i] : null } : {}) },
        geometry: { type: 'Polygon', coordinates: [ring] },
      });
    }
    EX().then((m) => m.geojson(`${st.sel ? unit(st.sel).key : 'view'}_h${cs.res}`, { type: 'FeatureCollection', features: feats }));
  });
}

/** Load the names of a set's hexagons for a file; false when none of them is in a state with names. */
async function namesFor(cs, mask) {
  let any = false;
  const there = new Set();
  for (let i = 0; i < cs.n; i++) if (!mask || mask[i]) there.add(cs.s[i]);
  for (const set of nameSets().filter((x) => there.has(x.unit.id))) {
    const ids = [];
    for (let i = 0; i < cs.n; i++) if (cs.s[i] === set.unit.id && (!mask || mask[i])) ids.push(cs.id(i));
    if (!ids.length) continue;
    any = true;
    await loadNames(set, ids).catch(() => toast('The names of the hexagons could not be loaded: the file goes without them', { ttl: 5000 }));
  }
  return any;
}

/**
 * Find me: dot + accuracy circle, your H8 hexagon highlighted with the H7 cell around it, and the
 * hexagon card (AC / PC / district / state + values) in the sidebar. The boundary selection is
 * left alone. GPS first; if it times out, a quicker network-based fix.
 */
let locating = false;
function locate() {
  if (!navigator.geolocation) { toast('Location is not available in this browser', { ttl: 3500 }); return; }
  if (!window.isSecureContext) { toast('Location needs a secure (https) page', { ttl: 3500 }); return; }
  if (locating) return;
  locating = true;
  toast('Finding you…', { spin: true });
  manifest(8).catch(() => {}); // warm the lookup while the browser finds the position
  const done = () => { locating = false; };
  const onPos = async (p) => {
    const { latitude: lat, longitude: lng, accuracy } = p.coords;
    const h8 = h3.latLngToCell(lat, lng, 8);
    const c = await findCell(h8).catch(() => null);
    done();
    if (!c) { toast(`You seem to be outside ${SCOPE.name}`, { ttl: 3500 }); return; }
    const h7 = h3.cellToParent(h8, 7);
    S.set({ sel: null, hex: h8, here: { lat, lng, acc: accuracy, h7 }, panel: 'place' });
    const name = c.a >= 0 ? U.ac[c.a].name : c.d >= 0 ? U.district[c.d].name : U.state[c.s]?.name;
    toast(`You are in ${esc(name)}${accuracy > 1500 ? ` (accurate to about ${Math.round(accuracy / 1000)} km)` : ''}`, { ttl: 4500 });
    view.map.flyTo({ center: [lng, lat], zoom: Math.max(view.map.getZoom(), accuracy > 3000 ? 11 : 13.5), duration: 1400, padding: padding() });
    if (isMobile()) $('#side').classList.remove('peek');
  };
  const onErr = (e, retried) => {
    if (e.code === 3 && !retried) { // GPS timed out: try a faster, coarser fix
      navigator.geolocation.getCurrentPosition(onPos, (e2) => onErr(e2, true), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
      return;
    }
    done();
    const msg = { 1: 'Location is blocked. Allow it for this site in the browser settings.', 2: "Your position isn't available right now.", 3: 'Finding your position took too long. Try again.' }[e.code] || "Couldn't get your location.";
    toast(msg, { ttl: 5000 });
  };
  navigator.geolocation.getCurrentPosition(onPos, (e) => onErr(e, false), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}

// ---- map interaction ------------------------------------------------------------------------------
let hoverUnit = null;
/** What is under the pointer. While a new set of hexagons loads, the old ones are still drawn: they no longer answer. */
function pickAt(point, level) {
  const p = view.pick(point, level);
  if (p.hex != null && view.hexCs !== ctx.cs) p.hex = null;
  return p;
}
function wireMap() {
  const tip = $('#tip');
  const m = view.map;
  const place = (at) => {
    const box = m.getCanvas();
    const w = tip.offsetWidth; const h = tip.offsetHeight;
    tip.style.left = `${Math.min(at.x + 14, box.clientWidth - w - 8)}px`;
    tip.style.top = `${Math.min(at.y + 14, box.clientHeight - h - 8)}px`;
  };
  m.on('mousemove', (e) => {
    const st = S.get();
    if (st.measuring) return; // the ruler owns the pointer: no hover, no picking
    if (m.dragPan.isActive()) { if (!tip.hidden) place(e.point); return; } // the ground moves with the pointer: the hover text goes along
    const p = pickAt(e.point, st.level);
    const bt = boothTarget(e.point, p.hex != null);
    const hl = bt ? bt.f.properties.loc : null;
    if (hl !== (rt.boothHover ?? null)) { rt.boothHover = hl; highlightBooths(); }
    if (hoverUnit !== p.unit) { view.setUnitHover(st.level, hoverUnit, false); hoverUnit = p.unit; view.setUnitHover(st.level, hoverUnit, true); }
    m.getCanvas().style.cursor = bt || p.hex != null || p.unit != null ? 'pointer' : '';
    if (bt) {
      tip.innerHTML = boothTip(bt.kind, bt.f);
      tip.hidden = false;
      place(e.point);
      return;
    }
    if (p.hex == null && p.unit == null) { tip.hidden = true; return; }
    const lens = lensOf(st);
    let html = '';
    if (p.unit != null) {
      const u = U[st.level][p.unit];
      html += `<div class="t1">${esc(u.name)}</div><div class="t2">${cfg.boundaries.levels[st.level].one}${u.no != null ? ` ${u.no}` : ''}${st.level !== 'state' ? ` · ${esc(U.state[u.st]?.name)}` : ''}</div>`;
    }
    if (p.hex != null && ctx.cs) {
      html += `${hexTipName(p.hex)}<div class="t2" style="margin-top:3px" data-hx="${ctx.cs.id(p.hex)}">H${ctx.cs.res} · ${ctx.cs.id(p.hex)}</div>`;
      if (!lens.none) html += hexTipValue(p.hex, lens);
    } else if (p.unit != null && !lens.none) {
      unitValues(st.level, lens, U).then((vals) => {
        if (hoverUnit === p.unit && vals) {
          const na = SCOPE.env && lens.states && !Number.isFinite(vals[p.unit]) && rt.legend?.sc?.na;
          const extra = na ? `<div class="t3">${esc(na)}</div>` : `<div class="t3"><b>${fmtValue(vals[p.unit], lens)}</b> ${lens.unitLabel}</div>`;
          if (!tip.innerHTML.includes('t3')) tip.innerHTML += extra;
        }
      });
    }
    tip.innerHTML = html;
    tip.hidden = false;
    place(e.point);
  });
  m.getCanvas().addEventListener('mouseleave', () => {
    tip.hidden = true; view.setUnitHover(S.get().level, hoverUnit, false); hoverUnit = null; view.bulk?.setHover(-1);
    if (rt.boothHover != null) { rt.boothHover = null; highlightBooths(); }
  });

  m.on('zoomend', () => updateLegend()); // booth layers' "zoom in" hint
  m.on('click', (e) => {
    const st = S.get();
    if (st.measuring) return; // clicks add ruler points instead of selecting
    const p = pickAt(e.point, st.level);
    const inSel = p.hex != null && ctx.cs && (st.sel ? ctx.cs[LEVEL_FIELD[st.sel.level]][p.hex] === st.sel.id : p.unit == null || hexFirst());
    // pick order: pin, filled catchment, hexagon, outlined catchment, unit
    const bt = boothTarget(e.point, p.hex != null && inSel);
    if (bt) {
      const f = bt.f.properties;
      if (bt.kind === 'pin') rt.boothSel = { el: rt.booth.el.id, uid: f.uid, loc: f.loc };
      ctx.act.selectBooth(rt.booth.el.id, bt.kind === 'pin' ? 'b' : 'c', bt.kind === 'pin' ? f.uid : f.loc, f.ac_no);
      return;
    }
    if (p.hex != null && inSel) { S.set({ hex: ctx.cs.id(p.hex), booth: null }); if (isMobile()) $('#side').classList.remove('peek'); return; }
    if (st.booth) S.set({ booth: null });
    if (p.unit != null) {
      if (st.sel && st.sel.level === st.level && st.sel.id === p.unit) { if (st.hex) S.set({ hex: null }); return; }
      const home = stateFirst(st, p.unit);
      if (home != null) select('state', home); else select(st.level, p.unit);
    }
  });

  m.on('moveend', () => {
    const st = S.get();
    updateCurState();
    updateAcDetailSoon();
    if (st.res !== 'off' && (st.scope === 'view' || !st.sel)) updateCellsSoon(250, true);
    if (!st.sel) S.set({ view: [+m.getZoom().toFixed(2), +m.getCenter().lat.toFixed(4), +m.getCenter().lng.toFixed(4)] });
  });

  // swipe handle
  const grip = $('#swipe .swipe-grip');
  let dragging = false;
  const move = (x) => {
    const r = $('#stage').getBoundingClientRect();
    S.set({ comparePos: Math.min(0.95, Math.max(0.05, (x - r.left) / r.width)) });
  };
  grip.addEventListener('pointerdown', (e) => { dragging = true; grip.setPointerCapture(e.pointerId); });
  grip.addEventListener('pointermove', (e) => { if (dragging) move(e.clientX); });
  grip.addEventListener('pointerup', () => { dragging = false; });
}

/**
 * India: a click opens the state first, with the borders of the level on the map (its Lok Sabha seats) drawn in it;
 * the next click picks a seat. So from the whole country, and from one open state to another. A seat's neighbour across
 * a state border is picked as it is. Returns the state's id, or null where the click picks the unit under it.
 */
function stateFirst(st, id) {
  if (SCOPE.env || st.level === 'state') return null;
  const home = U[st.level][id]?.st;
  if (home == null || !U.state[home]) return null;
  return !st.sel || (st.sel.level === 'state' && st.sel.id !== home) ? home : null;
}

/**
 * With nothing selected, does a click on a hexagon open its card (else it selects the place under it)? Only once zoomed
 * in to the next resolution: the first clicks pick places, on India's map (a state) as on a state's environment.
 */
function hexFirst() {
  if (!SCOPE.env) return view.map.getZoom() >= (cfg.hex.auto_zoom?.[String(cfg.hex.resolutions[1])] ?? 6.6);
  const z0 = cfg.hex.auto_zoom?.[String(cfg.hex.resolutions[0])];
  const home = view.map.cameraForBounds([[HOME[0], HOME[1]], [HOME[2], HOME[3]]], { padding: homePadding() })?.zoom;
  if (home == null || z0 == null || home < z0) return true;
  const z1 = cfg.hex.auto_zoom?.[String(cfg.hex.resolutions[1])] ?? home + 1;
  return view.map.getZoom() >= Math.max(home + 1, z1);
}

// value cache for hex tooltips (main lens values of the current cells)
let tipVals = null;
function hexTipValue(i, lens) {
  if (!tipVals || tipVals.cs !== ctx.cs || tipVals.key !== JSON.stringify([lens.id, lens.year, lens.mode, lens.from, lens.density])) {
    const mine = { cs: ctx.cs, key: JSON.stringify([lens.id, lens.year, lens.mode, lens.from, lens.density]), vals: null };
    tipVals = mine;
    hexValues(ctx.cs, lens).then((v) => { mine.vals = v; }); // `mine`: another variable may be asked for by then
  }
  const v = tipVals.vals ? tipVals.vals[i] : null;
  if (tipVals.vals && ctx.poc?.naAcs?.(lens)?.has(ctx.cs.a[i])) return `<div class="t3">${esc(naText(lens))}</div>`;
  if (tipVals.vals && !Number.isFinite(v) && (tipVals.vals.na?.[i] || naAcsOf(lens)?.has(ctx.cs.a[i]))) return `<div class="t3">${esc(naText(lens))}</div>`;
  if (v == null) return '';
  // a hexagon coloured by its seat's official result (data/seatfill.js) says whose result it is
  const at = { s: ctx.cs.s[i], a: ctx.cs.a[i], p: ctx.cs.p[i] };
  const seat = Number.isFinite(v) && lens.series?.nation && (seatBehind(lens.series, lens.year, at) || (lens.mode === 'change' && seatBehind(lens.series, lens.from, at)));
  return `<div class="t3"><b>${fmtValue(v, lens)}</b> ${lens.unitLabel}</div>${seat ? `<div class="t2">${esc(seatLine(seat))}</div>` : ''}`;
}

// ---- menu ------------------------------------------------------------------------------------------
// the public documentation PDF: shown in the menu only once india_hex.yaml site.docs_pdf names the published file
// (e.g. docs/India_Under_Hexagon_Documentation.pdf), so the website never offers a missing file
const DOCS_PDF = () => cfg.site?.docs_pdf || '';

function wireMenu() {
  const menu = $('#menu');
  const items = [
    ['about', 'About'],
    ...(DOCS_PDF() ? [['docs', 'Documentation (PDF)']] : []),
    // environments: India <-> team ones (data/env.js); a team one can also be locked on this browser
    ...cfg.environments.filter((e) => e.id !== (cfg.env || 'india')).map((e) => [`env:${e.id === 'india' ? '' : e.id}`, e.id === 'india' ? `Back to ${e.label}` : envName(e)]),
    ...(SCOPE.env?.lock || SCOPE.locked ? [['lock', 'Lock']] : []),
    ...(cfg.site.links || []).map((l, i) => [`link${i}`, l.label]), // sibling sites (india_hex.yaml site.links)
    ...(cfg.site.github ? [['github', 'Source on GitHub']] : []),
    ['theme', 'Switch light / dark'],
    ['copy', 'Copy link to this view'],
    ['reset', 'Reset everything'],
  ];
  const href = (id) => (id === 'github' ? cfg.site.github : id === 'docs' ? DOCS_PDF() : id.startsWith('link') ? cfg.site.links[+id.slice(4)].url : null);
  const attrs = (id) => (id === 'github' ? ' target="_blank" rel="noopener"' : id === 'docs' ? ' download' : '');
  menu.innerHTML = items.map(([id, l]) => (href(id) ? `<a href="${href(id)}"${attrs(id)}>${l}</a>` : `<button data-m="${id}">${l}</button>`)).join('');
  $('#menuBtn').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('click', () => { menu.hidden = true; });
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const id = b.dataset.m;
    if (id === 'about') S.set({ panel: 'about' });
    if (id === 'theme') S.set({ theme: S.get().theme === 'dark' ? 'light' : 'dark' });
    if (id === 'copy') ctx.act.run('copy');
    if (id.startsWith('env:')) switchEnv(id.slice(4));
    if (id === 'lock') lockEnv(cfg.env || 'india');
    if (id === 'reset') { location.hash = SCOPE.id ? `e=${SCOPE.id}` : ''; location.reload(); }
  });
  $('#home').onclick = (e) => { e.preventDefault(); clearSelection(); };
  // mobile sheet: tap the handle to cycle peek -> half -> full
  $('#sheetHandle').onclick = () => {
    const s = $('#side');
    if (s.classList.contains('peek')) s.classList.remove('peek');
    else if (s.classList.contains('full')) { s.classList.remove('full'); s.classList.add('peek'); }
    else s.classList.add('full');
  };
}

// ---- subscriptions (registered once the map and UI exist) -----------------------------------------
function subscribe() {
S.on(['theme'], (st) => {
  document.documentElement.dataset.theme = st.theme;
  document.querySelector('meta[name=theme-color]').content = st.theme === 'dark' ? '#131417' : '#f5f3ee';
  try { localStorage.setItem('indiahex.theme', st.theme); } catch { /* ignore */ }
});
S.on(['basemap'], (st, prev) => {
  const bm = cfg.basemaps.find((b) => b.id === st.basemap) || cfg.basemaps[0];
  view.setBasemap(bm);
  // overlays a basemap already draws are switched off; coming back to imagery restores the defaults
  if (bm.overlays_off?.length) S.set({ overlays: st.overlays.filter((o) => !bm.overlays_off.includes(o)) });
  else if (!st.overlays.length && cfg.basemaps.find((b) => b.id === prev.basemap)?.overlays_off?.length) S.set({ overlays: D.overlays || [] });
  view.setOverlays(effectiveOverlays(S.get(), st.basemap));
  mirror();
  hexLabels?.paintAll();
  recolour();
});
S.on(['hexNames'], showHexNames);
S.on(['overlays'], (st) => { view.setOverlays(effectiveOverlays(st, st.basemap)); mirror(); });
S.on(['level', 'stateLines', 'labels', 'lines'], async (st, prev, changed) => {
  if (st.level !== 'state') rt.drill = st.level;
  for (const l of st.lines) ensureGeo(l);
  views().forEach((v) => {
    v.setLevel(st.level, st.stateLines, st.lines);
    v.setLabels(U[st.level], cfg.boundaries.levels[st.level].label_minzoom, st.labels);
  });
  hexLabels?.paintAll();
  if (!ctx.geo[st.level]) { toast('Loading boundaries…', { spin: true }); await ensureGeo(st.level); toast(''); }
  if (changed.has('level')) { views().forEach((v) => v.setUnitColours(prev.level, null)); recolour(); }
});
S.on(['sel'], () => { showSelection(); mirror(); });
// the whole website locked: choosing anything in a state a team environment covers (Karnataka: the POC) opens it in
// place, with the same keys, so no passphrase is asked (19 Dec 2026, decision 69)
S.on(['sel'], (st) => {
  if (SCOPE.env || !SCOPE.locked || !st.sel) return;
  const key = unit(st.sel)?.key;
  const to = routeFor(key, cfg.environments);
  if (to) switchEnv(to.id, { sel: `${st.sel.level}:${key}` });
});
S.on(['mask'], (st) => views().forEach((v) => v.setSelection(st.sel ? rt.selFeat : null, st.mask)));
S.on(['hex'], (st) => views().forEach((v) => v.setHexSelection(st.hex)));
S.on(['here'], (st) => views().forEach((v) => v.setHere(st.here)));
S.on(['res', 'scope', 'sel'], () => updateCellsSoon(st0Ready ? 50 : 0));
S.on(['var', 'year', 'mode', 'from', 'density', 'scale', 'hexLines', 'threeD', 'opacity'], (st) => {
  const lens = lensOf(st);
  if (st.res !== 'off' && !!rt.unitOnly !== unitOnly(lens)) updateCellsSoon(0); // to or from a unit-only series
  else if (ctx.cs && !lens.none && !resAvailable(lens, ctx.cs.res)) updateCellsSoon(0);
  else recolour();
});
S.on(['opacity'], (st) => views().forEach((v) => v.setFillOpacity(st.opacity)));
S.on(['lineScale'], (st) => views().forEach((v) => v.setLineScale(st.lineScale)));
S.on(['lw'], (st) => {
  views().forEach((v) => v.setLineWidths(st.lw));
  try { localStorage.setItem('indiahex.lw', JSON.stringify(st.lw)); } catch { /* ignore */ }
});
S.on(['pins', 'catch', 'bel', 'res', 'opacity'], () => applyBooths());
S.on(['booth'], () => highlightBooths());
S.on(['sel', 'hex'], () => updateCurState());
S.on(['threeD'], (st) => {
  view.map.easeTo({ pitch: st.threeD ? (cfg.hex.pitch_3d ?? 52) : 0, duration: 900 });
});
view.map.on('no3d', () => toast('3D could not be loaded. Check the connection and try again.', { ttl: 6000 }));
S.on(['compare'], async (st, prev) => {
  if (!!st.compare !== !!prev.compare) await setCompare(!!st.compare);
  else { mirror(); recolour(); }
});
S.on(['comparePos'], positionSwipe);
S.on(['pinned'], (st) => { try { localStorage.setItem(PINS_KEY, JSON.stringify(st.pinned)); } catch { /* ignore */ } });
S.on(['sel', 'hex', 'booth', 'panel', 'tab', 'filter', 'limit', 'pinned', 'level', 'bel'], () => renderPanel());
S.on(['measuring'], (st) => {
  if (!st.measuring) return;
  $('#tip').hidden = true;
  view.setUnitHover(st.level, hoverUnit, false);
  hoverUnit = null;
  view.map.getCanvas().style.cursor = '';
});
// your own position (Find me) is never written into shareable links
S.on(null, (st) => writeHash({ ...st, sel: st.sel ? { level: st.sel.level, key: unit(st.sel).key } : null, view: st.sel || st.here ? null : st.view, hex: st.here ? null : st.hex }, DEFAULTS));
}

// ---- start --------------------------------------------------------------------------------------------
await view.ready;
document.documentElement.dataset.theme = S.get().theme;
const st0 = S.get();
view.setBasemap(cfg.basemaps.find((b) => b.id === st0.basemap) || cfg.basemaps[0]);
view.setOverlays(effectiveOverlays(st0, st0.basemap));
view.setFillOpacity(st0.opacity);
// boundaries stream in; the controls and sidebar don't wait for them
ensureGeo('state');
toast('Loading boundaries…', { spin: true });
ensureGeo(st0.level).then(() => { if ($('#toast').textContent.startsWith('Loading boundaries')) toast(''); recolour(); });
view.setLevel(st0.level, st0.stateLines, st0.lines);
view.setLineWidths(st0.lw);
for (const l of st0.lines) ensureGeo(l);
view.setLabels(U[st0.level], cfg.boundaries.levels[st0.level].label_minzoom, st0.labels);
initPanel(ctx);
initResults(ctx);
initControls(ctx);
initPanels(ctx);
initSearch(ctx);
initStatusBar(ctx);
initMeasure(ctx);
// the three-column layout: map bar, politics cards, topic cards, stories and seat hexagons (js/poc)
if (SCOPE.columns) { ctx.repaint = recolour; ctx.fit = fit; import('./poc/index.js').then((m) => m.initPoc(ctx, { view: !!hash.view })).catch((e) => console.error(e)); }
view.collapseAttribution();
wireMap();
wireMenu();
subscribe();
if (st0.hexNames) showHexNames();
if (st0.sel) { showSelection(); if (!hash.view) fit(U[st0.sel.level][st0.sel.id].bbox, { duration: 0 }); }
if (st0.compare) await setCompare(true);
if (st0.threeD) view.map.setPitch(cfg.hex.pitch_3d ?? 52);
st0Ready = true;
if (isMobile() && !st0.sel) $('#side').classList.add('peek'); // phones open on the map with a short sheet
renderPanel(); // sidebar first; hexagons follow
await updateCells();
if (S.get().hex) views().forEach((v) => v.setHexSelection(S.get().hex)); // from the link: in the state since the start, so no change draws its outline
updateCurState();
renderLens();
renderTimeline();
if (linkNote) toast(esc(linkNote), { ttl: 9000, keep: true });
initPrefetch(ctx);
// warm the other boundary layers once the first view is done, so they don't compete with it
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1));
setTimeout(() => idle(() => ['district', 'pc', 'ac'].forEach((l, i) => setTimeout(() => ensureGeo(l), i * 1500))), 6000);
