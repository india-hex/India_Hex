/* global h3 */
// Search of the hexagons' names (js/data/hexnames.js), loaded with the first use of the search box. A state's list
// (search.json: one row per place name and seat) is turned once, in short slices, into an index:
//   plain   every name and other name (plain form, js/ui/names.js) in one text: finds any part of a name at once
//   folded  the same names with their spellings levelled (fold: "Malleswaram" = "Malleshwaram"), one text of distinct keys
//   grams   three-letter pieces -> keys: the few names worth comparing letter by letter for a misspelt query
// find() answers a query in a few milliseconds; the hexagons of a place (hex/<bucket>.json) load when one is chosen.
import { unit, units, stateName, displayName } from '../data/units.js';
import { nameSets, nameFile, loadNames, nameNow } from '../data/hexnames.js';
import { flat, fold, variants, Grams } from './names.js';

const SHOWN = 12; // places listed for one query
const MOST = 2500; // matches ranked for one query

let CTX = null;
const INDEX = []; // one per state

/** Let the page work between slices of a long loop. */
const breathe = () => new Promise((r) => { setTimeout(r, 0); });

async function build(set) {
  const d = await nameFile(set, 'search.json');
  const rows = d?.places || [];
  const names = rows.map((r) => r[0]);
  const rowOf = rows.map((_, i) => i); // entry -> row; the names come first, then the other names
  rows.forEach((r, i) => { for (const a of r[1] || []) { names.push(a); rowOf.push(i); } });
  const plainOf = new Array(names.length);
  const keyOf = new Uint32Array(names.length); // entry -> its folded key
  const keys = new Map();
  let t = performance.now();
  for (let e = 0; e < names.length; e++) {
    plainOf[e] = flat(names[e]);
    const k = fold(plainOf[e]);
    if (!keys.has(k)) keys.set(k, keys.size);
    keyOf[e] = keys.get(k);
    if (e % 200 === 0 && performance.now() - t > 6) { await breathe(); t = performance.now(); }
  }
  const entries = Array.from({ length: keys.size }, () => []); // key -> entries
  keyOf.forEach((k, e) => entries[k].push(e));
  await breathe();
  const seats = new Map(); // seat number -> its unit
  const own = new Uint8Array(rows.length); // 1: a seat's own place ("Gandhinagar" in Gandhi Nagar)
  const by = new Map();
  for (const a of units().ac) if (a.st === set.unit.id) { seats.set(a.no, a); by.set(a.no, keys.get(fold(flat(a.name.replace(/\((?:sc|st)\)\s*$/i, ''))))); }
  rows.forEach((r, i) => { own[i] = by.get(r[2]) === keyOf[i] ? 1 : 0; });
  const list = [...keys.keys()];
  const grams = new Grams();
  await grams.build(list, breathe);
  return { set, rows, rowOf, plainOf, entries, keys, seats, own, grams, best: new Float32Array(rows.length).fill(99), plain: lines(plainOf), folded: lines(list) };
}

/** Texts as lines of one text, and where each starts. */
function lines(list) {
  const at = new Uint32Array(list.length);
  let o = 1;
  list.forEach((s, i) => { at[i] = o; o += s.length + 1; });
  return { s: `\n${list.join('\n')}\n`, at };
}
/** The line holding position p, of lines starting at `at`. */
function lineAt(at, p) {
  let a = 0; let b = at.length - 1;
  while (a < b) { const m = (a + b + 1) >> 1; if (at[m] <= p) a = m; else b = m - 1; }
  return a;
}

/**
 * A query's parts: "H8-173-Jayanagar", "h7 jayanagar" and "173 jayanagar" give the hexagon size, the seat number and
 * the name. A number may belong to the name ("80 Feet Road"), so the whole text is looked for too.
 */
