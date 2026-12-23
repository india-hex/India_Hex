// All-India Lok Sabha layers, joined in the browser (np, 21 Dec 2026).
//
// For each Lok Sabha year in YEARS, the states' own Lok Sabha hexagon layers (Elections > <state> > Lok Sabha) are drawn
// together as one layer: Leading party, Leading alliance, Votes polled and each party's vote share. No new data: every
// value is read from the state's own files, each cell from the layer of the state it lies in (CellSet `s`), each seat
// from its own state's. A state with no hexagon map for the year stays unshaded. Categories (parties, alliances) are
// matched by their id across states and get one colour each across India.
import * as HX from './hexstore.js';
import { rawUnitValues, units } from './units.js';

export const YEARS = [2014, 2019, 2024];
export const PREFIX = 'in_ge_';
const GROUP = `India Lok Sabha (${YEARS.join(', ')})`;
const MENU = ['Elections', 'India', 'Lok Sabha'];
/** Alliance names that differ by state in the states' own labels ("BJP+AD / BJP+ADAL"), written once for India. */
const CANON = { nda: 'NDA', upa: 'UPA', india: 'INDIA', oth: 'Others' };
/** Alliances at all India, as in pipeline/hexled.py: the same alliance under a state's own id, a party that had no
 *  partners in its state, and fixed colours (UPA and INDIA are never on the map in the same year). */
const ALLIANCE = { bjp_jds: 'nda', inc_jds: 'upa', mva: 'india', mahayuti: 'nda' };
const ALONE = { bjp: 'BJP without partners', inc: 'INC without partners' };
const FIXED = { nda: '#E69F00', upa: '#0072B2', india: '#0072B2', bjp: '#F3C766', inc: '#7FB8D8' };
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
  && (s.states || []).length === 1 && !s.unit_levels && !s.results && s.q && !s.id.startsWith(PREFIX);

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

/** One national category list for the states' categories: parties joined by name, alliances by id; per state series, its
 *  code -> national code. */
function joinCategories(parts, blocs) {
  const by = new Map();   // id -> {label, colours, years, n}
  const idOf = (c) => (blocs && ALLIANCE[c.id]) || c.id;
  const keyOf = (c) => (blocs || CANON[c.id] ? idOf(c) : String(c.label || c.id).toUpperCase());
  for (const { s, years } of parts) {
    for (const c of s.categories || []) {
      const k = keyOf(c);
      if (!by.has(k)) by.set(k, { id: idOf(c), key: k, labels: [], colours: [], years: new Set(), n: 0 });
      const x = by.get(k);
      x.labels.push(c.label); x.colours.push(c.color); x.n++;
      (c.years || []).forEach((y) => years.includes(y) && x.years.add(y));
    }
  }
  const xs = [...by.values()].filter((x) => x.years.size)
    .sort((a, b) => (a.id === 'oth') - (b.id === 'oth') || b.n - a.n || a.id.localeCompare(b.id));
  const used = new Set([OTHERS, ...(blocs ? Object.values(FIXED) : [])]);
  const cats = xs.map((x) => {
    const label = CANON[x.id] || (blocs && ALONE[x.id]) || mostCommon(x.labels).sort((a, b) => a.length - b.length)[0];
    let color = x.id === 'oth' ? OTHERS : (blocs && FIXED[x.id]) || mostCommon(x.colours).find((c) => !used.has(c)) || PALETTE.find((c) => !used.has(c)) || spare(used.size);
    used.add(color);
    return { id: x.id, label, color, years: YEARS.filter((y) => x.years.has(y)) };
  });
  const idx = new Map(xs.map((x, i) => [x.key, i]));
  for (const p of parts) p.map = Int16Array.from((p.s.categories || []).map((c) => (idx.has(keyOf(c)) ? idx.get(keyOf(c)) : -1)));
  return cats;
}

