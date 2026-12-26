// Units (state / district / pc / ac): metadata from units.json, values per variable and level lazily
// from data/units/v/<series>/<level>.json  ({"y": [years], "v": [[value per unit id] per year]}; official-
// table series may add "x": ACs left out per unit and year, and in the AC file "e": extra columns).
// Also what a selection is: one place, or several of one level read as one.

import { xfetch } from './shards.js';
import { SCOPE, keyList } from './env.js';

let VER = '';
let U = null;
const valueFiles = new Map();

export const LEVEL_FIELD = { state: 's', district: 'd', pc: 'p', ac: 'a' };

export async function loadUnits(version) {
  VER = version;
  U = await xfetch(`data/units.json?v=${VER}`).then((r) => r.json());
  if (SCOPE.id) for (const level of ['ac', 'pc']) for (const u of U[level] || []) u.name = displayName(u.name);
  return U;
}

/**
 * A constituency name as written in the team's tables ("K.r.pura", "C.v. Raman Nagar(sc)", "Hubli-dharwad-east(sc)")
 * in the form of the others ("K.R.Pura", "C.V. Raman Nagar (SC)", "Hubli-Dharwad-East (SC)"); `key` is not touched.
 */
export const displayName = (n) => String(n)
  .replace(/([.-])([a-z])/g, (m, p, c) => p + c.toUpperCase())
  .replace(/\s*\((sc|st)\)/gi, (m, t) => ` (${t.toUpperCase()})`);

export const units = () => U;
export const unit = (sel) => (sel ? U[sel.level][sel.id] : null);

// ---- several places of one level read as one (26 Dec 2026) --------------------------------------------------
// The selection is {level, id} for one place and {level, id: 'c:12.40.41', ids: [40, 12, 41]} for several. For such an id the
// list of a level also holds a unit made here ({combo: true, ids, name, area, bbox, boxes, h8, st ...}: sums and unions of
// the places' own), and the arrays of values a value: both under the id as a name, so no list, count or loop over the units
// sees them. So everything that asks for unit(sel) or values[sel.id] works for one place and for several alike. The values
// are worked out in data/combine.js (never here, and never an average of the places' averages).
const MANY = { state: 'states', district: 'districts', pc: 'Lok Sabha seats', ac: 'Vidhan Sabha seats' };
const UTS = new Set(['ANDAMAN & NICOBAR', 'CHANDIGARH', 'DADRA,NAGAR HAVELI,DAMAN & DIU',
  'DELHI', 'JAMMU & KASHMIR', 'LADAKH', 'LAKSHADWEEP', 'PUDUCHERRY']);
let NOW = () => null;   // the selection on show (main.js)
let VALUE = null;       // combine.js: (series id, level, year, the unit made here) -> its value
export const watchSelection = (fn) => { NOW = fn; };
export const onCombined = (fn) => { VALUE = fn; };

/** Is this selection several places read as one? */
export const isCombo = (sel) => !!sel?.ids;
/** The ids of a selection's places: none, one or several. */
export const idsOf = (sel) => (sel ? sel.ids || [sel.id] : []);
/** The state a selection lies in: its id, or -1 when its places lie in several. */
export const stateOf = (sel) => { const u = unit(sel); return !u ? -1 : u.combo ? u.st : sel.level === 'state' ? u.id : u.st; };
/** What several places of a level are called: "Vidhan Sabha seats". */
export const manyOf = (level, ids = []) => (level === 'state' && ids.some((i) => UTS.has(U.state[i]?.key)) ? 'states & UTs' : MANY[level]);

