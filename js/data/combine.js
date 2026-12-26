// Several places read as one (26 Dec 2026): how each kind of variable is put together, in one place. Every panel, figure,
// legend and file asks here (through units.js withCombo and lens.js unitValues), so all of them show the same number.
//
//   added up      counts: people, places, votes, electors, booths
//   weight        a share or rate of an election: each place counts by its votes (turnout: its electors), so the result is the
//                 combined votes of the party divided by all votes
//   mean          an average or a share of area or households: each place counts by what its own average was made from. These
//                 numbers are in data/units/w/<series>.json (pipeline/unitweights.py): hexagons with a value (India), land or
//                 households (a team's page). A place with too few households has no figure of its own, but counts here
//   median        worked out again from the H8 hexagons of all places; never from the places' medians
//   lead          the party (alliance) with the most votes when the places' votes are added up
//   results       from the official results of the seats inside, added up: layers of all India, seat results, winning margins
//   booths        the party that won most booths, all places added up
//   none          cannot be put together from what there is; `why` says the reason
//
// A place without data is left out and named, never counted as zero. A change between two years, and a number per km², use
// only the places that have the data for it. A place is counted once (units.js placeOf), and places of one level never
// overlap, so no hexagon, seat or booth is counted twice.
// A new variable needs nothing here when it is a count, a share with a weight, a median, or an average with a file of weights.
import '../whole.js';
import { xfetch } from './shards.js';
import * as HX from './hexstore.js';
import { units, unit, unitArray, onCombined, idsOf, LEVEL_FIELD } from './units.js';
import { seriesById } from '../lens.js';
import { load } from '../ui/results.js';
import { sideOf } from './alliances.js';
import { isParty } from './seatfill.js';
import { nationValues } from './nation.js';
import { homeState, heldIn } from '../poc/model.js';

let CFG = null;
export function initCombine(cfg) {
  CFG = cfg;
  onCombined((id, level, year, c) => combined(typeof id === 'string' ? seriesById(id) : id, level, year, c.ids).then((r) => r.v));
}

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const LS = 'Lok Sabha 2014, 2019 and 2024 can be added up across states';

// ---- the rule of a variable ----------------------------------------------------------------------------------
/** An election series' parts: {p: how the names of its dataset begin, what, end}; null for any other series. */
function parts(id) {
  const m = /^([a-z]{2}_(?:ge|ae|vs)_)(.+)$/.exec(id) || /^((?:ae|ge)_)(.+?)(_area_est)?$/.exec(id);
  return m && { p: m[1], what: m[2], end: m[3] || '', own: m[1].length === 3 };
}

/** The count a share or rate is a fraction of: {id, word, min}; null for one that is an average by hexagons or land. */
export function weightOf(s) {
  const e = parts(s.id);
  if (!e || s.weight) return s.weight || null;
  if (/^turnout/.test(e.what)) return { id: `${e.p}electors_est${e.end}`, word: 'electors' };
  if (/(share|margin_pct|margin_pp)$/.test(e.what)) return { id: e.own ? `${e.p}total_votes${e.end}` : `${e.p}votes`, word: 'votes' };
  return null;
}

const rules = new Map();
/** {by, ...}: how several places are read as one for a series (see the top). */
export function ruleOf(s) {
  if (!rules.has(s.id)) rules.set(s.id, find(s));
  return rules.get(s.id);
}
function find(s) {
  const { id } = s;
  const none = (why) => ({ by: 'none', why });
  if (s.nation) return { by: 'results', what: /_share$/.test(id) ? 'party' : /bloc_lead$/.test(id) ? 'side' : /_lead$/.test(id) ? 'lead' : 'votes' };
  if (s.results) return { by: 'results', what: /_win$/.test(id) ? 'lead' : /_margin$/.test(id) ? 'margin' : 'share' };
  if (/(^|_)rank(_|$)/.test(id)) return none('A rank is a position in a list. Several positions have no sum or average');
  if (/(^|_)distinct(_|$)/.test(id)) return none('The same kind can occur in more than one of the places, so the numbers of kinds cannot be added up');
  const e = parts(id);
  if (e && s.type === 'categorical') {
    if (/^winner_by_booths/.test(e.what)) return { by: 'booths', tie: /tie/.test(e.what), at: (c) => `${e.p}booths_won_${c}` };
    return { by: 'lead', sides: /bloc_lead$/.test(e.what), weight: e.own ? `${e.p}total_votes${e.end}` : `${e.p}votes`, at: (c) => [`${e.p}${c}_share${e.end}`, `${e.p}${c}_vote_share${e.end}`] };
  }
  if (e && /^margin_(votes|pct)$/.test(e.what)) return { by: 'results', what: 'margin' };
  if (s.type === 'categorical') return none('This has no sum or average');
  if (s.agg === 'sum') return { by: 'sum' };
  if (s.agg === 'median') return { by: 'median' };
  const w = e && weightOf(s);
  if (w) return { by: 'weight', weight: w.id, word: w.word };
  if (s.agg === 'mean' || s.agg === 'wmean') return { by: 'mean', word: s.weight?.word || '' };
  return none('This has no sum or average');
}

