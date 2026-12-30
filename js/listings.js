// Property pins (config "listings"): the single listings with an exact place inside the chosen hexagon, or in all hexagons
// chosen together, while a property variable is on the map. A sale variable shows sale pins, a rent variable rent pins, the
// total all four categories. Loaded only where the config has listings (main.js).
//   store   lpins: the switch "Property pins" in the Layers panel (on unless switched off; `pl` in the address)
//   data    data/listings/listings.pmtiles (pipeline/listings.py): one point per listing with its category, price, size and
//           its hexagon of each size. Nothing says whose listing it is, and nothing can lead back to it.
// Only the tiles under the chosen hexagons are read, by this page itself, and their listings handed to the map as points: so
// the pins are exactly those that the hexagon's count holds, they show at every zoom at which the hexagon is large enough,
// and choosing another one draws nothing but its own. Listings at one point are one pin.
/* global h3 */
import { openArchive } from './booths.js';
import { lensOf, lens2Of } from './lens.js';
import { twoMode } from './map/two.js';
import { esc } from './scales.js';
import { renderLens, updateLegend } from './ui/controls.js';

const FROM = { 6: 7.7, 7: 9.1, 8: 10.5 }; // zoom from which a hexagon of a size is wide enough for pins (about 20 pixels)
const BADGE = 14.2;    // zoom from which a pin says how many listings it stands for
const MOST = 60000;    // most pins on a map; more chosen hexagons than that ask to choose fewer
const KEPT = 40;       // tiles kept unpacked
const EMPTY = { type: 'FeatureCollection', features: [] };
const INK = 'rgba(22,18,12,0.92)';
const RADIUS = (add = 0) => ['interpolate', ['linear'], ['zoom'], 8, 1.2 + add * 0.5, 10, 1.6 + add * 0.6, 12, 2.6 + add * 0.8, 14, 4.4 + add, 16, 6.2 + add, 18, 8.4 + add];
const LAYERS = ['lp-pin', 'lp-n', 'lp-hl'];

let CTX = null;
let CFG = null;
let views = null;  // main.js: the map, or both of two
let CAT = null;    // code -> category
let ARCHIVE = null;
const coarse = () => window.matchMedia('(pointer: coarse)').matches;
const info = { n: 0, loading: false, failed: false, many: false }; // of the pins on show, for the Layers panel

// ---- which pins ------------------------------------------------------------------------------------
/** The categories (codes, "13") that a variable is about; '' for one that has no pins (plots, approximate places, all else). */
export function codesOf(id) {
  if (!id || /_approx$|_approx_/.test(id)) return '';
  if (id === 'property_listings_total') return CFG.categories.map((c) => c.c).join('');
  const m = /^(?:property_)?(residential|commercial)_(buy|rent)_/.exec(id);
  const c = m && CFG.categories.find((x) => x.id === `${m[1]}_${m[2] === 'buy' ? 'sale' : 'rent'}`);
  return c ? String(c.c) : '';
}
/** The same for the variable of each map; with height both variables stand on the one map. */
function codesFor(st, i = 0) {
  const one = codesOf(lensOf(st).id);
  const two = twoMode(st);
  if (!two) return one;
  const other = codesOf(lens2Of(st)?.id);
  if (two === 'maps') return i ? other : one;
  return [...new Set(one + other)].sort().join('');
}
const chosen = (st) => (st.hexes.length ? st.hexes : st.hex ? [st.hex] : []);
const active = (st) => st.res !== 'off' && !CTX.areas?.on(st) && !!(codesFor(st) || codesFor(st, 1));

// ---- the tiles ---------------------------------------------------------------------------------------
const tiles = new Map(); // "x/y" -> Promise of its listings, the last used at the end
function tile(x, y) {
  const k = `${x}/${y}`;
  const had = tiles.get(k);
  if (had) { tiles.delete(k); tiles.set(k, had); return had; }
  ARCHIVE ||= openArchive(`${CFG.file}?v=${CFG.v}`);
  const p = ARCHIVE.getZxy(CFG.zoom, x, y).then((r) => (r?.data ? unpack(new Uint8Array(r.data), x, y) : null));
  p.catch(() => tiles.delete(k)); // asked for again next time
  tiles.set(k, p);
  if (tiles.size > KEPT) tiles.delete(tiles.keys().next().value);
  return p;
}

