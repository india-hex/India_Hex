// Several places compared (28 Dec 2026), the left panel's half: the switch "Together | Compare" under the list of added places,
// and what Compare shows instead of the combined figures:
//   bars    the variable on the map, one row per place, highest first; the dashed line is the value of all together (counts: the
//           average per place). A click on a row measures the others from that place (store `ref`), a second click ends it
//   table   more figures by category, the categories and names of the variable list; a click on a column puts it on the map
//   wide    the same table over the map, with every variable of a category or of all; columns load as they come into view
// The places and their values come from data/places.js, the texts of the values from fmtValue: nothing is worked out here but
// differences. The same code serves places and hexagons, each in its own part of the panel (panel.js: sec-compare, sec-cmphex).
import '../whole.js';
import { esc, escName, fmtValue, rampFor, periodLabel } from '../scales.js';
import { allSeries, seriesById, lensOf, yearLabel } from '../lens.js';
import { isCombo, manyOf, units, unit, LEVEL_FIELD } from '../data/units.js';
import { several, comparing, placesOf, placeValues } from '../data/places.js';
import { exampleName } from './categories.js';
import { categories, pick } from '../poc/varlist.js';
import { figuresTab } from './panel.js';

let CTX = null;
const FEW = 10;        // rows before "Show all"
const COLS = 4;        // variables in the panel's table
const UI = { sort: 'high', all: false, cat: 'key' }; // the reader's choices, for this visit
const num = Number.isFinite;
const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const WIDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
const BARS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h15M4 12h9M4 18h12"/></svg>';
const phone = () => window.matchMedia('(max-width: 820px)').matches;

// ---- the switch, and what starts and ends comparing ------------------------------------------------------------------
/** The state as the tab of the places reads it: hexagons opened beside them do not count. While the first others are being added
 *  after "Compare with other places", the one place there is counts as a list of one, so that its bar is there from the start. */
export function placesView(st) {
  const one = st.each && st.adding === 'place' && st.sel && !isCombo(st.sel);
  return { ...st, hex: null, hexes: [], sel: one ? { ...st.sel, ids: [st.sel.id] } : st.sel };
}
/** Is Compare on in this part of the panel? */
export const comparingIn = (st) => comparing(st);

/** The switch under the list of added places or hexagons; '' with fewer than two. */
export function compareSwitch(st) {
  const kind = several(st);
  if (!kind || (kind === 'unit' && st.sel.ids.length < 2)) return '';
  const b = (on, label, title) => `<button type="button" data-act="cmpswitch" data-to="${on ? 1 : ''}" aria-pressed="${!!st.each === on}" class="${!!st.each === on ? 'on' : ''}" title="${title}">${label}</button>`;
  const what = kind === 'hex' ? 'hexagons' : 'places';
  return `<div class="pr-house cmp-sw" role="group" aria-label="How these ${what} are read">${b(false, 'Together', `Read the ${what} as one`)}${b(true, 'Compare', `Read each of the ${what} on its own`)}</div>`;
}

/** On a single place: compare it with others. '' where more places of its level are only on the page of all India. */
export const compareButton = () => `<button type="button" class="cb-add cmp-with" data-act="cmpwith" title="Add other places and compare them one by one">${BARS}Compare with other places</button>`;

let backTo = null; // the tab that was open before Compare
function setEach(on) {
  CTX.S.set({ each: on });
  if (on) backTo = figuresTab();
  else if (backTo) { figuresTab(backTo); backTo = null; }
  if (phone()) requestAnimationFrame( // the switch stays where the finger is, the bars or figures under it
    () => document.querySelector('#panel .pl-page:not([hidden]) .cmp-sw, #sec-hero .cmp-sw')?.scrollIntoView({ block: 'start' }));
}

export function initCompare(ctx) {
  CTX = ctx;
  const { S } = ctx;
  Object.assign(ctx.actions, {
    cmpswitch: ({ to }) => setEach(!!to),
    cmpwith() { setEach(true); ctx.act.run('add', {}); },
    cmpref({ k }) { const st = S.get(); S.set({ ref: st.ref === k ? null : k }); try { localStorage.setItem(HINT, '1'); } catch { /* storage off */ } },
    cmpall() { UI.all = !UI.all; redraw(); },
    cmpcat({ c }) { UI.cat = c; redraw(); },
    cmpvar({ v }) { putOnMap(v); },
    cmpwide(_, btn) { openWide(btn.closest('.cmp').parentElement.id); },
  });
  // the next set of places opens Together again: Compare ends when there are no longer several, unless one of them is left
  S.on(['sel', 'hex', 'hexes', 'adding'], (st, prev) => {
    if (st.each && !isCombo(st.sel) && st.hexes.length < 2 && st.adding !== 'place') {
      const left = st.sel ? isCombo(prev.sel) && prev.sel.level === st.sel.level && prev.sel.ids.includes(st.sel.id) : prev.hexes.length > 1 && prev.hexes.includes(st.hex);
      if (!left) S.set({ each: false });
    }
    if (st.ref && !st.hexes.includes(st.ref) && !(st.sel?.ids || []).some((id) => String(id) === st.ref)) S.set({ ref: null });
  });
  const st0 = S.get();
  if (st0.each && !comparing(st0) && !isCombo(st0.sel) && st0.adding !== 'place') S.set({ each: false });
  else if (st0.each) figuresTab(); // a link to a comparison opens on it, whatever tab was used last
  const panel = document.getElementById('panel');
  panel.addEventListener('change', (e) => { if (e.target.classList.contains('cmp-sort')) { UI.sort = e.target.value; redraw(); } });
  pointing(panel);
}

