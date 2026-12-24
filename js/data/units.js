// Units (state / district / pc / ac): metadata from units.json, values per variable and level lazily
// from data/units/v/<series>/<level>.json  ({"y": [years], "v": [[value per unit id] per year]}; official-
// table series may add "x": ACs left out per unit and year, and in the AC file "e": extra columns).

import { xfetch } from './shards.js';
import { SCOPE } from './env.js';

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
  return { left: f.x ? f.x[yi] : null, extra: f.e ? Object.fromEntries(Object.entries(f.e).map(([k, v]) => [k, v[yi]])) : {} };
}

/** Raw (untransformed) values of one series-year for every unit of a level, or null. */
export async function rawUnitValues(seriesId, level, year) {
  const f = await unitFile(seriesId, level);
  if (!f) return null;
  const yi = f.y.indexOf(year ?? null);
  return yi < 0 ? null : f.v[yi];
}

/** Children of a unit at `level` (ACs of a PC, everything of a state, ACs of a district). */
export function childrenOf(sel, level) {
  if (!sel) return U[level];
  const u = U[sel.level][sel.id];
  if (sel.level === 'state') return U[level].filter((x) => x.st === u.id);
  if (sel.level === 'pc') return U.ac.filter((x) => x.pc === u.id);
  if (sel.level === 'district') return U.ac.filter((x) => x.d === u.id);
  return U.ac.filter((x) => x.pc === u.pc && u.pc >= 0);
}
