// Politics panel (right column): the election on the map bar for whatever is selected, in one order:
//   header       election (house and year), the place and what it is
//   who won      seat: winner in party colour, candidate, hold or gain, margin in votes and points, turnout
//                state, district, Lok Sabha seat in an Assembly election: leading party and the seats bar
//                hexagon: its own lead, then "In <seat>" with that seat's winner
//   hexagons led how many of the place's hexagons each party or alliance leads (hexled.js); not for one hexagon
//   party table  aggregates: Party | Seats | Seat share | Votes | Vote share | Swing (seats change under the seats)
//                seat: Party | Votes | Vote share | Swing · hexagon: Party | Vote share | Swing, then its split
//                between seats; each swing is against the house's previous election, shown only with its data
//   the rest     folded, opened from its header (kept for the visit): closest contests, top candidates, the seats or
//                segments here, all elections here, by-polls, alliances
// Also: by-poll rings on the map, and the seats a party did not contest in both elections of a swing (grey).
import { units, unit } from '../data/units.js';
import { findCell, values as hexRaw } from '../data/hexstore.js';
import { nameOf } from '../data/hexnames.js';
import { seriesById, markOf, lensOf } from '../lens.js';
import { esc, escName, compact } from '../scales.js';
import { load } from '../ui/results.js';
import { model, many, heldIn, homeState, partiesIn, readLens, HOUSE_NAME } from './model.js';
import { barPref } from './bar.js';
import * as HL from './hexled.js';

let CTX = null;
let box = null;
let tok = 0;
let lastKey = null;
const GREY = '#999999';
const contest = new Map(); // "<key>|<party>" -> {ac: Set, pc: Set}: seats the party did not contest in both elections