/** The listings of a vector tile: columns c, p, a (NaN: not given), the place in steps from the map's corner, and its hexagon of each size. */
function unpack(b, tx, ty) {
  let i = 0;
  const num = () => { let v = 0; let k = 1; let x; do { x = b[i++]; v += (x & 127) * k; k *= 128; } while (x > 127); return v; };
  /** Reads the fields of a message up to `end`: fn(number, end of its bytes or null, its value). */
  const each = (end, fn) => { while (i < end) { const t = num(); if ((t & 7) === 2) { const to = num() + i; fn(t >> 3, to); i = to; } else fn(t >> 3, null, num()); } };
  const text = (to) => new TextDecoder().decode(b.subarray(i, to));
  const keys = []; const vals = []; const at = [];
  each(b.length, (no, end) => each(end, (f, to) => { // the one layer
    if (f === 2) at.push(i, to);
    else if (f === 3) keys.push(text(to));
    else if (f === 4) each(to, (kind, e, v) => vals.push(e == null ? v : text(e)));
  }));
  const n = at.length / 2;
  const out = { n, c: new Uint8Array(n), p: new Float64Array(n).fill(NaN), a: new Float64Array(n).fill(NaN), x: new Int32Array(n), y: new Int32Array(n), h6: new Uint32Array(n), h7: new Uint32Array(n), h8: new Uint32Array(n) };
  const cols = keys.map((k) => [out[k], k[0] === 'h']); // a hexagon is kept as the number of its name in `ids`
  for (let k = 0; k < n; k++) {
    i = at[2 * k];
    each(at[2 * k + 1], (f, to) => {
      if (f === 2) while (i < to) { const [col, name] = cols[num()]; const v = num(); col[k] = name ? v : vals[v]; }
      else if (f === 4) { num(); out.x[k] = tx * CFG.extent + num() / 2; out.y[k] = ty * CFG.extent + num() / 2; }
    });
  }
  out.ids = new Map(vals.map((v, k) => [v, k]).filter(([v]) => typeof v === 'string'));
  return out;
}

const TILE_X = (lng) => ((lng + 180) / 360) * 2 ** CFG.zoom;
const TILE_Y = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** CFG.zoom; };
const LNG = (x) => (x / CFG.extent / 2 ** CFG.zoom) * 360 - 180;
const LAT = (y) => (Math.atan(Math.exp(Math.PI * (1 - (2 * y) / CFG.extent / 2 ** CFG.zoom))) * 360) / Math.PI - 90;

/** The tiles under the hexagons: "x/y" -> the hexagons (short, as in the file) that reach into it. */
function under(ids) {
  const out = new Map();
  for (const id of ids) {
    const ring = h3.cellToBoundary(id);
    const xs = ring.map((q) => TILE_X(q[1])); const ys = ring.map((q) => TILE_Y(q[0]));
    const e = 0.01; // the edge of a hexagon is a little round
    for (let x = Math.floor(Math.min(...xs) - e); x <= Math.max(...xs) + e; x++) {
      for (let y = Math.floor(Math.min(...ys) - e); y <= Math.max(...ys) + e; y++) {
        const k = `${x}/${y}`;
        if (!out.has(k)) out.set(k, []);
        out.get(k).push(id.replace(/f+$/, ''));
      }
    }
  }
  return out;
}

/**
 * The pins of the hexagons for each of `wanted` (codes, "13"): {n: listings, at: [{x, y, c: the category most of them are of,
 * rows: [[category, price, size], ...]}]}, or null when there are too many. go(): false once something else is asked for.
 */
