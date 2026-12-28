// Several places side by side (28 Dec 2026): the places on show, each with its own value, for every view that compares them
// (left panel, wide table, right panel, dots). The places are the ones "+ Add" collected: units of one level (store `sel`
// with ids) or hexagons of one size (store `hexes`). Nothing is worked out twice here: a unit's own value comes from
// lens.js unitValues, a hexagon's from hexValues, the value of all together from combine.js.
import '../whole.js';
import { findCell } from './hexstore.js';
import { units, isCombo, stateName } from './units.js';
import { combinedLens, combinedCells } from './combine.js';
import { nameOf } from './hexnames.js';
import { hexValues, unitValues, resAvailable } from '../lens.js';

const num = (x) => typeof x === 'number' && Number.isFinite(x);

/** Several places on show (units or hexagons)? */
export const several = (st) => (st.hexes.length > 1 ? 'hex' : !st.hex && isCombo(st.sel) ? 'unit' : '');
/** ... and each read on its own ("Compare"), not together. */
export const comparing = (st) => !!st.each && !!several(st);

const SETS = new Map();
/** The hexagons of a list as a set (hexstore.js cellSet), one part each; hexagons outside the data are left out. */
export function hexSet(ids) {
  const key = ids.join('|');
  if (!SETS.has(key)) {
    const p = Promise.all(ids.map((id) => findCell(id))).then((xs) => {
      const cells = xs.filter(Boolean);
      if (!cells.length) return null;
      const cs = { res: cells[0].res, n: cells.length, h: cells.map((c) => c.h), parts: cells.map((c, i) => ({ c: c.chunk, idx: [c.i], at: i, n: 1 })), area: Float64Array.from(cells, (c) => h3.cellArea(c.h, 'km2')) };
      for (const f of ['s', 'a', 'p', 'd']) cs[f] = Int16Array.from(cells, (c) => c[f]);
      cs.id = (i) => cs.h[i];
      return cs;
    });
    SETS.set(key, p);
    p.catch(() => SETS.delete(key));
    if (SETS.size > 8) SETS.delete(SETS.keys().next().value);
  }
  return SETS.get(key);
}

/**
 * The places, in the order they were added: [{k: its key in every list and attribute, hex: hexagon ID or null, level, id: unit id or
 * the hexagon's index in hexSet, name, sub: number and state (or the seat a hexagon lies in), area: km²}]
 */
export async function placesOf(st) {
  const kind = several(st);
  if (!kind) return [];
  const U = units();
  if (kind === 'unit') {
    const { level, ids } = st.sel;
    const far = level !== 'state' && new Set(ids.map((id) => U[level][id].st)).size > 1; // of several states: each with its own
    return ids.map((id) => { const u = U[level][id]; return { k: String(id), hex: null, level, id, name: u.name, sub: [u.no != null ? u.no : '', far ? stateName(u.st) : ''].filter((x) => x !== '').join(' · '), area: u.area || NaN }; });
  }
  const cs = await hexSet(st.hexes);
  if (!cs) return [];
  return Promise.all(cs.h.map(async (h, i) => {
    const n = await nameOf(h, cs.s[i]).catch(() => null);
    return { k: h, hex: h, level: 'hex', id: i, name: n ? n.full : h, sub: cs.a[i] >= 0 ? U.ac[cs.a[i]].name : stateName(cs.s[i]), area: cs.area[i] };
  }));
}

/**
 * One lens (lens.js lensOf: a variable, its year, value or change, per km²) for the places on show:
 * {v: each place's own value in the order of placesOf (NaN: no data), all: the value of all together or null, why: the reason for none}
 */
export async function placeValues(st, lens) {
  const kind = several(st);
  if (!kind || lens.none) return { v: [], all: null, why: '' };
  if (kind === 'unit') {
    const { level, ids } = st.sel;
    const [a, c] = await Promise.all([unitValues(level, lens, units()).catch(() => null), combinedLens(lens, st.sel).catch(() => null)]);
    return { v: ids.map((id) => (a && num(a[id]) ? a[id] : NaN)), all: c && num(c.v) ? c.v : null, why: c?.why || '' };
  }
  const cs = await hexSet(st.hexes);
  if (!cs) return { v: [], all: null, why: '' };
  if (!resAvailable(lens, cs.res)) return { v: cs.h.map(() => NaN), all: null, why: `This variable has no values for H${cs.res} hexagons` };
  const x = await hexValues(cs, lens);
  const v = cs.h.map((_, i) => (x && num(x[i]) ? x[i] : NaN));
  let all = await combinedCells(lens.series, lens.year, cs);
  if (lens.mode === 'change') {
    const was = await combinedCells(lens.series, lens.from, cs);
    all = !num(all) || !num(was) ? null : lens.pctChange ? (was > 0 ? ((all - was) / was) * 100 : null) : all - was;
  }
  if (lens.density && num(all) && lens.mode !== 'change') all /= cs.area.reduce((t, y) => t + y, 0);
  return { v, all: num(all) ? all : null, why: num(all) ? '' : 'These hexagons cannot be put together for this variable' };
}
