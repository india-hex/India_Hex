// Several places compared (store `each`, data/places.js comparing): the right panel's page "Result" with one row per place
// instead of all votes added up. A row has the place's name, who is first there and by how much, and one bar of all parties.
//   a seat          its winner and all vote shares; a Vidhan Sabha seat in a Lok Sabha election: who led in that segment
//   any other place (state, district, a Lok Sabha seat in a Vidhan Sabha election): the seats won, or segments led, by party
//   a hexagon       its own votes, modelled from booth results
// Nothing is worked out in a way of its own: the functions are those of the single place's panel (politics.js) and of the places
// read as one (data/combine.js), so a row shows the numbers of the place alone. The biggest lead comes first; a place
// without a result stays in the list and says why.
// Pointing at a row, or moving the keyboard to its name, marks the place on the map and in the left panel (ui/compare.js). A
// click on the bar lists the parties.
import '../whole.js';
import { units, stateName, unit } from '../data/units.js';
import { resultsOf, resultRows, sumUp } from '../data/combine.js';
import { placesOf, hexSet } from '../data/places.js';
import { PARTY_COLOURS } from '../data/partycolours.js';
import { allSeries, seriesById, markOf } from '../lens.js';
import { esc, escName } from '../scales.js';
import { load } from '../ui/results.js';
import { pointing, hotNow } from '../ui/compare.js';
import { model, many, partiesIn, shareOf, partyOf, homeState, HOUSE_NAME } from './model.js';
import { count, standing, wonBy, marginPP, prevOf, swingHead, tag, pname, pct, pts, n, chg, foldOpen, seatsIn, hexShares, leadersOf, GREY } from './politics.js';

const MANY = 20;   // from this many places on, the first FIRST and "Show all"
const FIRST = 10;
const SMALL = 1;   // percent: a party below it has no part of its own in the bar
const PARTS = 8;
const OTHERS = 'var(--ink-3)'; // the greys of the single seat's candidates
const NOTA = '#5f5f5f';

/** The rows are pointed at like those of the left panel: the place is marked on the map and in both panels. */
export const initSeatBySeat = (ctx, box) => pointing(box);

// ---- one row ------------------------------------------------------------------------------------------------------
/**
 * r: {p: the place (places.js), lead: what the list is ordered by, or null for a place without a result, right: who is first,
 * parts: [[party or word, its size in the bar, colour, text of its size, full name]], bar: what the bar shows, text, swing}
 */
function row(r) {
  const { p, parts } = r;
  const at = p.hex || `${p.level}:${p.id}`;
  const far = r.far && !p.hex ? ` <small>${esc(stateName(units()[p.level][p.id].st))}</small>` : '';
  const open = !!parts && foldOpen(`all-sb-${at}`, false);
  const bar = parts ? `<button type="button" class="pr-stack sb-bar" data-pall="sb-${esc(at)}" aria-expanded="${open}" aria-label="${esc(`${p.name}, ${r.bar}: ${parts.map(([x, , , t]) => `${x} ${t}`).join(', ')}`)}">${parts.map(([x, k, colour, t, full]) => `<i style="flex:${k.toFixed(3)};background:${esc(colour)}" title="${esc(`${full || x}: ${t}`)}"></i>`).join('')}</button>` : '';
  const list = open ? `<div class="pr-keys sb-keys">${parts.map(([x, , colour, t, full]) => `<span><span class="pr-party"${full ? ` title="${esc(full)}"` : ''}><i class="sw" style="background:${esc(colour)}"></i>${esc(x)}</span> <b>${t}</b></span>`).join('')}</div>` : '';
  return `<li class="sb-row${parts ? '' : ' sb-none'}${hotNow(p.k)}" data-k="${esc(p.k)}"><div class="sb-h"><span class="sb-p"><button type="button" class="sb-n" ${p.hex ? `data-phex="${esc(p.hex)}"` : `data-psel="${at}"`} title="Open ${esc(p.name)} alone">${escName(p.name)}</button>${far}</span>${r.right ? `<span class="sb-w">${r.right}</span>` : ''}</div>
    ${bar}<div class="sb-l"><span>${r.text}</span>${r.swing || ''}</div>${list}</li>`;
}

