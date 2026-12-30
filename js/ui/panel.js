// Sidebar: breadcrumb, place hero, the current lens for this place (value, rank, distribution),
// key figures, land cover, rankings of the units inside it, the clicked hexagon, several places read as one or
// compared one by one (ui/compare.js), and the About view. Pure rendering from state + data; actions go through ctx.act.
// With the topics (js/poc) its parts stand on small tabs, so that each fits on a screen: Overview (the variable on the map
// here, key figures), Topics, and the places inside or around; a clicked hexagon or booth comes first, on a tab of its own.
import { esc, escName, fmtValue, compact, rampFor, scaleFromValues, colourOf, legendNum, periodLabel, THEME_RAMPS, themeOf } from '../scales.js';
import { relationBlock } from './relation.js';
import { placesView, comparingIn, compareSwitch, compareButton, drawCompare, keepFocus } from './compare.js';
import { units, unit, stateName, districtName, childrenOf, rawUnitValues, isCombo, idsOf, stateOf, manyOf } from '../data/units.js';
import { combined, combinedLens, howOf, gapText } from '../data/combine.js';
import * as HX from '../data/hexstore.js';
import { lensOf, seriesById, unitValues, hexValues, resAvailable, yearLabel, markOf } from '../lens.js';
import { fmtCoord } from './statusbar.js';
import { plain, nameFinder } from './names.js';
import { initBoothCards, boothBand, electionFigs, hexBoothNote } from './boothcard.js';
import { resultsBlock, resultFigs } from './results.js'; // AC/PC election results card
import { SCOPE, envName, envLinks, auditBadge, routeFor } from '../data/env.js';
import { nameSets, namesOfState, nameOf } from '../data/hexnames.js';
import { seatLine } from '../data/seatfill.js';
import { infoFold } from './info.js';
import { listingsBlock } from './listcounts.js';

