// Two variables on the map (store var2, year2, view2). Beside "Map shows" in the bar (poc/bar.js) "+ Second variable" adds one:
//   maps     two maps side by side (on a phone one above the other), each with its own colours and a small label at its top.
//            They are one map to use: moving, turning, pointing and choosing on either of them does the same on both.
//   height   one map: the colour is the first variable, how tall a hexagon stands is the second.
// main.js draws both (paint, setCompare); here: when which of them is on, where the maps lie, what they frame, their labels.
// The second variable never changes the first one, the places or the 3D switch: taking it away leaves the map as it was.
// A third to fifth variable (store more) stand in the left panel only (ui/more.js) and never touch the map; the rules for them
// are here because they follow those of the second: they need it, are never one of the two, and go when it goes.
import '../whole.js';
import { lensOf, lens2Of, seriesById, yearLabel } from '../lens.js';
import { unit } from '../data/units.js';
import { SCOPE } from '../data/env.js';
import { esc, escName, fmtValue } from '../scales.js';
import { scaleHTML } from '../ui/controls.js';
import { model } from '../poc/model.js';
import { MOST_UP } from './view.js';

let CTX = null;
let H = null;          // from main.js: {second: draw or remove the second map, home: the area shown without a place}
let mode = '';         // what the page is arranged for now: '' one map, 'maps', 'height'
let before = null;     // the one map as it was when the second variable came: {center, zoom, bearing, pitch}
let mine = null;       // where this file last put the map, for which area and beside how high a bar: as long as it is there, nobody has moved it
let going = null;      // where it is on its way to: a camera
const phone = () => window.matchMedia('(max-width: 820px)').matches;
const $ = (s) => document.querySelector(s);

/** Without a second variable. */
export const NO_SECOND = { var2: '', year2: null, view2: 'maps', more: [] };
/** Beside the two on the map: at most so many more. */
export const MOST_MORE = 3;

/** Can this variable be the second one: a number for every hexagon (not a category, not a figure of whole seats only)? */
export const canSecond = (s) => !!s && s.type !== 'categorical' && !s.unit_levels && Object.values(s.res_years || {}).some((y) => y.length);
/** The store's `more` ('id' or 'id:year' each) as it may stand beside the two on the map: only variables that can be the second one, none
 *  twice, none of the two, a year only where the variable has it. The list itself when nothing is wrong with it. */
export function fitMore(st) {
  if (!st.var2) return NO_SECOND.more;
  const seen = new Set([st.var, st.var2]);
  const out = [];
  for (const x of st.more) {
    const [id, y] = x.split(':');
    const s = seriesById(id);
    if (seen.has(id) || !canSecond(s) || out.length === MOST_MORE) continue;
    seen.add(id);
    out.push(y && !s.years?.includes(+y) ? id : x);
  }
  return out.join() === st.more.join() ? st.more : out;
}
export const moreEntry = (id, year) => (year == null ? id : `${id}:${year}`);
/** '' | 'maps' | 'height': how the map shows a second variable. */
export const twoMode = (st) => (!st.var2 || lensOf(st).none || !lens2Of(st) ? '' : st.view2 === 'height' && canSecond(seriesById(st.var2)) ? 'height' : 'maps');
/** Do the hexagons stand up: for the height of the second variable, else for the 3D switch. */
export const standsUp = (st) => (twoMode(st) ? twoMode(st) === 'height' : !!st.threeD);

/** Why the hexagons cannot stand up for the second variable, or ''. */
export function whyFlat() {
  const { cs } = CTX;
  const st = CTX.S.get();
  if (st.res === 'off') return 'Hexagons are off, and only hexagons can stand up.';
  if (CTX.rt.unitOnly) return 'This map shows whole seats, and only hexagons can stand up.';
  if (cs ? !cs.n : CTX.rt.notice) return 'No hexagons at this zoom, and only hexagons can stand up: zoom in or choose a place.';
  if (cs && cs.n > MOST_UP) return `More than ${MOST_UP.toLocaleString('en-IN')} hexagons cannot stand up: choose a place or a larger hexagon.`;
  return '';
}

