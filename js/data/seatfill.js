// Seat results on the all-India Lok Sabha layers (data/nation.js), 25 Dec 2026.
//
// A state without a hexagon map (no booth votes) for a year is coloured from its official result instead of staying blank:
// each hexagon takes the result of the Vidhan Sabha segment it lies in, or of its Lok Sabha seat where it lies in no segment
// with a result (one-seat union territories, land outside the segments' outlines); each seat, district and state takes its own.
// "Votes polled" is a count: units only, never spread over hexagons.
//   where from   the results files of the unit cards (data/results/<election>/ac.json, pc.json; ui/results.js load); Jammu &
//                Kashmir 2024: only the state's total (results.state_totals), its seats were redrawn in 2022 and are not on the map
//   which cells  a hexagon counts for the election of its own state only. The mandals that moved from Bhadrachalam to Andhra
//                Pradesh after the election of 2014 lie in a seat of Telangana: coloured in 2014 (one election for both states),
//                blank from 2019
// Nothing is fetched per hexagon: one table per layer and year, looked up by the seat numbers of the cells.
import { load } from '../ui/results.js';
import { units } from './units.js';

const OTH = 'oth';
/** One party under a later code: one colour and one vote share layer (as pipeline/results.py RENAMED). */
const NOW_CALLED = { TRS: 'BHRS' };
const RENAMED_IN = { TRS: 2022 };
const slug = (p) => String(p).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');   // as nation.js names a party's layer
const up = (x) => String(x).toUpperCase();

/**
 * The alliance of a party in a state coloured by seat result: {id, label}, or null when it stands on its own. From the table
 * of alliances in the settings (config.json results.alliances: {election: [[id, name, national alliance or "", parties]]}).
 * PARTNERS only where that has no row for the election: BJP is the NDA; INC the UPA (2014, 2019) or INDIA (2024).
 */
const PARTNERS = {
  2014: { TELANGANA: { TDP: 'nda' }, PUDUCHERRY: { AINRC: 'nda' }, NAGALAND: { NPF: 'nda' } },
  2019: { 'JAMMU & KASHMIR': { JKN: 'upa' } },
  2024: { 'ANDHRA PRADESH': { TDP: 'nda', JnP: 'nda', CPI: 'india', 'CPI(M)': 'india' }, 'JAMMU & KASHMIR': { JKN: 'india' }, TRIPURA: { 'CPI(M)': 'india' }, LAKSHADWEEP: { NCP: 'nda' } },
};
const NATIONAL = { nda: 'NDA', upa: 'UPA', india: 'INDIA' };
export function allianceOf(party, state, year) {
  const rows = CFG?.results?.alliances?.[electionOf(state, year)];
  if (rows) {
    const x = rows.filter(([, , , ps]) => ps.includes(party));
    return x.length !== 1 ? null : { id: x[0][2] || slug(x[0][1]), label: NATIONAL[x[0][2]] || x[0][1] };
  }
  const id = PARTNERS[year]?.[state]?.[party] || (party === 'BJP' ? 'nda' : party === 'INC' ? (year >= 2024 ? 'india' : 'upa') : null);
  return id && { id, label: NATIONAL[id] };
}

let CFG = null;
let plan = new Map();   // year -> [{st, el}]: the states coloured by seat result and their election

/** The states to colour by seat result: {year: [{st, el}]}. mapped(year): the states with a hexagon map that year. */
export function planFill(cfg, years, mapped) {
  CFG = cfg;
  plan = new Map(years.map((y) => {
    const have = mapped(y);
    const out = [];
    for (const el of cfg.results?.elections || []) {
      if (el.house !== 'LS' || el.year !== y) continue;
      for (const st of el.states || [el.state]) if (!have.has(st)) out.push({ st, el });
    }
    return [y, out];
  }));
  return plan;
}