const U = () => units();
/** The units of a level the election on the bar is about: in India, those of the state in view. */
const mine = (level) => (many() ? U()[level].filter((x) => homeState(level, x) === model().state?.id) : U()[level]);
const n = (x) => (x == null ? '–' : Math.round(x).toLocaleString('en-IN'));
const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x.toFixed(d)}%`);
const marginPP = (u) => (u.m != null && u.tv ? (100 * u.m) / u.tv : u.mp);
const fileLevel = (e) => (e.house === 'ge' ? 'pc' : 'ac');
const colourOf = (f, p) => f?.colours?.[p] || GREY;
const pname = (p) => (p === 'IND' ? 'Independent' : p);
const tag = (f, p) => `<span class="pr-party"><i class="sw" style="background:${colourOf(f, p)}"></i>${esc(pname(p))}</span>`;
const fileOf = (e, level) => (e?.el?.files?.[level] ? load(e.el, level) : Promise.resolve(null));
const fmtDate = (d) => { const t = new Date(`${d}T00:00:00`); return Number.isFinite(t.getTime()) ? t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : esc(d); };

export function initPolitics(ctx) {
  CTX = ctx;
  const aside = document.getElementById('pocRight');
  aside.insertAdjacentHTML('beforeend', '<div class="pr-body" id="pocPolitics"></div>');
  box = aside.querySelector('#pocPolitics');
  aside.addEventListener('click', onClick);
  box.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!d.dataset?.fold) return;
    keepFold(d.dataset.fold, d.open);
    d.firstElementChild.setAttribute('aria-expanded', String(d.open));
  }, true);
  HL.initHexled(ctx, box, { open: foldOpen, keep: keepFold });
  ctx.S.on(['sel', 'hex', 'var', 'year', 'mode', 'from', 'booth'], () => { rings(); render(); });
  ctx.poc.onElection = () => render();
  ctx.poc.prepareSwing = prepareSwing;
  ctx.poc.swingReady = (e, p) => p === 'Others' || contest.has(`${e.key}|${p}`);
  ctx.poc.naAcs = (lens) => uncontested(lens)?.ac || null;
  ctx.poc.naUnit = (lens, level, u) => !!uncontested(lens)?.[level]?.has(u.id);
  ctx.poc.naText = (lens) => (uncontested(lens)?.ac.size ? 'No data, or not contested in both' : '');
  ctx.poc.renderPolitics = () => { rings(); render(); };
  rings();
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

/** A small ring on each seat that had a by-election, kept above the hexagons. */
function rings() {
  const m = CTX.view.map;
  const feats = bypolls().map(unitOfBypoll).filter((u) => u?.lp)
    .map((u) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: u.lp } }));
  const data = { type: 'FeatureCollection', features: feats };
  if (m.getSource('poc-bypoll')) { m.getSource('poc-bypoll').setData(data); if (m.getLayer('poc-bypoll')) m.moveLayer('poc-bypoll'); return; }
  if (!feats.length) return;
  m.addSource('poc-bypoll', { type: 'geojson', data });
  m.addLayer({ id: 'poc-bypoll', type: 'circle', source: 'poc-bypoll', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 5, 11, 9], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 2, 'circle-stroke-color': '#f0c47c' } });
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
const pts = (x) => `${x.toFixed(1)} pts`;
const cnt = (v) => (v >= 1e5 ? compact(v) : n(v));
const track = (share, colour) => `<span class="pr-t" aria-hidden="true"><i style="width:${Math.max(0.5, Math.min(100, share || 0)).toFixed(1)}%;background:${colour}"></i></span>`;
function bar(label, share, colour, votes = null) {
  return `<div class="pr-bar"><span class="pr-l">${label}</span>${track(share, colour)}<span class="pr-v">${pct(share)}</span><span class="pr-n">${votes != null ? n(votes) : ''}</span></div>`;
}
/** A party in a table: its code (Independents as IND), the full name on hover. */
const tagT = (f, p) => `<span class="pr-party${p.length > 7 ? ' pr-long' : ''}" title="${esc(f?.names?.[p] || pname(p))}"><i class="sw" style="background:${colourOf(f, p)}"></i>${esc(p)}</span>`;

/** A change: ▲ 4.2 (gain, green), ▼ 1.8 (loss, red), "new" for a party that did not stand last time, – without data. */
function chg(x, k = 1) {
  if (x === 'new') return '<span class="pr-sw pr-new">new</span>';
  if (x == null || !Number.isFinite(x)) return '<span class="pr-sw">–</span>';
  const r = Math.round(x * 10 ** k) / 10 ** k;
  if (!r) return `<span class="pr-sw">${(0).toFixed(k)}</span>`;
  return `<span class="pr-sw ${r > 0 ? 'up' : 'down'}">${r > 0 ? '▲' : '▼'} ${Math.abs(r).toFixed(k)}</span>`;
}
const swingHead = (p0) => `Swing vs ${esc(p0.short)}`;

/** A table with labelled columns: party first, numbers right-aligned. */
function table(cls, heads, rows) {
  return `<div class="pr-table ${cls}" role="table"><div class="pr-tr pr-th" role="row">${heads.map((h) => `<span role="columnheader">${h}</span>`).join('')}</div>${rows.join('')}</div>`;
}
const tr = (cells, cls = '') => `<div class="pr-tr${cls}" role="row">${cells.map((c, i) => `<span class="${i ? 'pr-tn' : 'pr-tp'}" role="cell">${c}</span>`).join('')}</div>`;

// sections fold from their header; the reader's choice is kept for the visit
const FOLD = 'indiahex.pocfold';
let folds = null;
function foldOpen(id, dflt) {
  if (!folds) { try { folds = JSON.parse(sessionStorage.getItem(FOLD) || '{}') || {}; } catch { folds = {}; } }
  return id in folds ? !!folds[id] : dflt;
}
function keepFold(id, open) {
  if (foldOpen(id, open) === open && id in folds) return;
  folds[id] = open;
  try { sessionStorage.setItem(FOLD, JSON.stringify(folds)); } catch { /* storage off */ }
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
  if (!f) return null;
  const seats = new Map(); const votes = new Map();
  let tv = 0; let e0 = 0; let vp = 0; let got = 0;
  for (const u of [...ids.map((id) => f.u?.[String(id)]), ...(whole ? Object.values(f.off || {}) : [])]) {
    if (!u || !u.w || !u.tv) continue;
    got++;
    seats.set(u.w, (seats.get(u.w) || 0) + 1);
    tv += u.tv; e0 += u.e || 0; vp += u.vp || 0;
    for (const [p, v] of u.p || []) if (v != null) votes.set(p, (votes.get(p) || 0) + v);
  }
  return { f, seats, votes, tv, turnout: e0 ? (100 * vp) / e0 : null, got };
}

/** The previous election of the same house on the same seat map, for changes. */
const prevOf = (e) => (e.prev && e.prev.el?.seat_map === e.el?.seat_map ? e.prev : null);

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
  if (!t || !t.got) return null;
  const hasV = t.votes.size > 0 && t.tv > 0;
  const vsh = (x, p) => (x && x.tv ? (100 * (x.votes.get(p) || 0)) / x.tv : null);
  const names = new Set([...t.seats.keys(), ...(hasV ? [...t.votes].filter(([, v]) => v > 0).map(([p]) => p) : [])]);
  const main = [...names].filter((p) => p !== 'Others' && ((t.seats.get(p) || 0) > 0 || (hasV && vsh(t, p) >= 1)));
  main.sort((a, b) => (t.seats.get(b) || 0) - (t.seats.get(a) || 0) || (t.votes.get(b) || 0) - (t.votes.get(a) || 0));
  const rest = [...names].filter((p) => !main.includes(p));
  return { e, p0, t, t0, hasV, vsh, main, rest };
}
const wonBy = (A) => A.main.map((p) => [p, A.t.seats.get(p) || 0]).filter(([, k]) => k > 0);

/** The leading party, the seats bar (a majority mark for a whole house) and turnout. */
function aggSummary(A, { majority = false, segs = false } = {}) {
  const { t } = A;
  const won = wonBy(A);
  const [a, b] = won;
  const what = segs ? 'Assembly segments' : 'seats';
  let lead = '';
  if (a && b && a[1] === b[1]) lead = `<div class="pr-lead">Tied: ${tag(t.f, a[0])} <b>${a[1]}</b> · ${tag(t.f, b[0])} <b>${b[1]}</b></div>`;
  else if (a) lead = `<div class="pr-lead">${tag(t.f, a[0])}<span>${segs ? 'led' : 'won'} <b>${a[1]}</b> of ${t.got} ${what}</span></div>`;
  const maj = majority ? Math.floor(t.got / 2) + 1 : 0;
  const xs = [];
  if (maj) xs.push(['Majority', String(maj), 'seats']);
  if (t.turnout != null) xs.push(['Turnout', pct(t.turnout)]);
  return `<section class="pr-sum">${lead}${stack(t.f, won, maj, t.got)}${facts(xs)}</section>`;
}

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
const ptCard = (title, body) => `<section class="pr-card pr-pt"><div class="pr-h"><span>${title}</span></div>${body}</section>`;
const aggCard = (A, segs = false) => ptCard(`${segs ? 'Leads' : 'Seats'}${A.hasV ? ' and votes' : ''} by party`, aggTable(A, segs));

async function closest(e, level, ids, k = 5) {
  const f = await fileOf(e, level);
  if (!f) return '';
  const rows = ids.map((id) => ({ id, u: f.u?.[String(id)] })).filter((x) => x.u && x.u.w && Number.isFinite(marginPP(x.u)))
    .sort((a, b) => marginPP(a.u) - marginPP(b.u)).slice(0, k);
  return rows.map(({ id, u }) => `<button class="pr-row" data-psel="${level}:${id}"><span class="pr-nm">${escName(U()[level][id].name)}</span>${tag(f, u.w)}<span class="pr-m">${u.m != null ? `${n(u.m)} votes` : pts(marginPP(u))}</span></button>`).join('');
}

/** Seats of a set, by number, each with its winner (or leader) and margin. */
async function seatList(e, level, ids) {
  const f = await fileOf(e, level);
  if (!f) return '';
  const rows = ids.map((id) => ({ id, u: f.u?.[String(id)], x: U()[level][id] })).filter((r) => r.u?.w && r.x)
    .sort((a, b) => (a.x.no ?? 0) - (b.x.no ?? 0));
  return rows.map(({ id, u, x }) => `<button class="pr-row" data-psel="${level}:${id}"><span class="pr-nm">${escName(x.name)}</span>${tag(f, u.w)}<span class="pr-m">${u.m != null ? n(u.m) : Number.isFinite(marginPP(u)) ? pts(marginPP(u)) : ''}</span></button>`).join('');
}

/** A seat's winners election by election (an AC in a Lok Sabha election: the party leading its segment). */
async function history(sel) {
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
  return bs.length ? fileOf(e, sel.level).then((f) => section(id, 'By-poll', bs.map((b) => bypollRow(b, f)).join(''), false, fmtDate(bs[bs.length - 1].date))) : Promise.resolve('');
}

/** A seat (an Assembly seat in a Lok Sabha election: its Lok Sabha seat). */
async function seatView(sel, e) {
  const out = [];
  const q = HL.ask(e, sel.level, sel.id);
  if (sel.level === 'pc' && e.house === 'ae') {
    const ids = acsOf(sel.id);
    const [A, list, hist] = await Promise.all([aggregate(e, 'ac', ids), seatList(e, 'ac', ids), history(sel), HL.ready(q)]);
    out.push(A ? aggSummary(A) : '', HL.card(q), A ? aggCard(A) : '');
    out.push(section('acs', 'Assembly seats here', list, false, 'margin'), section('hist', 'All elections here', hist, false));
    return out.join('');
  }
  const pcIds = sel.level === 'pc' ? acsOf(sel.id) : null;
  const [R, A, list, hist, byp] = await Promise.all([seatResult(e, sel), pcIds ? aggregate(e, 'ac', pcIds) : null,
    pcIds ? seatList(e, 'ac', pcIds) : '', history(sel), bypollSection(sel, e), HL.ready(q)]);
  if (R) {
    const won = A ? wonBy(A) : [];
    const segs = won.length ? `<div class="pr-segl"><div class="pr-sum-k">Assembly segments led</div>${stack(A.t.f, won)}<div class="pr-keys">${won.map(([p, k]) => `<span>${tag(A.t.f, p)} <b>${k}</b></span>`).join('')}</div></div>` : '';
    out.push(`<section class="pr-sum">${winnerBlock(R)}${segs}</section>`);
  } else out.push(`<p class="pr-none">No result here for ${esc(e.label)}.</p>`);
  out.push(HL.card(q));
  // the variable on the map read from the seat's hexagons (seathex.js keeps this line current)
  if (sel.level === 'ac' && !sel.from) { const line = CTX.poc.seatHex?.line?.() || ''; out.push(`<div class="pr-shx" id="pocShxLine"${line ? '' : ' hidden'}>${line}</div>`); }
  if (R) out.push(ptCard('Votes by party', seatTable(R)), section('cand', R.f.agg ? 'Top parties' : 'Top candidates', candidates(R), false));
  out.push(section('segs', 'Assembly segments', list, false, 'lead, margin'), section('hist', 'All elections here', hist, false), byp);
  if (R) out.push(section('ally', 'Alliances', alliances(R), false));
  return out.join('');
}

// ---- a hexagon: its own lead and party shares, its split between seats, then its seat ------------------------
async function hexData(h3id, e) {
  const c = await findCell(h3id).catch(() => null);
  if (!c) return null;
  const cs = { res: c.res, n: 1, parts: [{ c: c.chunk, idx: [c.i], at: 0, n: 1 }] };
  const M = model();
  const p0 = e.prev;
  const has = (s, y) => y != null && (s.res_years?.[String(c.res)] || []).includes(y);
  const parties = partiesIn(e).map((p) => ({ p, s: M.hexShare[e.house].get(p) })).filter((x) => x.s && has(x.s, e.year));
  const read = (s, y) => hexRaw(cs, s, y).then((v) => (v ? v[0] : NaN)).catch(() => NaN);
  const [now, then] = await Promise.all([
    Promise.all(parties.map((x) => read(x.s, e.year))),
    Promise.all(parties.map((x) => (has(x.s, p0?.year) ? read(x.s, p0.year) : NaN))),
  ]);
  const rows = parties.map((x, i) => ({ ...x, v: now[i], v0: then[i] })).filter((x) => Number.isFinite(x.v));
  // a swing column only when the hexagon has figures for the previous election of the house
  const swing = !!p0 && rows.some((x) => Number.isFinite(x.v0));
  const split = c.res === 8 ? await CTX.poc.splitOf?.(h3id) : null;
  return { c, rows, swing, p0, split, year: e.year, name: await nameOf(h3id, c.s) };
}

/** The hexagon's own lead, then "In <seat>" with that seat's winner. */
function hexSummary(H, f, R, seat) {
  const ps = (H?.rows || []).filter((x) => x.p !== 'Others' && x.v > 0).sort((a, b) => b.v - a.v);
  const [a, b] = ps;
  const mk = (H?.rows || []).map((x) => markOf(x.s, H.year)).find(Boolean) || '';   // e.g. 2013*: India Hex's estimate
  const own = a ? `<div class="pr-win" style="--pc:${colourOf(f, a.p)}"><div class="pr-win-n">${tag(f, a.p)}<span class="pr-win-v">${pct(100 * a.v)}</span></div>
    <div class="pr-win-p"><span>leads here${esc(mk)}${b ? ` by <b>${pts(100 * (a.v - b.v))}</b> over` : ''}</span>${b ? tag(f, b.p) : ''}</div></div>` : '';
  const in_ = R ? `<div class="pr-sum-k${own ? ' pr-sum-k2' : ''}">In <button class="pr-in" data-psel="${seat.level}:${seat.id}">${escName(unit(seat).name)}</button></div>${winnerBlock(R)}` : '';
  return own || in_ ? `<section class="pr-sum">${own}${in_}</section>` : '';
}

/** Party | Vote share | Swing for the hexagon, then its split between seats. */
function hexCard(H, f, e) {
  if (!H) return '';
  const a = H.c.a >= 0 ? U().ac[H.c.a] : null;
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
  return `<section class="pr-card pr-hexc"><div class="pr-h"><span>This hexagon</span><small>${H.name ? esc(H.name.full) : `H${H.c.res}${a ? ` · ${escName(a.name)}` : ''}`}</small></div>${tbl}
    ${gone.length ? `<p class="pr-absent">Did not contest: ${gone.map(esc).join(', ')} (contested ${esc(H.p0.label)})</p>` : ''}${ms ? `<p class="pr-absent pr-mark">${esc(`${mk(e.year) || mk(H.p0?.year)} ${ms.mark_note || ''}`)}</p>` : ''}${sp}</section>`;
}

async function hexView(h3id, e, seat) {
  const [H, f, R, hist, byp] = await Promise.all([hexData(h3id, e), fileOf(e, fileLevel(e)), seat ? seatResult(e, seat) : null,
    seat ? history(seat) : '', seat ? bypollSection(seat, e, 'h-byp') : '']);
  const out = [hexSummary(H, f, R, seat), hexCard(H, f, e)];
  if (seat && R) {
    const name = escName(unit(seat).name);
    out.push(section('h-seat', `${name}: votes by party`, seatTable(R), false), section('h-cand', 'Top candidates', candidates(R), false));
  }
  out.push(section('h-hist', 'All elections here', hist, false), byp);
  return out.join('');
}

// ---- the whole state and a district ---------------------------------------------------------------------
async function stateView(e) {
  const lvl = fileLevel(e);
  const all = mine(lvl).map((x) => x.id);
  const bs = bypolls().filter((b) => b.house === e.house);
  const q = HL.ask(e, 'state', many() ? model().state?.id : 0);
  const [A, cl, f] = await Promise.all([aggregate(e, lvl, all, true), closest(e, lvl, all), fileOf(e, lvl), HL.ready(q)]);
  const bl = bs.map((b) => { const bu = unitOfBypoll(b); return `<button class="pr-row" data-psel="${b.level}:${bu ? bu.id : ''}"${bu ? '' : ' disabled'}><span class="pr-nm">${bu ? escName(bu.name) : esc(b.unit)}</span>${tag(f, b.winner)}<span class="pr-m">${fmtDate(b.date)}</span></button>`; }).join('');
  if (A) CTX.poc.bar?.lead(e, wonBy(A)[0]?.[0]);
  // a majority mark only for a whole house: an Assembly of one state (the POC marks its Lok Sabha seats too)
  const majority = !many() || (e.house === 'ae' && mine('ac').length === Object.keys(f?.u || {}).length);
  const off = Object.values(f?.off || {}).filter((u) => u.w);
  const offLine = off.map((u) => `<p class="pr-none">Seat ${u.no}, ${escName(u.n)} (won by ${tag(f, u.w)}), has no area on the map; it is counted above.</p>`).join('');
  return [A ? aggSummary(A, { majority }) + offLine : `<p class="pr-none">No result here for ${esc(e.label)}.</p>`, HL.card(q), A ? aggCard(A) : '', section('close', 'Closest contests', cl, false, 'margin'),
    section('bypolls', 'By-polls', bl, false, String(bs.length))].join('');
}

async function districtView(e, sel) {
  const acs = U().ac.filter((a) => a.d === sel.id).map((a) => a.id);
  const segs = e.house === 'ge';
  const q = HL.ask(e, 'district', sel.id);
  const [A, cl, list] = await Promise.all([aggregate(e, 'ac', acs), closest(e, 'ac', acs), seatList(e, 'ac', acs), HL.ready(q)]);
  return [A ? aggSummary(A, { segs }) : '', HL.card(q), A ? aggCard(A, segs) : '', section('close', 'Closest contests', cl, false, 'margin'),
    section('dacs', segs ? 'Assembly segments here' : 'Assembly seats here', list, false, segs ? 'lead, margin' : 'margin')].join('');
}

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

/** India: the all-India Lok Sabha maps (data/nation.js): with one on the map its hexagons led; one button per year and,
 *  with one on the map, its layers. */
function nationSection() {
  const lead = seriesById('in_ge_lead');
  if (!lead?.nation) return { head: '', body: '' };
  const lens = lensOf(CTX.S.get());
  const on = lens.series?.nation ? lens : null;
  const n = (y) => lead.nation.parts.get(y)?.length || 0;
  const states = (k) => `${k} state${k === 1 ? '' : 's'} on hexagons`;
  const years = lead.years.map((y) => `<button class="pr-row${on?.year === y ? ' on' : ''}" data-pbym="${on ? on.id : lead.id}" data-y="${y}" aria-pressed="${on?.year === y}"><span class="pr-nm">${on?.year === y ? '<b>' : ''}Lok Sabha ${y}${on?.year === y ? '</b>' : ''}</span><span class="pr-m">${states(n(y))}</span></button>`).join('');
  let body = `${on ? HL.card(HL.askIndia(on.year)) : ''}${section('ls-all', 'Lok Sabha, all India', years)}`;
  if (on) {
    // the layers of the year on the map: leads and votes, then the vote shares the most states have
    const all = model().cfg.variables.filter((s) => s.nation && s.years.includes(on.year));
    const k = (s) => s.nation.parts.get(on.year)?.length || 0;
    const fixed = ['in_ge_lead', 'in_ge_bloc_lead', 'in_ge_votes'].map(seriesById).filter((s) => s && s.years.includes(on.year));
    const shares = all.filter((s) => !fixed.includes(s)).sort((a, b) => k(b) - k(a) || a.label.localeCompare(b.label));
    const row = (s) => `<button class="pr-row${s.id === on.id ? ' on' : ''}" data-pbym="${s.id}" data-y="${on.year}" aria-pressed="${s.id === on.id}"><span class="pr-nm">${s.id === on.id ? `<b>${esc(s.label)}</b>` : esc(s.label)}</span><span class="pr-m">${states(k(s))}</span></button>`;
    body += section('ls-layers', `On the map, ${on.year}`, [...fixed, ...shares].map(row).join(''), true, `${fixed.length + shares.length} layers`);
  }
  const head = on ? `<header class="pr-head"><div class="pr-k">Politics</div><h2 class="pr-title">Lok Sabha <em>${on.year}</em></h2>
    <div class="pr-place">All India<small>${esc(states(n(on.year)))}; other states are not shaded</small></div></header>` : '';
  return { head, body };
}

/** India without a state in view, or with one that has no results yet: the states to choose from. */
function noElection() {
  const M = model();
  const R = M.cfg.results?.elections || [];
  const maps = new Set(M.cfg.variables.filter((s) => s.menu?.[0] === 'Elections' && s.menu.length === 3).flatMap((s) => s.states || []));
  const row = (u) => {
    const k = R.filter((e) => heldIn(e, u.key)).length;
    return k ? `<button class="pr-row" data-psel="state:${u.id}"><span class="pr-nm">${escName(u.name)}</span><span class="pr-m">${k} election${k > 1 ? 's' : ''}</span></button>` : '';
  };
  const st = [...U().state].sort((a, b) => a.name.localeCompare(b.name));
  const nat = M.state ? { head: '', body: '' } : nationSection();
  return `${nat.head || `<header class="pr-head"><div class="pr-k">Politics</div><h2 class="pr-title">${M.state ? escName(M.state.name) : 'Choose a state'}</h2>
    <div class="pr-place">${M.state ? 'No election results here yet. Choose another state.' : 'Its Assembly and Lok Sabha elections open here and on the map.'}</div></header>`}
    ${nat.body}
    ${section('st-hex', 'Votes on hexagons', st.filter((u) => maps.has(u.key)).map(row).join(''))}
    ${section('st-res', 'Seat results only', st.filter((u) => !maps.has(u.key)).map(row).join(''))}`;
}

/** The focused control of the panel as a selector, to find it again after the panel is drawn anew. */
function focused() {
  const a = document.activeElement;
  if (!a || !box.contains(a)) return '';
  if (a.matches('summary')) return `[data-fold="${a.parentElement.dataset.fold}"] > summary`;
  return Object.entries(a.dataset).map(([k, v]) => `[data-${k}${v ? `="${CSS.escape(v)}"` : ''}]`).join('');
}

let shown = '';   // the HTML on show
let waits = [];   // timers of a panel still being prepared
/** Put the panel on show, all at once. */
function put(html, key) {
  waits.forEach(clearTimeout);
  box.classList.remove('pr-wait');
  box.removeAttribute('aria-busy');
  if (html !== shown) {
    const at = focused();
    box.innerHTML = html;
    shown = html;
    if (at) box.querySelector(at)?.focus({ preventScroll: true });
  }
  // another place starts at the top of the panel
  if (key !== lastKey) { lastKey = key; box.parentElement.scrollTop = 0; }
}
/** Until the next panel is ready the last one stays, dimmed after a moment, so nothing jumps when the election changes; for
 *  another place its own header and "Loading…" take over when that takes longer. */
function wait(t, key, head) {
  waits.forEach(clearTimeout);
  const loading = () => { if (t === tok) { shown = ''; box.classList.remove('pr-wait'); box.innerHTML = `${head()}<div class="ph pr-ph" role="status" aria-label="Loading"><i></i><i></i><i></i></div>`; } };
  if (!shown) { loading(); waits = []; return; }
  waits = [setTimeout(() => { if (t === tok) { box.classList.add('pr-wait'); box.setAttribute('aria-busy', 'true'); } }, 180)];
  if (key !== lastKey) waits.push(setTimeout(loading, 500));
}

export async function render() {
  if (!box) return;
  const t = ++tok;
  const st = CTX.S.get();
  const e = barPref().e;
  const sel = st.sel;
  // the place: in India also the state in view, which an election on the map can set without a selection
  const key = `${st.hex || ''}|${sel ? `${sel.level}:${sel.id}` : ''}|${model()?.state?.id ?? ''}`;
  if (!e) {
    const nat = many() && !model().state ? lensOf(st) : null;
    if (nat?.series?.nation) { await HL.ready(HL.askIndia(nat.year)); if (t !== tok) return; }
    put(many() ? noElection() : '', key);
    return;
  }
  const one = (l) => CTX.cfg.boundaries.levels[l]?.one || '';
  // what the panel is about: a hexagon's seat, a seat (an Assembly seat in a Lok Sabha election: its Lok Sabha seat),
  // a district, or the state
  let seat = null;
  let place = '';
  const mkHead = (pl) => `<header class="pr-head"><div class="pr-k">Politics</div><h2 class="pr-title">${esc(HOUSE_NAME[e.house])} <em>${e.year}</em></h2>
    <div class="pr-place">${pl}</div></header>`;
  if (st.hex) {
    wait(t, key, () => mkHead(place || 'This hexagon'));
    seat = await hexSeat(st.hex, e);
    if (t !== tok) return;
    if (seat) place = `Hexagon in ${escName(unit(seat).name)}<small>${esc(one(seat.level))}</small>`;
  } else if (sel && ['ac', 'pc'].includes(sel.level)) {
    seat = seatFor(sel, e);
    place = `${escName(unit(seat).name)}<small>${esc(seat.from ? `Lok Sabha seat that ${seat.from.name} lies in` : one(seat.level))}</small>`;
  }
  if (!place) {
    const where = sel && !st.hex ? unit(sel).name : (many() ? model().state?.name : U().state[0]?.name) || '';
    place = `${escName(where)}<small>${esc(!sel || st.hex || sel.level === 'state' ? 'Whole state' : unit(sel).nod ? '' : one(sel.level))}</small>`;
  }
  if (!st.hex) wait(t, key, () => mkHead(place));
  let body = Promise.resolve('');
  if (st.hex) body = hexView(st.hex, e, seat);
  else if (seat) body = seatView(seat, e);
  else if (!sel || sel.level === 'state') body = stateView(e);
  else if (sel.level === 'district') body = districtView(e, sel);
  const html = await body.catch((x) => { console.error(x); return ''; });
  if (t !== tok) return;
  put(mkHead(place) + html, key);
}

function onClick(ev) {
  const b = ev.target.closest('[data-psel],[data-pel],[data-pbym],[data-rn]');
  if (!b || b.disabled) return;
  const { act, S } = CTX;
  if (b.dataset.psel) {
    const [l, id] = b.dataset.psel.split(':');
    if (id !== '') act.select(l, +id);
  } else if (b.dataset.pel) CTX.poc.bar.setElection(model().list[+b.dataset.pel]);
  else if (b.dataset.pbym) { act.pickVar(b.dataset.pbym); const y = +b.dataset.y; if (Number.isFinite(y)) S.set({ year: y }); }
  else if (b.dataset.rn) { try { localStorage.setItem('indiahex.topn', b.dataset.rn); } catch { /* private mode */ } render(); }
}