export function initTwo(ctx, main) {
  CTX = ctx;
  H = main;
  const { S } = ctx;
  ctx.two = { padding, choose, remove, addMore, drawn, tool3d, start: (view) => arrange(S.get(), view), barHere, inPicture };
  for (const k of ['A', 'B']) {
    const el = document.createElement('div');
    el.className = `two-cap two-cap-${k.toLowerCase()}`;
    el.id = `twoCap${k}`;
    el.hidden = true;
    $('#stage').append(el);
  }
  S.on(['var', 'var2', 'compare', 'more'], tidy);
  S.on(['var', 'var2', 'view2', 'compare'], arrange);
  S.on(['year'], (st, prev) => { // they show the same year: they go on together where the others have that year
    if (!st.var2 || st.var !== prev.var || st.var2 !== prev.var2) return;
    const was = lensOf(prev).year;
    if (st.year2 === prev.year2 && lens2Of(st)?.year === was && seriesById(st.var2).years.includes(st.year)) S.set({ year2: st.year });
    if (st.more !== prev.more || !st.more.length) return;
    const more = st.more.map((x) => { const [id, y] = x.split(':'); return y && +y === was && seriesById(id)?.years.includes(st.year) ? moreEntry(id, st.year) : x; });
    if (more.join() !== st.more.join()) S.set({ more });
  });
  S.on(['sel', 'var'], () => setTimeout(sameElection)); // once the bar has gone to the state in view (poc/index.js)
  S.on(['measuring'], () => { if (ctx.view.twin) ruler(ctx.view.twin); });
}

/** The year in which a variable comes beside the first one: the same where it has that year. */
function yearBeside(st, id) {
  const y = lensOf(st).year;
  return (seriesById(id).years || []).includes(y) ? y : lensOf(st, { var: id, year: null }).year;
}
/** Choose (or change) the second variable: it opens as two maps. */
export function choose(id) {
  const { S } = CTX;
  const st = S.get();
  if (!canSecond(seriesById(id)) || id === st.var) return;
  S.set({ var2: id, year2: yearBeside(st, id), compare: null, ...(st.var2 ? {} : { view2: 'maps' }) });
}
/** One more variable for the left panel, after those that are there. */
function addMore(id) {
  const { S } = CTX;
  const st = S.get();
  if (!st.var2 || !canSecond(seriesById(id))) return;
  const more = fitMore({ ...st, more: [...st.more, moreEntry(id, yearBeside(st, id))] });
  if (more.join() !== st.more.join()) S.set({ more });
}
export function remove() { CTX.S.set(NO_SECOND); }
/** The 3D button while there is a second variable: two maps, or height. */
function tool3d(st) { CTX.S.set({ view2: st.view2 === 'height' ? 'maps' : 'height' }); }

/** The second variable goes with the first, trades places with it, and gives way to the swipe; those of the panel go with the second. */
function tidy(st, prev) {
  const { S, act } = CTX;
  if (!st.var2) { if (st.more.length) S.set({ more: NO_SECOND.more }); return; }
  if (st.compare) { S.set(prev.compare ? { compare: null } : NO_SECOND); return; }
  if (lensOf(st).none) { S.set(NO_SECOND); return; }
  if (st.var !== st.var2) { const more = fitMore(st); if (more !== st.more) S.set({ more }); return; }
  if (st.var !== prev.var && canSecond(seriesById(prev.var))) { S.set({ var2: prev.var, year2: lensOf(prev).year }); return; }
  S.set(NO_SECOND);
  if (st.var !== prev.var) act.toast('Both would be the same variable now, so one map is left', { ttl: 4000 });
}

/** Another state in view: an election measure of the state before goes on as the same measure there. Where there is none, the second
 *  variable stays (its map says that it has nothing here); one of the panel goes. */
