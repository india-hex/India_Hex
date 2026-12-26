/* global h3 */
// Hexagons in the selected seat (environments with data/seathex, i.e. the Karnataka POC; Layers panel): Off | Centre rule | Area share.
//   Centre rule  the seat's H8 hexagons whose centre is inside it; red: under half of it inside; dashed red:
//                centre outside but over half inside
//   Area share   every hexagon touching the seat, shaded by the share of it inside (40% inside counts 0.40)
// A one-line readout counts them; hovering a border hexagon shows its split between seats.
// It also works out the seat's value of the variable on the map from its H8 hexagons under the rule chosen, beside
// the seat's own figure: counts (agg "sum") are added up (area share: value × share inside); an average is
// weighted by the count it is a share of (config `weight`; votes and electors by their names), else by area. Shown in Layers and in the politics seat view.
// Data (POC build, encrypted): data/seathex/ac/<ac_no>.json {res, whole, split, centre}, data/seathex/splits.json
// (cells -> [[AC number, permille], ...]). India (config seathex.by_state, pipeline/seathex.py): one folder per state
// under the H8 data site, data/hex/h8/seathex/<state slug>/ac/<ac_no>.json and splits.json, with AC unit ids in splits
// (seathex.ids 'unit'), because AC numbers repeat across states.
import { xfetch } from '../data/shards.js';
import { unit, units, rawUnitValues, idsOf } from '../data/units.js';
import { weightOf } from '../data/combine.js';
import { cellSet, values } from '../data/hexstore.js';
import { lensOf, seriesById } from '../lens.js';
import { esc, escName, compact, fmtValue } from '../scales.js';
import { layersHook, renderLens } from '../ui/controls.js';

let CTX = null;
let mode = 'off';
let cur = null; // {id, us, counts, calc}; id and us: the seat, or several read as one
const splitFiles = new Map(); // folder -> Promise<{cell: [[AC, permille], ...]}>
const files = new Map();
const IDS = ['poc-shx-fill', 'poc-shx-line', 'poc-shx-dash'];
const HEX = '#8f72ff';
const WARN = '#ef4444';
const MODES = [['off', 'Off'], ['ctr', 'Centre rule'], ['shr', 'Area share']];

export function initSeatHex(ctx) {
  CTX = ctx;
  if (!ctx.cfg.seathex) return;
  layersHook(row);
  document.getElementById('lensBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-shx]');
    if (b) setMode(b.dataset.shx);
  });
  ctx.S.on(['sel'], () => draw());
  ctx.S.on(['var', 'year', 'res', 'mode', 'threeD'], () => setTimeout(toTop, 80));
  ctx.S.on(['var', 'year', 'mode', 'from'], () => { if (mode !== 'off' && cur?.cells) work(); });
  ctx.view.map.on('mousemove', hover);
  ctx.poc.splitOf = splitOf;
  ctx.poc.seatHex = { set: setMode, get: () => mode, line: () => calcLine(), calc: () => cur?.calc || null };
  renderLens();
}

function setMode(m) {
  mode = MODES.some(([k]) => k === m) ? m : 'off';
  draw();
}

/** The folder of a seat's files: the environment's data/seathex/, or on India its state's folder on the H8 data site. */
const slug = (k) => String(k).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
function dirOf(u) {
  const c = CTX.cfg.seathex;
  if (!c.by_state) return 'data/seathex/';
  const st = units().state[u.st];
  return `${CTX.cfg.hex?.res_base?.[String(c.res || 8)] || ''}data/hex/h${c.res || 8}/seathex/${slug(st?.key ?? '')}/`;
}

