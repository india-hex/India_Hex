/* global h3 */
// Search of the hexagons' names (js/data/hexnames.js), loaded with the first use of the search box, for the state on the
// map (wanted): the selected one, else the one in the middle of the map, else the one searched last, at first Karnataka. A state's list
// (search.json: one row per place name and seat) is turned once, in short slices, into an index:
//   plain   every name and other name (plain form, js/ui/names.js) in one text: finds any part of a name at once
//   folded  the same names with their spellings levelled (fold: "Malleswaram" = "Malleshwaram"), one text of distinct keys
//   tight   the names without their spaces, by length: those one letter away from the query (missing, extra, wrong, swapped)
//   grams   three-letter pieces -> keys: the few names worth comparing letter by letter for a query with more mistakes
// find() answers a query in a few milliseconds; the hexagons of a place (hex/<bucket>.json) load when one is chosen.
import { unit, units, stateName, displayName, idsOf } from '../data/units.js';
import { nameSets, allSets, nameFile, loadNames, nameNow } from '../data/hexnames.js';
import { findCell } from '../data/hexstore.js';
import { flat, fold, variants, distance, slips, Grams } from './names.js';
import { xfetch } from '../data/shards.js';

const SHOWN = 12; // places listed for one query
const SLIPS = 3; // of them, at least, names one letter away from a text that is found only inside words
const MOST = 2500; // matches ranked for one query

let CTX = null;
let INDEX = []; // of the states searched now
const BUILT = new Map(); // state (nameSets) -> its index, or the promise of it; the last KEPT used
const KEPT = 3;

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
  await breathe();
  const tight = tights(plainOf);
  return { set, rows, rowOf, plainOf, entries, keys, seats, own, tight, grams, best: new Float32Array(rows.length).fill(99), plain: lines(plainOf), folded: lines(list) };
}

/** Names without spaces, by length: [n]: {e: their entries, c: their letters, n for each}. */
function tights(plainOf) {
  const by = [];
  plainOf.forEach((p, e) => { const t = tightOf(p); (by[t.length] ||= []).push([e, t]); });
  return by.map((l, n) => {
    const c = new Uint16Array(l.length * n);
    l.forEach(([, t], k) => { for (let i = 0; i < n; i++) c[k * n + i] = t.charCodeAt(i); });
    return { e: Uint32Array.from(l, (x) => x[0]), c };
  });
}
const tightOf = (p) => p.replace(/ /g, '');