let tok = 0;
let CTX = null;
let HOOK = null;
/** Team environments (js/poc): extra sections of the place panel ({topics(st, lens) -> Promise<html>}). */
export function panelHook(h) { HOOK = h; }
// the land cover bar: each part in the colour its own map has
const LC = [
  ['landcover_forest_share', 'Trees', THEME_RAMPS.forest[5]], ['landcover_agriculture_share', 'Crops', THEME_RAMPS.crops[3]],
  ['landcover_built_share', 'Built', THEME_RAMPS.built[4]], ['landcover_water_wetland_share', 'Water', THEME_RAMPS.water[5]],
  ['landcover_open_natural_share', 'Open land', THEME_RAMPS.open[2]],
];
const ICON = {
  zoom: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  dl: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  gmap: '<svg viewBox="0 0 24 24"><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
  earth: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

export function initPanel(ctx) {
  CTX = ctx;
  initBoothCards(ctx);
  const click = (e) => {
    const t = e.target.closest('[data-sel],[data-act],[data-tab],[data-var]');
    if (!t) return;
    const { act } = ctx;
    if (t.dataset.sel) {
      const v = t.dataset.sel;
      if (v === 'india') act.clearSelection();
      else { const [l, id] = v.split(':'); act.select(l, +id); }
    } else if (t.dataset.tab) ctx.S.set({ tab: t.dataset.tab, filter: '', limit: 50 });
    else if (t.dataset.var) {
      // a figure puts its variable on the map; the one already there stays (no toggling the map off)
      if (ctx.S.get().var !== t.dataset.var) ctx.S.set({ var: t.dataset.var, mode: 'value', density: false });
    } else act.run(t.dataset.act, t.dataset, t);
  };
  document.getElementById('panel').addEventListener('click', click);
  document.getElementById('panel').addEventListener('click', (e) => { const b = e.target.closest('[data-pltab]'); if (b) setTab(b.dataset.pltab); });
  document.getElementById('panel').addEventListener('keydown', (e) => { // the arrow keys inside the tabs
    const b = e.target.closest('[data-pltab]');
    if (!b || e.altKey || e.ctrlKey || e.metaKey) return;
    const xs = [...b.parentElement.children];
    const i = { ArrowLeft: xs.indexOf(b) - 1, ArrowRight: xs.indexOf(b) + 1, Home: 0, End: xs.length - 1 }[e.key];
    if (i == null) return;
    e.preventDefault();
    const o = xs[(i + xs.length) % xs.length];
    setTab(o.dataset.pltab);
    document.querySelector(`#panel [data-pltab="${o.dataset.pltab}"]`)?.focus();
  });
  document.getElementById('crumbs').addEventListener('click', click);
  document.getElementById('panel').addEventListener('input', (e) => {
    if (e.target.id === 'listFilter') ctx.S.set({ filter: e.target.value, limit: 50 });
  });
  document.getElementById('panel').addEventListener('change', (e) => {
    if (e.target.id === 'stateJump' && e.target.value !== '') ctx.act.select('state', +e.target.value);
    if (e.target.id === 'unitJump' && e.target.value !== '') { const [l, id] = e.target.value.split(':'); ctx.act.select(l, +id); }
  });
  document.getElementById('panel').addEventListener('toggle', (e) => {
    if (e.target.id === 'stateFold') ctx.rt.stateFoldOpen = e.target.open;
  }, true);
}

// ------------------------------------------------------------------------------------------------
const U = () => units();
const LEVEL = (id) => CTX.cfg.boundaries.levels[id];
const h3IsHere = (st) => !!st.here && !!st.hex;
const PLURAL = { state: 'states & UTs', district: 'districts', pc: 'Lok Sabha constituencies', ac: 'Vidhan Sabha constituencies' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** An environment of one state (the Karnataka POC): its name is the state's, so the state is not repeated. */
const ONE = () => U().state.length === 1;

/** The team's audit badge of a variable (team environments; '' when it has none), beside a label set in capitals. */
function aud(s, year) {
  const b = s ? auditBadge(s, year) : '';
  return b ? ` <span style="text-transform:none;letter-spacing:0;white-space:nowrap">${b}</span>` : '';
}

function crumbs(st) {
  const parts = [[SCOPE.name, 'india']];
  const one = ONE();
  if (st.sel) {
    const u = unit(st.sel);
    if (st.sel.level !== 'state' && !one && u.st >= 0) parts.push([stateName(u.st), `state:${u.st}`]);
    if (st.sel.level === 'ac' && !u.combo) {
      if (st.level === 'district' && u.d >= 0) parts.push([districtName(u), `district:${u.d}`]);
      else if (u.pc >= 0) parts.push([U().pc[u.pc].name, `pc:${u.pc}`]);
    }
    if (!one || st.sel.level !== 'state') parts.push([u.name, null]);
  }
  document.getElementById('crumbs').innerHTML = parts.map(([n, s], i) => (i === parts.length - 1
    ? `<span>${esc(n)}</span>` : `<button data-sel="${s}">${esc(n)}</button><span class="sep">/</span>`)).join('');
}

/** An election series of the same state and house as the election on the map (Elections > state > house). */
function sameElection(s, lens) {
  if (lens.none) return false;
  const m = lens.series.menu;
  return s.menu?.[0] === 'Elections' && m?.[0] === 'Elections' && s.menu[1] === m[1] && s.menu[2] === m[2];
}

/**
 * Value of every featured series for a unit (or India): an election's series in the year of that election on the
 * map, others (and elections not on the map) in their default or latest year; and the first year to compare with
 * (a category: the year before).
 */
/** One value of a series for a place, or for the whole of what the website covers (no selection): counts are added up,
 *  averages weighted by the states' areas, anything else the middle state's. */
export async function scopeValue(s, sel, y) {
  const a = await rawUnitValues(s.id, sel ? sel.level : 'state', y);
  if (!a) return null;
  if (sel) return a[sel.id];
  const st = U().state;
  if (s.agg === 'sum') return a.reduce((t, x) => t + (x || 0), 0);
  if (s.agg === 'mean' || s.agg === 'wmean') { let w = 0; let t = 0; a.forEach((x, i) => { if (x != null) { t += x * st[i].area; w += st[i].area; } }); return w ? t / w : null; }
  const v = a.filter((x) => x != null).sort((p, q) => p - q);
  return v.length ? v[Math.floor(v.length / 2)] : null; // median: middle state
}

async function figures(sel, lens) {
  const ids = CTX.cfg.featured;
  return Promise.all(ids.map(async (id) => {
    const s = seriesById(id);
    const ys = s.years.length ? s.years : [null];
    const dflt = ys.includes(s.default_year) ? s.default_year : ys[ys.length - 1];
    const last = lens.year != null && ys.includes(lens.year) && sameElection(s, lens) ? lens.year : dflt;
    const i = ys.indexOf(last);
    const first = s.type === 'categorical' ? (i > 0 ? ys[i - 1] : null) : ys.length > 1 && ys[0] !== last ? ys[0] : null;
    if (isCombo(sel)) return together(s, sel, last, first);
    const val = (y) => scopeValue(s, sel, y);
    const [v, v0] = await Promise.all([val(last), first != null ? val(first) : null]);
    return { s, v, v0, last, first };
  }));
}

/** A key figure of several places read as one. A change since the first year only over the places with data in both. */
async function together(s, sel, last, first) {
  const at = (y, ids) => combined(s, sel.level, y, ids);
  const [r, r0] = await Promise.all([at(last, idsOf(sel)), first != null ? at(first, idsOf(sel)) : null]);
  const out = { s, v: r.v, v0: r0?.v ?? null, last, first, why: r.why, gap: gapText(r, sel.level, true), area: r.on.reduce((t, id) => t + (U()[sel.level][id].area || 0), 0) };
  if (r0 && r.on.join() !== r0.on.join()) {
    const both = r.on.filter((id) => r0.on.includes(id));
    const [a, b] = both.length ? await Promise.all([at(last, both), at(first, both)]) : [null, null];
    Object.assign(out, { now: a?.v ?? null, v0: b?.v ?? null });
  }
  return out;
}

// key figures still on their way: blocks as large as the last figures (css .ph shows them after 0.2 s), so nothing below moves
let figsH = 111;
const PH_FIGS = '<span class="sr-only" role="status">Loading</span>' + '<div class="ph" aria-hidden="true"><i></i><i></i></div>'.repeat(2);

/** What the booth figures say about how they were counted, behind one "i" under them. */
const figNotes = (figs, key) => infoFold(figs.filter((f) => f.how).map((f) => `${escName(f.s.label)}: ${esc(f.how)}`), 'How these figures were counted', key);

function figHTML(f, st, area) {
  if (f.res) return resultFigHTML(f);
  if (f.tag) return electionFigHTML(f, st);
  const lens = lensOf({ ...st, var: f.s.id, mode: 'value', density: false, year: f.last });
  let delta = '';
  area = f.area ?? area;
  if (f.now !== undefined) f = { ...f, v: f.now, shown: f.v }; // several places: the change is over those with data in both years
  if (lens.categorical) {
    // a category has no amount of change: the earlier one, only when it was different
    if (Number.isFinite(f.v0) && Number.isFinite(f.v) && f.v0 !== f.v) delta = `<div class="fd">${esc(fmtValue(f.v0, lens))} in ${yearLabel(f.s, f.first)}</div>`;
  } else if (f.v0 != null && f.v != null) {
    let d; let txt;
    if (f.s.agg === 'sum' && f.v0 > 0) { d = ((f.v - f.v0) / f.v0) * 100; txt = `${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}%`; }
    else if (f.s.format === 'pct') { d = (f.v - f.v0) * 100; txt = `${Math.abs(d).toFixed(1)} pp`; }
    else { d = f.v - f.v0; txt = fmtValue(Math.abs(d), lens); }
    // a change that rounds to nothing is not shown (no "▼ 0.0 pp")
    if (Math.abs(d) > 1e-9 && /[1-9]/.test(txt)) delta = `<div class="fd"><span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${txt}</span> since ${yearLabel(f.s, f.first)}</div>`;
  }
  if (f.shown !== undefined) f = { ...f, v: f.shown };
  if (f.why && f.v == null) delta = `<div class="fd">Cannot be put together</div>`;
  if (f.gap) delta += `<div class="fd">${esc(f.gap)}</div>`;
  const dens = f.s.density && area && f.v != null ? `<div class="fd">${fmtValue(f.v / area, { ...lens, density: true, format: 'dec2' })} per km²</div>` : '';
  const unitTxt = f.s.unit && !['people', 'POIs'].includes(f.s.unit) && f.s.format !== 'inr' && f.s.format !== 'pct' ? `<small>${esc(f.s.unit)}</small>` : '';
  return `<button class="fig${st.var === f.s.id ? ' on' : ''}" data-var="${f.s.id}" title="${f.why ? `${esc(f.why)}. ` : ''}Colour the map by ${esc(f.s.label)}">
    <div class="fl">${escName(f.s.label)}${f.last ? ` · ${yearLabel(f.s, f.last)}` : ''}${aud(f.s, f.last)}</div>
    <div class="fv">${f.s.agg === 'sum' && f.v >= 1e5 ? compact(f.v) : fmtValue(f.v, lens)}${unitTxt}</div>${delta || dens}</button>`;
}

/** A key figure of the election in effect: its own label, and a note instead of a change. */
function electionFigHTML(f, st) {
  const lens = lensOf({ ...st, var: f.s.id, mode: 'value', density: false, year: f.last });
  const unitTxt = f.s.unit ? `<small>${esc(f.s.unit)}</small>` : '';
  return `<button class="fig elect${st.var === f.s.id ? ' on' : ''}" data-var="${f.s.id}" title="Colour the map by ${esc(f.s.label)}">
    <div class="fl">${escName(f.s.label.replace(' (polling stations)', ''))} · ${esc(f.tag)}${aud(f.s, f.last)}</div>
    <div class="fv">${f.v == null ? '–' : `${fmtValue(f.v, lens)}${unitTxt}`}</div>${f.note ? `<div class="fd">${esc(f.note)}</div>` : ''}</button>`;
}

/** A key figure from the official results (results.js resultFigs): not a map variable, so not a button. */
function resultFigHTML(f) {
  return `<div class="fig elect"><div class="fl">${esc(f.label)} · ${esc(f.tag)}</div>
    <div class="fv">${esc(f.txt)}${f.unit ? `<small>${esc(f.unit)}</small>` : ''}</div></div>`;
}

async function landCover(sel) {
  const have = LC.filter(([id]) => seriesById(id));
  if (!have.length) return '';
  const vals = await Promise.all(have.map(async ([id]) => {
    const s = seriesById(id);
    const y = s.years[s.years.length - 1];
    const a = await rawUnitValues(id, sel ? sel.level : 'state', y);
    if (!a) return 0;
    if (sel) return a[sel.id] || 0;
    let w = 0; let t = 0;
    a.forEach((x, i) => { if (x != null) { t += x * U().state[i].area; w += U().state[i].area; } });
    return w ? t / w : 0;
  }));
  const year = seriesById(have[0][0]).years.slice(-1)[0];
  return `<h2 class="h2">Land cover <small>Esri 10 m · ${year}</small></h2>
    <div class="lc"><div class="lc-bar">${have.map(([, , c], i) => `<i style="width:${(vals[i] * 100).toFixed(2)}%;background:${c}"></i>`).join('')}</div>
    <div class="lc-legend">${have.map(([, l, c], i) => `<span><i style="background:${c}"></i>${l} ${Math.round(vals[i] * 100)}%</span>`).join('')}</div></div>`;
}

function histogram(vals, mark, lens, ramp, sc) {
  const v = vals.filter(Number.isFinite);
  if (v.length < 5) return '';
  const lo = Math.min(...v); const hi = Math.max(...v);
  const B = 28; const W = 344; const H = 46;
  const bins = new Array(B).fill(0);
  // skewed positive data (night lights, density…) reads better on a log axis
  const sorted = [...v].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const logAxis = lo >= 0 && med > 0 && hi / med > 15;
  const eps = Math.max(sorted.find((x) => x > 0) || med / 100, 1e-9);
  const tf = (x) => (logAxis ? Math.log(x + eps) : x);
  const tlo = tf(lo); const thi = tf(hi);
  const bi = (x) => Math.min(B - 1, Math.max(0, Math.floor(((tf(x) - tlo) / ((thi - tlo) || 1)) * B)));
  v.forEach((x) => { bins[bi(x)]++; });
  const max = Math.max(...bins);
  const mb = mark != null && Number.isFinite(mark) ? bi(mark) : -1;
  const bw = W / B;
  const op = lens.mode !== 'change' && themeOf(lens.series) ? 1 : 0.75;   // theme colours at full strength: the dark steps stand out on the dark panel
  const rects = bins.map((n, i) => {
    const h = n ? Math.max(1.5, (n / max) * (H - 2)) : 0;
    const t0 = tlo + ((i + 0.5) / B) * (thi - tlo);
    const x0 = logAxis ? Math.exp(t0) - eps : t0;
    const c = i === mb ? 'var(--accent)' : colourOf(x0, sc) || ramp[4];
    return `<rect x="${(i * bw + 0.5).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${c}" opacity="${i === mb ? 1 : op}"/>`;
  }).join('');
  // bars stretch with the panel's width (it can be resized); the height and the axis labels stay fixed
  return `<svg class="hist" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none">${rects}</svg>
    <div class="hist-ax"><span>${esc(legendNum(lo, lens))}</span>${logAxis ? '<span>log scale</span>' : ''}<span>${esc(legendNum(hi, lens))}</span></div>`;
}

/** State ids of a state-scoped (election) series and their names, or null. */
function scopeOf(lens) {
  if (!lens.states) return null;
  const ss = U().state.filter((u) => lens.states.includes(u.key));
  return { ids: new Set(ss.map((u) => u.id)), name: ss.length > 3 ? `${ss.length} states` : ss.map((u) => u.name).join(' and ') };
}
const inScope = (scope, lvl) => (u) => !scope || scope.ids.has(lvl === 'state' ? u.id : u.st);
const approx = (lens, lvl) => (lens.series?.official && lvl === 'district' ? ' (approximate: ACs grouped by district)' : '');

/** Swatch and label of a category code. */
function catChip(v, lens) {
  const c = lens.series.categories[v];
  return c ? `<i class="sw" style="background:${c.color}"></i>${esc(c.label)}` : '–';
}

const NA_SWATCH = 'rgba(128, 128, 128, .75)'; // the legend's no-data swatch (app.css .legend .cats .na i)

/**
 * How many of the units each category leads, as a stacked bar with counts; units without a value are counted
 * under the legend's no-data name (only when there are any, like every other count).
 */
function catCounts(pv, lens, label) {
  const cats = lens.series.categories;
  const n = cats.map(() => 0);
  let na = 0;
  for (const x of pv) {
    if (Number.isFinite(x) && n[x] !== undefined) n[x]++;
    else na++;
  }
  const tot = n.reduce((a, b) => a + b, 0);
  if (!tot) return '';
  const order = cats.map((c, i) => i).filter((i) => n[i]).sort((a, b) => n[b] - n[a]);
  const naName = lens.naLabel || 'No data (NA)';
  const count = na ? `${tot.toLocaleString('en-IN')} of ${(tot + na).toLocaleString('en-IN')}` : tot.toLocaleString('en-IN');
  return `<div class="rank">Leading in ${count} ${esc(label)}</div>
    <div class="catbar">${order.map((i) => `<i style="flex:${n[i]};background:${cats[i].color}" title="${esc(cats[i].label)}: ${n[i]}"></i>`).join('')}${na ? `<i style="flex:${na};background:${NA_SWATCH}" title="${esc(naName)}: ${na}"></i>` : ''}</div>
    <div class="catkey">${order.map((i) => `<span>${catChip(i, lens)} <b>${n[i]}</b></span>`).join('')}${na ? `<span><i class="sw" style="background:${NA_SWATCH}"></i>${esc(naName)} <b>${na}</b></span>` : ''}</div>`;
}

/** The variable on the map for several places read as one: the value, how it was worked out, places left out, and how it is
 *  spread over what lies inside them. No rank: no other place is made up like this one. */
async function togetherBlock(st, lens) {
  const { sel } = st;
  const lbl = `<div class="lbl">${esc(lens.title)}${aud(lens.series, lens.year)}</div>`;
  const r = await combinedLens(lens, sel);
  const what = unit(sel).name;
  if (r.v == null) return `<div class="lensblock">${lbl}<div class="big">–</div><p class="rank cb-why">${esc(r.why ? `${r.why}.` : lens.mode === 'change' ? 'None of these places has data for both years.' : 'No data for these places.')}</p></div>`;
  const notes = [howOf(lens.series), gapText(r, sel.level)].filter(Boolean).map((t) => `<p class="rank cb-how">${esc(t)}.</p>`).join('');
  if (lens.categorical) {
    const lvl = sel.level === 'state' ? st.tab || 'ac' : sel.level === 'district' ? 'ac' : sel.level;
    const vals = await unitValues(lvl, lens, U());
    const xs = childrenOf(sel, lvl).filter(isPlace);
    const label = lvl === sel.level ? manyOf(lvl) : `${manyOf(lvl)} in the ${what}`;
    return `<div class="lensblock">${lbl}<div class="big catv">${catChip(r.v, lens)}</div>${notes}${vals ? catCounts(xs.map((x) => vals[x.id]), lens, label) : ''}</div>`;
  }
  let xs = []; let label = '';
  if (sel.level === 'ac') { // no smaller places: the hexagons, the smallest there are for the variable
    const res = [8, 7, 6].find((x) => resAvailable(lens, x));
    if (res && unit(sel).h8 < 60000) {
      const cs = await HX.cellSet(res, unit(sel).boxes, { filter: { field: 'a', ids: idsOf(sel) }, places: false });
      xs = await hexValues(cs, lens) || [];
      label = `H${res} hexagons in the ${what}`;
    }
  } else {
    const vals = await unitValues('ac', lens, U());
    if (vals) xs = childrenOf(sel, 'ac').map((x) => vals[x.id]);
    label = `Vidhan Sabha seats in the ${what}`;
  }
  xs = [...xs].filter(Number.isFinite);
  const ramp = rampFor(lens);
  const hist = histogram(xs, null, lens, ramp, scaleFromValues(xs, lens, ramp) || { breaks: [], colors: ramp });
  return `<div class="lensblock">${lbl}<div class="big">${fmtValue(r.v, lens)}<small>${esc(lens.unitLabel)}</small></div>${notes}${hist ? `<p class="rank cb-of">Distribution over ${xs.length.toLocaleString('en-IN')} ${esc(label)}</p>${hist}` : ''}</div>`;
}

async function lensBlock(st, lens) {
  if (lens.none) return '';
  if (isCombo(st.sel)) return togetherBlock(st, lens);
  const scope = scopeOf(lens);
  const one = ONE();
  const lbl = `<div class="lbl">${esc(lens.title)}${aud(lens.series, lens.year)}</div>`;
  if (scope && st.sel && !scope.ids.has(st.sel.level === 'state' ? st.sel.id : unit(st.sel).st)) {
    return `<div class="lensblock">${lbl}<div class="rank">Available for ${esc(scope.name)} only.</div></div>`;
  }
  // an election's leading party for a selected state: count its constituencies, like seats
  const lvl = st.sel ? (lens.categorical && st.sel.level === 'state' ? st.tab || 'ac' : st.sel.level) : st.level;
  const vals = await unitValues(lvl, lens, U());
  if (!vals) return '';
  const ramp = rampFor(lens);
  let peers; let v = null; let label;
  if (st.sel && lvl !== st.sel.level) {
    v = (await unitValues('state', lens, U()))?.[st.sel.id];
    peers = U()[lvl].filter((x) => x.st === st.sel.id);
    label = `${PLURAL[lvl]} in ${stateName(st.sel.id)}${approx(lens, lvl)}`;
  } else if (st.sel) {
    const u = unit(st.sel);
    v = vals[st.sel.id];
    peers = st.sel.level === 'state' ? U().state.filter(inScope(scope, 'state')) : U()[lvl].filter((x) => x.st === u.st);
    label = st.sel.level === 'state' ? (scope ? scope.name : PLURAL.state) : `${PLURAL[lvl]} in ${stateName(u.st)}${approx(lens, lvl)}`;
  } else {
    peers = U()[lvl].filter(inScope(scope, lvl));
    label = scope ? `${PLURAL[lvl]} in ${scope.name}${approx(lens, lvl)}` : `${PLURAL[lvl]} across ${SCOPE.name}`;
  }
  peers = peers.filter(isPlace);
  const pv = peers.map((p) => vals[p.id]);
  if (lens.categorical) {
    const big = st.sel ? `<div class="big catv">${catChip(v, lens)}</div>` : '';
    return `<div class="lensblock">${lbl}${big}${catCounts(pv, lens, label)}</div>`;
  }
  const sc = scaleFromValues(pv, lens, ramp) || { breaks: [], colors: ramp };
  let rank = '';
  if (st.sel && Number.isFinite(v) && isPlace(unit(st.sel))) {
    const r = pv.filter((x) => Number.isFinite(x) && x > v).length + 1;
    const n = pv.filter(Number.isFinite).length;
    const allN = U()[lvl].filter(isPlace).map((x) => vals[x.id]).filter(Number.isFinite);
    const rAll = allN.filter((x) => x > v).length + 1;
    // the rank in the whole environment only when that is more than the state (one state: the same clause twice)
    rank = `<div class="rank">${r.toLocaleString('en-IN')} of ${n.toLocaleString('en-IN')} ${esc(label)}${st.sel.level !== 'state' && !scope && !one ? ` · ${rAll.toLocaleString('en-IN')} of ${allN.length.toLocaleString('en-IN')} in ${SCOPE.name}` : ''}</div>`;
    if ((scope || one) && st.sel.level === 'state') rank = ''; // one state: nothing to rank against
  }
  const big = st.sel
    ? `<div class="big">${fmtValue(v, lens)}<small>${esc(lens.unitLabel)}</small></div>${rank}`
    : `<div class="rank">Distribution over ${pv.filter(Number.isFinite).length.toLocaleString('en-IN')} ${esc(label)}</div>`;
  return `<div class="lensblock">${lbl}${big}${histogram(pv, v, lens, ramp, sc)}</div>`;
}

/** What a categorical list is grouped by: " by party", " by alliance", or '' (yes / no and other categories). */
function byWhat(s) {
  if ((s.categories || []).some((c) => /^(yes|no)$/i.test(c.label))) return '';
  if (/alliance/i.test(s.label)) return ' by alliance';
  return s.menu?.[0] === 'Elections' ? ' by party' : '';
}

const ROWS = 10; // rows of a list before "Show all" (on the tabs)
async function listBlock(st, lens) {
  let level; let items; let head = '';
  const scope = lens.none ? null : scopeOf(lens);
  const one = ONE();   // one state: the landing lists the next level down, not a one-row list of states
  const cat = !lens.none && lens.categorical;   // categories are listed by category, not ranked
  if (!st.sel) {
    level = one && st.level === 'state' ? 'district' : st.level;
    items = U()[level].filter(inScope(scope, level)).filter(isPlace);
    head = cat ? `<h2 class="h2">${esc(cap(PLURAL[level]))}${byWhat(lens.series)}<small>${items.length.toLocaleString('en-IN')}</small></h2>`
      : `<h2 class="h2">${lens.none ? 'States & union territories' : `Ranking · ${esc(LEVEL(level).label)}`}<small>${lens.none ? '' : 'top and bottom'}</small></h2>`;
    if (lens.none && !one) { level = 'state'; items = U().state; }
  } else if (st.sel.level === 'state') {
    level = st.tab;
    items = childrenOf(st.sel, level).filter(isPlace);
    const n = (l) => childrenOf(st.sel, l).filter(isPlace).length;
    head = `<h2 class="h2">Inside ${isCombo(st.sel) ? 'the ' : ''}${esc(unit(st.sel).name)}</h2>
      <div class="tabs">${['ac', 'pc', 'district'].map((l) => `<button data-tab="${l}" class="${st.tab === l ? 'on' : ''}">${LEVEL(l).label}<small>${n(l)}</small></button>`).join('')}</div>
      <input class="filter" id="listFilter" placeholder="Filter by name or number" value="${esc(st.filter)}">`;
  } else {
    if (isCombo(st.sel) && st.sel.level === 'ac') return ''; // seats: nothing smaller that has a name
    level = 'ac';
    items = childrenOf(st.sel, 'ac');
    const u = unit(st.sel);
    const t = st.sel.level === 'ac' ? (u.pc >= 0 ? `Other ACs in ${esc(U().pc[u.pc].name)}` : '') : 'Vidhan Sabha constituencies';
    if (!t || !items.length) return '';
    head = `<h2 class="h2">${t}</h2>`;
  }
  const vals = lens.none ? null : await unitValues(level, lens, U());
  let rows = items.map((u) => ({ u, v: vals ? vals[u.id] : null }));
  if (st.filter) {
    const q = plain(st.filter), find = nameFinder(st.filter); // the same rules as the search box: "KR Pura" finds "K.R.Pura"
    rows = rows.filter((r) => find(plain(r.u.name)) || String(r.u.no ?? '') === q);
  }
  // categories: grouped in legend order (category code), then by name; values: ranked, highest first
  if (vals && lens.categorical) rows.sort((a, b) => (Number.isFinite(a.v) ? a.v : 99) - (Number.isFinite(b.v) ? b.v : 99) || a.u.name.localeCompare(b.u.name));
  else if (vals) rows.sort((a, b) => (Number.isFinite(b.v) ? b.v : -Infinity) - (Number.isFinite(a.v) ? a.v : -Infinity));
  else if (level === 'ac' || level === 'pc') rows.sort((a, b) => (a.u.no || 0) - (b.u.no || 0));
  else rows.sort((a, b) => a.u.name.localeCompare(b.u.name));
  const ramp = rampFor(lens);
  const sc = vals ? scaleFromValues(rows.map((r) => r.v), lens, ramp) : null;
  const max = vals ? Math.max(1e-12, ...rows.map((r) => Math.abs(r.v)).filter(Number.isFinite)) : 1;
  const row = ({ u, v }, i) => {
    const val = vals ? fmtValue(v, lens, { short: true }) : '';
    const bar = vals && Number.isFinite(v) ? `<span class="br"><i style="width:${lens.categorical ? 100 : Math.max(1.5, (Math.abs(v) / max) * 100)}%;background:${(sc && colourOf(v, sc)) || 'var(--ink-3)'}"></i></span>` : '';
    const no = u.no != null ? `<small>${u.no}</small>` : '';
    const sub = level !== 'state' && (!st.sel || stateOf(st.sel) < 0) && !one ? `<small>${esc(stateName(u.st))}</small>` : no;
    return `<button class="row" data-sel="${level}:${u.id}"><span class="rk">${vals && !cat ? i + 1 : ''}</span><span class="nm">${esc(u.name)}${sub}</span><span class="vl">${val}</span>${bar}</button>`;
  };
  CTX.rt.list = { level, rows, lens };
  let jumpSel = !st.sel ? `<select class="jump" id="stateJump" aria-label="Go to a state or union territory">
      <option value="">Go to a state or union territory</option>
      ${[...U().state].sort((x, y) => x.name.localeCompare(y.name)).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select>` : '';
  if (!st.sel && one) {
    // one state: jump to a unit of the level listed (only above the plain list; a ranking has its own rows)
    const a = /^[aeiou]/i.test(LEVEL(level).one) ? 'an' : 'a';
    const what = `Go to ${a} ${LEVEL(level).one.toLowerCase()}`;
    const opts = [...items].sort((x, y) => (x.no != null && y.no != null ? x.no - y.no : x.name.localeCompare(y.name)));
    jumpSel = lens.none ? `<select class="jump" id="unitJump" aria-label="${esc(what)}"><option value="">${esc(what)}</option>
      ${opts.map((u) => `<option value="${level}:${u.id}">${esc(u.name)}${u.no != null ? ` · ${u.no}` : ''}</option>`).join('')}</select>` : '';
  }
  if (!st.sel && vals && rows.length > 24 && !st.filter && level !== 'state' && !lens.categorical) {
    const top = rows.slice(0, 10);
    const bottomRows = rows.filter((r) => Number.isFinite(r.v));
    const bottom = bottomRows.slice(-10).reverse();
    return `${one ? '' : `<h2 class="h2">States & union territories<small>${U().state.length}</small></h2>${jumpSel}`}${head}<div class="split"><div><h3>Highest</h3><div class="rows">${top.map(row).join('')}</div></div>
      <div><h3>Lowest</h3><div class="rows">${bottom.map((r) => row(r, bottomRows.indexOf(r))).join('')}</div></div></div>
      <button class="textbtn" data-act="csv" style="margin-top:12px">Download full ranking (CSV)</button>`;
  }
  const lim = HOOK && !(st.limit > 50) ? ROWS : st.limit || 50; // 50: nobody has asked for all yet
  if (!st.sel && (level === 'state' || (one && lens.none))) {
    // landing page: a dropdown to jump to any state / UT (one state: any unit of the map's level), the full list folded underneath
    const title = level === 'state' ? 'States & union territories' : esc(cap(PLURAL[level]));
    return `<h2 class="h2">${title}<small>${(level === 'state' ? U().state.length : items.length).toLocaleString('en-IN')}</small></h2>${jumpSel}
      <details class="fold" id="stateFold"${CTX.rt.stateFoldOpen ? ' open' : ''}><summary>${vals && !cat ? `All ${rows.length}, ranked` : `All ${rows.length}`}</summary>
      <div class="rows">${rows.map(row).join('')}</div></details>`;
  }
  return `${head}<div class="rows">${rows.slice(0, lim).map(row).join('') || '<div class="note">No matches.</div>'}</div>
    ${rows.length > lim ? `<button class="more" data-act="more">Show all ${rows.length}</button>` : ''}
    ${vals && CTX.cfg.features.export_csv ? '<button class="textbtn" data-act="csv" style="margin-top:12px">Download as CSV</button>' : ''}`;
}

function googleLinks(lng, lat, z) {
  if (!CTX.cfg.features.google_links) return '';
  const gm = `https://www.google.com/maps/@${lat},${lng},${Math.round(z)}z/data=!3m1!1e3`;
  const ge = `https://earth.google.com/web/@${lat},${lng},300a,${Math.round(40000000 / 2 ** z)}d,35y,0h,0t,0r`;
  return `<a class="icon" href="${gm}" target="_blank" rel="noopener" title="Open in Google Maps (satellite)">${ICON.gmap}</a>
    <a class="icon" href="${ge}" target="_blank" rel="noopener" title="Open in Google Earth">${ICON.earth}</a>`;
}

/** False for ground without a listed district (units.json nod): it has values, but is not counted, listed or ranked as a district. */
const isPlace = (u) => !u.nod;

/** Under a district's name: its former names, and what to know about its line (units.json aka, approx, nod). */
function districtNote(u) {
  const t = [];
  if (u.nod) t.push(`No district of today's list is drawn here${u.aka ? ` (before: ${u.aka.join(', ')})` : ''}.`);
  else if (u.aka) t.push(`Also known as ${u.aka.join(', ')}.`);
  if (u.approx) t.push('Its boundary line is approximate.');
  return `${u.approx ? '<p class="note inf-w">Approximate outline</p>' : ''}${infoFold(t.map(esc), 'About this district', 'district')}`;
}

/** Under an Assembly seat's name: what to know about its outline, when that is an estimate (config.json seats). */
function seatNote(u) {
  const g = CTX.cfg.seats?.groups.find((x) => x.ac?.includes(u.id));
  return g ? `<p class="note inf-w">Estimated outline</p>${infoFold(esc(g.note), 'About this outline', 'seat')}` : '';
}

function hero(st) {
  if (!st.sel) {
    const pop = CTX.rt.indiaPop;
    return `<h1 class="title">${SCOPE.env ? envName(SCOPE.env) : 'India'}</h1>
      <p class="lede">${SCOPE.env ? '' : `${U().state.length} states and UTs · `}${U().district.filter(isPlace).length} districts · ${U().pc.length} Lok Sabha · ${U().ac.length.toLocaleString('en-IN')} Vidhan Sabha${pop ? ` · ${compact(pop)} people` : ''}</p>${envLinks(CTX.cfg.environments)}`;
  }
  const u = unit(st.sel);
  if (u.combo) return togetherHero(st, u);
  const L = LEVEL(st.sel.level);
  const links = [];
  if (st.sel.level !== 'state') links.push(`<button data-sel="state:${u.st}">${esc(stateName(u.st))}</button>`);
  if (st.sel.level === 'ac') {
    if (u.pc >= 0) links.push(`<span>PC</span><button data-sel="pc:${u.pc}">${esc(U().pc[u.pc].name)}</button>`);
    if (u.d >= 0) links.push(`<span>District</span><button data-sel="district:${u.d}">${esc(districtName(u))}</button>`);
  }
  const z = { state: 7, district: 9, pc: 9, ac: 11 }[st.sel.level];
  const f = CTX.cfg.features;
  return `<div class="kicker">${isPlace(u) ? esc(L.one) : 'No district'}${u.no != null ? ` · No. <b>${u.no}</b>` : ''}${u.area ? ` · ${Math.round(u.area).toLocaleString('en-IN')} km²` : ''}</div>
    <div class="cb-t"><h1 class="title${u.name.length > 22 ? ' small' : ''}">${esc(u.name)}</h1>${addButton(st)}</div>${addHint(st)}
    <div class="meta">${links.join('')}</div>${st.sel.level === 'district' ? districtNote(u) : st.sel.level === 'ac' ? seatNote(u) : ''}
    <div class="acts">
      <button class="icon" data-act="zoom" title="Zoom to">${ICON.zoom}</button>
      <button class="icon" data-act="copy" title="Copy link">${ICON.link}</button>
      ${f.export_geojson ? `<button class="icon" data-act="geojson" title="Download hexagons (GeoJSON)">${ICON.dl}</button>` : ''}
      ${googleLinks(u.lp[0], u.lp[1], z)}
      ${st.adding === 'place' || (SCOPE.env && st.sel.level === 'state') ? '' : compareButton()}
    </div>`;
}

// ---- several places read as one ---------------------------------------------------------------------------------
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
/** Beside a place's name: add more places of its level to it; while adding, "Done". A state on a team's page (it has one state):
 *  more states are on the page of all India. */
function addButton(st) {
  if (st.adding === 'place') return '<button type="button" class="cb-add on" data-act="adddone" title="Stop adding (Esc)">Done</button>';
  const away = SCOPE.env && st.sel.level === 'state';
  if (away && !SCOPE.env.state) return '';
  return `<button type="button" class="cb-add" data-act="${away ? 'addindia' : 'add'}" title="Add more ${manyOf(st.sel.level)} and read them together as one place${away ? ' (on the page of all India)' : ''}">${PLUS}Add</button>`;
}
/** While places are being added: what to do. */
function addHint(st) {
  if (st.adding !== 'place') return '';
  const m = manyOf(st.sel.level);
  const away = SCOPE.env?.state ? `<button type="button" class="textbtn" data-act="addindia">Add ${m} of other states</button>` : '';
  return `<div class="cb-hint" role="status">Click ${m} on the map, or search above.${away}</div>`;
}
const CHIPS = 8; // places listed before "Show all"
/** The added places, each with an x, and "Clear all". items: [[id, name, small text]] */
function chips(items, drop, all) {
  const open = CTX.rt.allChips || items.length <= CHIPS + 2;
  return `<ul class="cb-list" aria-label="Added places">${(open ? items : items.slice(0, CHIPS)).map(([id, name, sub]) => `<li class="cb-chip"><span>${esc(name)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><button type="button" data-act="${drop}" data-id="${esc(id)}" aria-label="Remove ${esc(name)}" title="Remove">${ICON.x}</button></li>`).join('')}
    ${items.length > CHIPS + 2 ? `<li><button type="button" class="cb-more" data-act="morechips" aria-expanded="${open}">${open ? 'Show fewer' : `Show all ${items.length}`}</button></li>` : ''}
    <li><button type="button" class="cb-clear" data-act="${all}">Clear all</button></li></ul>`;
}
function togetherHero(st, u) {
  const { level, ids } = st.sel;
  const states = level !== 'state' && !ONE() && u.st < 0; // of several states: each with its own
  const items = ids.map((id) => { const x = U()[level][id]; return [id, x.name, [x.no != null ? x.no : '', states ? stateName(x.st) : ''].filter(Boolean).join(' · ')]; });
  // a state with a page of its own, read here with places of other states: from the data of all India
  const team = SCOPE.env ? null : (CTX.cfg.environments || []).find((e) => e.state && ids.some((id) => routeFor(U()[level][id].key, [e])));
  const mixed = team && !routeFor(u.key, [team]) ? infoFold(`${esc(team.label)} is read here from the same all-India data as the other places. Its own page, with the team's data, opens when only places of ${esc(team.label)} are in the list.`, 'About these figures', 'mixed') : '';
  const view = placesView(st);
  return `<div class="kicker">${comparingIn(view) ? 'Compared place by place' : 'Read together as one place'} · ${Math.round(u.area).toLocaleString('en-IN')} km²</div>
    <div class="cb-t"><h1 class="title${u.name.length > 22 ? ' small' : ''}">${esc(u.name)}</h1>${addButton(st)}</div>${addHint(st)}
    ${chips(items, 'drop', 'clearall')}${mixed}
    <div class="acts">
      <button class="icon" data-act="zoom" title="Zoom to all of them">${ICON.zoom}</button>
      <button class="icon" data-act="copy" title="Copy link">${ICON.link}</button>
      ${CTX.cfg.features.export_geojson ? `<button class="icon" data-act="geojson" title="Download hexagons (GeoJSON)">${ICON.dl}</button>` : ''}
    </div>${compareSwitch(view)}`;
}

/** Several hexagons read as one: their figures worked out from the hexagons themselves (main.js hexesInfo). Compared one by one:
 *  their list and the switch only, the comparison follows under them (sec-cmphex). */
async function hexesBand(st) {
  const adding = st.adding === 'hex';
  const ids = st.hexes.length ? st.hexes : [st.hex];
  const each = comparingIn(st);
  const lst = each ? '' : listingsOf(st, ids);
  const info = await CTX.act.hexesInfo(ids);
  if (!info) return '';
  const items = await Promise.all(info.cells.map(async (c, i) => {
    const name = await hexName(c.h, c.s);
    return [c.h, name ? name.full : `Hexagon ${i + 1}`, name ? '' : c.a >= 0 ? U().ac[c.a].name : stateName(c.s)];
  }));
  const fig = ({ s, v, year }) => {
    const lens = lensOf({ ...st, var: s.id, mode: 'value', density: false, year });
    return `<button class="fig${st.var === s.id ? ' on' : ''}" data-var="${s.id}" title="${esc(howOf(s))}"><div class="fl">${escName(s.label)}${year ? ` · ${yearLabel(s, year)}` : ''}</div>
      <div class="fv">${lens.categorical ? (Number.isFinite(v) ? catChip(v, lens) : '–') : fmtValue(v, lens)}${s.format === 'pp' && Number.isFinite(v) ? '<small> pp</small>' : ''}</div>${s.density && Number.isFinite(v) ? `<div class="fd">${fmtValue(v / info.area, { ...lens, density: true, format: 'dec2' })} per km²</div>` : v === undefined ? '<div class="fd">Cannot be put together</div>' : ''}</button>`;
  };
  const g = info.group;
  const grp = g ? `<div class="kicker" style="margin-top:14px">${esc(g.name.replace(/ \([\d, *]+\)$/, ''))} · ${periodLabel(g.year)}</div>
    ${g.figs.every((f) => !Number.isFinite(f.v)) ? '<p class="note">No modelled votes in these hexagons for this election.</p>' : `<div class="figs" style="margin-top:8px">${g.figs.map(fig).join('')}</div>`}`
    : info.held ? `<p class="note">${esc(info.held)}</p>` : '';
  const one = info.n === 1;
  return `<section class="band"><button class="icon close" data-act="closehex" title="Close">${ICON.x}</button>
    <div class="kicker">${one ? '' : each ? 'Compared hexagon by hexagon · ' : 'Read together as one area · '}${info.area.toFixed(2)} km² · ${esc(info.states.map(stateName).join(', '))}</div>
    <div class="cb-t"><h2 class="title">${info.n} H${info.res} hexagon${one ? '' : 's'}</h2><button type="button" class="cb-add${adding ? ' on' : ''}" data-act="${adding ? 'adddone' : 'addhex'}">${adding ? 'Done' : `${PLUS}Add`}</button></div>
    ${adding ? `<div class="cb-hint" role="status">Click H${info.res} hexagons on the map.</div>` : ''}
    ${chips(items, 'drophex', 'closehex')}
    ${one ? '' : '<div class="acts"><button class="icon" data-act="copyhexes" title="Copy the hexagon IDs (H3 index)">' + ICON.link + '</button></div>'}${compareSwitch(st)}
    ${each ? '' : `${grp}${await lst}<div class="figs" style="margin-top:12px">${info.figs.map(fig).join('')}</div>`}</section>`;
}

/** The property listings of the hexagons of a card (ui/listcounts.js); the card does not wait long for them: when their files come later, the
 *  panel is drawn again. */
function listingsOf(st, ids) {
  let late = false;
  const got = CTX.act.listingsIn(ids).catch((e) => { console.error(e); return null; });
  const same = () => { const now = CTX.S.get(); return JSON.stringify([now.hex, now.hexes]) === JSON.stringify([st.hex, st.hexes]); };
  return Promise.race([got, new Promise((r) => { setTimeout(() => { late = true; r(null); }, 700); })]).then((v) => {
    if (late) got.then((x) => { if (x && same()) renderPanel(); });
    return listingsBlock(v, st.var);
  });
}

/** The hexagon's centre, or your position after Find me, in the status bar's format; click to copy. */
function coordLine(st, info) {
  if (!CTX.cfg.features.coordinates) return '';
  const here = h3IsHere(st);
  const [lng, lat] = here ? [st.here.lng, st.here.lat] : [info.lng, info.lat];
  return `<button class="coordline" data-act="copycoord" data-lat="${lat}" data-lng="${lng}" title="Copy latitude, longitude">
    ${esc(fmtCoord(lng, lat))}<small>${here ? 'your position' : 'centre'}</small></button>`;
}

/** The hexagon's name, or null; the card does not wait long for it: when its file comes later, the panel is drawn again. */
/** "Hexagons", or "Hexagons in …" with the shorter list: the states with names, or all but those without. */
function namedStates() {
  const have = new Set(nameSets().map((x) => x.unit.id));
  const list = (on) => esc(U().state.filter((s) => have.has(s.id) === on).map((s) => s.name).join(', '));
  const without = U().state.length - have.size;
  return have.size <= without ? `Hexagons in ${list(true)}` : `Hexagons${without ? ` (not in ${list(false)})` : ''}`;
}

/** A marked year (2013*) in two words; its whole note is behind the "i". */
const markShort = (mark, note) => `${mark} ${/estimate/i.test(note || '') ? 'own estimate' : 'see the notes'}`;

function hexName(h3id, state) {
  if (!namesOfState(state)) return null;
  let late = false;
  const name = nameOf(h3id, state);
  return Promise.race([name, new Promise((r) => { setTimeout(() => { late = true; r(null); }, 700); })]).then((n) => {
    if (late) name.then((x) => { if (x && CTX.S.get().hex === h3id) renderPanel(); });
    return n;
  });
}

async function hexBand(st) {
  if (st.hexes.length || st.adding === 'hex') return hexesBand(st);
  const lst = listingsOf(st, [st.hex]);
  const info = await CTX.act.hexInfo(st.hex);
  if (!info) return '';
  const name = await hexName(info.h, info.s);
  const links = [];
  if (info.a >= 0) links.push(`<span>AC</span><button data-sel="ac:${info.a}">${esc(U().ac[info.a].name)}</button>`);
  if (info.p >= 0) links.push(`<span>PC</span><button data-sel="pc:${info.p}">${esc(U().pc[info.p].name)}</button>`);
  if (info.d >= 0) links.push(`<span>District</span><button data-sel="district:${info.d}">${esc(U().district[info.d].name)}</button>`);
  const notes = new Map();
  const el = info.elect?.el || (info.group ? CTX.act.electionHere(info.s) : null);
  for (const f of [...(info.group?.figs || []), ...(info.elect?.figs || [])]) {
    if (el && f.s.id.endsWith('_booths')) notes.set(f.s.id, await hexBoothNote(el, f.s, f.v, info.a));
  }
  const fig = ({ s, v, year }, tag = '', plainName = false) => {
    const lens = lensOf({ ...st, var: s.id, mode: 'value', density: false, year });
    const note = notes.get(s.id);
    return `<button class="fig${st.var === s.id ? ' on' : ''}" data-var="${s.id}"><div class="fl">${escName(tag ? s.label.replace(' (polling stations)', '') : s.label)}${plainName ? '' : tag ? ` · ${esc(tag)}` : year ? ` · ${yearLabel(s, year)}` : ''}</div>
      <div class="fv">${lens.categorical ? (Number.isFinite(v) ? catChip(v, lens) : '–') : fmtValue(v, lens)}${s.format === 'pp' && Number.isFinite(v) ? '<small> pp</small>' : ''}</div>${note ? `<div class="fd">${esc(note)}</div>` : s.density && Number.isFinite(v) ? `<div class="fd">${fmtValue(v / info.area, { ...lens, density: true, format: 'dec2' })} per km²</div>` : ''}</button>`;
  };
  const figs = [...(info.elect?.figs || []).map((f) => fig(f, info.elect.el.label)), ...info.figs.map((f) => fig(f))].join('');
  // a marked election year (config mark_by_year, e.g. 2013*): the mark on the heading, its note under the figures
  const gm = info.group ? info.group.figs.map((f) => f.s).find((s) => markOf(s, info.group.year)) : null;
  const grp = info.group && info.group.figs.length
    ? `<div class="kicker" style="margin-top:14px">${esc(info.group.name.replace(/ \([\d, *]+\)$/, ''))} · ${periodLabel(info.group.year)}${gm ? esc(markOf(gm, info.group.year)) : ''}</div>
      ${info.group.figs.every((f) => !Number.isFinite(f.v)) ? '<p class="note">No modelled votes in this hexagon for this election.</p>' : `<div class="figs" style="margin-top:8px">${info.group.figs.map((f) => fig(f, '', true)).join('')}</div>`}${gm ? `<p class="note mark-note">${esc(markShort(markOf(gm, info.group.year), gm.mark_note))}</p>` : ''}` : '';
  // an all-India Lok Sabha layer coloured here by the official result of the hexagon's seat (data/seatfill.js)
  const seat = info.seat ? `<div class="kicker" style="margin-top:14px">${esc(stateName(info.s))} Lok Sabha · ${info.seat.el.year}</div>
      <p class="note">${escName(seatLine(info.seat))}.</p><div class="figs" style="margin-top:8px">${info.seat.figs.map((f) => fig(f)).join('')}</div>` : '';
  return `<section class="band"${namesOfState(info.s) ? ` data-hx="${info.h}"` : ''}><button class="icon close" data-act="closehex" title="Close">${ICON.x}</button>
    ${h3IsHere(st) ? `<div class="kicker"><b>You are here</b> · accurate to ${st.here.acc < 1000 ? `${Math.round(st.here.acc)} m` : `${(st.here.acc / 1000).toFixed(1)} km`}</div>` : ''}
    ${name ? `<h2 class="title hx-title">${esc(name.full)}</h2>` : ''}<div class="kicker">H${info.res} hexagon · ${info.area.toFixed(2)} km² · ${esc(stateName(info.s))}</div>
    ${name ? '' : `<h2 class="title">${info.a >= 0 ? `Hexagon in ${esc(U().ac[info.a].name)}` : 'Hexagon'}</h2>`}<div class="meta">${links.join('')}</div>
    ${coordLine(st, info)}
    ${infoFold([`Hexagon ID (H3 index)<b class="mono">${info.h}</b>`, gm ? esc(`${markOf(gm, info.group.year)} ${gm.mark_note || ''}`) : ''], 'Hexagon ID and notes', 'hex')}
    <div class="acts"><button class="icon" data-act="copyhex" title="Copy hexagon ID (H3 index)">${ICON.link}</button>${name ? '<button class="textbtn" data-act="copyname" title="Copy the name and the hexagon ID, as two columns">Copy name and ID</button>' : ''}${googleLinks(info.lng, info.lat, { 6: 11, 7: 13, 8: 15 }[info.res])}</div>
    <button type="button" class="cb-add cb-hex" data-act="addhex" title="Add more hexagons of this size and read them together as one area">${PLUS}Add hexagons</button>
    ${grp}${seat}${await lst}<div class="figs" style="margin-top:12px">${figs}</div></section>`;
}

/**
 * What About says about elections. India: as written. A team environment: only that the official ECI results are
 * official, for what has them: every level when its election series carry official unit values (official: true, as
 * India Hex's do), else the constituency results (config "results").
 */
function aboutElections() {
  if (!SCOPE.env) {
    return `<p class="note">Elections: hexagon values are modelled from booth results spread over where voters live; grey hexagons have no data (incomplete booth data). Approximate placement for some booths: booths without a usable location are placed at the middle of their neighbouring booths. Values for constituencies, districts and states are the official ECI results, not hexagon aggregates; a district combines the ACs that lie mostly inside it, so district values are approximate.</p>`;
  }
  const allLevels = CTX.cfg.variables.some((v) => v.official && !v.results);
  const txt = allLevels ? 'Constituency, district and state figures for votes, shares, leads and turnout are the official ECI results.'
    : CTX.cfg.results ? 'Vidhan Sabha and Lok Sabha constituency results are the official ECI results.' : '';
  return txt ? `<p class="note">Elections: ${txt}</p>` : '';
}

function about() {
  const s = CTX.cfg.site;
  return `<div class="kicker">About</div><h1 class="title small">${esc(s.title)}</h1>
    <p class="lede">${esc(s.tagline || '')}</p>
    <ol class="steps">
      <li>Choose a boundary level and click a place, or search.</li>
      <li>Turn on H6, H7 or H8 hexagons. Auto picks one from the zoom.</li>
      <li>Map shows any of ${CTX.cfg.variables.length} variables: pick one with the "Map shows" button or press /. Years, change and per km² are beside it. "+ Second variable" shows two at once: as two maps, or one as the height of the hexagons.</li>
      <li>Click a hexagon for its values. Add places with + Add, then read them together or compare them. Export PNG, CSV or GeoJSON.</li>
      ${nameSets().length ? `<li>${namedStates()} have names (H8-173-Jayanagar: size, Vidhan Sabha seat, place). Search one with its state on the map, or show them on the map: the map style button at the bottom left, then Hexagon names.</li>` : ''}
    </ol>
    <p class="note">Sources: ${esc(s.data_credit || '')}. A hexagon belongs to the unit that contains its centre. Unit values are aggregated from H8 cells.</p>
    ${aboutElections()}
    ${CTX.areas ? `<p class="note">${esc(CTX.areas.about())}</p>` : ''}
    ${CTX.cfg.booths ? '<p class="note">Booths: from zoom 10, every polling booth with coordinates is a pin, and each polling location has a catchment: the area where the people it serves live. Booth results are EVM votes from Form 20 (no postal ballots). Booth counts are counted where the pins lie; an AC without complete booth data has no count.</p>' : ''}
    <p class="note">${(s.links || []).map((l) => `<a href="${esc(l.url)}">${esc(l.label)}</a> · `).join('')}${s.author ? `${esc(s.author)} · ` : ''}${s.github ? `<a href="${esc(s.github)}" target="_blank" rel="noopener">Source code</a> · ` : ''}Data version ${esc(CTX.cfg.version)}</p>
    <button class="textbtn" data-act="back" style="margin-top:16px">Back</button>`;
}

let lastPlace = null;

// ---- the tabs (with the topics only) -------------------------------------------------------------------------
const TABS = 'indiahex.pltab';
/** The tab the reader chose, kept for the visit: one for places, one for what was clicked on the map (hexagon, booth). */
const chosen = { place: null, spot: null };
try { Object.assign(chosen, JSON.parse(sessionStorage.getItem(TABS) || '{}')); } catch { /* storage off */ }
const areaOf = (st) => CTX.areas?.areaShown(st) || ''; // the chosen area, with Areas on the map (areas.js)
const spotOf = (st) => (st.booth || st.hex || areaOf(st) ? 'spot' : 'place');
let lastKind = null;
/** A first click on a hexagon or a booth shows its own tab; from one to the next the chosen tab stays. */
function followSpot(st) {
  const kind = st.booth ? 'booth' : st.hex ? 'hex' : areaOf(st) ? 'area' : '';
  if (kind && lastKind !== null && kind !== lastKind) chosen.spot = null;
  lastKind = kind;
}

/** The card of an area ends with its source: behind the "i" as well; what says how far its result can be trusted stays. */
const tuckSource = (html) => html.replace(/<p class="note">((?:(?!<\/p>).)*)<\/p>(\s*<\/section>)$/s, (_, t, end) => infoFold(t, 'Source and method', 'area') + end);

function tabsOf(st, lens) {
  const lvl = st.sel?.level;
  const seats = { state: 'States', district: 'Districts' }[st.level] || 'Seats';
  const list = lvl === 'state' ? 'Inside' : lvl === 'ac' ? 'Nearby' : lvl ? 'Seats' : lens.none && !ONE() ? 'States' : lens.none || lens.categorical ? seats : 'Ranking';
  const several = isCombo(st.sel);
  const over = several ? 'Places' : { state: 'State', district: 'District', pc: 'Seat', ac: 'Seat' }[lvl] || SCOPE.name;
  const spot = spotOf(st) === 'spot';
  return [...(spot ? [['spot', st.booth ? 'Booth' : st.hexes.length ? 'Hexagons' : st.hex ? 'Hexagon' : 'Area']] : []), ['over', spot ? over : 'Overview'], ['topics', 'Topics'], ...(several && lvl === 'ac' ? [] : [['list', list]])];
}
/** The tab on show: the reader's, else what was clicked, else the topics for India or a state and the figures for a seat. */
function tabNow(st) {
  const spot = spotOf(st);
  const several = isCombo(st.sel); // several places: their figures first, also for states; several seats have no list
  return (several && st.sel.level === 'ac' && chosen[spot] === 'list' ? null : chosen[spot]) || (spot === 'spot' ? 'spot' : st.var2 ? 'over' : !st.sel || (st.sel.level === 'state' && !several) ? 'topics' : 'over');
}
function setTab(id) {
  chosen[spotOf(CTX.S.get())] = id;
  try { sessionStorage.setItem(TABS, JSON.stringify(chosen)); } catch { /* storage off */ }
  drawTabs();
  document.getElementById('panel').scrollTop = 0;
}
/** For Compare (ui/compare.js): the tab with the figures of the places or hexagons on show, or the tab `id`; gives the one open before. */
export function figuresTab(id = null) {
  const st = CTX.S.get();
  const was = tabNow(st);
  const to = id || (spotOf(st) === 'spot' && st.hexes.length > 1 ? 'spot' : 'over');
  if (HOOK && to !== was) setTab(to);
  return was;
}
function drawTabs() {
  const box = document.getElementById('sec-tabs');
  if (!box) return;
  const st = CTX.S.get();
  const now = tabNow(st);
  const html = tabsOf(st, lensOf(st)).map(([id, l]) => `<button type="button" role="tab" id="plTab-${id}" data-pltab="${id}" class="${id === now ? 'on' : ''}" aria-selected="${id === now}" aria-controls="plPage-${id}" tabindex="${id === now ? 0 : -1}">${esc(l)}</button>`).join('');
  if (box.innerHTML !== html) {
    const at = box.contains(document.activeElement) ? document.activeElement.dataset.pltab : '';
    box.innerHTML = html;
    if (at) box.querySelector(`[data-pltab="${at}"]`)?.focus();
  }
  for (const x of document.querySelectorAll('#panel > .pl-page')) x.hidden = x.dataset.pg !== now;
  // two variables: how they go together stands on the tab of a clicked hexagon, booth or area too, above its figures, not only on the tab of the place
  const rel = document.getElementById('sec-relation');
  const at = document.getElementById(now === 'spot' ? 'sec-band' : 'sec-compare');
  if (rel && at && rel.nextElementSibling !== at) at.before(rel);
}
const page = (id, html) => (HOOK ? `<div class="pl-page" id="plPage-${id}" data-pg="${id}" role="tabpanel" aria-labelledby="plTab-${id}">${html}</div>` : html);

const isElectionLens = (lens) => !lens.none && lens.series?.menu?.[0] === 'Elections';

/**
 * Key figures shown upfront, plus the variable on the map: the config's panel_upfront / panel_upfront_elections (an
 * environment's own, top level), else ui.panel_upfront / ui.panel_upfront_elections (india_hex.yaml), else defaults.
 */
function upfrontIds(lens, st) {
  const { cfg } = CTX;
  const list = (k) => cfg[k] || cfg.ui?.[k];
  const ids = isElectionLens(lens) ? list('panel_upfront_elections') || ['population'] : list('panel_upfront') || ['population', 'ntl_mean'];
  return new Set([...ids, ...(st.var !== 'none' ? [st.var] : [])]);
}

/** "Show more" stays as the viewer last left it (this device only). */
function moreOpen() {
  try { return localStorage.getItem('indiahex.more') === '1'; } catch { return false; }
}

/**
 * Progressive render: the hero appears at once; every section fills in as its own data arrives
 * (it keeps its previous content meanwhile, so changing variables doesn't flicker).
 */
export async function renderPanel() {
  const t = ++tok;
  const st = CTX.S.get();
  const lens = lensOf(st);
  crumbs(st);
  const panel = document.getElementById('panel');
  if (st.panel === 'about') { panel.innerHTML = about(); lastPlace = null; return; }
  const place = JSON.stringify([st.sel, st.hex, st.booth, st.hexes, areaOf(st)]);
  if (place !== lastPlace || !document.getElementById('sec-figs') || (HOOK && !document.getElementById('sec-topics'))) {
    lastPlace = place;
    followSpot(st);
    const spot = HOOK && spotOf(st) === 'spot'; // clicked on the map: the place's name goes with its figures
    const band = '<div id="sec-band"></div><div id="sec-cmphex"></div>';
    const name = `<div id="sec-hero">${hero(st)}</div>`;
    const tabs = HOOK ? '<div class="pl-tabs" id="sec-tabs" role="tablist" aria-label="Parts of this panel"></div>' : '';
    panel.innerHTML = `${spot ? tabs + page('spot', band) : band + name + tabs}${page('over', `${spot ? name : ''}<div id="sec-relation"></div><div id="sec-compare"></div><div id="sec-one"><div id="sec-results"></div><div id="sec-block"></div>
      <h2 class="h2">Key figures</h2><div class="figs" id="sec-figs" style="min-height:${figsH}px">${PH_FIGS}</div>
      <details class="more" id="sec-more"${moreOpen() ? ' open' : ''} hidden><summary><span class="more-l">Show more</span><small id="sec-more-what"></small></summary>
        <div class="figs" id="sec-more-figs"></div><div id="sec-lc"></div></details></div>`)}
      ${HOOK ? page('topics', '<p class="note cmp-note" id="sec-topics-note" hidden>These figures read all the places together.</p><div id="sec-topics"></div>') : ''}${page('list', '<div id="sec-list"></div>')}`;
    document.getElementById('sec-more').addEventListener('toggle', (e) => { try { localStorage.setItem('indiahex.more', e.target.open ? '1' : '0'); } catch { /* private mode */ } });
    panel.scrollTop = 0;
  } else {
    const h = document.getElementById('sec-hero');
    keepFocus(h, () => { h.innerHTML = hero(st); });
  }
  drawTabs();
  // several places one by one: their comparison stands in place of the figures of all together, which wait unseen
  const view = placesView(st);
  const each = comparingIn(view);
  document.getElementById('sec-one').hidden = each;
  if (HOOK) document.getElementById('sec-topics-note').hidden = !each;
  drawCompare(document.getElementById('sec-compare'), view, lens).catch((e) => console.error(e));
  drawCompare(document.getElementById('sec-cmphex'), st.hexes.length ? st : { ...st, sel: null }, lens).catch((e) => console.error(e));
  const area = st.sel ? unit(st.sel).area : null;
  const fill = (id, promise, wrap = (x) => x) => promise.then((html) => {
    if (t !== tok) return;
    const el = document.getElementById(id);
    if (!el) return;
    const focused = document.activeElement?.id === 'listFilter';
    keepFocus(el, () => { el.innerHTML = wrap(html); });
    if (id === 'sec-figs') { el.style.minHeight = ''; figsH = el.offsetHeight || figsH; }
    if (focused) { const f = document.getElementById('listFilter'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  }).catch((e) => console.error(e));
  fill('sec-band', st.booth ? boothBand(st) : st.hex ? hexBand(st) : areaOf(st) ? CTX.areas.card(st).then(tuckSource) : Promise.resolve(''));
  fill('sec-relation', relationBlock(st, lens)); // a second variable on the map: how the two go together
  fill('sec-results', resultsBlock(st, lens)); // AC/PC election results card
  fill('sec-block', lensBlock(st, lens));
  // the election's own figures: booth counts where there are booths (India), else the official results' electors, votes, turnout
  const figsP = Promise.all([CTX.cfg.booths && (!isCombo(st.sel) || stateOf(st.sel) >= 0) ? electionFigs(st.sel) : resultFigs(st.sel, lens), figures(st.sel, lens)]);
  // strict relevance: upfront only what matters for this view; everything else behind "Show more"
  const up = upfrontIds(lens, st);
  const elect = isElectionLens(lens);
  fill('sec-figs', figsP.then(([ef, figs]) => {
    if (!st.sel) {
      const pop = figs.find((f) => f.s.id === 'population');
      CTX.rt.indiaPop = pop ? pop.v : null;
      const h = document.getElementById('sec-hero');
      if (h && t === tok) h.innerHTML = hero(st);
    }
    return [...(elect ? ef : []), ...figs.filter((f) => up.has(f.s.id))].map((f) => figHTML(f, st, area)).join('') + figNotes(elect ? ef : [], 'figs');
  }));
  fill('sec-more-figs', figsP.then(([ef, figs]) => {
    const rest = [...(elect ? [] : ef), ...figs.filter((f) => !up.has(f.s.id))];
    if (t === tok) {
      const more = document.getElementById('sec-more');
      const what = document.getElementById('sec-more-what');
      if (more) more.hidden = !rest.length && !LC.some(([id]) => seriesById(id));
      if (what) what.textContent = [...new Set([...rest.map((f) => (f.res ? f.label : f.tag ? f.tag : f.s.label)), 'land cover'])].slice(0, 3).join(' · ');
    }
    return rest.map((f) => figHTML(f, st, area)).join('') + figNotes(elect ? [] : ef, 'figs-more');
  }));
  fill('sec-lc', landCover(st.sel));
  if (HOOK) fill('sec-topics', HOOK.topics(st, lens));
  fill('sec-list', listBlock(st, lens));
}
