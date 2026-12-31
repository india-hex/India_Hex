// Official polling station areas (config "pollareas"): the outlines that the state's mapping centre drew for every polling
// station, as thin lines over the map, beside the booth pins. Only where the config has them (Karnataka); loaded by main.js.
//   store   pareas: the switch "Official polling station areas" in the Booths group of the Layers panel (off; `pa` in the address)
//   data    data/pollareas/<set>.pmtiles (pipeline/pollareas.py): layer `a` the areas (i number in the file, s seat, n station
//           number, t station name), layer `l` their lines, each line between two areas once
// Which set follows the election: the one on the map, else the one of the booth pins. An election without a set has no areas,
// and the switch says so. The areas answer the pointer after the pins, and add their lines to the text of a hexagon or place.
import { archiveUrl } from './booths.js';
import { lensOf, lens2Of } from './lens.js';
import { twoMode } from './map/two.js';
import { esc } from './scales.js';
import { infoFold } from './ui/info.js';
import { renderLens } from './ui/controls.js';

const HOUSE = { ae: 'Assembly', ge: 'Lok Sabha' };
const LINE = { dark: '#ffe93b', light: '#6a1fd0' }; // over imagery and dark maps, over light ones: no seat line, river or pin has them
const PARTS = ['pick', 'line', 'hover'];

let CTX = null;
let CFG = null;
let views = null; // main.js: the map, or both of two
const failed = new Set(); // sets whose file could not be read
const setOf = (id) => CFG.sets.find((s) => s.id === id);

// ---- which set ---------------------------------------------------------------------------------------
/** The election of map i: {house, year}. A map of an election by itself, all else as the booth pins; the second map by its own variable. */
function electionAt(st, i = 0) {
  const lens = !i ? lensOf(st) : twoMode(st) === 'maps' ? lens2Of(st) : CTX.rt.cmpLens || lensOf(st);
  const m = lens && !lens.none && /^(ae|ge)_/.exec(lens.id);
  if (m && lens.year) return { house: m[1], year: lens.year };
  const el = CTX.rt.booth?.el;
  return el ? { house: el.prefix.slice(0, 2), year: el.year } : null;
}
const entryOf = (e) => (e && CFG.elections.find((x) => x.house === e.house && x.year === e.year)) || null;
/** The set of map i, or null. */
export const setFor = (st, i = 0) => setOf(entryOf(electionAt(st, i))?.set) || null;

// ---- on the map ----------------------------------------------------------------------------------------
const SRC = (set) => `pa-${set.id}`;
const LAYER = (part, set) => `pa-${part}-${set.id}`;
const FROM = () => CFG.zoom[0]; // farther out the lines lie too close together to read, and the files hold none
/** The layers of a set, under the outlines of the seats and the pins (z-catch: where booth catchments stand). */
function add(v, set) {
  const m = v.map;
  const source = SRC(set);
  if (!m.getSource(source)) {
    m.addSource(source, {
      type: 'vector', tiles: [`${archiveUrl(`data/pollareas/${set.id}.pmtiles?v=${CFG.v}`)}/{z}/{x}/{y}`],
      minzoom: CFG.zoom[0], maxzoom: CFG.zoom[1], bounds: CFG.bbox, promoteId: { a: 'i' }, attribution: 'Polling station areas: KSRSAC',
    });
  }
  const put = (part, type, layer, paint, layout = {}) => m.addLayer({ id: LAYER(part, set), type, source, 'source-layer': layer, minzoom: FROM(), layout, paint }, 'z-catch');
  put('pick', 'fill', 'a', { 'fill-color': 'rgba(0,0,0,0)', 'fill-opacity': 0 }); // not seen: it answers the pointer
  put('line', 'line', 'l', { 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 13, 1.1, 15, 1.6, 18, 2.2] }, { 'line-join': 'round' });
  put('hover', 'line', 'a', { 'line-width': ['case', ['boolean', ['feature-state', 'h'], false], 3, 0] }, { 'line-join': 'round' });
}
/** Hidden, never taken off: see addLevel in areas.js. */
function show(v, set, on) {
  if (on && !v.map.getLayer(LAYER('line', set))) { add(v, set); return; }
  for (const p of PARTS) v.map.setLayoutProperty(LAYER(p, set), 'visibility', on ? 'visible' : 'none');
}
function paint(v) {
  for (const p of ['line', 'hover']) v.map.setPaintProperty(LAYER(p, v.pa), 'line-color', LINE[v.dark ? 'dark' : 'light']);
}

/** Bring the lines of every map in step with the state: called at each change that can touch them, and draws only what differs. */
export function update() {
  const st = CTX.S.get();
  views().forEach((v, i) => {
    const set = st.pareas ? setFor(st, i) : null;
    if (v.pa?.id !== set?.id) {
      if (v.pa) { light(v, null); show(v, v.pa, false); }
      if (set) show(v, set, true);
      v.pa = set;
    }
    if (set) paint(v);
  });
  say();
}