const totals = () => Object.entries(CFG?.results?.state_totals || {}).map(([k, x]) => ({ st: k.slice(0, -5), year: +k.slice(-4), ...x }));
/** States with nothing but a total for a year (Jammu & Kashmir 2024): coloured as a state, blank as seats and hexagons.
 *  For a party's share those where it has 5% or more. */
export const totalsOnly = (s, year) => totals().filter((t) => t.year === year && (!partyKey(s) || t.parties.some(names(partyKey(s)))));

/** The key of a state's election of a year: ap_ge2014 for Telangana too. */
const electionOf = (st, year) => plan.get(year)?.find((f) => f.st === st)?.el.key || totals().find((t) => t.st === st && t.year === year)?.file.split('/')[1];

const isLead = (s) => s.id === 'in_ge_lead';
const isBloc = (s) => s.id === 'in_ge_bloc_lead';
const isVotes = (s) => s.id === 'in_ge_votes';
const partyKey = (s) => /^in_ge_(.+)_share$/.exec(s.id)?.[1] || null;
const names = (key) => (p) => slug(NOW_CALLED[p] || p) === key;
/** Is a party of the results the one whose vote share an all-India layer shows (also under its earlier name)? */
export const isParty = (s) => names(partyKey(s));

/** A party's share in a year it still had its earlier name: a line for the notice, or ''. */
export function earlierName(key, year) {
  const [old, now] = Object.entries(NOW_CALLED).find(([, p]) => `${slug(p)}_share` === key) || [];
  return old && year < RENAMED_IN[old] ? `${now} was called ${old} until ${RENAMED_IN[old]}. ` : '';
}

/** The states coloured by seat result on a layer in a year: all of them, or for a party's share those where it has 5% or more. */
export function fillStates(s, year) {
  const all = plan.get(year) || [];
  const key = partyKey(s);
  if (!key) return all;
  const is = names(key);
  return all.filter(({ el }) => el.maps.some((m) => is(/^(.+?) vote share$/.exec(m.l || '')?.[1] || '')));
}

/** The parties that lead seats of the filled states, as the results' own maps list them: {party, colour, year}. */
const winnersOf = (year) => (plan.get(year) || []).flatMap(({ st, el }) => (el.maps.find((m) => m.s === 'win')?.c || [])
  .filter(([id]) => id !== 'others' && id !== 'IND').map(([id, , color]) => ({ party: id, color, year, st })));
/** The other parties with 5% or more there: one may lead a segment or two, which only the seats' own file tells. */
const othersOf = (year) => (plan.get(year) || []).flatMap(({ st, el }) => el.maps.map((m) => /^([^+]+) vote share$/.exec(m.l || '')?.[1])
  .filter((p) => p && p !== 'Others').map((party) => ({ party, st, silent: true })));

/**
 * Adds to a joined category layer the parties (alliances) that lead only in states coloured by seat result, before Others, and
 * their years to the others. The categories already there keep their names and colours. A party that may lead (othersOf) gets
 * its place without a year: the legend leaves it out until `reader` finds a seat it leads. parts: the layer's states with their
 * code tables, which follow. colours: the ones to choose from.
 */