export function parts(q) {
  const m = /^\s*(?:h([678])(?![a-z0-9]))?[\s\-–:,]*(?:(\d{1,3})(?=[\s\-–:,]|$))?[\s\-–:,]*(.*)$/i.exec(q);
  const res = m[1] ? +m[1] : null;
  const no = m[2] ? +m[2] : null;
  const out = [];
  if (no != null) out.push({ res, no, text: flat(m[3]) });
  const rest = res ? q.replace(/^\s*h[678][\s\-–:,]*/i, '') : q;
  if (no == null || flat(m[3])) out.push({ res, no: null, text: flat(rest) });
  return out.filter((x) => x.text.length > 1 || (x.no != null && x.res));
}

// how a name matched, best first: the whole name, its start, the whole name with levelled spellings or (a long one) one
// letter wrong, the start of a word, inside it; misspelt last. Another name of the place counts just after its own.
const RANK = { whole: 0, start: 2, foldWhole: 4, nearWhole: 6, word: 8, foldStart: 10, inside: 12, foldInside: 14, near: 16 };

const whole = (score) => score < 2 || score >> 1 === RANK.foldWhole >> 1;
const COUNT = { 6: 4, 7: 5, 8: 6 };
const CITY = 300; // km2: seats smaller than this are towns and cities