// ---- one place under the pointer: its rows in both panels and its outline on the map ---------------------------------------
const ROWS = '.cmp [data-k], .cmp-wide [data-k], .sb [data-k]'; // the left panel, the wide table, the right panel (poc/seatbyseat.js)
let HOT = null;    // key of the place pointed at
let LINED = null;  // key of the place outlined on the map
/** The comparison on show: {kind, level, places}, or null (a hexagon's tab can hide that of the places). */
const nowShown = () => { for (const d of DRAWN.values()) if (d.now && d.el.offsetParent) return d.now; return null; };
const seen = new WeakSet(); // maps that answer

/** The rows inside root answer the pointer and the keyboard. */
export function pointing(root) {
  const key = (t) => t.closest?.(ROWS)?.dataset.k ?? null;
  root.addEventListener('mouseover', (e) => hot(key(e.target)));
  root.addEventListener('mouseleave', () => hot(null));
  root.addEventListener('focusin', (e) => { const k = key(e.target); if (k != null) hot(k); });
  root.addEventListener('focusout', (e) => { if (key(e.target) != null && key(e.relatedTarget || root) == null) hot(null); });
}

/** onMap: pointed at on the map itself, which shows it there already: no outline. */
function hot(k, onMap = false) {
  if (k !== HOT) { HOT = k; markRows(); }
  const line = onMap ? null : k;
  if (line !== LINED) { LINED = line; outline(line); }
}
/** ' hot' for a row drawn anew while its place is pointed at. */
export const hotNow = (k) => (k === HOT ? ' hot' : '');
function markRows() {
  for (const r of document.querySelectorAll(ROWS)) r.classList.toggle('hot', r.dataset.k === HOT);
}

