// All-India Lok Sabha layers, joined in the browser (21 Dec 2026).
//
// For each Lok Sabha year in YEARS, the states' own Lok Sabha hexagon layers (Elections > <state> > Lok Sabha) are drawn
// together as one layer: Leading party, Leading alliance, Votes polled and each party's vote share. No new data: every
// value is read from the state's own files, each cell from the layer of the state it lies in (CellSet `s`), each seat
// from its own state's. A state with no hexagon map for the year is coloured by its official seat results
// (data/seatfill.js). Categories get one colour each across India: parties are matched by their name, alliances by the
// national alliance they belong to (data/alliances.js).
import '../whole.js';
import * as HX from './hexstore.js';
import { unitArray, units, withCombo } from './units.js';
import { NATIONAL, nationalOf } from './alliances.js';
import * as FILL from './seatfill.js';
import { PARTY_COLOURS } from './partycolours.js';

export const YEARS = [2014, 2019, 2024];
export const PREFIX = 'in_ge_';
const GROUP = `India Lok Sabha (${YEARS.join(', ')})`;
const MENU = ['Elections', 'India', 'Lok Sabha'];
const OTHERS = '#999999';
/** Distinct colours for categories whose own colour another category already has. */
const PALETTE = ['#E69F00', '#0072B2', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#882255', '#117733', '#44AA99',
  '#AA4499', '#DDCC77', '#88CCEE', '#332288', '#661100', '#999933', '#6699CC', '#AA4466', '#4477AA', '#228833',
  '#CCBB44', '#EE6677', '#66CCEE', '#F0E442', '#BB5566', '#004488', '#997700', '#EE7733', '#0077BB', '#33BBEE',
  '#EE3377', '#CC3311', '#009988', '#BBBBBB', '#000000'];