/** The rows in their order under the line that names it; more than MANY: the first ones. */
function list(rows, { what, word, swing = null, notes = [] }) {
  const xs = [...rows].sort((a, b) => (b.lead == null ? -1e9 : b.lead) - (a.lead == null ? -1e9 : a.lead)); // equal ones as they were added
  const all = xs.length < MANY || foldOpen('all-each', false);
  const btn = xs.length < MANY ? '' : `<button type="button" class="pr-all" data-pall="each" aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${n(xs.length)} ${esc(word)}`}</button>`;
  const head = swing && rows.some((r) => r.swing) ? `<span title="Change of the first party's vote share since ${esc(swing.label)}, in points">${swingHead(swing)}</span>` : '';
  return `<section class="sb" aria-label="${esc(what)}"><div class="sb-top"><span>${what}, biggest lead first</span>${head}</div>
    <ol class="sb-list">${(all ? xs : xs.slice(0, FIRST)).map(row).join('')}</ol>${btn}${notes.map((t) => `<p class="pr-absent">${t}</p>`).join('')}</section>`;
}

const none = (p, text, more = {}) => ({ p, lead: null, text, ...more });
const second = (p) => (p === 'IND' ? 'an independent' : esc(pname(p)));
const first = (f, p, text) => `<span${f?.names?.[p] ? ` title="${esc(f.names[p])}"` : ''}>${tag(f, p)}</span><b>${text}</b>`;
/** Pieces of a row's small line: it breaks between them, not inside one. */
const joined = (xs) => xs.filter(Boolean).map((x) => `<span>${x}</span>`).join(' · ');

// ---- seats ----------------------------------------------------------------------------------------------------------
/** Votes of a party in a result; of the first or second independent: the candidate's own, not those of all independents. */
const votesOf = (u, p) => (p === 'IND' ? u.c?.find((c) => c[1] === 'IND')?.[2] : (u.p || []).find(([x]) => x === p)?.[1]) ?? null;

/** The parts of a seat's bar: its parties from the largest on, then Others and NOTA (the lines of the single seat's table). */
function shares(f, u) {
  const own = (u.p || []).filter(([p, v]) => p !== 'IND' && p !== 'Others' && v != null && (100 * v) / u.tv >= SMALL).slice(0, PARTS);
  const alone = (u.c || []).filter((c) => c[1] === 'IND' && c[2]).slice(0, (u.w === 'IND') + (u.r === 'IND')).map((c) => ['IND', c[2]]);
  const xs = [...own, ...alone].sort((a, b) => b[1] - a[1]);
  const rest = u.tv - xs.reduce((t, [, v]) => t + v, 0) - (u.nota || 0);
  const part = (x, v, colour, full) => [x, (100 * v) / u.tv, colour, pct((100 * v) / u.tv), full];
  return [...xs.map(([p, v]) => part(pname(p), v, f.colours?.[p] || GREY, f.names?.[p])),
    ...(rest > 0 ? [part('Others', rest, OTHERS)] : []), ...(u.nota ? [part('NOTA', u.nota, NOTA, 'None of the above')] : [])];
}

/** A seat: like the single seat's winner, margin, turnout and swing. before: its result in the election before, or null. */
function seatRow(p, r, R, e, before) {
  const { u } = r;
  const { f } = R;
  if (!u) return none(p, `No result here for ${esc(e.label)}`);
  if (!u.tv || !u.w) return none(p, u.w ? 'Won unopposed: no votes were cast' : 'No votes recorded there in this election', { right: u.w ? `<span>${tag(f, u.w)}</span>` : '' });
  const share = (100 * votesOf(u, u.w)) / u.tv;
  const mp = marginPP(u);
  const by = mp < 0.05 && u.m != null ? `${n(u.m)} vote${u.m === 1 ? '' : 's'}` : pts(mp);
  const v0 = before?.tv && u.w !== 'IND' ? votesOf(before, u.w) : null;
  return {
    p, lead: Number.isFinite(mp) ? mp : -1, right: first(f, u.w, pct(share)), parts: shares(f, u), bar: 'vote shares',
    text: joined([Number.isFinite(mp) && (u.r ? `ahead of ${second(u.r)} by ${by}` : `lead ${by}`), u.t != null && `turnout ${pct(u.t)}`]),
    swing: before?.tv && u.w !== 'IND' ? (v0 > 0 ? chg(share - (100 * v0) / before.tv) : chg('new')) : '',
  };
}

/** A place with several seats: like the single place's leading party, seats bar, vote share and turnout. */
function seatsRow(p, rows, R, e, seats) {
  const { f } = R;
  const total = rows.find((r) => r.level === 'state' && r.u); // Jammu & Kashmir 2024: votes only (combine.js resultRows)
  if (total) {
    const T = sumUp([total]);
    return { p, lead: -1, right: first(f, T.w, pct((100 * votesOf(T, T.w)) / T.tv)), parts: shares(f, T), bar: 'vote shares', text: `${joined([`ahead of ${second(T.r)} by ${pts(T.mp)}`, T.t != null && `turnout ${pct(T.t)}`])}<br>The state's total only: its seats were redrawn` };
  }
  const A = standing(e, null, count(f, rows.map((r) => r.u)), null);
  if (!A) return none(p, rows.some((r) => r.u) ? 'No votes recorded there in this election' : `No result here for ${esc(e.label)}`);
  const { t } = A;
  const won = wonBy(A);
  const [a, b] = won;
  if (!a) return none(p, 'No single party is first in any seat here');
  const led = rows.some((r) => r.f?.lead);
  const free = rows.filter((r) => r.u?.w && !r.u.tv).length; // the seats counted are those with votes, as for the place alone
  const tied = won.filter(([, x]) => x === a[1]);
  const verb = led ? 'led' : 'won';
  const right = tied.length > 1 ? tied.slice(0, 2).map(([x, y]) => first(f, x, y)).join('')
    : `<span>${tag(f, a[0])}</span><span>${verb} <b>${a[1]}</b> of ${t.got}</span>`;
  return {
    p, lead: (100 * (a[1] - (b?.[1] || 0))) / t.got, right, parts: won.map(([x, y]) => [pname(x), y, f.colours?.[x] || GREY, String(y), f.names?.[x]]), bar: `${seats} ${verb}`,
    text: joined([tied.length > 1 ? `tied, of ${t.got} ${seats}` : A.hasV && `${pct(A.vsh(t, a[0]))} of all votes`, t.turnout != null && `turnout ${pct(t.turnout)}`, free && `${free} more won unopposed`]),
  };
}

