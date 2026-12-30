// Areas (config "areas"): election results on the outlines of districts, taluks, hoblis, gram panchayats with towns, and
// villages with wards, in place of the hexagons. The map bar still chooses what is shown, and the colours are those of the
// hexagons for the same variable, so the two views can be compared. Loaded only where the config has areas (main.js).
//   store   areas: '' (hexagons) | 'auto' (the level follows the zoom) | a level's id; area: the key of the chosen area
//   data    data/areas/<level>.pmtiles (outlines, numbered), <level>_names.json, <level>_<election>.json (pipeline/areas.py)
import { xfetch } from './data/shards.js';
import { archiveUrl } from './booths.js';
import { lensOf } from './lens.js';
import { colourOf, rampFor, scaleFromValues, fmtValue, esc, escName } from './scales.js';
import { NO_SECOND } from './map/two.js';
import { searchNames } from './ui/search.js';
import { HOUSE_NAME } from './poc/model.js';

const LETTER = { d: 'district', t: 'taluk', h: 'hobli', p: 'panchayat', n: 'panchayat', v: 'village', w: 'village' };
const ONE = { d: 'District', t: 'Taluk', h: 'Hobli', p: 'Gram panchayat', n: 'Town', v: 'Village', w: 'Ward' };
const NONE = 'rgba(0,0,0,0)';
const NO_RESULT = 'No result';
const WHY = ['', 'Fewer than 20 votes here', 'Most of the votes here are missing in the booth results', 'No voters live here'];
const LABELS_FROM = { district: 5.4, taluk: 7.2 }; // names on the map; further in the background map writes the same names
const LINES_FROM = { district: 0, taluk: 0, hobli: 6.6, panchayat: 8.2, village: 10 }; // the borders between areas; further out they would hide the colours

let CTX = null;
let CFG = null;
let MAIN = null; // main.js: {recolour, fit, isMobile}
const levels = () => CFG.levels;
const levelOf = (id) => CFG.levels.find((l) => l.id === id);
export const levelOfKey = (key) => LETTER[key?.[0]] || '';

// ---- data ----------------------------------------------------------------------------------------
const files = new Map(); // path -> Promise of its content, kept; a failed download is tried again
function load(name) {
  if (!files.has(name)) {
    files.set(name, xfetch(`data/areas/${name}.json?v=${CFG.v}`).then((r) => { if (!r.ok) throw new Error(`${r.status} ${name}`); return r.json(); })
      .catch((e) => { files.delete(name); throw e; }));
  }
  return files.get(name);
}
const NAMES = {}; // level -> its names once they are here
const names = (level) => load(`${level}_names`).then((n) => { if (!NAMES[level]) { n.at = new Map(n.key.map((k, i) => [k, i])); NAMES[level] = n; } return NAMES[level]; });
const electionAt = (house, year) => CFG.elections.find((e) => e.house === house && e.year === year);

/** An area's name as the website writes it. */
function nameOf(level, i) {
  const n = NAMES[level];
  if (n.key[i][0] === 'w') return `Ward ${n.no[i]}${n.name[i] ? `, ${n.name[i]}` : ''}`;
  return n.name[i];
}
const kindOf = (level, i) => (level === 'panchayat' && NAMES[level].type[i]) || ONE[NAMES[level].key[i][0]];
const boxOf = (level, i) => { const [w, s, dx, dy] = NAMES[level].box.slice(6 * i, 6 * i + 4).map((x) => x / 1e4); return [w, s, w + dx, s + dy]; };
const pointOf = (level, i) => { const b = NAMES[level].box; return [(b[6 * i] + b[6 * i + 4]) / 1e4, (b[6 * i + 1] + b[6 * i + 5]) / 1e4]; };

/** What an area lies in, the next larger one first: [level, number]. The larger levels' names must be here. */
function within(level, i) {
  const out = [];
  let [l, k] = [level, i];
  while (l !== 'district') {
    const n = NAMES[l];
    if (l === 'village') { // -1: land without a panchayat or town
      if (n.up[k] >= 0) out.push(['panchayat', n.up[k]]);
      out.push(['hobli', n.hobli[k]]); [l, k] = ['hobli', n.hobli[k]]; continue;
    }
    [l, k] = [levels()[levels().findIndex((x) => x.id === l) - 1].id, n.up[k]];
    out.push([l, k]);
  }
  return out;
}
/** The names of a level and of all that lie above it. */
const namesUpTo = (level) => Promise.all(levels().slice(0, levels().findIndex((l) => l.id === level) + 1).map((l) => names(l.id)));
const whereText = (level, i) => within(level, i).filter(([l]) => l === 'taluk' || l === 'district').map(([l, k]) => nameOf(l, k)).join(', ');

