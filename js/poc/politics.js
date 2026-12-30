// Politics panel (right column). Two pages, like an app:
//   the start page  the elections of the place in view (when there is one), Lok Sabha of all India, the states
//   an election     header: ‹ back to the start page, the house (Lok Sabha | Vidhan Sabha), ‹ year › with the list of
//                   years under it, and the place; below it small tabs, one screen each where that is possible:
//     Result        seat: winner, margin, votes by party, candidates · state, district, Lok Sabha seat in a Vidhan Sabha
//                   election: leading party, seats bar, table by party · hexagon: its own lead, shares, split of seats
//     Hexagons      how many of the place's hexagons each party or alliance leads (hexled.js)
//     Seats         closest contests, by-polls and seats here (a hexagon: the seat it lies in)
//     More          all elections here, by-poll, alliances
//     all India     Hexagons | Maps (the layers of the year) | States
//     several places compared (data/places.js): Result has one row per place (seatbyseat.js); the other tabs show them together
// The chosen tab stays when the place or the election changes; a place without it shows its first one.
// The switch in the header works the map bar's own functions (bar.js setElection), so the map, the bar's cards, the legend
// and the address change with it. No election chosen (the start page) is the bar's election being null.
// Also: the seats a party did not contest in both elections of a swing (grey on the map).
import { units, unit, isCombo, manyOf } from '../data/units.js';
import { resultsOf, resultRows, sumUp } from '../data/combine.js';
import { findCell, values as hexRaw } from '../data/hexstore.js';
import { several, comparing } from '../data/places.js';
import { nameOf } from '../data/hexnames.js';
import { seriesById, markOf, lensOf } from '../lens.js';
import { esc, escName, compact } from '../scales.js';
import { nationPart } from '../data/nation.js';
import { readHash } from '../store.js';
import { load } from '../ui/results.js';
import { infoFold } from '../ui/info.js';
import { renderPanel } from '../ui/panel.js';
import { model, many, heldIn, homeState, partiesIn, shareOf, readLens, HOUSE_NAME } from './model.js';
import { barPref, resetPref, render as renderBar } from './bar.js';
import * as HL from './hexled.js';
import { initSeatBySeat, seatBySeat, hexesName, togetherLine } from './seatbyseat.js';

let CTX = null;
let box = null;
let part = null;  // its three parts: header, tabs, the page under them
let tok = 0;
let lastKey = null;
export const GREY = '#999999';
const contest = new Map(); // "<key>|<party>" -> {ac: Set, pc: Set}: seats the party did not contest in both elections

const U = () => units();
/** The units of a level the election on the bar is about: in India, those of the state in view. */
const mine = (level) => (many() ? U()[level].filter((x) => homeState(level, x) === model().state?.id) : U()[level]);
export const n = (x) => (x == null ? '–' : Math.round(x).toLocaleString('en-IN'));
export const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x.toFixed(d)}%`);
export const marginPP = (u) => (u.m != null && u.tv ? (100 * u.m) / u.tv : u.mp);
const fileLevel = (e) => (e.house === 'ge' ? 'pc' : 'ac');
const colourOf = (f, p) => f?.colours?.[p] || GREY;
export const pname = (p) => (p === 'IND' ? 'Independent' : p);
export const tag = (f, p) => `<span class="pr-party"><i class="sw" style="background:${colourOf(f, p)}"></i>${esc(pname(p))}</span>`;
const fileOf = (e, level) => (e?.el?.files?.[level] ? load(e.el, level) : Promise.resolve(null));
const fmtDate = (d) => { const t = new Date(`${d}T00:00:00`); return Number.isFinite(t.getTime()) ? t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : esc(d); };

export function initPolitics(ctx) {
  CTX = ctx;
  const aside = document.getElementById('pocRight');
  aside.insertAdjacentHTML('beforeend', '<div class="pr-body" id="pocPolitics"><div id="prHead"></div><div id="prTabs"></div><div class="pr-main" id="prMain"></div></div>');
  box = aside.querySelector('#pocPolitics');
  part = { head: box.querySelector('#prHead'), tabs: box.querySelector('#prTabs'), main: box.querySelector('#prMain') };
  aside.addEventListener('click', onClick);
  box.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', (ev) => { if (yearsOpen() && !ev.target.closest?.('.pr-when')) closeYears(); }, true);
  box.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!d.dataset?.fold) return;
    keepFold(d.dataset.fold, d.open);
    d.firstElementChild.setAttribute('aria-expanded', String(d.open));
  }, true);
  HL.initHexled(ctx, box, { open: foldOpen, keep: keepFold });
  initSeatBySeat(ctx, box);
  ctx.S.on(['sel', 'hex', 'var'], (st, was) => {
    // what the map showed before an election was put on it: "back" brings it back
    if (onElection(st) && !onElection(was)) before = { var: was.var, year: was.year, mode: was.mode, from: was.from, density: was.density };
    // the start page gives way to the result of a place that is chosen
    const place = (st.sel && st.sel !== was.sel) || (st.hex && st.hex !== was.hex);
    if (place && !barPref().e && model().list.length) { reopen(); renderBar(); }
  });
  ctx.S.on(['sel', 'hex', 'hexes', 'each', 'var', 'year', 'mode', 'from', 'booth'], () => render());
  window.addEventListener('popstate', onPop);
  ctx.poc.onElection = () => render();
  ctx.poc.prepareSwing = prepareSwing;
  ctx.poc.swingReady = (e, p) => p === 'Others' || contest.has(`${e.key}|${p}`);
  ctx.poc.naAcs = (lens) => uncontested(lens)?.ac || null;
  ctx.poc.naUnit = (lens, level, u) => !!uncontested(lens)?.[level]?.has(u.id);
  ctx.poc.naText = (lens) => (uncontested(lens)?.ac.size ? 'No data, or not contested in both' : '');
  ctx.poc.renderPolitics = () => render();
  render();
}

// ---- swing: seats a party did not contest in both elections ------------------------------------------
function uncontested(lens) {
  const r = readLens(lens);
  if (!r || r.view !== 'swing' || r.party === 'Others') return null;
  return contest.get(`${r.e.key}|${r.party}`) || null;
}

async function prepareSwing(e, party) {
  if (!e?.key || !e.prev?.key || party === 'Others' || contest.has(`${e.key}|${party}`)) return;
  const level = fileLevel(e);
  const [f1, f0] = await Promise.all([fileOf(e, level), fileOf(e.prev, level)]);
  if (!f1 || !f0) return; // a file did not arrive: that says nothing about who contested
  const ran = (f, id) => (f?.u?.[String(id)]?.p || []).some(([p, v]) => p === party && v > 0);
  const out = { ac: new Set(), pc: new Set() };
  for (const x of mine(level)) if (!ran(f1, x.id) || !ran(f0, x.id)) out[level].add(x.id);
  if (level === 'pc') for (const a of mine('ac')) if (out.pc.has(a.pc)) out.ac.add(a.id);
  contest.set(`${e.key}|${party}`, out);
}

// ---- by-polls ---------------------------------------------------------------------------------------
let byKey = null; // {ac: Map(key -> unit), pc: ...} for the units in use (India's or a team environment's)
let byKeyOf = null;
function unitOfBypoll(b) {
  const all = U();
  if (byKeyOf !== all) { byKeyOf = all; byKey = { ac: new Map((all?.ac || []).map((u) => [u.key, u])), pc: new Map((all?.pc || []).map((u) => [u.key, u])) }; }
  return byKey[b.level]?.get(b.unit) || null;
}
/** The by-elections shown: a team environment's all; India's those of the state in view (none with no state in view). */
function bypolls() {
  const all = Array.isArray(CTX.cfg.bypolls) ? CTX.cfg.bypolls : [];
  if (!many()) return all;
  const st = model()?.state?.id;
  if (st == null) return [];
  return all.filter((b) => { const u = unitOfBypoll(b); return !!u && homeState(b.level, u) === st; });
}

function bypollRow(b, f) {
  const held = b.prev && b.winner === b.prev;
  const ps = [...(b.parties || [])].sort((x, y) => (y.share ?? 0) - (x.share ?? 0)).slice(0, 3);
  const s = b.hex_series && seriesById(b.hex_series);
  return `<div class="pr-by"><div class="pr-by-h"><span class="pr-ring" aria-hidden="true"></span>By-poll · ${fmtDate(b.date)}</div>
    <div class="pr-by-w">${tag(f, b.winner)} won${b.prev ? ` · ${held ? 'held' : `gain from ${tag(f, b.prev)}`}` : ''}</div>
    ${ps.length ? `<div class="pr-bars">${ps.map((p) => bar(tag(f, p.party), (p.share ?? 0) * (p.share <= 1 ? 100 : 1), colourOf(f, p.party), p.votes)).join('')}</div>` : ''}
    ${b.turnout != null ? `<div class="pr-kv">Turnout <b>${pct(b.turnout <= 1 ? b.turnout * 100 : b.turnout)}</b></div>` : ''}
    ${s ? `<button class="pr-link" data-pbym="${esc(b.hex_series)}" data-y="${esc(String(b.date).slice(0, 4))}">Show it on the map</button>` : ''}</div>`;
}

// ---- rendering ----------------------------------------------------------------------------------------
export const pts = (x) => `${x.toFixed(1)} pts`;
const cnt = (v) => (v >= 1e5 ? compact(v) : n(v));
const track = (share, colour) => `<span class="pr-t" aria-hidden="true"><i style="width:${Math.max(0.5, Math.min(100, share || 0)).toFixed(1)}%;background:${colour}"></i></span>`;
function bar(label, share, colour, votes = null) {
  return `<div class="pr-bar"><span class="pr-l">${label}</span>${track(share, colour)}<span class="pr-v">${pct(share)}</span><span class="pr-n">${votes != null ? n(votes) : ''}</span></div>`;
}
/** A party in a table: its code (Independents as IND), the full name on hover. */
const tagT = (f, p) => `<span class="pr-party${p.length > 7 ? ' pr-long' : ''}" title="${esc(f?.names?.[p] || pname(p))}"><i class="sw" style="background:${colourOf(f, p)}"></i>${esc(p)}</span>`;

/** A change: ▲ 4.2 (gain, green), ▼ 1.8 (loss, red), "new" for a party that did not stand last time, – without data. */
export function chg(x, k = 1) {
  if (x === 'new') return '<span class="pr-sw pr-new">new</span>';
  if (x == null || !Number.isFinite(x)) return '<span class="pr-sw">–</span>';
  const r = Math.round(x * 10 ** k) / 10 ** k;
  if (!r) return `<span class="pr-sw">${(0).toFixed(k)}</span>`;
  return `<span class="pr-sw ${r > 0 ? 'up' : 'down'}">${r > 0 ? '▲' : '▼'} ${Math.abs(r).toFixed(k)}</span>`;
}
export const swingHead = (p0) => `Swing vs ${esc(p0.short)}`;

/** A table with labelled columns: party first, numbers right-aligned. */
function table(cls, heads, rows) {
  return `<div class="pr-table ${cls}" role="table"><div class="pr-tr pr-th" role="row">${heads.map((h) => `<span role="columnheader">${h}</span>`).join('')}</div>${rows.join('')}</div>`;
}
const tr = (cells, cls = '') => `<div class="pr-tr${cls}" role="row">${cells.map((c, i) => `<span class="${i ? 'pr-tn' : 'pr-tp'}" role="cell">${c}</span>`).join('')}</div>`;

// sections fold from their header; the reader's choice is kept for the visit
const FOLD = 'indiahex.pocfold';
let folds = null;
export function foldOpen(id, dflt) {
  if (!folds) { try { folds = JSON.parse(sessionStorage.getItem(FOLD) || '{}') || {}; } catch { folds = {}; } }
  return id in folds ? !!folds[id] : dflt;
}
function keepFold(id, open) {
  if (foldOpen(id, open) === open && id in folds) return;
  folds[id] = open;
  try { sessionStorage.setItem(FOLD, JSON.stringify(folds)); } catch { /* storage off */ }
}
/** A long list: its first rows, then "Show all 24 ..." (kept for the visit). */
function listed(id, rows, k, what) {
  if (rows.length <= k + 2) return rows.join('');
  const all = foldOpen(`all-${id}`, false);
  return `${(all ? rows : rows.slice(0, k)).join('')}<button class="pr-all" data-pall="${id}" aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${n(rows.length)} ${what}`}</button>`;
}
const CHEV = '<svg class="pr-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function section(id, title, body, open = true, note = '') {
  if (!body) return '';
  const on = foldOpen(id, open);
  return `<details class="pr-card pr-fold" data-fold="${id}"${on ? ' open' : ''}><summary class="pr-h pr-fh" aria-expanded="${on}"><span>${title}</span>${note ? `<small>${note}</small>` : ''}${CHEV}</summary><div class="pr-fb">${body}</div></details>`;
}
const fact = ([k, v, s = '']) => `<div class="pr-fact"><span>${k}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`;
const facts = (xs) => (xs.length ? `<div class="pr-facts">${xs.map(fact).join('')}</div>` : '');
const stack = (f, won, maj = 0, total = 0) => `<div class="pr-stackw"><div class="pr-stack">${won.map(([p, k]) => `<i style="flex:${k};background:${colourOf(f, p)}" title="${esc(pname(p))}: ${k}"></i>`).join('')}</div>${maj && total ? `<i class="pr-maj" style="left:${((100 * maj) / total).toFixed(2)}%" title="Majority: ${maj}"></i>` : ''}</div>`;

