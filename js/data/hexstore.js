/* global h3 */
// Hexagon data: index chunks and variable slices, fetched with HTTP Range requests.
// File layout is documented in pipeline/hexes.py. One chunk = every cell under one H3 parent
// cell (chunk_res = res - chunk_levels); chunk k spans cells [start[k], start[k+1]).
// A sparse series (one or two states) stores only the chunks listed in config.json chunks[dataset][res],
// back to back; any other chunk is missing for it and is never fetched.
// A count series stored as a cell list (q.store 'cells') holds only its non-zero cells: one small file, read whole.
//
// Any number of cells can be loaded: a set above BULK cells (a large state, or the whole country, at H8) is a
// "bulk" set. Every set keeps numbers only (no id string per cell) and its cells' places on the map (placeChunk; a set
// small enough to look at closely: placeFine), which map/bulkhex.js draws. Ids are made when asked for: cs.id(i) for
// one cell, cs.h for all of them.

import '../whole.js';
import { base, xfetch } from './shards.js';

let VER = '';
let RES_BASE = {}; // res -> data site of the app's own files at that resolution (config hex.res_base), e.g. H8: ../data-in/
let SPARSE = {}; // dataset -> res -> [chunk numbers in file order]
const sparseSpans = new Map(); // `${dataset}/${res}` -> Map(k -> [first cell, end cell] in the file)
const manifests = new Map(); // res -> Promise<manifest>
const indexCache = new Map(); // `${res}/${k}` -> Promise<chunk>
const valueCache = new Map(); // `${res}/${file}/${k}` -> Promise<Uint8Array|Uint16Array>: the codes as stored (decoded per set)
const wholeFile = new Map(); // url -> Promise<ArrayBuffer>  (only when a server ignores Range)
const MAX_INDEX = 3200;   // chunks: the whole country at every resolution
const MAX_VALUES = 6000;
export const BULK = 160000; // cells: above this a set is a bulk set
export const NEAR = 15000;  // cells: below this every group of 7 has corners measured on its own

export function initHexStore(version, chunks = {}, resBase = {}) { VER = version; SPARSE = chunks || {}; RES_BASE = resBase || {}; }

const url = (res, file, shard) => `${base(shard) || RES_BASE[res] || ''}data/hex/h${res}/${file}?v=${VER}`;

export function manifest(res) {
  if (!manifests.has(res)) {
    manifests.set(res, xfetch(url(res, 'manifest.json')).then((r) => r.json()).then((m) => {
      m.byParent = new Map(m.parents.map((p, k) => [p, k]));
      m.levels = res - m.chunk_res;
      m.area = h3.getHexagonAreaAvg(res, 'km2');
      return m;
    }));
  }
  return manifests.get(res);
}