/** A light outline round one place, on both maps when there are two; null: none. */
function outline(k) {
  let p = null; // of the comparison in the left panel, unseen there too (on the phone the results stand in its place)
  if (k != null) for (const d of DRAWN.values()) p ||= d.now?.places.find((x) => x.k === k);
  for (const v of [CTX.view, CTX.cview]) {
    const m = v?.map;
    if (!m) continue;
    const at = p && layersFor(m, p.hex ? 'hex' : p.level);
    for (const l of ['state', 'district', 'pc', 'ac', 'hex']) {
      if (!m.getLayer(`cmp-line-${l}`)) continue;
      const on = at === l;
      if (l === 'hex') m.getSource('cmp-hex').setData({ type: 'FeatureCollection', features: on ? [ring(p.hex)] : [] });
      else for (const id of ['cmp-edge-', 'cmp-line-']) m.setFilter(id + l, ['==', ['id'], on ? p.id : -1]);
    }
  }
}
const ring = (h) => { const c = h3.cellToBoundary(h, true); return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...c, c[0]]] } }; };
/** The outline's layers of a level, made when first needed; units are drawn from the map's own boundaries. */
function layersFor(m, l) {
  if (m.getLayer(`cmp-line-${l}`)) return l;
  const source = l === 'hex' ? 'cmp-hex' : `b-${l}`;
  if (l === 'hex') m.addSource(source, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  if (!m.getSource(source)) return null;
  const add = (id, colour, width) => m.addLayer({ id: id + l, type: 'line', source, ...(l === 'hex' ? {} : { filter: ['==', ['id'], -1] }), layout: { 'line-join': 'round' }, paint: { 'line-color': colour, 'line-width': width } }, m.getLayer('unit-labels') ? 'unit-labels' : undefined);
  add('cmp-edge-', 'rgba(16,17,20,.75)', 8);
  add('cmp-line-', '#ffe2a8', 4.5);
  return l;
}

/** The other way round: the place under the pointer on the map, and its row. */
function listen(v) {
  const m = v?.map;
  if (!m || seen.has(m)) return;
  seen.add(m);
  let at = 0; let point = null;
  const look = () => {
    at = 0;
    const st = CTX.S.get();
    const now = nowShown();
    if (!now || !point || st.measuring) return;
    const up = v === CTX.view && v.hexSolid && document.querySelector('#tip:not([hidden]) [data-hx]')?.dataset.hx; // standing: the one the map's own hover found
    if (now.kind === 'hex') {
      const res = h3.getResolution(now.places[0].k);
      hot(up && h3.getResolution(up) === res ? up : h3.latLngToCell(point.lngLat.lat, point.lngLat.lng, res), true);
    } else {
      const i = up && v.hexCs ? v.hexCs.find(up) : -1;
      hot(i >= 0 ? String(v.hexCs[LEVEL_FIELD[now.level]][i]) : unitAt(m, point, st.level, now.level), true);
    }
  };
  m.on('mousemove', (e) => { if (DRAWN.size) { point = e; at ||= requestAnimationFrame(look); } });
  m.getCanvas().addEventListener('mouseleave', () => { point = null; if (DRAWN.size) hot(null, true); });
}
/** The compared level's place that holds the smaller one drawn there: a state from its seats, a Lok Sabha seat from its Vidhan Sabha seats. */
function unitAt(m, e, level, want) {
  const f = m.getLayer(`fill-${level}`) && m.queryRenderedFeatures(e.point, { layers: [`fill-${level}`] })[0];
  if (!f) return null;
  if (level === want) return String(f.id);
  const id = units()[level][f.id]?.[{ state: 'st', pc: 'pc', district: 'd' }[want]];
  return id == null ? null : String(id);
}

// ---- the variables of the table -------------------------------------------------------------------------------------------
const flat = (x) => [...(x.s ? [x] : []), ...(x.kids || []).flatMap(flat)];
const leaf = (id) => { const s = seriesById(id); return s && { s, name: exampleName(s.label) }; };

/** The chips: key figures, the election on the map, then the categories of the variable list: [{key, title, vars: [{s, name}], main}] */
function catsOf(st, lens) {
  const out = [{ key: 'key', title: 'Key figures', vars: CTX.cfg.featured.map(leaf).filter(Boolean) }];
  const all = categories();
  const el = !lens.none && lens.series.menu?.[0] === 'Elections' && all.find((c) => c.rows.flatMap(flat).some((x) => x.s.id === lens.id));
  if (el) { // only this election: the others stay in the variable list
    const on = (x) => (x.s.years || []).includes(lens.year);
    const xs = el.rows.flatMap(flat).filter(on);
    const main = el.rows.filter((x) => x.s && !x.kids && on(x));
    out.push({ key: `e/${el.key}`, title: `${el.title} ${periodLabel(lens.year)}`, vars: xs, main: main.length ? main : xs });
  }
  for (const c of all) if (c.key.startsWith('t/')) out.push({ key: c.key, title: c.title, vars: c.rows.flatMap(flat), main: c.rows.filter((x) => x.s) });
  return out.filter((c) => c.vars.length);
}

/** A variable as the map would show it now: the same year where it has it, change between years and per km² as chosen there. */
const lensFor = (st, s) => lensOf({ ...st, var: s.id });
const yearsText = (l) => (l.year == null ? '' : l.mode === 'change' ? `${yearLabel(l.series, l.from)}–${l.year < 100000 ? yearLabel(l.series, l.year).slice(2) : yearLabel(l.series, l.year)}` : yearLabel(l.series, l.year));
/** Its unit, where the numbers do not say it themselves. */
function unitOf(l) {
  const u = l.series.unit || '';
  if (l.categorical || l.format === 'pct' || l.pctChange || !u) return '';
  if (l.format === 'pp') return 'percentage points';
  return ['people', 'pois', 'places'].includes(u.toLowerCase()) || l.label.toLowerCase().includes(u.toLowerCase()) ? '' : u;
}
const catOf = (v, l) => { const c = num(v) && l.series.categories[v]; return c ? `<i class="sw" style="background:${c.color}"></i>${escName(c.label)}` : ''; };

let KEPT = null; // the key figures in the table: the same columns until the places or the category change, so a click moves none
function columns(st, lens, cat, key) {
  const k = `${key}|${cat.key}|${lens.states ? lens.year : ''}`;
  if (KEPT?.k !== k) {
    const xs = cat.main || cat.vars;
    KEPT = { k, xs: (cat.key === 'key' ? xs.filter((x) => x.s.id !== lens.id) : xs).slice(0, COLS) };
  }
  return KEPT.xs;
}

function putOnMap(id) {
  const st = CTX.S.get();
  if (st.var === id) return;
  if (st.mode === 'change' || st.density) CTX.S.set({ var: id }); // the numbers of the table: the same reading on the map
  else pick(id);
}

// ---- numbers and texts -----------------------------------------------------------------------------------------------------
/** A true minus sign, and none before a number that rounds to nothing. */
const minus = (t) => (/[1-9]/.test(t) ? t.replace(/^-/, '−') : t.replace(/^[-−+]/, ''));
/** Counts are measured against the average per place, everything else against the value of all together. */
const adds = (l) => l.agg === 'sum' && l.mode === 'value' && !l.density;

/** How far a value is from another: [difference, the same in %], in the variable's own form; shares in points. */
export function difference(v, from, l) {
  const pts = (x) => minus(fmtValue(x, { ...l, format: 'pct', mode: 'change', pctChange: false })).replace(' pp', l.format === 'pct' && l.mode === 'change' && !l.pctChange ? ' pp' : ' pts'); // a change in shares is in pp already
  const d = v - from;
  let a; let b = '';
  if (l.format === 'pct' && !l.pctChange) a = pts(d);
  else if (l.format === 'pp' || l.pctChange) a = pts(d / 100);
  else {
    a = minus(fmtValue(d, { ...l, mode: 'change', pctChange: false }));
    if (from > 0 && l.mode !== 'change') b = minus(fmtValue((100 * d) / from, { ...l, mode: 'change', pctChange: true }));
  }
  return /[1-9]/.test(a) ? [a, /[1-9]/.test(b) ? b : ''] : ['same', ''];
}

/** The bars' colours: [above zero, below]. A middle step of the variable's own colours; a party's share in the party's colour. */
function coloursOf(l) {
  const r = rampFor(l);
  if (l.diverging) return [r[r.length - 2], r[1]];
  const name = l.series.menu?.[0] === 'Elections' && / vote share\b/.test(l.label) ? l.label.replace(/ vote share\b.*/, '') : '';
  const own = name && allSeries().filter((s) => s.categories && s.group === l.series.group).flatMap((s) => s.categories).find((c) => c.label === name);
  const c = own?.color || r[Math.round((r.length - 1) * 0.6)];
  return [c, c];
}

const what = (kind, level, st) => (kind === 'hex' ? 'hexagons' : level === 'ac' || level === 'pc' ? 'seats' : manyOf(level, st.sel.ids));

/** The rows' order and ranks: highest first; the same value has the same rank; without data at the end. */
function ranked(places, v, l) {
  const rows = places.map((p, i) => ({ p, i, v: v[i] }));
  const has = rows.filter((r) => num(r.v));
  const none = rows.filter((r) => !num(r.v));
  const byName = (a, b) => a.p.name.localeCompare(b.p.name);
  if (l.categorical) { // grouped, the most frequent first
    const n = new Map();
    for (const r of has) n.set(r.v, (n.get(r.v) || 0) + 1);
    has.sort((a, b) => n.get(b.v) - n.get(a.v) || a.v - b.v || byName(a, b));
  } else {
    has.sort((a, b) => b.v - a.v || byName(a, b));
    has.forEach((r, i) => { r.rank = i && has[i - 1].v === r.v ? has[i - 1].rank : i + 1; });
    if (UI.sort === 'low') has.reverse();
  }
  return UI.sort === 'added' && !l.categorical ? rows : [...has, ...none];
}

// ---- drawing ---------------------------------------------------------------------------------------------------------------
const HINT = 'indiahex.cmpref';
const hinted = () => { try { return localStorage.getItem(HINT) === '1'; } catch { return false; } };
const DRAWN = new Map(); // the part of the panel -> {st, lens, el, html, now}: as it was drawn last

/** Fill a part of the panel with the comparison of the places of `st` (placesView, or the state itself for hexagons). */
export async function drawCompare(el, st, lens) {
  if (!el) return;
  const was = DRAWN.get(el.id);
  if (!comparing(st)) {
    if (was) { DRAWN.delete(el.id); if (!DRAWN.size) hot(null); }
    el.innerHTML = '';
    if (WIDE?.of === el.id) closeWide(false);
    return;
  }
  const me = { st, lens, el, html: was?.html || '', now: was?.now || null };
  DRAWN.set(el.id, me);
  if (!el.firstChild) el.innerHTML = me.html || '<div class="ph pr-ph" aria-hidden="true"><i></i><i></i><i></i></div>';
  const now = () => DRAWN.get(el.id) === me && el.isConnected;
  // nothing on the map: population, as the panel's figures begin with it
  const l = lens.none ? lensOf({ ...st, var: seriesById('population') ? 'population' : CTX.cfg.featured[0], mode: 'value', density: false }) : lens;
  const places = await placesOf(st);
  const kind = several(st);
  if (!now() || !places.length) return;
  me.now = { kind, level: kind === 'hex' ? 'hex' : st.sel.level, places };
  listen(CTX.view); listen(CTX.cview);
  const got = await placeValues(st, l);
  if (!now()) return;
  const cats = catsOf(st, lens);
  const cat = cats.find((c) => c.key === UI.cat) || cats[0];
  const cols = columns(st, l, cat, places.map((p) => p.k).join()).map((x) => ({ ...x, l: lensFor(st, x.s) }));
  const rows = ranked(places, got.v, l);
  const draw = () => put(me, `<div class="cmp">${barsHtml(st, l, kind, rows, got)}${tableHtml(cats, cat, cols, rows, kind)}</div>`);
  const all = Promise.all(cols.map(async (c) => { c.got = await placeValues(st, c.l); }));
  // the bars at once; the table with them when its numbers are there soon, so that it is not drawn twice
  if (await Promise.race([all.then(() => 0), new Promise((r) => { setTimeout(() => r(1), 120); })]) && now()) draw();
  await all;
  if (now()) draw();
  if (WIDE) drawWide();
}
function redraw() { for (const { el, st, lens } of [...DRAWN.values()]) drawCompare(el, st, lens).catch((e) => console.error(e)); if (WIDE) drawWide(); }

/** New content only where it differs; what had the keyboard keeps it. */
function put(me, html) {
  if (me.html === html && me.el.firstChild?.className === 'cmp') { markRows(); return; }
  me.html = html;
  keepFocus(me.el, () => { me.el.innerHTML = html; });
  markRows();
}
/** Draw a part again; the button that had the keyboard is found again in the new content. */
export function keepFocus(el, draw) {
  const a = el.contains(document.activeElement) ? document.activeElement : null;
  const q = a && (a.dataset.act ? `[data-act="${a.dataset.act}"]${['k', 'c', 'v', 'to', 'id'].filter((x) => a.dataset[x] !== undefined).map((x) => `[data-${x}="${CSS.escape(a.dataset[x])}"]`).join('')}` : a.classList.contains('cmp-sort') ? '.cmp-sort' : '');
  draw();
  if (q) el.querySelector(q)?.focus({ preventScroll: true });
}

/** The rows on show: the first ten, and the place the others are measured from. */
const shown = (rows, ref) => (UI.all || rows.length <= FEW + 2 ? rows : [...rows.slice(0, FEW), ...rows.slice(FEW).filter((r) => r.p.k === ref)]);

/** A place's number and state, only where its name alone does not tell it apart. */
function smallOf(p, places) {
  return / · /.test(p.sub) || p.name === p.hex || places.some((x) => x !== p && x.name === p.name) ? p.sub : '';
}

function barsHtml(st, l, kind, rows, { v, all, why }) {
  const places = rows.map((r) => r.p);
  const u = unitOf(l);
  const head = `<div class="cmp-h"><h2 class="cmp-t">${escName(l.title)}${u ? ` <small>in ${esc(u)}</small>` : ''}</h2>`;
  const has = v.filter(num);
  if (!has.length) return `${head}</div><p class="cmp-foot">${esc(why ? `${why}.` : l.mode === 'change' ? 'None of these places has data for both years.' : 'No data for these places.')}</p>`;
  const sort = l.categorical || places.length < 2 ? '' : `<label class="cmp-sl"><span class="sr-only">Order of the places</span><select class="cmp-sort">${[['high', 'highest first'], ['low', 'lowest first'], ['added', 'as added']].map(([k, t]) => `<option value="${k}"${UI.sort === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
  const ref = !l.categorical && st.ref != null ? rows.find((r) => r.p.k === st.ref && num(r.v)) : null;
  const list = shown(rows, st.ref);
  const more = rows.length > FEW + 2 ? `<button type="button" class="more cmp-more" data-act="cmpall" aria-expanded="${UI.all}">${UI.all ? `Show the first ${FEW}` : `Show all ${rows.length}`}</button>` : '';
  if (l.categorical) {
    const li = ({ p, v: x }) => `<li><div class="cmp-r cmp-cat" data-k="${esc(p.k)}">${nameHtml(p, places)}<span class="cmp-chip">${catOf(x, l) || '<span class="cmp-na">no data</span>'}</span></div></li>`;
    return `${head}</div><ol class="cmp-bars" aria-label="${esc(l.title)}">${list.map(li).join('')}</ol>${more}<p class="cmp-foot">${all != null ? `All ${rows.length} together: ${catOf(all, l)}` : why ? `${esc(why)}.` : ''}</p>`;
  }
  // the scale: from zero; with values below zero, zero stands in the middle
  const line = ref ? ref.v : adds(l) ? has.reduce((a, b) => a + b, 0) / has.length : all;
  const top = Math.max(1e-12, ...has.map(Math.abs), num(line) ? Math.abs(line) : 0);
  const mid = has.some((x) => x < 0);
  const at = (x) => (mid ? 50 + (50 * x) / top : (100 * x) / top);
  const [pos, neg] = coloursOf(l);
  const texts = rows.map((r) => (!num(r.v) ? ['no data', ''] : !ref || r === ref ? [minus(fmtValue(r.v, l)), ''] : difference(r.v, ref.v, l)));
  const wide = Math.max(...texts.flat().map((t) => t.length));
  const mark = num(line) ? `<u class="${ref ? 'ref' : ''}" style="left:${at(line).toFixed(2)}%"></u>` : '';
  const li = (r) => {
    const { p, v: x } = r;
    const [a, b] = texts[rows.indexOf(r)];
    const own = num(x) ? minus(fmtValue(x, l)) : 'no data';
    const is = r === ref;
    const bar = num(x) && x !== 0 ? `<i style="${mid ? `left:${Math.min(50, at(x)).toFixed(2)}%;width:${Math.abs(at(x) - 50).toFixed(2)}%` : `width:${at(x).toFixed(2)}%`};background:${x < 0 ? neg : pos}"></i>` : '';
    const say = `${r.rank ? `${r.rank}. ` : ''}${p.name}, ${own}${is ? ', the others are measured from here' : ref && num(x) ? `, ${a}${b ? ` (${b})` : ''} from ${ref.p.name}` : ''}`;
    const inner = `<span class="cmp-n">${r.rank || ''}</span>${nameHtml(p, places, is ? 'measured from here' : '')}<span class="cmp-b${mid ? ' mid' : ''}">${bar}${mark}</span><span class="cmp-v${num(x) ? '' : ' cmp-na'}">${esc(a)}${b ? `<small>${esc(b)}</small>` : ''}</span>`;
    return num(x) && places.length > 1
      ? `<li><button type="button" class="cmp-r${is ? ' from' : ''}" data-act="cmpref" data-k="${esc(p.k)}" aria-pressed="${is}" aria-label="${esc(say)}" title="${esc(`${p.name}: ${own}${is ? '. Click again to see the values' : '. Click to measure the others from here'}`)}">${inner}</button></li>`
      : `<li><div class="cmp-r" data-k="${esc(p.k)}">${inner}</div></li>`;
  };
  const many = what(kind, places[0].level, st);
  const some = has.length < rows.length;
  const key = `<u class="${ref ? 'ref' : ''}" aria-hidden="true"></u>`;
  let foot = '';
  const one = (x) => esc(minus(fmtValue(x, l)).replace(/ /g, '\u00a0')); // a value never breaks over two lines
  if (places.length < 2) foot = 'Each place you add gets its own bar here.';
  else if (ref) foot = `${key}Measured from ${esc(ref.p.name)}, ${one(ref.v)}. Click it again to see the values.`;
  else {
    const parts = [];
    if (adds(l)) parts.push(`${key}average of the ${has.length} ${many}${some ? ' with data' : ''}: ${one(line)}`);
    if (all != null) parts.push(`${adds(l) ? '' : key}all ${adds(l) ? '' : `${has.length} ${many}${some ? ' with data' : ''} `}together: ${one(all)}`);
    else if (why) parts.push(`${esc(why)}.`);
    foot = parts.join(' · ');
  }
  const hint = places.length > 1 && !hinted() && !ref ? '<p class="cmp-foot cmp-hint">Click a place to see how far the others are from it.</p>' : '';
  return `${head}${sort}</div><ol class="cmp-bars" style="--vw:${wide}ch" aria-label="${esc(l.title)}">${list.map(li).join('')}</ol>${more}<p class="cmp-foot">${foot}</p>${hint}`;
}

function nameHtml(p, places, note = '') {
  const s = note || smallOf(p, places);
  return `<span class="cmp-nm"><span>${escName(p.name)}</span>${s ? `<small>${esc(s)}</small>` : ''}</span>`;
}

const chipsHtml = (cats, on, act) => cats.map((c) => `<button type="button" data-act="${act}" data-c="${esc(c.key)}" aria-pressed="${c.key === on}" class="${c.key === on ? 'on' : ''}">${esc(c.title)}</button>`).join('');
const short = (l) => { const u = unitOf(l); return u.length <= 2 ? u : ''; }; // "m" stands with the number, longer units in the head
function cell(v, l) {
  if (l.categorical) return catOf(v, l) || '–';
  return num(v) ? `${esc(minus(fmtValue(v, l)))}${short(l) ? `<small> ${esc(short(l))}</small>` : ''}` : '–';
}
const best = (vals, l) => (l.categorical || vals.filter(num).length < 2 ? NaN : Math.max(...vals.filter(num)));

function tableHtml(cats, cat, cols, rows, kind) {
  const st = CTX.S.get();
  const places = rows.map((r) => r.p);
  if (!cols.length || places.length < 2) return '';
  const list = shown(rows, st.ref);
  const top = cols.map((c) => (c.got ? best(c.got.v, c.l) : NaN));
  const th = cols.map(({ s, name, l }) => `<th scope="col"><button type="button" data-act="cmpvar" data-v="${esc(s.id)}" class="${st.var === s.id ? 'on' : ''}" aria-pressed="${st.var === s.id}" title="${esc(`${l.title}${unitOf(l) ? `, in ${unitOf(l)}` : ''}${st.var === s.id ? ': on the map now' : ': show it on the map'}`)}">${escName(name.replace(/-/g, '\u2011'))}<small>${esc(yearsText(l))}</small></button></th>`).join('');
  const tr = ({ p, i }) => `<tr data-k="${esc(p.k)}"><th scope="row">${escName(p.name)}</th>${cols.map((c, j) => { const v = c.got?.v[i]; return `<td class="${num(v) && v === top[j] ? 'top' : ''}">${c.got ? cell(v, c.l) : '<span class="cmp-na">…</span>'}</td>`; }).join('')}</tr>`;
  const sum = `<tr class="cmp-sum"><th scope="row">All together</th>${cols.map((c) => `<td${c.got?.why ? ` title="${esc(c.got.why)}"` : ''}>${c.got ? cell(c.got.all ?? NaN, c.l) : ''}</td>`).join('')}</tr>`;
  const n = cat.vars.length;
  return `<div class="cmp-h cmp-h2"><h2 class="h2">More figures</h2><button type="button" class="textbtn cmp-open" data-act="cmpwide">${WIDER}Open as a wide table</button></div>
    <div class="cmp-cats" role="group" aria-label="Which figures">${chipsHtml(cats, cat.key, 'cmpcat')}</div>
    <div class="cmp-tw"><table class="cmp-tb"><thead><tr><td><span class="sr-only">${kind === 'hex' ? 'Hexagon' : 'Place'}</span></td>${th}</tr></thead><tbody>${list.map(tr).join('')}</tbody><tfoot>${sum}</tfoot></table></div>
    <p class="cmp-foot">Bold: the highest of a column.${n > cols.length ? ` ${cols.length} of ${n} figures; the wide table has all.` : ''}</p>`;
}

// ---- the wide table over the map -----------------------------------------------------------------------------------------------
const PART = 12; // columns loaded at once
let WIDE = null; // {el, of: the part of the panel it belongs to, cat, key, sort, rows, parts}

function openWide(of) {
  if (WIDE) closeWide(false);
  const el = document.createElement('section');
  el.className = 'cmp-wide';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-labelledby', 'cmpWideT');
  el.innerHTML = `<header class="cw-h"><div class="cw-t"><h2 id="cmpWideT" tabindex="-1"></h2><p>Each on its own. Click a column to sort by it.</p></div>
    <button type="button" class="cb-add cw-csv" data-act="cwcsv">${DOWN}Download CSV</button><button type="button" class="icon cw-x" data-act="cwclose" aria-label="Close the table" title="Close (Esc)">${X}</button></header>
    <div class="cmp-cats cw-cats" role="group" aria-label="Which figures"></div>
    <div class="cw-body" tabindex="0" role="region" aria-label="Table of the places, scrolls both ways"></div>`;
  WIDE = { el, of, cat: UI.cat, key: '', sort: null, rows: [], parts: [] };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], [data-sort]');
    if (!b) return;
    if (b.dataset.sort) sortWide(+b.dataset.sort);
    else if (b.dataset.act === 'cwclose') closeWide();
    else if (b.dataset.act === 'cwcsv') saveCsv(b).catch((x) => { console.error(x); CTX.act.toast('The file could not be made. Check the connection and try again.', { ttl: 5000 }); });
    else if (b.dataset.act === 'cwcat') { WIDE.cat = b.dataset.c; WIDE.sort = null; drawWide(); }
  });
  pointing(el);
  el.addEventListener('pointermove', (e) => e.stopPropagation()); // Layers, hidden behind the table, does not open for a pointer over it
  if (phone()) { // the whole screen: the page behind it rests
    document.body.append(el);
    el.setAttribute('aria-modal', 'true');
    document.getElementById('app').inert = true;
  } else document.getElementById('stage').append(el);
  document.addEventListener('keydown', onEscape, true);
  drawWide();
  el.querySelector('#cmpWideT').focus({ preventScroll: true });
}
function onEscape(e) {
  if (e.key !== 'Escape' || !WIDE || (document.activeElement?.matches?.('#search, .poc-pop *') && !WIDE.el.contains(document.activeElement))) return;
  e.stopPropagation();
  e.preventDefault();
  closeWide();
}
function closeWide(back = true) {
  if (!WIDE) return;
  const { el, of } = WIDE;
  WIDE.watch?.disconnect();
  WIDE = null;
  el.remove();
  document.getElementById('app').inert = false;
  document.removeEventListener('keydown', onEscape, true);
  hot(null);
  if (back) document.querySelector(`#${of} [data-act="cmpwide"]`)?.focus({ preventScroll: true });
}