async function unitList(sel, e, places) {
  const { level, ids } = sel;
  const inside = level === 'pc' && e.house === 'ae'; // a Lok Sabha seat there: the Vidhan Sabha seats in it
  const R = await resultsOf(...(inside ? seatsIn(sel, e.house) : [level, ids]), e.house, e.year);
  if (!R) return '';
  const of = new Map(ids.map((id) => [id, R.all.filter((r) => (inside ? units().ac[r.of].pc : r.of) === id)]));
  const far = level !== 'state' && new Set(ids.map((id) => homeState(level, units()[level][id]))).size > 1;
  if (level === 'ac' || (level === 'pc' && e.house === 'ge')) { // each place is one seat of this election
    const p0 = e.el ? prevOf(e) : R.y0 ? { year: R.y0, short: `LS ${R.y0}`, label: `Lok Sabha ${R.y0}` } : null; // of several states: only when all have the same one
    const was = new Map(p0 ? (await resultRows(level, ids, e.house, p0.year)).map((r) => [r.of, r.u]) : []);
    const segs = R.rows.some((r) => r.f.lead);
    return list(places.map((p) => ({ ...seatRow(p, of.get(p.id)[0], R, e, was.get(p.id)), far })), {
      what: segs ? 'Segments: who led' : 'Winners', word: segs ? 'segments' : 'seats', swing: p0 });
  }
  const segs = e.house === 'ge' && level === 'district';
  const one = { state: 'state', district: 'district', pc: 'Lok Sabha seat' }[level];
  return list(places.map((p) => ({ ...seatsRow(p, of.get(p.id), R, e, segs ? 'segments' : 'seats'), far })), {
    what: segs ? 'Segments led' : 'Seats won', word: `${one}s` });
}

// ---- hexagons ---------------------------------------------------------------------------------------------------------
/** The parties of an election and their hexagon series in a state: those of the bar's election where that is the state in view,
 *  else (all India's map, or a hexagon of another state) the state's own of that house and year; [] without a hexagon map. */
function partiesAt(e, key) {
  if (e.el !== undefined && (!many() || model().state?.key === key)) return partiesIn(e).map((p) => ({ p, s: shareOf(e, p) }));
  const own = allSeries().filter((s) => !s.results && !s.nation && !s.unit_levels && s.format === 'pct' && s.menu?.[0] === 'Elections' && s.menu.length === 3
    && s.menu[2] === HOUSE_NAME[e.house] && (s.states || []).includes(key) && (s.years || []).includes(e.year) && !/_bloc_/.test(s.id));
  return own.map((s) => ({ p: partyOf(s.label), s })).filter((x) => x.p);
}