/** Seats won (or segments led) by party over a set of units, with votes summed; null without a file. whole: the whole state,
 *  with the seats that have no area on the map (Sikkim's Sangha; the file's `off`). */
async function tally(e, level, ids, whole = false) {
  const f = await fileOf(e, level);
  return f && count(f, [...ids.map((id) => f.u?.[String(id)]), ...(whole ? Object.values(f.off || {}) : [])]);
}
export function count(f, us) {
  const seats = new Map(); const votes = new Map();
  let tv = 0; let e0 = 0; let vp = 0; let got = 0;
  for (const u of us) {
    if (!u || !u.w || !u.tv) continue;
    got++;
    seats.set(u.w, (seats.get(u.w) || 0) + 1);
    tv += u.tv; e0 += u.e || 0; vp += u.vp || 0;
    for (const [p, v] of u.p || []) if (v != null) votes.set(p, (votes.get(p) || 0) + v);
  }
  return { f, seats, votes, tv, turnout: e0 ? (100 * vp) / e0 : null, got };
}

/** The previous election of the same house on the same seat map, for changes. */
export const prevOf = (e) => (e.prev && e.prev.el?.seat_map === e.el?.seat_map ? e.prev : null);

/** Parties with votes last time (1% or more) and none this time: one quiet line, never a 0.0% row. */
function absentLine(t, t0, e) {
  if (!t0 || !t0.tv || !t.votes.size) return '';
  const gone = [...t0.votes].filter(([p, v]) => p !== 'Others' && p !== 'IND' && (100 * v) / t0.tv >= 1 && !(t.votes.get(p) > 0)).map(([p]) => pname(p));
  return gone.length ? `<p class="pr-absent">Did not contest: ${gone.map(esc).join(', ')} (contested ${esc(e.prev.label)})</p>` : '';
}

// ---- state, district, a Lok Sabha seat in an Assembly election: seats and votes by party ----------------------
async function aggregate(e, level, ids, whole = false) {
  const p0 = prevOf(e);
  const [t, t0] = await Promise.all([tally(e, level, ids, whole), p0 ? tally(p0, level, ids, whole) : null]);
  return standing(e, p0, t, t0);
}
/** The parties of a count in order, with what the tables need. */
export function standing(e, p0, t, t0) {
  if (!t || !t.got) return null;
  const hasV = t.votes.size > 0 && t.tv > 0;
  const vsh = (x, p) => (x && x.tv ? (100 * (x.votes.get(p) || 0)) / x.tv : null);
  const names = new Set([...t.seats.keys(), ...(hasV ? [...t.votes].filter(([, v]) => v > 0).map(([p]) => p) : [])]);
  const main = [...names].filter((p) => p !== 'Others' && ((t.seats.get(p) || 0) > 0 || (hasV && vsh(t, p) >= 1)));
  main.sort((a, b) => (t.seats.get(b) || 0) - (t.seats.get(a) || 0) || (t.votes.get(b) || 0) - (t.votes.get(a) || 0));
  const rest = [...names].filter((p) => !main.includes(p));
  return { e, p0, t, t0, hasV, vsh, main, rest };
}
export const wonBy = (A) => A.main.map((p) => [p, A.t.seats.get(p) || 0]).filter(([, k]) => k > 0);

/** The leading party, the seats bar (a majority mark for a whole house) and turnout. */
function aggSummary(A, { majority = false, segs = false, votes = false } = {}) {
  const { t } = A;
  const won = wonBy(A);
  const [a, b] = won;
  const what = segs ? 'Vidhan Sabha segments' : 'seats';
  let lead = '';
  if (a && b && a[1] === b[1]) lead = `<div class="pr-lead">Tied: ${tag(t.f, a[0])} <b>${a[1]}</b> · ${tag(t.f, b[0])} <b>${b[1]}</b></div>`;
  else if (a) lead = `<div class="pr-lead">${tag(t.f, a[0])}<span>${segs ? 'led' : 'won'} <b>${a[1]}</b> of ${t.got} ${what}</span></div>`;
  const maj = majority ? Math.floor(t.got / 2) + 1 : 0;
  const xs = [];
  // several places: who has the most votes when they are added up (it can be another party than the one with the most seats)
  const [p, q] = votes && A.hasV ? [...t.votes].filter(([x, v]) => x !== 'IND' && x !== 'Others' && v > 0).sort((x, y) => y[1] - x[1]) : [];
  const most = p ? `<p class="pr-most">Votes added up: ${tag(t.f, p[0])} has the most, <b>${pct((100 * p[1]) / t.tv)}</b>${q ? `, ${n(p[1] - q[1])} votes (${pts((100 * (p[1] - q[1])) / t.tv)}) ahead of ${esc(pname(q[0]))}` : ''}.</p>` : '';
  if (maj) xs.push(['Majority', String(maj), 'seats']);
  if (t.turnout != null) xs.push(['Turnout', pct(t.turnout)]);
  return `<section class="pr-sum">${lead}${stack(t.f, won, maj, t.got)}${most}${facts(xs)}</section>`;
}

