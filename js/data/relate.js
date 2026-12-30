// How two variables go together: the numbers and the words behind ui/relation.js. Pure functions, no page and no state.
//
// The number is the rank correlation (Spearman; equal values share the mean of their ranks), from -1 to +1. Both kinds were
// tried on the website's own data (28 Dec 2026). The usual one (Pearson) follows the few largest values: shops and health
// places of Karnataka's hexagons give 0.82 because of a few city hexagons, while the ranks give 0.33; that is what the
// sentence says: where there is more of one, is there mostly more of the other? The ranks also stay the same on any
// scale, so no variable needs a logarithm first.
//
// Hexagons where both values are 0 stay in. Leaving them out was tried and turns results round: shops and health places
// of all India go from +0.28 to -0.17, because what is left are hexagons with at least one of the two, and most of those
// have only one. How many are 0 for both is said instead (both0). Leaving out hexagons without people hardly changes a
// result between two counts, and for forest or night lights an empty hexagon is as good a place as any.
//
// Shops, forest lost and the like are 0 in most hexagons, and then equal ranks keep the number low: with three in four
// places at 0 even a perfect relation reaches 0.76, with 99 in 100 only 0.17. Shops and night lights of all India give 0.12,
// although it is much brighter where there are shops. So when one of the two is 0 in more than three of four places, those
// with it are compared with those without it: the number is then the chance that a place with shops is the brighter of two,
// less the chance that it is the darker one (rank-biserial correlation: the rank correlation for a yes and a no, also from
// -1 to +1). When both are mostly 0 this is done from both sides, and the one that says more is taken: where there are shops
// there are health places in 48% of the hexagons, elsewhere in 1%.
//
// The words grow with the number (strength, HEADS), but only as far as the number can be relied on (level): with few places chance
// alone gives such numbers, and where a party had no candidate its 0% is no measure of anything.
import '../whole.js';
import { periodLabel } from '../scales.js';

export const FEW = 10;        // fewer dots: no number
const MOSTLY = 0.75;          // more than this share of the places at 0: with it against without it
const SLICE = 1 << 16;        // values gone through between two looks at the clock
const LONG = 12;              // milliseconds of work before the page gets its turn
const SURE = 1.96;            // a number this many times the usual play of chance (or less) can also come about by chance: 1 time in 20

const now = () => performance.now();
/** Lets the page breathe during long work: await rest() goes on at once until LONG milliseconds are over. */
export function resting() {
  let t = now();
  return async () => { if (now() - t > LONG) { await new Promise((ok) => { setTimeout(ok); }); t = now(); } };
}

/** The positions of the values in ascending order. v: no missing values. Float32Array (hexagons): sorted by their digits, 11 bits at a time. */
async function order(v, rest) {
  const n = v.length;
  let at = new Uint32Array(n);
  for (let i = 0; i < n; i++) at[i] = i;
  if (!(v instanceof Float32Array) || n < 4000) return at.sort((a, b) => v[a] - v[b]);
  await rest();
  const bits = new Int32Array(v.buffer, v.byteOffset, n);
  let key = new Uint32Array(n); let key2 = new Uint32Array(n); let at2 = new Uint32Array(n);
  const count = [0, 1, 2].map(() => new Uint32Array(2049));
  for (let a = 0; a < n; a += SLICE) {
    for (let i = a, b = Math.min(n, a + SLICE); i < b; i++) {
      const x = v[i] === 0 ? 0 : bits[i];                        // -0 is 0
      const k = (x < 0 ? ~x : x | 0x80000000) >>> 0;             // now the numbers sort as the values do
      key[i] = k;
      count[0][(k & 2047) + 1]++; count[1][((k >>> 11) & 2047) + 1]++; count[2][(k >>> 22) + 1]++;
    }
    await rest();
  }
  for (let p = 0; p < 3; p++) {
    const c = count[p]; const shift = 11 * p;
    if (c.some((x) => x === n)) continue;                        // the same digit everywhere
    for (let i = 1; i < 2049; i++) c[i] += c[i - 1];
    for (let a = 0; a < n; a += SLICE) {
      for (let i = a, b = Math.min(n, a + SLICE); i < b; i++) { const k = key[i]; const j = c[(k >>> shift) & 2047]++; key2[j] = k; at2[j] = at[i]; }
      await rest();
    }
    [key, key2, at, at2] = [key2, key, at2, at];
  }
  return at;
}

/** Ranks (0 for the lowest; equal values share the mean) and what the axes need: {r, n, lo, hi, zeros, at(p): the value a share p of the way up};
 *  alike: pairs of places with the same value; cubes: the same for the spread of the ranks (the sum of t³ - t over groups of t equal values) */
async function ranked(v, rest) {
  const n = v.length;
  const o = await order(v, rest);
  const r = new Float32Array(n);   // exact to a half up to 8 million
  let same = 0; let cubes = 0;
  for (let i = 0; i < n;) {
    let j = i + 1;
    const x = v[o[i]];
    while (j < n && v[o[j]] === x) j++;
    const mid = (i + j - 1) / 2; const t = j - i;
    same += (t * (t - 1)) / 2; cubes += t * (t * t - 1);
    for (let k = i; k < j; k++) r[o[k]] = mid;
    if ((j >> 16) !== (i >> 16)) await rest();
    i = j;
  }
  let a = 0; let b = n;
  while (a < b) { const m = (a + b) >> 1; if (v[o[m]] <= 0) a = m + 1; else b = m; }
  const at = (p) => v[o[Math.min(n - 1, Math.max(0, Math.floor(p * n)))]];
  return { r, n, lo: v[o[0]], hi: v[o[n - 1]], zeros: v[o[0]] === 0 ? a : 0, at, order: o, alike: same, cubes };
}

/**
 * Two lists of values for the same places, one after the other (inside: 1 for those to use, or null for all):
 * {all: places used, n: with both values, at: their positions, x, y: their values, both0, sx, sy: what the axes need (ranked),
 *  rank: the rank correlation; rho: the number shown, mostly the same; both null with fewer than FEW places or when one variable is the
 *  same everywhere (same: 'x' | 'y');
 *  few: the variable that is there ('x' | 'y') or not there in fewer than FEW places: rho null;
 *  by: 'x' | 'y', the variable that is mostly 0: places with it against those without; to: [middle value of the other with it, without it], mean: its averages;
 *  both: the other is mostly 0 as well, then to: [share of the places that have the other, with the first and without];
 *  least: a number not further from 0 than this can also come about by chance}
 */
export async function relation(x, y, inside = null, rest = resting()) {
  const size = x.length;
  const on = new Uint8Array(size);
  let n = 0; let all = 0; let both0 = 0;
  for (let a = 0; a < size; a += SLICE) {
    for (let i = a, b = Math.min(size, a + SLICE); i < b; i++) {
      if (inside && !inside[i]) continue;
      all++;
      if (x[i] - x[i] === 0 && y[i] - y[i] === 0) { on[i] = 1; n++; if (x[i] === 0 && y[i] === 0) both0++; }
    }
    await rest();
  }
  const at = new Uint32Array(n);
  const xs = new x.constructor(n); const ys = new y.constructor(n);
  for (let i = 0, j = 0; i < size; i++) if (on[i]) { at[j] = i; xs[j] = x[i]; ys[j] = y[i]; j++; }
  const out = { all, n, at, x: xs, y: ys, both0, rank: null, rho: null, same: '', few: '', by: '', both: false, to: null, mean: null, least: null };
  if (!n) return out;
  await rest();
  const sx = out.sx = await ranked(xs, rest);
  const sy = out.sy = await ranked(ys, rest);
  out.same = sx.lo === sx.hi ? 'x' : sy.lo === sy.hi ? 'y' : '';
  if (n >= FEW && !out.same) {
    const mid = (n - 1) / 2;
    let xy = 0; let xx = 0; let yy = 0;
    for (let a = 0; a < n; a += SLICE) {
      for (let i = a, b = Math.min(n, a + SLICE); i < b; i++) { const p = sx.r[i] - mid; const q = sy.r[i] - mid; xy += p * q; xx += p * p; yy += q * q; }
      await rest();
    }
    out.rho = out.rank = xy / Math.sqrt(xx * yy);
    out.least = SURE / Math.sqrt(n - 1);
    const empty = [sx, sy].map((s) => s.zeros > MOSTLY * n);
    if (empty[0] || empty[1]) await withAndWithout(out, empty, rest);
  }
  sx.r = sy.r = null; // no longer needed: large
  return out;
}