/** In plain words, how the number of several places was worked out. */
export function howOf(s) {
  const r = ruleOf(s);
  const party = 'Votes of all places added up';
  return {
    sum: 'Added up over the places',
    weight: r.word === 'electors' ? 'All votes divided by all electors' : `${party}, then divided by all votes`,
    mean: r.word ? `From all ${r.word} of the places together` : 'Average of all hexagons in the places, each counted once',
    median: 'Median of the hexagons of all places together, not an average of medians',
    lead: `${party}: who has the most`,
    booths: 'Booths of all places added up',
    results: { votes: party, lead: `${party}: who has the most`, side: `${party}: which alliance has the most`, margin: `${party}: the first party's lead over the second` }[r.what] || `${party}, then divided by all votes`,
    none: '',
  }[r.by];
}

// ---- official results --------------------------------------------------------------------------------------
const HOUSE = { ae: 'VS', ge: 'LS' };
/** The election of a house ('ae', 'ge') and year in a state, or null. */
export const electionIn = (house, year, key) => (CFG.results?.elections || []).find((e) => e.house === HOUSE[house] && e.year === year && heldIn(e, key)) || null;

/** The house and year whose official results a series stands for: {house, year}. */
function electionOf(s, year) {
  if (s.nation) return { house: 'ge', year };
  if (s.results) { const e = CFG.results.elections.find((x) => x.key === s.results); return { house: e.house === 'LS' ? 'ge' : 'ae', year: e.year }; }
  return { house: /^(?:[a-z]{2}_)?ge_/.test(s.id) ? 'ge' : 'ae', year };
}

/**
 * The official results of places, seat by seat: [{of: the place, level, id: the seat, el, f: its file, u: its result}]. A Lok Sabha
 * or Vidhan Sabha seat: itself. A district: the Vidhan Sabha seats mostly inside it. A state: the seats of that house (Jammu &
 * Kashmir 2024: the state's total, its seats were redrawn), with those that have no area on the map (id null).
 */
export async function resultRows(level, ids, house, year) {
  const U = units();
  const at = level === 'pc' || (level === 'state' && house === 'ge') ? 'pc' : 'ac';
  const want = ids.flatMap((of) => {
    if (level === at) return [{ of, x: U[at][of], lv: at }];
    if (level === 'state') return U[at].filter((x) => homeState(at, x) === of).map((x) => ({ of, x, lv: at }));
    const acs = U.ac.filter((x) => x.d === of);
    if (acs.length) return acs.map((x) => ({ of, x, lv: 'ac' }));
    // a union territory that is one district and one seat
    const { st } = U.district[of];
    const one = (l) => U[l].filter((x) => x.st === st && !x.nod);
    return house === 'ge' && one('pc').length === 1 && one('district').length === 1 ? [{ of, x: one('pc')[0], lv: 'pc' }] : [];
  });
  const els = new Map();   // state -> its election
  const elOf = (st) => { if (!els.has(st)) els.set(st, electionIn(house, year, U.state[st]?.key)); return els.get(st); };
  const file = (el, l) => (el?.files?.[l] ? load(el, l) : Promise.resolve(null));
  const rows = (await Promise.all(want.map(async ({ of, x, lv }) => {
    const el = elOf(homeState(lv, x));
    const f = await file(el, lv);
    return { of, level: lv, id: x.id, el, f, u: f?.u?.[String(x.id)] || null };
  })));
  if (level === 'state') {
    for (const of of ids) {
      const el = elOf(of);
      const f = await file(el, at);
      // seats without an area on the map (the file's `off`) belong to the election's own state
      if (f?.off && el.state === U.state[of].key) for (const u of Object.values(f.off)) rows.push({ of, level: at, id: null, el, f, u });
      const t = house === 'ge' && !rows.some((r) => r.of === of && r.u) && CFG.results.state_totals?.[`${U.state[of].key}|${year}`];
      const g = t && await load({ files: { state: t.file } }, 'state');
      if (g?.u?.[String(of)]) rows.push({ of, level: 'state', id: null, el: null, key: t.file.split('/')[1], f: g, u: g.u[String(of)] });
    }
  }
  return rows;
}