// ---- which variables ------------------------------------------------------------------------------
/** Why Areas cannot show this variable, in one short line; '' when it can. */
export function whyNot(lens) {
  if (lens.none) return '';
  const s = CFG.series[lens.id];
  const first = CFG.elections[0];
  if (!s) return 'Areas show party vote shares, the leading party and winning margins';
  if (lens.mode !== 'value' || lens.density) return 'Areas show one election at a time, not the change between two';
  if (!s.y[lens.year]) return `Areas start with the ${HOUSE_NAME[first.house]} election of ${first.year}`;
  return '';
}
/** Areas are on and the map's variable has them. */
export function on(st = CTX.S.get(), lens = lensOf(st)) { return !!st.areas && !lens.none && !whyNot(lens); }
/** The level on the map: the chosen one, or by the zoom. */
export function levelNow(st = CTX.S.get()) {
  if (st.areas !== 'auto') return st.areas;
  const z = CTX.view.map.getZoom();
  return levels().filter((l) => z >= (l.auto ?? 0)).pop().id;
}

/** The variable's value of area i, from the four parties' shares: a sum of shares, the first two's distance, or the leading party. */
function valueOf(r, i, s, year) {
  if (r.s[0][i] < 0) return NaN;
  const p = (k) => r.s[k][i];
  const how = s.y[year];
  if (s.t === 'sum') return (how.reduce((t, w, k) => t + w * p(k), 0) / 1e4) * (s.k || 1);
  if (s.t === 'margin') { const o = [p(0), p(1), p(2), p(3)].sort((a, b) => b - a); return (o[0] - o[1]) / 1e4; }
  const first = (r.f[i] >> 2) & 3; // of two equal ones the table's leading party
  let best = -1; let at = NaN;
  for (const [cat, ps] of how) {
    const t = ps.reduce((a, k) => a + p(k), 0) + (ps.includes(first) ? 0.5 : 0);
    if (t > best) { best = t; at = cat; }
  }
  return at;
}

const FAR = 4; // points: from here on a result is an estimate that the map marks
/** How many points the shares of area i can be off, when that is much; -1: weak for another reason; 0: a sure result. */
const far = (r, i) => (r.e?.[i] >= FAR ? r.e[i] : (r.f[i] & 3) === 3 && r.s[0][i] >= 0 ? -1 : 0);

/** Everything main.js paint needs for the map on show, or null with Areas off: loaded before anything on the map changes. */
export async function values(lens, st) {
  if (!on(st, lens)) return null;
  const level = levelNow(st);
  const s = CFG.series[lens.id];
  const [r] = await Promise.all([load(`${level}_${electionAt(s.h, lens.year).key}`), names(level)]);
  const n = NAMES[level].key.length;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = valueOf(r, i, s, lens.year);
  return { level, r, v, lens };
}

// ---- the map -------------------------------------------------------------------------------------
let shown = null;     // what is on the map: {level, r, v, lens, sig}
let hovered = null;   // number of the area under the pointer
const SRC = (level) => `ar-${level}`;
const map = () => CTX.view.map;

function source(level) {
  const id = SRC(level);
  if (!map().getSource(id)) {
    const l = levelOf(level);
    map().addSource(id, { type: 'vector', tiles: [`${archiveUrl(`data/areas/${level}.pmtiles?v=${CFG.v}`)}/{z}/{x}/{y}`], minzoom: l.zoom[0], maxzoom: l.zoom[1], bounds: CFG.bbox, promoteId: 'i' });
  }
  return id;
}
/**
 * A level's layers are hidden, never taken off: when they were put back under the same name while an outline file was still on its
 * way, the file met a layer that the map library had not worked out yet, and the library threw.
 */