function sameElection() {
  const st = CTX.S.get();
  const M = model();
  if (!st.var2 || !M?.state) return;
  const there = (id, year, taken) => { // {id, year}: itself where it needs no other; null: none
    const s = seriesById(id);
    if (!s?.states || s.nation || s.states.includes(M.state.key)) return { id, year };
    const own = /^[a-z]{2}_([ag]e|vs)_/.exec(id);
    const next = own && (M.prefixes[own[1] === 'ge' ? 'ge' : 'ae'] || []).map((p) => seriesById(p + id.slice(own[0].length))).find((x) => canSecond(x) && !taken.includes(x.id));
    return next ? { id: next.id, year: [...next.years].sort((a, b) => Math.abs(a - year) - Math.abs(b - year))[0] ?? null } : null;
  };
  const patch = {};
  const two = there(st.var2, lens2Of(st)?.year, [st.var]) || { id: st.var2 };
  if (two.id !== st.var2) Object.assign(patch, { var2: two.id, year2: two.year });
  const taken = [st.var, two.id];
  const more = [];
  for (const x of st.more) {
    const [id, y] = x.split(':');
    const to = there(id, y ? +y : lensOf(st, { var: id, year: null }).year, taken);
    if (!to || taken.includes(to.id)) continue;
    taken.push(to.id);
    more.push(to.id === id ? x : moreEntry(to.id, to.year));
  }
  if (more.join() !== st.more.join()) patch.more = more;
  if (Object.keys(patch).length) CTX.S.set(patch);
}

// ---- where the maps lie and what they show -------------------------------------------------------------------
const camera = (m) => ({ center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() });
const same = (a, b) => Math.abs(a.zoom - b.zoom) < 0.01 && Math.abs(a.bearing - b.bearing) < 0.5 && Math.hypot(a.center.lng - b.center.lng, a.center.lat - b.center.lat) * 2 ** a.zoom < 2;

/** The map's padding when it flies to a place: clear of the labels, the tools and the bar; the same on both maps. null: as ever. */
function padding() {
  if (mode === 'height' && phone()) { // above the bar and the sheet
    const bar = $('#pocBar')?.getBoundingClientRect();
    return bar ? { top: 70, bottom: Math.round(window.innerHeight - bar.top) + 12, left: 20, right: 60 } : null;
  }
  if (mode !== 'maps') return null;
  if (phone()) return { top: 58, bottom: 14, left: 18, right: 52 };
  return { top: 96, bottom: ($('#pocBar')?.offsetHeight || 110) + 30, left: 18, right: 58 };
}

/** The chosen place, else the whole area of the website, when all of it is on the screen: it stays so when the map becomes smaller. */
function inSight(st) {
  const b = st.sel ? unit(st.sel).bbox : H.home;
  const g = CTX.view.map.getBounds();
  const x = (b[2] - b[0]) * 0.06; const y = (b[3] - b[1]) * 0.06;
  return g.getWest() <= b[0] + x && g.getEast() >= b[2] - x && g.getSouth() <= b[1] + y && g.getNorth() >= b[3] - y ? b : null;
}
const framed = (b) => (b ? CTX.view.map.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { padding: H.padding(), maxZoom: CTX.S.get().sel || SCOPE.id ? 13.5 : 5, bearing: CTX.view.map.getBearing() }) : null);

/** The camera that shows the area b under a tilt: the middle of the free part of the map is the middle of b. */
function tilted(b, pitch) {
  const m = CTX.view.map;
  const now = camera(m);
  const p = H.padding();
  const box = m.getContainer();
  let { zoom } = framed(b);
  for (let k = 0; k < 12; k++, zoom -= 0.1) { // what is near looks larger under a tilt: a little further away until all of it is in the free part
    m.easeTo({ center: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], zoom, pitch, bearing: now.bearing, offset: [(p.left - p.right) / 2, (p.top + 30 - p.bottom) / 2], duration: 0 }, { two: true });
    const near = [m.project([b[0], b[1]]), m.project([b[2], b[1]])];
    if (near.every((q) => q.y <= box.clientHeight - p.bottom + 12 && q.x > 0 && q.x < box.clientWidth)) break;
  }
  const c = camera(m);
  m.jumpTo(now, { two: true });
  return c;
}