/** The selection of these places of a level, each once: null for none, {level, id} for one. */
export function placeOf(level, list) {
  const ids = [...new Set(list)].filter((id) => Number.isInteger(id) && U[level]?.[id]);
  if (ids.length < 2) return ids.length ? { level, id: ids[0] } : null;
  const sorted = [...ids].sort((a, b) => a - b);
  const id = `c:${sorted.join('.')}`;
  if (!U[level][id]) {
    const us = sorted.map((i) => U[level][i]);
    const same = (f) => { const x = f(us[0]); return us.every((u) => f(u) === x) ? x : -1; };
    const names = us.map((u) => u.name);
    U[level][id] = {
      id, combo: true, ids: sorted, name: `${sorted.length} ${manyOf(level, sorted)}`, key: keysOf(us),
      full: names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`,
      st: level === 'state' ? -1 : same((u) => u.st), pc: level === 'ac' ? same((u) => u.pc) : -1, d: -1, no: null, lp: us[0].lp,
      area: us.reduce((t, u) => t + (u.area || 0), 0), h8: us.reduce((t, u) => t + (u.h8 || 0), 0), boxes: us.map((u) => u.bbox),
      bbox: us.reduce((b, { bbox: c }) => [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[2]), Math.max(b[3], c[3])], [Infinity, Infinity, -Infinity, -Infinity]),
    };
  }
  return { level, id, ids };
}

/** Several places in an address: "KARNATAKA|151;152;KERALA|3", the state only where it changes (data/env.js keyList reads it). */
function keysOf(us) {
  let was = '';
  return us.map((u) => {
    const [st, no] = u.key.split('|', 2);
    if (no == null) return st;
    const out = st === was ? no : `${st}|${no}`;
    was = st;
    return out;
  }).join(';');
}
const code = (k) => k.split('|', 2).join('|');   // STATE|number: a place keeps it when its name is written otherwise
let CODES = null;
/** The selection an address names: one key as ever, or several (see keysOf); a place it does not know is left out. */
export function placeFromKey(level, key) {
  if (!U[level]) return null;
  const one = U[level].find((u) => u.key === key);
  if (one) return { level, id: one.id };
  const keys = keyList(key);
  if (CODES?.of !== U) CODES = { of: U };
  CODES[level] ||= new Map(U[level].map((u) => [code(u.key), u.id]));
  return placeOf(level, keys.map((k) => CODES[level].get(code(k))));
}

/** The unit made of the places on show, when they are of this level. */
export const comboAt = (level) => { const s = NOW(); return s?.ids && s.level === level ? U[level][s.id] : null; };
/** A level's values with the value of the places on show beside them. */
export async function withCombo(values, seriesId, level, year) {
  const c = values && VALUE ? comboAt(level) : null;
  if (c && !(c.id in values)) values[c.id] = await VALUE(seriesId, level, year ?? null, c).catch((e) => { console.error(e); return null; });
  return values;
}
export const stateName = (i) => (i >= 0 ? U.state[i].name : '');
/** The district of a seat as its cards name it, with the state where that is another one: Bhadrachalam votes in Telangana, but
 *  since 2014 most of the area inside its outline is in Andhra Pradesh. */
export const districtName = (ac) => { const d = U.district[ac.d]; return d.st === ac.st ? d.name : `${d.name} (${stateName(d.st)})`; };

/** A file stored for one id range ("o": first unit id, "n": units at the level; results series) as full arrays. */
function expand(f) {
  if (!f || f.o == null) return f;
  f.v = f.v.map((arr) => {
    if (!arr) return arr;
    const out = new Array(f.n).fill(null);
    arr.forEach((x, i) => { out[f.o + i] = x; });
    return out;
  });
  return f;
}

function unitFile(seriesId, level) {
  const key = `${seriesId}/${level}`;
  if (!valueFiles.has(key)) {
    valueFiles.set(key, xfetch(`data/units/v/${key}.json?v=${VER}`).then((r) => (r.ok ? r.json() : null)).then(expand).catch(() => { valueFiles.delete(key); return null; })); // a lost connection: asked for again next time
  }
  return valueFiles.get(key);
}

/**
 * Extra fields of one series-year at a level (official-table series): {left: ACs left out of each
 * unit's value, extra: {name: per-AC values}} (AC level), or null.
 */
export async function unitExtras(seriesId, level, year) {
  const f = await unitFile(seriesId, level);
  if (!f) return null;
  const yi = f.y.indexOf(year ?? null);
  if (yi < 0) return null;
  const c = comboAt(level);
  if (c) { // counts of what is left out or not located: added up
    for (const a of [f.x?.[yi], ...Object.values(f.e || {}).map((v) => v[yi])]) if (a && !(c.id in a)) { const xs = c.ids.map((i) => a[i]).filter((x) => x != null); a[c.id] = xs.length ? xs.reduce((t, x) => t + x, 0) : null; }
  }
  return { left: f.x ? f.x[yi] : null, extra: f.e ? Object.fromEntries(Object.entries(f.e).map(([k, v]) => [k, v[yi]])) : {} };
}

/** The stored values of one series-year for every unit of a level, or null. */
export async function unitArray(seriesId, level, year) {
  const f = await unitFile(seriesId, level);
  if (!f) return null;
  const yi = f.y.indexOf(year ?? null);
  return yi < 0 ? null : f.v[yi];
}
/** Raw (untransformed) values of one series-year for every unit of a level (and for several places on show together), or null. */
export async function rawUnitValues(seriesId, level, year) {
  return withCombo(await unitArray(seriesId, level, year), seriesId, level, year);
}

/** Children of a unit at `level` (ACs of a PC, everything of a state, ACs of a district). Several places: of all of them. */
export function childrenOf(sel, level) {
  if (!sel) return U[level];
  if (sel.ids) {
    const f = { state: 'st', pc: 'pc', district: 'd' }[sel.level];
    const on = new Set(sel.ids);
    return level === sel.level ? U[level].filter((x) => on.has(x.id)) : f ? (sel.level === 'state' ? U[level] : U.ac).filter((x) => on.has(x[f])) : [];
  }
  const u = U[sel.level][sel.id];
  if (sel.level === 'state') return U[level].filter((x) => x.st === u.id);
  if (sel.level === 'pc') return U.ac.filter((x) => x.pc === u.id);
  if (sel.level === 'district') return U.ac.filter((x) => x.d === u.id);
  return U.ac.filter((x) => x.pc === u.pc && u.pc >= 0);
}