/** One of the two, or both, 0 in most places: see the top of this file. */
async function withAndWithout(out, empty, rest) {
  const { n } = out;
  const side = (k) => (k ? [out.y, out.x, out.sy, out.sx] : [out.x, out.y, out.sx, out.sy]);
  let best = null;
  for (const k of [0, 1]) {
    if (!empty[k]) continue;
    const [v, , sv, sw] = side(k);
    const n0 = sv.zeros; const n1 = n - n0;                  // without it, with it
    if (n1 < FEW) { out.few = 'xy'[k]; out.rho = null; return; }
    let ranks = 0;
    for (let i = 0; i < n; i++) if (v[i] > 0) ranks += sw.r[i];
    await rest();
    const rho = (2 * (ranks - (n1 * (n1 - 1)) / 2)) / (n1 * n0) - 1;
    // how far chance alone takes it (Mann and Whitney's test, with equal values): few places with it count, however many are without
    const least = SURE * Math.sqrt((n + 1 - sw.cubes / (n * (n - 1))) / (3 * n1 * n0));
    if (!best || Math.abs(rho) > Math.abs(best.rho)) best = { k, rho, n0, n1, least };
  }
  const [v, w, , sw] = side(best.k);
  out.rho = best.rho; out.least = best.least; out.by = 'xy'[best.k]; out.both = empty[0] && empty[1];
  if (out.both) {
    const two = best.n1 + (n - sw.zeros) - (n - out.both0);  // with both
    out.to = [two / best.n1, (n - sw.zeros - two) / best.n0];
    return;
  }
  const g = await byCategory(Uint8Array.from({ length: n }, (_, i) => +(v[i] > 0)), w, sw, false, rest);
  out.to = [1, 0].map((c) => g.find((q) => q.c === c).v);
  const sum = [0, 0];
  for (let i = 0; i < n; i++) { sum[v[i] > 0 ? 0 : 1] += w[i]; if (!(i & (SLICE - 1))) await rest(); }
  out.mean = [sum[0] / best.n1, sum[1] / best.n0];
}

/** The dots to draw, at most `most`: every so many of them, so that they lie evenly over the area. Of those at 0 and 0, which all lie
 *  on one point, only one is taken when they are many. */
export function spread(a, most) {
  const pile = a.both0 > a.n / 10 && a.n > most;
  const m = pile ? a.n - a.both0 : a.n;
  const k = Math.min(m, most);
  const out = new Uint32Array(k + (pile ? 1 : 0));
  let j = 0; let seen = 0; let zero = -1;
  for (let i = 0; i < a.n; i++) {
    if (pile && a.x[i] === 0 && a.y[i] === 0) { zero = i; continue; }
    if (seen++ >= Math.floor((j * m) / k) && j < k) out[j++] = i;
  }
  if (pile) out[k] = zero;
  return { dots: out, pile, of: m };
}

/** Per category of c (codes) how v is spread: [{c, n, v: the middle value, or the mean with `mean`}], the most frequent first. rk: v's ranked(). */
export async function byCategory(c, v, rk, mean = false, rest = resting()) {
  const by = new Map();
  const get = (k) => by.get(k) || by.set(k, { c: k, n: 0, sum: 0, seen: 0, v: null }).get(k);
  for (let i = 0; i < c.length; i++) { const g = get(c[i]); g.n++; g.sum += v[i]; if (!(i & (SLICE - 1))) await rest(); }
  if (mean) for (const g of by.values()) g.v = g.sum / g.n;
  else {
    for (let j = 0; j < rk.n; j++) { // from the lowest value up: the category's middle one (of an even number: the mean of the two)
      const g = by.get(c[rk.order[j]]); const x = v[rk.order[j]];
      if (g.seen === (g.n - 1) >> 1) g.v = x;
      if (g.seen === g.n >> 1) g.v = (g.v + x) / 2;
      g.seen++;
      if (!(j & (SLICE - 1))) await rest();
    }
  }
  return [...by.values()].map(({ c: k, n, v: x }) => ({ c: k, n, v: x })).sort((a, b) => b.n - a.n || a.c - b.c);
}

// ---- more numbers -----------------------------------------------------------------------------------------------
const ODD = 12;               // places far from the pattern that are offered: the caller leaves out names it has already

/** A place's rank again (relation() lets go of the ranks: they are large), or with `first` where its group of equal values begins. */
async function rankOf(v, { order: o, n }, rest, first = false) {
  const r = first ? new Uint32Array(n) : new Float32Array(n);
  for (let i = 0; i < n;) {
    let j = i + 1;
    const x = v[o[i]];
    while (j < n && v[o[j]] === x) j++;
    const at = first ? i : (i + j - 1) / 2;
    for (let k = i; k < j; k++) r[o[k]] = at;
    if ((j >> 16) !== (i >> 16)) await rest();
    i = j;
  }
  return r;
}

/**
 * Of the pairs of places that differ in both variables, how many go the same way in both (up) and how many the other way (down), counted
 * exactly: the places in the order of x, equal ones in the order of y; every pair that then stands the wrong way round in y is one swap of
 * a merge sort (Knight 1966), so a million places take 20 rounds and not half a billion comparisons. all: every pair there is.
 */
async function pairsOf({ n, x, y, sx, sy }, rest) {
  const own = await rankOf(x, sx, rest, true);
  let s = new Uint32Array(n); let t = new Uint32Array(n);
  // from the lowest y up, each place behind the last one of its x; what is sorted are whole numbers, equal for equal y
  for (let j = 0, from = 0; j < n; j++) {
    const i = sy.order[j];
    if (j && y[i] !== y[sy.order[j - 1]]) from = j;
    s[own[i] + t[own[i]]++] = from;
    if (!(j & (SLICE - 1))) await rest();
  }
  let both = 0;                                                  // pairs equal in both
  for (let a = 0, looked = 0; a < n;) {
    const b = a + t[a];
    for (let i = a; i < b;) { let j = i + 1; while (j < b && s[j] === s[i]) j++; both += ((j - i) * (j - i - 1)) / 2; i = j; }
    if ((looked += b - a) > SLICE) { looked = 0; await rest(); }
    a = b;
  }
  let down = 0; let done = 0;
  for (let w = 1; w < n; w *= 2) {
    for (let a = 0; a < n; a += 2 * w) {
      const mid = Math.min(n, a + w); const end = Math.min(n, a + 2 * w);
      for (let i = a, j = mid, k = a; k < end;) {
        const stop = Math.min(end, k + SLICE);
        done += stop - k;
        for (; k < stop; k++) { if (i < mid && (j >= end || s[i] <= s[j])) t[k] = s[i++]; else { t[k] = s[j++]; down += mid - i; } }
        if (done >= SLICE) { done = 0; await rest(); }
      }
    }
    [s, t] = [t, s];
  }
  const all = (n * (n - 1)) / 2;
  return { all, down, up: all - sx.alike - sy.alike + both - down };
}

