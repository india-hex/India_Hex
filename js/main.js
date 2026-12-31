/* global h3 */
// Boot + orchestration. State lives in the store (store.js); this file reacts to it:
//   cells   (which hexagons: resolution, selected place or viewport)  -> updateCells()
//   colours (lens values -> scale -> fills / unit colours / 3D)       -> recolour()
//   chrome  (sidebar, controls) re-render from state.
// Adding a feature = add state + a subscriber; nothing else needs to know.
import './whole.js';
import { createStore, readHash, writeHash, onStep } from './store.js';
import { keepPresses } from './ui/press.js';
import { initShards, xfetch } from './data/shards.js';
import * as ENV from './data/env.js';
import { openEnv, SCOPE, switchEnv, lockEnv, envName, decorateEnv, routeFor, setViewSource } from './data/env.js';
import { initHexStore, cellSet, findCell, chunksFor, manifest, values as hexRaw } from './data/hexstore.js';
import { loadUnits, unit, LEVEL_FIELD, placeOf, placeFromKey, isCombo, idsOf, stateOf, manyOf, childrenOf, watchSelection } from './data/units.js';
import { initCombine, combinedCells } from './data/combine.js';
import { listingSeries, inListings } from './ui/listcounts.js';
import { initLens, lensOf, lens2Of, hexValues, unitValues, resAvailable, indiaBreaks, indiaRange, seriesById } from './lens.js';
import { MapView } from './map/view.js';
import { loadVectorStyle } from './map/overlays.js';
import { rampFor, scaleFromValues, scaleFromBreaks, colourOf, position, rgba, fmtValue, periodLabel } from './scales.js';
import { initPanel, renderPanel } from './ui/panel.js';
import { initCompare } from './ui/compare.js';
import { initRelation } from './ui/relation.js';
import { initMore } from './ui/more.js';
import { initTwo, pair, raise, twoMode, standsUp, whyFlat, canSecond, called, NO_SECOND, fitMore, tallest } from './map/two.js';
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
import { seatBehind, seatFigures } from './data/seatfill.js';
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
initCombine(cfg);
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
  hexes: [], adding: '', // several hexagons read as one (hex: the one chosen last); more is being added: 'place' | 'hex'
  basemap: D.basemap, overlays: D.overlays || [], var: D.variable || 'none', year: null, mode: 'value', from: null,
  density: false, scale: D.scale === 'india' ? 'india' : 'relative', threeD: false, compare: null, view: null,
  pins: '', catch: '', bel: '', booth: null, lines: [], lw: { ac: 1, pc: 1 }, fp: false, hexNames: false, env: '',
  each: false, ...NO_SECOND, // places compared one by one (ui/compare.js); a second variable, and more of them in the panel (map/two.js)
  areas: '', area: null, // results on the outlines of districts to villages in place of the hexagons (areas.js, only with config "areas")
  lpins: true, // property pins in the chosen hexagon, while a property variable is on the map (listings.js, only with config "listings")
  pareas: false, // the official outlines of the polling stations (pollareas.js, only with config "pollareas")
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
  const here = (id, panel = false) => { // panel: a third variable, never on the map
    if (id === 'none' || seriesById(id)) return id;
    const same = cfg.variables.find((s) => s.aka?.includes(id));
    if (same) return same.id;
    const next = seriesById(cfg.replaced?.[id]);
    if (panel) linkNote ||= `The third variable in this link is not in the ${SCOPE.name} data${next ? `. “${next.label}” is shown instead.` : ', so it is left out.'}`;
    else linkNote ||= next ? `The map layer in this link is no longer in the ${SCOPE.name} data. The map shows “${next.label}” instead.`
      : `The map layer in this link is not in the ${SCOPE.name} data. Pick another one from the list of variables.`;
    return next?.id || null;
  };
  if (out.var && !(out.var = here(out.var))) for (const k of ['var', 'year', 'mode', 'from', 'density']) delete out[k];
  if (out.compare?.kind === 'variable') { // a swipe between two variables, in links until December 2026: the second variable now
    const id = here(out.compare.value);
    delete out.compare;
    if (id && id !== 'none' && !out.var2) Object.assign(out, out.var && out.var !== 'none' ? { var2: id } : { var: id });
  }
  if (out.var2 && !(out.var2 = here(out.var2))) for (const k of ['var2', 'year2', 'view2', 'more']) delete out[k];
  if (out.more) out.more = out.more.map((x) => { const [id, y] = x.split(':'); const to = here(id, true); return to && (y ? `${to}:${y}` : to); }).filter(Boolean);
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
    compare: (v) => !!v && !h.var2 && ['year', 'basemap'].includes(v.kind),
    view: (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
    hex: (v) => typeof v === 'string' && h3.isValidCell(v),
    hexes: (v) => v.length > 1 && v.includes(h.hex) && v.every((x) => h3.isValidCell(x) && h3.getResolution(x) === h3.getResolution(h.hex)),
    adding: (v) => v === 'place' ? !!h.sel : v === 'hex' && !!h.hex,
    pins: (v) => ['', 'on', 'off'].includes(v),
    catch: (v) => ['', 'off', 'line', 'fill'].includes(v),
    bel: (v) => v === '' || !!electionById(v),
    booth: (v) => !!v && !!electionById(v.el),
    lines: (v) => Array.isArray(v) && v.every((l) => !!cfg.boundaries.levels[l]),
    lw: (v) => !!v && Object.entries(v).every(([l, x]) => !!cfg.boundaries.levels[l] && x >= 0.5 && x <= 4),
    fp: (v) => typeof v === 'boolean',
    hexNames: () => nameSets().length > 0,
    each: (v) => typeof v === 'boolean',
    areas: (v) => v === '' || (!!cfg.areas && (v === 'auto' || cfg.areas.levels.some((l) => l.id === v))),
    area: (v) => !!cfg.areas && /^[dthpnvw][\dA-Z/-]+$/.test(v),
    lpins: (v) => typeof v === 'boolean',
    pareas: (v) => typeof v === 'boolean' && !!cfg.pollareas,
    var2: (v) => v !== 'none' && v !== h.var && cfg.variables.some((s) => s.id === v),
    year2: (v) => Number.isFinite(v),
    view2: (v) => v === 'maps' || (v === 'height' && canSecond(seriesById(h.var2))),
  };
  const out = { ...h };
  for (const [k, test] of Object.entries(ok)) if (k in out && !test(out[k])) delete out[k];
  if (out.more) out.more = out.var2 ? fitMore(out) : [];
  if (out.overlays) out.overlays = out.overlays.filter((o) => cfg.overlays.groups?.[o] || cfg.overlays.raster?.[o]);
  return out;
}
let theme = D.theme || 'light';
try { theme = localStorage.getItem('indiahex.theme') || theme; } catch { /* ignore */ }
let lw0 = DEFAULTS.lw; // boundary widths: the link's, else this browser's last choice
try { const saved = JSON.parse(localStorage.getItem('indiahex.lw') || 'null'); if (saved && typeof saved === 'object') lw0 = { ...lw0, ...saved }; } catch { /* ignore */ }