/** Go from one map to two, to height, or back. exact: the link says where the map is, so it stays there. */
function arrange(st, exact = false) {
  const to = twoMode(st);
  const m = CTX.view.map;
  if (to !== mode) {
    const from = mode;
    if (going) m.jumpTo(going); // pressed again before the map had arrived
    const now = camera(m);
    const still = untouched();
    if (!from) before = now;
    const b = exact === true ? null : from === 'height' && still ? before.sight : inSight(st);
    if (!from) before.sight = b;
    const was = framed(b);
    mode = to;
    const box = $('#stage');
    box.classList.toggle('two', to === 'maps');
    box.classList.toggle('two-up', to === 'height');
    if (phone() && to) { $('#side').classList.remove('full'); $('#side').classList.add('peek'); }
    makeRoom(to);
    captions(st);
    m.resize();
    const tilt = CTX.cfg.hex.pitch_3d ?? 52;
    if (to === 'maps') {
      if (from === 'height' && still) m.jumpTo({ ...before, pitch: 0 }); else m.jumpTo({ pitch: 0 });
      const c = framed(b);
      if (c) m.jumpTo({ center: c.center, zoom: was && Math.abs(was.zoom - now.zoom) < 0.3 ? c.zoom : Math.min(m.getZoom(), c.zoom) });
      mine = { ...camera(m), sight: b, bar: barHigh() };
    } else {
      let c = still ? before : now;
      if ((to || !still) && b && Math.abs(was.zoom - now.zoom) < 0.3) { const f = to ? tilted(b, tilt) : framed(b); c = { ...now, center: f.center, zoom: f.zoom }; } // the whole place filled its map: it does so again
      const pitch = to ? tilt : still ? before.pitch : st.threeD ? tilt : 0;
      mine = to ? { ...c, pitch, sight: b, bar: barHigh() } : null;
      glide({ ...c, pitch }, 700);
    }
  }
  return H.second(to === 'maps' ? 'two' : st.compare ? 'swipe' : '');
}

/** The bar takes its new height first. A phone has room for two maps only with a short sheet and a short bar; without a second variable it opens again. */
function makeRoom(to) {
  const bar = CTX.poc?.bar;
  if (!bar) return;
  if (phone()) bar.short(!!to);
  else if (to) $('#lens').dispatchEvent(new Event('makeroom')); // an open Layers panel would cover a label or the place
  bar.draw();
  document.documentElement.style.setProperty('--pb-h', `${$('#pocBar').offsetHeight}px`);
}
const barHigh = () => $('#pocBar')?.offsetHeight || 0;
/** Nobody has moved the map since this file put it where it is. */
const untouched = () => !mine || going || same(camera(CTX.view.map), mine);
function glide(c, duration) {
  const m = CTX.view.map;
  m.stop();
  going = { center: c.center, zoom: c.zoom, bearing: c.bearing, pitch: c.pitch };
  m.once('moveend', () => { going = null; });
  m.easeTo({ ...going, duration });
}
/** The bar came, or became higher with its colours and notes: a place that would now be under it moves out again. */
function settle(duration = 300) {
  CTX.poc?.bar?.fit?.(); // its colours and notes have just come: it fits its lines to the width first, then its height counts
  if (!mine?.sight || barHigh() <= mine.bar + 4 || !untouched()) return;
  const f = mode === 'height' ? tilted(mine.sight, mine.pitch) : framed(mine.sight);
  mine = { ...mine, center: f.center, zoom: f.zoom, bar: barHigh() };
  glide(mine, duration);
}
/** The bar came after the maps (a link opens so): they make room for it. */
function barHere() {
  if (!mode) return;
  makeRoom(mode);
  CTX.view.map.resize();
  CTX.view.twin?.map.resize();
  settle(0);
}