/** The table for the places and settings of now; drawn again only when these change. */
async function drawWide() {
  const w = WIDE;
  const now = w && DRAWN.get(w.of);
  if (!now) return;
  const { st, lens } = now;
  const places = await placesOf(st);
  if (WIDE !== w || !places.length) return;
  const cats = [{ key: 'all', title: 'All figures' }, ...catsOf(st, lens)];
  const cat = cats.find((c) => c.key === w.cat) || cats[1];
  const key = JSON.stringify([places.map((p) => p.k), cat.key, cats.map((c) => c.key), st.year, st.mode, st.from, st.density]);
  if (key === w.key) return;
  const same = w.key && JSON.parse(w.key)[1] === cat.key;
  w.key = key;
  w.places = places;
  w.st = st;
  const kind = several(st);
  w.name = kind === 'hex' ? `${places.length} hexagons` : unit(st.sel).name;
  w.el.querySelector('#cmpWideT').textContent = w.name;
  keepFocus(w.el.querySelector('.cw-cats'), () => { w.el.querySelector('.cw-cats').innerHTML = chipsHtml(cats, cat.key, 'cwcat'); });
  const groups = cat.key === 'all' ? cats.slice(1).filter((c) => c.key !== 'key') : [cat];
  // a variable stands once, in its own category
  const met = new Set();
  w.cols = groups.flatMap((g) => g.vars.filter((x) => !met.has(x.s.id) && met.add(x.s.id)).map((x) => ({ ...x, of: g, l: lensFor(st, x.s) })));
  w.parts = [];
  for (let i = 0; i < w.cols.length;) {
    let j = i;
    while (j < w.cols.length && j - i < PART && w.cols[j].of === w.cols[i].of) j++;
    w.parts.push({ from: i, n: j - i, cells: null });
    i = j;
  }
  if (w.sort && !same) w.sort = null;
  const body = w.el.querySelector('.cw-body');
  const [x0, y0] = [body.scrollLeft, body.scrollTop];
  const heads = groups.map((g) => [g, w.cols.filter((c) => c.of === g).length]).filter(([, n]) => n);
  const th = (c, i) => `<th scope="col" data-i="${i}"><button type="button" data-sort="${i}" title="${esc(c.l.title)}">${escName(c.name)}${[[yearsText(c.l), c.l.density ? 'per km²' : ''].filter(Boolean).join(' '), short(c.l) ? '' : unitOf(c.l)].filter(Boolean).map((x) => `<small>${esc(x)}</small>`).join('')}</button></th>`;
  const gaps = w.parts.map((p) => `<td colspan="${p.n}"></td>`).join('');
  body.innerHTML = `<table class="cw-tb" style="--n:${w.cols.length}"><colgroup><col class="cw-c0"><col span="${w.cols.length}"></colgroup>
    <thead>${heads.length > 1 ? `<tr class="cw-g"><td></td>${heads.map(([g, n]) => `<th colspan="${n}" scope="colgroup"><span>${esc(g.title)}</span></th>`).join('')}</tr>` : ''}<tr><td><span class="sr-only">Place</span></td>${w.cols.map(th).join('')}</tr></thead>
    <tbody>${places.map((p) => `<tr data-k="${esc(p.k)}"><th scope="row"><span>${escName(p.name)}</span>${p.sub !== '' ? `<small>${esc(p.sub)}</small>` : ''}</th>${gaps}</tr>`).join('')}</tbody>
    <tfoot><tr><th scope="row"><span>All together</span></th>${gaps}</tr></tfoot></table>`;
  w.rows = [...body.querySelectorAll('tbody tr')];
  w.foot = body.querySelector('tfoot tr');
  if (same) { body.scrollLeft = x0; body.scrollTop = y0; } else { body.scrollLeft = 0; body.scrollTop = 0; }
  // a part's columns are read when they come near the part of the table on show
  w.watch?.disconnect();
  w.watch = new IntersectionObserver((xs) => { for (const x of xs) if (x.isIntersecting) { const i = +x.target.dataset.i; load(w, w.parts.find((p) => i >= p.from && i < p.from + p.n)); } }, { root: body, rootMargin: '0px 500px' });
  for (const t of body.querySelectorAll('th[data-i]')) w.watch.observe(t);
  if (w.sort) { await load(w, w.parts.find((p) => w.sort.i >= p.from && w.sort.i < p.from + p.n)); if (WIDE === w) order(w); } else order(w);
}

