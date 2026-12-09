// Politics cards (Karnataka POC, right column): the election on the map bar for whatever is selected.
//   state / district   seats won by party with the change since the house's previous election, vote share,
//                      turnout, the closest contests, by-polls
//   seat (AC or PC)    its winners election by election, the official result card (ui/results.js), by-poll row
//   hexagon            the party shares estimated for it, how it splits between seats, then its seat's cards
// Also: by-poll rings on the map, and the seats a party did not contest in both elections of a swing (grey).
import { units, unit } from '../data/units.js';
import { findCell, values as hexRaw } from '../data/hexstore.js';
import { lensOf, seriesById } from '../lens.js';
import { esc, escName, compact } from '../scales.js';
import { load, resultsBlock } from '../ui/results.js';
import { model, seriesFor, partiesIn, readLens, HOUSE_NAME } from './model.js';
import { barPref } from './bar.js';

let CTX = null;
let box = null;
let tok = 0;
const GREY = '#999999';
const contest = new Map(); // "<key>|<party>" -> {ac: Set, pc: Set}: seats the party did not contest in both elections

const U = () => units();
const n = (x) => (x == null ? '–' : Math.round(x).toLocaleString('en-IN'));
const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x.toFixed(d)}%`);
const sgn = (x) => (x > 0 ? '+' : x < 0 ? '−' : '±');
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
  for (const x of U()[level]) if (!ran(f1, x.id) || !ran(f0, x.id)) out[level].add(x.id);
  if (level === 'pc') for (const a of U().ac) if (out.pc.has(a.pc)) out.ac.add(a.id);
  contest.set(`${e.key}|${party}`, out);
}

// ---- by-polls ---------------------------------------------------------------------------------------
const bypolls = () => (Array.isArray(CTX.cfg.bypolls) ? CTX.cfg.bypolls : []);
const unitOfBypoll = (b) => U()[b.level]?.find((u) => u.key === b.unit) || null;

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
function bar(label, share, colour, votes = null, extra = '') {
  return `<div class="pr-bar"><span class="pr-l">${label}</span><span class="pr-t"><i style="width:${Math.max(0.5, Math.min(100, share || 0)).toFixed(1)}%;background:${colour}"></i></span><span class="pr-v">${pct(share)}</span>${extra || (votes != null ? `<span class="pr-n">${n(votes)}</span>` : '<span class="pr-n"></span>')}</div>`;
}

/** Seats won (or segments led) by party over a set of units, with votes summed; null without a file. */
async function tally(e, level, ids) {
  const f = await fileOf(e, level);
  if (!f) return null;
  const seats = new Map(); const votes = new Map();
  let tv = 0; let e0 = 0; let vp = 0; let got = 0;
  for (const id of ids) {
    const u = f.u?.[String(id)];
    if (!u || !u.w || !u.tv) continue;
    got++;
    seats.set(u.w, (seats.get(u.w) || 0) + 1);
    tv += u.tv; e0 += u.e || 0; vp += u.vp || 0;
    for (const [p, v] of u.p || []) if (v != null) votes.set(p, (votes.get(p) || 0) + v);
  }
  return { f, seats, votes, tv, turnout: e0 ? (100 * vp) / e0 : null, n: ids.length, got };
}

/** The previous election of the same house on the same seat map, for changes. */
const prevOf = (e) => (e.prev && e.prev.el?.seat_map === e.el?.seat_map ? e.prev : null);

/** Parties with votes last time (1% or more) and none this time: one quiet line, never a 0.0% row. */
function absentLine(t, t0, e) {
  if (!t0 || !t0.tv || !t.votes.size) return '';
  const gone = [...t0.votes].filter(([p, v]) => p !== 'Others' && p !== 'IND' && (100 * v) / t0.tv >= 1 && !(t.votes.get(p) > 0)).map(([p]) => pname(p));
  return gone.length ? `<p class="pr-absent">Did not contest: ${gone.map(esc).join(', ')} (contested ${esc(e.prev.label)})</p>` : '';
}

/** One party table: seats, seat share, votes and vote share (votes only where the data has party votes), with the
 *  change since the previous election of the same house; sorted by seats, then votes. */
async function tallyBlock(e, level, ids, what) {
  const p0 = prevOf(e);
  const [t, t0] = await Promise.all([tally(e, level, ids), p0 ? tally(p0, level, ids) : null]);
  if (!t || !t.got) return '';
  const hasV = t.votes.size > 0 && t.tv > 0;
  const vsh = (x, p) => (x && x.tv ? (100 * (x.votes.get(p) || 0)) / x.tv : null);
  const names = new Set([...t.seats.keys(), ...(hasV ? [...t.votes].filter(([, v]) => v > 0).map(([p]) => p) : [])]);
  const main = [...names].filter((p) => p !== 'Others' && ((t.seats.get(p) || 0) > 0 || (hasV && vsh(t, p) >= 1)));
  main.sort((a, b) => (t.seats.get(b) || 0) - (t.seats.get(a) || 0) || (t.votes.get(b) || 0) - (t.votes.get(a) || 0));
  const restP = [...names].filter((p) => !main.includes(p));
  const sum = (m, ps) => ps.reduce((s, p) => s + (m.get(p) || 0), 0);
  const d = (x, k = 0, unit = '') => (x == null || !Number.isFinite(x) ? '' : `<small class="pr-d ${x > 0 ? 'up' : x < 0 ? 'down' : ''}">${x ? `${sgn(x)}${Math.abs(x).toFixed(k)}${unit}` : '±0'}</small>`);
  const row = (label, k, v, k0, sh, sh0, cls = '') => `<div class="pr-tr${cls}"><span class="pr-tp">${label}</span>
    <span class="pr-tn"><b>${k}</b>${t0 ? d(k0 == null ? null : k - k0) : ''}</span><span class="pr-tn">${pct((100 * k) / t.got)}</span>
    ${hasV ? `<span class="pr-tn">${v >= 1e5 ? compact(v) : n(v)}</span><span class="pr-tn"><b>${pct(sh)}</b>${t0 && sh0 != null ? d(sh - sh0, 1) : ''}</span>` : ''}</div>`;
  const rows = main.map((p) => {
    const had = t0 && (t0.votes.get(p) > 0 || t0.seats.has(p));
    return row(tag(t.f, p), t.seats.get(p) || 0, t.votes.get(p) || 0, t0 ? (had ? t0.seats.get(p) || 0 : null) : null, vsh(t, p), had && t0?.tv ? vsh(t0, p) : null);
  });
  if (restP.length) {
    const r0 = t0 ? [...new Set([...t0.seats.keys(), ...t0.votes.keys()])].filter((p) => !main.includes(p)) : [];
    rows.push(row('Others', sum(t.seats, restP), sum(t.votes, restP), t0 ? sum(t0.seats, r0) : null, hasV ? (100 * sum(t.votes, restP)) / t.tv : null, t0?.tv ? (100 * sum(t0.votes, r0)) / t0.tv : null, ' pr-tr-o'));
  }
  const order = main.map((p) => [p, t.seats.get(p) || 0]).filter(([, k]) => k > 0);
  const stack = `<div class="pr-stack">${order.map(([p, k]) => `<i style="flex:${k};background:${colourOf(t.f, p)}" title="${esc(pname(p))}: ${k}"></i>`).join('')}</div>`;
  const headRow = `<div class="pr-tr pr-th"><span>Party</span><span>Seats</span><span>Seat share</span>${hasV ? '<span>Votes</span><span>Vote share</span>' : ''}</div>`;
  return `<section class="pr-card"><div class="pr-h"><span>${esc(what)}</span><small>${t.got} of ${t.n}</small></div>${stack}
    <div class="pr-table${hasV ? '' : ' pr-table-nv'}">${headRow}${rows.join('')}</div>
    ${t0 ? `<div class="pr-since">Small figures: change since ${esc(p0.label)} (seats, and vote share in points)</div>` : ''}${absentLine(t, t0, e)}
    ${t.turnout != null ? `<div class="pr-kv">Turnout <b>${pct(t.turnout)}</b></div>` : ''}</section>`;
}

async function closest(e, level, ids, k = 5) {
  const f = await fileOf(e, level);
  if (!f) return '';
  const rows = ids.map((id) => ({ id, u: f.u?.[String(id)] })).filter((x) => x.u && x.u.w && Number.isFinite(marginPP(x.u)))
    .sort((a, b) => marginPP(a.u) - marginPP(b.u)).slice(0, k);
  if (!rows.length) return '';
  return `<section class="pr-card"><div class="pr-h"><span>Closest contests</span><small>margin</small></div>
    ${rows.map(({ id, u }) => `<button class="pr-row" data-psel="${level}:${id}"><span class="pr-nm">${escName(U()[level][id].name)}</span>${tag(f, u.w)}<span class="pr-m">${u.m != null ? `${n(u.m)} votes` : `${marginPP(u).toFixed(1)} pp`}</span></button>`).join('')}</section>`;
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
  return `<section class="pr-card"><div class="pr-h"><span>Every election here</span></div>
    <div class="pr-hist">${xs.map(({ e, f, w }) => `<button class="pr-hx${e === cur ? ' on' : ''}" data-pel="${e.i}" title="${esc(e.label)}: ${esc(pname(w))}"><i style="background:${colourOf(f, w)}"></i><span class="pr-hy">${e.short}</span><span class="pr-hp">${esc(w)}</span></button>`).join('')}</div></section>`;
}

/** The party shares estimated for one hexagon in the election, and its split between seats. */
async function hexCard(h3id, e) {
  const c = await findCell(h3id).catch(() => null);
  if (!c) return '';
  const cs = { res: c.res, n: 1, parts: [{ c: c.chunk, idx: [c.i] }] };
  const M = model();
  const f = await fileOf(e, fileLevel(e));
  const parties = partiesIn(e).map((p) => ({ p, s: M.hexShare[e.house].get(p) })).filter((x) => x.s && (x.s.res_years?.[String(c.res)] || []).includes(e.year));
  const vals = await Promise.all(parties.map((x) => hexRaw(cs, x.s, e.year).then((v) => (v ? v[0] : NaN)).catch(() => NaN)));
  const rows = parties.map((x, i) => ({ ...x, v: vals[i] })).filter((x) => Number.isFinite(x.v));
  const split = c.res === 8 ? await CTX.poc.splitOf?.(h3id) : null;
  const a = c.a >= 0 ? U().ac[c.a] : null;
  const body = rows.length
    ? `<div class="pr-bars">${rows.map((x) => bar(x.p === 'Others' ? 'Others' : tag(f, x.p), 100 * x.v, x.p === 'Others' ? 'var(--ink-3)' : colourOf(f, x.p))).join('')}</div>`
    : `<p class="pr-none">No hexagon figures for ${esc(e.label)}.</p>`;
  const sp = split?.length > 1 ? `<div class="pr-split"><span>Split between seats</span>${split.map(([no, pm]) => { const u = U().ac.find((x) => x.no === no); return `<button class="pr-row" data-psel="ac:${u ? u.id : ''}"${u ? '' : ' disabled'}><span class="pr-nm">${u ? escName(u.name) : `AC ${no}`}</span><span class="pr-m">${Math.round(pm / 10)}%</span></button>`; }).join('')}</div>` : '';
  return `<section class="pr-card pr-hexc"><div class="pr-h"><span>This hexagon</span><small>H${c.res}${a ? ` · ${escName(a.name)}` : ''}</small></div>${body}${sp}</section>`;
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

/** A seat's cards, as the seat view shows them. */
function seatParts(sel, st, e, withShx) {
  const parts = [];
  if (withShx && sel.level === 'ac') { const line = CTX.poc.seatHex?.line?.() || ''; parts.push(Promise.resolve(`<div class="pr-shx" id="pocShxLine"${line ? '' : ' hidden'}>${line}</div>`)); }
  parts.push(history(sel));
  const s1 = { ...st, sel: { level: sel.level, id: sel.id } };
  const lens = lensOf({ ...s1, var: e.seats || st.var, year: e.year, mode: 'value' });
  parts.push(e.seats ? resultsBlock({ ...s1, var: e.seats }, lens) : Promise.resolve(''));
  if (sel.level === 'pc') parts.push(tallyBlock(e, 'ac', U().ac.filter((a) => a.pc === sel.id).map((a) => a.id), e.house === 'ae' ? 'Assembly seats in this constituency' : 'Assembly segments led'));
  const p0 = prevOf(e);
  if (p0) parts.push(Promise.all([tally(e, sel.level, [sel.id]), tally(p0, sel.level, [sel.id])]).then(([x, x0]) => (x && x0 ? absentLine(x, x0, e) : '')));
  const u = unit(s1.sel);
  const bs = bypolls().filter((b) => b.level === sel.level && unitOfBypoll(b) === u);
  if (bs.length) parts.push(fileOf(e, sel.level).then((f) => bs.map((b) => bypollRow(b, f)).join('')));
  return parts;
}

export async function render() {
  if (!box) return;
  const t = ++tok;
  const st = CTX.S.get();
  const e = barPref().e;
  if (!e) { box.innerHTML = ''; return; }
  const one = (l) => CTX.cfg.boundaries.levels[l]?.one || '';
  // what the panel is about: a hexagon's seat, a seat (an Assembly seat in a Lok Sabha election: its Lok Sabha seat),
  // a district, or the state
  let seat = null;
  let place = '';
  const mkHead = (pl) => `<header class="pr-head"><div class="pr-k">Politics</div><h2 class="pr-title">${esc(HOUSE_NAME[e.house])} <em>${e.year}</em></h2>
    <div class="pr-place">${pl}</div></header>`;
  if (st.hex) {
    box.innerHTML = `${mkHead('This hexagon')}<div class="pr-loading">Loading…</div>`;
    seat = await hexSeat(st.hex, e);
    if (t !== tok) return;
    if (seat) place = `Hexagon in ${escName(unit(seat).name)}<small>${esc(one(seat.level))}</small>`;
  } else if (st.sel && ['ac', 'pc'].includes(st.sel.level)) {
    seat = seatFor(st.sel, e);
    place = `${escName(unit(seat).name)}<small>${esc(seat.from ? `Lok Sabha seat that ${seat.from.name} lies in` : one(seat.level))}</small>`;
  }
  const sel = st.sel;
  if (!place) {
    const where = sel && !st.hex ? unit(sel).name : U().state[0]?.name || '';
    place = `${escName(where)}<small>${esc(!sel || st.hex || sel.level === 'state' ? 'Whole state' : one(sel.level))}</small>`;
  }
  const head = mkHead(place);
  const parts = [];
  if (st.hex) parts.push(hexCard(st.hex, e));
  const lvl = fileLevel(e);
  const all = U()[lvl].map((x) => x.id);
  if (seat) parts.push(...seatParts(seat, st, e, !st.hex && !seat.from));
  else if (st.hex) { /* a hexagon outside every seat: its own card only */ }
  else if (!sel || sel.level === 'state') {
    parts.push(tallyBlock(e, lvl, all, 'Seats won'));
    parts.push(closest(e, lvl, all));
    const bs = bypolls().filter((b) => b.house === e.house);
    if (bs.length) parts.push(fileOf(e, lvl).then((f) => `<section class="pr-card"><div class="pr-h"><span>By-polls</span><small>${bs.length}</small></div>${bs.map((b) => { const bu = unitOfBypoll(b); return `<button class="pr-row" data-psel="${b.level}:${bu ? bu.id : ''}"${bu ? '' : ' disabled'}><span class="pr-nm">${bu ? escName(bu.name) : esc(b.unit)}</span>${tag(f, b.winner)}<span class="pr-m">${fmtDate(b.date)}</span></button>`; }).join('')}</section>`));
  } else if (sel.level === 'district') {
    const acs = U().ac.filter((a) => a.d === sel.id).map((a) => a.id);
    parts.push(tallyBlock(e, 'ac', acs, e.house === 'ae' ? 'Seats won' : 'Assembly segments led'));
    parts.push(closest(e, 'ac', acs));
  }
  box.innerHTML = `${head}<div class="pr-loading">Loading…</div>`;
  const html = await Promise.all(parts.map((p) => p.catch((x) => { console.error(x); return ''; })));
  if (t !== tok) return;
  box.innerHTML = head + html.join('');
}

function onClick(ev) {
  const b = ev.target.closest('[data-psel],[data-pel],[data-pbym],[data-rn],[data-rsel],[data-rsw]');
  if (!b || b.disabled) return;
  const { act, S } = CTX;
  if (b.dataset.psel || b.dataset.rsel) {
    const [l, id] = (b.dataset.psel || b.dataset.rsel).split(':');
    if (id !== '') act.select(l, +id);
  } else if (b.dataset.pel) CTX.poc.bar.setElection(model().list[+b.dataset.pel]);
  else if (b.dataset.pbym) { act.pickVar(b.dataset.pbym); const y = +b.dataset.y; if (Number.isFinite(y)) S.set({ year: y }); }
  else if (b.dataset.rn) { try { localStorage.setItem('indiahex.topn', b.dataset.rn); } catch { /* private mode */ } render(); }
  else if (b.dataset.rsw) { const e = model().list.find((x) => x.key === b.dataset.rsw); if (e) CTX.poc.bar.setElection(e); }
}
