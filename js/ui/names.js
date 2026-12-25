// How a typed text is matched to a place name: one set of rules for the search box, the booth search of team
// environments and the filter box of the seat tables. The names shown keep their own spelling.

// Names are compared in a plain form: small letters, with brackets, hyphens, dots and runs of spaces read as one
// space, so "Coimbatore South" finds "Coimbatore(south)".
const GAP = /[\s()[\]{}.\-‐-―]/;
/** The plain form of a text; `at`, when given, receives the position in the text of each of its characters. */
export function plain(text, at = []) {
  const s = String(text);
  let out = '';
  for (let k = 0; k < s.length; k++) {
    const c = GAP.test(s[k]) ? ' ' : s[k].toLowerCase();
    if (c === ' ' && (!out || out.endsWith(' '))) continue;
    out += c;
    for (let j = 0; j < c.length; j++) at.push(k);
  }
  return out.trimEnd();
}

/** plain() for long lists: the same form, without the positions. */
export const flat = (text) => String(text).replace(GAPS, ' ').trim().toLowerCase();
const GAPS = new RegExp(`${GAP.source}+`, 'g');

// Old and new spellings of place names (renamed cities and districts; constituencies often keep the old one):
// a query with one also looks for the other, so "Bangalore" finds the Bengaluru districts and "Mysuru" the Mysore PC.
const RENAMED = [
  ['bangalore', 'bengaluru'], ['mysore', 'mysuru'], ['tumkur', 'tumakuru'], ['belgaum', 'belagavi'], ['gulbarga', 'kalaburagi'],
  ['bellary', 'ballari'], ['bijapur', 'vijayapura'], ['shimoga', 'shivamogga'], ['hubli', 'hubballi'], ['mangalore', 'mangaluru'],
  ['chikmagalur', 'chikkamagaluru'], ['hospet', 'hosapete'], ['bagalkot', 'bagalkote'], ['chikballapur', 'chikkaballapura'],
  ['bombay', 'mumbai'], ['madras', 'chennai'], ['calcutta', 'kolkata'], ['poona', 'pune'], ['gurgaon', 'gurugram'],
  ['trivandrum', 'thiruvananthapuram'], ['cochin', 'kochi'], ['baroda', 'vadodara'], ['allahabad', 'prayagraj'],
];
/** The plain query and its other spellings. */
export function variants(ql) {
  const out = [ql];
  for (const [a, b] of RENAMED) {
    if (ql.includes(a)) out.push(ql.replace(a, b));
    else if (ql.includes(b)) out.push(ql.replace(b, a));
  }
  return out;
}

/**
 * Where the plain query `q` sits in the plain name `n`: {i, len, w} with `i` and `len` in `n`, or null. `w` ranks it:
 * 0 at the start of the name, 1 at the start of a word, 2 inside a word. A query that matches only when spaces are
 * left out ranks after those (3 to 5), so "KR Pura", "K R Pura" and "KRPura" find "K.R.Pura" (plain "k r pura").
 */
export function findIn(n, q) {
  const w = (i) => (i === 0 ? 0 : n[i - 1] === ' ' ? 1 : 2);
  const i = n.indexOf(q);
  if (i >= 0) return { i, len: q.length, w: w(i) };
  const tq = q.replace(/ /g, '');
  if (tq.length < 3) return null; // two letters without spaces would find too much
  let tn = '';
  const at = [];
  for (let k = 0; k < n.length; k++) if (n[k] !== ' ') { tn += n[k]; at.push(k); }
  const j = tn.indexOf(tq);
  if (j < 0) return null;
  const a = at[j];
  return { i: a, len: at[j + tq.length - 1] + 1 - a, w: 3 + w(a) };
}

/** A test for the typed `text`, made once for many names: plain name `n` -> the best place of any spelling of the
 * text in it (as findIn), or null. */
export function nameFinder(text) {
  const qs = variants(plain(text));
  return (n) => {
    let best = null;
    for (const v of qs) {
      const f = findIn(n, v);
      if (f && (!best || f.w < best.w)) best = f;
    }
    return best;
  };
}