async function pinsIn(ids, wanted, go) {
  const field = `h${h3.getResolution(ids[0])}`;
  const todo = [...under(ids)];
  const out = wanted.map(() => ({ n: 0, at: new Map() }));
  for (let k = 0; k < todo.length; k += 8) {
    const got = await Promise.all(todo.slice(k, k + 8).map(([key]) => tile(...key.split('/').map(Number))));
    if (!go()) return null;
    got.forEach((t, j) => {
      if (!t) return;
      const on = new Set(todo[k + j][1].map((id) => t.ids.get(id)).filter((x) => x != null));
      const h = t[field];
      if (!on.size) return;
      for (let i = 0; i < t.n; i++) {
        if (!on.has(h[i])) continue;
        out.forEach((o, w) => {
          if (!wanted[w].includes(t.c[i])) return;
          o.n++;
          const place = t.x[i] * 2 ** 26 + t.y[i];
          let q = o.at.get(place);
          if (!q) o.at.set(place, (q = { x: t.x[i], y: t.y[i], rows: [] }));
          q.rows.push([t.c[i], t.p[i], t.a[i]]);
        });
      }
    });
    if (out.some((o) => o.at.size > MOST)) return null;
  }
  for (const o of out) {
    o.at = [...o.at.values()];
    for (const q of o.at) { const m = new Map(); for (const [c] of q.rows) m.set(c, (m.get(c) || 0) + 1); q.c = [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]; }
    const mix = (q) => (q.x * 7919 + q.y * 104729) % 9973; // where pins overlap no category lies on top of all others
    o.at.sort((a, b) => mix(a) - mix(b));
  }
  return out;
}

// ---- on the map ----------------------------------------------------------------------------------------
function layers(v) {
  const m = v.map;
  if (m.getSource('lp')) return;
  m.addSource('lp', { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0 });
  m.addSource('lp-one', { type: 'geojson', data: EMPTY });
  const under1 = m.getLayer('pin-halo') ? 'pin-halo' : 'unit-labels'; // booth pins stay above them, and answer the pointer first
  const colour = ['match', ['get', 'c'], ...CFG.categories.flatMap((c) => [c.c, c.color]), '#ffffff'];
  m.addLayer({ id: 'lp-pin', type: 'circle', source: 'lp', paint: { 'circle-radius': RADIUS(), 'circle-color': colour, 'circle-stroke-color': INK, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9.4, 0, 11, 0.45, 13, 0.9, 17, 1.5] } }, under1);
  m.addLayer({
    id: 'lp-n', type: 'symbol', source: 'lp', minzoom: BADGE, filter: ['>', ['get', 'n'], 1],
    layout: { 'text-field': ['to-string', ['get', 'n']], 'text-font': [v.vs ? 'Noto Sans Bold' : 'Noto Sans Medium'], 'text-size': 10, 'text-offset': [0.95, -0.9], 'text-padding': 0, 'symbol-sort-key': ['-', 0, ['get', 'n']] },
    paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.85)', 'text-halo-width': 1.4 },
  }, under1);
  m.addLayer({ id: 'lp-hl', type: 'circle', source: 'lp-one', paint: { 'circle-radius': RADIUS(2.6), 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.2 } }, under1);
}

function clear(v) {
  if (!v.lp) return;
  v.lp = null;
  ring(v, null);
  v.map.getSource('lp').setData(EMPTY);
}

function draw(v, codes, ids, { n, at }) {
  layers(v);
  const from = FROM[h3.getResolution(ids[0])] ?? 0;
  v.map.setLayerZoomRange('lp-pin', from, 24);
  v.lp = { codes, ids, n, at, from, has: [...new Set(at.flatMap((q) => q.rows.map((r) => r[0])))].sort() };
  v.map.getSource('lp').setData({ type: 'FeatureCollection', features: at.map((q, i) => ({ type: 'Feature', properties: { i, c: q.c, n: q.rows.length }, geometry: { type: 'Point', coordinates: [LNG(q.x), LAT(q.y)] } })) });
}