async function hexList(st, e, places) {
  const cs = await hexSet(st.hexes);
  if (!cs) return '';
  const U = units();
  const here = many() ? model().state?.id : null; // the state whose election is on show; null: all India's map, or a team's page
  const states = [...new Set(cs.s)];
  const got = new Map(await Promise.all(states.map(async (s) => {
    const own = here == null || s === here;
    const list_ = own || e.house === 'ge' ? partiesAt(e, U.state[s]?.key) : null; // null: a Vidhan Sabha election of another state
    return [s, list_ && await hexShares(cs, list_, e.year, own ? e.prev?.year : null)];
  })));
  // colours: the election's own, and with several states or all India's map one colour for a party everywhere
  const file = e.el?.files?.[e.house === 'ge' ? 'pc' : 'ac'] ? await load(e.el, e.house === 'ge' ? 'pc' : 'ac') : null;
  const f = { colours: { ...PARTY_COLOURS, ...file?.colours }, names: file?.names || {} };
  if (!file || states.length > 1) for (const c of seriesById('in_ge_lead')?.categories || []) f.colours[c.label] = c.color;
  let mk = null; // a marked year (2013*: another source for that year), with its note
  const seat = (p) => p.sub && p.sub !== p.name && `in ${escName(p.sub)}`; // the seat a hexagon lies in
  const gap = (p, text) => none(p, joined([text, seat(p)]));
  const rows = places.map((p) => {
    const s = cs.s[p.id];
    const all = got.get(s);
    if (!all) return gap(p, `In ${esc(stateName(s))}: Vidhan Sabha elections are held state by state`);
    if (!all.length) return gap(p, `No hexagon figures for ${esc(e.label)}`);
    const xs = all.map((x) => ({ ...x, v: x.v ? x.v[p.id] : NaN, v0: x.v0 ? x.v0[p.id] : NaN })).filter((x) => Number.isFinite(x.v));
    const by = leadersOf(xs);
    const [a, b] = by;
    if (!a) return gap(p, 'No booth data');
    mk ||= xs.map((x) => x.s).find((x) => markOf(x, e.year)) || null;
    const own = by.filter((x) => 100 * x.v >= SMALL).slice(0, PARTS);
    const rest = 100 - own.reduce((t, x) => t + 100 * x.v, 0);
    const d = 100 * (a.v - (b?.v || 0));
    return {
      p, lead: d, right: first(f, a.p, pct(100 * a.v)), bar: 'vote shares',
      parts: [...own.map((x) => [pname(x.p), 100 * x.v, f.colours[x.p] || GREY, pct(100 * x.v), f.names[x.p]]), ...(rest >= 0.05 ? [['Others', rest, OTHERS, pct(rest), 'Others and NOTA']] : [])],
      text: joined([!b ? 'no other party has votes here' : d < 0.05 ? `level with ${second(b.p)}` : `ahead of ${second(b.p)} by ${pts(d)}`, seat(p)]),
      swing: Number.isFinite(a.v0) ? (a.v0 > 0 ? chg(100 * (a.v - a.v0)) : chg('new')) : '',
    };
  });
  return list(rows, {
    what: `Leading party${mk ? esc(markOf(mk, e.year)) : ''}`, word: 'hexagons', swing: e.prev || null,
    notes: ['Hexagon votes are modelled from booth results spread over where voters live. They are estimates, not counts.', ...(mk?.mark_note ? [esc(`${markOf(mk, e.year)} ${mk.mark_note}`)] : [])],
  });
}

/**
 * The page "Result" while the places are compared. e: the election on show, of the bar's (poc/model.js) or, on all India's Lok
 * Sabha map, {house, year, label}. '' when no place has a result.
 */
export async function seatBySeat(st, e) {
  const places = await placesOf(st);
  return st.hexes.length > 1 ? hexList(st, e, places) : unitList(st.sel, e, places);
}

/** What the panel is about while hexagons are compared: "3 H8 hexagons" and their states. */
export async function hexesName(st) {
  const cs = await hexSet(st.hexes);
  return cs ? `${cs.n} H${cs.res} hexagons<small>${esc([...new Set(cs.s)].map(stateName).join(', '))}</small>` : 'Hexagons';
}
/** The line over the other pages of the panel, which add the places up. */
export const togetherLine = (sel) => `The ${escName(unit(sel).name)} together`;
/* global h3 */