// ---- the two maps as one ------------------------------------------------------------------------------------
/** Keep the two maps on the same place, and hand what the pointer does on the second one to the first, which answers for both. */
export function pair(a, b) {
  let busy = false;
  const follow = (from, to) => () => {
    if (busy) return;
    busy = true;
    try { to.map.jumpTo(camera(from.map), { two: true }); } finally { busy = false; } // two: its own listeners need not act on each step
  };
  const onA = follow(a, b);
  a.map.on('move', onA);
  b.map.on('move', follow(b, a));
  b.map.on('moveend', (e) => { if (!e.two) a.map.fire('moveend'); });
  b.map.on('zoomend', (e) => { if (!e.two) a.map.fire('zoomend'); });
  // same size, same place: a point of the one map is the same point of the other
  for (const t of ['mousemove', 'click', 'dblclick']) b.map.on(t, (e) => a.map.fire(t, { point: e.point, lngLat: e.lngLat, originalEvent: e.originalEvent, preventDefault: () => e.preventDefault(), over: b }));
  const out = () => { for (const el of [a.map.getCanvas(), a.map.getCanvasContainer()]) el.dispatchEvent(new MouseEvent('mouseleave')); };
  b.map.getCanvas().addEventListener('mouseleave', out);
  // the pointer's place on the other map: a small ring
  const ring = document.createElement('div');
  ring.className = 'two-ring';
  ring.hidden = true;
  $('#stage').append(ring);
  const point = (e) => {
    const to = (e.over === b ? a : b).map.getContainer();
    ring.hidden = false;
    ring.style.transform = `translate(${to.offsetLeft + e.point.x}px, ${to.offsetTop + e.point.y}px)`;
  };
  const gone = () => { ring.hidden = true; };
  a.map.on('mousemove', point);
  a.map.getCanvas().addEventListener('mouseleave', gone);
  b.initMeasureLayers();
  a.twin = b;
  ruler(b);
  b.collapseAttribution();
  onA();
  return () => { a.map.off('move', onA); a.map.off('mousemove', point); a.map.getCanvas().removeEventListener('mouseleave', gone); ring.remove(); a.twin = null; };
}
function ruler(b) {
  const on = CTX.S.get().measuring;
  b.map.getContainer().classList.toggle('measuring', on);
  b.map.doubleClickZoom[on ? 'disable' : 'enable']();
}

// ---- the labels ---------------------------------------------------------------------------------------------
/** A lens in words: {name: 'Population per km²', when: '2025'}; the house of an election stands before its year. */
export function called(lens) {
  const s = lens.series;
  const house = { Assembly: 'VS', 'Vidhan Sabha': 'VS', 'Lok Sabha': 'LS' }[s.menu?.[0] === 'Elections' ? s.menu[2] : ''];
  const when = lens.year == null ? '' : lens.mode === 'change' ? `change ${yearLabel(s, lens.from)} to ${yearLabel(s, lens.year)}` : yearLabel(s, lens.year);
  return { name: `${s.label}${lens.density ? ' per km²' : ''}`, when: when && house ? `${house} ${when}` : when };
}

/** "Taller = higher residential sale rate, ₹4,950 to ₹21,400/sqft": the height in words, from the scale it is drawn by. */
export function heightWords(lens, sc) {
  const low = (x) => (/^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x);
  const { name } = called(lens);
  if (!sc || sc.lo == null || sc.hi == null) return `Taller = higher ${low(name)}`;
  const num = (x) => fmtValue(round(x), lens).replace(/^0\.0+(?=%|$)/, '0');
  const round = (x) => (lens.format === 'pct' || Math.abs(x) < 1000 ? x : Number(x.toPrecision(3)));
  const u = lens.unitLabel ? (/^[₹/]/.test(lens.unitLabel) ? lens.unitLabel.replace(/^₹/, '') : ` ${lens.unitLabel}`) : '';
  if (sc.one) return `Every hexagon has the same ${low(name)}: ${fmtValue(sc.lo, lens)}${u}`;
  return `Taller = higher ${low(name)}, ${num(sc.lo)} to ${num(sc.hi)}${u}${sc.hiMore ? ' or more' : ''}`;
}

