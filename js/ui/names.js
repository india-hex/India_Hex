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