/** Calls hit(entry, first letters agree) for every name one mistake away from `text`: a letter missing, extra or wrong, or two swapped. */
function oneOff(tight, text, hit) {
  const n = text.length;
  const q = Uint16Array.from(text, (x) => x.charCodeAt(0));
  for (let m = n - 1; m <= n + 1; m++) {
    const { e, c } = tight[m] || { e: [] };
    const dq = m < n ? 1 : 0; // the letter to step over after the first difference: in the query,
    const dc = m > n ? 1 : 0; // or in the name
    const end = Math.min(n, m);
    for (let k = 0, o = 0; k < e.length; k++, o += m) {
      let p = 0;
      while (p < end && q[p] === c[o + p]) p++;
      let i = p;
      if (m === n) {
        i++;
        if (i < n && q[i] === c[o + p] && q[p] === c[o + i]) i++;
        while (i < n && q[i] === c[o + i]) i++;
      } else while (i < end && q[i + dq] === c[o + i + dc]) i++;
      if (i >= end) hit(e[k], p > 0);
    }
  }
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
// letter wrong, the start of a word, all its words in the name with others between them or in another order ("Mantri Mall":
// "Mantri Square Mall"), a short name with one letter wrong, inside a word; more mistakes last. A text that is
// part of a name as typed is taken as right first: names with one letter wrong come after it (slip). Another name of the
// place counts just after its own.
const RANK = { whole: 0, start: 2, foldWhole: 4, nearWhole: 6, word: 8, words: 9, nearShort: 10, foldStart: 12, inside: 14, slip: 16, foldInside: 18, near: 20 };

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
  let typed = false; // a name holds the text just as it was typed
  const add = (e, s, i = -1, len = 0, d = null) => {
    const r = rowOf[e];
    if (no != null && rows[r][2] !== no) return;
    if (len) typed = true;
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
  const allWords = (v, hit) => { // names with every word of v at the start of one of their words; a word of one or two letters is a word of its own there
    const [w, ...more] = v.split(' ').sort((x, y) => y.length - x.length); // the longest is looked for in all names, the others in the names that have it
    if (!more.length || w.length < 4) return;
    const rest = more.map((x) => (x.length < 3 ? ` ${x} ` : ` ${x}`));
    const { s, at } = ix.plain;
    let last = -1;
    for (let p = s.indexOf(w); p >= 0 && got.length < MOST; p = s.indexOf(w, p + w.length)) {
      if (s[p - 1] !== ' ' && s[p - 1] !== '\n') continue;
      const e = lineAt(at, p);
      if (e === last) continue;
      last = e;
      const t = ` ${plainOf[e]} `;
      if (rest.every((x) => t.includes(x))) hit(e);
    }
  };
  for (const v of text ? variants(text) : []) {
    scan(ix.plain, `\n${v}`, 1, (e) => add(e, plainOf[e].length === v.length ? RANK.whole : RANK.start, 0, v.length));
    scan(ix.plain, ` ${v}`, 1, (e, i) => add(e, RANK.word, i, v.length));
    if (few >= 0) allWords(v, (e) => add(e, plainOf[e].length === v.length ? RANK.foldWhole : RANK.words));
    const f = fold(v);
    const long = f.length > 7;
    const far = []; // the same once levelled, but not much alike: "Takali" for "Takkaahalli" (Takkanahalli)
    if (f.length > 2) {
      const each = (score) => (k) => { for (const e of ix.entries[k]) add(e, score); };
      if (ix.keys.has(f)) for (const e of ix.entries[ix.keys.get(f)]) if (Math.abs(plainOf[e].length - v.length) > 2) far.push(e); else add(e, RANK.foldWhole);
      scan(ix.folded, `\n${f}`, 1, each(RANK.foldStart));
      if (got.length < 60) scan(ix.plain, v, 0, (e, i) => add(e, RANK.inside, i, v.length));
      if (got.length < 60) scan(ix.folded, f, 0, each(RANK.foldInside));
    }
    let slip = false; // names one letter away from what was typed
    const t = tightOf(v);
    if (few >= 0 && top >= RANK.start && t.length > 3) {
      const d = 1 + Math.min(1, 3 / (t.length - 1)); // as Grams.near counts one mistake
      oneOff(ix.tight, t, (e, same) => {
        if (no != null && rows[rowOf[e]][2] !== no) return;
        slip = true;
        add(e, typed ? RANK.slip : long ? RANK.nearWhole : RANK.nearShort, -1, 0, same ? d : d + 0.5);
      });
    }
    for (const e of far) add(e, slip ? RANK.foldStart : RANK.foldWhole);
    const many = got.length >= few; // then only a long name one letter wrong is worth a look, and only when none starts so
    if (few < 0 || sure || (many && (!long || top < RANK.nearWhole))) continue;
    for (const { k, d, one } of ix.grams.near(f, no == null ? 40 : 400)) if (!many || one) for (const e of ix.entries[k]) add(e, one && long ? RANK.nearWhole : RANK.near + 2 * d, -1, 0, d);
  }
  const sel = CTX.S.get().sel;
  const mine = sel?.level === 'ac' ? new Set(idsOf(sel).map((id) => unit({ level: 'ac', id }))) : null;
  const box = inView();
  const at = COUNT[res || CTX.rt.shownRes || 8]; // places with hexagons of the size on the map first, then the larger ones
  const out = []; // the first SHOWN in order
  const slips = []; // the first SLIPS of the names one letter away
  const put = (list, most, x) => {
    let k = list.length;
    while (k > 0 && order(x, list[k - 1]) < 0) k--;
    if (k < most) { list.splice(k, 0, x); if (list.length > most) list.pop(); }
  };
  for (const r of got) {
    const row = rows[r];
    const score = best[r];
    best[r] = 99;
    if (res && !row[COUNT[res]]) continue;
    const u = seats.get(row[2]);
    const here = u && mine?.has(u) ? 0 : u && box && u.bbox[0] <= box[2] && u.bbox[2] >= box[0] && u.bbox[1] <= box[3] && u.bbox[3] >= box[1] ? 1 : 2; // the selected seat, the seats on the map, the rest
    const full = no != null && plainOf[r] === text ? 0 : 1; // seat number and name as the hexagons carry them: before other names and spellings
    const x = { ix, r, score, d: how.get(r)[3], full, own: 1 - ix.own[r], here, city: u && u.area < CITY ? 0 : 1, n: row[at] * 1000 + row[4] * 49 + row[5] * 7 + row[6] };
    put(out, SHOWN, x);
    if (step(score) === step(RANK.slip) && top >= RANK.inside) put(slips, SLIPS, x);
  }
  const cut = slips.filter((x) => !out.includes(x)); // the text is only part of a word: it may as well be a misspelt name, so some of these are shown too
  out.splice(out.length - cut.length, cut.length, ...cut);
  for (const x of out) { const [e, i, len] = how.get(x.r); x.other = e >= rows.length ? e : -1; x.i = x.other >= 0 ? -1 : i; x.len = len; }
  return out;
}

/** Whole step of the score: a name and another name of a place, matched the same way, stand together. */
const step = (s) => (s < RANK.near ? s >> 1 : s);
const order = (a, b) => step(a.score) - step(b.score) || (a.d || 0) - (b.d || 0) || a.full - b.full || a.own - b.own || a.here - b.here || a.score - b.score || a.city - b.city || b.n - a.n || a.r - b.r;

/** The size a place opens at: the one asked for, else the map's, else the nearest one it has (the smaller hexagon first). */
function sizeOf(row, res) {
  const want = res || CTX.rt.shownRes || 8;
  return [want, ...(want === 6 ? [7, 8] : want === 7 ? [8, 6] : [7, 6])].find((r) => row[COUNT[r]] > 0) || want;
}

export const ready = () => INDEX.length > 0;
/** The number of a state in a result's id, and back. */
const numberOf = (ix) => allSets().indexOf(ix.set);
const indexOf = (n) => { const set = allSets()[n]; return INDEX.find((ix) => ix.set === set) || null; };

/** What the choice of the states to search hangs on: the selected place, else the middle of a map zoomed in to a state or closer. */
function spot() {
  const { sel } = CTX.S.get();
  if (sel) return `${sel.level}:${sel.id}`;
  const m = CTX.view?.map;
  if (!m || m.getZoom() < 5.5) return '';
  const { lng, lat } = m.getCenter();
  return h3.latLngToCell(lat, lng, 7);
}
let at = null; // the spot of the states in INDEX

/** The states whose names are to be searched now. */
async function wanted() {
  const sets = nameSets();
  if (sets.length < 2) return sets;
  const { sel } = CTX.S.get();
  const own = sel ? new Set(idsOf(sel).map((id) => (sel.level === 'state' ? id : unit({ level: sel.level, id }).st))) : null;
  const chosen = own ? sets.filter((s) => own.has(s.unit.id)) : [];
  if (chosen.length) return chosen;
  const m = CTX.view?.map;
  if (m && m.getZoom() >= 5.5) {
    const { lng, lat } = m.getCenter();
    const c = await findCell(h3.latLngToCell(lat, lng, CTX.rt.shownRes || 6)).catch(() => null); // of the size on the map: its list is loaded already
    const here = c && sets.find((s) => s.unit.id === c.s);
    if (here) return [here];
  }
  return INDEX.length ? INDEX.map((ix) => ix.set) : [sets[0]]; // the whole country, or the sea: as before
}
/** Has the map moved on, so that another state may have to be searched? */
export const stale = () => nameSets().length > 1 && at !== spot();
/** The states searched now, for the heading of the results; '' where there is only one to search. */
export const where = () => (allSets().length > 1 ? INDEX.map((ix) => stateName(ix.set.unit.id)).join(', ') : '');

/** Places for a query, best first, as search results; `few`: names with several mistakes are looked for below this many matches, none misspelt when it is negative. */
export function find(q, few = 4) {
  const ps = parts(q);
  let list = [];
  const look = (p, n) => { for (const ix of INDEX) for (const x of findIn(ix, p, n)) list.push({ ...x, res: p.res }); };
  for (const p of ps) {
    look(p, few);
    if (p.no != null && list.some((x) => x.score < RANK.near)) break; // a seat number and a name that fits, or all but one letter of it
  }
  if (list.every((x) => x.d != null)) { // the words in another order: "1st block koramangala"
    const w = ps[0]?.text.split(' ') || [];
    for (let k = 1; k < w.length && k < 5; k++) {
      const n = list.length;
      look({ ...ps[0], text: [...w.slice(k), ...w.slice(0, k)].join(' ') }, -1);
      if (list.length > n) { list = list.slice(n); break; }
    }
  }
  list.sort(order);
  const seen = new Set();
  list = list.filter((x) => { const k = `${numberOf(x.ix)}:${x.r}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return list.slice(0, SHOWN).map(item);
}

const titled = (key) => key.toLowerCase().replace(/(^|[\s,-])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/,(?=\S)/g, ', '); // a state this environment has no unit for
const place = (ix, no) => {
  const s = ix.seats.get(no);
  const pc = s && s.pc >= 0 ? units().pc[s.pc] : null;
  return [no ? `Seat ${no}${s ? ` ${displayName(s.name)}` : ''}` : '', pc ? `LS ${displayName(pc.name)}` : '', ix.set.unit.id < 0 ? displayName(titled(ix.set.state)) : CTX.cfg.env ? '' : stateName(ix.set.unit.id)].filter(Boolean).join(' · ');
};

function item(x) {
  const row = x.ix.rows[x.r];
  const res = sizeOf(row, x.res);
  const n = row[COUNT[res]];
  let other = x.other >= 0 ? row[1].find((a) => flat(a) === x.ix.plainOf[x.other]) : '';
  if (other && fold(flat(other)) === fold(x.ix.plainOf[x.r])) other = ''; // the same name in another spelling
  return {
    kind: 'name', id: `${numberOf(x.ix)}:${x.r}:${res}`, name: row[0], i: x.i, len: x.len, tag: `H${res}`,
    sub: `${other ? `also ${other} · ` : ''}${place(x.ix, row[2])}${n > 1 ? ` · ${n} hexagons` : ''}`,
    whole: whole(x.score), near: x.d != null, d: x.d, n,
  };
}

/** A place's hexagons of one size with their labels: [{id, label, full, no}], the one named exactly like the place first.
 *  `idOnly`: a single hexagon is given without its label (it may carry a second name: "Aluru (Karekatte)"). */
async function hexesOf(ix, r, res, idOnly = false) {
  const row = ix.rows[r];
  const f = await nameFile(ix.set, `hex/${row[3]}.json`);
  const ids = (f?.[String(r)] || []).filter((id) => h3.getResolution(id) === res);
  if (idOnly && ids.length < 2) return ids.map((id) => ({ id, label: row[0], no: row[2] }));
  await loadNames(ix.set, ids).catch(() => {});
  const list = ids.map((id) => nameNow(ix.set, id) || { id, label: row[0], no: row[2] });
  return [...list.filter((x) => x.label === row[0]), ...list.filter((x) => x.label !== row[0])];
}

const hexItem = (ix, x, under) => ({ kind: 'hex', id: x.id, name: x.label, i: -1, sub: under || !x.no ? x.id : `Seat ${x.no} ${displayName(ix.seats.get(x.no)?.name || '')} · ${x.id}`, tag: `H${h3.getResolution(x.id)}` });

/** The state of a chosen result that a team environment does not cover (its hexagon opens in the view of India), or ''. */
export const outside = (id) => { const s = allSets()[+id.split(':')[0]]; return s && s.unit.id < 0 ? s.state : ''; };

/** The hexagon a chosen result ("<state>:<row>:<size>") goes to. */
export async function hexFor(id) {
  const [i, r, res] = id.split(':').map(Number);
  const ix = indexOf(i) || await BUILT.get(allSets()[i]);
  const far = ix || FAR.get(allSets()[i]);
  return far ? (await hexesOf(far, r, res, true))[0]?.id || null : null;
}

// ---- all of India ------------------------------------------------------------------------------------------------
// Ready lists (config.json "hexnames_all", pipeline/hexnames.py): all/<abc>.json holds the names of every state with a word
// that starts, levelled, with these three letters; a search reads one of them, or a few for a text with a mistake there.
const FAR = new Map(); // state (nameSets) -> {set, rows, seats} of its places found so
const LISTS = new Map(); // file -> the promise of its rows; the last 12 used
let ALL = null; // index.json
export const hasAll = () => !!CTX?.cfg.hexnames_all && allSets().length > 1;

function list(name) {
  const { base, version } = CTX.cfg.hexnames_all;
  const p = LISTS.get(name) || xfetch(`${base}${name}.json?v=${version}`).then((r) => { if (!r.ok) throw new Error(`${r.status} ${name}`); return r.json(); });
  LISTS.delete(name);
  LISTS.set(name, p);
  p.catch(() => LISTS.delete(name));
  if (LISTS.size > 12) LISTS.delete(LISTS.keys().next().value);
  return p;
}

/** How well a name fits a typed text: [score as RANK, mistakes or null], or null. */
function fit(n, v, f, words) {
  if (n === v) return [RANK.whole, null];
  if (n.startsWith(v)) return [RANK.start, null];
  const g = fold(n);
  if (g === f) return [RANK.foldWhole, null];
  if (` ${n}`.includes(` ${v}`)) return [RANK.word, null];
  if (words.length > 1 && words.every((w) => ` ${n}`.includes(` ${w}`))) return [RANK.words, null];
  if (f.length > 2 && g.startsWith(f)) return [RANK.foldStart, null];
  const max = slips(f.length);
  if (!max) return null;
  const { whole: w, start: s } = distance(f, g, max);
  const d = Math.min(w, s + 0.5);
  return d === Infinity ? null : [w <= 1 ? (f.length > 7 ? RANK.nearWhole : RANK.nearShort) : RANK.near + 2 * d, d];
}

/** Places of all other states for a query, best first, as search results: {items, short: the text is too short for it}. */
export async function findAll(q) {
  ALL ||= list('index');
  const ix = await ALL.catch((e) => { ALL = null; throw e; });
  const have = new Set(ix.files);
  const here = new Set(INDEX.map((x) => x.set.state));
  const sets = ix.states.map((s) => (here.has(s) ? null : allSets().find((x) => x.state === s) || null));
  const got = new Map(); // state and row -> its best match
  let short = true;
  for (const { res, no, text } of parts(q)) {
    for (const v of variants(text)) {
      const words = v.split(' ').filter(Boolean);
      const f = fold(v);
      const long = words.map(fold).sort((a, b) => b.length - a.length)[0] || '';
      const w = long.length > 2 ? long : f;
      if (w.length < 3) continue;
      short = false;
      const look = async (name) => {
        if (!have.has(name)) return;
        for (const row of await list(name)) {
          const [place, other, s, ac, r] = row;
          if (!sets[s] || (no != null && ac !== no) || (res && !row[res - 1])) continue; // row[5], [6], [7]: its hexagons of H6, H7, H8
          const m = fit(flat(other || place), v, f, words);
          if (!m) continue;
          const score = m[0] + (other ? 1 : 0);
          const key = `${s}:${r}`;
          if (!got.has(key) || got.get(key).score > score) got.set(key, { row, set: sets[s], score, d: m[1], res });
        }
      };
      await look(w.slice(0, 3));
      if (![...got.values()].some((x) => x.score < RANK.near) && w.length > 4) { // a mistake in the first letters: two swapped, one too many, one missing
        const near = [w[0] + w[2] + w[1], w[0] + w[2] + w[3], w[1] + w[2] + w[3], w[1] + w[0] + w[2], w[0] + w[1] + w[3], ...'aeiou'.split('').flatMap((x) => [w[0] + x + w[1], w[0] + x + w[2], w[0] + w[1] + x])];
        await Promise.all([...new Set(near)].filter((x) => x !== w.slice(0, 3)).map(look));
      }
    }
    if (got.size) break; // a seat number and a name that fits
  }
  const size = ({ row }) => row[7] + row[6] * 7 + row[5] * 49;
  const out = [...got.values()].sort((a, b) => step(a.score) - step(b.score) || (a.d || 0) - (b.d || 0) || a.score - b.score || size(b) - size(a) || a.row[4] - b.row[4]).slice(0, SHOWN);
  return { short, items: out.map(({ row, set, score, d, res }) => {
    const [name, other, , ac, r, ...n] = row;
    if (!FAR.has(set)) FAR.set(set, { set, rows: {}, seats: new Map(units().ac.filter((a) => a.st === set.unit.id).map((a) => [a.no, a])) });
    const far = FAR.get(set);
    far.rows[r] = [name, [], ac, Math.floor(r / ix.part), ...n];
    const x = item({ ix: { ...far, plainOf: { [r]: flat(name) } }, r, res, score, d, i: -1, len: 0, other: -1 });
    return { ...x, sub: `${other && fold(flat(other)) !== fold(flat(name)) ? `also ${other} · ` : ''}${x.sub}` };
  }) };
}

/**
 * Single hexagons for a query, when there is something to tell apart, else null: a place written in full that has
 * several of them (a promise of {after: its result's id, items: the others}), or a place and a second name ("jayanagar 4th block",
 * "H8-173-Jayanagar (4th Block)"). A second name typed in brackets, as in a hexagon's own name, means exactly that
 * hexagon: `exact`, first in the list.
 */
export function hexagons(q, found) {
  const first = found[0];
  const [, name, second] = /^(.*?)\s*\((.+)\)\s*$/.exec(q) || [];
  const exact = !!second;
  if (!exact && first?.whole && first.n > 1) {
    const [i, r, res] = first.id.split(':').map(Number);
    const ix = indexOf(i);
    return hexesOf(ix, r, res).then((l) => ({ after: first.id, items: l.slice(1, 9).map((x) => hexItem(ix, x, true)) }));
  }
  if (!exact && found.length && first.i !== -1) return null;
  const tries = []; // the ways to read the query as a place and a second name, best first: [places, second name, size]
  for (const { res, no, text } of parts(exact ? name : q)) {
    const w = text.split(' ');
    const splits = exact ? [[w, [flat(second)]]] // "jayanagar 4th block", "4th block jayanagar":
      : w.slice(1).flatMap((_, k) => { const at = w.length - 1 - k; return [[w.slice(0, at), w.slice(at)], [w.slice(at), w.slice(0, at)]]; });
    for (const [a, b] of splits) {
      const head = fold(a.join(' '));
      const tail = fold(b.join(' '));
      if ((!exact && head.length < 3) || !head || !tail) continue;
      const said = a.join(' ');
      const got = []; // [names of a state, row, 0 when the place's own name was typed so]
      for (const ix of INDEX) {
        const key = ix.keys.get(head);
        for (const e of key == null ? [] : ix.entries[key]) { const r = ix.rowOf[e]; if (no == null || ix.rows[r][2] === no) got.push([ix, r, ix.plainOf[r] === said ? 0 : 1]); }
      }
      if (got.length) tries.push([got.sort(([a, x, i], [b, y, j]) => i - j || b.rows[y][6] - a.rows[x][6]).slice(0, 6), tail, res]);
    }
  }
  if (!tries.length) return null;
  const typed = flat(second || '');
  return (async () => {
    for (const [places, tail, res] of tries.slice(0, 4)) {
      const x = await Promise.all(places.map(async ([ix, r]) => {
        const own = ix.rows[r][0].length;
        for (const s of res ? [res] : [...new Set([sizeOf(ix.rows[r], null), 8, 7, 6])]) {
          const l = (await hexesOf(ix, r, s)).filter((h) => { const f = fold(flat(h.label.slice(own))); return exact ? f === tail : f.includes(tail); });
          const as = (h) => (flat(h.label.slice(own)) === typed ? 0 : 1); // two spellings of one second name: the one typed first
          if (l.length) return l.sort((a, b) => as(a) - as(b)).map((h) => hexItem(ix, h, false));
        }
        return [];
      }));
      if (x.some((l) => l.length)) return { after: '', exact, items: x.flat().slice(0, 12) };
    }
    return { after: '', exact, items: [] };
  })();
}

/** Read the lists of the states on the map and make their index; resolves when their names can be found. */
export async function initNameSearch(ctx) {
  CTX = ctx;
  const here = spot();
  const sets = await wanted();
  const got = [];
  for (const set of sets) {
    const p = BUILT.get(set) || build(set);
    BUILT.delete(set); // the last used stands last
    BUILT.set(set, p);
    try { got.push(await p); } catch (e) { BUILT.delete(set); throw e; } // tried again with the next use
  }
  for (const set of [...BUILT.keys()]) {
    if (BUILT.size <= KEPT || sets.includes(set)) continue;
    BUILT.delete(set);
    set.files.delete('search.json');
    set.got.delete('search.json');
  }
  INDEX = got;
  at = here;
}
