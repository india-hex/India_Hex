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
import '../whole.js';
import { periodLabel } from '../scales.js';

export const FEW = 10;        // fewer dots: no number
const MOSTLY = 0.75;          // more than this share of the places at 0: with it against without it
const SLICE = 1 << 16;        // values gone through between two looks at the clock
const LONG = 12;              // milliseconds of work before the page gets its turn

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

/** Ranks (0 for the lowest; equal values share the mean) and what the axes need: {r, n, lo, hi, zeros, at(p): the value a share p of the way up} */
async function ranked(v, rest) {
  const n = v.length;
  const o = await order(v, rest);
  const r = new Float32Array(n);   // exact to a half up to 8 million
  for (let i = 0; i < n;) {
    let j = i + 1;
    const x = v[o[i]];
    while (j < n && v[o[j]] === x) j++;
    const mid = (i + j - 1) / 2;
    for (let k = i; k < j; k++) r[o[k]] = mid;
    if ((j >> 16) !== (i >> 16)) await rest();
    i = j;
  }
  let a = 0; let b = n;
  while (a < b) { const m = (a + b) >> 1; if (v[o[m]] <= 0) a = m + 1; else b = m; }
  const at = (p) => v[o[Math.min(n - 1, Math.max(0, Math.floor(p * n)))]];
  return { r, n, lo: v[o[0]], hi: v[o[n - 1]], zeros: v[o[0]] === 0 ? a : 0, at, order: o };
}

/**
 * Two lists of values for the same places, one after the other (inside: 1 for those to use, or null for all):
 * {all: places used, n: with both values, at: their positions, x, y: their values, both0, sx, sy: what the axes need (ranked),
 *  rank: the rank correlation; rho: the number shown, mostly the same; both null with fewer than FEW places or when one variable is the
 *  same everywhere (same: 'x' | 'y');
 *  few: the variable that is there ('x' | 'y') or not there in fewer than FEW places: rho null;
 *  by: 'x' | 'y', the variable that is mostly 0: places with it against those without; to: [middle value of the other with it, without it];
 *  both: the other is mostly 0 as well, then to: [share of the places that have the other, with the first and without]}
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
  const out = { all, n, at, x: xs, y: ys, both0, rank: null, rho: null, same: '', few: '', by: '', both: false, to: null };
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
    if (!best || Math.abs(rho) > Math.abs(best.rho)) best = { k, rho, n0, n1 };
  }
  const [v, w, , sw] = side(best.k);
  out.rho = best.rho; out.by = 'xy'[best.k]; out.both = empty[0] && empty[1];
  if (out.both) {
    const two = best.n1 + (n - sw.zeros) - (n - out.both0);  // with both
    out.to = [two / best.n1, (n - sw.zeros - two) / best.n0];
    return;
  }
  const g = await byCategory(Uint8Array.from({ length: n }, (_, i) => +(v[i] > 0)), w, sw, false, rest);
  out.to = [1, 0].map((c) => g.find((q) => q.c === c).v);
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

// ---- in words ---------------------------------------------------------------------------------------------------
/** The number as it is shown, and so as the words take it. */
export const shown = (rho) => Math.round(rho * 100) / 100;
/** 0 hardly any, 1 weak, 2 clear, 3 strong. */
export const strength = (rho) => { const a = Math.abs(shown(rho)); return a < 0.2 ? 0 : a < 0.4 ? 1 : a <= 0.7 ? 2 : 3; };
export const HEADS = ['Hardly any relation', 'A weak relation', 'A clear relation', 'A strong relation'];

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

const when = (w) => (w.there ? `there are more ${w.s}` : `${w.s} ${w.be} ${w.up}`);
function then(w, up, k) {   // w.s '': the variable named just before ("it is mostly higher", "there are mostly more")
  const x = w.there ? (up ? 'more' : 'fewer') : up ? w.up : w.down;
  if (!k) return w.there ? `there are neither clearly more nor clearly fewer ${w.s}` : `${w.s} ${w.be} neither clearly ${w.up} nor clearly ${w.down}`;
  if (k === 1) return w.there ? `there tend to be ${x} ${w.s}, with many exceptions` : `${w.s} ${w.be === 'are' ? 'tend' : 'tends'} to be ${x}, with many exceptions`;
  return w.there ? `there are mostly ${x} ${w.s}` : `${w.s} ${w.be} mostly ${x}`;
}