export function addCategories(s, parts, colours) {
  const cats = s.categories;
  const lead = CFG.variables.find(isLead)?.categories || [];
  const fresh = [];
  for (const y of plan.keys()) {
    for (const { party, color, st, silent } of [...winnersOf(y), ...othersOf(y)]) {
      const at = find([...cats, ...fresh], s, party, st, y);
      if (at) { if (!silent && !at.years.includes(y)) at.years = [...at.years, y].sort(); continue; }
      fresh.push({ id: slug(party), label: party, ...(isBloc(s) && allianceOf(party, st, y)), color, years: silent ? [] : [y] });
    }
  }
  if (!fresh.length) return;
  // colours: the later name's; on the alliance layer the party's own of the party layer; the results'; else the one of
  // `colours` farthest from every colour on the map in the same years
  const all = [...cats];
  for (const c of fresh) {
    const same = NOW_CALLED[c.label] && cats.find((x) => up(x.label) === up(NOW_CALLED[c.label]));
    const free = (x) => x && !all.some((k) => k.color.toLowerCase() === x.toLowerCase());
    const near = (x) => Math.min(...all.filter((k) => !c.years.length || k.years.some((y) => c.years.includes(y))).map((k) => apart(x, k.color)));
    c.color = same?.color || [isBloc(s) && lead.find((x) => up(x.label) === up(c.label))?.color, c.color].find(free)
      || colours.filter(free).sort((a, b) => near(b) - near(a))[0];
    all.push(c);
  }
  const o = cats.findIndex((c) => c.id === OTH);
  const at = o < 0 ? cats.length : o;
  cats.splice(at, 0, ...fresh);
  for (const p of parts) p.map = p.map.map((x) => (x >= at ? x + fresh.length : x));
}

/** How far apart two colours (#rrggbb) are to the eye, roughly. */
function apart(a, b) {
  const [x, y] = [a, b].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  return 2 * (x[0] - y[0]) ** 2 + 4 * (x[1] - y[1]) ** 2 + 3 * (x[2] - y[2]) ** 2;
}

/** The category of a leading party on a layer, or undefined. */
function find(cats, s, party, st, year) {
  if (isBloc(s)) {
    const id = allianceOf(party, st, year)?.id;
    if (id) return cats.find((c) => c.id === id);
    return cats.find((c) => c.id === slug(party)) || cats.find((c) => up(c.label) === up(party));
  }
  return cats.find((c) => up(c.label) === up(party));
}

/** What a result (a seat, or the sum of several: w none) is on a layer: a category code, a share, votes; null without a value. */
function reader(s, st, year) {
  if (isVotes(s)) return (u) => u.tv ?? null;
  const key = partyKey(s);
  if (key) {
    const is = names(key);
    return (u) => (u.tv ? (u.p || []).reduce((t, [p, v]) => t + (is(p) ? v || 0 : 0), 0) / u.tv : null);
  }
  const code = new Map();
  const oth = s.categories.findIndex((c) => c.id === OTH);
  return (u) => {
    const w = u.w || topOf(u, isBloc(s) ? (p) => allianceOf(p, st, year)?.id || p : (p) => p);
    if (!w) return null;
    if (!code.has(w)) {
      const c = find(s.categories, s, w, st, year) || s.categories.find((x) => x.id === w) || s.categories[oth];
      if (c && !c.years.includes(year)) c.years = [...c.years, year].sort();   // leads a seat or two: known only from the file
      code.set(w, s.categories.indexOf(c));
    }
    const k = code.get(w);
    return k < 0 ? null : k;
  };
}