let sel0 = null;
if (hash.sel) sel0 = placeFromKey(hash.sel.level, hash.sel.key); // one place or several; a renamed district is still found
if (hash.adding === 'place' && !sel0) hash.adding = '';
if (hash.adding === 'place') hash.level = sel0.level;
const S = createStore({
  ...DEFAULTS, lw: lw0, ...hash, ...(hash.lw ? { lw: { ...DEFAULTS.lw, ...hash.lw } } : {}), sel: sel0, env: cfg.env,
  here: null, measuring: false,
  opacity: D.opacity ?? 0.72, theme, mask: !!D.dim_outside_selection, labels: true, stateLines: true, hexLines: true, lineScale: 1,
  panel: 'place', tab: 'ac', filter: '', limit: 50, comparePos: 0.5,
  ref: null, // the place the others are measured from while comparing (its key, data/places.js)
});
watchSelection(() => S.get().sel);
// back and forward over "Clear" (poc/bar.js): the variables of that address, on the place and the map as they are now
onStep(() => {
  const h = sanitize(knownLayers(readHash()));
  if ((h.env || '') !== (S.get().env || '')) { location.reload(); return; } // the other page: India, or a team environment
  const patch = { nav: (S.get().nav || 0) + 1 }; // the address is written again, also when nothing else changed
  for (const k of ['var', 'year', 'mode', 'from', 'density', 'compare', 'areas', ...Object.keys(NO_SECOND)]) patch[k] = h[k] ?? DEFAULTS[k];
  S.set(patch);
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
  const two = ctx.two?.padding(); // two maps side by side: each half's own
  if (two) return two;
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
  // Areas: the hexagons are not drawn, but their classes give the areas' colours
  const areas = !!ctx.areas?.on(st);
  const size = areas && st.res === 'off' ? 'auto' : st.res;
  if (size === 'off') { ctx.cs = null; rt.hexHint = ''; rt.shownRes = null; return recolour(); }
  const lens = lensOf(st);
  rt.unitOnly = unitOnly(lens);
  if (rt.unitOnly) { ctx.cs = null; rt.shownRes = null; rt.hexHint = 'no hexagons for this variable · AC and PC results'; return recolour(); }
  const useView = st.scope === 'view' || !st.sel || st.adding === 'hex'; // hexagons can be added from anywhere in view
  let res; let cs = null;
  const lens2 = twoMode(st) ? lens2Of(st) : null;
  const both = lens2 && cfg.hex.resolutions.some((r) => resAvailable(lens2, r)) ? [lens, lens2] : [lens]; // hexagons of a size that both variables have
  rt.forTwo = false;
  const fallback = (r) => {
    let x = r; let short = null;
    for (;;) { const l = x > cfg.hex.resolutions[0] && both.find((k) => !resAvailable(k, x)); if (!l) break; short = l; x--; }
    if (short) { rt.notice = `${short.label}${short.year ? ` ${periodLabel(short.year, false, short.series.period)}` : ''} is published down to H${x}`; rt.forTwo = short === lens2; }
    return x;
  };
  const viewRes = useView ? (size === 'auto' ? autoResForView() : size) : null;
  if (useView && viewRes == null) rt.notice = 'zoom in for hexagons';
  if (useView && viewRes != null) {
    res = fallback(viewRes);
    const bb = viewBBox();
    // estimate from the chunks that actually exist (sea and neighbours have none)
    const m = await manifest(res);
    const est = (await chunksFor(res, bb)).length * (m.n / m.parents.length);
    const auto = size === 'auto';
    let r = res; let n = est;
    while (auto && SCOPE.env && !st.sel && n > cfg.hex.max_cells_view && r > cfg.hex.resolutions[0] && resAvailable(lens, r - 1)) { r--; n /= 7; }
    if (!auto || n <= cfg.hex.max_cells_view) {
      if (r !== res) rt.notice = `zoom in for H${res}`;
      res = r;
      if (t === cellTok) toast(areas ? 'Loading areas…' : `Loading H${res} hexagons…`, { spin: true });
      cs = await cellSet(res, bb, { clip: viewBBox(0.15), reuse: ctx.cs });
    } else rt.notice = st.sel ? 'zoom in to see all · showing selection' : `zoom in for H${res}`;
  }
  if (!cs && st.sel) {
    const u = unit(st.sel);
    res = fallback(size === 'auto' ? autoResForUnit(u) : size);
    toast(areas ? 'Loading areas…' : `Loading H${res} hexagons for ${esc(u.name)}…`, { spin: true });
    cs = await cellSet(res, u.boxes || u.bbox, { filter: { field: LEVEL_FIELD[st.sel.level], id: st.sel.id, ids: st.sel.ids }, reuse: ctx.cs });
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
  const { id, ids } = st.sel;
  const m = new Uint8Array(cs.n);
  if (ids) { // several places: the cells of all of them
    const on = new Uint8Array(Math.max(...ids) + 1);
    for (const x of ids) on[x] = 1;
    for (let i = 0; i < m.length; i++) m[i] = on[f[i]] || 0;
  } else for (let i = 0; i < m.length; i++) m[i] = f[i] === id ? 1 : 0;
  cs.maskOf = { field, id, m };
  return m;
}

/** The colour scale of a set, kept while nothing it depends on changes. */
let bulkScales = []; // of the last two variables drawn: two maps ask for both, by turns
function hexScale(vals, cs, lens, st, mask) {
  if (vals.partial) return makeScale(vals, cs, lens, st, mask); // a file did not load: worked out again next time
  const key = JSON.stringify([lens.id, lens.year, lens.mode, lens.from, lens.density, st.scale, mask ? st.sel : null]);
  let own = bulkScales.find((x) => x.cs === cs && x.key === key);
  if (!own) { own = { cs, key, sc: makeScale(vals, cs, lens, st, mask) }; bulkScales = [own, ...bulkScales.filter((x) => x.cs === cs)].slice(0, 2); }
  return own.sc;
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
const NA_FLAT = 0.55; // its opacity where the other hexagons stand up in full colour
const naCss = (opacity) => `rgba(${NA_TONE.rgb.join(', ')}, ${(opacity * NA_TONE.k).toFixed(3)})`;
/** The no-data class's name, the same in the legend and the tooltip. */
const naText = (lens) => ctx.poc?.naText?.(lens) || lens.naLabel || (SCOPE.env && lens.states ? 'No booth data' : 'No data (NA)');

/**
 * RGBA per cell. drawn (optional): {na: NA cells drawn, present: category codes drawn} for the legend;
 * hatch (optional): collects the NA cells of the selection (team environments hatch them); solid: no class is drawn faintly.
 */
function fills(vals, sc, cs, st, mask, naAcs, hatch, drawn, solid = false) {
  const n = cs.n;
  const px = new Uint32Array(n); // one colour per cell, written as one number (red, green, blue, opacity in memory order)
  const word = (c, a) => new Uint32Array(Uint8Array.of(c[0], c[1], c[2], a).buffer)[0];
  const a1 = Math.round(st.opacity * 255);
  const a0 = Math.round(st.opacity * 255 * 0.32);
  const rgb = sc ? sc.colors.map((c) => (c ? rgba(c) : null)) : []; // one per class or category
  const nk = rgb.length;
  const faint = (k, a) => (sc.faintFirst && !solid && k === 0 && sc.breaks.length ? Math.round(a * 0.3) : a);
  const has = Uint8Array.from(rgb, (c) => (c ? 1 : 0));
  const seen = new Uint8Array(nk);
  // the colour of each class inside the selection, then outside it
  const inside = Uint32Array.from(rgb, (c, k) => (c ? word(c, faint(k, a1)) : 0));
  const outside = Uint32Array.from(rgb, (c, k) => (c ? word(c, faint(k, a0)) : 0));
  const na1 = word(NA_TONE.rgb, Math.round(solid ? 255 * NA_FLAT : a1 * NA_TONE.k));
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

/** Colour one view: hexes if drawn, otherwise the unit choropleth. tall: a second variable for how tall the hexagons stand. */
async function paint(v, lens, st, tall = null) {
  const cs = ctx.cs;
  const mask = cs ? inSelMask(cs, st) : null;
  const scoped = lens.none ? null : scopedStates(lens);
  const vals = cs && !lens.none ? await hexValues(cs, lens) : null;
  const uvals = !lens.none && (!vals) ? await unitValues(st.level, lens, U) : null;
  const vals2 = tall && vals && !whyFlat() ? await hexValues(cs, tall) : null;
  const threeD = standsUp(st) && (!tall || !!vals2);
  const area = v === view ? await ctx.areas?.values(lens, st) : null;
  return (shared) => {
    if (area) { // areas in place of the hexagons, in the hexagons' classes
      v.setHexes({ cs: null });
      v.setUnitColours(st.level, null);
      const before = !!ctx.areas.shown;
      const out = ctx.areas.draw(area, vals && cs.n ? hexScale(vals, cs, lens, st, mask) : null, st, naCss);
      if (!before) borders();
      return out;
    }
    if (v === view && ctx.areas?.shown) { ctx.areas.clear(); borders(); }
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
      const fill = fills(vals, sc, cs, vals2 ? { ...st, opacity: 1 } : st, mask, naAcs, hatch, sc ? drawn : null, !!vals2);
      const sc2 = vals2 ? hexScale(vals2, cs, tall, st, mask) : null;
      let elev = null;
      if (vals2) {
        const { up, without } = raise(cs, { vals, vals2, fill, mask, at: (x) => position(x, sc2), none: { rgb: NA_TONE.rgb, k: NA_FLAT } });
        elev = up;
        drawn.na += without;
        rt.legend2 = { sc: sc2, lens: tall };
      } else if (threeD) elev = elevations(vals, sc, cs);
      // the legend lists what is drawn: the NA swatch only with NA cells, categories only with cells of theirs
      if (sc && !shared) { sc.na = drawn.na ? naText(lens) : ''; sc.present = sc.cat ? drawn.present : null; } // a shared scale keeps the main map's
      v.setHexes({ cs, fill, elev, metres: vals2 ? (m) => tallest(m, cs.res) : null, threeD, lines: st.hexLines, version: ++ver, hatch, cat: !!sc?.cat });
      if (threeD && !tall && cs.bulk && !v.hexSolid && rt.flatFor !== cs) {
        rt.flatFor = cs;
        toast('Too many hexagons to stand up in 3D, so they are drawn flat: zoom in, pick a place or a larger hexagon size', { ttl: 6000 });
      }
      v.setUnitColours(st.level, null);
    } else {
      v.setHexes({ cs, fill: cs && mask ? outlineFill(cs, mask) : null, elev: null, threeD: false, lines: true, version: ++ver });
      if (uvals) {
        const ramp = rampFor(lens);
        const stId = stateOf(st.sel);
        // several places: one scale over what lies inside them (over the places themselves at their own level)
        const inside = isCombo(st.sel) && st.scale !== 'india' ? childrenOf(st.sel, st.level).filter((u) => Number.isFinite(uvals[u.id])) : [];
        const pool = (inside.length > 1 ? inside : U[st.level].filter((u) => st.scale === 'india' || stId < 0 || u.st === stId || st.level === 'state')).map((u) => uvals[u.id]);
        sc = shared || scaleFromValues(pool, lens, ramp);
        if (st.scale === 'india' && sc) sc.rel = false;
        scopeLabel = inside.length > 1 ? `${cfg.boundaries.levels[st.level].label} in the ${unit(st.sel).name}` : `${cfg.boundaries.levels[st.level].label}${stId >= 0 && st.level !== 'state' && st.scale !== 'india' ? ` in ${U.state[stId].name}` : scoped ? ` in ${scopeName(lens)}` : ` across ${SCOPE.name}`}`;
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

/** The boundary lines and the names of the units; with Areas on, the areas have their own (areas.js). */
function borders(st = S.get()) {
  const own = !ctx.areas?.on(st);
  views().forEach((v) => {
    v.setLevel(st.level, st.stateLines, st.lines, own);
    if (own) v.setLabels(U[st.level], cfg.boundaries.levels[st.level].label_minzoom, st.labels);
  });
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
  const two = twoMode(st);
  const second = two ? lens2Of(st) : null;
  const applyMain = await paint(view, lens, st, two === 'height' ? second : null);
  let applyCmp = null;
  let lens2 = null;
  if (ctx.cview && (two === 'maps' || (!two && st.compare))) {
    lens2 = second || (st.compare.kind === 'year' ? lensOf(st, { year: +st.compare.value }) : lens);
    applyCmp = await paint(ctx.cview, lens2, st);
  }
  if (t !== colTok) return;
  rt.legend2 = null;
  const { sc, scopeLabel, coverage, area } = applyMain();
  // comparing years: one shared scale so colours mean the same on both sides; two variables: each its own
  const other = applyCmp ? applyCmp(!second && st.compare.kind === 'year' ? sc : null) : null;
  rt.cmpLens = lens2;
  rt.cmpSc = other?.sc || null;
  if (other && second) rt.legend2 = { sc: other.sc, lens: second, coverage: other.coverage, scopeName: second.states ? scopeName(second) : '' };
  rt.legend = { sc, lens, scopeLabel, coverage, scopeName: !lens.none && lens.states ? scopeName(lens) : '', area };
  applyBooths();
  ctx.listings?.update();
  ctx.pollareas?.update();
  hexLabels?.update();
  updateLegend();
  ctx.two.drawn();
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
    val = l ? `Leading: <b>${esc(l)}</b>` : 'No votes';
  } else {
    const c = leadAt(el, p);
    val = c ? `Leading: <b>${esc(c.label)}</b>` : 'No votes';
  }
  const head = kind === 'pin'
    ? `<div class="t1">Booth ${esc(p.booth)}</div><div class="t2">${acName ? esc(acName) : `AC ${p.ac_no}`}${p.n_booths > 1 ? ` · ${p.n_booths} booths` : ''}</div>`
    : `<div class="t1">Booth area${p.pop === 0 ? ' · empty land' : ''}</div><div class="t2">${acName ? esc(acName) : `AC ${p.ac_no}`}</div>`;
  return `${head}<div class="t3">${val}</div>`;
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
  if (st.sel) s = stateOf(st.sel);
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
  if (S.get().sel !== st.sel) return; // another place by now
  if (isCombo(st.sel)) { showSeveral(st.sel, st.mask); return; }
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

/** Several places: all their outlines as one shape, each keeping its own line; in full detail for up to 40 of them. */
const outlines = new Map(); // `${level}/${id}` -> Promise<geometry or null>
const DETAILED = 40;
async function showSeveral(sel, mask) {
  const polys = (g) => (g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []);
  const draw = (gs) => {
    rt.selFeat = { type: 'Feature', id: 0, properties: {}, geometry: { type: 'MultiPolygon', coordinates: gs.flatMap(polys) } };
    views().forEach((v) => v.setSelection(rt.selFeat, S.get().mask ?? mask));
  };
  const simple = sel.ids.map((id) => outlineOf(sel.level, id)?.geometry);
  draw(simple);
  if (sel.ids.length > DETAILED) return;
  const fine = await Promise.all(sel.ids.map((id) => {
    const k = `${sel.level}/${id}`;
    if (!outlines.has(k)) outlines.set(k, xfetch(`data/detail/${k}.json?v=${cfg.version}`).then((r) => (r.ok ? r.json() : null)).catch(() => { outlines.delete(k); return null; }));
    return outlines.get(k);
  }));
  if (S.get().sel?.id === sel.id) draw(fine.map((g, i) => g || simple[i]));
}

function select(level, id, { fly = true } = {}) {
  const st = S.get();
  const patch = { sel: { level, id }, hex: null, area: null, filter: '', limit: 50, panel: 'place', adding: '' };
  if (level === 'state' && st.level === 'state') patch.level = rt.drill || 'ac';
  else if (level !== 'state' && st.level !== level) patch.level = level;
  if (level === 'state') patch.tab = (patch.level || st.level) === 'state' ? 'ac' : (patch.level || st.level);
  S.set(patch);
  if (fly) fit(U[level][id].bbox);
  if (isMobile()) $('#side').classList.remove('peek');
}

function clearSelection() {
  S.set({ sel: null, hex: null, area: null, panel: 'place', filter: '', adding: '' });
  fit(HOME, { maxZoom: SCOPE.id ? 7 : 5 });
}

// ---- several places read as one ----------------------------------------------------------------------
// "+ Add" beside a place's name: from then on a click on the map, or a search, adds a place of the same level to the one
// selected, until "Done". Everything on the page reads them together (data/units.js, data/combine.js). The same for
// hexagons of one size, from a hexagon's card.
const MOST = { place: 250, hex: 300 };
const wider = ([w, s, e, n], k) => { const dx = Math.max(e - w, 0.05) * k; const dy = Math.max(n - s, 0.05) * k; return [w - dx, s - dy, e + dx, n + dy]; };
const inView = ([w, s, e, n]) => { const b = view.map.getBounds(); return w >= b.getWest() && e <= b.getEast() && s >= b.getSouth() && n <= b.getNorth(); };
const nameOfUnit = (level, id) => { const u = U[level][id]; return `${u.name}${level !== 'state' && U.state.length > 1 ? `, ${U.state[u.st]?.name}` : ''}`; };

function startAdding(what = 'place') {
  const st = S.get();
  if (what === 'hex') {
    if (!st.hex) return;
    S.set({ adding: 'hex', res: h3.getResolution(st.hex), panel: 'place' }); // hexagons of one size only
    return;
  }
  if (!st.sel) return;
  rt.levelWas = st.level;
  S.set({ adding: 'place', level: st.sel.level, hex: null, booth: null, panel: 'place' });
  fit(wider(unit(st.sel).bbox, 0.6)); // the places around it come into view
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) $('#search')?.focus({ preventScroll: true });
}
function stopAdding() {
  const st = S.get();
  if (!st.adding) return;
  // the borders drawn before (a state: its seats; the page may have opened with the adding on, see `ad` in the address)
  const level = st.adding === 'place' && (rt.levelWas || (st.level === 'state' ? rt.drill || 'ac' : ''));
  rt.levelWas = null;
  S.set({ adding: '', ...(level ? { level } : {}) });
  if (st.adding === 'place' && st.sel) fit(unit(st.sel).bbox);
}
function addPlace(level, id) {
  const st = S.get();
  const u = U[level]?.[id];
  if (!u || !st.sel) return;
  const own = cfg.boundaries.levels[st.sel.level];
  if (level !== st.sel.level) { toast(`Only ${manyOf(st.sel.level)} can be added here: the list holds one level at a time (${esc(own.label)})`, { ttl: 4500 }); return; }
  const ids = idsOf(st.sel);
  if (ids.includes(id)) { toast(`${esc(nameOfUnit(level, id))} is already in the list`, { ttl: 2500 }); return; }
  if (ids.length >= MOST.place) { toast(`A list holds at most ${MOST.place} places`, { ttl: 3500 }); return; }
  const sel = placeOf(level, [...ids, id]);
  S.set({ sel, hex: null, filter: '', limit: 50, panel: 'place' });
  toast(`Added ${esc(nameOfUnit(level, id))}`, { ttl: 1800 });
  if (!inView(u.bbox)) fit(wider(unit(sel).bbox, 0.15));
}
function removePlace(level, id) {
  const st = S.get();
  if (st.sel?.level !== level) return;
  const sel = placeOf(level, idsOf(st.sel).filter((x) => x !== id));
  if (!sel) { clearSelection(); return; }
  S.set({ sel, hex: null, filter: '', limit: 50 });
  if (!st.adding) fit(unit(sel).bbox);
}
async function addHex(h3id) {
  const st = S.get();
  const list = st.hexes.length ? st.hexes : [st.hex];
  if (h3.getResolution(h3id) !== h3.getResolution(st.hex)) { toast(`Only H${h3.getResolution(st.hex)} hexagons can be added here: hexagons of other sizes would overlap them`, { ttl: 4500 }); return; }
  if (list.includes(h3id)) { toast('That hexagon is already in the list', { ttl: 2500 }); return; }
  if (list.length >= MOST.hex) { toast(`A list holds at most ${MOST.hex} hexagons`, { ttl: 3500 }); return; }
  if (!await findCell(h3id)) { toast(`That hexagon is not in this dataset (H6–H8 cells inside ${SCOPE.name} only)`, { ttl: 4000 }); return; }
  S.set({ hex: h3id, hexes: [...list, h3id], booth: null });
  const [lat, lng] = h3.cellToLatLng(h3id);
  if (!view.map.getBounds().contains([lng, lat])) view.map.easeTo({ center: [lng, lat] });
}
function removeHex(h3id) {
  const st = S.get();
  const list = st.hexes.filter((x) => x !== h3id);
  S.set(list.length > 1 ? { hexes: list, hex: list.at(-1) } : { hexes: [], hex: list[0] || null });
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

/**
 * Several hexagons read as one: {res, n, area, states, figs, group}: the featured figures, and with an election on the map
 * every figure of it, each put together by its own rule (data/combine.js).
 */
async function hexesInfo(ids) {
  const lens = lensOf(S.get());
  const cells = (await Promise.all(ids.map((id) => findCell(id)))).filter(Boolean);
  if (!cells.length) return null;
  const { res } = cells[0];
  const cs = cellsOf(cells);
  const states = [...new Set(cells.map((c) => c.s))];
  const at = (s) => (s.res_years?.[String(res)] || []);
  let held = '';   // why the election on the map has no figures for all of them together
  const figs = (await Promise.all(cfg.featured.map(async (id) => {
    const s = seriesById(id);
    const ys = at(s);
    if (!ys.length) return null;
    const y = ys.includes(s.default_year) ? s.default_year : ys[ys.length - 1];
    return { s, v: await combinedCells(s, y, cs), year: y };
  }))).filter(Boolean);
  let group = null;
  if (!lens.none && lens.states) {
    const key = states.length === 1 ? U.state[states[0]]?.key : null;
    const own = lens.series.nation && key ? nationPart(lens.series, key, lens.year) : null;
    // hexagons of several states: only what the all-India map itself shows can be added up
    const ss = own || (!lens.series.nation && key && lens.states.includes(key)) ? cfg.variables.filter((s) => s.group === (own ? own.group : lens.group) && !s.nation && at(s).includes(lens.year)) : lens.series.nation ? [lens.series] : [];
    const vals = await Promise.all(ss.map((s) => combinedCells(s, lens.year, cs)));
    if (!ss.length) held = states.length > 1 ? 'The election on the map was held in one state only, so hexagons of several states have no figures for it together.' : '';
    else if (states.length > 1 && lens.categorical) held = 'Votes of a party in hexagons of several states: choose its vote share or the votes on the map.';
    if (ss.length && !(held && lens.categorical)) group = { name: own ? own.group : lens.group, year: lens.year, figs: ss.map((s, i) => ({ s, v: vals[i], year: lens.year })) };
  }
  // the variable on the map first, when it is neither a key figure nor in the election's figures
  const shows = lens.none || lens.states || figs.some((f) => f.s.id === lens.id) || !at(lens.series).includes(lens.year) ? null : lens.series;
  if (shows && !inListings(shows.id)) figs.unshift({ s: shows, v: await combinedCells(shows, lens.year, cs), year: lens.year });
  return { res, n: cells.length, cells, states, held, area: ids.reduce((t, id) => t + h3.cellArea(id, 'km2'), 0), figs, group };
}
/** The property listings in one or several hexagons, added up: a number for each line of their block (ui/listcounts.js); null where there are none. */
async function listingsIn(ids) {
  const ss = listingSeries();
  const cells = ss ? (await Promise.all(ids.map((id) => findCell(id)))).filter(Boolean) : [];
  if (!cells.length) return null;
  const cs = cellsOf(cells);
  return Promise.all(ss.map((s) => combinedCells(s, null, cs)));
}
/** The cells as a set (hexstore.js cellSet), one part each. */
function cellsOf(cells) {
  const n = cells.length;
  const cs = { res: cells[0].res, n, h: cells.map((c) => c.h), parts: cells.map((c, i) => ({ c: c.chunk, idx: [c.i], at: i, n: 1 })) };
  for (const f of ['s', 'a', 'p', 'd']) cs[f] = Int16Array.from(cells, (c) => c[f]);
  cs.id = (i) => cs.h[i];
  return cs;
}

async function goToHex(h3id, outside = '') {
  if (S.get().adding === 'hex') { addHex(h3id); return; }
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

// ---- a second map: beside the first (a second variable, map/two.js), or over its right part (swipe) ------------------
let secondKind = ''; // '' | 'two' | 'swipe'
let cellsIn = false;  // the first hexagons (or places) are on the map
let endSecond = null; // takes the second map away again, also while it still loads
async function setCompare(kind) {
  if (kind === secondKind) return;
  endSecond?.();
  endSecond = null;
  secondKind = kind;
  if (!kind) return;
  const mapB = $('#mapB');
  mapB.hidden = false;
  mapB.style.clipPath = '';
  const m = view.map;
  const cv = new MapView('mapB', { cfg, vs, interactive: kind === 'two', view: { center: m.getCenter(), zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() } });
  let undo = null;
  const end = () => {
    undo?.();
    ctx.cview = null;
    cv.map.remove();
    const next = mapB.cloneNode(false); // a new element: MapLibre leaves a listener on the old one, which would keep the whole map in memory
    next.className = 'map map-b';
    next.hidden = true;
    mapB.replaceWith(next);
    $('#swipe').hidden = true;
  };
  endSecond = end;
  if (kind === 'swipe') { $('#swipe').hidden = false; positionSwipe(); }
  await cv.ready;
  if (endSecond !== end) return; // switched off while it loaded
  ctx.cview = cv; // only once its layers exist: views() feeds every update to it from here on
  for (const [level, text] of Object.entries(ctx.geo)) ctx.cview.setBoundaryData(level, text);
  mirror();
  if (kind === 'two') undo = pair(view, cv);
  else { syncCompare(); m.on('move', syncCompare); undo = () => m.off('move', syncCompare); }
  if (cellsIn) await recolour(); // at the start both maps are drawn once the hexagons are here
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
  $('#compareBar').style.setProperty('--at', `${pct + (100 - pct) / 2}%`); // over the middle of the right side (css/two.css)
}
/** The hexagons outlined on the map: the one chosen, or all that are read together. */
const chosenHexes = (st) => (st.hexes.length ? st.hexes : st.hex);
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
  cv.setHexSelection(chosenHexes(st));
  cv.setHere(st.here);
  hexLabels?.mirror(cv);
}

// ---- basemap / overlays ---------------------------------------------------------------------------
function effectiveOverlays(st, bmId) {
  const off = cfg.basemaps.find((b) => b.id === bmId)?.overlays_off || [];
  return st.overlays.filter((o) => !off.includes(o));
}

// ---- actions used by UI modules ------------------------------------------------------------------
ctx.actions = {}; // data-act name -> (data, button, state): what modules add to act.run below
ctx.act = {
  select, clearSelection, goToHex, hexInfo, hexesInfo, listingsIn, toast, acOf, addPlace, addHex, stopAdding,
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
    else if (id === '3d') { if (twoMode(st)) ctx.two.tool3d(st); else S.set({ threeD: !st.threeD }); }
    else if (id === 'compare') { const k = (lensOf(st).years || []).length >= 2 ? 'year' : 'basemap'; S.set({ compare: st.compare ? null : { kind: k, value: defaultCompareValue(k, st) }, ...NO_SECOND }); }
    else if (id === 'png') {
      toast('Preparing image…', { spin: true });
      const lens = lensOf(st);
      const place = st.sel ? unit(st.sel).full || unit(st.sel).name : SCOPE.name;
      const second = ctx.two.inPicture(place);
      await (await EX()).png(ctx, { second, title: lens.none ? place : `${place}: ${lens.title}${second ? ` and ${second.title}` : ''}`, subtitle: [second ? '' : lens.none ? 'Boundaries' : lens.unitLabel || (lens.format === 'pct' ? '%' : ''), ctx.areas?.levelLabel() || (ctx.cs ? `H${ctx.cs.res} hexagons` : ''), new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }), lens.none ? '' : lens.markNote || '', ctx.listings?.inPicture() || ''].filter(Boolean).join(' · ') });
      toast('');
    } else if (id === 'locate') locate();
    else if (id === 'measure') S.set({ measuring: !st.measuring });
    else if (id === 'north') m.easeTo({ bearing: 0, pitch: standsUp(st) ? (cfg.hex.pitch_3d ?? 52) : 0, duration: 600 });
  },
  run(action, data, btn) {
    const st = S.get();
    if (ctx.actions[action]) ctx.actions[action](data, btn, st); // a module's own (ui/compare.js, map/two.js)
    else if (action === 'zoom' && st.sel) fit(unit(st.sel).bbox);
    else if (action === 'copy') copyText(location.href, 'Link copied', btn);
    else if (action === 'add') startAdding('place');
    else if (action === 'addhex') startAdding('hex');
    else if (action === 'adddone') stopAdding();
    else if (action === 'addindia') switchEnv('', { sel: `${st.sel ? `${st.sel.level}:${unit(st.sel).key}` : `state:${U.state[0].key}`}`, adding: true });
    else if (action === 'drop') removePlace(st.sel?.level, +data.id);
    else if (action === 'drophex') removeHex(data.id);
    else if (action === 'clearall') clearSelection();
    else if (action === 'morechips') { rt.allChips = !rt.allChips; renderPanel(); }
    else if (action === 'copyhexes') copyText(st.hexes.join('\n'), `${st.hexes.length} hexagon IDs copied`, btn);
    else if (action === 'copyhex') copyText(st.hex, 'Hexagon ID copied', btn);
    else if (action === 'copyname') copyText(`${nameAt(st.hex)?.full ?? ''}\t${st.hex}`, 'Name and hexagon ID copied', btn); // two columns in a spreadsheet
    else if (action === 'copycoord') {
      const text = plainLatLng(+data.lng, +data.lat);
      copyText(text, `Copied ${text}`, btn);
    }
    else if (action === 'closehex') S.set({ hex: null, hexes: [], here: null });
    else if (action === 'closebooth') S.set({ booth: null });
    else if (action === 'booth') ctx.act.selectBooth(data.el, data.k, data.id, data.ac);
    else if (action === 'more') S.set({ limit: 100000 });
    else if (action === 'back') S.set({ panel: 'place' });
    else if (action === 'about') S.set({ panel: 'about' });
    else if (action === 'csv' && rt.list) {
      const { level, rows, lens } = rt.list;
      const cat = lens.categorical; // categorical lists are grouped by category, not ranked
      // shares are written as fractions (0–1), as stored; the header says so rather than "%"
      const unitCol = lens.format === 'pct' && !lens.pctChange ? (lens.mode === 'change' ? 'change in share, 0–1' : 'share, 0–1') : lens.unitLabel;
      EX().then((m) => m.csv(`${st.sel ? unit(st.sel).name : SCOPE.name}_${level}_${lens.id}`, [...(cat ? [] : ['rank']), 'name', 'number', 'state', 'key', `${lens.title}${unitCol ? ` (${unitCol})` : ''}`],
        rows.map((r, i) => [...(cat ? [] : [i + 1]), r.u.name, r.u.no ?? '', U.state[r.u.st]?.name ?? r.u.name, r.u.key, Number.isFinite(r.v) ? (cat ? lens.series.categories[r.v].label : r.v) : ''])));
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
    const several = isCombo(st.sel) ? { places: st.sel.ids.map((id) => unit({ level: st.sel.level, id }).key) } : null; // which places the file holds
    EX().then((m) => m.geojson(`${several ? unit(st.sel).name.replace(/\W+/g, '_') : st.sel ? unit(st.sel).key : 'view'}_h${cs.res}`, { type: 'FeatureCollection', ...several, features: feats }));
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
  // a standing hexagon covers the ground of another place behind it: the place is the hexagon's own
  if (p.hex != null && view.hexSolid) { const u = ctx.cs[LEVEL_FIELD[level]][p.hex]; p.unit = u >= 0 ? u : null; }
  return p;
}
function wireMap() {
  const tip = $('#tip');
  const m = view.map;
  const place = (at) => {
    const box = m.getCanvas();
    const w = tip.offsetWidth; const h = tip.offsetHeight;
    const from = over.map.getContainer(); // the map under the pointer: of two maps the second answers through this one (map/two.js pair)
    tip.style.left = `${from.offsetLeft + Math.min(at.x + 14, box.clientWidth - w - 8)}px`;
    tip.style.top = `${from.offsetTop + Math.min(at.y + 14, box.clientHeight - h - 8)}px`;
  };
  /** A value that arrives after the text: at its end, above the lines about a polling station area. */
  const tipAdd = (html) => { const pa = tip.querySelector('.pa-tip'); if (pa) pa.insertAdjacentHTML('beforebegin', html); else tip.insertAdjacentHTML('beforeend', html); };
  let over = view;
  m.on('mousemove', (e) => {
    const st = S.get();
    over = e.over || view;
    lastMove = { point: e.point, lngLat: e.lngLat, originalEvent: e.originalEvent, over: e.over };
    if (st.measuring) return; // the ruler owns the pointer: no hover, no picking
    if (over.map.dragPan.isActive()) { if (!tip.hidden) place(e.point); return; } // the ground moves with the pointer: the hover text goes along
    const areas = !!ctx.areas?.on(st);
    const p = areas ? { hex: null, unit: null } : pickAt(e.point, st.level);
    const bt = boothTarget(e.point, p.hex != null);
    const lp = ctx.listings?.over(over, bt ? null : e.point); // the text of a property pin
    const pa = ctx.pollareas?.over(over, bt || lp ? null : e.point) || ''; // the lines about an official polling station area, below those of a hexagon or place
    const hl = bt ? bt.f.properties.loc : null;
    if (hl !== (rt.boothHover ?? null)) { rt.boothHover = hl; highlightBooths(); }
    if (hoverUnit !== p.unit) { view.setUnitHover(st.level, hoverUnit, false); hoverUnit = p.unit; view.setUnitHover(st.level, hoverUnit, true); }
    over.map.getCanvas().style.cursor = bt || p.hex != null || p.unit != null ? 'pointer' : '';
    if (bt) {
      tip.innerHTML = boothTip(bt.kind, bt.f);
      tip.hidden = false;
      place(e.point);
      return;
    }
    if (lp) { tip.innerHTML = lp; tip.hidden = false; place(e.point); return; }
    if (areas) { // an area's name and value
      const text = ctx.areas.tip(e.point);
      tip.innerHTML = text + pa;
      tip.hidden = !tip.innerHTML;
      over.map.getCanvas().style.cursor = text ? 'pointer' : '';
      if (!tip.hidden) place(e.point);
      return;
    }
    if (p.hex == null && p.unit == null) { tip.innerHTML = pa; tip.hidden = !pa; if (pa) place(e.point); return; }
    const lens = lensOf(st);
    const lens2 = twoMode(st) ? lens2Of(st) : null;
    let html = '';
    if (p.unit != null) {
      const u = U[st.level][p.unit];
      html += `<div class="t1">${esc(u.name)}</div>`;
      if (st.adding === 'place') html += `<div class="t2 t-add">${idsOf(st.sel).includes(u.id) ? 'In the list' : 'Click to add'}</div>`;
    }
    if (p.hex != null && ctx.cs) {
      if (st.adding === 'hex') html += `<div class="t2 t-add">${chosenHexes(st).includes(ctx.cs.id(p.hex)) ? 'In the list' : 'Click to add'}</div>`;
      html += `${hexTipName(p.hex)}<i hidden data-hx="${ctx.cs.id(p.hex)}"></i>`; // which hexagon: for the chart of two variables, not shown
      if (lens2) html += tipTwo([[lens, hexTipValue(p.hex, lens)], [lens2, hexTipValue(p.hex, lens2)]]);
      else if (!lens.none) html += hexTipValue(p.hex, lens);
    } else if (p.unit != null && lens2) {
      Promise.all([lens, lens2].map((l) => unitValues(st.level, l, U))).then((vs) => {
        if (hoverUnit === p.unit && !tip.querySelector('.t3')) tipAdd(tipTwo([lens, lens2].map((l, k) => [l, vs[k] ? `<div class="t3"><b>${fmtValue(vs[k][p.unit], l)}</b> ${tipUnit(l)}</div>` : ''])));
      });
    } else if (p.unit != null && !lens.none) {
      unitValues(st.level, lens, U).then((vals) => {
        if (hoverUnit === p.unit && vals) {
          const na = SCOPE.env && lens.states && !Number.isFinite(vals[p.unit]) && rt.legend?.sc?.na;
          const extra = na ? `<div class="t3">${esc(na)}</div>` : `<div class="t3"><b>${fmtValue(vals[p.unit], lens)}</b> ${tipUnit(lens)}</div>`;
          if (!tip.querySelector('.t3')) tipAdd(extra);
        }
      });
    }
    tip.innerHTML = html + pa;
    tip.hidden = false;
    place(e.point);
  });
  m.getCanvas().addEventListener('mouseleave', () => {
    tip.hidden = true; view.setUnitHover(S.get().level, hoverUnit, false); hoverUnit = null; view.setHexHover(-1); ctx.areas?.noHover(); ctx.listings?.over(null); ctx.pollareas?.over(null);
    if (rt.boothHover != null) { rt.boothHover = null; highlightBooths(); }
  });

  m.on('zoomend', () => updateLegend()); // booth layers' "zoom in" hint
  m.on('click', (e) => {
    const st = S.get();
    if (st.measuring) return; // clicks add ruler points instead of selecting
    const p = pickAt(e.point, st.level);
    if (st.adding === 'hex') { if (p.hex != null && ctx.cs) addHex(ctx.cs.id(p.hex)); return; }
    if (st.adding === 'place') { if (p.unit != null) addPlace(st.level, p.unit); return; }
    if (ctx.areas?.on(st) && !boothTarget(e.point, false)) {
      const inPlace = !st.sel || idsOf(st.sel).includes(view.pick(e.point, st.sel.level).unit);
      if (!ctx.areas.click(e.point, inPlace) && st.booth) S.set({ booth: null });
      if (isMobile()) { tip.hidden = true; ctx.areas.noHover(); } // the card says it all; a finger does not hover
      return;
    }
    const inSel = p.hex != null && ctx.cs && (st.sel ? idsOf(st.sel).includes(ctx.cs[LEVEL_FIELD[st.sel.level]][p.hex]) : p.unit == null || hexFirst());
    // pick order: pin, filled catchment, hexagon, outlined catchment, unit
    const bt = boothTarget(e.point, p.hex != null && inSel);
    if (bt) {
      const f = bt.f.properties;
      if (bt.kind === 'pin') rt.boothSel = { el: rt.booth.el.id, uid: f.uid, loc: f.loc };
      ctx.act.selectBooth(rt.booth.el.id, bt.kind === 'pin' ? 'b' : 'c', bt.kind === 'pin' ? f.uid : f.loc, f.ac_no);
      return;
    }
    if (ctx.listings?.holds(e.over || view, e.point, p.hex != null && ctx.cs ? ctx.cs.id(p.hex) : null)) return;
    if (p.hex != null && inSel) { S.set({ hex: ctx.cs.id(p.hex), hexes: [], booth: null }); if (isMobile()) $('#side').classList.remove('peek'); return; }
    if (st.booth) S.set({ booth: null });
    if (p.unit != null) {
      if (st.sel && st.sel.level === st.level && idsOf(st.sel).includes(p.unit)) { if (st.hex) S.set({ hex: null }); return; }
      const home = stateFirst(st, p.unit);
      if (home != null) select('state', home); else select(st.level, p.unit);
    }
  });

  m.on('moveend', (e) => {
    if (e.two) return; // a step of the map beside this one: its own end is handed on (map/two.js pair)
    const st = S.get();
    updateCurState();
    updateAcDetailSoon();
    if ((st.res !== 'off' || ctx.areas?.on(st)) && (st.scope === 'view' || !st.sel || st.adding === 'hex')) updateCellsSoon(250, true);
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
  return !st.sel || (st.sel.level === 'state' && !idsOf(st.sel).includes(home)) ? home : null;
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
let tipCache = []; // of the last two variables asked for
let lastMove = null; // where the pointer is
/** The unit as short as the hover text needs it. */
const tipUnit = (l) => esc((l.unitLabel || '').replace('percentage points', 'points'));
/** Both variables of two, each with its name. */
const tipTwo = (rows) => rows.map(([l, v]) => { const { name, when } = called(l); return `<div class="t-two"><span>${esc(name)}${when ? `, ${esc(when)}` : ''}</span>${/<b>–<\/b>/.test(v) ? '<div class="t3">No data</div>' : v.replace(/(₹[^<]*<\/b>) ₹\//, '$1/')}</div>`; }).join('');
function hexTipValue(i, lens) {
  const key = JSON.stringify([lens.id, lens.year, lens.mode, lens.from, lens.density]);
  let tipVals = tipCache.find((x) => x.cs === ctx.cs && x.key === key);
  if (!tipVals) {
    const mine = { cs: ctx.cs, key, vals: null };
    tipVals = mine;
    tipCache = [mine, ...tipCache.filter((x) => x.cs === ctx.cs)].slice(0, 2);
    hexValues(ctx.cs, lens).then((v) => { mine.vals = v; if (!$('#tip').hidden && lastMove) view.map.fire('mousemove', lastMove); }); // the pointer may rest already
  }
  const v = tipVals.vals ? tipVals.vals[i] : null;
  if (tipVals.vals && ctx.poc?.naAcs?.(lens)?.has(ctx.cs.a[i])) return `<div class="t3">${esc(naText(lens))}</div>`;
  if (tipVals.vals && !Number.isFinite(v) && (tipVals.vals.na?.[i] || naAcsOf(lens)?.has(ctx.cs.a[i]))) return `<div class="t3">${esc(naText(lens))}</div>`;
  if (v == null) return '';
  // a hexagon coloured by its seat's official result (data/seatfill.js) says whose result it is
  const at = { s: ctx.cs.s[i], a: ctx.cs.a[i], p: ctx.cs.p[i] };
  const seat = Number.isFinite(v) && lens.series?.nation && (seatBehind(lens.series, lens.year, at) || (lens.mode === 'change' && seatBehind(lens.series, lens.from, at)));
  return `<div class="t3"><b>${fmtValue(v, lens)}</b> ${tipUnit(lens)}</div>${seat ? `<div class="t2">Whole seat: ${esc(U[seat.level][seat.id].name)}</div>` : ''}`;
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
  borders(st);
  hexLabels?.paintAll();
  if (!ctx.geo[st.level]) { toast('Loading boundaries…', { spin: true }); await ensureGeo(st.level); toast(''); }
  if (changed.has('level')) { views().forEach((v) => v.setUnitColours(prev.level, null)); recolour(); }
});
S.on(['sel'], () => { showSelection(); mirror(); });
// the whole website locked: choosing anything in a state a team environment covers (Karnataka: the POC) opens it in
// place, with the same keys, so no passphrase is asked (19 Dec 2026, decision 69)
// (several places: only when all of them are there, and not while more are being added)
S.on(['sel', 'adding'], (st) => {
  if (SCOPE.env || !SCOPE.locked || !st.sel || st.adding === 'place') return;
  const key = unit(st.sel)?.key;
  const to = routeFor(key, cfg.environments);
  if (to) switchEnv(to.id, { sel: `${st.sel.level}:${key}` });
});
S.on(['mask'], (st) => views().forEach((v) => v.setSelection(st.sel ? rt.selFeat : null, st.mask)));
S.on(['hex', 'hexes'], (st) => {
  // another hexagon, or none, was chosen elsewhere: the hexagons read together, and the adding, are over
  if (st.hexes.length && !st.hexes.includes(st.hex)) { S.set({ hexes: [], ...(st.adding === 'hex' ? { adding: '' } : {}) }); return; }
  if (st.adding === 'hex' && !st.hex) S.set({ adding: '' });
  views().forEach((v) => v.setHexSelection(chosenHexes(st)));
});
S.on(['adding', 'sel', 'level', 'hex', 'booth'], (st) => {
  // adding ends when the place is given up, a hexagon or booth is opened, or the map goes to another level
  if (st.adding === 'place' && (!st.sel || st.hex || st.booth || st.level !== st.sel.level)) { S.set({ adding: '' }); return; }
  document.documentElement.classList.toggle('adding', !!st.adding);
  ctx.act.searchFor?.(st.adding === 'place' ? st.sel.level : st.adding);
});
keepPresses();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.get().adding && (!e.target.closest?.('input, select, [role="dialog"]') || (e.target.id === 'search' && !e.target.value))) stopAdding(); });
S.on(['here'], (st) => views().forEach((v) => v.setHere(st.here)));
S.on(['res', 'scope', 'sel'], () => updateCellsSoon(st0Ready ? 50 : 0));
S.on(['adding'], (st, prev) => { if ((st.adding === 'hex' || prev.adding === 'hex') && st.scope !== 'view' && st.sel) updateCellsSoon(50); });
S.on(['var', 'year', 'mode', 'from', 'density', 'scale', 'hexLines', 'threeD', 'opacity', 'var2', 'year2', 'view2'], (st) => {
  const lens = lensOf(st);
  const lens2 = twoMode(st) ? lens2Of(st) : null;
  if (st.res !== 'off' && !!rt.unitOnly !== unitOnly(lens)) updateCellsSoon(0); // to or from a unit-only series
  else if (st.res === 'off' && !!ctx.cs !== !!ctx.areas?.on(st)) updateCellsSoon(0); // hexagons off: only Areas need their classes
  else if (ctx.cs && !lens.none && !resAvailable(lens, ctx.cs.res)) updateCellsSoon(0);
  else if (ctx.cs && (rt.forTwo || (lens2 && !resAvailable(lens2, ctx.cs.res)))) updateCellsSoon(0); // the size follows both variables, or the first alone again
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
  if (twoMode(st)) return; // the second variable has the map: the switch counts again without it
  view.map.easeTo({ pitch: st.threeD ? (cfg.hex.pitch_3d ?? 52) : 0, duration: 900 });
});
view.map.on('no3d', () => toast('3D could not be loaded. Check the connection and try again.', { ttl: 6000 }));
S.on(['compare'], (st, prev) => { if (st.compare && prev.compare) { mirror(); recolour(); } }); // on and off: map/two.js arrange
S.on(['var2', 'view2'], () => { $('#tip').hidden = true; }); // its words and its place belong to the view before
S.on(['comparePos'], positionSwipe);
S.on(['sel', 'hex', 'hexes', 'area', 'adding', 'booth', 'panel', 'tab', 'filter', 'limit', 'level', 'bel', 'each', 'ref'], () => renderPanel());
S.on(['measuring'], (st) => {
  if (!st.measuring) return;
  $('#tip').hidden = true;
  view.setUnitHover(st.level, hoverUnit, false);
  hoverUnit = null;
  view.map.getCanvas().style.cursor = '';
});
// your own position (Find me) is never written into shareable links
S.on(null, (st) => writeHash({ ...st, sel: st.sel ? { level: st.sel.level, key: unit(st.sel).key } : null, view: st.sel || st.here ? null : st.view, hex: st.here ? null : st.hex, hexes: st.here ? [] : st.hexes }, DEFAULTS));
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
initCompare(ctx);
initRelation(ctx);
initMore(ctx);
initTwo(ctx, { second: setCompare, home: HOME, padding });
initSearch(ctx);
initStatusBar(ctx);
initMeasure(ctx);
// the three-column layout: map bar, politics cards, topic cards, stories and seat hexagons (js/poc)
if (SCOPE.columns) { ctx.repaint = recolour; ctx.fit = fit; import('./poc/index.js').then((m) => m.initPoc(ctx, { view: !!hash.view })).catch((e) => console.error(e)); }
if (cfg.areas) {
  ctx.areas = (await import('./areas.js')).initAreas(ctx, { recolour, fit, isMobile, changed: () => { $('#tip').hidden = true; updateCellsSoon(0); renderPanel(); } });
  renderLens();
}
if (cfg.listings) import('./listings.js').then((m) => m.initListings(ctx, views)).catch((e) => console.error(e));
if (cfg.pollareas) import('./pollareas.js').then((m) => m.initPollAreas(ctx, views)).catch((e) => console.error(e));
view.collapseAttribution();
wireMap();
wireMenu();
subscribe();
if (st0.adding) { document.documentElement.classList.add('adding'); ctx.act.searchFor?.(st0.adding === 'place' ? st0.sel.level : st0.adding); }
if (st0.hexNames) showHexNames();
if (st0.sel) { showSelection(); if (!hash.view) fit(U[st0.sel.level][st0.sel.id].bbox, { duration: 0 }); }
if (st0.threeD) view.map.setPitch(cfg.hex.pitch_3d ?? 52);
const second = ctx.two.start(!!hash.view); // two maps or a swipe from the link
st0Ready = true;
if (isMobile() && !st0.sel) $('#side').classList.add('peek'); // phones open on the map with a short sheet
renderPanel(); // sidebar first; hexagons follow
await updateCells();
cellsIn = true;
if (ctx.cview) recolour(); else second.then(() => { if (ctx.cview) recolour(); });
if (S.get().hex) views().forEach((v) => v.setHexSelection(chosenHexes(S.get()))); // from the link: in the state since the start, so no change draws its outline
updateCurState();
renderLens();
renderTimeline();
if (linkNote) toast(esc(linkNote), { ttl: 9000, keep: true });
initPrefetch(ctx);
// warm the other boundary layers once the first view is done, so they don't compete with it
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1));
setTimeout(() => idle(() => ['district', 'pc', 'ac'].forEach((l, i) => setTimeout(() => ensureGeo(l), i * 1500))), 6000);