const json = (path) => {
  if (!files.has(path)) files.set(path, xfetch(`${path}?v=${CTX.cfg.version}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return files.get(path);
};

/** The seat an entry of splits.json names: an AC number (POC) or an AC unit id (India). */
const acOf = (k) => (CTX.cfg.seathex.ids === 'unit' ? units().ac[k] : units().ac.find((a) => a.no === k));

/** How a hexagon splits between seats: [[ac_no, permille], ...] largest first, or null when it lies in one. */
async function splitOf(h3id) {
  for (const dir of new Set((cur?.us || []).map(dirOf))) {
    if (!splitFiles.has(dir)) splitFiles.set(dir, json(`${dir}splits.json`));
    const s = (await splitFiles.get(dir))?.[h3id];
    if (s) return [...s].sort((a, b) => b[1] - a[1]);
  }
  return null;
}

function row(st) {
  const u = st.sel?.level === 'ac' ? unit(st.sel) : null;
  let read = '';
  if (mode !== 'off') {
    if (!u) read = 'Select a Vidhan Sabha seat to see its hexagons.'; // several seats: all of theirs
    else if (cur?.id === u.id && cur.counts) {
      const c = cur.counts;
      read = mode === 'ctr'
        ? `${c.ctr.toLocaleString('en-IN')} hexagons with the centre inside · ${c.warn} under half inside (red) · ${c.out} over half inside, centre outside (dashed red)`
        : `${c.sum.toLocaleString('en-IN', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} hexagons: ${c.whole.toLocaleString('en-IN')} whole, ${c.split.toLocaleString('en-IN')} split · shading shows the share inside`;
    } else read = 'Loading…';
  }
  const line = calcLine();
  if (line) read += `<span class="shx-calc" id="shxCalc">${line}</span>`;
  return `<div class="stack-row poc-shx"><div class="lab">Hexagons in the selected seat</div>
    <div class="seg sm" role="group" aria-label="Hexagons in the selected seat">${MODES.map(([k, l]) => `<button data-shx="${k}" class="${mode === k ? 'on' : ''}" aria-pressed="${mode === k}">${l}</button>`).join('')}</div>
    ${read ? `<div class="shx-read" id="shxRead">${read}</div>` : ''}</div>`;
}

function clear() {
  const m = CTX.view.map;
  if (m.getSource('poc-shx')) m.getSource('poc-shx').setData({ type: 'FeatureCollection', features: [] });
}

function toTop() {
  const m = CTX.view.map;
  for (const id of IDS) if (m.getLayer(id)) m.moveLayer(id);
}

let drawTok = 0;
async function draw() {
  const t = ++drawTok;
  const st = CTX.S.get();
  const u = st.sel?.level === 'ac' ? unit(st.sel) : null;
  if (mode === 'off' || !u) { cur = null; clear(); renderLens(); paintCalc(); return; }
  const us = idsOf(st.sel).map((id) => units().ac[id]);
  if (cur?.id !== u.id) cur = { id: u.id, us, counts: null };
  renderLens();
  const ds = (await Promise.all(us.map((x) => json(`${dirOf(x)}ac/${x.no}.json`)))).filter(Boolean);
  if (t !== drawTok) return;
  if (!ds.length) { clear(); return; }
  const res = ds[0].res || 8;
  // several seats: a hexagon on the line between two of them is inside with both its parts
  const share = new Map();
  for (const d of ds) {
    for (const c of h3.uncompactCells(d.whole || [], res)) share.set(c, 1);
    for (const [c, pm] of d.split || []) share.set(c, Math.min(1, Math.round(1000 * (share.get(c) || 0) + pm) / 1000));
  }
  const whole = [...share].filter(([, s]) => s >= 1);
  const parts = [...share].filter(([, s]) => s < 1);
  const ctr = new Set(ds.flatMap((d) => h3.uncompactCells(d.centre || [], res)));
  const feats = [];
  const add = (c, k, o) => { const ring = h3.cellToBoundary(c, true); ring.push(ring[0]); feats.push({ type: 'Feature', properties: { cell: c, k, o, s: share.get(c) || 0 }, geometry: { type: 'Polygon', coordinates: [ring] } }); };
  let warn = 0; let out = 0;
  if (mode === 'shr') share.forEach((s, c) => add(c, s < 1 ? 'part' : 'whole', 0.06 + 0.4 * s));
  else {
    ctr.forEach((c) => { const s = share.get(c) || 0; if (s < 0.5) warn++; add(c, s < 0.5 ? 'warn' : 'in', s < 0.5 ? 0.5 : 0.3); });
    share.forEach((s, c) => { if (!ctr.has(c) && s >= 0.5) { out++; add(c, 'out', 0); } });
  }
  const sum = whole.length + parts.reduce((a, [, s]) => a + s, 0);
  cur = { id: u.id, us, counts: { ctr: ctr.size, warn, out, sum, whole: whole.length, split: parts.length }, cells: { share, ctr }, calc: null };
  paint({ type: 'FeatureCollection', features: feats });
  renderLens();
  work();
}

// ---- the seat's value from its hexagons ---------------------------------------------------------------------
const H8 = 8;
let csCache = null; // {id, cs}
let workTok = 0;

/** The count a share or rate is a fraction of, when the data has it at H8: votes, electors, households or sown land
 *  (data/combine.js weightOf). One seat of India: only what the build says (config `weight`), as before. */
const denominator = (s) => (CTX.cfg.seathex.by_state && cur.us.length < 2 ? s.weight || null : weightOf(s));

/** The year of the count closest to the year shown. */
function nearYear(d, y) {
  const ys = d.res_years?.[String(H8)] || d.years || [];
  if (!ys.length || y == null || ys.includes(y)) return y;
  return ys.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a));
}

/** Sum, or average weighted by the count it is a share of (else by area), of one series-year over the seat's hexagons, under both rules. */
async function fromHexagons(s, year) {
  const { share, ctr } = cur.cells;
  if (csCache?.id !== cur.id) {
    csCache = { id: cur.id, cs: await cellSet(H8, cur.us.map(({ bbox: [w, so, e, n] }) => [w - 0.01, so - 0.01, e + 0.01, n + 0.01]), { places: cur.us.length < 2 }) };
  }
  const { cs } = csCache;
  const add = s.agg === 'sum';
  const dn = add ? null : denominator(s);
  const ds = dn && seriesById(dn.id);
  const [v, wv] = await Promise.all([values(cs, s, year), ds?.q?.[String(H8)] ? values(cs, ds, nearYear(ds, year)).catch(() => null) : null]);
  if (!v) return null;
  const at = new Map();
  const wt = wv ? new Map() : null;
  for (let i = 0; i < cs.n; i++) { at.set(cs.h[i], v[i]); if (wt) wt.set(cs.h[i], wv[i]); }
  const wOf = (c) => (wt ? wt.get(c) : 1);
  let cv = 0; let cw = 0; let sv = 0; let sw = 0;
  for (const c of ctr) { const x = at.get(c); const k = add ? 1 : wOf(c); if (Number.isFinite(x) && Number.isFinite(k)) { cv += x * k; cw += k; } }
  share.forEach((f, c) => { const x = at.get(c); const k = (add ? 1 : wOf(c)) * f; if (Number.isFinite(x) && Number.isFinite(k)) { sv += x * k; sw += k; } });
  const few = (w) => !add && wt && dn.min && w < dn.min; // too few to say something about the seat (config weight.min)
  if (few(cw)) cw = 0;
  if (few(sw)) sw = 0;
  return {
    ctr: cw > 0 ? (add ? cv : cv / cw) : null,
    shr: sw > 0 ? (add ? sv : sv / sw) : null,
    by: add ? '' : wt ? `weighted by ${dn.word}` : 'area-weighted average',
  };
}

async function work() {
  const t = ++workTok;
  if (!cur?.cells) return;
  const lens = lensOf(CTX.S.get());
  const s = lens.none ? null : lens.series;
  let calc;
  if (!s) calc = null;
  else if (lens.categorical || !['sum', 'mean', 'median', 'wmean'].includes(s.agg) || (s.agg === 'median' && cur.us.length > 1)) calc = { s, skip: 'not a number to add up' };
  else if (!s.q?.[String(H8)] || (s.res_years?.[String(H8)] && lens.year != null && !s.res_years[String(H8)].includes(lens.year))) calc = { s, skip: 'not available at H8' };
  else {
    cur.calc = { s, wait: true };
    paintCalc();
    try {
      const ch = lens.mode === 'change' && lens.from != null;
      const [a, b] = await Promise.all([fromHexagons(s, lens.year), ch ? fromHexagons(s, lens.from) : null]);
      const [ua, ub] = await Promise.all([rawUnitValues(s.id, 'ac', lens.year).catch(() => null), ch ? rawUnitValues(s.id, 'ac', lens.from).catch(() => null) : null]);
      if (t !== workTok) return;
      const d = (x, y) => (x == null || !Number.isFinite(x) ? null : ch ? (y == null || !Number.isFinite(y) ? null : x - y) : x);
      const seat = d(ua?.[cur.id], ub?.[cur.id]);
      calc = a ? { s, lens, ctr: d(a.ctr, b?.ctr), shr: d(a.shr, b?.shr), seat, by: a.by } : { s, skip: 'not available at H8' };
    } catch { calc = { s, skip: 'not available at H8' }; }
  }
  if (t !== workTok) return;
  cur.calc = calc;
  paintCalc();
}

const fmt = (v, c) => {
  if (v == null) return '–';
  const big = c.s.agg === 'sum' && Math.abs(v) >= 1e5;
  const txt = big ? compact(Math.abs(v)) : fmtValue(Math.abs(v), c.lens, { short: true });
  return `${v < 0 ? '−' : c.lens.mode === 'change' && v > 0 ? '+' : ''}${txt}`;
};

/** "Population · centre rule 2.41 lakh (412 hexagons) · seat figure 2.39 lakh" for the rule chosen. */
function calcLine() {
  const c = cur?.calc;
  if (mode === 'off' || !c) return '';
  const name = esc(c.s.label);
  if (c.skip) return `${name} · ${c.skip}`;
  if (c.wait) return `${name} · working it out…`;
  const k = cur.counts;
  const n = mode === 'ctr' ? `${k.ctr.toLocaleString('en-IN')} hexagons` : `${k.sum.toLocaleString('en-IN', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} hexagons`;
  const how = c.by ? `, ${c.by}` : '';
  return `${name} · ${mode === 'ctr' ? 'centre rule' : 'area share'} <b>${fmt(mode === 'ctr' ? c.ctr : c.shr, c)}</b> (${n}${how}) · ${cur.us.length > 1 ? 'figure of the seats' : 'seat figure'} <b>${fmt(c.seat, c)}</b>`;
}

function paintCalc() {
  const html = calcLine();
  const a = document.getElementById('shxCalc');
  if (a) a.innerHTML = html; else renderLens();
  const b = document.getElementById('pocShxLine');
  if (b) { b.innerHTML = html; b.hidden = !html; }
}

function paint(data) {
  const m = CTX.view.map;
  if (m.getSource('poc-shx')) m.getSource('poc-shx').setData(data);
  else {
    m.addSource('poc-shx', { type: 'geojson', data });
    const col = ['match', ['get', 'k'], 'warn', WARN, 'out', WARN, HEX];
    m.addLayer({ id: IDS[0], type: 'fill', source: 'poc-shx', paint: { 'fill-color': col, 'fill-opacity': ['get', 'o'] } });
    m.addLayer({ id: IDS[1], type: 'line', source: 'poc-shx', filter: ['in', ['get', 'k'], ['literal', ['whole', 'in', 'warn']]], paint: { 'line-color': HEX, 'line-width': 0.8 } });
    m.addLayer({ id: IDS[2], type: 'line', source: 'poc-shx', filter: ['in', ['get', 'k'], ['literal', ['part', 'out']]], paint: { 'line-color': col, 'line-width': ['match', ['get', 'k'], 'out', 1.6, 1], 'line-dasharray': [2, 1.5] } });
  }
  toTop();
}

/** Whole percentages that add up to exactly 100 (largest remainder), from per-mille shares. */
function whole100(pm) {
  const tot = pm.reduce((a, b) => a + b, 0) || 1;
  const raw = pm.map((x) => (x * 100) / tot);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i] += 1; left -= 1; } });
  return out;
}

/** Hovering a hexagon of the layer: its split between seats, under the map's own hover text. */
function hover(e) {
  if (mode === 'off' || !cur) return;
  const m = CTX.view.map;
  const f = m.getLayer(IDS[0]) ? m.queryRenderedFeatures(e.point, { layers: [IDS[0]] })[0] : null;
  if (!f) return;
  const cell = f.properties.cell;
  splitOf(cell).then((sp) => {
    const tip = document.getElementById('tip');
    if (!tip || tip.hidden) return;
    tip.querySelector('.shx-tip')?.remove();
    const pc = sp && sp.length > 1 ? whole100(sp.map(([, pm]) => pm)) : [];
    const parts = sp && sp.length > 1 ? sp.map(([k], i) => `${pc[i]}% ${escName(acOf(k)?.name || `AC ${k}`)}`)
      : [`all in ${cur.us.length > 1 ? 'one of the seats' : escName(cur.us[0].name)}`];
    tip.insertAdjacentHTML('beforeend', `<div class="t2 shx-tip">${sp && sp.length > 1 ? 'Split between seats: ' : 'This hexagon is '}${parts.join(' · ')}</div>`);
  });
}