let turn = 0;
let much = null; // the hexagons and categories that were too many: not read again at every change of the map
/** Bring the pins of every map in step with the state: called at each change that can touch them, and draws only what differs. */
export async function update() {
  const st = CTX.S.get();
  const t = ++turn;
  const ids = st.lpins && active(st) ? chosen(st) : [];
  const plan = views().map((v, i) => ({ v, codes: ids.length ? codesFor(st, i) : '' }));
  for (const { v, codes } of plan) if (!codes) clear(v);
  const ask = plan.map((x) => x.codes).join() + ids.join();
  const todo = ask === much ? [] : plan.filter(({ v, codes }) => codes && !(v.lp?.codes === codes && v.lp.ids.join() === ids.join()));
  // the pins of another hexagon or category leave at once; while hexagons are being added, those that are there stay
  for (const { v, codes } of todo) if (v.lp && !(v.lp.codes === codes && v.lp.ids.every((x) => ids.includes(x)))) clear(v);
  Object.assign(info, { loading: todo.length > 0, failed: false, many: ask === much });
  if (todo.length) {
    say();
    try {
      const got = await pinsIn(ids, todo.map((x) => x.codes), () => t === turn);
      if (t !== turn) return;
      todo.forEach(({ v, codes }, k) => { if (views().includes(v)) { if (got) draw(v, codes, ids, got[k]); else clear(v); } });
      info.many = !got;
      much = got ? null : ask;
    } catch (e) {
      if (t !== turn) return;
      console.error(e);
      info.failed = true;
    }
    info.loading = false;
  }
  info.n = (plan.find(({ v }) => v.lp)?.v.lp.n) || 0;
  say();
}

// ---- in words ----------------------------------------------------------------------------------------------
/** What the row in the Layers panel says beside the switch. */
function hint(st = CTX.S.get()) {
  if (!st.lpins) return '';
  if (!chosen(st).length) return 'choose a hexagon';
  if (info.failed) return 'could not be loaded';
  if (info.many) return 'too many: choose fewer';
  if (CTX.view.map.getZoom() < FROM[h3.getResolution(chosen(st)[0])]) return 'zoom in to see them';
  if (info.loading) return 'loading…';
  return info.n ? `${info.n.toLocaleString('en-IN')} listing${info.n === 1 ? '' : 's'}` : 'none here';
}
let said = '';
function say() {
  const el = document.getElementById('lpHint');
  if (el) el.textContent = hint();
  const now = legend();
  if (now !== said) { said = now; updateLegend(); }
}
/** The row of the Layers panel: only while the variable on the map has pins. */
function row(st) {
  if (!active(st)) return '';
  return `<div class="stack-row"><div class="lab row"><label class="tog" title="Every listing with a place of its own in the chosen hexagon, from property portals">Property pins<input type="checkbox" data-tog="lpins"${st.lpins ? ' checked' : ''}><i></i></label><span id="lpHint">${esc(hint(st))}</span></div></div>`;
}
const onShow = () => [...new Set(views().flatMap((v) => v.lp?.has || []))].sort();
/** The pins' colours, when more than one category is on show. */
function legend() {
  const cs = onShow();
  if (cs.length < 2) return '';
  return `<div class="lbooth lp-legend"><div class="cats"><b>Property pins</b>${cs.map((c) => `<span><i style="background:${CAT[c].color}"></i>${esc(CAT[c].label)}</span>`).join('')}</div></div>`;
}
/** For "Save map as PNG": what the pins are, the colours in words. */
function inPicture() {
  const cs = onShow();
  return !cs.length ? '' : `Pins: ${cs.map((c) => `${CAT[c].label.toLowerCase()}${cs.length > 1 ? ` (${CAT[c].name})` : ''}`).join(', ')}`;
}

/** Rupees as they are said in India: 24,500 · 45.5 lakh · 1.25 crore; as [number, unit]. */
function rupees(v) {
  let x = v >= 1e7 ? Math.round(v / 1e5) * 1e5 : v >= 1e5 ? Math.round(v / 1e3) * 1e3 : v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  const [by, unit] = x >= 1e7 ? [1e7, ' crore'] : x >= 1e5 ? [1e5, ' lakh'] : [1, ''];
  x = Number((x / by).toFixed(2));
  return [x.toLocaleString('en-IN'), unit];
}
/** "₹45 lakh", "₹45 to 60 lakh", "₹90 lakh to ₹1.2 crore"; '' without a value. */
function money(vs) {
  if (!vs.length) return '';
  const [a, b] = [rupees(Math.min(...vs)), rupees(Math.max(...vs))];
  return a.join() === b.join() ? `₹${a.join('')}` : a[1] === b[1] ? `₹${a[0]} to ${b.join('')}` : `₹${a.join('')} to ₹${b.join('')}`;
}
const feet = (vs) => { if (!vs.length) return ''; const [a, b] = [Math.min(...vs), Math.max(...vs)].map((v) => v.toLocaleString('en-IN')); return `${a === b ? a : `${a} to ${b}`} sq ft`; };

