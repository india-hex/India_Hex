// A "lens" is what the map is showing: a series, a year, and how to read it (value, change
// between years, per km²). Hex and unit numbers are both computed through it, so every view,
// legend, ranking and tooltip agrees.
import './whole.js';
import * as HX from './data/hexstore.js';
import { periodLabel, scaleKind } from './scales.js';
import { rawUnitValues, comboAt } from './data/units.js';
import { combinedLens } from './data/combine.js';
import { nationValues, nationUnitValues, nationStates } from './data/nation.js';

/** A series' values: its own files, or (all-India Lok Sabha, data/nation.js) its states' files joined. */
const seriesValues = (cs, s, year) => (s.nation ? nationValues(cs, s, year) : HX.values(cs, s, year));

let CFG = null;
let BY_ID = new Map();

export function initLens(cfg) {
  CFG = cfg;
  BY_ID = new Map(cfg.variables.map((s) => [s.id, s]));
  PARTS = null;
}

export const seriesById = (id) => BY_ID.get(id) || null;
export const allSeries = () => CFG.variables;

/**
 * Categories and their parts: a series may name a `parent` (config.json; e.g. Hospitals -> Health facilities).
 * partsOf: the series that name this one, in menu order; familyOf: a category and its parts, for either of them, or null.
 */
let PARTS = null;
export function partsOf(id) {
  if (!PARTS) {
    PARTS = new Map();
    for (const s of CFG.variables) if (s.parent && BY_ID.has(s.parent)) { if (!PARTS.has(s.parent)) PARTS.set(s.parent, []); PARTS.get(s.parent).push(s); }
  }
  return PARTS.get(id) || [];
}
export function familyOf(s) {
  const top = s && (BY_ID.get(s.parent) || s);
  const parts = top ? partsOf(top.id) : [];
  return parts.length ? [top, ...parts] : null;
}

/** A year's mark on a series (config mark_by_year, e.g. "*" on a year a team environment borrowed from India Hex's own
 *  estimates: Karnataka Assembly 2013), '' when none. Data-driven: no series, year or state is named in the code. */
export const markOf = (s, year) => (s && year != null && s.mark_by_year?.[String(year)]) || '';
/** A series' year as the website writes it, with its mark: 2013*. */
export const yearLabel = (s, year, short = false) => (year == null ? '' : `${periodLabel(year, short, s?.period)}${markOf(s, year)}`);
/** The footnote of the marked years among `years` ("* Internal: ..."), '' when none is marked. */
export function markNote(s, years) {
  const ms = [...new Set((years || []).map((y) => markOf(s, y)).filter(Boolean))];
  return ms.length ? `${ms.join(' ')} ${s.mark_note || ''}`.trim() : '';
}

/** Build the lens for a state (optionally overridden, e.g. the right side of compare). */
export function lensOf(st, over = {}) {
  const o = { ...st, ...over };
  const s = BY_ID.get(o.var);
  if (!s) return { none: true, id: 'none', label: 'Outline only' };
  const years = s.years || [];
  const dflt = years.includes(s.default_year) ? s.default_year : years[years.length - 1];
  const year = years.length ? (years.includes(o.year) ? o.year : dflt) : null;
  const categorical = s.type === 'categorical';
  const canChange = years.length >= 2 && CFG.features.change_mode && !categorical;
  const mode = canChange && o.mode === 'change' ? 'change' : 'value';
  let from = null;
  if (mode === 'change') {
    from = years.includes(o.from) && o.from < year ? o.from : years[0];
    if (from === year) from = years[0];
  }
  const density = !!(o.density && s.density && CFG.features.density_toggle);
  const pctChange = mode === 'change' && s.agg === 'sum';
  const kind = scaleKind(s, mode);   // count | share | level | diverging | cat: how it is classed (scales.js)
  const diverging = kind === 'diverging';
  let unitLabel = categorical ? '' : s.unit && s.format !== 'pct' ? s.unit : '';   // shares: fmtValue writes the %
  if (density) unitLabel = `${s.unit ? `${s.unit} ` : ''}per km²`;
  if (mode === 'change') unitLabel = pctChange ? '% change' : s.format === 'pct' ? 'percentage points' : `change${s.unit ? ` (${s.unit})` : ''}`;
  return {
    id: s.id, series: s, label: s.label, note: s.note, group: s.group, years, year, from, mode, density,
    pctChange, diverging, kind, ramp: s.ramp, format: density ? 'dec2' : s.format, agg: s.agg, unitLabel,
    categorical, fixedBreaks: mode === 'value' && !density && s.fixed_breaks ? s.fixed_breaks : null,
    // an all-India layer (data/nation.js): the states it colours in the year(s) shown
    states: s.nation ? nationStates(s, [year, from]) : s.states || null,
    caveat: s.caveat || '', naLabel: s.na_label || '',
    title: `${s.label}${density ? ' per km²' : ''}${mode === 'change' ? `, change ${yearLabel(s, from)}–${yearLabel(s, year)}` : year ? `, ${yearLabel(s, year)}` : ''}`,
    markNote: markNote(s, mode === 'change' ? [from, year] : [year]),
  };
}