/** The columns of one part: empty cells first, each filled when its numbers are there. */
function load(w, part) {
  if (part.done) return part.done;
  const open = (tr) => { // the one cell that kept the part's place gives way to a cell per column
    const gap = tr.children[1 + w.parts.slice(0, w.parts.indexOf(part)).reduce((n, p) => n + (p.done ? p.n : 1), 0)];
    const cells = Array.from({ length: part.n }, () => document.createElement('td'));
    gap.replaceWith(...cells);
    return cells;
  };
  const rows = w.places.map((p) => open(w.rows.find((tr) => tr.dataset.k === p.k)));
  const foot = open(w.foot);
  part.done = Promise.all(w.cols.slice(part.from, part.from + part.n).map(async (c, j) => {
    c.got = await placeValues(w.st, c.l).catch((e) => { console.error(e); return { v: [], all: null, why: '' }; });
    const top = best(c.got.v, c.l);
    rows.forEach((cells, i) => { const v = c.got.v[i]; cells[j].innerHTML = cell(v, c.l); if (num(v) && v === top) cells[j].className = 'top'; });
    foot[j].innerHTML = cell(c.got.all ?? NaN, c.l);
    if (c.got.why) foot[j].title = c.got.why;
  }));
  return part.done;
}

async function sortWide(i) {
  const w = WIDE;
  w.sort = { i, dir: w.sort?.i === i ? -w.sort.dir : 1 };
  await load(w, w.parts.find((p) => i >= p.from && i < p.from + p.n));
  if (WIDE === w) order(w);
}
/** The rows by the chosen column, highest first (again: lowest first); before a choice in the order of the bars. */
function order(w) {
  const c = w.sort && w.cols[w.sort.i];
  let xs = w.places.map((p, i) => ({ k: p.k, i }));
  if (c) {
    const label = (v) => c.l.series.categories[v]?.label || '';
    const has = xs.filter((x) => num(c.got.v[x.i]));
    has.sort((a, b) => w.sort.dir * (c.l.categorical ? label(c.got.v[a.i]).localeCompare(label(c.got.v[b.i])) : c.got.v[b.i] - c.got.v[a.i]) || a.i - b.i);
    xs = [...has, ...xs.filter((x) => !num(c.got.v[x.i]))];
  } else {
    const bars = [...document.querySelectorAll(`#${w.of} .cmp-bars [data-k]`)].map((x) => x.dataset.k);
    const at = (x) => { const j = bars.indexOf(x.k); return j < 0 ? Infinity : j; };
    if (bars.length === xs.length) xs.sort((a, b) => at(a) - at(b));
  }
  const body = w.el.querySelector('tbody');
  const by = new Map(w.rows.map((tr) => [tr.dataset.k, tr]));
  body.append(...xs.map((x) => by.get(x.k)));
  for (const t of w.el.querySelectorAll('th[data-i]')) {
    if (c && +t.dataset.i === w.sort.i) t.setAttribute('aria-sort', (w.sort.dir > 0) !== !!c.l.categorical ? 'descending' : 'ascending');
    else t.removeAttribute('aria-sort');
  }
}