/** The party (or alliance) with the most votes in a sum of seats. Independents are no party: each candidate stands alone. */
function topOf(u, group) {
  const t = new Map();
  const add = (k, v) => t.set(k, (t.get(k) || 0) + (v || 0));
  for (const [p, v] of u.p || []) if (p !== 'IND') add(group(p), v);
  for (const [name, p, v] of u.c || []) if (p === 'IND') add(`IND ${name}`, v);
  const top = [...t.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return top?.startsWith('IND ') ? 'IND' : top;
}

/** A district or state: the votes of its seats. A segment ECI's report gives without a total (a candidate's votes left blank)
 *  counts with the votes it gives. */
function sum(us) {
  const p = new Map();
  let tv = 0;
  for (const u of us) { tv += u.tv ?? (u.p || []).reduce((t, [, v]) => t + (v || 0), u.nota || 0); for (const [q, v] of u.p || []) p.set(q, (p.get(q) || 0) + (v || 0)); }
  return { tv, p: [...p.entries()], c: us.flatMap((u) => u.c || []) };
}

const tables = new Map();   // `${layer}|${year}` -> Promise<table>
const ready = new Map();    // the same, once here (the hover text cannot wait)

/** Per seat its value on a layer in a year, and which states' hexagons may take it. */
function table(s, year) {
  const k = `${s.id}|${year}`;
  if (!tables.has(k)) {
    const p = make(s, year).then((t) => { if (t.partial) tables.delete(k); ready.set(k, t); return t; });
    p.catch(() => tables.delete(k));
    tables.set(k, p);
  }
  return tables.get(k);
}

async function make(s, year) {
  const U = units();
  const sid = new Map(U.state.map((u) => [u.key, u.id]));
  const fills = fillStates(s, year).filter((f) => sid.has(f.st));
  // every filled state's election, also where the layer has no value there: a hexagon belongs to one seat on all layers
  const all = plan.get(year).filter((f) => sid.has(f.st));
  const els = [...new Set(all.map((f) => f.el))];
  const got = await Promise.all(els.map((el) => Promise.all([load(el, 'ac'), load(el, 'pc')])));
  const lv = (n) => ({ v: new Float32Array(n).fill(NaN), of: new Int8Array(n).fill(-1) });   // of: the election with the seat's result
  const t = { ac: lv(U.ac.length), pc: lv(U.pc.length), units: new Map(), partial: false, els,
    covers: els.map((el) => Uint8Array.from(U.state, (u) => ((el.states || [el.state]).includes(u.key) ? 1 : 0))) };
  for (const f of all) {
    const { st, el } = f;
    const e = els.indexOf(el);
    const [A, P] = got[e];
    if (!A || !P) { t.partial = true; continue; }
    const id = sid.get(st);
    const seats = { ac: [], pc: [] };
    for (const [level, x] of [['ac', A], ['pc', P]]) for (const [i, u] of Object.entries(x.u)) if (U[level][+i].st === id) seats[level].push([+i, u]);
    for (const level of ['ac', 'pc']) for (const [i] of seats[level]) t[level].of[i] = e;
    if (!fills.includes(f)) continue;
    const read = reader(s, st, year);
    for (const level of ['ac', 'pc']) for (const [i, u] of seats[level]) t[level].v[i] = read(u) ?? NaN;
    // districts: the sum of the segments that lie mostly inside, as elsewhere on the website; without segments, its Lok Sabha seat
    const dist = new Map();
    for (const [i, u] of seats.ac) { const d = U.ac[i].d; if (d >= 0 && U.district[d].st === id) { if (!dist.has(d)) dist.set(d, []); dist.get(d).push(u); } }
    for (const [d, us] of dist) t.units.set(`district:${d}`, read(sum(us)));
    if (!seats.ac.length) {
      const own = U.district.filter((d) => d.st === id && !d.nod);
      const seatOf = own.map((d) => seats.pc.filter(([i]) => { const b = U.pc[i].bbox; return d.lp && d.lp[0] >= b[0] && d.lp[0] <= b[2] && d.lp[1] >= b[1] && d.lp[1] <= b[3]; }));
      own.forEach((d, j) => {
        const [x] = seatOf[j];
        const alone = seatOf.filter((y) => y[0] && x && y[0][0] === x[0]).length === 1;   // votes: only where the district is the seat
        if (seatOf[j].length === 1 && (!isVotes(s) || alone)) t.units.set(`district:${d.id}`, read(x[1]));
      });
    }
    if (seats.pc.length) t.units.set(`state:${id}`, read(sum(seats.pc.map(([, u]) => u))));
  }
  return t;
}

/** Colours the cells of a set that no state's own hexagon map holds (out: the joined values, NaN where none). out.seat marks
 *  them: a change is never taken between a hexagon's own votes and a seat's result (lens.js). */
export async function fillCells(cs, s, year, out) {
  if (isVotes(s) || !fillStates(s, year).length) return;
  const t = await table(s, year);
  if (t.partial) out.partial = true;   // a file did not load: asked for again next time
  const { ac, pc, covers } = t;
  const seat = new Uint8Array(cs.n);
  for (let i = 0; i < cs.n; i++) {
    if (out[i] - out[i] === 0) continue;
    const a = cs.a[i]; const p = cs.p[i]; const st = cs.s[i];
    if (st < 0) continue;
    if (a >= 0 && ac.of[a] >= 0) { if (covers[ac.of[a]][st]) out[i] = ac.v[a]; } else if (p >= 0 && pc.of[p] >= 0 && covers[pc.of[p]][st]) out[i] = pc.v[p];
    if (out[i] - out[i] === 0) seat[i] = 1;
  }
  out.seat = seat;
}

/** Values of the units of a level that no state's own map holds (out: value per unit id, null where none); false: nothing here. */
export async function fillUnits(s, level, year, out) {
  const U = units();
  const t = fillStates(s, year).length ? await table(s, year) : null;
  let any = false;
  const put = (id, x) => { if (out[id] == null && x != null && Number.isFinite(x)) { out[id] = x; any = true; } };
  if (t) for (const u of U[level]) put(u.id, t[level] ? t[level].v[u.id] : t.units.get(`${level}:${u.id}`));
  if (level === 'state') {
    await Promise.all(totalsOnly(s, year).map(async ({ st, file }) => {
      const u = U.state.find((x) => x.key === st);
      const f = u && await load({ files: { state: file } }, 'state');
      const d = f?.u?.[String(u.id)];
      if (d) put(u.id, reader(s, st, year)({ tv: d.tv, p: d.p }));
    }));
  }
  return any;
}

/** Fetch what a layer needs ahead of time. */
export const warmFill = (s, year) => (isVotes(s) || !fillStates(s, year).length ? Promise.resolve() : table(s, year));

/** The seat a hexagon (its state, segment and seat ids) is coloured by on a layer: {level, id, el}, or null when it is not. */
export function seatBehind(s, year, { s: st, a, p }) {
  const t = s?.nation && !isVotes(s) ? ready.get(`${s.id}|${year}`) : null;
  if (!t || st < 0) return null;
  const at = (level, id) => (t.covers[t[level].of[id]][st] && Number.isFinite(t[level].v[id]) ? { level, id, el: t.els[t[level].of[id]] } : null);
  if (a >= 0 && t.ac.of[a] >= 0) return at('ac', a);
  return p >= 0 && t.pc.of[p] >= 0 ? at('pc', p) : null;
}

/** The line under a value: whose result it is. */
export const seatLine = (x) => `Official result of the ${x.level === 'ac' ? 'Vidhan Sabha segment' : 'Lok Sabha seat'} ${units()[x.level][x.id].name}, not of this hexagon`;

/** For the card of a hexagon (its state, segment and seat ids) in a state coloured by seat result: the seat, and its leading
 *  party and alliance, the share on the map and the shares of its three largest parties as {s: layer, v, year}; or null. */
export async function seatFigures(s, year, cell) {
  const layers = CFG.variables.filter((x) => x.nation && x.years.includes(year));
  const lead = layers.find(isLead);
  if (!lead) return null;
  await table(lead, year);
  const seat = seatBehind(lead, year, cell);
  if (!seat) return null;
  const u = (await load(seat.el, seat.level))?.u[seat.id];
  const big = [...(u?.p || [])].sort((a, b) => (b[1] || 0) - (a[1] || 0)).slice(0, 3).map(([p]) => layers.find((x) => names(partyKey(x))(p)));
  const show = [lead, layers.find(isBloc), partyKey(s) ? s : null, ...big].filter((x, i, all) => x && all.indexOf(x) === i);
  const figs = await Promise.all(show.map(async (x) => ({ s: x, year, v: (await table(x, year))[seat.level].v[seat.id] })));
  return { ...seat, figs: figs.filter((f) => Number.isFinite(f.v)) };
}