const there = (w) => (w.there ? `there are ${w.s}` : `${w.s} ${w.be} above 0`);
const percent = (x) => `${100 * x > 0 && 100 * x < 1 ? (100 * x).toFixed(1) : Math.round(100 * x)}%`;

/**
 * "Where INC vote share is higher, the residential sale rate is mostly lower."
 * r: relation(); fmt: writes a value of a lens; many: what the dots are ("H8 hexagons")
 */
export function sentence(a, b, r, fmt, many) {
  const k = strength(r.rho); const up = r.rho > 0;
  if (r.by) {
    const [v, w] = r.by === 'x' ? [a, b] : [b, a];
    if (r.both) return `Where ${there(wordsOf(v))}, ${there(wordsOf(w))} too in ${percent(r.to[0])} of the ${many}; elsewhere in ${percent(r.to[1])}.`;
    return `Where ${there(wordsOf(v))}, ${then(wordsOf(w), up, k).replace(', with many exceptions', '')} than elsewhere${k === 1 ? ', with many exceptions' : ''}: ${fmt(r.to[0], w)} against ${fmt(r.to[1], w)} (middle values).`;
  }
  const w = wordsOf(b);
  if (alike(a, b)) {
    const it = then({ ...w, s: w.there ? '' : w.be === 'are' ? 'they' : 'it' }, up, k).replace(', with many exceptions', '').trimEnd().replace(/ {2,}/g, ' ');
    return `Where ${when(wordsOf(a))} ${inTag(a)}, ${it} ${inTag(b)}${up && k ? ' too' : ''}${k === 1 ? ', with many exceptions' : ''}.`;
  }
  return `Where ${when(wordsOf(a))}, ${then(w, up, k)}.`;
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

/** What would mislead a reader who does not know how the two variables are made; the most important first. zeros: the share of 0 in each. */
export function remarks(a, b, rho, zeros = [0, 0]) {
  const s = a.series; const o = b.series;
  const out = [];
  const vote = (x) => isElection(x.series) && (/ share$/.test(x.label.replace(/ \(.*$/, '')) || /^(Winning )?margin/i.test(x.label));
  const election = (x) => `${x.series.menu?.slice(1, 3).join('|')}|${x.year}`;
  const contains = (x, y) => y.parent === x.id || (/^All /.test(x.label) && y.group === x.group && y.agg === 'sum' && x.agg === 'sum' && y.unit !== 'people');
  if (alike(a, b)) out.push(`Both are the same measure${isElection(s) ? ' in two elections' : a.year !== b.year ? ' in two years' : ''}, so a relation is to be expected.`);
  else if (vote(a) && vote(b) && election(a) === election(b) && a.mode === 'value') {
    out.push(/margin/i.test(a.label + b.label) ? 'Both are worked out from the same votes, so a relation is to be expected.'
      : 'Both are shares of the same votes, so when one is higher the other tends to be lower.');
  } else if (contains(s, o)) out.push(`The first count includes the second (${wordsOf(b).s}), so a relation is to be expected.`);
  else if (contains(o, s)) out.push(`The second count includes the first (${wordsOf(a).s}), so a relation is to be expected.`);
  else if (s.format === 'pct' && o.format === 'pct' && s.note && s.note === o.note && s.group === o.group) out.push('Both are shares of the same land, so when one is higher the other tends to be lower.');
  else if (s.agg === 'sum' && o.agg === 'sum' && a.mode === 'value' && rho > 0 && strength(rho) && s.id !== 'population' && o.id !== 'population') out.push('Both are counts: where more people live, there is usually more of both.');
  [a, b].forEach((x, i) => {
    const m = /^(.+) vote share$/.exec(x.label.replace(/ \(.*$/, ''));
    if (m && zeros[i] > 0.05 && x.mode === 'value' && isElection(x.series) && m[1] !== 'Others') out.push(`Where ${m[1]} had no candidate, its share counts as 0%.`);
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