/** Results added up, in the form of a seat's own ({tv, e, vp, nota, t, p, b, c, w, r, m, mp}); w, r: the first and second party
 *  (independents and "Others" are many, not one party); a sum that lacks a seat's figure is null. n: seats with a result. */
export function sumUp(rows) {
  const us = rows.map((r) => r.u).filter(Boolean);
  const vs = us.filter((u) => votesIn(u) > 0);   // electors, turnout and NOTA of the seats that voted: none of a seat won unopposed
  const add = (k) => (vs.length && vs.every((u) => u[k] != null) ? vs.reduce((t, u) => t + u[k], 0) : null);
  const by = (k) => { const m = new Map(); for (const u of us) for (const [x, v] of u[k] || []) m.set(x, (m.get(x) || 0) + (v || 0)); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const tv = us.reduce((t, u) => t + votesIn(u), 0);
  const p = by('p');
  const [w, r] = p.filter(([x, v]) => x !== 'IND' && x !== 'Others' && v > 0);
  const [e, vp] = [add('e'), add('vp')];
  const m = w ? w[1] - (r ? r[1] : 0) : null;
  return { n: us.length, tv, e, vp, nota: add('nota'), t: e && vp != null ? (100 * vp) / e : null, p, b: by('b'), c: p.map(([x, v]) => [null, x, v]), w: w?.[0] || null, r: r?.[0] || null, m, mp: m != null && tv ? (100 * m) / tv : null };
}

/** The votes counted in a result, 0 where a seat was won unopposed or its poll was put off. */
const votesIn = (u) => u.tv ?? (u.p || []).reduce((t, [, v]) => t + (v || 0), u.nota || 0);
/** Of these places, those with votes in the rows. */
const voted = (rows, ids) => { const on = new Set(rows.filter((x) => votesIn(x.u) > 0).map((x) => x.of)); return ids.filter((id) => on.has(id)); };

/** The votes of the sides (national alliances, or parties on their own) in results of several states: [[category id, label, votes]]. */
function sides(rows) {
  const t = new Map();
  for (const { el, key, u } of rows) {
    for (const [p, v] of u?.p || []) {
      if (p === 'IND' || p === 'Others') continue;
      const x = sideOf(CFG, el?.key || key || '', p);
      const at = t.get(x.id) || [x.id, x.label, 0];
      at[2] += v || 0;
      t.set(x.id, at);
    }
  }
  return [...t.values()].filter((x) => x[2] > 0).sort((a, b) => b[2] - a[2]);
}

/**
 * The official results of several places as one: {rows, T: sumUp, f: names, colours and alliances as in a results file, on: the
 * places with a result, one: the state they share or null, y0: the year before (same seats in both, else null)}; null without any.
 */
export async function resultsOf(level, ids, house, year) {
  const all = await resultRows(level, ids, house, year);
  const rows = all.filter((x) => x.u && (x.u.tv || x.u.p?.length));
  if (!rows.length) return null;
  const T = sumUp(rows);
  const fs = [...new Set(rows.map((r) => r.f))];
  const states = [...new Set(ids.map((id) => homeState(level, units()[level][id])))];
  const f = { colours: Object.assign({}, ...fs.map((x) => x.colours)), names: Object.assign({}, ...fs.map((x) => x.names)), blocs: fs[0].blocs, lead: fs.some((x) => x.lead), agg: true };
  if (states.length > 1) { // all of India: one colour for a party in every state, and the national alliances
    const cats = (id) => CFG.variables.find((s) => s.id === id)?.categories || [];
    for (const c of cats('in_ge_lead')) f.colours[c.label] = c.color;
    const bs = sides(rows).filter(([id, label]) => cats('in_ge_bloc_lead').some((c) => c.id === id) && !T.p.some(([p]) => p === label));
    const colour = new Map(cats('in_ge_bloc_lead').map((c) => [c.id, c.color]));
    f.blocs = Object.fromEntries(bs.map(([id, label]) => [id, [label, colour.get(id)]]));
    T.b = bs.map(([id, , v]) => [id, v]);
  }
  const els = [...new Set(rows.map((r) => r.el))];
  const before = els.map((el) => { const p = el?.prev && CFG.results.elections.find((e) => e.key === el.prev); return p && p.seat_map === el.seat_map ? p.year : null; });
  return { rows, all, T, f, year, house, one: states.length === 1 ? states[0] : null, on: voted(rows, ids), y0: before.every((y) => y && y === before[0]) ? before[0] : null, moved: els.some((el, i) => el?.prev && !before[i]) };
}

async function byResults(s, r, level, year, ids) {
  const rows = (await resultRows(level, ids, electionOf(s, year).house, electionOf(s, year).year)).filter((x) => x.u && (x.u.tv || x.u.p?.length));
  const on = r.what === 'votes' ? ids.filter((id) => rows.some((x) => x.of === id)) : voted(rows, ids);
  if (!on.length) return { v: null, on };
  const T = sumUp(rows);
  const cat = (id, label) => {
    const up = (x) => String(x).toUpperCase();
    const cs = s.categories;
    let k = cs.findIndex((c) => (r.what === 'side' ? c.id === id : up(c.label) === up(label)));
    if (k < 0) k = cs.findIndex((c) => up(c.label) === up(label) || up(c.id) === up(id));
    if (k < 0) k = cs.findIndex((c) => ['oth', 'others'].includes(c.id));
    return k < 0 ? null : k;
  };
  let v = null;
  if (r.what === 'votes') v = T.tv;
  else if (r.what === 'party') {
    const is = isParty(s);
    const nota = is('NOTA') && rows.filter((x) => x.u.nota != null);   // not a party: a count of its own, since 2013
    if (nota) { const all = nota.reduce((t, x) => t + votesIn(x.u), 0); v = all ? nota.reduce((t, x) => t + x.u.nota, 0) / all : null; } else v = T.p.reduce((t, [p, x]) => t + (is(p) ? x : 0), 0) / T.tv;
  } else if (r.what === 'lead') {
    v = T.w ? cat(T.w, T.w) : null;
    if (T.w && v == null) return { v, on: [], why: `${T.w} has the most votes together, but it won no seat, so this map has no colour for it` };
  }
  else if (r.what === 'side') { const [x] = sides(rows); v = x ? cat(x[0], x[1]) : null; }
  else if (r.what === 'margin') v = T.m == null ? null : s.agg === 'sum' ? T.m : s.format === 'pct' ? T.m / T.tv : T.mp;
  else if (r.what === 'share') { // a party or alliance that did not stand in a seat has no votes there
    const a = await unitArray(s.id, level, year);
    const tv = new Map();   // a place's votes: of all its seats
    for (const x of rows) tv.set(x.of, (tv.get(x.of) || 0) + votesIn(x.u));
    v = a ? on.reduce((t, id) => t + (a[id] || 0) * tv.get(id), 0) / T.tv : null;
  }
  return { v, on };
}

// ---- the other rules ------------------------------------------------------------------------------------------
const files = new Map();
/** The weights of a series (data/units/w/<series>.json, described in pipeline/unitweights.py), or null. */
function weights(id) {
  if (!files.has(id)) {
    const p = xfetch(`data/units/w/${id}.json?v=${CFG.version}`).then((r) => (r.ok ? r.json() : null)).catch(() => { files.delete(id); return null; });
    files.set(id, p);
  }
  return files.get(id);
}
const yearAt = (f, year) => (f.y ? f.y.indexOf(year) : year == null ? 0 : -1);

async function byWeight(s, level, year, ids, weightId) {
  const [a, w] = await Promise.all([unitArray(s.id, level, year), unitArray(weightId, level, year)]);
  if (!a || !w) return { v: null, on: [] };
  const on = ids.filter((id) => num(a[id]) && num(w[id]));
  const all = on.reduce((t, id) => t + w[id], 0);
  return { v: all > 0 ? on.reduce((t, id) => t + a[id] * w[id], 0) / all : null, on };
}

async function byMean(s, level, year, ids) {
  const [a, f] = await Promise.all([unitArray(s.id, level, year), weights(s.id)]);
  const yi = f ? yearAt(f, year) : -1;
  if (!a || yi < 0) return { v: null, on: [], why: a ? 'The weights for this average could not be loaded' : '' };
  let k = yi;
  while (Number.isInteger(f.n[level][k])) k = f.n[level][k];   // the same numbers as another year's
  const n = f.n[level][k];
  const few = f.x?.[level]?.[yi];     // averages of places with too few households for a figure of their own
  const x = (id) => a[id] ?? few?.[id];
  const w = (id) => (n ? n[id] : units()[level][id].h8);
  const on = ids.filter((id) => num(x(id)) && num(w(id)) && w(id) > 0);
  const all = on.reduce((t, id) => t + w(id), 0);
  if (f.min && all < f.min) return { v: null, on: [], why: `Too few ${s.weight?.word || 'cases'} for a figure, also together` };
  return { v: all > 0 ? on.reduce((t, id) => t + x(id) * w(id), 0) / all : null, on };
}

async function byLead(s, r, level, year, ids) {
  const cats = s.categories.map((c, i) => ({ c, i })).filter(({ c }) => !c.years || c.years.includes(year));
  const [w, f] = await Promise.all([unitArray(r.weight, level, year), !r.sides && cats.every(({ c }) => r.at(c.id).some(seriesById)) ? null : weights(s.id)]);
  if (!w || (r.sides && !f)) return { v: null, on: [], why: w ? 'The votes of the alliances could not be loaded' : '' };
  const share = async ({ c }) => {
    const a = f?.c?.[c.id]?.[level]?.[yearAt(f, year)];     // alliances: their shares are in the weights file
    if (a) return { get: (id) => a.a[id - a.o] };
    // never a party's own layer for an alliance: its "Others" also holds the allies that have no layer
    const x = !r.sides && r.at(c.id).map(seriesById).find(Boolean);
    return x ? unitArray(x.id, level, year) : null;
  };
  const xs = await Promise.all(cats.map(share));
  const val = (a, id) => (!a ? null : a.get ? a.get(id) : a[id]);
  const on = ids.filter((id) => num(w[id]) && xs.some((a) => num(val(a, id))));
  let best = -1; let v = null;
  cats.forEach(({ i }, k) => {
    const has = on.filter((id) => num(val(xs[k], id)));
    const all = has.reduce((t, id) => t + w[id], 0);
    const x = all > 0 ? has.reduce((t, id) => t + val(xs[k], id) * w[id], 0) / all : -1;
    if (x > best) { best = x; v = i; }
  });
  return { v: on.length ? v : null, on };
}

async function byBooths(s, r, level, year, ids) {
  const cats = (r.tie ? seriesById(s.id.replace('_tie', '')) : s).categories;
  const xs = await Promise.all(cats.map((c) => (seriesById(r.at(c.id)) ? unitArray(r.at(c.id), level, year) : null)));
  const on = ids.filter((id) => xs.every((a) => a && num(a[id])));
  if (!on.length) return { v: null, on };
  const won = xs.map((a) => on.reduce((t, id) => t + a[id], 0));
  const most = Math.max(...won);
  if (r.tie) return { v: s.categories.findIndex((c) => c.id === (won.filter((x) => x === most).length > 1 ? 'yes' : 'no')), on };
  return { v: won.indexOf(most), on };
}

const median = (xs) => { const v = Float64Array.from(xs).sort(); const n = v.length; return n ? (v[(n - 1) >> 1] + v[n >> 1]) / 2 : null; };
/** From the smallest hexagons there are. Only where the variable has values is anything read: around the seats that have a figure. */
async function byMedian(s, level, year, ids) {
  const res = Math.max(...Object.keys(s.q).map(Number));
  const U = units();
  const a = await unitArray(s.id, level, year);
  const on = ids.filter((id) => num(a?.[id]));
  if (!on.length) return { v: null, on };
  let boxes = on.map((id) => U[level][id].bbox);
  if (level === 'state') {
    const inside = new Set(on);
    const [ac, d] = await Promise.all(['ac', 'district'].map((l) => unitArray(s.id, l, year)));
    boxes = [...U.ac.filter((x) => inside.has(x.st) && num(ac?.[x.id])), ...U.district.filter((x) => inside.has(x.st) && num(d?.[x.id]) && !U.ac.some((y) => y.d === x.id && num(ac?.[y.id])))].map((x) => x.bbox);
  }
  const cs = await HX.cellSet(res, boxes, { filter: { field: LEVEL_FIELD[level], ids: on }, places: false });
  const v = await HX.values(cs, s, year);
  return { v: v ? median(v.filter(num)) : null, on };
}

// ---- one number for several places ------------------------------------------------------------------------------
const kept = new Map();
/** {v: the value or null, on: the places that have data, off: those that do not, why: the reason for no value} */
export function combined(s, level, year, ids) {
  const key = `${s.id}|${year}|${level}|${[...ids].sort((a, b) => a - b).join('.')}`;
  let p = kept.get(key);
  if (p) { kept.delete(key); kept.set(key, p); return p; }
  p = work(s, level, year, ids).then((r) => ({ why: '', ...r, v: num(r.v) ? r.v : null, off: ids.filter((id) => !r.on.includes(id)) }));
  kept.set(key, p);
  p.catch(() => kept.delete(key));
  if (kept.size > 600) kept.delete(kept.keys().next().value);
  return p;
}
async function work(s, level, year, ids) {
  const r = ruleOf(s);
  if (r.by === 'none') return { v: null, on: [], why: r.why };
  const U = units();
  if (s.states && !s.nation) { // an election of one state: the places of other states had no part in it
    const homes = [...new Set(ids.map((id) => homeState(level, U[level][id])))];
    if (!homes.every((k) => s.states.includes(U.state[k]?.key))) {
      const held = s.states.map((k) => U.state.find((x) => x.key === k)?.name).filter(Boolean).join(' and ');
      return { v: null, on: [], why: `This map is of ${held} only${homes.length > 1 ? `, so places of several states have no total. ${LS}` : ''}` };
    }
  }
  if (r.by === 'sum') {
    const a = await unitArray(s.id, level, year);
    const on = ids.filter((id) => num(a?.[id]));
    return { v: on.length ? on.reduce((t, id) => t + a[id], 0) : null, on };
  }
  if (r.by === 'results') return byResults(s, r, level, year, ids);
  if (r.by === 'weight') return byWeight(s, level, year, ids, r.weight);
  if (r.by === 'mean') return byMean(s, level, year, ids);
  if (r.by === 'lead') return byLead(s, r, level, year, ids);
  if (r.by === 'booths') return byBooths(s, r, level, year, ids);
  return byMedian(s, level, year, ids);
}

/** The same for what the map shows (a year, a change, per km²): only places that have the data for all of it. */
export async function combinedLens(lens, sel) {
  const s = lens.series;
  const { level } = sel;
  const ids = idsOf(sel);
  let a = await combined(s, level, lens.year, ids);
  let b = lens.mode === 'change' ? await combined(s, level, lens.from, ids) : null;
  if (b && a.on.join() !== b.on.join()) {
    const both = a.on.filter((id) => b.on.includes(id));
    if (both.length) [a, b] = await Promise.all([combined(s, level, lens.year, both), combined(s, level, lens.from, both)]);
    else a = { ...a, v: null, on: [] };
  }
  const area = a.on.reduce((t, id) => t + (units()[level][id].area || 0), 0);
  let v = a.v;
  if (v != null && b) v = b.v == null ? null : lens.pctChange ? (b.v > 0 ? ((v - b.v) / b.v) * 100 : null) : (v - b.v) / (lens.density ? area : 1);
  else if (v != null && lens.density) v = area ? v / area : null;
  return { v, on: a.on, off: ids.filter((id) => !a.on.includes(id)), why: a.why || b?.why || '', area };
}

/** "1 of 3 has no data: Perambur", '' when all have; short: for a small line. */
export function gapText(r, level, short = false) {
  if (!r?.off.length || !r.on.length) return '';
  const n = r.off.length + r.on.length;
  const names = r.off.slice(0, 3).map((id) => units()[level][id].name).join(', ');
  if (short) return `${r.on.length} of ${n} places have data`;
  return `Without ${names}${r.off.length > 3 ? ` and ${r.off.length - 3} more` : ''}: no data there (${r.on.length} of ${n} places counted)`;
}

// ---- several hexagons ----------------------------------------------------------------------------------------------
/** One series-year for a few hexagons of one size read as one; cs: a CellSet of them. A number (category code), or NaN. */
export async function combinedCells(s, year, cs) {
  const r = ruleOf(s);
  const get = (x) => (x?.nation ? nationValues(cs, x, year) : x ? HX.values(cs, x, near(x, year, cs.res)) : null);
  const sum = (v) => { const xs = [...v || []].filter(num); return xs.length ? xs.reduce((t, x) => t + x, 0) : NaN; };
  const over = async (v, id, min = 0) => { // weighted by another series' count in the same hexagons
    const w = await get(seriesById(id));
    if (!v || !w) return NaN;
    let t = 0; let all = 0;
    for (let i = 0; i < cs.n; i++) if (num(v[i]) && num(w[i])) { t += v[i] * w[i]; all += w[i]; }
    return all > 0 && all >= min ? t / all : NaN;
  };
  if (r.by === 'none' || r.by === 'booths') return NaN;
  if (r.by === 'sum' || (r.by === 'results' && r.what === 'votes')) return sum(await get(s));
  if (r.by === 'results') return r.what === 'party' ? over(await get(s), 'in_ge_votes') : NaN;
  if (r.by === 'weight') return over(await get(s), r.weight);
  if (r.by === 'lead') {
    if (r.sides) return undefined;     // the alliances' shares are not on hexagons: cannot be put together
    const cats = s.categories.map((c, i) => ({ c, i })).filter(({ c }) => !c.years || c.years.includes(year));
    let best = 0; let v = NaN;
    for (const { c, i } of cats) {
      const x = r.at(c.id).map(seriesById).find(Boolean);
      if (!x) return undefined;
      const t = await over(await get(x), r.weight);
      if (t > best) { best = t; v = i; }
    }
    return v;
  }
  if (r.by === 'median') {
    const fine = Math.max(...Object.keys(s.q).map(Number));
    if (fine === cs.res) return median([...await get(s) || []].filter(num)) ?? NaN;
    const on = new Set(cs.h);
    const small = await HX.cellSet(fine, cs.h.map(boxOf), { places: false });
    const v = await HX.values(small, s, year);
    return median([...v || []].filter((x, i) => num(x) && on.has(h3.cellToParent(small.id(i), cs.res)))) ?? NaN;
  }
  if (s.weight) return over(await get(s), s.weight.id, s.weight.min);
  const v = [...await get(s) || []].filter(num);     // hexagons of one size have the same area
  return v.length ? v.reduce((t, x) => t + x, 0) / v.length : NaN;
}
/** The year of a count closest to the year asked for (households are counted in one year only). */
function near(s, year, res) {
  const ys = s.res_years?.[String(res)] || s.years || [];
  if (!ys.length || year == null) return ys.length ? ys[ys.length - 1] : null;
  return ys.includes(year) ? year : ys.reduce((a, b) => (Math.abs(b - year) < Math.abs(a - year) ? b : a));
}
/** A box around a hexagon, a little larger than it. */
export function boxOf(id) {
  const b = h3.cellToBoundary(id);
  const la = b.map((x) => x[0]); const ln = b.map((x) => x[1]);
  return [Math.min(...ln), Math.min(...la), Math.max(...ln), Math.max(...la)];
}
/* global h3 */
