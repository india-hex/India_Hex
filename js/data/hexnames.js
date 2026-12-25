/* global h3 */
// Names of hexagons ("H8-173-Jayanagar"), for the states that have them: config.json "hexnames", one entry per state,
// {state: "KARNATAKA", base: "../data-ka/data/names/", version}. Without that setting, or without a file, nothing
// here does anything. The H3 index stays the hexagon's identity; a name is an extra.
// Files under `base`:
//   h6.json, h7.json, h8/<H4 parent>.json   {"<h3 id>": [label, seat number (0: no Assembly there), place name]} (no name: not listed)
//   search.json, hex/<bucket>.json           the search (js/ui/namesearch.js)
//   meta.json                                counts; "h8" (optional): the H4 parents that have a file
import { xfetch } from './shards.js';
import { SCOPE } from './env.js';
import { units } from './units.js';
import { findCell } from './hexstore.js';

const SETS = []; // {state, base, version, unit, files, got}
const FAR = []; // in a team environment: the other states' lists, for the search of all of India only (no unit there: id -1)

/** Once the units are loaded. */
export function initHexNames(cfg) {
  for (const x of cfg.hexnames || []) {
    const u = units().state.find((s) => s.key === x.state);
    if (u && x.base && (!SCOPE.env?.state || SCOPE.env.state === x.state)) SETS.push({ ...x, unit: u, files: new Map(), got: new Map() });
    else if (SCOPE.env?.state && x.base) FAR.push({ ...x, unit: { id: -1 }, files: new Map(), got: new Map() });
  }
}

/** The states with names (none: the feature is not there at all), all or those touching a box [west, south, east, north]. */
export const nameSets = (b = null) => (b ? SETS.filter(({ unit: { bbox: u } }) => u[0] <= b[2] && u[2] >= b[0] && u[1] <= b[3] && u[3] >= b[1]) : SETS);
/** All states with names, those outside a team environment too. */
export const allSets = () => (FAR.length ? [...SETS, ...FAR] : SETS);
/** The names of the state with this unit id, or null. */
export const namesOfState = (id) => SETS.find((s) => s.unit.id === id) || null;

/** One file of a state's names, parsed; null when there is none. A failed download is tried again the next time. */
export function nameFile(set, path) {
  if (!set.files.has(path)) {
    const p = xfetch(`${set.base}${path}?v=${encodeURIComponent(set.version || '')}`).then((r) => {
      if (r.status !== 404 && !r.ok) throw new Error(`${r.status} ${path}`);
      return r.ok ? r.json() : null;
    }).then((d) => { set.got.set(path, d); return d; });
    set.files.set(path, p);
    p.catch(() => set.files.delete(path));
  }
  return set.files.get(path);
}

const pathOf = (id) => { const res = h3.getResolution(id); return res === 8 ? `h8/${h3.cellToParent(id, 4)}.json` : `h${res}.json`; };

/** Load the names of these hexagons of one state. */
export async function loadNames(set, ids) {
  const paths = new Set(ids.map(pathOf));
  const list = await h8List(set, paths);
  if (list) for (const p of paths) if (!listed(list, p)) { paths.delete(p); set.got.set(p, null); }
  await Promise.all([...paths].map((p) => nameFile(set, p)));
}
const h8List = async (set, paths) => ([...paths].some((p) => p.startsWith('h8/')) ? (await nameFile(set, 'meta.json').catch(() => null))?.h8 || null : null);
const listed = (list, p) => !p.startsWith('h8/') || list.includes(p.slice(3, -5));

/** Load the names of hexagons of one resolution inside `bbox` ([west, south, east, north]), of any state; nameAt then knows them. */
export async function loadNamesIn(bbox, ids) {
  const by = new Map(); // file -> its hexagons here
  for (const id of ids) { const p = pathOf(id); if (by.has(p)) by.get(p).push(id); else by.set(p, [id]); }
  const h4 = new Set(ids.map((id) => h3.cellToParent(id, 4)));
  await Promise.all(nameSets(bbox).map(async (set) => {
    const todo = [...by.keys()].filter((p) => !set.got.has(p));
    if (!todo.length) return;
    // a state's box touches the view more often than the state itself: its list of files says whether it is really there
    const own = (await nameFile(set, 'meta.json').catch(() => null))?.h8;
    if (own && !own.some((x) => h4.has(x))) return;
    const list = await h8List(set, todo);
    await Promise.all(todo.map(async (p) => {
      if (list ? listed(list, p) : !p.startsWith('h8/') || await inState(set, by.get(p))) await nameFile(set, p);
    }));
  }));
}
/** Is one of these hexagons in the state? (No list of files: only then is one asked for, not to ask for files that do not exist.) */
async function inState(set, ids) {
  for (const id of ids) if ((await findCell(id).catch(() => null))?.s === set.unit.id) return true;
  return false;
}

const named = (id, row) => ({ id, label: row[0], no: row[1], place: row[2] || row[0], full: `H${h3.getResolution(id)}-${row[1] ? `${row[1]}-` : ''}${row[0]}` });

/** The name of a hexagon from the files loaded so far: {label, no, place, full}, null (it has none), or undefined (not loaded). */
export function nameNow(set, id) {
  const f = set.got.get(pathOf(id));
  if (f === undefined) return undefined;
  const row = f?.[id];
  return row ? named(id, row) : null;
}

/** The same for a hexagon of any state; null when no loaded file names it. */
export function nameAt(id) {
  if (!SETS.length) return null;
  const p = pathOf(id); // once, not for each state
  for (const set of SETS) { const row = set.got.get(p)?.[id]; if (row) return named(id, row); }
  return null;
}

/** nameNow, loading its file first; null when there is none or it cannot be loaded. `stateId`: the hexagon's state. */
export async function nameOf(id, stateId) {
  const set = namesOfState(stateId);
  if (!set) return null;
  await loadNames(set, [id]).catch(() => {});
  return nameNow(set, id) || null;
}