const label = (lens, lg) => {
  const { name, when } = called(lens);
  const more = [when, lens.categorical ? '' : lens.unitLabel].filter(Boolean).join(' · ');
  return `<div class="tc-h"><b>${escName(name)}</b>${more ? `<span>${esc(more)}</span>` : ''}</div>${lg && lg.lens.id === lens.id ? scaleHTML(lg) : ''}`;
};
/** Name, year and colours at the top of each of the two maps. */
function captions(st) {
  const on = mode === 'maps';
  const { rt, view } = CTX;
  for (const [k, lens, lg] of [['A', lensOf(st), rt.legend], ['B', lens2Of(st), rt.legend2]]) {
    const el = $(`#twoCap${k}`);
    el.hidden = !on;
    if (on) el.innerHTML = label(lens, lg);
    const map = k === 'A' ? view.map : view.twin?.map;
    map?.getCanvas().setAttribute('aria-label', on ? `Map of ${called(lens).name}` : 'Map');
  }
}
/** For "Save map as PNG" (ui/exporter.js): the second variable's name and legend, both names, and for height what taller means. */
function inPicture(place) {
  if (!mode) return null;
  const st = CTX.S.get();
  const lenses = [lensOf(st), lens2Of(st)];
  const full = (l) => { const { name, when } = called(l); const u = l.categorical ? '' : l.unitLabel || (l.format === 'pct' ? '%' : ''); return `${name}${when ? `, ${when}` : ''}${u ? ` (${u})` : ''}`; };
  const lg = CTX.rt.legend2;
  return { place, title: lenses[1].title, names: lenses.map(full), legend: lg, words: mode === 'height' ? whyFlat() || heightWords(lenses[1], lg?.sc) : '' };
}
/** The maps have been drawn: their labels and the bar's second line say what they show. */
function drawn() {
  captions(CTX.S.get());
  CTX.poc?.bar?.second?.();
  if (mode) requestAnimationFrame(() => settle());
}

// ---- height -------------------------------------------------------------------------------------------------
/**
 * The hexagons for "height": how tall each stands (1: the tallest), from the second variable's place in its own scale. Only those of the chosen
 * places stand up, and only with both values; one that misses the second value lies flat in the no-data tone. Changes `fill`.
 * at: value -> 0 to 1; none: the no-data tone as {rgb, k: its opacity}.
 */
export function raise(cs, { vals, vals2, fill, mask, at, none }) {
  const up = new Float32Array(cs.n);
  let without = 0;
  for (let i = 0; i < cs.n; i++) {
    if (!Number.isFinite(vals[i]) || (mask && !mask[i])) continue;
    if (Number.isFinite(vals2[i])) { up[i] = 0.03 + at(vals2[i]); continue; }
    if (!fill[4 * i + 3]) continue;
    fill.set(none.rgb, 4 * i);
    fill[4 * i + 3] = Math.round(255 * none.k);
    without++;
  }
  return { up, without };
}
/**
 * The tallest column in metres: about two and a half hexagons high, but never less than 26 and never more than 70 pixels, so that
 * it is seen on all of India and hides little in a city. It follows the zoom (view.js _rise).
 */
export function tallest(map, res) {
  const pixel = (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom()); // metres
  return pixel * Math.min(70, Math.max(26, (2.6 * WIDE[res]) / pixel));
}
const WIDE = { 5: 17000, 6: 6400, 7: 2430, 8: 920, 9: 350 }; // a hexagon from side to side, metres