/** How often it holds: {of100: of 100 pairs of places, so many go the way of the relation; exact: the same unrounded, 0 to 1; by: pairs of
 *  one place with it and one without; part: pairs that differ, of all; half: enough equal pairs, which count half, to be worth a word}, or null. */
async function holds(r, rest) {
  const { n, rho, by, both } = r;
  if (!by) {
    const { all, up, down } = await pairsOf(r, rest);
    const part = (up + down) / all;
    if (part < 0.5) return null;
    const exact = (rho < 0 ? down : up) / (up + down);
    return { of100: Math.round(100 * exact), exact, by: false, part, half: false };
  }
  const [v, w, sv, sw] = by === 'x' ? [r.x, r.y, r.sx, r.sy] : [r.y, r.x, r.sy, r.sx];
  if (both || sw.zeros >= n / 4) return null;
  let equal = 0; let a = 0; let b = 0;
  for (let j = 0; j < n; j++) {
    const i = sw.order[j];
    if (j && w[i] !== w[sw.order[j - 1]]) { equal += a * b; a = b = 0; }
    if (v[i] > 0) a++; else b++;
    if (!(j & (SLICE - 1))) await rest();
  }
  const part = 1 - (equal + a * b) / (sv.zeros * (n - sv.zeros));
  const exact = (Math.abs(rho) + 1) / 2;
  return { of100: Math.round(100 * exact), exact, by: true, part, half: part < 0.98 };
}

/** The other variable where the first one is highest and where it is lowest: see facts(); null when no such groups can be made. */
async function gapOf({ n, x, y, sx, sy }, rest) {
  const [k, part] = n < 25 ? [3, 'third'] : [5, 'fifth'];
  const m = Math.round(n / k);
  const xLo = x[sx.order[m - 1]]; const xHi = x[sx.order[n - m]];    // equal values at the edge belong to the group as a whole
  if (!(xLo < xHi)) return null;
  const c = new Uint8Array(n);
  let nLo = 0; let nHi = 0;
  for (let i = 0; i < n; i++) { if (x[i] <= xLo) { c[i] = 1; nLo++; } else if (x[i] >= xHi) { c[i] = 2; nHi++; } if (!(i & (SLICE - 1))) await rest(); }
  if (Math.max(nLo, nHi) > n / 2) return null;
  const of = async (mean) => { const g = await byCategory(c, y, sy, mean, rest); return [1, 2].map((q) => g.find((e) => e.c === q).v); };
  let [lo, hi] = await of(false);
  const mean = lo === 0 && hi === 0;                                 // most have none in both: the middle ones say nothing
  if (mean) { [lo, hi] = await of(true); if (!lo && !hi) return null; }
  return { hi, lo, share: [nLo / n, nHi / n], part, mean, n, nLo, nHi, xLo, xHi, none: xLo === 0 && sx.lo === 0, against: false };
}

/** The places furthest from the pattern (positions in r), the furthest first: by the difference between a place's rank in y and the rank that
 *  its rank in x lets expect. Several places with the same two values count once: mostly neighbours with one price or one booth. */
async function oddOnes(r, noX, noY, rest) {
  const { n, x, y, sx, sy } = r;
  const p = await rankOf(x, sx, rest); const q = await rankOf(y, sy, rest);
  const mid = (n - 1) / 2; const wide = (s) => n * (n * n - 1) - s.cubes;
  const slope = r.rank * Math.sqrt(wide(sy) / wide(sx));
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!(i & (SLICE - 1))) await rest();
    const d = Math.abs(q[i] - mid - slope * (p[i] - mid));
    if (out.length === ODD && d <= out[ODD - 1].d) continue;
    if ((noX && x[i] === 0) || (noY && y[i] === 0) || out.some((o) => x[o.i] === x[i] && y[o.i] === y[i])) continue;
    let k = out.length;
    while (k > 0 && out[k - 1].d < d) k--;
    out.splice(k, 0, { i, d });
    if (out.length > ODD) out.pop();
  }
  return out.map((o) => o.i);
}

/**
 * More about a relation than its number (r: relation(); it keeps the two lenses, for level() and chanceWords()):
 * {gap: the middle value (mean: the average) of the second variable in the fifth (part; under 25 places the third) of the places where the
 *    first one is lowest and highest: {lo, hi, share: [of all places, lowest and highest], n, nLo, nHi, xLo, xHi: the edges, none: the lowest are those at 0, against: this points the other way than the relation},
 *  pairs: how often it holds, see holds(), odd: positions of the places furthest from the pattern, chance: the number can also come about by chance}
 */
export async function facts(r, lens, lens2, rest = resting()) {
  const out = { gap: null, pairs: null, odd: [], chance: false };
  r.lenses = [lens, lens2];
  if (r.rho == null || lens.categorical || lens2.categorical) return out;
  out.chance = byChance(r);
  out.pairs = await holds(r, rest);
  if (r.by) return out;                                              // the sentence has both values already
  out.gap = await gapOf(r, rest);
  if (out.gap) out.gap.against = level(r) > 0 && (out.gap.hi - out.gap.lo) * r.rho < 0;
  if (strength(r.rho)) out.odd = await oddOnes(r, noCandidate(lens), noCandidate(lens2), rest);
  return out;
}

/**
 * Does the relation of x and y hold when a third variable is taken into account? (Aligned lists, NaN: missing.) On the n places with all three:
 * {n, plain: the number of x and y; by: as in relation(); least: a number up to this can also come about by chance;
 *  partial: the rank correlation of what the ranks of x and y have beyond the rank of z (null when `by`: with and without is no rank; the groups speak),
 *  groups: the places by z in three groups of near equal size, equal values together: [{lo, hi, n, rho, by, least, chance, same, few, has, all}],
 *    or when more than a third are at 0 those first and the others in two halves. rho null: fewer than FEW places, or one of the two ('x' | 'y') is
 *    the same everywhere (same; all: its value) or there in fewer than FEW places (few); has: the places with that one, or with the one of `by`,
 *  cuts: the lowest z of the second and third group: a place is in the group whose number is how many cuts it reaches}
 */
export async function withThird(x, y, z, rest = resting()) {
  const on = new Uint8Array(x.length);
  let n = 0;
  for (let i = 0; i < x.length; i++) { if (x[i] - x[i] === 0 && y[i] - y[i] === 0 && z[i] - z[i] === 0) { on[i] = 1; n++; } if (!(i & (SLICE - 1))) await rest(); }
  const out = { n, plain: null, partial: null, by: '', least: null, groups: [], cuts: [] };
  if (n < FEW) return out;
  const [xs, ys, zs] = [x, y, z].map((v) => { const w = new v.constructor(n); for (let i = 0, j = 0; i < v.length; i++) if (on[i]) w[j++] = v[i]; return w; });
  const r = await relation(xs, ys, null, rest);
  const a = await relation(xs, zs, null, rest);
  Object.assign(out, { plain: r.rho, by: r.by, least: r.least });
  if (!r.by && r.rho != null && a.rank != null) {
    const b = await relation(ys, zs, null, rest);
    const left = (1 - a.rank ** 2) * (1 - b.rank ** 2);
    if (left > 1e-9) out.partial = Math.max(-1, Math.min(1, (r.rank - a.rank * b.rank) / Math.sqrt(left))); // else z is x or y once more
  }
  const s = a.sy;
  const at = (j) => zs[s.order[j]];
  const edge = (p) => {                                              // where a value ends, as near to p as can be
    let i = Math.min(n - 1, Math.round(p)); let j = i;
    const v = at(i);
    while (i > 0 && at(i - 1) === v) i--;
    while (j < n && at(j) === v) j++;
    return i > 0 && (j === n || p - i <= j - p) ? i : j;
  };
  const from = (s.zeros > n / 3 ? [s.zeros, edge(s.zeros + (n - s.zeros) / 2)] : [edge(n / 3), edge((2 * n) / 3)]).filter((p, i, ps) => p > 0 && p < n && ps.indexOf(p) === i);
  out.cuts = from.map(at);
  const ends = [0, ...from, n];
  for (let g = 0; g + 1 < ends.length; g++) {
    const lo = at(ends[g]); const hi = at(ends[g + 1] - 1);
    const own = new Uint8Array(n);
    for (let i = 0; i < n; i++) { if (zs[i] >= lo && zs[i] <= hi) own[i] = 1; if (!(i & (SLICE - 1))) await rest(); }
    const q = await relation(xs, ys, own, rest);
    const one = { x: q.sx, y: q.sy }[q.same || q.few || q.by];            // the one that is the same everywhere, or mostly 0
    out.groups.push({ lo, hi, n: q.n, rho: q.rho, by: q.by, least: q.least, chance: byChance(q), same: q.same, few: q.few, has: one ? q.n - one.zeros : q.n, all: q.same ? one.lo : null });
  }
  return out;
}