/** Hover text of a pin: what it is, the asking price, the size and the price per sq ft; what the listing does not give is left out. */
export function words(rows) {
  const one = rows.length === 1;
  const part = (c) => {
    const { label, rate, month } = CAT[c];
    const xs = rows.filter((r) => r[0] === c);
    const price = money(xs.map((r) => r[1]).filter(Number.isFinite));
    const per = money(xs.map((r) => r[1] / r[2]).filter((x) => x >= rate[0] && x <= rate[1]));
    const more = [feet(xs.map((r) => r[2]).filter(Number.isFinite)), per && `<span>${per} per sq ft</span>`].filter(Boolean).join(' · ');
    return `${one ? '' : `<div class="t2 lp-c">${esc(label)}${xs.length < rows.length ? `: ${xs.length}` : ''}</div>`}${price ? `<div class="t3"><b>${price}</b>${month ? ' per month' : ''}</div>` : ''}${more ? `<div class="t2 lp-m">${more}</div>` : ''}`;
  };
  const cs = [...new Set(rows.map((r) => r[0]))].sort();
  return `<div class="t1">${one ? esc(CAT[cs[0]].label) : `${rows.length} listings here`}</div>${cs.map(part).join('')}`;
}

// ---- the pointer ---------------------------------------------------------------------------------------------
/** The pin nearest the point, within a few pixels (more for a finger): its number, or null. */
function pick(v, point) {
  const m = v?.map;
  if (!v?.lp || !v.lp.n || !m.getLayer('lp-pin') || m.getZoom() < v.lp.from) return null;
  const r = coarse() ? 14 : 6;
  let best = Infinity; let i = null;
  for (const f of m.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers: ['lp-pin'] })) {
    const q = m.project(f.geometry.coordinates);
    const d = (q.x - point.x) ** 2 + (q.y - point.y) ** 2;
    if (d <= best && v.lp.at[f.properties.i]) { best = d; i = f.properties.i; }
  }
  return i;
}
/** Ring the pin under the pointer. */
function ring(v, i) {
  if ((v.lpOn ?? null) === i) return;
  v.lpOn = i;
  const q = i == null ? null : v.lp.at[i];
  v.map.getSource('lp-one')?.setData(q ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [LNG(q.x), LAT(q.y)] } } : EMPTY);
}
/** The pointer is at `point` of map v (null: at no pin): the hover text of the pin there, or ''. */
function over(v, point) {
  const i = point ? pick(v, point) : null;
  for (const x of views()) ring(x, x === v ? i : null);
  return i == null ? '' : words(v.lp.at[i].rows);
}
/** A click at a pin of a chosen hexagon changes nothing: its hexagon is chosen already, and a finger reads the pin so. */
const holds = (v, point, hex) => pick(v, point) != null && (!hex || v.lp.ids.includes(hex));

export function initListings(ctx, maps) {
  CTX = ctx;
  CFG = ctx.cfg.listings;
  views = maps;
  CAT = Object.fromEntries(CFG.categories.map((c) => [c.c, c]));
  const { S } = ctx;
  S.on(['lpins', 'var2', 'view2'], renderLens); // the row comes and goes, or its switch turns
  S.on(['lpins', 'hex', 'hexes', 'var', 'var2', 'view2', 'res', 'areas'], update);
  ctx.view.map.on('zoomend', say);
  ctx.view.map.on('movestart', () => { // after a tap nothing moves the text along
    const tip = document.getElementById('tip');
    if (coarse() && views().some((v) => v.lpOn != null)) { over(null); tip.hidden = true; }
  });
  ctx.listings = { row, legend, inPicture, over, holds, update, codesOf, words, info };
  renderLens();
  update();
}