/** The table as a file: every variable of the chosen category (or all), the values as stored, with unit, year and source. */
async function saveCsv(btn) {
  const w = WIDE;
  btn.disabled = true;
  try {
    await Promise.all(w.parts.map((p) => load(w, p)));
    const U = units();
    const val = (v, l) => (!num(v) ? '' : l.categorical ? l.series.categories[v]?.label ?? '' : v);
    // shares are written as fractions, as stored; the head says so
    const unitCol = (l) => (l.categorical ? '' : l.format === 'pct' && !l.pctChange ? (l.mode === 'change' ? 'change in share, 0–1' : 'share, 0–1') : l.format === 'pp' ? 'percentage points' : l.unitLabel);
    const hexes = !!w.places[0].hex;
    const about = hexes ? ['hexagon ID (H3)', 'name', 'lies in', 'area in km²'] : ['name', 'number', 'state', 'key', 'area in km²'];
    const row = (p) => (hexes ? [p.hex, p.name === p.hex ? '' : p.name, p.sub, p.area] : ((u) => [u.name, u.no ?? '', U.state[u.st]?.name ?? u.name, u.key, u.area ?? ''])(U[p.level][p.id]));
    const at = [...w.el.querySelectorAll('tbody tr')].map((tr) => w.places.findIndex((p) => p.k === tr.dataset.k)); // as sorted on the screen
    const blank = about.slice(1).map(() => '');
    const m = await import('./exporter.js');
    m.csv(`${w.name}_compared`, [...about, ...w.cols.map((c) => `${c.l.title}${unitCol(c.l) ? ` (${unitCol(c.l)})` : ''}`)], [
      ...at.map((i) => [...row(w.places[i]), ...w.cols.map((c) => val(c.got.v[i], c.l))]),
      ['All together', ...blank, ...w.cols.map((c) => val(c.got.all ?? NaN, c.l))],
      [], ['Sources'], ...w.cols.map((c) => [c.l.title, c.l.series.note || '']), ['Data', CTX.cfg.site.data_credit || ''],
    ]);
  } finally { btn.disabled = false; }
}