const PARTS = ['fill', 'rough', 'none', 'line', 'hover'];
const FILLS = ['fill', 'rough', 'none'];
const isUp = (level) => !!map().getLayer(`ar-fill-${level}`) && map().getLayoutProperty(`ar-fill-${level}`, 'visibility') !== 'none';
function each(level, parts, f) { for (const k of parts) if (map().getLayer(`ar-${k}-${level}`)) f(`ar-${k}-${level}`); }
function dropLevel(level) { if (isUp(level)) each(level, PARTS, (id) => map().setLayoutProperty(id, 'visibility', 'none')); }
function addLevel(level) {
  const m = map();
  if (isUp(level)) return;
  if (m.getLayer(`ar-fill-${level}`)) { // seen before: back as a new one, not visible until change() says so
    each(level, FILLS, (id) => m.setPaintProperty(id, 'fill-opacity', 0));
    each(level, PARTS, (id) => m.setLayoutProperty(id, 'visibility', 'visible'));
    return;
  }
  const src = { source: source(level), 'source-layer': 'a' };
  m.addLayer({ id: `ar-fill-${level}`, type: 'fill', ...src, paint: { 'fill-color': ['coalesce', ['feature-state', 'c'], NONE], 'fill-opacity': 0, 'fill-opacity-transition': { duration: 0 }, 'fill-antialias': false } }, 'z-hex');
  m.addLayer({ id: `ar-line-${level}`, type: 'line', ...src, minzoom: LINES_FROM[level], layout: { 'line-join': 'round' } }, 'z-hex');
  m.addLayer({ id: `ar-hover-${level}`, type: 'line', ...src, layout: { 'line-join': 'round' }, paint: { 'line-width': ['case', ['boolean', ['feature-state', 'h'], false], 2.4, 0], 'line-color': '#ffd68c' } }, 'z-catch');
}
/**
 * Areas without a result are hatched, as the hexagons without data (map/bulkhex.js); rough estimates carry fine dots, their
 * colour stays that of the legend. Both only close enough to see single areas.
 */