// ---- in words ---------------------------------------------------------------------------------------------------
/** The number as it is shown, and so as the words take it. */
export const shown = (rho) => Math.round(rho * 100) / 100;
/** The same as text, everywhere on the website: "−0.49", "0.33". */
export const num = (rho) => shown(rho).toFixed(2).replace('-', '−');
/** 0 no clear relation, 1 weak, 2 clear, 3 strong, 4 very strong: by the number alone. */
export const strength = (rho) => { const a = Math.abs(shown(rho)); return [0.2, 0.4, 0.6, 0.8].filter((x) => a >= x).length; };
export const HEADS = ['No clear relation', 'A weak relation', 'A clear relation', 'A strong relation', 'A very strong relation'];

/** A number that looks like a relation, but that so few places can also give by chance. */
const byChance = (r) => r.rho != null && strength(r.rho) > 0 && Math.abs(r.rho) <= r.least;
/** The party whose votes a variable measures, '' for any other: it has 0 only where it had no candidate. */
const NOBODY = /^(Others|NOTA|Valid|Total|Postal)$/;
function partyOf(lens) {
  const m = isElection(lens.series) && lens.mode === 'value' && /^(.+) (vote share|votes)$/.exec(lens.label.replace(/ \(.*$/, ''));
  return m && !NOBODY.test(m[1]) ? m[1] : '';
}
const noCandidate = (lens) => !!partyOf(lens);
/**
 * How strong the words may be, 0 to 4 (HEADS): the number's own strength, but at most weak when chance alone can give it, and at most clear
 * when one of the two is mostly 0 and that only means that the party had no candidate there (such a number easily is 1.00).
 * a, b: the lenses; after facts(r, a, b) they are known.
 */
export function level(r, a = r.lenses?.[0], b = r.lenses?.[1]) {
  if (r.rho == null) return 0;
  const empty = !r.by ? [] : r.both ? [a, b] : [r.by === 'x' ? a : b];
  return Math.min(strength(r.rho), byChance(r) ? 1 : 4, empty.some((l) => l && noCandidate(l)) ? 2 : 4);
}

const NAMES = /^(Muslim|Hindu|Christian|Sikh|Jain|Buddhist|Raitha|Namma|Indira|India|Karnataka|Kannada)/; // a capital that stays
const isElection = (s) => s.menu?.[0] === 'Elections';
const PLURAL = /([^s]s|people|children)$/i;

/** A variable in a sentence: {there: counted ("there are more shops"), s: its name there, be: is | are, up, down} */
export function wordsOf(lens) {
  const s = lens.series;
  let t = lens.label;
  while (/\s\([^()]*\)$/.test(t) && !/\s\((SC|ST)\)$/.test(t)) t = t.replace(/\s\([^()]*\)$/, ''); // "(land cover)": a remark
  let up = 'higher'; let down = 'lower'; let there = false;
  const m = /^Margin, (.+) − (.+)$/.exec(t);
  if (m) { t = `the lead of ${/ side$/.test(m[1]) ? 'the ' : ''}${m[1]} over ${/ side$/.test(m[2]) ? 'the ' : ''}${m[2]}`; up = 'larger'; down = 'smaller'; }
  else if (isElection(s) && /^Others vote share$/.test(t)) t = 'the vote share of others';
  else if (/^Others votes$/.test(t)) { t = 'votes for others'; there = true; }
  else {
    if (!(isElection(s) && / share$/.test(t)) && !NAMES.test(t) && /^[A-Z][a-z-]*([ ,]|$)/.test(t)) t = t[0].toLowerCase() + t.slice(1);
    if (/^all \w/.test(t)) t = `${t.slice(4)} of all kinds`;
    t = t.replace(/ (\d{4})$/, ' in $1').replace(/, type not recorded$/, ' of unrecorded type');
    const head = t.split(/,| of | with | without | in | for | to | at | aged | given | won | built| polled/)[0];
    const many = PLURAL.test(head);
    if (t === 'population') { t = 'people'; there = true; }
    else if (/^nW/.test(s.unit || '')) { up = 'brighter'; down = 'dimmer'; }
    else if (s.agg === 'sum' && !/₹|^ha$|km/.test(s.unit || '')) { if (!many && /^(places|POIs)$/.test(s.unit || '')) t += ' places'; there = PLURAL.test(head) || / places$/.test(t); }
    else if (s.format === 'pct' && !/\b(share|rate|ratio|turnout|percent|cover|coverage|index|margin|change)\b|%/i.test(t)) {
      // "the share of trees", but not "the share of toilet at home"
      t = many || /land|water|forest|environment/i.test(s.group || '') ? `the share of ${t.replace(/\bcell$/, 'cells')}` : `the percentage for “${lens.label.replace(/ \([^()]*\)$/, '')}”`;
    }
    if (/ rank$/.test(t)) t += ' number';                          // rank 1 is the best one: higher in number
    if (/(^| )(area|margin)$/.test(t)) { up = 'larger'; down = 'smaller'; }
    if (!there && /^ha$/.test(s.unit || '')) { up = 'larger'; down = 'smaller'; }
    if (/^distance|waiting list$/.test(t)) { up = 'longer'; down = 'shorter'; }
    if (!there && !many && !/^the /.test(t) && /( (rate|rent|height|area|index|margin|rank number|list)$)|^distance|^winning/.test(t)) t = `the ${t}`;
  }
  if (lens.density) t += ' per km²';
  let be = !there && /^the /.test(t) ? 'is' : PLURAL.test(t.split(/,| of | with | in /)[0]) ? 'are' : 'is';
  if (lens.mode === 'change') { t = `the change in ${there ? 'the number of ' : ''}${t}`; there = false; be = 'is'; up = 'higher'; down = 'lower'; }
  return { there, s: t, be, up, down };
}

const it = (w) => (w.be === 'are' ? 'they' : 'it');
/** "there are more shops", "night lights are brighter"; tag: which of two that are called the same */
const when = (w, tag = '') => `${w.there ? `there are more ${w.s}` : `${w.s} ${w.be} ${w.up}`}${tag}`;
/** What the other one is there, by the level of the words; name '': the variable named just before ("it is mostly higher", "there are mostly more"). */
function then(w, up, k, name = w.s) {
  const x = w.there ? (up ? 'more' : 'fewer') : up ? w.up : w.down;
  const s = name && ` ${name}`;
  const own = name || it(w);
  if (!k) return w.there ? `there are neither clearly more nor clearly fewer${s}` : `${own} ${w.be} neither clearly ${w.up} nor clearly ${w.down}`;
  if (k === 1) return w.there ? `there tend to be ${x}${s}` : `${own} ${w.be === 'are' ? 'tend' : 'tends'} to be ${x}`;
  const sure = k === 2 ? 'mostly' : 'clearly';
  return w.there ? `there are ${sure} ${x}${s}` : `${own} ${w.be} ${sure} ${x}`;
}
/** What a weak and a very strong one add at the end. */
const save = (k) => (k === 1 ? ', with many exceptions' : k === 4 ? ', with few exceptions' : '');

const there = (w, tag = '') => (w.there ? `there are ${w.s}${tag}` : `${w.s} ${w.be} above 0${tag}`);
const percent = (x) => `${100 * x > 0 && 100 * x < 1 ? (100 * x).toFixed(1) : Math.round(100 * x)}%`;

/**
 * "Where INC vote share is higher, the residential sale rate is mostly lower."
 * r: relation(); fmt: writes a value of a lens; many: what the dots are ("H8 hexagons")
 */
export function sentence(a, b, r, fmt, many) {
  const k = level(r, a, b); const up = r.rho > 0;
  const same = alike(a, b);
  const tag = (l) => (same ? ` ${inTag(l)}` : '');
  if (r.by) {
    const [v, w] = r.by === 'x' ? [a, b] : [b, a];
    if (r.both) return `Where ${there(wordsOf(v), tag(v))}, ${howMany(there(wordsOf(w), tag(w)), r, many)}.`;
    const what = same ? `${then(wordsOf(w), up, k, '')}${tag(w)}` : then(wordsOf(w), up, k);
    return `Where ${there(wordsOf(v), tag(v))}, ${what} than elsewhere${save(k)}${figures(r, k, w, fmt)}.`;
  }
  if (same) return `Where ${when(wordsOf(a), tag(a))}, ${then(wordsOf(b), up, k, '')}${tag(b)}${up && k ? ' too' : ''}${save(k)}.`;
  return `Where ${when(wordsOf(a))}, ${then(wordsOf(b), up, k)}${save(k)}.`;
}
/** The two values behind it: the middle ones, or when these are 0 or look the same the averages; none when neither pair shows what is said. */
function figures({ rho, to, mean }, k, l, fmt) {
  const shows = ([on, off], text) => text[0] !== text[1] && (!k || (on - off) * rho > 0);
  const middle = to.map((x) => fmt(x, l));
  if ((to[0] || to[1]) && shows(to, middle)) return `: ${middle.join(' against ')} (middle values)`;
  const average = (mean || []).map((x) => fmtMean(x, l, fmt));
  if (!mean || !shows(mean, average)) return '';
  return `: ${average.join(' against ')} (averages${middle[0] === middle[1] ? `; the middle values are both ${middle[0]}` : ''})`;
}
/** The average of a count has decimals. */
const fmtMean = (x, l, fmt) => fmt(x, l.format === 'int' ? { ...l, format: 'dec2' } : l);
/** Both are 0 in most places: how often the second is there with the first and without it. The two numbers say how much more often. */
function howMany(what, { rho, to: [on, off] }, many) {
  if (!strength(rho) && Math.abs(on - off) < 0.2 * Math.max(on, off)) return `${what} in ${percent(on)} of the ${many}; elsewhere about as often, in ${percent(off)}`;
  const rest = `; elsewhere in ${off === 0 ? 'none' : `${off < on ? 'only ' : ''}${percent(off)}`}`;
  if (on < off) return `${what} in only ${percent(on)} of the ${many}${rest}`;
  return `${what} too in ${strength(rho) < 3 ? `${percent(on)} of the ${many}` : on === 1 ? `all of the ${many}` : `most of the ${many} (${percent(on)})`}${rest}`;
}

// ---- the further numbers in words: one plain sentence each, or '' -------------------------------------------------
const short = (many) => many.replace(/^H\d /, '');                 // "hexagons": their size is named above
const bare = (w) => w.s.replace(/^the /, '');
/** "the higher residential rent rate", "a larger lead of BJP over INC", "brighter night lights", "more shops" */
const more = (w, up, the = true) => (w.there ? `${up ? 'more' : 'fewer'} ${w.s}` : `${the ? 'the ' : w.be === 'are' ? '' : 'a '}${up ? w.up : w.down} ${bare(w)}`);
/** A variable as something that has a value: "the number of shops", "INC vote share". */
const amount = (w) => (w.there ? `the number of ${w.s}` : w.s);
const isOf = (w) => (w.there ? 'is' : w.be);

/** What tells two apart that are called the same, as short as can be: the years alone when they are the same election held twice. */
function tags(a, b) {
  const of = (l) => ` ${inTag(l)}`.replace(/\d{4}/, '');
  return a.year !== b.year && of(a) === of(b) && a.year > 1900 && b.year > 1900 ? [` in ${a.year}`, ` in ${b.year}`] : [` ${inTag(a)}`, ` ${inTag(b)}`];
}

/** "Where the residential rent rate is highest (a fifth of the hexagons), INC vote share is 34%; where it is lowest (another fifth), 48% (middle values)." */
export function gapWords(a, b, gap, fmt, many) {
  if (!gap) return '';
  const [v, w] = [wordsOf(a), wordsOf(b)];
  const same = alike(a, b); const [ta, tb] = same ? tags(a, b) : ['', ''];
  const most = (up) => `${v.be} ${(up ? v.up : v.down).replace(/er$/, 'est')}`;
  const high = v.there ? `there are the most ${v.s}` : `${v.s} ${most(true)}`;
  const low = v.there ? `there are ${gap.none ? 'none' : 'the fewest'}` : `${it(v)} ${gap.none ? `${v.be} ${a.format === 'pct' ? '0%' : 0}` : most(false)}`;
  const usual = gap.share.map((x) => Math.abs(x - (gap.part === 'third' ? 1 / 3 : 0.2)) <= 0.02);
  const size = (n) => (gap.n < 100 ? `${n}` : percent(n / gap.n)); // few places are counted
  const inHigh = usual[1] ? `a ${gap.part} of the ${short(many)}` : `${size(gap.nHi)} of the ${gap.n < 100 ? `${gap.n} ` : ''}${short(many)}`;
  const inLow = usual[0] ? `${usual[1] ? 'another' : 'a'} ${gap.part}` : `${size(gap.nLo)} of them`;
  const say = (x) => (gap.mean ? fmtMean(x, b, fmt) : fmt(x, b));
  const [hi, lo] = [say(gap.hi), say(gap.lo)];
  const what = same ? (w.there ? 'their number' : it(w)) : amount(w);
  return `${gap.against && lo !== hi ? 'Between the two ends it is the other way round: where' : 'Where'} ${high}${ta} (${inHigh}), ${what} ${isOf(w) === 'are' ? 'are at' : 'is'} ${hi}${tb}; where ${low} (${inLow}), ${lo === hi ? 'also ' : ''}${lo} (${gap.mean ? 'averages; the middle values are 0' : 'middle values'}).`;
}

/** "In 67 of 100 pairs of hexagons, the one with the higher residential rent rate has the lower INC vote share. By chance it would be 50." */
export function pairWords(a, b, r, pairs, what, many) {
  if (!pairs) return '';
  const up = r.rho > 0; const same = alike(a, b);
  const n = pairs.of100;
  const often = `In ${n > 99 && pairs.exact < 1 ? 'more than 99' : n} of 100 pairs`;
  const end = strength(r.rho) ? '. By chance it would be 50.' : `: ${n > 46 && n < 54 ? 'about as' : n < 50 ? 'not more' : 'only a little more'} often ${n > 46 && n < 54 ? 'as' : 'than'} by chance (50).`;
  const [x, y] = pairs.by && r.by === 'y' ? [b, a] : [a, b];
  const [v, w] = [wordsOf(x), wordsOf(y)]; const [tx, ty] = same ? tags(x, y) : ['', ''];
  if (pairs.by) {
    const [on, off] = v.there ? [`with ${v.s}${tx}`, 'without'] : [`where ${v.s} ${v.be} above 0${tx}`, `where ${it(v)} ${v.be} 0`];
    return `${often}${pairs.half ? ' (equal values count half)' : ''}, a ${short(what)} ${on} has ${more(w, up, false)}${ty} than one ${off}${end}`;
  }
  const other = !same ? `has ${more(w, up)}` : `${up ? 'also ' : ''}has ${w.there ? (up ? 'more' : 'fewer') : `the ${up ? w.up : w.down}${w.be === 'are' ? '' : ' one'}`}${ty}`;
  return `${often} of ${short(many)}${pairs.part < 0.99 ? ' that differ in both' : ''}, the one with ${more(v, true)}${tx} ${other}${end}`;
}

/** "With only 12 seats, a number like this can also come about by chance." '' when chance is not enough for it. */
export function chanceWords(r, many) {
  if (!byChance(r)) return '';
  const end = 'a number like this can also come about by chance.';
  if (!r.by) return `With only ${r.n} ${short(many)}, ${end}`;
  const [l, s] = r.by === 'x' ? [r.lenses?.[0], r.sx] : [r.lenses?.[1], r.sy];
  const few = `only ${r.n - s.zeros} of the ${r.n.toLocaleString('en-IN')} ${short(many)}`;
  return l ? `${there(wordsOf(l)).replace(/^\w/, (c) => c.toUpperCase())} in ${few}: with so few, ${end}` : `With values above 0 in ${few}, ${end}`;
}

/** The same two variables in a wider area (r here, R there): "In all of Pune district it does not hold: −0.05." */
export function widerWords(r, R, name, many) {
  if (r.rho == null || R?.rho == null) return '';
  const here = shown(r.rho); const far = shown(R.rho);
  const all = `In all of ${name}`; const n = num(R.rho);
  if (byChance(R)) return `${all} the number is ${n}, but that can also come about by chance there.`;
  if (!strength(here)) return strength(far) ? `${all} there is ${HEADS[strength(far)].toLowerCase()}: ${n}.` : `${all} there is no clear relation either: ${n}.`;
  if (strength(far) && here * far < 0) return `${all} it turns round: ${n}.`;
  // with and without on one side, ranks on the other: two measures, so none of them is called the stronger one
  if (r.by === R.by && here * far > 0) {
    const d = Math.round(100 * (Math.abs(far) - Math.abs(here)));
    if (Math.abs(d) < 10) return `${all} it is about as strong: ${n}.`;
    if (strength(far)) return `${all} it holds too, but is ${d > 0 ? 'stronger' : 'weaker'}: ${n}.`.replace(', but is stronger', ' and is stronger');
  }
  return strength(far) ? `${all} it holds too: ${n}.` : `${all} it does not hold: ${n}.`;
}

/**
 * What a third variable c changes, in words. It is only ever said what goes along with what, never why.
 * t: withThird(); r: the relation of a and b on all their places; many: what the places are ("H8 hexagons"). Returns
 * {say: the sentences; and for each of t.groups: groups: its name ("low (₹4,100 to ₹6,000)"), why: what stands in place of its number ('' when
 *  it has one), hint: how many places, and what is few or the same among them}
 * "Holds" is said only when every group that can tell says so too; a number below 0.20 is never called a relation that holds.
 */
export function thirdWords(a, b, c, t, r, fmt, many = 'places') {
  const w = wordsOf(c); const be = isOf(w); const own = w.there ? 'it' : it(w);
  const made = [a, b].find((l) => linked(l, c)); const again = made && alike(made, c);
  const Z = `${amount(w)}${again ? ` ${inTag(c)}` : ''}`;
  const x = t.plain == null ? 0 : shown(t.plain); const y = t.partial == null ? 0 : shown(t.partial);
  const [k, l] = [strength(x), strength(y)];
  const gs = groupsSeen(t, k ? Math.sign(x) : l ? Math.sign(y) : 1);
  const word = groupWords(gs, a, b, c, fmt, many);
  const out = (say) => ({ say, ...word });
  if (t.n < FEW) return out(`${t.n ? `Only ${t.n}` : 'None'} of the places ${t.n > 1 ? 'have' : 'has'} all three values: too few to say.`);
  if (t.plain == null) return out('On the places that have all three values no relation can be seen.');

  const p = num(t.plain); const q = t.partial == null ? '' : num(t.partial);
  const is = (...kinds) => gs.filter((g) => kinds.includes(g.is));
  const [F, B, R] = [is('found'), is('flat'), is('round')];              // the groups that show it, that show nothing clear, that show the opposite
  const names = (xs) => { const n = xs.map((g) => g.name); return n.length > 1 ? `${n.slice(0, -1).join(', ')} or ${n.at(-1)}` : n[0]; };
  const where = (xs, z = Z) => `where ${z} ${be} ${names(xs)}`;
  const uneven = `it is not the same everywhere: it shows ${F.length ? where(F) : ''}${B.length ? `, not ${where(B, own)}` : ''}${R.length ? `, and turns round ${where(R, own)}` : ''}.`;
  const taken = `when ${Z} ${be} taken into account`;
  // two that point different ways are never put into one list
  const own2 = !F.length || !R.length ? `there is one ${where(F.length ? F : R)}` : `there are opposite ones: the two go together ${where(F)}, and against each other ${where(R, own)}`;
  const kinds = [r, ...gs.filter((g) => g.rho != null)].some((g) => (g.by || '') !== t.by);
  const after = `${t.n < 0.9 * r.n ? ` This uses only the ${t.n.toLocaleString('en-IN')} of ${r.n.toLocaleString('en-IN')} places that have all three values.` : ''
  }${kinds ? ' Not all these numbers are of one kind: where one of the two is mostly 0, places with it are compared with places without it.' : ''
  }${again ? ` But ${Z} ${be} the same measure as ${amount(wordsOf(made))} ${inTag(made)}, so this says little.`
    : made ? ` But ${amount(wordsOf(made))} and ${Z} are linked by the way they are made, so this says little.` : ''}`;

  if (t.partial == null) {                                               // with and without: only the groups can tell
    if (!t.by) return out(`${upper(Z)} ${be} the same everywhere, or the same as one of the two: nothing can be compared.`);
    if (k && Math.abs(t.plain) <= t.least) return out(`On these places the number (${p}) can also come about by chance, so a third variable says nothing about it.${after}`);
    const cannot = whyNot(gs, a, b, where);
    if (!F.length && !B.length && !R.length) return out(`None of the groups can tell${k ? ' whether the relation holds' : ''}.${cannot}${after}`);
    if (!k) return out(`Over all places there is no clear relation (${p}), ${F.length || R.length ? `but ${own2}` : `nor is there one ${where(B)}`}.${cannot}${after}`);
    if (F.length === gs.length) return out(`The relation holds whether ${Z} ${be} ${names(F)}.${after}`);
    if (F.length) return out(`${B.length || R.length ? upper(uneven).replace(/^It/, 'The relation') : `The relation holds ${where(F)}.`}${cannot}${after}`);
    if (R.length) return out(`Once the places are grouped by ${Z}, the relation turns round ${where(R)}${B.length ? ` and does not show ${where(B, own)}` : ''}.${cannot}${after}`);
    return out(B.length === gs.length ? `Once the places are grouped by ${Z}, no clear relation is left: it goes along with ${Z}.${after}` : `No clear relation is left ${where(B)}.${cannot}${after}`);
  }

  const lucky = l && Math.abs(t.partial) <= t.least;                     // the second number may be chance, although the first is not
  if ((k || l) && Math.max(Math.abs(t.plain), Math.abs(t.partial)) <= t.least) return out(`With only ${t.n} places, these numbers can also come about by chance: ${p}, and ${q} ${taken}.`);
  // what the groups add: nothing when they say the same as the number
  const but = F.length ? (B.length || R.length ? ` But ${uneven}` : '') : R.length ? ` But it turns round ${where(R)}${B.length ? ` and does not show ${where(B, own)}` : ''}.` : B.length ? ` But it does not show clearly ${where(B)}.` : '';
  const still = F.length > 1 ? ` Inside the groups it still shows: they are wide, and ${Z} ${be === 'are' ? 'differ' : 'differs'} within each.` : ` It still shows ${where(F)}.`;
  const rest = !F.length && !R.length ? '' : F.length && !B.length && !R.length ? still : but;
  let say;
  if (!k && !l) say = `There is no clear relation, whether ${Z} ${be} taken into account (${q}) or not (${p}).${F.length || R.length ? ` But ${own2}.` : ''}`;
  else if (!k) say = `A relation shows only ${taken}: ${q} instead of ${p}.${but}`;
  else if (l && x * y < 0 && !lucky) say = `The relation turns round ${taken}: ${q} instead of ${p}.${!F.length && !B.length ? '' : R.length ? ` But not everywhere: only ${where(R)}.` : ' But it does so in none of the groups that can tell.'}`;
  else {
    const left = x * y > 0 ? y / x : 0;                                  // what is left of the number
    if (left > 1 && Math.abs(y - x) >= 0.095) say = `The relation becomes stronger ${taken}: ${q} instead of ${p}.${but}`;
    else if (left >= 0.8 && l) say = B.length || R.length ? `The number ${y === x ? 'does not change' : 'hardly changes'} ${taken}${y === x ? ` (${q})` : `: ${q} instead of ${p}`}.${but}` : `The relation holds ${taken}: ${y === x ? `still ${q}` : `${q} instead of ${p}`}.`;
    else if (left >= 0.8) say = `The relation becomes a little weaker ${taken}, and is no longer clear: ${q} instead of ${p}.${rest}`;
    else {
      const none = !l && !F.length && !R.length ? ', and no clear relation is left' : '';
      say = `${left >= 0.5 ? 'Part' : 'Most'} of the relation goes along with ${Z}: when ${w.there ? 'that' : own} ${be} taken into account, the number is ${q}${lucky ? ', which can also come about by chance,' : ''} instead of ${p}${none}.${left >= 0.5 && l ? but : rest}`;
    }
  }
  return out(`${say}${after}`);
}
const upper = (s) => s[0].toUpperCase() + s.slice(1);

/** The groups of withThird() with a name each and what they say about a relation in this direction (1 or -1): is: 'found' | 'round' (the opposite) |
 *  'flat' (nothing clear) | 'same' (one of the two is the same everywhere) | 'rare' (one of the two is there in too few places) | 'small' (too few places). */
function groupsSeen({ groups }, direction) {
  const zero = groups[0]?.lo === 0 && groups[0].hi === 0;
  const names = zero ? ['0', ...(groups.length > 2 ? ['low', 'high'] : ['above 0'])] : groups.length === 3 ? ['low', 'in the middle', 'high'] : ['low', 'high'];
  const seen = (g) => {
    if (g.n < FEW) return 'small';
    if (g.rho == null) return g.same ? 'same' : 'rare';
    // where chance plays a large part, the number says neither that the relation is there nor that it is not
    if (g.chance || (Math.abs(g.rho) <= g.least && g.least > 0.3)) return g.by ? 'rare' : 'small';
    return !strength(g.rho) ? 'flat' : g.rho * direction > 0 ? 'found' : 'round';
  };
  return groups.map((g, i) => ({ ...g, name: names[i], none: zero && !i, only: groups.length === 1, is: seen(g) }));
}

/** Why some of the groups cannot tell: one sentence for each reason. */
function whyNot(gs, a, b, where) {
  const by = new Map();
  for (const g of gs) {
    if (!['same', 'rare', 'small'].includes(g.is)) continue;
    const v = wordsOf((g.is === 'same' ? g.same : g.few || g.by) === 'x' ? a : b);
    const why = g.is === 'small' ? 'there are too few places to say' : g.is === 'same' ? `${amount(v)} ${isOf(v)} the same everywhere, so nothing can be compared`
      : v.there ? `too few places have ${v.s} to say` : `${v.s} ${v.be} above 0 in too few places to say`;
    by.set(why, [...(by.get(why) || []), g]);
  }
  return [...by].map(([why, xs]) => ` ${upper(where(xs))}, ${why}.`).join('');
}

/** The lists for the groups' lines: see thirdWords(). */
function groupWords(gs, a, b, c, fmt, many) {
  const n0 = (n) => n.toLocaleString('en-IN');
  const range = (g) => { const [x, y] = [fmt(g.lo, c), fmt(g.hi, c)]; return x === y ? x : `${x} to ${y}`; };
  const about = (g) => {
    const l = (g.same || g.few || g.by) === 'x' ? a : b; const v = wordsOf(l);
    const all = `${n0(g.n)} ${many}`;
    if (g.n < FEW) return `${all}: at least ${FEW} are needed`;
    if (g.same) return `${all}; ${amount(v)} ${isOf(v)} ${fmt(g.all, l)} in all of them`;
    if (g.few) return v.there ? `${all}, only ${g.has} of them with ${v.s}: at least ${FEW} are needed` : `${all}; ${v.s} ${v.be} above 0 in only ${g.has} of them: at least ${FEW} are needed`;
    const sides = !g.by ? '' : v.there ? `: ${n0(g.has)} with ${v.s} against ${n0(g.n - g.has)} without` : `: ${n0(g.has)} where ${v.s} ${v.be} above 0 against ${n0(g.n - g.has)} where ${it(v)} ${v.be} 0`;
    return `${all}${sides}${g.chance ? `. So few ${g.by ? 'on one side ' : ''}that chance alone can give such a number` : g.is === 'small' || g.is === 'rare' ? '. Too few to say that there is no relation' : ''}`;
  };
  const why = (g) => {
    if (g.rho != null) return '';
    if (g.n < FEW || !(g.same || g.few)) return 'too few places';
    const v = wordsOf(g.few === 'x' ? a : b);
    return g.same ? 'the same everywhere' : v.there ? `too few with ${v.s}` : 'too few above 0';
  };
  return {
    groups: gs.map((g) => (g.none ? (wordsOf(c).there ? 'none' : fmt(0, c)) : `${g.only ? 'all' : g.name.replace('in the ', '')} (${range(g)})`)),
    why: gs.map(why), hint: gs.map(about),
  };
}

/** Two variables that are called the same: one in two years, a party's share in two elections, a count from two sources. */
export const alike = (a, b) => a.mode === 'value' && b.mode === 'value' && wordsOf(a).s === wordsOf(b).s;
const HOUSE = { Assembly: 'Vidhan Sabha', 'Vidhan Sabha': 'Vidhan Sabha', 'Lok Sabha': 'Lok Sabha' };
/** What tells such two apart: "2023 Vidhan Sabha election", "2018", "Census". */
export function tagOf(l) {
  const about = /\(([^()]*)\)$/.exec(l.label)?.[1] || '';
  const year = l.year == null ? '' : periodLabel(l.year, false, l.series.period);
  if (isElection(l.series)) return `${year} ${HOUSE[l.series.menu[2]] || ''} election${about === 'booth location' ? ` (${about})` : ''}`.replace('  ', ' ');
  return [year, about].filter(Boolean).join(', ') || l.series.note?.split(/[,;:]/)[0] || l.label;
}
const inTag = (l) => (isElection(l.series) ? `in the ${tagOf(l)}` : /^\d{4}$/.test(tagOf(l)) ? `in ${tagOf(l)}` : `(${tagOf(l)})`);

const plain = (l) => l.label.replace(/ \(.*$/, '');                // without its remarks: "(excl. NOTA) (booth location)"
/** Two variables linked by the way they are made: why a relation between them says little by itself; '' for any others. This remark comes first. */
export function linked(a, b) {
  const s = a.series; const o = b.series;
  const vote = (x) => isElection(x.series) && (/ share$/.test(plain(x)) || /^(Winning )?margin/i.test(x.label));
  const election = (x) => `${x.series.menu?.slice(1, 3).join('|')}|${x.year}`;
  const votes = election(a) === election(b) && a.mode === 'value' && b.mode === 'value' && isElection(s) && isElection(o);
  const whole = (x) => /^(Valid votes|Votes polled)$/.test(plain(x));
  // listings at an approximate place and plots are in no other count of listings
  const apart = (y) => /^property_(listings_approx|plot_)/.test(y.series.id);
  const contains = (x, y) => y.series.parent === x.series.id || (/^All /.test(x.label) && !apart(y) && y.series.group === x.series.group && y.series.agg === 'sum' && x.series.agg === 'sum' && y.series.unit !== 'people' && !/^Kinds /.test(y.label))
    || (votes && (whole(x) ? / votes$/.test(plain(y)) && !whole(y) : plain(x) === 'Electors' && y.series.unit === 'people' && /electors/i.test(plain(y)) && plain(y) !== 'Electors'));
  if (alike(a, b)) return `Both are the same measure${isElection(s) ? (votes ? '' : ' in two elections') : a.year !== b.year ? ' in two years' : ''}, so a relation is to be expected.`;
  if (s.id === o.id) return 'Both are worked out from the same measure, so a relation is to be expected.';
  if (vote(a) && vote(b) && votes) {
    return /margin/i.test(a.label + b.label) ? 'Both are worked out from the same votes, so a relation is to be expected.'
      : 'Both are shares of the same votes, so when one is higher the other tends to be lower.';
  }
  if (votes && partyOf(a) && partyOf(a) === partyOf(b)) return 'Both are worked out from the same votes, so a relation is to be expected.';
  if (contains(a, b)) return `The first count includes the second (${wordsOf(b).s}), so a relation is to be expected.`;
  if (contains(b, a)) return `The second count includes the first (${wordsOf(a).s}), so a relation is to be expected.`;
  if (s.group === 'Land cover' && o.group === s.group && s.format === 'pct' && o.format === 'pct' && s.note && s.note === o.note) return 'Both are shares of the same land, so when one is higher the other tends to be lower.';
  return '';
}

/** Population on hexagons is itself an estimate from maps of buildings and, in part, night lights (GHSL, WorldPop): a high number with
 *  those is no finding. Of whole seats it comes from their electors: nothing to say there. many: what the places are ("H8 hexagons"). */
function estimated(a, b, many) {
  const other = !/hexagon/.test(many) ? null : a.id === 'population' ? b : b.id === 'population' ? a : null;
  if (!other) return '';
  if (other.series.group === 'Built environment' || /^Built area/.test(other.label)) return 'Population on hexagons is estimated with the help of maps of buildings, so a relation is to be expected.';
  if (/^Night lights/.test(other.label)) return 'Population on hexagons is estimated partly with the help of night lights, so some relation is to be expected.';
  return '';
}
/** Why a relation of the two was to be expected, by the way they are made; ''. */
export const expected = (a, b, many) => linked(a, b) || estimated(a, b, many);

/** What would mislead a reader who does not know how the two variables are made; the most important first (linked()). zeros: the share of 0 in each. */
export function remarks(a, b, rho, zeros = [0, 0]) {
  const out = [linked(a, b)].filter(Boolean);
  const counted = ({ series: s }) => s.agg === 'sum' && s.id !== 'population' && !/₹|^ha$|km/.test(s.unit || '');
  if (!out.length && counted(a) && counted(b) && a.mode === 'value' && rho > 0 && strength(rho)) out.push('Both are counts: where more people live, there is usually more of both.');
  [a, b].forEach((x, i) => {
    const party = partyOf(x);
    if (party && zeros[i] > 0.05) out.push(`Where ${party} had no candidate, ${/ votes$/.test(plain(x)) ? 'it counts as having 0 votes' : 'its share counts as 0%'}.`);
  });
  return [...new Set(out)];
}

// ---- axes -------------------------------------------------------------------------------------------------------
const stepOf = (x) => { const p = 10 ** Math.floor(Math.log10(x)); return [1, 2, 2.5, 5, 10].find((k) => k * p >= x * 0.999) * p; };

/**
 * An axis with round numbers for one variable: {lo, hi, to(v): 0..1, ticks: [values], root: low values drawn further apart, over, under: values beyond it}
 * s: its ranked(); values: to count those beyond; whole: whole numbers only; most: ticks that fit.
 * A few extreme values would press all others together: from 100 dots on the axis then ends at the 99th percentile (of the values above 0
 * when many are 0: else the rare ones that are not would all be cut). Where even so half of the values fill less than an eighth of the axis,
 * it is a square-root axis: every number on it is right, and unlike on a logarithmic one 0 has a place.
 */
export function axisOf(s, values, { whole = false, most = 5 } = {}) {
  let { lo, hi } = s;
  const above = (p) => (s.zeros ? s.at((s.zeros + p * (s.n - s.zeros)) / s.n) : s.at(p));
  if (s.n >= 100) {
    const p = above(0.99); const q = s.at(0.01); const width = p - q;
    if (width > 0 && hi - p > 0.5 * width) hi = p;
    if (width > 0 && lo < 0 && q - lo > 0.5 * width) lo = q;
  }
  if (lo === hi) { const d = Math.abs(lo) * 0.1 || 1; hi += d; if (lo !== 0) lo -= d; }
  if (lo > 0 && lo < 0.25 * hi) lo = 0;
  const root = lo === 0 && s.n >= 30 && above(0.5) / hi < 0.125;
  let ticks = [];
  if (root) {
    const far = 0.8 / most;      // ticks at least this far apart (share of the axis)
    let last = 1 + far;
    for (let e = Math.floor(Math.log10(hi)); e > Math.log10(hi) - 5; e--) {
      for (const k of [5, 2, 1]) {
        const v = k * 10 ** e; const x = Math.sqrt(v / hi);
        if (v > hi * 1.0001 || last - x < far || x < far * 0.8 || (whole && v < 1)) continue;
        ticks.push(v); last = x;
      }
    }
    ticks = [0, ...ticks.reverse()];
  } else {
    const pad = (hi - lo) * 0.04; // room for the outermost dots; the ends themselves need not be round
    let step = stepOf((hi - lo) / most);
    if (whole && step < 1) step = 1;
    if (whole && step === 2.5) step = 5;
    hi += pad;
    if (lo) lo = lo > 0 ? Math.max(0, lo - pad) : lo - pad;
    for (let v = Math.ceil(lo / step - 1e-6) * step; v <= hi + step * 1e-6; v += step) ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  }
  let over = 0; let under = 0;
  if (s.hi > hi || s.lo < lo) for (let i = 0; i < values.length; i++) { if (values[i] > hi) over++; else if (values[i] < lo) under++; }
  const to = root ? (v) => Math.sqrt(Math.max(0, v) / hi) : (v) => (v - lo) / (hi - lo);
  return { lo, hi, to, ticks, root, over, under };
}

/** The colour of a ramp that reads best as a small dot on this background (both '#rrggbb'): near 5 to 1. */
export function dotColour(ramp, ground) {
  const lum = (h) => [1, 3, 5].reduce((t, i, k) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return t + [0.2126, 0.7152, 0.0722][k] * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); }, 0);
  const g = lum(ground);
  const off = (h) => { const l = lum(h); return Math.abs(Math.log((Math.max(l, g) + 0.05) / (Math.min(l, g) + 0.05) / 5)); };
  return [...ramp].sort((a, b) => off(a) - off(b))[0];
}