// ---- spelling mistakes (the search of the hexagons' names, js/ui/namesearch.js) ----------------------------------
const folded = new Map(); // word -> its levelled spelling
/** One word with the usual variants of Indian place names levelled: sh/s, th/t, v/w, oo/u, ee/i, double letters, -ore/-uru, -ahalli/-alli. */
function foldWord(w) {
  let f = folded.get(w);
  if (f != null) return f;
  f = w.normalize('NFD').replace(/[^a-z0-9]/g, '')
    .replace(/(?:ooru|uru|oore|ore|oor|ur)$/, 'ur').replace(/puram$/, 'pur').replace(/(?:a?h)?all?[iy]$/, 'ali')
    .replace(/chh?/g, '#').replace(/ck|[cq]/g, 'k').replace(/#/g, 'c')
    .replace(/f/g, 'p').replace(/([bdgjkpst])h/g, '$1').replace(/w/g, 'v').replace(/z/g, 'j').replace(/x/g, 'ks')
    .replace(/oo|ou/g, 'u').replace(/ee/g, 'i').replace(/([a-z])\1+/g, '$1').replace(/y$/, 'i');
  if (f.length > 3) f = f.replace(/[ae]$/, '');
  if (folded.size > 60000) folded.clear();
  folded.set(w, f);
  return f;
}
/** A plain name with its spelling levelled and its spaces left out: two spellings of one name give the same text. */
export const fold = (n) => n.split(' ').map(foldWord).join('');

/** Letters to change, add, drop or swap to turn `a` into `b` (whole), and into the start of `b`; more than `max` = Infinity. */
export function distance(a, b, max) {
  const n = a.length;
  const m = Math.min(b.length, n + max);
  if (n > b.length + max || n > 250) return { whole: Infinity, start: Infinity };
  let [p2, p1, row] = ROWS;
  for (let j = 0; j <= m; j++) p1[j] = j;
  for (let i = 1; i <= n; i++) {
    const x = a.charCodeAt(i - 1);
    const x1 = i > 1 ? a.charCodeAt(i - 2) : -1;
    row[0] = i;
    let least = i;
    let y1 = -1;
    for (let j = 1; j <= m; j++) {
      const y = b.charCodeAt(j - 1);
      let d = p1[j - 1] + (x === y ? 0 : 1);
      if (p1[j] + 1 < d) d = p1[j] + 1;
      if (row[j - 1] + 1 < d) d = row[j - 1] + 1;
      if (x === y1 && x1 === y && p2[j - 2] + 1 < d) d = p2[j - 2] + 1;
      row[j] = d;
      if (d < least) least = d;
      y1 = y;
    }
    if (least > max) return { whole: Infinity, start: Infinity };
    [p2, p1, row] = [p1, row, p2];
  }
  let start = Infinity;
  for (let j = 0; j <= m; j++) if (p1[j] < start) start = p1[j];
  return { whole: b.length > m || p1[m] > max ? Infinity : p1[m], start: start > max ? Infinity : start };
}
const ROWS = [0, 1, 2].map(() => new Uint16Array(256)); // the last three rows of the comparison, used again each time

/** The mistakes allowed in a text of n letters. */
export const slips = (n) => (n < 5 ? 0 : n < 8 ? 1 : n < 11 ? 2 : 3);

/** Folded names by their three-letter pieces: near() finds those within a few mistakes of a text without reading them all. */
export class Grams {
  /** `pause`: awaited between slices of the work, so that a long list never holds the page up. */
  async build(list, pause = null) {
    this.list = list;
    this.count = new Uint8Array(list.length);
    const size = new Uint32Array(BASE ** 3 + 1);
    const each = async (fn) => {
      let t = performance.now();
      for (let k = 0; k < list.length; k++) {
        eachGram(list[k], (g) => fn(g, k));
        if (pause && k % 500 === 0 && performance.now() - t > 6) { await pause(); t = performance.now(); }
      }
    };
    await each((g) => { size[g + 1]++; });
    for (let g = 0; g < size.length - 1; g++) size[g + 1] += size[g];
    this.from = size;
    const next = size.slice();
    this.keys = new Uint32Array(size[size.length - 1]);
    await each((g, k) => { this.keys[next[g]++] = k; });
    return this;
  }

  /**
   * [{k: place in the list, d, one: a single mistake in the whole of it}] nearest first. d: the mistakes, half a one more when only the start of the name fits or
   * its first letter differs, plus the part of the pieces not shared (0 to 1). None is more than one behind the first.
   */
  near(q, most = 40) {
    const max = slips(q.length);
    if (!max) return [];
    const { count, from, keys, list } = this;
    const seen = [];
    let n = 0;
    eachGram(q, (g) => { n++; for (let i = from[g]; i < from[g + 1]; i++) { const k = keys[i]; if (!count[k]) seen.push(k); if (count[k] < 255) count[k]++; } });
    const need = Math.max(1, n - 3 * max); // one mistake spoils at most three pieces
    const out = [];
    for (const k of seen) {
      if (count[k] >= need) {
        const { whole, start } = distance(q, list[k], max);
        const d = Math.min(whole, start + 0.5) + (q[0] === list[k][0] ? 0 : 0.5);
        if (d < Infinity) out.push({ k, d: d + 1 - Math.min(1, count[k] / n), one: whole <= 1 });
      }
      count[k] = 0;
    }
    out.sort((a, b) => a.d - b.d || list[a.k].length - list[b.k].length);
    return out.filter((x) => x.d <= out[0].d + 1).slice(0, most);
  }
}
const BASE = 37;
const code = (c) => (c >= 97 ? c - 96 : c >= 48 && c < 58 ? c - 21 : 0); // a-z 1-26, 0-9 27-36, 0 before the first letter
function eachGram(s, fn) {
  let a = 0; let b = s.length ? code(s.charCodeAt(0)) : 0;
  for (let i = 1; i < s.length; i++) { const c = code(s.charCodeAt(i)); fn((a * BASE + b) * BASE + c); a = b; b = c; }
}