const PATTERN = {
  none: { n: 14, ink: [58, 56, 52, 190], at: (x, y) => (x + y) % 14 < 2 },
  rough: { n: 12, ink: [20, 18, 16, 120], at: (x, y) => (x < 2 && y < 2) || (x > 5 && x < 8 && y > 5 && y < 8) },
};
function mark(level, kind, ids) {
  const m = map();
  const id = `ar-${kind}-${level}`;
  if (!m.hasImage(`ar-${kind}`)) {
    const { n, ink, at } = PATTERN[kind]; // two pixels for one of the screen
    const data = new Uint8Array(4 * n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (at(x, y)) data.set(ink, 4 * (y * n + x));
    m.addImage(`ar-${kind}`, { width: n, height: n, data }, { pixelRatio: 2 });
  }
  const filter = ids.length ? ['match', ['get', 'i'], ids, true, false] : ['literal', false];
  if (m.getLayer(id)) m.setFilter(id, filter);
  else m.addLayer({ id, type: 'fill', source: source(level), 'source-layer': 'a', minzoom: LINES_FROM[level], filter, paint: { 'fill-pattern': `ar-${kind}`, 'fill-opacity': 0, 'fill-opacity-transition': { duration: 0 } } }, `ar-line-${level}`);
}

/** Fill strength and border colour of the levels on the map (Layers panel's Fill, map style). */
function style() {
  const st = CTX.S.get();
  const ink = CTX.view.dark ? '255,255,255' : '38,34,28';
  for (const { id } of levels()) {
    if (!isUp(id)) continue;
    if (id !== waiting) each(id, FILLS, (x) => map().setPaintProperty(x, 'fill-opacity', st.opacity));
    map().setPaintProperty(`ar-line-${id}`, 'line-color', `rgba(${ink},${id === waiting ? 0 : 0.42})`);
    const z0 = Math.max(4, LINES_FROM[id]);
    map().setPaintProperty(`ar-line-${id}`, 'line-width', ['interpolate', ['linear'], ['zoom'], z0, 0.35, z0 + 2, 0.7, z0 + 5, 1.1]);
  }
}

/** A new level is drawn once its outlines are here; until then the one before stays. */
let waiting = '';
let swap = null; // ends the change under way at once; the level named stays
function change(level) {
  const m = map();
  swap?.(level);
  const old = levels().map((l) => l.id).filter((l) => l !== level && isUp(l));
  if (isUp(level)) { old.forEach(dropLevel); style(); return; } // back to the one that was still there
  addLevel(level);
  waiting = old.length ? level : '';
  if (!old.length) { style(); return; }
  const done = (keep = '') => {
    m.off('sourcedata', look); m.off('idle', idle); clearTimeout(late);
    swap = null; waiting = '';
    old.filter((l) => l !== keep).forEach(dropLevel);
    style();
  };
  const look = (e) => { if (e.sourceId === SRC(level) && e.isSourceLoaded && e.tile) done(); };
  const idle = () => done();
  const late = setTimeout(() => done(), 5000);
  swap = done;
  m.on('sourcedata', look);
  m.once('idle', idle);
  style();
}

/** Colour the outlines: `sc` is the hexagons' scale for this variable (null: none could be made, then from the areas). */
export function draw(a, sc0, st, naCss) {
  const { level, v, r, lens } = a;
  const sc1 = sc0 || scaleFromValues(v, lens, rampFor(lens));
  const present = new Set();
  const none = []; const rough = [];
  const sig = JSON.stringify([level, lens.id, lens.year, sc1?.breaks, sc1?.colors]);
  const src = { source: source(level), sourceLayer: 'a' };
  if (shown?.level !== level) change(level);
  const paintAll = shown?.sig !== sig;
  const naC = naCss(1);
  const faint = sc1?.faintFirst && sc1.breaks?.length ? sc1.colors[0] : null;
  for (let i = 0; i < v.length; i++) {
    let c = colourOf(v[i], sc1);
    if (c) { present.add(v[i]); if (far(r, i)) rough.push(i); } else { none.push(i); c = naC; }
    if (c === faint) c = `${c}4d`; // the first class (none, or nearly none) is drawn faintly, as on the hexagons
    if (paintAll) map().setFeatureState({ ...src, id: i }, { c });
  }
  if (paintAll) { mark(level, 'rough', rough); mark(level, 'none', none); style(); }
  shown = { ...a, sig };
  document.documentElement.classList.add('areas-on');
  labels(st);
  outline(st);
  return { sc: sc1 && { ...sc1, na: none.length ? NO_RESULT : '', present: sc1.cat ? present : null }, scopeLabel: st.sel ? 'the hexagons of the selected place' : 'the hexagons in view', coverage: null, area: { level, r, v } };
}
/** Areas are off: nothing of them stays on the map. */
export function clear() {
  if (!shown) return;
  swap?.();
  hover(null);
  levels().forEach((l) => dropLevel(l.id));
  outlineOff();
  shown = null;
  document.documentElement.classList.remove('areas-on');
}

/** The areas' names in place of the seats' (Layers panel: Unit names). */
let labelled = '';
function labels(st) {
  const { level } = shown;
  const key = `${level}|${st.labels}`;
  if (labelled === key && CTX.rt.areaLabels) return;
  labelled = key; CTX.rt.areaLabels = true;
  const n = NAMES[level];
  CTX.view.setLabels(st.labels && LABELS_FROM[level] ? n.key.map((k, i) => ({ name: k[0] === 'w' ? `Ward ${n.no[i]}` : n.name[i], lp: pointOf(level, i), h8: n.km2[i] })) : [], LABELS_FROM[level] || 22, st.labels);
}

/** The line around the chosen area; it stays when the map goes on to another level. */
let outlined = '';
function outlineOff() { for (const id of ['ar-sel-casing', 'ar-sel']) if (map().getLayer(id)) map().removeLayer(id); outlined = ''; }
function outline(st) {
  const key = on(st) ? st.area || '' : '';
  if (key === outlined && (!key || map().getLayer('ar-sel'))) { if (key) map().setPaintProperty('ar-sel', 'line-color', CTX.view.pal.selection); return; }
  outlineOff();
  if (!key) return;
  outlined = key;
  const level = levelOfKey(key);
  names(level).then((n) => {
    if (outlined !== key || map().getLayer('ar-sel')) return;
    const i = n.at.get(key);
    if (i == null) { CTX.S.set({ area: null }); return; }
    const l = { type: 'line', source: source(level), 'source-layer': 'a', filter: ['==', ['get', 'i'], i], layout: { 'line-join': 'round' } };
    map().addLayer({ ...l, id: 'ar-sel-casing', paint: { 'line-color': '#ffffff', 'line-width': 5, 'line-opacity': 0.92 } }, 'hexsel-casing');
    map().addLayer({ ...l, id: 'ar-sel', paint: { 'line-color': CTX.view.pal.selection, 'line-width': 3 } }, 'hexsel-casing');
  }).catch((e) => console.error(e));
}

/** Number of the area under a point of the screen, or null. */
function pick(point) {
  const id = shown && `ar-fill-${shown.level}`;
  if (!id || !map().getLayer(id)) return null;
  const f = map().queryRenderedFeatures(point, { layers: [id] })[0];
  return f ? f.id : null;
}
function hover(i) {
  if (hovered && hovered.i === i && hovered.level === shown?.level) return;
  if (hovered && map().getSource(SRC(hovered.level))) map().setFeatureState({ source: SRC(hovered.level), sourceLayer: 'a', id: hovered.i }, { h: false });
  hovered = i == null ? null : { level: shown.level, i };
  if (hovered) map().setFeatureState({ source: SRC(shown.level), sourceLayer: 'a', id: i }, { h: true });
}
/** Hover text of the area under the pointer: name, what and where, the value. '' where there is none. */
export function tip(point) {
  const i = pick(point);
  hover(i);
  if (i == null) return '';
  const { level, v, r, lens } = shown;
  const val = Number.isFinite(v[i]) ? `<div class="t3"><b>${fmtValue(v[i], lens)}</b> ${esc((lens.unitLabel || '').replace('percentage points', 'points'))}</div>${careShort(r, i) ? `<div class="t2">${esc(careShort(r, i))}</div>` : ''}`
    : `<div class="t3">${esc(WHY[r.f[i] >> 5] || NO_RESULT)}</div>`;
  return `<div class="t1">${esc(nameOf(level, i))}</div>${val}`;
}
export function noHover() { hover(null); }

/** A click: the area is chosen; a place that was chosen before and does not hold the point is given up. */
export function click(point, inPlace) {
  const i = pick(point);
  if (i == null) return false;
  choose(NAMES[shown.level].key[i], { fly: false, keepPlace: inPlace });
  return true;
}

/** Choose an area; fly: from the search or the card, so the map goes there, at the area's own level unless the zoom sets it. */
export async function choose(key, { fly = true, keepPlace = true } = {}) {
  const level = levelOfKey(key);
  const n = await names(level);
  const i = n.at.get(key);
  if (i == null) return;
  const st = CTX.S.get();
  const patch = { area: key, hex: null, hexes: [], booth: null, panel: 'place', ...(keepPlace && !fly ? {} : { sel: null }) };
  if (fly && st.areas !== 'auto') patch.areas = on(st) ? level : 'auto';
  if (!on({ ...st, areas: 'auto' })) Object.assign(patch, latest());
  CTX.S.set({ ...patch, ...(on(st) ? {} : ALONE) });
  if (fly) MAIN.fit(boxOf(level, i), { maxZoom: 14 });
  if (MAIN.isMobile()) document.getElementById('side').classList.remove('peek');
}

// ---- on and off ------------------------------------------------------------------------------------
const ALONE = { ...NO_SECOND, compare: null, threeD: false, adding: '', hex: null, hexes: [] }; // what does not go with Areas
/** The latest election's leading party: for a map that shows nothing yet, or something that Areas do not have. */
function latest() {
  const e = CFG.elections.at(-1);
  const leads = Object.entries(CFG.series).filter(([, s]) => s.t === 'lead' && s.h === e.house && s.y[e.year]).sort((a, b) => a[1].y[e.year].length - b[1].y[e.year].length); // allies as one first, as the map bar
  const [id] = leads[0];
  return { var: id, year: e.year, mode: 'value', density: false };
}
export function turn(to) {
  const st = CTX.S.get();
  if (!to) { CTX.S.set({ areas: '', area: null }); return; }
  const lens = lensOf(st);
  const why = whyNot(lens);
  if (why) { CTX.act.toast(esc(why), { ttl: 4500 }); return; }
  CTX.S.set({ areas: st.areas || 'auto', ...ALONE, ...(lens.none ? latest() : {}) });
}

/** The Layers panel's rows: the switch, and with Areas on the levels in place of the hexagon sizes (`hexagons`: those rows). */
export function rows(st, hexagons) {
  const lens = lensOf(st);
  const is = on(st, lens);
  const why = whyNot(lens);
  const b = (attrs, label, cls, title = '') => `<button type="button" ${attrs} class="${cls}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;
  const sw = `<div class="seg ar-switch" role="group" aria-label="What the map draws">${b(`data-areas="" aria-pressed="${!is}"`, 'Hexagons', is ? '' : 'on')}${b(`data-areas="1" aria-pressed="${is}"${why ? ' aria-disabled="true"' : ''}`, 'Areas', is ? 'on' : why ? 'off' : '', why || 'Districts, taluks, hoblis, panchayats and villages')}</div>`;
  if (!is) return `<div class="stack-row">${sw}</div>${hexagons}`;
  const now = levelNow(st);
  const items = [['auto', 'Auto', 'The level follows the zoom'], ...levels().map((l) => [l.id, l.short, l.label])];
  return `<div class="stack-row">${sw}<div class="seg ar-levels" role="group" aria-label="Level">${items.map(([id, l, t]) => b(`data-k="areas" data-v="${id}" aria-pressed="${st.areas === id}"`, l, `${st.areas === id ? 'on' : ''}${st.areas === 'auto' && id === now ? ' shown' : ''}`, t)).join('')}</div></div>`;
}

// ---- the card --------------------------------------------------------------------------------------
/** The chosen area is on show: its key, else ''. */
export const areaShown = (st) => (st.area && on(st) ? st.area : '');
const one = (x) => (Math.round(x / 10) / 10).toFixed(1); // hundredths of a percent, rounded on whole numbers
const pct = (x) => `${one(x)}%`;
const label = (e, short = false) => `${short ? (e.house === 'ae' ? 'VS' : 'LS') : HOUSE_NAME[e.house]} ${e.year}`;

/** How far the result can be trusted, in one line; '' when there is nothing to say. */
function care(r, i) {
  const missing = r.m?.[i] || 0;
  const pts = far(r, i);
  if ((r.f[i] >> 4) & 1) return `Few votes here (${r.v[i].toLocaleString('en-IN')}): take with care.`;
  if (missing >= 10) return `About ${missing}% of the votes here are missing: take with care.`;
  if (pts > 0) return `Estimate from polling areas: can be about ${pts} points off.`;
  if (pts < 0) return 'Rough estimate: take with care.';
  return (r.f[i] & 3) === 2 ? 'Less exact here than elsewhere.' : '';
}
/** The same in the hover text, only where the map marks the area or few votes were cast. */
function careShort(r, i) {
  if ((r.f[i] >> 4) & 1) return 'Few votes';
  const pts = far(r, i);
  return pts > 0 ? `± ${pts} points` : pts < 0 ? 'Rough estimate' : '';
}

export async function card(st) {
  const key = st.area;
  const level = levelOfKey(key);
  await namesUpTo(level);
  const i = NAMES[level].at.get(key);
  if (i == null) return '';
  const lens = lensOf(st);
  const now = electionAt(CFG.series[lens.id].h, lens.year);
  const rs = await Promise.all(CFG.elections.map((e) => load(`${level}_${e.key}`).catch(() => null)));
  const P = CFG.parties;
  const lead = (r) => (r.f[i] >> 2) & 3;
  const has = (r) => !!r && r.s[0][i] >= 0;
  const cur = rs[CFG.elections.indexOf(now)];
  const dot = (k) => `<i class="sw" style="background:${P[k].color}"></i>`;
  const km2 = NAMES[level].km2[i];
  const chain = within(level, i).map(([l, k]) => `<span>${esc(kindOf(l, k) === 'Gram panchayat' ? 'Panchayat' : ONE[NAMES[l].key[k][0]])}</span><button data-act="area" data-key="${esc(NAMES[l].key[k])}">${esc(nameOf(l, k))}</button>`);
  let main;
  if (has(cur)) {
    const s = [0, 1, 2, 3].map((k) => cur.s[k][i]);
    const a = lead(cur);
    const b = [0, 1, 2, 3].filter((k) => k !== a).sort((x, y) => s[y] - s[x])[0];
    // an alliance whose parties together are ahead of the leading party: said, because the map's "Leading party" counts it as one
    const both = Object.values(CFG.series).filter((x) => x.t === 'lead' && x.y[now.year] && now.house === 'ge').flatMap((x) => x.y[now.year]).find(([, ps]) => ps.length > 1 && !ps.includes(a) && ps.reduce((t, k) => t + s[k], 0) > s[a]);
    const most = Math.max(...s);
    main = `<div class="rs-win">${dot(a)}<b>${esc(P[a].label)}</b> <span class="rs-verb">leads by</span> <b>${one(s[a] - s[b])}</b> <span class="rs-verb">points</span></div>
      ${both ? `<div class="rs-m">${both[1].map((k) => esc(P[k].label)).join(' and ')}, allies in ${now.year}, have <b>${pct(both[1].reduce((t, k) => t + s[k], 0))}</b> together</div>` : ''}
      <div class="rs-bars">${[0, 1, 2, 3].map((k) => `<div class="rs-bar" data-party="${esc(P[k].label)}"><span class="rs-l">${esc(P[k].label)}</span><span class="rs-t"><i style="width:${Math.max(0.5, (s[k] / Math.max(most, 1)) * 100).toFixed(1)}%;background:${P[k].color}"></i></span><span class="rs-v">${pct(s[k])}</span></div>`).join('')}</div>
      ${care(cur, i) ? `<p class="note ar-care">${esc(care(cur, i))}</p>` : ''}`;
  } else main = `<p class="note ar-care">${esc(cur ? WHY[cur.f[i] >> 5] || NO_RESULT : 'The result could not be loaded')}.</p>`;
  const row = (e, r) => `<tr class="${e === now ? 'on' : ''}"${e === now ? ' aria-current="true"' : ''}><th scope="row">${label(e, true)}</th>${has(r) ? P.map((p, k) => `<td${k === lead(r) ? ' class="top"' : ''}>${one(r.s[k][i])}</td>`).join('') : `<td colspan="4" class="none">${esc(r ? NO_RESULT.toLowerCase() : 'not loaded')}</td>`}</tr>`;
  return `<section class="band ar-card" data-area="${esc(key)}"><button class="icon close" data-act="closearea" title="Close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    <div class="kicker">${esc(kindOf(level, i))} · ${km2 < 10 ? km2 : Math.round(km2).toLocaleString('en-IN')} km²</div>
    <h2 class="title${/^.{19}|\S{12}/.test(nameOf(level, i)) ? ' small' : ''}">${escName(nameOf(level, i))}</h2>
    ${chain.length ? `<div class="meta ar-in">${chain.join('')}</div>` : ''}
    <div class="kicker ar-el">${esc(label(now))}</div>
    ${main}
    <table class="ar-five"><caption>Vote share, %</caption><thead><tr><td></td>${P.map((p) => `<th scope="col">${esc(p.label)}</th>`).join('')}</tr></thead><tbody>${CFG.elections.map((e, k) => row(e, rs[k])).join('')}</tbody></table>
    <p class="note">${esc(CFG.note)}. <button type="button" class="rs-link" data-act="about">More</button></p></section>`;
}

// ---- search ----------------------------------------------------------------------------------------
/** Every area below the districts, for the search box; its lists are loaded with the first letters typed. A taluk typed behind the name narrows it. */
async function searchList() {
  await namesUpTo('village');
  const out = []; const alike = new Map();
  for (const { id: level } of levels().slice(1)) {
    const n = NAMES[level];
    n.key.forEach((key, i) => {
      if (key[0] === 'w' && !n.name[i]) return; // wards without a name of their own are found on the map
      const what = key[0] === 'w' ? `Ward ${n.no[i]} of ${nameOf('panchayat', n.up[i])}` : kindOf(level, i);
      out.push({ id: key, name: n.name[i], tag: key[0] === 'p' ? 'Panchayat' : ONE[key[0]], sub: `${what} · ${whereText(level, i)}`, aka: level === 'taluk' ? [] : [`${n.name[i]} ${nameOf('taluk', within(level, i).find(([l]) => l === 'taluk')[1])}`], rank: levels().findIndex((l) => l.id === level) });
      const same = `${n.name[i]}|${out.at(-1).sub}`;
      alike.set(same, [...(alike.get(same) || []), [out.at(-1), what, level, i]]);
    });
  }
  const twice = new Set();
  for (const xs of alike.values()) if (xs.length > 1) tellApart(xs, twice);
  return out.filter((x) => !twice.has(x));
}
/** Namesakes in one taluk, told apart in the second line of the search results only: by the panchayat (of a panchayat, or of land without
 *  one: the hobli), else by the hobli too, else by the number in the official list. xs: [entry, what it is, level, number]. A village
 *  that the list holds in several parts, all under one key, is one result: `twice` takes the others, which would open the same area. */
function tellApart(xs, twice) {
  const larger = ([, , level, i], n) => within(level, i).filter(([l]) => l === 'panchayat' || l === 'hobli').slice(0, n).map(([l, k]) => nameOf(l, k)).join(', ');
  const ways = [(x) => larger(x, 1), (x) => larger(x, 2), (x) => [`no. ${x[0].id.slice(1)}`, larger(x, 1)].filter(Boolean).join(', ')];
  let left = xs;
  for (const way of ways) {
    const lines = left.map(way);
    left.forEach((x, k) => { x[0].sub = `${x[1]} · ${[lines[k], whereText(x[2], x[3])].filter(Boolean).join(', ')}`; });
    const same = (x, y) => x !== y && x[0].sub === y[0].sub;
    left = left.filter((x, k) => { const again = left.some((y, j) => j > k && same(x, y) && x[0].id === y[0].id); if (again) twice.add(x[0]); return !again; });
    left = left.filter((x) => left.some((y) => same(x, y)));
    if (!left.length) return;
  }
}

export function initAreas(ctx, main) {
  CTX = ctx; CFG = ctx.cfg.areas; MAIN = main;
  const { S } = ctx;
  Object.assign(ctx.actions, {
    area: (data) => choose(data.key),
    closearea: () => S.set({ area: null }),
  });
  document.getElementById('lensBody').addEventListener('click', (e) => { const b = e.target.closest('[data-areas]'); if (b) turn(b.dataset.areas); });
  searchNames({ list: searchList, choose: (key) => choose(key) });
  // Auto: another level once the zoom calls for it
  map().on('zoomend', () => { if (shown && on() && levelNow() !== shown.level) main.recolour(); });
  S.on(['areas'], (st, prev) => { if (on(st) || on(prev)) main.changed(st, prev); });
  S.on(['area'], (st) => outline(st));
  S.on(['opacity', 'basemap'], () => { if (shown) { style(); outline(S.get()); } });
  S.on(['labels'], (st) => { if (shown) labels(st); });
  // another thing chosen on the map or in the lists: the area is given up
  S.on(['hex', 'booth', 'sel'], (st, prev) => { if (st.area && st.area === prev.area && ((st.hex && st.hex !== prev.hex) || (st.booth && st.booth !== prev.booth) || (st.sel && st.sel !== prev.sel))) S.set({ area: null }); });
  // what does not go with Areas: switched off when Areas come on; switched on later (a link of a story), it takes the map back to hexagons
  const other = (st) => !!(st.var2 || st.compare || st.threeD || st.adding);
  S.on(['areas', 'var', 'year', 'mode', 'density', 'var2', 'compare', 'threeD', 'adding'], (st, prev) => {
    if (!st.areas || !other(st)) return;
    if (on(st)) S.set(on(prev) ? { areas: '', area: null } : ALONE);
    else if (!other(prev)) S.set({ areas: '', area: null }); // asked for while a variable without Areas is on the map: the hexagons it is, also for the next variable
  });
  if (on() && other(S.get())) S.set(ALONE); // a link that names both
  return { on, values, draw, clear, tip, noHover, click, rows, card, areaShown, levelNow, levelLabel: () => (shown ? levelOf(shown.level).label : ''), note: () => CFG.note, about: () => CFG.about, choose, searchList, get shown() { return shown; } };
}

