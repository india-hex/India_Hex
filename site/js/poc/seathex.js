/* global h3 */
// Hexagons in the selected seat (Karnataka POC, Layers panel): Off | Centre rule | Area share.
//   Centre rule  the seat's H8 hexagons whose centre is inside it; red: under half of it inside; dashed red:
//                centre outside but over half inside
//   Area share   every hexagon touching the seat, shaded by the share of it inside (40% inside counts 0.40)
// A one-line readout counts them; hovering a border hexagon shows its split between seats.
// Data (POC build, encrypted): data/seathex/ac/<ac_no>.json {res, whole, split, centre}, data/seathex/splits.json.
import { xfetch } from '../data/shards.js';
import { unit, units } from '../data/units.js';
import { escName } from '../scales.js';
import { layersHook, renderLens } from '../ui/controls.js';

let CTX = null;
let mode = 'off';
let cur = null; // {no, counts}
let splits = null;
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
  ctx.view.map.on('mousemove', hover);
  ctx.poc.splitOf = splitOf;
  ctx.poc.seatHex = { set: setMode, get: () => mode };
  renderLens();
}

function setMode(m) {
  mode = MODES.some(([k]) => k === m) ? m : 'off';
  draw();
}

const json = (p) => {
  if (!files.has(p)) files.set(p, xfetch(`data/seathex/${p}?v=${CTX.cfg.version}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return files.get(p);
};

/** How a hexagon splits between seats: [[ac_no, permille], ...] largest first, or null when it lies in one. */
async function splitOf(h3id) {
  splits ||= await json('splits.json');
  const s = splits?.[h3id];
  return s ? [...s].sort((a, b) => b[1] - a[1]) : null;
}

function row(st) {
  const u = st.sel?.level === 'ac' ? unit(st.sel) : null;
  let read = '';
  if (mode !== 'off') {
    if (!u) read = 'Select an Assembly seat to see its hexagons.';
    else if (cur?.no === u.no && cur.counts) {
      const c = cur.counts;
      read = mode === 'ctr'
        ? `${c.ctr.toLocaleString('en-IN')} hexagons with the centre inside · ${c.warn} under half inside (red) · ${c.out} over half inside, centre outside (dashed red)`
        : `${c.sum.toLocaleString('en-IN', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} hexagons: ${c.whole.toLocaleString('en-IN')} whole, ${c.split.toLocaleString('en-IN')} split · shading shows the share inside`;
    } else read = 'Loading…';
  }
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
  if (mode === 'off' || !u) { cur = null; clear(); renderLens(); return; }
  if (cur?.no !== u.no) cur = { no: u.no, counts: null };
  renderLens();
  const d = await json(`ac/${u.no}.json`);
  if (t !== drawTok) return;
  if (!d) { clear(); return; }
  const res = d.res || 8;
  const whole = h3.uncompactCells(d.whole || [], res);
  const share = new Map(whole.map((c) => [c, 1]));
  for (const [c, pm] of d.split || []) share.set(c, pm / 1000);
  const ctr = new Set(h3.uncompactCells(d.centre || [], res));
  const feats = [];
  const add = (c, k, o) => { const ring = h3.cellToBoundary(c, true); ring.push(ring[0]); feats.push({ type: 'Feature', properties: { cell: c, k, o, s: share.get(c) || 0 }, geometry: { type: 'Polygon', coordinates: [ring] } }); };
  let warn = 0; let out = 0;
  if (mode === 'shr') share.forEach((s, c) => add(c, s < 1 ? 'part' : 'whole', 0.06 + 0.4 * s));
  else {
    ctr.forEach((c) => { const s = share.get(c) || 0; if (s < 0.5) warn++; add(c, s < 0.5 ? 'warn' : 'in', s < 0.5 ? 0.5 : 0.3); });
    share.forEach((s, c) => { if (!ctr.has(c) && s >= 0.5) { out++; add(c, 'out', 0); } });
  }
  const sum = whole.length + (d.split || []).reduce((a, [, pm]) => a + pm / 1000, 0);
  cur = { no: u.no, counts: { ctr: ctr.size, warn, out, sum, whole: whole.length, split: (d.split || []).length } };
  paint({ type: 'FeatureCollection', features: feats });
  renderLens();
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
    const names = (no) => units().ac.find((a) => a.no === no);
    const pc = sp && sp.length > 1 ? whole100(sp.map(([, pm]) => pm)) : [];
    const parts = sp && sp.length > 1 ? sp.map(([no], i) => `${pc[i]}% ${escName(names(no)?.name || `AC ${no}`)}`)
      : [`all in ${escName(names(cur.no)?.name || `AC ${cur.no}`)}`];
    tip.insertAdjacentHTML('beforeend', `<div class="t2 shx-tip">${sp && sp.length > 1 ? 'Split between seats: ' : 'This hexagon is '}${parts.join(' · ')}</div>`);
  });
}