// ---- in words ----------------------------------------------------------------------------------------------
const nameOf = (e) => `${HOUSE[e.house]} ${e.year}`;
/** The line under the switch: the set, or why there is none, or that the map is too far out. */
function hint(st) {
  const e = electionAt(st);
  const set = setFor(st);
  if (!set) return e ? `None exist for ${nameOf(e)}` : 'Choose an election';
  if (st.pareas && failed.has(set.id)) return 'Could not be loaded';
  if (st.pareas && CTX.view.map.getZoom() < FROM()) return 'Zoom in to see them';
  return set.label[0].toUpperCase() + set.label.slice(1);
}
/** Behind the "i": who drew them, which set this is, how far its numbers are proven, what they may not be used for. */
function notes(st) {
  const e = electionAt(st);
  const x = entryOf(e);
  const set = setFor(st);
  return [
    `${esc(CFG.maker)} drew an area for every polling station.`,
    set && `${esc(nameOf(e))} is shown with the ${esc(set.label)}: ${set.n.toLocaleString('en-IN')} areas.${set.note ? ` ${esc(set.note)}` : ''}`,
    x && (x.proven >= 100 ? 'All its booth numbers are proven to mean these areas.'
      : `For ${x.proven}% of its votes it is proven that the booth number in the result means the area with that number. For the others the number may stand for another area.`),
    esc(CFG.none),
    esc(CFG.terms),
  ];
}
let drawn = ''; // the rows as they stand in the panel
/** The rows of the Booths group in the Layers panel. */
function row(st) {
  const set = setFor(st);
  drawn = `<div class="pa-row" id="paRow"><div class="lab row"><label class="tog${set ? '' : ' dis'}">Official polling station areas<input type="checkbox" data-tog="pareas"${st.pareas && set ? ' checked' : ''}${set ? '' : ' disabled'}><i></i></label></div>
    <div class="pa-sub"><span id="paHint">${esc(hint(st))}</span>${infoFold(notes(st), 'About these areas', 'pollareas')}</div></div>`;
  return drawn;
}
/** What changes while the panel is not drawn anew: the election of the pins, the zoom, a file that fails. */
function say() {
  const el = document.getElementById('paRow');
  const was = drawn;
  if (el && row(CTX.S.get()) !== was) el.outerHTML = drawn;
}

// ---- the pointer ---------------------------------------------------------------------------------------------
/** Light up the outline of the area under the pointer. */
function light(v, i) {
  if ((v.paOn ?? null) === i) return;
  const at = (id) => ({ source: SRC(v.pa), sourceLayer: 'a', id });
  if (v.paOn != null) v.map.setFeatureState(at(v.paOn), { h: false });
  if (i != null) v.map.setFeatureState(at(i), { h: true });
  v.paOn = i;
}
/** The pointer is at `point` of map v (null: at no area, or a pin answers): the lines about the area there, or ''. */
function over(v, point) {
  const f = point && v.pa ? v.map.queryRenderedFeatures(point, { layers: [LAYER('pick', v.pa)] })[0] : null;
  for (const x of views()) light(x, x === v && f ? f.properties.i : null);
  if (!f) return '';
  const { n, s, t } = f.properties;
  const state = CTX.cfg.booths.elections[0].state;
  const seat = CTX.act.acOf(state, s)?.name || `Seat ${s}`;
  return `<div class="pa-tip"><div class="t1">${n == null ? 'Polling station area' : `Polling station ${n}`}</div>${t ? `<div>${esc(t)}</div>` : ''}<div class="t2">${esc(seat)} · ${esc(v.pa.label)}</div></div>`;
}

export function initPollAreas(ctx, maps) {
  CTX = ctx;
  CFG = ctx.cfg.pollareas;
  views = maps;
  const { S, view } = ctx;
  S.on(['pareas', 'bel', 'var', 'year', 'mode', 'var2', 'year2', 'view2', 'compare', 'basemap', 'sel'], update);
  view.map.on('zoomend', say);
  view.map.on('error', (e) => { // a tile that does not come says so in the row; the next good one takes it back
    const set = CFG.sets.find((x) => SRC(x) === e.sourceId);
    if (set && !failed.has(set.id)) { failed.add(set.id); say(); }
  });
  view.map.on('sourcedata', (e) => {
    const set = e.tile && failed.size && CFG.sets.find((x) => SRC(x) === e.sourceId);
    if (set && e.tile.state === 'loaded' && failed.delete(set.id)) say();
  });
  ctx.pollareas = { row, over, update, setFor, on: (st) => st.pareas && !!setFor(st) };
  renderLens();
  update();
}