/** The second variable of the map (store var2, year2), as a lens; null without one. */
export const lens2Of = (st) => (st.var2 && BY_ID.has(st.var2) ? lensOf(st, { var: st.var2, year: st.year2, mode: 'value', density: false }) : null);

/** The third to fifth variable (store more: 'id' or 'id:year'), as lenses; they are never on the map. Only beside a second variable. */
export const moreOf = (st) => (!st.var2 ? [] : (st.more || []).map((x) => x.split(':')).filter(([id]) => BY_ID.has(id) && id !== st.var && id !== st.var2)
  .map(([id, y]) => lensOf(st, { var: id, year: y ? +y : null, mode: 'value', density: false })));

/** Resolutions at which every year this lens needs is published. */
export function resAvailable(lens, res) {
  if (lens.none) return true;
  const ys = lens.series.res_years[String(res)];
  if (!ys) return false;
  const need = lens.mode === 'change' ? [lens.year, lens.from] : [lens.year];
  return need.every((y) => ys.includes(y));
}

function combine(v, v0, lens, area) {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let x = v[i];
    const a = area ? (typeof area === 'number' ? area : area[i]) : 1;
    if (lens.mode === 'change') {
      const y0 = v0[i];
      if (lens.pctChange) x = y0 > 0 ? ((x - y0) / y0) * 100 : NaN;
      else x = lens.density ? (x - y0) / a : x - y0;
    } else if (lens.density) x /= a;
    out[i] = x;
  }
  if (v.partial || v0?.partial) out.partial = true;
  // all-India Lok Sabha: a seat's result in one year and the hexagon's own votes in the other are not compared (data/seatfill.js)
  if (lens.mode === 'change' && (v.seat || v0?.seat)) for (let i = 0; i < v.length; i++) if ((v.seat?.[i] || 0) !== (v0.seat?.[i] || 0)) out[i] = NaN;
  // NA cells (no data) stay flagged through change and density views
  if (v.na || v0?.na) { out.na = new Uint8Array(v.length); for (let i = 0; i < v.length; i++) out.na[i] = (v.na?.[i] || v0?.na?.[i]) ? 1 : 0; }
  return out;
}

/** Values for every cell of a CellSet, or null when this lens isn't published at its resolution. */
export async function hexValues(cs, lens) {
  if (lens.none || !resAvailable(lens, cs.res)) return null;
  const [v, v0] = await Promise.all([
    seriesValues(cs, lens.series, lens.year),
    lens.mode === 'change' ? seriesValues(cs, lens.series, lens.from) : null,
  ]);
  if (!v) return null;
  if (lens.mode !== 'change' && !lens.density) return v; // the stored values themselves: shared, never written to
  return combine(v, v0, lens, lens.density ? cs.area : null);
}

/** Values for every unit of a level (index = unit id), or null. */
export async function unitValues(level, lens, units) {
  if (lens.none) return null;
  const [v, v0] = await Promise.all([
    lens.series.nation ? nationUnitValues(lens.series, level, lens.year) : rawUnitValues(lens.id, level, lens.year),
    lens.mode !== 'change' ? null : lens.series.nation ? nationUnitValues(lens.series, level, lens.from) : rawUnitValues(lens.id, level, lens.from),
  ]);
  if (!v) return null;
  const f = Float64Array.from(v, (x) => (x == null ? NaN : x));
  const f0 = v0 ? Float64Array.from(v0, (x) => (x == null ? NaN : x)) : null;
  const out = combine(f, f0, lens, lens.density ? units[level].map((u) => u.area || NaN) : null);
  const c = comboAt(level); // several places on show: their value together, beside the units' own
  if (c) out[c.id] = (await combinedLens(lens, { level, id: c.id, ids: c.ids })).v ?? NaN;
  return out;
}

/** All-India breaks precomputed by the pipeline (value mode, no density), else null. */
export function indiaBreaks(lens, res) {
  if (lens.none || lens.categorical || lens.mode === 'change') return null;
  if (lens.fixedBreaks) return lens.fixedBreaks;
  const b = lens.series.breaks?.[String(res)]?.[lens.year == null ? 'None' : String(lens.year)];
  if (!b || !b.length) return null;
  if (!lens.density) return b;
  return b.map((x) => x / HXarea(res));
}

/** [min, max] of the published All-India file behind indiaBreaks (legend ends), else null. */
export function indiaRange(lens, res) {
  if (lens.none || lens.categorical || lens.mode === 'change') return null;
  const r = lens.series.range?.[String(res)]?.[lens.year == null ? 'None' : String(lens.year)];
  if (!r) return null;
  return lens.density ? r.map((x, i) => (i < 2 ? x / HXarea(res) : x)) : r;   // [min, max(, capped)]
}

const AREAS = { 6: 36.129, 7: 5.161, 8: 0.737 };
const HXarea = (res) => AREAS[res];
