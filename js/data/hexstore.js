/* global h3 */
// Hexagon data: index chunks and variable slices, fetched with HTTP Range requests.
// File layout is documented in pipeline/hexes.py. One chunk = every cell under one H3 parent
// cell (chunk_res = res - chunk_levels); chunk k spans cells [start[k], start[k+1]).
// A sparse series (one or two states) stores only the chunks listed in config.json chunks[dataset][res],
// back to back; any other chunk is missing for it and is never fetched.
// A count series stored as a cell list (q.store 'cells') holds only its non-zero cells: one small file, read whole.
//
// Any number of cells can be loaded: a set above BULK cells (a large state, or the whole country, at H8) is a
// "bulk" set. It keeps numbers only (no id string per cell) and its cells' places on the map (placeChunk), which
// map/bulkhex.js draws. Ids are made when asked for: cs.id(i) for one cell, cs.h for all of them.

import { base, xfetch } from './shards.js';

let VER = '';
let RES_BASE = {}; // res -> data site of the app's own files at that resolution (config hex.res_base), e.g. H8: ../data-in/
let SPARSE = {}; // dataset -> res -> [chunk numbers in file order]
const sparseSpans = new Map(); // `${dataset}/${res}` -> Map(k -> [first cell, end cell] in the file)
const manifests = new Map(); // res -> Promise<manifest>
const indexCache = new Map(); // `${res}/${k}` -> Promise<chunk>
const valueCache = new Map(); // `${res}/${file}/${k}` -> Promise<Float32Array>
const wholeFile = new Map(); // url -> Promise<ArrayBuffer>  (only when a server ignores Range)
const MAX_INDEX = 3200;   // chunks: the whole country at every resolution
const MAX_VALUES = 6000;
export const BULK = 160000; // cells: above this a set is drawn by map/bulkhex.js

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
/** Bytes [a, b) of u, or null when the reply is not exactly them (short body, a 206 for another range). */
async function readRange(u, a, b, init) {
  if (!wholeFile.has(u)) {
    const r = await xfetch(u, { ...init, headers: { Range: `bytes=${a}-${b - 1}` } });
    if (r.status === 206) {
      const cr = r.headers.get('Content-Range'); // null when a cross-origin server does not expose it
      const buf = await r.arrayBuffer();
      return buf.byteLength === b - a && (!cr || cr.startsWith(`bytes ${a}-`)) ? buf : null;
    }
    if (!r.ok) throw new Error(`${r.status} ${u}`);
    wholeFile.set(u, r.arrayBuffer());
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

/**
 * Fetch byte ranges for chunks ks of one file (width = bytes per cell; span(k) = the chunk's cells
 * in the file); chunks that are adjacent in the file share a request.
 */
async function fetchChunks(u, span, ks, width) {
  const sorted = [...ks].sort((x, y) => x - y);
  const runs = [];
  // runs of at most this many cells; far longer ones when the request is for a large share of the country anyway
  const most = ks.length > 400 ? 1000000 : 40000;
  for (const k of sorted) {
    const [a, b] = span(k);
    const last = runs[runs.length - 1];
    if (last && a === last.b && b - last.a < most) { last.b = b; last.ks.push(k); } else runs.push({ a, b, ks: [k] });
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

function centres(c) {
  if (!c.lat) {
    c.lat = new Float32Array(c.n);
    c.lng = new Float32Array(c.n);
    for (let i = 0; i < c.n; i++) {
      const [la, ln] = h3.cellToLatLng(lowHigh(childWords(c.words, c.res, c.levels, c.codes[i])));
      c.lat[i] = la; c.lng[i] = ln;
    }
  }
  return c;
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
  const exact = new Set(h3.gridDisk(lowHigh(c.words), 1).flatMap((x) => h3.getIcosahedronFaces(x))).size > 1;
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
async function placeAll(parts) {
  let t = performance.now();
  for (const { c } of parts) {
    placeChunk(c);
    if (performance.now() - t > 40) { await breathe(); t = performance.now(); }
  }
}

/**
 * A CellSet: cells of `res` within bbox, optionally only those of one unit
 * (filter = {field: 's'|'a'|'p'|'d', id}) and/or only those whose centre is inside clip bbox.
 * A bulk set (more than BULK cells) is not clipped: the map draws only what is in view. `reuse`: the set on the
 * map; it is returned as it is when it already holds exactly these cells.
 */
export async function cellSet(res, bbox, { filter = null, clip = null, reuse = null } = {}) {
  const ks = (await chunksFor(res, bbox)).sort((x, y) => x - y);
  const m = await manifest(res);
  const key = `${res}|${filter ? `${filter.field}${filter.id}` : ''}|${ks.join()}`;
  if (reuse?.bulk && reuse.key === key) return reuse;
  const chunks = await indexChunks(res, ks);
  if (clip && chunks.reduce((t, c) => t + c.n, 0) > BULK) clip = null;
  const parts = [];
  let n = 0;
  for (const c of chunks) {
    if (clip) centres(c);
    const f = filter ? c[filter.field] : null;
    let idx = null; // null: the whole chunk
    if (f || clip) {
      idx = [];
      for (let i = 0; i < c.n; i++) {
        if (f && f[i] !== filter.id) continue;
        if (clip && (c.lng[i] < clip[0] || c.lng[i] > clip[2] || c.lat[i] < clip[1] || c.lat[i] > clip[3])) continue;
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
  if (cs.bulk) await placeAll(parts);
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

function decodeValues(buf, q) {
  const out = new Float32Array(q.dtype === 'u8' ? buf.byteLength : buf.byteLength / 2);
  const a = q.dtype === 'u8' ? new Uint8Array(buf) : new Uint16Array(buf);
  if (q.t === 'cat') { // category codes
    for (let i = 0; i < a.length; i++) out[i] = a[i] === 255 ? NaN : a[i];
  } else if (q.dtype === 'u8') {
    for (let i = 0; i < a.length; i++) out[i] = a[i] === 255 ? NaN : a[i] * q.scale;
  } else if (q.t === 'sqrt') for (let i = 0; i < a.length; i++) { const x = a[i] * q.scale; out[i] = a[i] === 65535 ? NaN : x * x; }
  else for (let i = 0; i < a.length; i++) out[i] = a[i] === 65535 ? NaN : q.offset + a[i] * q.scale;
  if (q.na != null) { // NA cells (no data, drawn grey): no value, flagged in out.na
    let na = null;
    for (let i = 0; i < a.length; i++) if (a[i] === q.na) { out[i] = NaN; (na ||= new Uint8Array(a.length))[i] = 1; }
    out.na = na;
  }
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

/** Float32Array of one series-year for every cell of a CellSet (NaN = missing). */
export async function values(cs, series, year) {
  const q = series.q[String(cs.res)];
  if (!q) return null;
  const file = `v/${year == null ? series.id : `${series.id}_${year}`}.bin`;
  const m = await manifest(cs.res);
  if (q.store === 'cells') return listValues(cs, await cellList(url(cs.res, file, series.shard), m), q);
  const width = q.dtype === 'u8' ? 1 : 2;
  const span = series.sparse ? sparseSpan(series.sparse, cs.res, m) : denseSpan(m);
  const ks = cs.parts.map((p) => p.c.k);
  const have = ks.filter((k) => span(k)); // a sparse file lacks most chunks: those are all missing
  const missing = have.filter((k) => !valueCache.has(`${cs.res}/${file}/${k}`));
  if (missing.length) {
    const p = fetchChunks(url(cs.res, file, series.shard), span, missing, width);
    for (const k of missing) valueCache.set(`${cs.res}/${file}/${k}`, p.then((b) => decodeValues(b.get(k), q)));
    p.catch(() => missing.forEach((k) => valueCache.delete(`${cs.res}/${file}/${k}`)));
  }
  const arrs = await Promise.all(cs.parts.map(({ c }) => (span(c.k) ? valueCache.get(`${cs.res}/${file}/${c.k}`) : new Float32Array(c.n).fill(NaN))));
  lru(valueCache, MAX_VALUES);
  const out = new Float32Array(cs.n);
  let na = null; // NA cells of the CellSet (series with an NA code), else null
  cs.parts.forEach(({ idx, at }, j) => {
    const a = arrs[j];
    if (a.na) na ||= new Uint8Array(cs.n);
    if (!idx) { out.set(a, at); if (a.na) na.set(a.na, at); return; }
    for (let i = 0; i < idx.length; i++) { out[at + i] = a[idx[i]]; if (a.na) na[at + i] = a.na[idx[i]]; }
  });
  out.na = na;
  return out;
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