/** The part of the country on the map, [west, south, east, north], once it is zoomed in to about a district; else null. */
function inView() {
  const m = CTX.view?.map;
  if (!m || m.getZoom() < 10) return null;
  const b = m.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

/** The best places of one state for one reading of a query: [{ix, r: row, score, i, len: the match in the name, d: mistakes in a misspelt one, else null, other: the entry when it is another name}]. */
function findIn(ix, { res, no, text }, few) {
  const { rows, rowOf, plainOf, seats, best } = ix; // best: row -> its score in this query (99: none), reused
  const got = []; // rows found
  const how = new Map(); // row -> the matching entry, and where in its text
  let sure = false; // a name written in full
  let top = Infinity; // the best score so far
  const add = (e, s, i = -1, len = 0, d = null) => {
    const r = rowOf[e];
    if (no != null && rows[r][2] !== no) return;
    const score = e >= rows.length ? s + 1 : s;
    if (score >= best[r]) return;
    if (best[r] === 99) got.push(r);
    best[r] = score;
    how.set(r, [e, i, len, d]);
    if (score < top) top = score;
    if (whole(score)) sure = true;
  };
  if (!text) rows.forEach((r, i) => add(i, RANK.whole)); // a seat number alone: its places
  const scan = ({ s, at }, q, off, hit) => {
    let left = MOST * 2;
    for (let p = s.indexOf(q); p >= 0 && left-- > 0 && got.length < MOST; p = s.indexOf(q, p + 1)) { const l = lineAt(at, p + off); hit(l, p + off - at[l]); }
  };
  for (const v of text ? variants(text) : []) {
    scan(ix.plain, `\n${v}`, 1, (e) => add(e, plainOf[e].length === v.length ? RANK.whole : RANK.start, 0, v.length));
    scan(ix.plain, ` ${v}`, 1, (e, i) => add(e, RANK.word, i, v.length));
    const f = fold(v);
    if (f.length > 2) {
      const each = (score) => (k) => { for (const e of ix.entries[k]) add(e, score); };
      if (ix.keys.has(f)) each(RANK.foldWhole)(ix.keys.get(f));
      scan(ix.folded, `\n${f}`, 1, each(RANK.foldStart));
      if (got.length < 60) scan(ix.plain, v, 0, (e, i) => add(e, RANK.inside, i, v.length));
      if (got.length < 60) scan(ix.folded, f, 0, each(RANK.foldInside));
    }
    const many = got.length >= few; // then only a long name one letter wrong is worth a look, and only when none starts so
    const long = f.length > 7;
    if (sure || (many && (!long || top < RANK.nearWhole))) continue;
    for (const { k, d, one } of ix.grams.near(f)) if (!many || one) for (const e of ix.entries[k]) add(e, one && long ? RANK.nearWhole : RANK.near + 2 * d, -1, 0, d);
  }
  const sel = CTX.S.get().sel;
  const mine = sel?.level === 'ac' ? unit(sel) : null;
  const box = inView();
  const at = COUNT[res || CTX.rt.shownRes || 8]; // places with hexagons of the size on the map first, then the larger ones
  const out = []; // the first SHOWN in order
  for (const r of got) {
    const row = rows[r];
    const score = best[r];
    best[r] = 99;
    if (res && !row[COUNT[res]]) continue;
    const u = seats.get(row[2]);
    const here = u && mine === u ? 0 : u && box && u.bbox[0] <= box[2] && u.bbox[2] >= box[0] && u.bbox[1] <= box[3] && u.bbox[3] >= box[1] ? 1 : 2; // the selected seat, the seats on the map, the rest
    const x = { ix, r, score, d: how.get(r)[3], own: 1 - ix.own[r], here, city: u && u.area < CITY ? 0 : 1, n: row[at] * 1000 + row[4] * 49 + row[5] * 7 + row[6] };
    let k = out.length;
    while (k > 0 && order(x, out[k - 1]) < 0) k--;
    if (k < SHOWN) { out.splice(k, 0, x); if (out.length > SHOWN) out.pop(); }
  }
  for (const x of out) { const [e, i, len] = how.get(x.r); x.other = e >= rows.length ? e : -1; x.i = x.other >= 0 ? -1 : i; x.len = len; }
  return out;
}

/** Whole step of the score: a name and another name of a place, matched the same way, stand together. */
const step = (s) => (s < RANK.near ? s >> 1 : s);
const order = (a, b) => step(a.score) - step(b.score) || (a.d || 0) - (b.d || 0) || a.own - b.own || a.here - b.here || a.score - b.score || a.city - b.city || b.n - a.n || a.r - b.r;

/** The size a place opens at: the one asked for, else the map's, else the nearest one it has (the smaller hexagon first). */
function sizeOf(row, res) {
  const want = res || CTX.rt.shownRes || 8;
  return [want, ...(want === 6 ? [7, 8] : want === 7 ? [8, 6] : [7, 6])].find((r) => row[COUNT[r]] > 0) || want;
}

export const ready = () => INDEX.length > 0;

/** Places for a query, best first, as search results; `few`: misspelt names are looked for below this many matches. */
export function find(q, few = 4) {
  const ps = parts(q);
  let list = [];
  const look = (p, n) => { for (const ix of INDEX) for (const x of findIn(ix, p, n)) list.push({ ...x, res: p.res }); };
  for (const p of ps) {
    look(p, few);
    if (p.no != null && list.some((x) => x.d == null)) break; // a seat number and a name that fits
  }
  if (list.every((x) => x.d != null)) { // the words in another order: "1st block koramangala"
    const w = ps[0]?.text.split(' ') || [];
    for (let k = 1; k < w.length && k < 5; k++) {
      const n = list.length;
      look({ ...ps[0], text: [...w.slice(k), ...w.slice(0, k)].join(' ') }, 0);
      if (list.length > n) { list = list.slice(n); break; }
    }
  }
  list.sort(order);
  const seen = new Set();
  list = list.filter((x) => { const k = `${INDEX.indexOf(x.ix)}:${x.r}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return list.slice(0, SHOWN).map(item);
}

const place = (ix, no) => {
  const s = ix.seats.get(no);
  const pc = s && s.pc >= 0 ? units().pc[s.pc] : null;
  return [`Seat ${no}${s ? ` ${displayName(s.name)}` : ''}`, pc ? `LS ${displayName(pc.name)}` : '', CTX.cfg.env ? '' : stateName(ix.set.unit.id)].filter(Boolean).join(' · ');
};

function item(x) {
  const row = x.ix.rows[x.r];
  const res = sizeOf(row, x.res);
  const n = row[COUNT[res]];
  let other = x.other >= 0 ? row[1].find((a) => flat(a) === x.ix.plainOf[x.other]) : '';
  if (other && fold(flat(other)) === fold(x.ix.plainOf[x.r])) other = ''; // the same name in another spelling
  return {
    kind: 'name', id: `${INDEX.indexOf(x.ix)}:${x.r}:${res}`, name: row[0], i: x.i, len: x.len, tag: `H${res}`,
    sub: `${other ? `also ${other} · ` : ''}${place(x.ix, row[2])}${n > 1 ? ` · ${n} hexagons` : ''}`,
    whole: whole(x.score), near: x.d != null, d: x.d, n,
  };
}

/** A place's hexagons of one size with their labels: [{id, label, full, no}], the one named exactly like the place first. */
async function hexesOf(ix, r, res) {
  const row = ix.rows[r];
  const f = await nameFile(ix.set, `hex/${row[3]}.json`);
  const ids = (f?.[String(r)] || []).filter((id) => h3.getResolution(id) === res);
  if (ids.length < 2) return ids.map((id) => ({ id, label: row[0], no: row[2] }));
  await loadNames(ix.set, ids).catch(() => {});
  const list = ids.map((id) => nameNow(ix.set, id) || { id, label: row[0], no: row[2] });
  return [...list.filter((x) => x.label === row[0]), ...list.filter((x) => x.label !== row[0])];
}

const hexItem = (ix, x, under) => ({ kind: 'hex', id: x.id, name: x.label, i: -1, sub: under ? x.id : `Seat ${x.no} ${displayName(ix.seats.get(x.no)?.name || '')} · ${x.id}`, tag: `H${h3.getResolution(x.id)}` });

/** The hexagon a chosen result ("<state>:<row>:<size>") goes to. */
export async function hexFor(id) {
  const [i, r, res] = id.split(':').map(Number);
  return (await hexesOf(INDEX[i], r, res))[0]?.id || null;
}

/**
 * Single hexagons for a query, when there is something to tell apart, else null: a place written in full that has
 * several of them (a promise of {after: its result's id, items: the others}), or a place and a second name ("jayanagar 4th block",
 * "H8-173-Jayanagar (4th Block)"). A second name typed in brackets, as in a hexagon's own name, means exactly that
 * hexagon: `exact`, first in the list.
 */
export function hexagons(q, found) {
  const first = found[0];
  const exact = /\(.+\)\s*$/.test(q);
  if (!exact && first?.whole && first.n > 1) {
    const [i, r, res] = first.id.split(':').map(Number);
    return hexesOf(INDEX[i], r, res).then((l) => ({ after: first.id, items: l.slice(1, 9).map((x) => hexItem(INDEX[i], x, true)) }));
  }
  if (!exact && found.length && first.i !== -1) return null;
  for (const { res, no, text } of parts(q)) {
    const w = text.split(' ');
    for (const [a, b] of w.slice(1).flatMap((_, k) => { const at = w.length - 1 - k; return [[w.slice(0, at), w.slice(at)], [w.slice(at), w.slice(0, at)]]; })) { // "jayanagar 4th block", "4th block jayanagar"
      const head = fold(a.join(' '));
      const tail = fold(b.join(' '));
      if (head.length < 3 || !tail) continue;
      const got = [];
      for (const ix of INDEX) {
        const key = ix.keys.get(head);
        for (const e of key == null ? [] : ix.entries[key]) { const r = ix.rowOf[e]; if (no == null || ix.rows[r][2] === no) got.push([ix, r]); }
      }
      if (!got.length) continue;
      got.sort(([a, x], [b, y]) => b.rows[y][6] - a.rows[x][6]);
      return Promise.all(got.slice(0, 6).map(async ([ix, r]) => {
        for (const s of res ? [res] : [...new Set([sizeOf(ix.rows[r], null), 8, 7, 6])]) {
          const l = (await hexesOf(ix, r, s)).filter((x) => { const f = fold(flat(x.label)); return exact ? f === head + tail : f.length > head.length && f.slice(head.length).includes(tail); });
          if (l.length) return l.map((x) => hexItem(ix, x, false));
        }
        return [];
      })).then((x) => ({ after: '', exact, items: x.flat().slice(0, 12) }));
    }
  }
  return null;
}

let started = null;
/** Read the lists and make the index; resolves when names can be found. */
export function initNameSearch(ctx) {
  CTX = ctx;
  started ||= (async () => { for (const set of nameSets()) INDEX.push(await build(set)); })();
  started.catch(() => { started = null; INDEX.length = 0; });
  return started;
}