const TOP = 8; // parties listed before "Show all"
/** Party | Seats | Seat share | Votes | Vote share | Swing (seats change under the seats). */
function aggTable(A, segs = false) {
  const { t, t0, p0, hasV, vsh, main, rest } = A;
  const sw = !!(t0 && hasV && t0.tv);
  const sum = (m, ps) => ps.reduce((s, p) => s + (m.get(p) || 0), 0);
  const rows = main.map((p) => {
    const had = !!t0 && (t0.votes.get(p) > 0 || t0.seats.has(p));
    const k = t.seats.get(p) || 0;
    const sh = vsh(t, p);
    const c = [tagT(t.f, p), `<b>${k}</b>${had ? chg(k - (t0.seats.get(p) || 0), 0) : ''}`, pct((100 * k) / t.got)];
    if (hasV) c.push(cnt(t.votes.get(p) || 0), `<b>${pct(sh)}</b>`);
    if (sw) c.push(had ? chg(sh - vsh(t0, p)) : chg('new'));
    return tr(c);
  });
  // the smaller parties fold behind "Show all", which says what they add up to; Others stays in view after them
  if (main.length > TOP + 2) {
    const all = foldOpen('all-parties', false);
    const small = main.slice(TOP);
    const k = sum(t.seats, small);
    const sums = `${small.length} more: ${k} ${segs ? (k === 1 ? 'lead' : 'leads') : k === 1 ? 'seat' : 'seats'}${hasV ? ` · ${pct((100 * sum(t.votes, small)) / t.tv)}` : ''}`;
    rows.splice(all ? rows.length : TOP, all ? 0 : rows.length, `<div class="pr-tr-m" role="row"><span role="cell"><button class="pr-all" data-pall="parties" aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${main.length} parties`}</button>${all ? '' : `<small>${sums}</small>`}</span></div>`);
  }
  if (rest.length) {
    const r0 = t0 ? [...new Set([...t0.seats.keys(), ...t0.votes.keys()])].filter((p) => !main.includes(p)) : [];
    const k = sum(t.seats, rest);
    const v = sum(t.votes, rest);
    const sh = hasV ? (100 * v) / t.tv : null;
    const c = ['Others', `<b>${k}</b>${t0 ? chg(k - sum(t0.seats, r0), 0) : ''}`, pct((100 * k) / t.got)];
    if (hasV) c.push(cnt(v), `<b>${pct(sh)}</b>`);
    if (sw) c.push(chg(sh - (100 * sum(t0.votes, r0)) / t0.tv));
    rows.push(tr(c, ' pr-tr-o'));
  }
  const heads = ['Party', segs ? 'Leads' : 'Seats', segs ? 'Lead share' : 'Seat share', ...(hasV ? ['Votes', 'Vote share'] : []), ...(sw ? [swingHead(p0)] : [])];
  return table(`pr-k-agg${hasV ? '' : ' pr-nv'}${sw ? '' : ' pr-nosw'}`, heads, rows) + absentLine(t, t0, A.e);
}
const ptCard = (title, body) => `<section class="pr-card pr-pt" aria-label="${title}">${body}</section>`; // the column heads say what it is
const aggCard = (A, segs = false) => ptCard(`${segs ? 'Leads' : 'Seats'}${A.hasV ? ' and votes' : ''} by party`, aggTable(A, segs));

async function closest(e, level, ids) {
  const f = await fileOf(e, level);
  if (!f) return '';
  const rows = ids.map((id) => ({ id, u: f.u?.[String(id)] })).filter((x) => x.u && x.u.w && Number.isFinite(marginPP(x.u)))
    .sort((a, b) => marginPP(a.u) - marginPP(b.u)).slice(0, 5);
  return rows.map(({ id, u }) => `<button class="pr-row" data-psel="${level}:${id}"><span class="pr-nm">${escName(U()[level][id].name)}</span>${tag(f, u.w)}<span class="pr-m">${u.m != null ? `${n(u.m)} votes` : pts(marginPP(u))}</span></button>`).join('');
}

/** Seats of a set, by number, each with its winner (or leader) and margin. */
async function seatList(e, level, ids) {
  const f = await fileOf(e, level);
  if (!f) return [];
  const rows = ids.map((id) => ({ id, u: f.u?.[String(id)], x: U()[level][id] })).filter((r) => r.u?.w && r.x)
    .sort((a, b) => (a.x.no ?? 0) - (b.x.no ?? 0));
  return rows.map(({ id, u, x }) => `<button class="pr-row" data-psel="${level}:${id}"><span class="pr-nm">${escName(x.name)}</span>${tag(f, u.w)}<span class="pr-m">${u.m != null ? n(u.m) : Number.isFinite(marginPP(u)) ? pts(marginPP(u)) : ''}</span></button>`);
}

/** A seat's winners election by election (an AC in a Lok Sabha election: the party leading its segment). */
async function winners(sel) {
  const M = model();
  const cur = barPref().e;
  const items = await Promise.all(M.list.filter((e) => e.key && e.el?.files?.[sel.level]).map(async (e) => {
    const f = await fileOf(e, sel.level);
    const u = f?.u?.[String(sel.id)];
    return u?.w ? { e, f, w: u.w } : null;
  }));
  const xs = items.filter(Boolean);
  if (!xs.length) return '';
  return `<div class="pr-hist">${xs.map(({ e, f, w }) => `<button class="pr-hx${e === cur ? ' on' : ''}" data-pel="${e.i}" title="${esc(e.label)}: ${esc(pname(w))}"><i style="background:${colourOf(f, w)}"></i><span class="pr-hy">${e.short}</span><span class="pr-hp">${esc(w)}</span></button>`).join('')}</div>`;
}

// ---- a seat: its winner, votes by party, candidates ---------------------------------------------------------
/** A seat's official result, with the previous election of the same house on the same seat map; null without one. */
async function seatResult(e, sel) {
  const p0 = prevOf(e);
  const [f, f0] = await Promise.all([fileOf(e, sel.level), p0 ? fileOf(p0, sel.level) : null]);
  const u = f?.u?.[String(sel.id)];
  if (!u || !u.tv || !u.w) return null;
  const pu = f0?.u?.[String(sel.id)];
  return { p0, f, f0, u, pu: pu && pu.tv ? pu : null };
}

/** Winner (party colour, candidate), hold or gain, then margin in votes and points and turnout. */
function winnerBlock(R) {
  const { f, f0, u, pu } = R;
  const c = u.c || [];
  const w = c.find((x) => x[1] === u.w) || [null, u.w, null];
  const r = u.r ? c.find((x) => x !== w && x[1] === u.r) || [null, u.r, null] : null;
  const verb = f.lead ? 'led' : 'won';
  const was = pu?.w ? (pu.w === u.w ? ' · hold' : ` · gain from ${tag(f0, pu.w)}`) : '';
  const mp = marginPP(u);
  const xs = [];
  if (u.m != null || Number.isFinite(mp)) xs.push(['Margin', u.m != null ? n(u.m) : pts(mp), u.m != null && Number.isFinite(mp) ? `votes · ${pts(mp)}` : '']);
  if (u.t != null) xs.push(['Turnout', pct(u.t)]);
  return `<div class="pr-win" style="--pc:${colourOf(f, u.w)}">${w[0] ? `<div class="pr-win-n">${esc(w[0])}</div>` : ''}
    <div class="pr-win-p">${tag(f, u.w)}<span>${verb}${was}</span></div></div>${facts(xs)}
    ${r ? `<div class="pr-ru"><span>Runner-up</span>${r[0] ? `${esc(r[0])} ` : ''}${tag(f, r[1])}</div>` : ''}`;
}

/** Party | Votes | Vote share | Swing, from the seat's party votes; Others and NOTA last. */
function seatTable(R) {
  const { u, pu, p0, f } = R;
  const tv = u.tv;
  const vote = (x, p) => (x.p || []).find(([q]) => q === p)?.[1] ?? null;
  const main = (u.p || []).filter(([p, v]) => p !== 'IND' && p !== 'Others' && v != null && (100 * v) / tv >= 1).slice(0, 8);
  const sw = !!pu;
  const rows = main.map(([p, v]) => {
    const s = (100 * v) / tv;
    const v0 = pu ? vote(pu, p) : null;
    return tr([tagT(f, p), n(v), `<b>${pct(s)}</b>`, ...(sw ? [v0 > 0 ? chg(s - (100 * v0) / pu.tv) : chg('new')] : [])]);
  });
  const nota = u.nota ?? null;
  const oth = tv - main.reduce((a, [, v]) => a + v, 0) - (nota || 0);
  const m0 = pu ? main.reduce((a, [p]) => a + (vote(pu, p) || 0), 0) : 0;
  if (oth > 0) {
    const s = (100 * oth) / tv;
    rows.push(tr(['Others', n(oth), `<b>${pct(s)}</b>`, ...(sw ? [chg(s - (100 * (pu.tv - m0 - (pu.nota || 0))) / pu.tv)] : [])], ' pr-tr-o'));
  }
  if (nota != null) {
    const s = (100 * nota) / tv;
    rows.push(tr(['NOTA', n(nota), `<b>${pct(s)}</b>`, ...(sw ? [chg(pu.nota != null ? s - (100 * pu.nota) / pu.tv : null)] : [])], ' pr-tr-o'));
  }
  const gone = pu ? (pu.p || []).filter(([p, v]) => p !== 'Others' && p !== 'IND' && v != null && (100 * v) / pu.tv >= 1 && !(vote(u, p) > 0)).map(([p]) => pname(p)) : [];
  return table(`pr-k-seat${sw ? '' : ' pr-nosw'}`, ['Party', 'Votes', 'Vote share', ...(sw ? [swingHead(p0)] : [])], rows)
    + (gone.length ? `<p class="pr-absent">Did not contest: ${gone.map(esc).join(', ')} (contested ${esc(p0.label)})</p>` : '');
}

const TOPN = [3, 4, 5];
const topN = () => { try { const v = +localStorage.getItem('indiahex.topn'); return TOPN.includes(v) ? v : 3; } catch { return 3; } };
/** The leading candidates with share and votes, then Others and NOTA; electors and votes below. */
function candidates(R) {
  const { f, u } = R;
  const c = u.c || [];
  if (!c.length) return '';
  const N = topN();
  const top = c.slice(0, N);
  const others = u.tv - top.reduce((t, x) => t + (x[2] || 0), 0) - (u.nota || 0);
  const row = (name, v, col) => `<div class="pr-cd"><div class="pr-cd-n">${name}</div><div class="pr-cd-b">${track((100 * v) / u.tv, col)}<span class="pr-v">${pct((100 * v) / u.tv)}</span><span class="pr-n">${n(v)}</span></div></div>`;
  const rows = top.map((x) => row(x[0] ? `${esc(x[0])} ${tag(f, x[1])}` : tag(f, x[1]), x[2] || 0, colourOf(f, x[1])))
    .concat(others > 0 ? [row('Others', others, 'var(--ink-3)')] : [], u.nota != null ? [row('NOTA', u.nota, '#5f5f5f')] : []);
  const ctl = `<div class="pr-topn"><span>Show</span><div class="rs-topn" role="group" aria-label="Number of candidates shown">${TOPN.map((k) => `<button data-rn="${k}" class="${k === N ? 'on' : ''}" aria-pressed="${k === N}">${k}</button>`).join('')}</div></div>`;
  return `${ctl}<div class="pr-cands">${rows.join('')}</div>
    <div class="pr-kv">Electors <b>${n(u.e)}</b> · ${f.lead ? 'EVM votes' : 'Valid votes'} <b>${n(u.tv)}</b></div>`;
}

function alliances(R) {
  const { f, u } = R;
  const blocs = (u.b || []).filter(([, v]) => v != null);
  if (!blocs.length) return '';
  return `<div class="pr-bars">${blocs.map(([b, v]) => {
    const [label, col] = f.blocs?.[b] || [b, GREY];
    return bar(`<span title="${esc(label)}">${esc(label.split(' (')[0])}</span>`, (100 * v) / u.tv, col || GREY, v);
  }).join('')}</div>`;
}

const acsOf = (pc) => U().ac.filter((a) => a.pc === pc).map((a) => a.id);
function bypollSection(sel, e, id = 'byp') {
  const u = unit(sel);
  const bs = bypolls().filter((b) => b.level === sel.level && unitOfBypoll(b) === u);
  return bs.length ? fileOf(e, sel.level).then((f) => section(id, 'By-poll', bs.map((b) => bypollRow(b, f)).join(''))) : Promise.resolve('');
}

// Each view gives its tabs [id, name] and page(id), the page of one tab: only the page on show is worked out.
const SEATS_K = 8; // seats listed before "Show all"

/** A seat (a Vidhan Sabha seat in a Lok Sabha election: its Lok Sabha seat). */
function seatView(sel, e) {
  const q = HL.ask(e, sel.level, sel.id);
  const pc = sel.level === 'pc';
  const ids = pc ? acsOf(sel.id) : [];
  const whole = pc && e.house === 'ae'; // a Lok Sabha seat in a Vidhan Sabha election: the seats inside it
  const tabs = [['result', 'Result'], ...(q ? [['hex', 'Hexagons']] : []), ...(ids.length ? [['seats', whole ? 'Seats' : 'Segments']] : []), ['more', 'More']];
  const page = async (id) => {
    if (id === 'hex') {
      await HL.ready(q);
      // the variable on the map read from the seat's hexagons (seathex.js keeps this line current)
      const line = sel.level === 'ac' ? CTX.poc.seatHex?.line?.() || '' : '';
      return HL.card(q) + (sel.level === 'ac' ? `<div class="pr-shx" id="pocShxLine"${line ? '' : ' hidden'}>${line}</div>` : '');
    }
    if (id === 'seats') {
      const rows = await seatList(e, 'ac', ids);
      return section('acs', whole ? 'Vidhan Sabha seats' : 'Vidhan Sabha segments', listed('acs', rows, 12, whole ? 'seats' : 'segments'), true, whole ? 'margin' : 'lead, margin') || nothing(e);
    }
    if (id === 'more') {
      const [R, hist, byp] = await Promise.all([whole ? null : seatResult(e, sel), winners(sel), bypollSection(sel, e)]);
      return [section('hist', 'All elections here', hist), byp, R ? section('ally', 'Alliances', alliances(R)) : ''].join('') || nothing(e);
    }
    if (whole) { const A = await aggregate(e, 'ac', ids); return A ? aggSummary(A) + aggCard(A) : nothing(e); }
    const [R, A] = await Promise.all([seatResult(e, sel), pc ? aggregate(e, 'ac', ids) : null]);
    const won = A ? wonBy(A) : [];
    const segs = won.length ? `<div class="pr-segl"><div class="pr-sum-k">Vidhan Sabha segments led</div>${stack(A.t.f, won)}<div class="pr-keys">${won.map(([p, k]) => `<span>${tag(A.t.f, p)} <b>${k}</b></span>`).join('')}</div></div>` : '';
    if (!R) return nothing(e) + (segs ? `<section class="pr-sum">${segs}</section>` : '');
    return `<section class="pr-sum">${winnerBlock(R)}${segs}</section>${ptCard('Votes by party', seatTable(R))}${section('cand', R.f.agg ? 'Top parties' : 'Top candidates', candidates(R), false)}`;
  };
  return { tabs, page };
}
const nothing = (e) => `<p class="pr-none">No seat results here for ${esc(e.label)}.</p>`;

// ---- a hexagon: its own lead and party shares, its split between seats, then its seat ------------------------
/** Vote shares in the hexagons of a set, for parties [{p, s: its series}] that have the year: [{p, s, v, v0}], v and v0 (the election
 *  before) with one number per hexagon, or null. */
export function hexShares(cs, parties, year, y0) {
  const has = (s, y) => y != null && (s.res_years?.[String(cs.res)] || []).includes(y);
  const read = (s, y) => (has(s, y) ? hexRaw(cs, s, y).catch(() => null) : null);
  return Promise.all(parties.filter((x) => x.s && has(x.s, year)).map(async (x) => { const [v, v0] = await Promise.all([read(x.s, year), read(x.s, y0)]); return { ...x, v, v0 }; }));
}
async function hexData(h3id, e) {
  const c = await findCell(h3id).catch(() => null);
  if (!c) return null;
  const cs = { res: c.res, n: 1, parts: [{ c: c.chunk, idx: [c.i], at: 0, n: 1 }] };
  const p0 = e.prev;
  const all = await hexShares(cs, partiesIn(e).map((p) => ({ p, s: shareOf(e, p) })), e.year, p0?.year);
  const rows = all.map((x) => ({ ...x, v: x.v ? x.v[0] : NaN, v0: x.v0 ? x.v0[0] : NaN })).filter((x) => Number.isFinite(x.v));
  // a swing column only when the hexagon has figures for the previous election of the house
  const swing = !!p0 && rows.some((x) => Number.isFinite(x.v0));
  const split = c.res === 8 ? await CTX.poc.splitOf?.(h3id) : null;
  return { c, rows, swing, p0, split, year: e.year };
}

/** The parties with votes in a hexagon, the first one first. */
export const leadersOf = (rows) => rows.filter((x) => x.p !== 'Others' && x.v > 0).sort((a, b) => b.v - a.v);
/** The hexagon's own lead. */
function hexSummary(H, f) {
  const [a, b] = leadersOf(H?.rows || []);
  if (!a) return '';
  const mk = H.rows.map((x) => markOf(x.s, H.year)).find(Boolean) || '';   // e.g. 2013*: India Hex's estimate
  return `<section class="pr-sum"><div class="pr-win" style="--pc:${colourOf(f, a.p)}"><div class="pr-win-n">${tag(f, a.p)}<span class="pr-win-v">${pct(100 * a.v)}</span></div>
    <div class="pr-win-p"><span>leads here${esc(mk)}${b ? ` by <b>${pts(100 * (a.v - b.v))}</b> over` : ''}</span>${b ? tag(f, b.p) : ''}</div></div></section>`;
}

/** Party | Vote share | Swing for the hexagon, then its split between seats. */
function hexCard(H, f, e) {
  if (!H) return '';
  const shown = H.rows.filter((x) => x.p === 'Others' || x.v > 0).sort((x, y) => (x.p === 'Others') - (y.p === 'Others') || y.v - x.v);
  const rows = shown.map((x) => {
    const oth = x.p === 'Others';
    const c = [oth ? 'Others' : tagT(f, x.p), track(100 * x.v, oth ? 'var(--ink-3)' : colourOf(f, x.p)), `<b>${pct(100 * x.v)}</b>`];
    if (H.swing) c.push(!Number.isFinite(x.v0) ? chg(null) : x.v0 > 0 || oth ? chg(100 * (x.v - x.v0)) : chg('new'));
    return tr(c, oth ? ' pr-tr-o' : '');
  });
  // a marked year of the hexagon figures (config mark_by_year, e.g. 2013*: India Hex's own estimate, not the team's)
  const mk = (y) => H.rows.map((x) => markOf(x.s, y)).find(Boolean) || '';
  const ms = H.rows.find((x) => markOf(x.s, e.year) || (H.swing && markOf(x.s, H.p0?.year)))?.s;
  const tbl = rows.length ? table(`pr-k-hex${H.swing ? '' : ' pr-nosw'}`, ['Party', `Vote share${esc(mk(e.year))}`, ...(H.swing ? [`${swingHead(H.p0)}${esc(mk(H.p0.year))}`] : [])], rows)
    : `<p class="pr-none">No hexagon figures for ${esc(e.label)}.</p>`;
  const gone = H.swing ? H.rows.filter((x) => x.p !== 'Others' && !(x.v > 0) && x.v0 > 0).map((x) => pname(x.p)) : [];
  const share = (pm) => (Math.round(pm / 10) < 1 ? '&lt;1%' : `${Math.round(pm / 10)}%`);
  const sp = H.split?.length > 1 ? `<div class="pr-split"><div class="pr-sub">Split between seats</div>${H.split.map(([no, pm]) => {
    const u = U().ac.find((x) => x.no === no);
    return `<button class="pr-row" data-psel="ac:${u ? u.id : ''}"${u ? '' : ' disabled'}><span class="pr-nm">${u ? escName(u.name) : `AC ${no}`}</span><span class="pr-m">${share(pm)}</span></button>`;
  }).join('')}</div>` : '';
  return `<section class="pr-card pr-hexc" aria-label="Shares in this hexagon">${tbl}
    ${gone.length ? `<p class="pr-absent">Did not contest: ${gone.map(esc).join(', ')} (contested ${esc(H.p0.label)})</p>` : ''}${ms ? `<p class="pr-absent pr-mark">${esc(`${mk(e.year) || mk(H.p0?.year)} ${/estimate/i.test(ms.mark_note || '') ? 'own estimate' : 'see the notes'}`)}</p>${infoFold(esc(ms.mark_note || ''), 'About this year', 'mark')}` : ''}${sp}</section>`;
}

function hexView(h3id, e, seat) {
  const tabs = [['result', 'Hexagon'], ...(seat ? [['seat', 'Its seat'], ['more', 'More']] : [])];
  const page = async (id) => {
    if (id === 'seat') {
      const R = await seatResult(e, seat);
      const name = `<div class="pr-sum-k"><button class="pr-in" data-psel="${seat.level}:${seat.id}">${escName(unit(seat).name)}</button></div>`;
      if (!R) return name + nothing(e);
      return `<section class="pr-sum">${name}${winnerBlock(R)}</section>${ptCard('Votes by party', seatTable(R))}${section('h-cand', 'Top candidates', candidates(R), false)}`;
    }
    if (id === 'more') {
      const [hist, byp] = await Promise.all([winners(seat), bypollSection(seat, e, 'h-byp')]);
      return section('h-hist', 'All elections here', hist) + byp || nothing(e);
    }
    const [H, f] = await Promise.all([hexData(h3id, e), fileOf(e, fileLevel(e))]);
    return hexSummary(H, f) + hexCard(H, f, e) || nothing(e);
  };
  return { tabs, page };
}

// ---- the whole state and a district ---------------------------------------------------------------------
function stateView(e) {
  const lvl = fileLevel(e);
  const all = mine(lvl).map((x) => x.id);
  const q = HL.ask(e, 'state', many() ? model().state?.id : 0);
  const page = async (id) => {
    const A = await aggregate(e, lvl, all, true);
    if (A) CTX.poc.bar?.lead(e, wonBy(A)[0]?.[0]);
    if (id === 'hex') { await HL.ready(q); return HL.card(q); }
    const f = await fileOf(e, lvl);
    if (id === 'seats') {
      const [cl, rows] = await Promise.all([closest(e, lvl, all), seatList(e, lvl, all)]);
      const bs = bypolls().filter((b) => b.house === e.house).sort((x, y) => String(y.date).localeCompare(String(x.date))); // the latest first
      const bl = bs.map((b) => { const bu = unitOfBypoll(b); return `<button class="pr-row" data-psel="${b.level}:${bu ? bu.id : ''}"${bu ? '' : ' disabled'}><span class="pr-nm">${bu ? escName(bu.name) : esc(b.unit)}</span>${tag(f, b.winner)}<span class="pr-m">${fmtDate(b.date)}</span></button>`; });
      return [section('close', 'Closest contests', cl, true, 'margin'), section('bypolls', 'By-polls', listed('bypolls', bl, 3, 'by-polls')),
        section('seats', 'All seats', listed('seats', rows, SEATS_K, 'seats'), true, 'margin, votes')].join('') || nothing(e);
    }
    if (!A) return nothing(e);
    // a majority mark only for a whole house: a Vidhan Sabha of one state (the POC marks its Lok Sabha seats too)
    const majority = !many() || (e.house === 'ae' && mine('ac').length === Object.keys(f?.u || {}).length);
    const off = Object.values(f?.off || {}).filter((u) => u.w);
    const offLine = off.map((u) => `<p class="pr-none">Seat ${u.no}, ${escName(u.n)} (won by ${tag(f, u.w)}), has no area on the map; it is counted above.</p>`).join('');
    return aggSummary(A, { majority }) + offLine + aggCard(A);
  };
  return { tabs: [['result', 'Result'], ...(q ? [['hex', 'Hexagons']] : []), ['seats', 'Seats']], page };
}

function districtView(e, sel) {
  const acs = U().ac.filter((a) => a.d === sel.id).map((a) => a.id);
  const segs = e.house === 'ge';
  const q = HL.ask(e, 'district', sel.id);
  const page = async (id) => {
    if (id === 'hex') { await HL.ready(q); return HL.card(q); }
    if (id === 'seats') {
      const [cl, rows] = await Promise.all([closest(e, 'ac', acs), seatList(e, 'ac', acs)]);
      return section('close', 'Closest contests', cl, true, 'margin')
        + section('dacs', segs ? 'Vidhan Sabha segments' : 'Vidhan Sabha seats', listed('dacs', rows, SEATS_K, segs ? 'segments' : 'seats'), true, segs ? 'lead, margin' : 'margin, votes') || nothing(e);
    }
    const A = await aggregate(e, 'ac', acs);
    return A ? aggSummary(A, { segs }) + aggCard(A, segs) : nothing(e);
  };
  return { tabs: [['result', 'Result'], ...(q ? [['hex', 'Hexagons']] : []), ['seats', segs ? 'Segments' : 'Seats']], page };
}

// ---- several places read as one: their seats, votes and hexagons added up -------------------------------------------
/** The seats that count for these places in an election of a house: [level, ids]. Vidhan Sabha seats in a Lok Sabha election
 *  are its segments: their own votes, not those of the whole Lok Sabha seats they lie in. */
export function seatsIn(sel, house) {
  if (house === 'ge' && ['pc', 'state'].includes(sel.level)) return ['pc', sel.level === 'pc' ? sel.ids : U().pc.filter((x) => sel.ids.includes(homeState('pc', x))).map((x) => x.id)];
  if (sel.level === 'ac') return ['ac', sel.ids];
  const f = { pc: 'pc', district: 'd', state: 'st' }[sel.level];
  return ['ac', U().ac.filter((a) => sel.ids.includes(a[f])).map((a) => a.id)];
}
const partyKind = (sel, house) => (house === 'ge' && ['ac', 'district'].includes(sel.level) ? ['segs', 'Segments', 'Vidhan Sabha segments', 'segments'] : ['', 'Seats', house === 'ge' ? 'Lok Sabha seats' : 'Vidhan Sabha seats', 'seats']);
const listLess = (xs) => `${xs.slice(0, 4).join(', ')}${xs.length > 4 ? ` and ${xs.length - 4} more` : ''}`;
/** Places that have no result in the election, or whose seat was won without a vote: named, not counted. */
function leftOut(sel, rows) {
  const off = sel.ids.filter((id) => !rows.some((r) => r.of === id && r.u?.tv)).map((id) => escName(U()[sel.level][id].name));
  return off.length ? `<p class="pr-none">Not counted: ${listLess(off)} (no votes recorded there in this election).</p>` : '';
}
const sidesCard = (R) => (R?.T.b?.length ? section('ally', 'Alliances, votes added up', alliances({ f: R.f, u: R.T })) : '');

/** Several places of one state. */
function togetherView(sel, e) {
  const q = HL.ask(e, sel.level, sel.id, sel.ids);
  const [lvl, ids] = seatsIn(sel, e.house);
  const [segs, tabName, title, word] = partyKind(sel, e.house);
  const page = async (id) => {
    if (id === 'hex') { await HL.ready(q); return HL.card(q); }
    if (id === 'seats') {
      const [cl, rows] = await Promise.all([ids.length > 5 ? closest(e, lvl, ids) : '', seatList(e, lvl, ids)]);
      return section('close', 'Closest contests', cl, true, 'margin') + section('cseats', title, listed('cseats', rows, SEATS_K, word), true, segs ? 'lead, margin' : 'margin, votes') || nothing(e);
    }
    if (id === 'more') {
      const [R, hist] = await Promise.all([resultsOf(sel.level, sel.ids, e.house, e.year), togetherWinners(sel)]);
      const bs = bypolls().filter((b) => b.level === sel.level && sel.ids.includes(unitOfBypoll(b)?.id));
      const f = bs.length ? await fileOf(e, sel.level) : null;
      return section('hist', 'All elections here: most votes, added up', hist) + sidesCard(R) + section('byp', 'By-polls', bs.map((b) => `<div class="pr-sum-k">${escName(unitOfBypoll(b).name)}</div>${bypollRow(b, f)}`).join('')) || nothing(e);
    }
    const [A, rows] = await Promise.all([aggregate(e, lvl, ids), resultRows(sel.level, sel.ids, e.house, e.year)]);
    return A ? aggSummary(A, { segs, votes: true }) + leftOut(sel, rows) + aggCard(A, segs) : nothing(e);
  };
  return { tabs: [['result', 'Result'], ...(q ? [['hex', 'Hexagons']] : []), ['seats', tabName], ['more', 'More']], page };
}
/** The party with the most votes of the places added up, election by election. */
async function togetherWinners(sel) {
  const cur = barPref().e;
  const items = await Promise.all(model().list.filter((e) => e.key && e.el?.files).map(async (e) => {
    const rows = (await resultRows(sel.level, sel.ids, e.house, e.year)).filter((r) => r.u?.tv);
    const w = rows.length && sumUp(rows).w;
    return w ? { e, f: rows[0].f, w, of: new Set(rows.map((r) => r.of)).size } : null;
  }));
  const xs = items.filter(Boolean);
  if (!xs.length) return '';
  return `<div class="pr-hist">${xs.map(({ e, f, w, of }) => `<button class="pr-hx${e === cur ? ' on' : ''}" data-pel="${e.i}" title="${esc(e.label)}: ${esc(pname(w))}${of < sel.ids.length ? ` (${of} of ${sel.ids.length} places have a result)` : ''}"><i style="background:${colourOf(f, w)}"></i><span class="pr-hy">${e.short}</span><span class="pr-hp">${esc(w)}</span></button>`).join('')}</div>`;
}

/** Places of several states, with an all-India Lok Sabha layer on the map. */
function acrossView(sel, y, lens) {
  const e = { house: 'ge', year: y, label: `Lok Sabha ${y}` };
  const [segs, tabName, title, word] = partyKind(sel, 'ge');
  const q = HL.askSeveral(y, sel.level, sel.id, sel.ids);
  const all = nationView(lens);
  const page = async (id) => {
    if (id === 'hex') { await HL.ready(q); return HL.card(q); }
    if (id === 'maps') return all.page('maps');
    const R = await resultsOf(sel.level, sel.ids, 'ge', y);
    if (!R) return nothing(e);
    if (id === 'seats') {
      const rows = R.rows.filter((r) => r.id != null && r.u.w).sort((a, b) => stateOfRow(a).localeCompare(stateOfRow(b)) || (U()[a.level][a.id].no ?? 0) - (U()[b.level][b.id].no ?? 0))
        .map((r) => `<button class="pr-row" data-psel="${r.level}:${r.id}"><span class="pr-nm">${escName(U()[r.level][r.id].name)}<small>${esc(stateOfRow(r))}</small></span>${tag(R.f, r.u.w)}<span class="pr-m">${r.u.m != null ? n(r.u.m) : Number.isFinite(marginPP(r.u)) ? pts(marginPP(r.u)) : ''}</span></button>`);
      return section('xseats', title, listed('xseats', rows, SEATS_K, word), true, segs ? 'lead, margin' : 'margin, votes');
    }
    const R0 = R.y0 ? await resultsOf(sel.level, R.on, 'ge', R.y0) : null;
    const same = R0 && R0.on.length === R.on.length;
    const t = count(R.f, R.rows.map((r) => r.u));
    const A = standing({ ...e, prev: { label: `Lok Sabha ${R.y0}` } }, same ? { short: `LS ${R.y0}` } : null, t, same ? count(R0.f, R0.rows.map((r) => r.u)) : null);
    return A ? aggSummary(A, { segs, votes: true }) + leftOut(sel, R.all) + aggCard(A, segs) + sidesCard(R) : nothing(e);
  };
  return { tabs: [['result', 'Result'], ...(q ? [['hex', 'Hexagons']] : []), ['seats', tabName], ['maps', 'Maps']], page };
}
/** The places compared: "Result" shows each on its own; the other pages stay and say what they are about. notes: {page: its line} */
function eachView(V, st, e, notes) {
  return {
    tabs: [['result', 'Result'], ...V.tabs.filter(([id]) => id !== 'result').map(([id, l]) => [id, id === 'seat' ? 'Last one’s seat' : l])],
    page: async (id) => (id === 'result' ? await seatBySeat(st, e) || nothing(e) : (notes[id] ? `<p class="sb-of">${notes[id]}</p>` : '') + await V.page(id)),
  };
}
const stateOfRow = (r) => U().state[homeState(r.level, U()[r.level][r.id])]?.name || '';
/** The states of a selection, for the line under its name. */
function statesOf(sel) {
  const xs = [...new Set(sel.ids.map((id) => homeState(sel.level, U()[sel.level][id])))].map((id) => U().state[id]?.name).filter(Boolean);
  return xs.length > 3 ? `${xs.length} states` : xs.join(', ');
}
/** Are several states' places selected? Then only all India's elections, the Lok Sabha, are theirs together. */
const across = (sel) => many() && isCombo(sel) && homeState(sel.level, unit(sel)) < 0;

/** An Assembly seat with a Lok Sabha election on the bar: the Lok Sabha seat it lies in. */
function seatFor(sel, e) {
  if (sel.level !== 'ac' || e.house !== 'ge') return sel;
  const a = U().ac[sel.id];
  return a && a.pc != null && a.pc >= 0 ? { level: 'pc', id: a.pc, from: a } : sel;
}

/** The seat a hexagon belongs to: the one holding most of it (else its main seat), for the election's house. */
async function hexSeat(h3id, e) {
  const c = await findCell(h3id).catch(() => null);
  if (!c) return null;
  let a = c.a >= 0 ? U().ac[c.a] : null;
  try {
    const split = c.res === 8 ? await CTX.poc.splitOf?.(h3id) : null;
    if (split?.length) { const [no] = split.reduce((x, y) => (y[1] > x[1] ? y : x)); a = U().ac.find((x) => x.no === no) || a; }
  } catch { /* keep the main seat */ }
  return a ? seatFor({ level: 'ac', id: a.id }, e) : null;
}

// ---- all India: the Lok Sabha maps of data/nation.js ------------------------------------------------------
const onStates = (k) => `${k} state${k === 1 ? '' : 's'} on hexagons`;
/** The years of the all-India maps with how many states each has; none in a team environment. */
function nationYears() {
  const lead = many() ? seriesById('in_ge_lead') : null;
  return lead?.nation ? lead.years.map((y) => ({ y, k: lead.nation.parts.get(y)?.length || 0 })) : [];
}

/** Another year of the all-India map: the same layer where it has that year, else the leading party. */
function setNation(y) {
  const { S, act } = CTX;
  const st = S.get();
  const lens = lensOf(st);
  const id = lens.series?.nation && lens.years.includes(y) ? lens.id : 'in_ge_lead';
  if (lens.id !== id) act.pickVar(id);
  S.set({ year: y, ...(lens.mode === 'change' && y <= lens.from ? { mode: 'value' } : {}) });
}

function nationView(lens) {
  const y = lens.year;
  const q = HL.askIndia(y);
  const page = async (id) => {
    if (id === 'hex') { await HL.ready(q); return HL.card(q); }
    if (id === 'states') return statesList();
    // the layers of the year on the map: leads and votes, then the vote shares the most states have
    const k = (s) => s.nation.parts.get(y)?.length || 0;
    const fixed = ['in_ge_lead', 'in_ge_bloc_lead', 'in_ge_votes'].map(seriesById).filter((s) => s && s.years.includes(y));
    const shares = model().cfg.variables.filter((s) => s.nation && s.years.includes(y) && !fixed.includes(s)).sort((a, b) => k(b) - k(a) || a.label.localeCompare(b.label));
    const all = [...fixed, ...shares];
    const first = 12;
    const at = all.findIndex((s) => s.id === lens.id);
    if (at >= first) all.splice(first - 1, 0, ...all.splice(at, 1)); // the one on the map is among the first
    const rows = all.map((s) => `<button class="pr-row${s.id === lens.id ? ' on' : ''}" data-pbym="${s.id}" data-y="${y}" aria-pressed="${s.id === lens.id}"><span class="pr-nm">${esc(s.label)}</span><span class="pr-m">${k(s)}</span></button>`);
    return section('ls-layers', 'Show on the map', listed('layers', rows, first, 'maps'), true, 'states');
  };
  return { tabs: [...(q ? [['hex', 'Hexagons']] : []), ['maps', 'Maps'], ['states', 'States']], page };
}

/** From the all-India map to a state: its own map of that Lok Sabha election, else its seats; without either, no map. */
function toState(id) {
  const { S, act } = CTX;
  const { series, year } = lensOf(S.get());
  act.select('state', id);
  if (!series?.nation) return;
  const { key } = U().state[id];
  const el = (model().cfg.results?.elections || []).find((e) => e.house === 'LS' && e.year === year && heldIn(e, key));
  const s = nationPart(series, key, year) || nationPart(seriesById('in_ge_lead'), key, year) || seriesById(`r_${el?.key}_win`);
  S.set({ var: s ? s.id : 'none', year: s ? year : null, mode: 'value', density: false, level: 'pc' });
}

// ---- the start page -----------------------------------------------------------------------------------------
/** The states to choose from, each with its number of elections. */
function statesList() {
  const M = model();
  const R = M.cfg.results?.elections || [];
  const maps = new Set(M.cfg.variables.filter((s) => s.menu?.[0] === 'Elections' && s.menu.length === 3).flatMap((s) => s.states || []));
  const row = (u) => {
    const k = R.filter((e) => heldIn(e, u.key)).length;
    return k ? `<button class="pr-row${u.id === M.state?.id ? ' on' : ''}" data-psel="state:${u.id}" title="${k} election${k > 1 ? 's' : ''}"><span class="pr-nm">${escName(u.name)}</span><span class="pr-m">${k}</span></button>` : '';
  };
  const st = [...U().state].sort((a, b) => a.name.localeCompare(b.name));
  const grid = (on) => { const xs = st.filter((u) => maps.has(u.key) === on).map(row).join(''); return xs && `<div class="pr-two">${xs}</div>`; };
  const less = grid(false);
  return section('st-hex', less ? 'Votes on hexagons' : 'Choose a state', grid(true), true, 'elections') + section('st-res', 'Seat results only', less, true, 'elections');
}

/** The panel's start page: the elections of the place in view, Lok Sabha of all India, the states. */
function startPage() {
  const M = model();
  const name = M.state?.name || (many() ? '' : U().state[0]?.name) || '';
  const years = (h) => {
    const xs = M.list.filter((e) => e.house === h);
    return xs.length ? `<div class="pr-sub">${HOUSE_NAME[h]}</div><div class="pr-chips">${xs.map((e) => `<button class="pr-chip" data-pel="${e.i}" aria-label="${esc(e.label)}">${e.year}</button>`).join('')}</div>` : '';
  };
  const own = name ? `<section class="pr-card"><div class="pr-h"><span>${escName(name)}</span></div>${years('ge') + years('ae') || '<p class="pr-none">No election results here yet.</p>'}</section>` : '';
  const nat = nationYears();
  const { sel } = CTX.S.get();
  if (across(sel)) { // places of several states: what they voted in together
    return `<section class="pr-card"><div class="pr-h"><span>${escName(unit(sel).name)}</span><small>${esc(statesOf(sel))}</small></div>
      <div class="pr-sub">${HOUSE_NAME.ge}</div><div class="pr-chips">${nat.map(({ y }) => `<button class="pr-chip" data-pnat="${y}" aria-label="Lok Sabha ${y}">${y}</button>`).join('')}</div>
      <p class="pr-none">${HOUSE_NAME.ae} elections: choose places of one state.</p></section>`;
  }
  const india = nat.length ? `<section class="pr-card"><div class="pr-h"><span>Lok Sabha, all India</span><small>states on hexagons</small></div>
    <div class="pr-nats">${nat.map(({ y, k }) => `<button class="pr-nat" data-pnat="${y}" aria-label="Lok Sabha ${y}, all India: ${onStates(k)}"><b>${y}</b><small>${k}</small></button>`).join('')}</div></section>` : '';
  return own + india + (many() ? statesList() : '');
}
const startHead = '<header class="pr-head pr-start"><h2 class="pr-title" tabindex="-1">Elections</h2></header>';

// ---- the header of an election: back, house, year ----------------------------------------------------------
/** What the header's switch steps through: the elections of the house on show, where it stands, and the other house. */
function steps() {
  const lens = lensOf(CTX.S.get());
  if (many() && lens.series?.nation) {
    const list = nationYears().map(({ y, k }) => ({ y, label: `Lok Sabha ${y}`, sub: `${k} states`, pick: () => setNation(y) }));
    return { house: 'ge', list, at: list.findIndex((x) => x.y === lens.year), other: null, why: 'Choose a state first: Vidhan Sabha elections are held state by state' };
  }
  const { e } = barPref();
  if (!e) return null;
  const all = model().list;
  const of = (x) => ({ y: x.year, e: x, label: x.label, sub: '', pick: () => CTX.poc.bar.setElection(x) });
  const list = all.filter((x) => x.house === e.house).map(of);
  // the other house: its election nearest in time (the later one of two)
  const far = (x) => Math.abs(x.year - e.year);
  const near = all.filter((x) => x.house !== e.house).sort((a, b) => far(a) - far(b) || b.year - a.year)[0];
  return { house: e.house, list, at: list.findIndex((x) => x.e === e), other: near ? of(near) : null, why: `No ${HOUSE_NAME[e.house === 'ae' ? 'ge' : 'ae']} elections here` };
}

const ARROW = { l: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>', r: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>' };
function mkHead(place) {
  const W = steps();
  if (!W) return '';
  const now = W.list[W.at];
  const house = (h) => {
    const on = h === W.house;
    const off = !on && !W.other;
    return `<button type="button" role="radio" data-ph="${h}" class="${on ? 'on' : ''}" aria-checked="${on}" tabindex="${on ? 0 : -1}"${off ? ` aria-disabled="true" title="${esc(W.why)}"` : on ? '' : ` title="${esc(W.other.label)}"`}>${HOUSE_NAME[h]}</button>`;
  };
  const step = (d) => {
    const x = W.list[W.at + d];
    const what = d < 0 ? 'Earlier' : 'Later';
    return `<button type="button" class="pr-step" data-pstep="${d}" aria-label="${what} election${x ? `: ${esc(x.label)}` : ''}"${x ? ` title="${esc(x.label)}"` : ` aria-disabled="true" title="${d < 0 ? 'The first' : 'The last'} one here"`}>${d < 0 ? ARROW.l : ARROW.r}</button>`;
  };
  return `<header class="pr-head"><div class="pr-nav"><button type="button" class="pr-back" data-pback aria-label="Back to the start page: all elections" title="All elections">${ARROW.l}</button>
      <div class="pr-house" role="radiogroup" aria-label="House">${house('ge')}${house('ae')}</div></div>
    <div class="pr-when"><div class="pr-years" role="group" aria-label="Election year">${step(-1)}<button type="button" class="pr-year" data-pyears aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(now?.label || '')}: choose a year" title="All years">${now?.y ?? ''}${DOWN}</button>${step(1)}</div>
    <h2 class="pr-place">${place}</h2></div></header>`;
}
const DOWN = '<svg class="pr-down" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

/** The list of years under the year. */
const yearsOpen = () => part?.head.querySelector('.pr-ylist');
function openYears() {
  const W = steps();
  const wrap = part.head.querySelector('.pr-when');
  if (!W || !wrap) return;
  wrap.insertAdjacentHTML('beforeend', `<div class="pr-ylist" role="listbox" aria-label="${HOUSE_NAME[W.house]}: years">${W.list.map((x, i) => `<button type="button" role="option" data-pyr="${i}" class="${i === W.at ? 'on' : ''}" aria-selected="${i === W.at}" aria-label="${esc(x.label)}${x.sub ? `, ${esc(x.sub)}` : ''}" tabindex="-1">${x.y}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</button>`).join('')}</div>`);
  wrap.querySelector('[data-pyears]').setAttribute('aria-expanded', 'true');
  (wrap.querySelector('.pr-ylist .on') || wrap.querySelector('.pr-ylist button'))?.focus();
}
function closeYears(focus = false) {
  yearsOpen()?.remove();
  const b = part.head.querySelector('[data-pyears]');
  b?.setAttribute('aria-expanded', 'false');
  if (focus) b?.focus();
}

const step = (d) => { const W = steps(); W?.list[W.at + d]?.pick(); };
function setHouse(h) {
  const W = steps();
  if (!W || h === W.house) return;
  if (W.other) W.other.pick(); else CTX.act.toast(`${W.why}.`, { ttl: 3500 });
}

// ---- back to the start page; the browser's back button does the same --------------------------------------------
let before = null;    // what the map showed before an election was put on it
let closed = null;    // the election last closed: the next place chosen opens with it
let closedAt = null;  // the place in view when it was closed: the start page stays while that is the place
let onStart = false;
const onElection = (st) => seriesById(st.var)?.menu?.[0] === 'Elections';

/** Is the start page kept for this state of the website? (index.js, when the state in view changes with the map) */
export const staysClosed = (st) => !!closedAt && st.sel === closedAt.sel && st.hex === closedAt.hex && !onElection(st);

/** Close the election: it goes off the map, which shows again what was there before it; the place stays selected. */
function close() {
  const P = barPref();
  const { S } = CTX;
  const st = S.get();
  closed = P.e;
  closedAt = { sel: st.sel, hex: st.hex };
  P.e = null;
  if (onElection(st)) S.set(before || { var: 'none', year: null, mode: 'value', from: null, density: false });
  S.set({ nav: (st.nav || 0) + 1 }); // the address is written again, also when nothing else changed
  drawAll();
}
const drawAll = () => { renderBar(); render(); renderPanel(); };

/** An election again in the bar's memory: the one last closed where the state has it, else the state's latest. */
function reopen() {
  const P = barPref();
  const { party } = P;
  resetPref();
  if (closed && model().list.includes(closed)) Object.assign(P, { e: closed, party });
}

/** An election opened from the start page is a step in the browser's history, so its back button returns there. */
function leaveStart() {
  if (!onStart) return;
  history.replaceState({ ihx: 'start' }, '', location.href);
  history.pushState({ ihx: 'election' }, '', location.href);
}
function onPop(ev) {
  const k = ev.state?.ihx;
  if (k === 'start') close();
  else if (k === 'election') { // the browser's forward button: the election of that address
    const h = readHash();
    if (h.var && onElection(h)) { CTX.act.pickVar(h.var); CTX.S.set({ year: h.year ?? null, mode: h.mode || 'value', from: h.from ?? null }); } else if (!barPref().e && model().list.length) { reopen(); drawAll(); }
  }
}

// ---- drawing the panel ---------------------------------------------------------------------------------------
const TAB = 'indiahex.prtab';
let tab = null; // the tab the reader chose, kept for the visit
try { tab = sessionStorage.getItem(TAB); } catch { /* storage off */ }
function setTab(id) {
  tab = id;
  try { sessionStorage.setItem(TAB, id); } catch { /* storage off */ }
  render();
}
const tabRow = (tabs, on) => (tabs.length < 2 ? '' : `<div class="pr-tabs" role="tablist" aria-label="Parts of this panel">${tabs.map(([id, l]) => `<button type="button" role="tab" id="prTab-${id}" data-prtab="${id}" class="${id === on ? 'on' : ''}" aria-selected="${id === on}" aria-controls="prMain" tabindex="${id === on ? 0 : -1}">${l}</button>`).join('')}</div>`);

/** The focused control of the panel as a selector, to find it again after the panel is drawn anew; null for none. */
function focused() {
  const a = document.activeElement;
  if (!a || !box.contains(a)) return null;
  if (a.matches('summary')) return `[data-fold="${a.parentElement.dataset.fold}"] > summary`;
  return Object.entries(a.dataset).map(([k, v]) => `[data-${k}${v ? `="${CSS.escape(v)}"` : ''}]`).join('') || '.pr-title';
}

const shown = { head: '', tabs: '', main: '' }; // the HTML on show
let waits = [];   // timers of a page still being prepared
/** Draw parts of the panel that changed; the keyboard stays on its control (gone: on the way back, or the page's title). */
function draw(next) {
  const at = focused();
  let moved = false;
  for (const [k, html] of Object.entries(next)) {
    if (html === shown[k]) continue;
    part[k].innerHTML = html;
    shown[k] = html;
    moved = true;
  }
  if (at && moved && !box.contains(document.activeElement)) (box.querySelector(at) || box.querySelector('.pr-back, .pr-title'))?.focus({ preventScroll: true });
}
/** Put a page on show, all at once. key: the place, page: its tab or the start page. */
function put(next, key, page) {
  waits.forEach(clearTimeout);
  part.main.classList.remove('pr-wait');
  part.main.removeAttribute('aria-busy');
  draw(next);
  const tabbed = !!next.tabs;
  for (const [a, v] of [['role', 'tabpanel'], ['aria-labelledby', `prTab-${page}`]]) { if (tabbed) part.main.setAttribute(a, v); else part.main.removeAttribute(a); }
  // another place, or another tab, starts at its top
  if (`${key}|${page}` !== lastKey) { lastKey = `${key}|${page}`; part.main.scrollTop = 0; box.parentElement.scrollTop = 0; }
}
/** Until the next page is ready the last one stays, dimmed after a moment, so nothing jumps when the election changes; for
 *  another place "Loading…" takes over when that takes longer. */
function wait(t, key, page) {
  waits.forEach(clearTimeout);
  const loading = () => { if (t === tok) { shown.main = ''; part.main.classList.remove('pr-wait'); part.main.innerHTML = '<div class="ph pr-ph" role="status" aria-label="Loading"><i></i><i></i><i></i></div>'; } };
  if (!shown.main) { loading(); waits = []; return; }
  waits = [setTimeout(() => { if (t === tok) { part.main.classList.add('pr-wait'); part.main.setAttribute('aria-busy', 'true'); } }, 180)];
  if (`${key}|${page}` !== lastKey) waits.push(setTimeout(loading, 500));
}

const SEAT = { ac: 'Vidhan Sabha seat', pc: 'Lok Sabha seat' };
export async function render() {
  if (!box) return;
  const t = ++tok;
  const st = CTX.S.get();
  const lens = lensOf(st);
  const nat = many() && lens.series?.nation ? lens : null;
  const e = nat ? null : barPref().e;
  const { sel } = st;
  // the place: in India also the state in view, which an election on the map can set without a selection
  const key = (comparing(st) ? 'each ' : '') + (nat ? `india${!st.hex && isCombo(sel) ? sel.id : ''}` : `${st.hex || ''}|${sel ? `${sel.level}:${sel.id}` : ''}|${model()?.state?.id ?? ''}`);
  onStart = !nat && !e;
  if (onStart) { put({ head: startHead, tabs: '', main: startPage() }, key, 'start'); return; }
  closedAt = null;
  // what the panel is about: a hexagon's seat, a seat (a Vidhan Sabha seat in a Lok Sabha election: its Lok Sabha seat),
  // a district, or the state
  let V;
  let place = '';
  const name = isCombo(sel) ? `${escName(unit(sel).name)}<small>${esc(statesOf(sel))}</small>` : '';
  if (nat && !st.hex && isCombo(sel)) {
    V = acrossView(sel, nat.year, nat);
    place = name;
  } else if (nat) {
    V = nationView(nat);
    const bySeat = nat.series.nation.fills.get(nat.year).length;   // coloured by seat result (data/seatfill.js)
    place = `All India<small>${onStates(nat.series.nation.parts.get(nat.year)?.length || 0)}${bySeat ? `, ${bySeat} by seat result` : ''}</small>`;
  } else if (st.hex) {
    const [seat, called] = await Promise.all([hexSeat(st.hex, e), findCell(st.hex).then((c) => (c ? nameOf(st.hex, c.s) : null)).catch(() => null)]);
    if (t !== tok) return;
    V = hexView(st.hex, e, seat);
    place = `${called ? esc(called.full) : 'Hexagon'}${st.hexes.length ? '<small>the hexagon added last</small>' : seat ? `<small>Hexagon in ${escName(unit(seat).name)}</small>` : ''}`;
  } else if (isCombo(sel)) {
    V = togetherView(sel, e);
    place = name;
  } else if (sel && ['ac', 'pc'].includes(sel.level)) {
    const seat = seatFor(sel, e);
    V = seatView(seat, e);
    place = `${escName(unit(seat).name)}<small>${esc(seat.from ? `Lok Sabha seat of ${seat.from.name}` : SEAT[seat.level])}</small>`;
  } else {
    const whole = !sel || sel.level === 'state';
    V = whole ? stateView(e) : districtView(e, sel);
    const where = sel ? unit(sel).name : (many() ? model().state?.name : U().state[0]?.name) || '';
    place = `${escName(where)}<small>${whole ? 'Whole state' : unit(sel).nod ? '' : 'District'}</small>`;
  }
  if (comparing(st)) {
    const el = e || { house: 'ge', year: nat.year, label: `Lok Sabha ${nat.year}` };
    if (several(st) === 'unit') { const all = togetherLine(sel); V = eachView(V, st, el, { hex: all, seats: all, more: all }); } else {
      const last = `Seat of the hexagon added last, ${place.split('<small>')[0]}`;
      V = eachView(V, st, el, nat ? { hex: 'All India' } : { seat: last, more: last });
      place = await hexesName(st);
      if (t !== tok) return;
    }
  }
  // an election without official results here yet, whose votes are on hexagons: its hexagons are what there is to show
  if (e && !e.el?.files && V.tabs.some(([id]) => id === 'hex')) {
    const { page: all } = V;
    V = { tabs: V.tabs.filter(([id]) => id === 'hex' || id === 'more'), page: async (id) => (await all(id)) + (id === 'hex' ? nothing(e) : '') };
  }
  const page = V.tabs.some(([id]) => id === tab) ? tab : V.tabs[0][0];
  draw({ head: mkHead(place), tabs: tabRow(V.tabs, page) }); // the switch answers at once, the page when its files are here
  wait(t, key, page);
  const html = await V.page(page).catch((x) => { console.error(x); return ''; });
  if (t !== tok) return;
  put({ tabs: tabRow(V.tabs, page), main: html }, key, page);
}

function onClick(ev) {
  const b = ev.target.closest('[data-psel],[data-pel],[data-pbym],[data-rn],[data-pback],[data-ph],[data-pstep],[data-pyears],[data-pyr],[data-pnat],[data-prtab],[data-pall],[data-phex]');
  if (!b || b.disabled) return;
  const { act, S } = CTX;
  const d = b.dataset;
  if (d.pback != null) { if (history.state?.ihx === 'election') history.back(); else close(); }
  else if (d.ph) setHouse(d.ph);
  else if (d.pstep) step(+d.pstep);
  else if (d.pyears != null) { if (yearsOpen()) closeYears(true); else openYears(); }
  else if (d.pyr) { const x = steps()?.list[+d.pyr]; closeYears(true); x?.pick(); }
  else if (d.prtab) setTab(d.prtab);
  else if (d.pall) { keepFold(`all-${d.pall}`, b.getAttribute('aria-expanded') !== 'true'); render(); }
  else if (d.pnat) { leaveStart(); if (across(S.get().sel)) S.set({ hex: null }); else if (S.get().sel || S.get().hex) act.clearSelection(); setNation(+d.pnat); }
  else if (d.phex) { S.set({ hexes: [], adding: '' }); act.goToHex(d.phex); } // this hexagon alone, no longer the list
  else if (d.psel) {
    const [l, id] = d.psel.split(':');
    if (id === '') return;
    leaveStart();
    if (l === 'state') toState(+id); else act.select(l, +id);
  } else if (d.pel) { leaveStart(); CTX.poc.bar.setElection(model().list[+d.pel]); }
  else if (d.pbym) { act.pickVar(d.pbym); const y = +d.y; if (Number.isFinite(y)) S.set({ year: y }); }
  else if (d.rn) { try { localStorage.setItem('indiahex.topn', d.rn); } catch { /* private mode */ } render(); }
}

/** The arrow keys inside the header's switch, its list of years and the tabs. */
function onKey(ev) {
  if (ev.altKey || ev.ctrlKey || ev.metaKey) return; // Alt and an arrow is the browser's own back and forward
  const a = ev.target;
  const d = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[ev.key] || 0;
  const side = ev.key === 'ArrowLeft' || ev.key === 'ArrowRight';
  const go = (xs, i) => { xs[Math.max(0, Math.min(xs.length - 1, i))]?.focus(); };
  if (a.closest('.pr-ylist')) {
    const xs = [...yearsOpen().children];
    if (ev.key === 'Escape') { ev.stopPropagation(); closeYears(true); } else if (ev.key === 'Tab') { closeYears(true); return; } else if (d) go(xs, xs.indexOf(a.closest('button')) + d);
    else if (ev.key === 'Home') go(xs, 0); else if (ev.key === 'End') go(xs, xs.length - 1); else return;
  } else if (a.closest('.pr-years')) {
    if (side) step(d); else if (ev.key === 'ArrowDown' && a.closest('[data-pyears]')) openYears(); else return;
  } else if (a.closest('.pr-house') && d) {
    const o = [...a.closest('.pr-house').children].find((x) => x !== a.closest('button'));
    o.focus();
    setHouse(o.dataset.ph);
  } else if (a.closest('.pr-tabs') && (side || ev.key === 'Home' || ev.key === 'End')) {
    const xs = [...a.closest('.pr-tabs').children];
    const i = xs.indexOf(a);
    const o = ev.key === 'Home' ? xs[0] : ev.key === 'End' ? xs[xs.length - 1] : xs[(i + d + xs.length) % xs.length];
    o.focus();
    setTab(o.dataset.prtab);
  } else return;
  ev.preventDefault();
}