const stateList = (keys) => {
  const U = units();
  const title = (k) => String(k).toLowerCase().replace(/(^|[\s(])\w/g, (c) => c.toUpperCase());   // units load later
  const name = (k) => U?.state.find((u) => u.key === k)?.name || title(k);
  return keys.map(name).sort((a, b) => a.localeCompare(b));
};

/** Push the all-India Lok Sabha series into cfg.variables (India only; call after the results expand, before the lens). */
export function expandNation(cfg) {
  const groups = new Map();   // national key -> {kind, name, parts: [{s, st, years}]}
  for (const s of cfg.variables) {
    if (!isStateLs(s)) continue;
    const k = kindOf(s);
    const years = (s.years || []).filter((y) => YEARS.includes(y));
    if (!k || !years.length) continue;
    if (!groups.has(k.key)) groups.set(k.key, { ...k, parts: [] });
    groups.get(k.key).parts.push({ s, st: s.states[0], years });
    // a state whose "Leading party" map holds alliances in some years (Karnataka 2019, 2024) is on the alliance map too
    const ally = k.key === 'lead' ? years.filter((y) => (s.categories || []).some((c) => ALLIANCE[c.id] && (c.years || []).includes(y))) : [];
    if (ally.length) {
      if (!groups.has('bloc_lead')) groups.set('bloc_lead', { key: 'bloc_lead', kind: 'cat', parts: [] });
      groups.get('bloc_lead').parts.push({ s, st: s.states[0], years: ally });
    }
  }
  const order = ['lead', 'bloc_lead', 'votes'];
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
    return groups.get(b).parts.length - groups.get(a).parts.length || a.localeCompare(b);
  });
  for (const key of keys) {
    const g = groups.get(key);
    const first = g.parts[0].s;
    const byYear = new Map(YEARS.map((y) => [y, g.parts.filter((p) => p.years.includes(y))]));
    const years = YEARS.filter((y) => byYear.get(y).length);
    const res_years = {};
    for (const r of ['6', '7', '8']) {
      const ys = years.filter((y) => byYear.get(y).some((p) => (p.s.res_years?.[r] || []).includes(y)));
      if (ys.length) res_years[r] = ys;
    }
    const na_acs = {};
    for (const y of years) {
      const ids = [...new Set(byYear.get(y).flatMap((p) => p.s.na_acs?.[String(y)] || []))];
      if (ids.length) na_acs[String(y)] = ids;
    }
    const coverage = {};
    for (const y of years) {
      const ss = stateList(byYear.get(y).map((p) => p.st));
      coverage[String(y)] = { warn: 'notice', message: `Lok Sabha ${y} on hexagons in ${ss.length} state${ss.length > 1 ? 's' : ''}: ${ss.join(', ')}. Other states have no hexagon map for this election and are not shaded. Each state's map has its own coverage note (Elections > that state > Lok Sabha).` };
    }
    const s = {
      id: `${PREFIX}${key}`, group: GROUP, menu: MENU, years, default_year: years[years.length - 1], res_years, q: {}, breaks: {},
      states: [...new Set(g.parts.map((p) => p.st))], na_acs, coverage, na_label: 'NA: incomplete booth data',
      caveat: `All India: each state's own Lok Sabha hexagon map, joined. ${first.caveat || ''}`.trim(), unit: first.unit || '',
      density: !!first.density, dtype: first.dtype, agg: first.agg, format: first.format,
      ramp: mostCommon(g.parts.map((p) => p.s.ramp))[0] || first.ramp,
    };
    if (g.kind === 'cat') {
      Object.assign(s, { type: 'categorical', format: 'cat', agg: 'lead', ramp: 'cat', label: key === 'lead' ? 'Leading party' : 'Leading alliance' });
      s.categories = joinCategories(g.parts, key === 'bloc_lead');
      s.note = key === 'lead'
        ? 'The party with the most votes in the hexagon, from each state\'s own Lok Sabha map; one colour per party across India'
        : 'The alliance with the most votes in the hexagon, as each state\'s own Lok Sabha map defines its alliances; a party that had no partners in a state is listed as "without partners"; states without alliance data are not shaded';
    } else {
      s.type = 'numeric';
      s.label = key === 'votes' ? 'Votes polled' : `${g.name} ${g.name === 'NOTA' ? 'share' : 'vote share'}`;
      s.note = key === 'votes' ? 'Votes polled, from each state\'s own Lok Sabha map' : `${s.label} in the states where the party's share is on the state's own Lok Sabha map`;
    }
    Object.defineProperty(s, 'nation', { value: { parts: byYear }, enumerable: false });
    cfg.variables.push(s);
  }
}

let SID = null;
const stateId = (key) => {
  const U = units();
  if (!SID || SID.n !== U.state.length) { SID = new Map(U.state.map((u) => [u.key, u.id])); SID.n = U.state.length; }
  return SID.has(key) ? SID.get(key) : -1;
};

/** Float32Array for every cell of a CellSet: each cell from the series of its own state (NaN elsewhere). */
export async function nationValues(cs, s, year) {
  const parts = s.nation.parts.get(year) || [];
  const got = await Promise.all(parts.map((p) => ((p.s.res_years?.[String(cs.res)] || []).includes(year)
    ? HX.values(cs, p.s, year).catch(() => null) : null)));
  const out = new Float32Array(cs.n).fill(NaN);
  let na = null;
  parts.forEach((p, j) => {
    const v = got[j];
    if (!v) return;
    const sid = stateId(p.st);
    for (let i = 0; i < cs.n; i++) {
      if (cs.s ? cs.s[i] !== sid : Number.isFinite(out[i])) continue;   // without a state per cell: the first state with a value
      const x = v[i];
      out[i] = p.map ? (Number.isFinite(x) && p.map[x] >= 0 ? p.map[x] : NaN) : x;
      if (v.na && v.na[i]) { na ||= new Uint8Array(cs.n); na[i] = 1; }
    }
  });
  out.na = na;
  return out;
}

/** Values of every unit of a level (index = unit id): each unit from the series of its own state, or null. */
export async function nationUnitValues(s, level, year) {
  const parts = s.nation.parts.get(year) || [];
  const vs = await Promise.all(parts.map((p) => rawUnitValues(p.s.id, level, year).catch(() => null)));
  if (!vs.some(Boolean)) return null;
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
  return out;
}

/** The state series behind a national series for a state and year (e.g. for a hexagon's own figures), or null. */
export function nationPart(s, stateKey, year) {
  return s?.nation?.parts.get(year)?.find((p) => p.st === stateKey)?.s || null;
}
