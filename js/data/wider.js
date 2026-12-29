// The same two variables in the wider area around the chosen place, by hexagons of the same size or by the same kind of seats: does the
// relation hold there too? Worked out after the block stands (ui/relation.js), never drawn, and kept, so going back to a question costs nothing.
import '../whole.js';
import { cellSet, chunksFor, manifest, BULK } from './hexstore.js';
import { units, unit, isCombo, idsOf, childrenOf, LEVEL_FIELD } from './units.js';
import { SCOPE } from './env.js';
import { hexValues, unitValues, resAvailable } from '../lens.js';
import { relation } from './relate.js';

const MORE = 1.2;     // an area with fewer than this many times the places says the same once more
const KEEP = 24;      // answers kept
const NEARLY = 0.95;  // of a place's hexagons lie in the wider area: else the next wider one is taken
const kept = new Map();

const INDIA = { level: '', id: 0 };
/** A seat can reach into another district or, rarely, another state: "in all of" it would then not hold the whole seat. That needs nearly all its hexagons. */
function holds(area, q, sel) {
  if (!q.cs) return true;                                              // seats only: a seat belongs to one district and one state
  const [own, wide] = [sel, area].map((u) => q.cs[LEVEL_FIELD[u.level]]);
  const mine = new Set(idsOf(sel));
  let all = 0; let there = 0;
  for (let i = 0; i < q.cs.n; i++) if (wide[i] >= 0 && mine.has(own[i])) { all++; if (wide[i] === area.id) there++; }
  return all > 0 && there >= NEARLY * all;
}
/** The wider areas to try, the nearest first: a seat's district, else its state; a district's or Lok Sabha seat's state; a state's country;
 *  for several places the smallest area that holds them all. On the page of one state there is nothing wider than that state. */
function areas(q, sel) {
  const U = units();
  const us = idsOf(sel).map((id) => U[sel.level][id]);
  const same = (f) => (us.every((u) => u[f] >= 0 && u[f] === us[0][f]) ? us[0][f] : -1);
  const out = [];
  const seatsOfState = !q.cs && sel.level === q.level && !isCombo(sel);  // one seat stands among those of its state already
  if (sel.level !== 'state' && !seatsOfState) {
    const near = [...(sel.level === 'ac' ? [{ level: 'district', id: same('d') }] : []), { level: 'state', id: same('st') }];
    out.push(...near.filter((area) => area.id >= 0 && holds(area, q, sel)));
  }
  if (!out.length && !SCOPE.id) out.push(INDIA);
  return out;
}
const nameOf = ({ level, id }) => { if (!level) return SCOPE.name; const u = unit({ level, id }); return level === 'district' && !/ district$/i.test(u.name) ? `${u.name} district` : u.name; };

/** The hexagons of an area, or null when it has more than BULK of them, or hardly more than the `have` of the place itself. */
async function hexagonsOf(area, res, have) {
  const u = area.level ? unit(area) : null;
  const m = await manifest(res);
  let n = m.n;
  if (u) { // its own number of H8 hexagons (units.json), and never more than the files hold around it
    const near = (await chunksFor(res, u.bbox)).reduce((t, k) => t + m.start[k + 1] - m.start[k], 0);
    n = Math.min(near, u.h8 ? (u.h8 / 7 ** (8 - res)) * 1.02 : near);
  }
  if (n > BULK || n < MORE * have) return null;
  const cs = await cellSet(res, u ? u.bbox : SCOPE.bbox, { filter: u ? { field: LEVEL_FIELD[area.level], id: area.id } : null, places: false });
  return cs.n && cs.n <= BULK ? cs : null;
}

async function inArea(area, q, lens, lens2, ctx) {
  let x; let y; let inside = null;
  if (q.cs) {
    const cs = await hexagonsOf(area, q.cs.res, q.a.all);
    if (!cs) return null;
    [x, y] = await Promise.all([hexValues(cs, lens), hexValues(cs, lens2)]);
    const left = ctx.poc?.naAcs?.(lens);                              // seats the map shows as without data
    if (left?.size) inside = Uint8Array.from(cs.a, (a) => +!left.has(a));
  } else {
    const U = units();
    [x, y] = await Promise.all([lens, lens2].map((l) => unitValues(q.level, l, U)));
    inside = new Uint8Array(U[q.level].length);
    for (const u of area.level ? childrenOf(area, q.level) : U[q.level]) if (!u.nod && !ctx.poc?.naUnit?.(lens, q.level, u)) inside[u.id] = 1; // a swing: as with hexagons
  }
  if (!x || !y) return null;
  const all = await relation(x, y, inside);
  const { at, x: xs, y: ys, sx, sy, ...r } = all;                     // what belongs to single places is large, and nobody asks for it
  return { r, name: nameOf(area), n: r.n, partial: !!(x.partial || y.partial) };
}

const of = (l) => [l.id, l.year, l.mode, l.from, l.density];
/**
 * {r: relation() without the lists of its places, name: "Pune district", n: places with both values}, or null: nothing wider, too many
 * hexagons (above BULK), hardly more places than here, or it could not be loaded. q: the question of ui/relation.js.
 */
export async function wider(q, st, lens, lens2, ctx) {
  try {
    const { sel } = st;
    if (!sel || !q.a || q.a.rho == null || lens.categorical || lens2.categorical) return null;
    if (q.cs && !(resAvailable(lens, q.cs.res) && resAvailable(lens2, q.cs.res))) return null;
    for (const area of areas(q, sel)) {
      // the seats the map shows as without data are known a moment later: another answer then
      const key = JSON.stringify([of(lens), of(lens2), q.cs ? q.cs.res : q.level, area, q.cs ? q.a.all : 0, ctx.poc?.naAcs?.(lens)?.size ?? '']);
      let p = kept.get(key);
      if (p) kept.delete(key);                                          // back in as the newest
      else p = inArea(area, q, lens, lens2, ctx).then((w) => { if (w?.partial) kept.delete(key); return w; }, () => { kept.delete(key); return null; });
      kept.set(key, p);
      while (kept.size > KEEP) kept.delete(kept.keys().next().value);
      const w = await p;
      if (w && w.r.rho != null && w.n >= MORE * q.a.n) return { r: w.r, name: w.name, n: w.n };
    }
  } catch (e) { console.warn('wider area:', e); }
  return null;
}