/** Beyond the palette: hues a golden angle apart, never grey. */
function spare(i) {
  const h = (i * 137.508) % 360; const sat = 0.62; const l = i % 2 ? 0.46 : 0.6;   // hex: the map reads #rrggbb only
  const f = (n) => { const k = (n + h / 30) % 12; const c = l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(c * 255).toString(16).padStart(2, '0'); };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** A state's own Lok Sabha hexagon series (not results, not booth counts). */
const isStateLs = (s) => s.menu?.[0] === 'Elections' && s.menu.length === 3 && s.menu[2] === 'Lok Sabha'
  && [1, 2].includes((s.states || []).length) && !s.unit_levels && !s.results && s.q && !s.id.startsWith(PREFIX);

/** The national layer a state series joins, or null: {key, kind, name}. */
function kindOf(s) {
  if (/_ge_lead$/.test(s.id)) return { key: 'lead', kind: 'cat' };
  if (/_ge_bloc_lead$/.test(s.id)) return { key: 'bloc_lead', kind: 'cat' };
  if (/_ge_votes$/.test(s.id)) return { key: 'votes', kind: 'num' };
  const m = /_ge_(.+)_share$/.exec(s.id);
  if (!m || m[1] === 'oth' || m[1].endsWith('_bloc')) return null;   // Others and alliances mean other parties in each state
  const n = /^(.+?) (?:vote )?share$/.exec(s.label || '');
  if (!n || n[1].includes('+')) return null;
  const key = n[1].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return key ? { key: `${key}_share`, kind: 'num', name: n[1] } : null;
}

const mostCommon = (xs) => {
  const c = new Map();
  for (const x of xs) if (x != null) c.set(x, (c.get(x) || 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([x]) => x);
};

/** One national category list for the states' categories, and per state series its code -> national code (p.map). Parties are
 *  joined by name. Alliances (blocs: the settings) by the national alliance they stand for in that state, else by name; a
 *  party on its own keeps its colour of the party map (parties: that map's categories). */
function joinCategories(parts, blocs = null, parties = []) {
  const by = new Map();   // joined name -> {id, labels, colours, years, n}
  const own = new Map(parties.map((c) => [c.label.toUpperCase(), c.color]));
  const joined = ({ s, years }, c) => {
    if (!blocs) return { id: c.id, label: c.label, key: c.id === 'oth' ? 'oth' : String(c.label || c.id).toUpperCase() };
    // an alliance stands for the same national alliance in all of a state's years (pipeline/alliances.py checks it)
    const state = s.id.replace(/_bloc_lead$/, '');
    const x = years.map((y) => nationalOf(blocs, state + y, c.id, c.label)).find((y) => NATIONAL[y.id]) || nationalOf(blocs, '', c.id, c.label);
    return { ...x, key: x.id };
  };
  for (const p of parts) {
    for (const c of p.s.categories || []) {
      const { id, label, key } = joined(p, c);
      if (!by.has(key)) by.set(key, { id, key, labels: [], colours: [], years: new Set(), n: 0 });
      const x = by.get(key);
      x.labels.push(label); x.colours.push(c.color); x.n++;
      (c.years || []).forEach((y) => p.years.includes(y) && x.years.add(y));
    }
  }
  const xs = [...by.values()].filter((x) => x.years.size)
    .sort((a, b) => (a.id === 'oth') - (b.id === 'oth') || b.n - a.n || a.id.localeCompare(b.id));
  const label = (x) => (x.id === 'oth' ? 'Others' : mostCommon(x.labels).sort((a, b) => a.length - b.length)[0]);
  const fixed = (x) => (x.id === 'oth' ? OTHERS : blocs ? NATIONAL[x.id]?.[1] || own.get(label(x).toUpperCase()) : PARTY_COLOURS[label(x)]);
  const used = new Set([OTHERS, ...xs.map(fixed).filter(Boolean)]);
  const cats = xs.map((x) => {
    let k = used.size;
    while (!fixed(x) && used.has(spare(k))) k++;
    const color = fixed(x) || mostCommon(x.colours).find((c) => !used.has(c)) || PALETTE.find((c) => !used.has(c)) || spare(k);
    used.add(color);
    return { id: x.id, label: label(x), color, years: YEARS.filter((y) => x.years.has(y)) };
  });
  const idx = new Map(xs.map((x, i) => [x.key, i]));
  for (const p of parts) p.map = Int16Array.from((p.s.categories || []).map((c) => idx.get(joined(p, c).key) ?? -1));
  return cats;
}

let NAMES = new Map();   // state key -> name as the results write it (units load later)
const stateList = (keys) => {
  const U = units();
  const title = (k) => NAMES.get(k) || String(k).toLowerCase().replace(/(^|[\s(])\w/g, (c) => c.toUpperCase());
  const name = (k) => U?.state.find((u) => u.key === k)?.name || title(k);
  return keys.map(name).sort((a, b) => a.localeCompare(b));
};

/** Push the all-India Lok Sabha series into cfg.variables (India only; call after the results expand, before the lens). */
export function expandNation(cfg) {
  const groups = new Map();   // national key -> {kind, name, parts: [{s, st, years}]}
  NAMES = new Map((cfg.results?.elections || []).map((e) => [e.state, e.state_name]));
  for (const s of cfg.variables) {
    if (!isStateLs(s)) continue;
    const k = kindOf(s);
    const years = (s.years || []).filter((y) => YEARS.includes(y));
    if (!k || !years.length) continue;
    if (!groups.has(k.key)) groups.set(k.key, { ...k, parts: [] });
    for (const st of s.states) groups.get(k.key).parts.push({ s, st, years }); // two: Jammu & Kashmir 2014, held in Ladakh too
  }
  FILL.planFill(cfg, YEARS, (y) => new Set((groups.get('lead')?.parts || []).filter((p) => p.years.includes(y)).map((p) => p.st)));
  const order = ['lead', 'bloc_lead', 'votes'];
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
    return groups.get(b).parts.length - groups.get(a).parts.length || a.localeCompare(b);
  });
  let parties = [];   // the categories of "Leading party", which comes first
  for (const key of keys) {
    const g = groups.get(key);
    const first = g.parts[0].s;
    const byYear = new Map(YEARS.map((y) => [y, g.parts.filter((p) => p.years.includes(y))]));
    const fills = new Map(YEARS.map((y) => [y, FILL.fillStates({ id: PREFIX + key }, y).map((f) => f.st)])); // coloured by seat result
    const years = YEARS.filter((y) => byYear.get(y).length || fills.get(y).length);
    const res_years = {};
    for (const r of ['6', '7', '8']) {
      const ys = years.filter((y) => byYear.get(y).some((p) => (p.s.res_years?.[r] || []).includes(y)) || (key !== 'votes' && fills.get(y).length));
      if (ys.length) res_years[r] = ys;
    }
    const na_acs = {};
    for (const y of years) {
      const ids = [...new Set(byYear.get(y).flatMap((p) => p.s.na_acs?.[String(y)] || []))];
      if (ids.length) na_acs[String(y)] = ids;
    }
    // every state with an election is coloured (all layers but most of the parties' shares): the notice needs no list of them
    const whole = (y) => { const l = groups.get('lead'); return !!l && l.parts.filter((p) => p.years.includes(y)).length === byYear.get(y).length && FILL.fillStates({ id: `${PREFIX}lead` }, y).length === fills.get(y).length; };
    const coverage = {};
    for (const y of years) {
      coverage[String(y)] = { warn: 'notice', message: coverText(key, y, stateList(byYear.get(y).map((p) => p.st)), stateList(fills.get(y)), whole(y)) };
    }
    const s = {
      id: `${PREFIX}${key}`, group: GROUP, menu: MENU, years, default_year: years[years.length - 1], res_years, q: {}, breaks: {},
      states: [...new Set([...g.parts.map((p) => p.st), ...[...fills.values()].flat()])], na_acs, coverage, na_label: 'NA: incomplete booth data',
      caveat: `All India: each state's own Lok Sabha hexagon map, joined. ${first.caveat || ''}`.trim(), unit: first.unit || '',
      density: !!first.density, dtype: first.dtype, agg: first.agg, format: first.format,
      ramp: mostCommon(g.parts.map((p) => p.s.ramp))[0] || first.ramp,
    };
    if (g.kind === 'cat') {
      Object.assign(s, { type: 'categorical', format: 'cat', agg: 'lead', ramp: 'cat', label: key === 'lead' ? 'Leading party' : 'Leading alliance' });
      if (key === 'lead') parties = s.categories = joinCategories(g.parts);
      else s.categories = joinCategories(g.parts, cfg, parties);
      FILL.addCategories(s, g.parts, [...PALETTE.slice(0, -2), ...Array.from({ length: 90 }, (_, i) => spare(i))]);   // no grey, no black
      s.note = key === 'lead'
        ? 'The party with the most votes in the hexagon, from each state\'s own Lok Sabha map; one colour per party across India'
        : 'The alliance of the party with the most votes in the hexagon: an alliance has the hexagons of its parties. A party that stood on its own in a state is listed under its own name';
    } else {
      s.type = 'numeric';
      s.label = key === 'votes' ? 'Votes polled' : `${g.name} ${g.name === 'NOTA' ? 'share' : 'vote share'}`;
      s.note = key === 'votes' ? 'Votes polled, from each state\'s own Lok Sabha map' : `${s.label} in the states where the party's share is on the state's own Lok Sabha map`;
    }
    Object.defineProperty(s, 'nation', { value: { parts: byYear, fills, whole }, enumerable: false });
    cfg.variables.push(s);
  }
}

const OWN = 'Each state\'s map has its own coverage note (Elections > that state > Lok Sabha).';
const seatText = (key, names) => `${names.join(', ')}: ${key === 'votes' ? 'votes per seat only, hexagons blank' : 'coloured by seat result'} (no booth map).`;
const totalText = (names) => `${names.join(', ')}: the state's total only, its seats were redrawn in 2022.`;

/** The notice of a year: first what is coloured by seat result, then the states on hexagons and those left blank. */
function coverText(key, year, hex, fill, whole) {
  const total = FILL.totalsOnly({ id: PREFIX + key }, year).map((t) => t.st);
  const nh = `${hex.length} state${hex.length === 1 ? '' : 's'}`;
  const by = fill.length ? `${seatText(key, fill)} ` : '';
  const redrawn = total.length ? `${totalText(stateList(total))} ` : '';
  if (whole) return `${by}${redrawn}${nh} on hexagons. ${OWN}`;
  return `${by}${redrawn}${FILL.earlierName(key, year)}${hex.length ? `On hexagons in ${nh}: ${hex.join(', ')}. ` : ''}Other states are not shaded. ${OWN}`;
}

/** The notice with one state open that is coloured by seat result: that state's words only; '' for the other states. */
export function stateNotice(s, year, st) {
  const key = s.id.slice(PREFIX.length);
  if (s.nation.fills.get(year)?.includes(st)) return seatText(key, stateList([st]));
  return FILL.totalsOnly(s, year).some((t) => t.st === st) ? totalText(stateList([st])) : '';
}

/** The notice of a change between two years: which states are compared by seat result, which are blank on hexagons because
 *  only one of the years has a booth map. st: with one state open, its words only (null for a state with a map in both). */
export function changeNotice(s, from, year, st) {
  const key = s.id.slice(PREFIX.length);
  const hex = (y) => (s.nation.parts.get(y) || []).map((p) => p.st);
  const [f0, f1, h0, h1] = [s.nation.fills.get(from) || [], s.nation.fills.get(year) || [], hex(from), hex(year)];
  const pick = (xs) => (st ? xs.filter((x) => x === st) : xs);
  const seats = pick(key === 'votes' ? [...new Set([...f0, ...f1])] : f0.filter((x) => f1.includes(x)));
  const one = pick(key === 'votes' ? [] : [...f0.filter((x) => h1.includes(x)), ...f1.filter((x) => h0.includes(x))]);
  const out = [];
  if (seats.length) out.push(seatText(key, stateList(seats)));
  if (one.length) out.push(`${stateList(one).join(', ')}: hexagons blank (booth map in one of the years only).`);
  if (st) return out.join(' ') || null;
  const both = stateList(h0.filter((x) => h1.includes(x)));
  if (both.length) out.push(`On hexagons in both years in ${both.length} state${both.length === 1 ? '' : 's'}: ${both.join(', ')}.`);
  return `${out.join(' ')} Other states are not shaded. ${OWN}`;
}

/** The states a layer colours in the given years, by hexagon map or seat result. */
export const nationStates = (s, years) => [...new Set(years.flatMap((y) => [...(s.nation.parts.get(y) || []).map((p) => p.st), ...(s.nation.fills.get(y) || [])]))];

let SID = null;
const stateId = (key) => {
  const U = units();
  if (!SID || SID.n !== U.state.length) { SID = new Map(U.state.map((u) => [u.key, u.id])); SID.n = U.state.length; }
  return SID.has(key) ? SID.get(key) : -1;
};

/** Float32Array for every cell of a CellSet: each cell from the series of its own state (NaN elsewhere). */
export function nationValues(cs, s, year) {
  const parts = (s.nation.parts.get(year) || []).filter((p) => (p.s.res_years?.[String(cs.res)] || []).includes(year));
  return HX.joinedValues(cs, parts.map((p) => ({ series: p.s, sid: stateId(p.st), map: p.map || null })), s, year, (out) => FILL.fillCells(cs, s, year, out));
}

/** Fetch what an all-India layer needs for a set ahead of time (hexstore.js warmValues). */
export const warmNation = (cs, s, year) => Promise.all([FILL.warmFill(s, year).catch(() => {}), ...(s.nation.parts.get(year) || [])
  .filter((p) => (p.s.res_years?.[String(cs.res)] || []).includes(year)).map((p) => HX.warmValues(cs, p.s, year).catch(() => {}))]);

/** Values of every unit of a level (index = unit id): each unit from the series of its own state, or null. */
export async function nationUnitValues(s, level, year) {
  const parts = s.nation.parts.get(year) || [];
  const vs = await Promise.all(parts.map((p) => unitArray(p.s.id, level, year).catch(() => null)));
  const list = units()[level];
  const out = new Array(list.length).fill(null);
  parts.forEach((p, j) => {
    const v = vs[j];
    if (!v) return;
    const sid = stateId(p.st);
    for (const u of list) {
      if ((level === 'state' ? u.id : u.st) !== sid) continue;
      const x = v[u.id];
      if (x == null) continue;
      out[u.id] = p.map ? (p.map[x] >= 0 ? p.map[x] : null) : x;
    }
  });
  const filled = await FILL.fillUnits(s, level, year, out);
  return filled || vs.some(Boolean) ? withCombo(out, s, level, year) : null;
}

/** The state series behind a national series for a state and year (e.g. for a hexagon's own figures), or null. */
export function nationPart(s, stateKey, year) {
  return s?.nation?.parts.get(year)?.find((p) => p.st === stateKey)?.s || null;
}