function lru(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

// ---- ranged fetching -------------------------------------------------------------------------
/**
 * Bytes [a, b) of u, or null when the reply is not exactly them (short body, a 206 for another range). Each range has an
 * address of its own (&r=, which the server ignores): a browser reads two ranges of one address one after the other.
 */
async function readRange(u, a, b, init) {
  if (!wholeFile.has(u)) {
    const r = await xfetch(`${u}&r=${a}-${b - 1}`, { ...init, headers: { Range: `bytes=${a}-${b - 1}` } });
    if (r.status === 206) {
      const cr = r.headers.get('Content-Range'); // null when a cross-origin server does not expose it
      const buf = await r.arrayBuffer();
      return buf.byteLength === b - a && (!cr || cr.startsWith(`bytes ${a}-`)) ? buf : null;
    }
    if (!r.ok) throw new Error(`${r.status} ${u}`);
    if (wholeFile.has(u)) r.body?.cancel().catch(() => {}); // another range of this file was answered whole as well
    else wholeFile.set(u, r.arrayBuffer());
  }
  const p = wholeFile.get(u);
  const whole = await p;
  if (whole.byteLength >= b) return whole.slice(a, b);
  if (wholeFile.get(u) === p) wholeFile.delete(u); // not the whole file after all
  return null;
}

// A browser's HTTP cache can answer a range with the wrong bytes (Chrome on Windows: issues.chromium.org/40542704):
// ask once more past the cache, then fail like a network error rather than decode a short buffer.
async function fetchRange(u, a, b) {
  const buf = (await readRange(u, a, b)) || (await readRange(u, a, b, { cache: 'reload' }));
  if (!buf) throw new Error(`short read: ${u} bytes ${a}-${b - 1}`);
  return buf;
}

const denseSpan = (m) => (k) => [m.start[k], m.start[k + 1]];

/** Where each chunk of a sparse file sits: its listed chunks, back to back. */
function sparseSpan(ds, res, m) {
  const key = `${ds}/${res}`;
  if (!sparseSpans.has(key)) {
    const at = new Map();
    let o = 0;
    for (const k of SPARSE[ds]?.[String(res)] || []) { const n = m.start[k + 1] - m.start[k]; at.set(k, [o, o + n]); o += n; }
    sparseSpans.set(key, at);
  }
  const at = sparseSpans.get(key);
  return (k) => at.get(k);
}

const GAP = 12000; // bytes between two wanted chunks that are read along: a second request would take longer

/**
 * Fetch byte ranges for chunks ks of one file (width = bytes per cell; span(k) = the chunk's cells
 * in the file); chunks that are adjacent, or nearly so, in the file share a request.
 */
async function fetchChunks(u, span, ks, width) {
  const sorted = [...ks].sort((x, y) => x - y);
  const runs = [];
  // runs of at most this many cells; far longer ones when the request is for a large share of the country anyway
  const most = ks.length > 400 ? 1000000 : 40000;
  for (const k of sorted) {
    const [a, b] = span(k);
    const last = runs[runs.length - 1];
    if (last && a >= last.b && (a - last.b) * width <= GAP && b - last.a < most) { last.b = b; last.ks.push(k); } else runs.push({ a, b, ks: [k] });
  }
  const out = new Map();
  await Promise.all(runs.map(async ({ a, b, ks: rk }) => {
    const buf = await fetchRange(u, width * a, width * b);
    for (const k of rk) { const [x, y] = span(k); out.set(k, buf.slice(width * (x - a), width * (y - a))); }
  }));
  return out;
}

// ---- index chunks ----------------------------------------------------------------------------
/** The id of the cell `code` under a chunk's parent, as [high, low] 32-bit words (numbers: no BigInt per cell). */
function childWords([ph, pl], res, levels, code) {
  let hi = (ph & ~(0xf << 20)) | (res << 20); // the resolution sits in bits 52-55
  let lo = pl;
  for (let r = res - levels + 1; r <= res; r++) {
    const d = (code >> (3 * (res - r))) & 7;
    const at = (15 - r) * 3; // the digit's first bit
    if (at >= 32) hi = (hi & ~(7 << (at - 32))) | (d << (at - 32));
    else {
      lo = (lo & ~(7 << at)) | (d << at);
      if (at > 29) hi = (hi & ~(7 >> (32 - at))) | (d >> (32 - at)); // the digit that straddles the two words
    }
  }
  return [hi >>> 0, lo >>> 0];
}
const idText = ([hi, lo]) => hi.toString(16) + lo.toString(16).padStart(8, '0');

function decodeIndex(buf, m, res, k, at = 0) {
  const n = m.start[k + 1] - m.start[k];
  const c = {
    k, n, res, levels: m.levels,
    codes: new Uint16Array(buf, at, n),
    s: new Int16Array(buf, at + 2 * n, n), a: new Int16Array(buf, at + 4 * n, n),
    p: new Int16Array(buf, at + 6 * n, n), d: new Int16Array(buf, at + 8 * n, n),
    words: [parseInt(m.parents[k].slice(0, -8), 16), parseInt(m.parents[k].slice(-8), 16)],
    id: (i) => idText(childWords(c.words, res, m.levels, c.codes[i])),
  };
  let h = null;
  Object.defineProperty(c, 'h', { get: () => h || (h = Array.from({ length: n }, (_, i) => c.id(i))) }); // all ids, once needed
  return c;
}

/**
 * The whole index of a resolution in one small compressed file (index.gz.bin: the country's H8 cells are 44 MB plain,
 * 1.4 MB compressed), or null: not published (manifest gz), or a browser that cannot unpack it.
 */
async function wholeIndex(res, m) {
  if (!m.gz || typeof DecompressionStream === 'undefined') return null;
  try {
    const r = await xfetch(url(res, 'index.gz.bin'));
    if (!r.ok) return null;
    const buf = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    return buf.byteLength === 10 * m.n ? buf : null;
  } catch { return null; }
}

async function indexChunks(res, ks) {
  const m = await manifest(res);
  const missing = ks.filter((k) => !indexCache.has(`${res}/${k}`));
  if (missing.length) {
    const span = denseSpan(m);
    const cells = missing.reduce((t, k) => t + m.start[k + 1] - m.start[k], 0);
    const p = (cells > BULK && cells > m.n / 10 ? wholeIndex(res, m) : Promise.resolve(null))
      .then((whole) => whole || fetchChunks(url(res, 'index.bin'), span, missing, 10));
    for (const k of missing) indexCache.set(`${res}/${k}`, p.then((b) => (b instanceof ArrayBuffer ? decodeIndex(b, m, res, k, 10 * m.start[k]) : decodeIndex(b.get(k), m, res, k))));
    p.catch(() => missing.forEach((k) => indexCache.delete(`${res}/${k}`)));
  }
  const out = await Promise.all(ks.map((k) => indexCache.get(`${res}/${k}`)));
  lru(indexCache, MAX_INDEX);
  return out;
}

/**
 * Which cells of a chunk have their centre inside clip [w, s, e, n]: 1 or 0 per cell, or null for all of them. The
 * centres of the groups of 7 cells settle most (a group's other cells lie one cell from its centre); only a group near
 * an edge of the box is gone through cell by cell.
 */
function within(c, [w, s, e, n]) {
  const centre = (code) => {
    const [la, ln] = h3.cellToLatLng(lowHigh(childWords(c.words, c.res, c.levels, code)));
    return [Math.fround(la), Math.fround(ln)];
  };
  const reach = (h3.getHexagonEdgeLengthAvg(c.res, 'km') * 2.6) / 110; // degrees: half as far again as a neighbour's centre
  const mid = c.mid || (c.mid = new Map()); // group -> its centre
  const out = new Uint8Array(c.n);
  let all = true; let g = -1; let side = 0;
  for (let i = 0; i < c.n; i++) {
    const code = c.codes[i];
    if (code >> 3 !== g) {
      g = code >> 3;
      let p = mid.get(g);
      if (!p) { p = centre(g << 3); mid.set(g, p); }
      const [la, ln] = p;
      const r = reach / Math.cos((la * Math.PI) / 180);
      side = ln < w - r || ln > e + r || la < s - reach || la > n + reach ? 0 : ln > w + r && ln < e - r && la > s + reach && la < n - reach ? 1 : 2;
    }
    let on = side;
    if (on === 2) { const [la, ln] = centre(code); on = ln < w || ln > e || la < s || la > n ? 0 : 1; }
    out[i] = on;
    if (!on) all = false;
  }
  return all ? null : out;
}

// ---- public API ------------------------------------------------------------------------------
/** Chunk numbers whose cells may fall inside bbox [w, s, e, n]. */
export async function chunksFor(res, [w, s, e, n]) {
  const m = await manifest(res);
  const cres = m.chunk_res;
  const cand = new Set(h3.polygonToCells([[s, w], [s, e], [n, e], [n, w], [s, w]], cres));
  cand.add(h3.latLngToCell((s + n) / 2, (w + e) / 2, cres));
  const ring = new Set();
  for (const c of cand) for (const x of h3.gridDisk(c, 1)) ring.add(x);
  const ks = [];
  for (const c of ring) { const k = m.byParent.get(c); if (k !== undefined) ks.push(k); }
  return ks;
}

// Places on the map: Web Mercator (0..1), measured from a fixed point in the middle of India so 32-bit floats are
// exact to centimetres.
const mercX = (lng) => (lng + 180) / 360;
const mercY = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
export const ORIGIN = [mercX(80), mercY(22)];
const lowHigh = ([hi, lo]) => [lo, hi]; // h3-js takes [low, high]
const place = (words) => { const [la, ln] = h3.cellToLatLng(lowHigh(words)); return [mercX(ln) - ORIGIN[0], mercY(la) - ORIGIN[1]]; };

/** Corners of a cell around (x, y): 6 (x, y) pairs, or null for a cell that does not have six. */
function corners(words, [x, y]) {
  const b = h3.cellToBoundary(lowHigh(words));
  if (b.length !== 6) return null;
  return Float32Array.from(b.flatMap(([la, ln]) => [mercX(ln) - ORIGIN[0] - x, mercY(la) - ORIGIN[1] - y]));
}

/**
 * Where a chunk's cells sit: c.xy (centre per cell) and c.shape (the corners of its hexagons, one shape per chunk,
 * at the cells' own size and for groups of 7 and 49 cells). A cell's centre is that of the cell two levels up plus
 * its step from there, measured once in the middle of the chunk: the hexagons of a chunk (about 50 km) are the same
 * to within 3% of their size. Where they are not (a chunk across an edge between two faces of H3's grid, where the
 * pattern folds), every centre is computed.
 */
function placeChunk(c) {
  if (c.xy) return c;
  const at = (code) => place(childWords(c.words, c.res, c.levels, code));
  const mid = at(0);
  const step = Array.from({ length: 64 }, (_, j) => ((j & 7) === 7 || j >> 3 === 7 ? null : at(j).map((v, k) => v - mid[k])));
  const up = new Map(); // the cells two levels up: their centre is also the centre of their middle cell
  const near = (code) => {
    const g = code >> 6;
    let m = up.get(g);
    if (!m) { m = at(g << 6); up.set(g, m); }
    const o = step[code & 63];
    return [m[0] + o[0], m[1] + o[1]];
  };
  const size = Math.hypot(...step[1]); // centre to centre
  // a chunk's outer cells reach a little beyond it, so a fold next to the chunk counts too
  const exact = c.fold ?? across(c.words);
  const xy = new Float32Array(2 * c.n);
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < c.n; i++) {
    const [x, y] = (exact ? at : near)(c.codes[i]);
    xy[2 * i] = x; xy[2 * i + 1] = y;
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  const words = childWords(c.words, c.res, c.levels, 0);
  const shapeAt = (up1) => corners(childWords(c.words, c.res - up1, c.levels - up1, 0), mid);
  let cell = corners(words, mid);
  for (let j = 1; !cell && j < 7; j++) { const w = childWords(c.words, c.res, c.levels, j); cell = corners(w, place(w)); }
  c.shape = [cell, shapeAt(1) || cell.map((v) => v * Math.sqrt(7)), shapeAt(2) || cell.map((v) => v * 7)];
  c.size = size;
  c.fold = exact;
  c.box = box;
  c.xy = xy;
  return c;
}

const across = (words) => new Set(h3.gridDisk(lowHigh(words), 1).flatMap((x) => h3.getIcosahedronFaces(x))).size > 1;

/**
 * A chunk's places for a set small enough to look at closely: {xy: centre per cell, shapes: 12 numbers (6 corners) per
 * shape, of: the shape of each cell, box}. Each group of 7 cells is measured on its own; its corners are its own (near)
 * or those of its group of 49. A neighbour's centre lies across the edge between the two cells: it is the sum of that
 * edge's two corners. Where a group of 49 lies at a fold (see placeChunk) every cell is measured.
 */
function placeFine(c, near) {
  const kind = near ? 'near' : 'far';
  if (c[kind]) return c[kind];
  const words = (code) => childWords(c.words, c.res, c.levels, code);
  const { n, codes } = c;
  const xy = new Float32Array(2 * n);
  const of = new Uint16Array(n);
  const shapes = [];
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  c.fold ??= across(c.words);
  const mid = place(words(0));
  const steps = [1, 2, 3, 4, 5, 6].map((d) => { const p = place(words(d)); return [p[0] - mid[0], p[1] - mid[1]]; });
  c.size ??= Math.hypot(...steps[0]);
  let usual = corners(words(0), mid);
  for (let d = 1; !usual && d < 7; d++) { const w = words(d); usual = corners(w, place(w)); }
  // the edge (its first corner) that each of the six neighbours in a group lies across; H3 starts a cell's corners at
  // another one on each face of its grid, so in a chunk across a fold this is worked out for every shape
  const edgesOf = (v) => steps.map(([x, y]) => {
    let best = 0; let least = Infinity;
    for (let k = 0; k < 6; k++) {
      const j = (k + 1) % 6;
      const off = Math.hypot(v[2 * k] + v[2 * j] - x, v[2 * k + 1] + v[2 * j + 1] - y);
      if (off < least) { least = off; best = k; }
    }
    return best;
  });
  let edge = edgesOf(usual);
  let g = -1; let gs = -1; let at = mid; let s = usual; let g49 = -1; let fold = false;
  for (let i = 0; i < n; i++) {
    const code = codes[i];
    let x; let y;
    if (c.fold && code >> 6 !== g49) { g49 = code >> 6; g = gs = -1; fold = across(childWords(c.words, c.res - 2, c.levels - 2, g49)); }
    if (fold) {
      const w = words(code);
      [x, y] = place(w);
      shapes.push(corners(w, [x, y]) || usual);
    } else {
      if (code >> 3 !== g) {
        g = code >> 3;
        const w = words(g << 3);
        at = place(w);
        const up = near ? g : g >> 3;
        if (up !== gs) {
          gs = up;
          const u = near ? w : words(up << 6);
          s = corners(u, near ? at : place(u)) || usual;
          shapes.push(s);
          if (c.fold) edge = edgesOf(s);
        }
      }
      const d = code & 7;
      x = at[0]; y = at[1];
      if (d) { const k = edge[d - 1]; const j = (k + 1) % 6; x += s[2 * k] + s[2 * j]; y += s[2 * k + 1] + s[2 * j + 1]; }
    }
    of[i] = shapes.length - 1;
    xy[2 * i] = x; xy[2 * i + 1] = y;
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  const all = new Float32Array(12 * shapes.length);
  shapes.forEach((v, j) => all.set(v, 12 * j));
  return (c[kind] = { xy, of, shapes: all, box });
}

/** A part of a set across a fold: its cells in runs of one group of 7, each with its own corners (up close, one shape per chunk shows gaps there). */
export function foldRuns({ c, idx, at, n }) {
  const runs = [];
  let g = -1;
  for (let j = 0; j < n; j++) {
    const code = c.codes[idx ? idx[j] : j];
    if (code >> 3 === g) { runs[runs.length - 1].n++; continue; }
    g = code >> 3;
    const w = childWords(c.words, c.res, c.levels, g << 3);
    runs.push({ at: at + j, n: 1, shape: corners(w, place(w)) || c.shape[0] });
  }
  return runs;
}

/** Let the page draw between slices of a long loop. */
const breathe = () => new Promise((r) => { setTimeout(r, 0); });
async function placeAll(cs) {
  const near = cs.n < NEAR;
  let t = performance.now();
  for (const { c } of cs.parts) {
    if (cs.bulk) placeChunk(c); else placeFine(c, near);
    if (performance.now() - t > 40) { await breathe(); t = performance.now(); }
  }
}

/**
 * A CellSet: cells of `res` within bbox (or a list of them: several places), optionally only those of one unit
 * (filter = {field: 's'|'a'|'p'|'d', id}) or of several (ids), and/or only those whose centre is inside clip bbox. Each
 * cell is in it once. places: false for a set that is counted, not drawn.
 * A bulk set (more than BULK cells) is not clipped: the map draws only what is in view. `reuse`: the set on the
 * map; it is returned as it is when it already holds exactly these cells.
 */
export async function cellSet(res, bbox, { filter = null, clip = null, reuse = null, places = true } = {}) {
  const found = Array.isArray(bbox[0]) ? [...new Set((await Promise.all(bbox.map((b) => chunksFor(res, b)))).flat())] : await chunksFor(res, bbox);
  const ks = found.sort((x, y) => x - y);
  const m = await manifest(res);
  const key = `${res}|${filter ? `${filter.field}${filter.ids ? filter.ids.join('.') : filter.id}` : ''}|${ks.join()}`;
  if (reuse?.bulk && reuse.key === key) return reuse;
  const chunks = await indexChunks(res, ks);
  if (clip && chunks.reduce((t, c) => t + c.n, 0) > BULK) clip = null;
  const parts = [];
  let n = 0;
  const several = filter?.ids ? new Uint8Array(Math.max(...filter.ids) + 1) : null; // 1 for the ids of the places (a cell of none has -1)
  if (several) for (const id of filter.ids) several[id] = 1;
  for (const c of chunks) {
    const f = filter ? c[filter.field] : null;
    const inside = clip ? within(c, clip) : null;
    let idx = null; // null: the whole chunk
    if (f || inside) {
      idx = [];
      for (let i = 0; i < c.n; i++) {
        if (f && (several ? !several[f[i]] : f[i] !== filter.id)) continue;
        if (inside && !inside[i]) continue;
        idx.push(i);
      }
      if (!idx.length) continue;
      idx = idx.length === c.n ? null : Uint16Array.from(idx);
    }
    const len = idx ? idx.length : c.n;
    parts.push({ c, idx, at: n, n: len }); // the part's cells are [at, at + n) of the set
    n += len;
  }
  const cs = { res, n, key, bulk: n > BULK, s: new Int16Array(n), a: new Int16Array(n), p: new Int16Array(n), d: new Int16Array(n), parts, area: m.area };
  for (const { c, idx, at } of parts) {
    for (const f of ['s', 'a', 'p', 'd']) {
      if (!idx) cs[f].set(c[f], at);
      else for (let j = 0; j < idx.length; j++) cs[f][at + j] = c[f][idx[j]];
    }
  }
  const partOf = (i) => { let a = 0; let b = parts.length - 1; while (a < b) { const x = (a + b + 1) >> 1; if (parts[x].at <= i) a = x; else b = x - 1; } return parts[a]; };
  let h = null;
  const ids = () => { const out = new Array(n); for (const { c, idx, at } of parts) for (let j = 0; j < (idx ? idx.length : c.n); j++) out[at + j] = c.id(idx ? idx[j] : j); return out; };
  Object.defineProperty(cs, 'h', { get: () => h || (h = ids()) });
  cs.id = (i) => { if (h) return h[i]; const q = partOf(i); return q.c.id(q.idx ? q.idx[i - q.at] : i - q.at); };
  /** The set's cell with this id, or -1. */
  cs.find = (id) => {
    const q = parts.find((x) => x.c.k === m.byParent.get(h3.cellToParent(id, m.chunk_res)));
    const i = q ? codeAt(q.c, id) : -1;
    if (i < 0) return -1;
    const j = q.idx ? q.idx.indexOf(i) : i;
    return j < 0 ? -1 : q.at + j;
  };
  if (places) await placeAll(cs);
  /** Where part q's cells sit: {xy, of, shapes, box} (of: the shape of each cell; none: the whole chunk has one). */
  cs.placed = (q) => (cs.bulk ? { xy: q.c.xy, of: null, shapes: q.c.shape[0], box: q.c.box } : q.c[n < NEAR ? 'near' : 'far']);
  return cs;
}

/** Position of a cell id within its chunk (cells are in the order of their codes), or -1. */
function codeAt(c, id) {
  let a = 0; let b = c.n - 1;
  while (a <= b) {
    const x = (a + b) >> 1;
    const y = c.id(x); // ids of one chunk have the same length, so their text sorts as their codes do
    if (y === id) return x;
    if (y < id) a = x + 1; else b = x - 1;
  }
  return -1;
}

// The value of every possible code of a series (256, or 65,536 for two-byte codes): a set is then decoded by looking
// codes up, one step per cell. Kept per decoding rule, the few in use.
const tables = new Map();
function valueTable(q) {
  const key = `${q.dtype}|${q.t}|${q.scale}|${q.offset}|${q.na}`;
  let out = tables.get(key);
  if (out) return out;
  const n = q.dtype === 'u8' ? 256 : 65536;
  out = new Float32Array(n);
  if (q.t === 'cat') for (let x = 0; x < n; x++) out[x] = x === 255 ? NaN : x; // category codes
  else if (q.dtype === 'u8') for (let x = 0; x < n; x++) out[x] = x === 255 ? NaN : x * q.scale;
  else if (q.t === 'sqrt') for (let x = 0; x < n; x++) { const y = x * q.scale; out[x] = x === 65535 ? NaN : y * y; }
  else for (let x = 0; x < n; x++) out[x] = x === 65535 ? NaN : q.offset + x * q.scale;
  if (q.na != null) out[q.na] = NaN; // NA cells (no data, drawn grey): no value, flagged in out.na
  tables.set(key, out);
  lru(tables, 24);
  return out;
}

// ---- cell lists (q.store 'cells'): u32 ptr[chunks + 1] | u16 cell[m] (place in its chunk) | u16 val[m]; not listed = 0
const listCache = new Map(); // url -> Promise<{ptr, cell, val}>
async function cellList(u, m) {
  if (!listCache.has(u)) {
    const p = xfetch(u).then((r) => { if (!r.ok) throw new Error(`${r.status} ${u}`); return r.arrayBuffer(); }).then((buf) => {
      const k = m.parents.length + 1;
      const ptr = new Uint32Array(buf, 0, k);
      if (buf.byteLength !== 4 * k + 4 * ptr[k - 1]) throw new Error(`short read: ${u}`);
      return { ptr, cell: new Uint16Array(buf, 4 * k, ptr[k - 1]), val: new Uint16Array(buf, 4 * k + 2 * ptr[k - 1], ptr[k - 1]) };
    });
    listCache.set(u, p);
    p.catch(() => listCache.delete(u));
  }
  const l = await listCache.get(u);
  lru(listCache, 60);
  return l;
}
function listValues(cs, { ptr, cell, val }, q) {
  const out = new Float32Array(cs.n);
  const dec = (x) => (x === 65535 ? NaN : q.t === 'sqrt' ? (x * q.scale) ** 2 : q.offset + x * q.scale);
  for (const { c, idx, at } of cs.parts) {
    for (let j = ptr[c.k], i = 0; j < ptr[c.k + 1]; j++) {
      if (!idx) { out[at + cell[j]] = dec(val[j]); continue; }
      while (i < idx.length && idx[i] < cell[j]) i++; // both are in ascending order
      if (i < idx.length && idx[i] === cell[j]) out[at + i] = dec(val[j]);
    }
  }
  out.na = null;
  return out;
}

/** The stored codes of one series-year for the parts of a set: one array per part, null where the file has no such chunk. */
async function codes(cs, series, year) {
  const q = series.q[String(cs.res)];
  const file = `v/${year == null ? series.id : `${series.id}_${year}`}.bin`;
  const m = await manifest(cs.res);
  const span = series.sparse ? sparseSpan(series.sparse, cs.res, m) : denseSpan(m);
  const missing = [];
  for (const { c } of cs.parts) if (span(c.k) && !valueCache.has(`${cs.res}/${file}/${c.k}`)) missing.push(c.k); // a sparse file lacks most chunks
  if (missing.length) {
    const p = fetchChunks(url(cs.res, file, series.shard), span, missing, q.dtype === 'u8' ? 1 : 2);
    for (const k of missing) valueCache.set(`${cs.res}/${file}/${k}`, p.then((b) => (q.dtype === 'u8' ? new Uint8Array(b.get(k)) : new Uint16Array(b.get(k)))));
    p.catch(() => missing.forEach((k) => valueCache.delete(`${cs.res}/${file}/${k}`)));
  }
  const out = await Promise.all(cs.parts.map(({ c }) => (span(c.k) ? valueCache.get(`${cs.res}/${file}/${c.k}`) : null)));
  lru(valueCache, MAX_VALUES);
  return out;
}

// The decoded values of the sets in use (going back to a variable or a year already seen costs nothing), newest last,
// at most KEEP bytes of them; they go with their set.
// a phone or tablet that does not tell its memory counts as a small one
const KEEP = (navigator.deviceMemory || (globalThis.matchMedia?.('(pointer: coarse)').matches ? 4 : 8)) <= 4 ? 24e6 : 72e6;
const kept = new Map(); // `${set}|${series}|${year}` -> {cs, p: Promise<Float32Array|null>, bytes}
const setIds = new WeakMap();
let setId = 0;
function keep(cs, series, year, make) {
  if (!setIds.has(cs)) setIds.set(cs, ++setId);
  const key = `${setIds.get(cs)}|${series.id}|${year}`;
  const old = kept.get(key);
  if (old) { kept.delete(key); kept.set(key, old); return old.p; }
  const x = { p: make(), bytes: 4 * cs.n };
  kept.set(key, x);
  x.p.then((v) => { if (!v || v.partial) kept.delete(key); }, () => kept.delete(key)); // partial: a file failed, so ask again next time
  let sum = 0;
  for (const y of kept.values()) sum += y.bytes;
  for (const [k, y] of kept) { if (sum <= KEEP || y === x) break; kept.delete(k); sum -= y.bytes; }
  return x.p;
}

/** Float32Array of one series-year for every cell of a CellSet (NaN = missing). Shared between callers: read only. */
export function values(cs, series, year) {
  const q = series.q[String(cs.res)];
  if (!q) return Promise.resolve(null);
  return (cs.n < 100 ? (a, b, y, make) => make() : keep)(cs, series, year ?? null, async () => { // (a hexagon's card reads one cell)
    if (q.store === 'cells') return listValues(cs, await cellList(url(cs.res, `v/${year == null ? series.id : `${series.id}_${year}`}.bin`, series.shard), await manifest(cs.res)), q);
    const arrs = await codes(cs, series, year);
    const table = valueTable(q);
    const out = new Float32Array(cs.n);
    let na = null; // NA cells of the CellSet (series with an NA code), else null
    cs.parts.forEach(({ idx, at, n }, j) => {
      const a = arrs[j];
      if (!a) { out.fill(NaN, at, at + n); return; }
      for (let i = 0; i < n; i++) {
        const x = a[idx ? idx[i] : i];
        out[at + i] = table[x];
        if (x === q.na) (na ||= new Uint8Array(cs.n))[at + i] = 1;
      }
    });
    out.na = na;
    return out;
  });
}

/**
 * Several series read into one array, each cell from the series of its own state (all-India layers, data/nation.js):
 * list = [{series, sid: state id, map: category code -> joined code, or null}]; joined: the all-India series. A file that
 * does not load leaves its state without values. Only the chunks a series has are gone through. fill(out): colours cells no
 * series has (data/seatfill.js), before the values are kept.
 */
export const joinedValues = (cs, list, joined, year, fill = null) => keep(cs, joined, year, async () => {
  const out = await joinSets(cs, list, year);
  if (fill) await fill(out);
  return out;
});
async function joinSets(cs, list, year) {
  const got = await Promise.all(list.map(({ series }) => codes(cs, series, year).catch(() => null)));
  const out = new Float32Array(cs.n).fill(NaN);
  let na = null;
  list.forEach(({ series, sid, map }, j) => {
    if (!got[j]) { out.partial = true; return; }
    const q = series.q[String(cs.res)];
    let table = valueTable(q);
    if (map) table = table.map((x) => (Number.isFinite(x) && map[x] >= 0 ? map[x] : NaN));
    cs.parts.forEach(({ idx, at, n }, k) => {
      const a = got[j][k];
      if (!a) return;
      for (let i = 0; i < n; i++) {
        if (cs.s[at + i] !== sid) continue;
        const x = a[idx ? idx[i] : i];
        out[at + i] = table[x];
        if (x === q.na) (na ||= new Uint8Array(cs.n))[at + i] = 1;
      }
    });
  });
  out.na = na;
  return out;
}

/** Fetch what one series-year needs for a set, without decoding it: a later change to it then finds it here. */
export async function warmValues(cs, series, year) {
  const q = series.q?.[String(cs.res)];
  if (!q) return;
  if (q.store === 'cells') await cellList(url(cs.res, `v/${year == null ? series.id : `${series.id}_${year}`}.bin`, series.shard), await manifest(cs.res));
  else await codes(cs, series, year);
}

/** The single cell `h3id` (for deep links / search), or null. */
export async function findCell(h3id) {
  const res = h3.getResolution(h3id);
  const m = await manifest(res).catch(() => null);
  if (!m) return null;
  const k = m.byParent.get(h3.cellToParent(h3id, m.chunk_res));
  if (k === undefined) return null;
  const [c] = await indexChunks(res, [k]);
  const i = codeAt(c, h3id);
  if (i < 0) return null;
  return { res, h: h3id, s: c.s[i], a: c.a[i], p: c.p[i], d: c.d[i], chunk: c, i };
}
