/* global h3 */
// Hexagon data: index chunks and variable slices, fetched with HTTP Range requests.
// File layout is documented in pipeline/hexes.py. One chunk = every cell under one H3 parent
// cell (chunk_res = res - chunk_levels); chunk k spans cells [start[k], start[k+1]).
// A sparse series (one or two states) stores only the chunks listed in config.json chunks[dataset][res],
// back to back; any other chunk is missing for it and is never fetched.

import { base, xfetch } from './shards.js';

let VER = '';
let RES_BASE = {}; // res -> data site of the app's own files at that resolution (config hex.res_base), e.g. H8: ../data-in/
let SPARSE = {}; // dataset -> res -> [chunk numbers in file order]
const sparseSpans = new Map(); // `${dataset}/${res}` -> Map(k -> [first cell, end cell] in the file)
const manifests = new Map(); // res -> Promise<manifest>
const indexCache = new Map(); // `${res}/${k}` -> Promise<chunk>
const valueCache = new Map(); // `${res}/${file}/${k}` -> Promise<Float32Array>
const wholeFile = new Map(); // url -> Promise<ArrayBuffer>  (only when a server ignores Range)
const MAX_INDEX = 2500;
const MAX_VALUES = 6000;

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
  for (const k of sorted) {
    const [a, b] = span(k);
    const last = runs[runs.length - 1];
    if (last && a === last.b && b - last.a < 40000) { last.b = b; last.ks.push(k); } else runs.push({ a, b, ks: [k] });
  }
  const out = new Map();
  await Promise.all(runs.map(async ({ a, b, ks: rk }) => {
    const buf = await fetchRange(u, width * a, width * b);
    for (const k of rk) { const [x, y] = span(k); out.set(k, buf.slice(width * (x - a), width * (y - a))); }
  }));
  return out;
}

// ---- index chunks ----------------------------------------------------------------------------
function childId(parentBig, res, levels, code) {
  let x = (parentBig & ~(0xfn << 52n)) | (BigInt(res) << 52n);
  for (let r = res - levels + 1; r <= res; r++) {
    const d = BigInt((code >> (3 * (res - r))) & 7);
    const shift = BigInt((15 - r) * 3);
    x = (x & ~(7n << shift)) | (d << shift);
  }
  return x.toString(16);
}

function decodeIndex(buf, m, res, k) {
  const n = m.start[k + 1] - m.start[k];
  const c = {
    k, n, res,
    codes: new Uint16Array(buf, 0, n),
    s: new Int16Array(buf, 2 * n, n), a: new Int16Array(buf, 4 * n, n),
    p: new Int16Array(buf, 6 * n, n), d: new Int16Array(buf, 8 * n, n),
  };
  const pBig = BigInt(`0x${m.parents[k]}`);
  c.h = Array.from(c.codes, (code) => childId(pBig, res, m.levels, code));
  return c;
}

async function indexChunks(res, ks) {
  const m = await manifest(res);
  const missing = ks.filter((k) => !indexCache.has(`${res}/${k}`));
  if (missing.length) {
    const p = fetchChunks(url(res, 'index.bin'), denseSpan(m), missing, 10);
    for (const k of missing) indexCache.set(`${res}/${k}`, p.then((bufs) => decodeIndex(bufs.get(k), m, res, k)));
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
      const [la, ln] = h3.cellToLatLng(c.h[i]);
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

/**
 * A CellSet: cells of `res` within bbox, optionally only those of one unit
 * (filter = {field: 's'|'a'|'p'|'d', id}) and/or only those whose centre is inside clip bbox.
 */
export async function cellSet(res, bbox, { filter = null, clip = null } = {}) {
  const ks = await chunksFor(res, bbox);
  const chunks = await indexChunks(res, ks);
  const parts = [];
  let n = 0;
  for (const c of chunks) {
    if (clip) centres(c);
    const idx = [];
    const f = filter ? c[filter.field] : null;
    for (let i = 0; i < c.n; i++) {
      if (f && f[i] !== filter.id) continue;
      if (clip && (c.lng[i] < clip[0] || c.lng[i] > clip[2] || c.lat[i] < clip[1] || c.lat[i] > clip[3])) continue;
      idx.push(i);
    }
    if (idx.length) { parts.push({ c, idx }); n += idx.length; }
  }
  const cs = { res, n, h: new Array(n), s: new Int16Array(n), a: new Int16Array(n), p: new Int16Array(n), d: new Int16Array(n), parts, area: (await manifest(res)).area };
  let o = 0;
  for (const { c, idx } of parts) {
    for (const i of idx) {
      cs.h[o] = c.h[i]; cs.s[o] = c.s[i]; cs.a[o] = c.a[i]; cs.p[o] = c.p[i]; cs.d[o] = c.d[i];
      o++;
    }
  }
  return cs;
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

/** Float32Array of one series-year for every cell of a CellSet (NaN = missing). */
export async function values(cs, series, year) {
  const q = series.q[String(cs.res)];
  if (!q) return null;
  const file = `v/${year == null ? series.id : `${series.id}_${year}`}.bin`;
  const m = await manifest(cs.res);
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
  let o = 0;
  let na = null; // NA cells of the CellSet (series with an NA code), else null
  cs.parts.forEach(({ idx }, j) => {
    const a = arrs[j];
    if (a.na) { na ||= new Uint8Array(cs.n); for (const i of idx) { na[o] = a.na[i]; out[o++] = a[i]; } } else for (const i of idx) out[o++] = a[i];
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
  const i = c.h.indexOf(h3id);
  if (i < 0) return null;
  return { res, h: h3id, s: c.s[i], a: c.a[i], p: c.p[i], d: c.d[i], chunk: c, i };
}
