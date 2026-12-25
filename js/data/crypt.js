// Team-only data environments: every data file sits encrypted in the environment's data site (format
// ihx-enc-1, written by pipeline/crypt.py, where the format is documented) and is decrypted here with
// WebCrypto. key.json is the only plaintext file.
//
//   const s = await unlock('../data-kapoc/', 'kapoc', passphrase, { remember });  // or throws Error('bad-passphrase')
//   const s = await restore('../data-kapoc/', 'kapoc');                            // from stored keys, or null
//   await s.response('data/hex/h8/v/x.bin?v=7', { headers: { Range: 'bytes=40-99' } });  // a real Response: 206 / 200
//   await s.json('config.json');
//   forget('kapoc');
//
// Logical paths are relative to the environment root, laid out like site/ (config.json, data/...). A ?v= query is
// dropped for the crypto and kept on the physical URL for cache-busting; a path without one is revalidated
// (cache: 'no-cache'), since a stale copy would decrypt to garbage against the current keys and nonces.
// The derived key bytes (never the passphrase) are kept in sessionStorage['ihx.k.<env>'], or with `remember`
// in localStorage, so a reload does not ask again.

const FORMAT = 'ihx-enc-1';
const KDF = 'PBKDF2-SHA256+HKDF-SHA256';
const subtle = globalThis.crypto?.subtle;
const utf8 = new TextEncoder();
const text = new TextDecoder();
const slot = (env) => `ihx.k.${env}`;

const toB64 = (u8) => { let s = ''; for (const c of u8) s += String.fromCharCode(c); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const bytes = (p) => (typeof p === 'string' ? utf8.encode(p) : p);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const typeOf = (p) => (p.endsWith('.json') ? 'application/json' : 'application/octet-stream');
const extOf = (p) => (/\.[^./]*$/.exec(p) || [''])[0];
/** Range-read files (AES-CTR, pipeline/crypt.py RANGED): hexagon values and PMTiles archives (booth pins). */
const RANGED = /\.(?:bin|pmtiles)$/;
const normalise = (p) => String(p ?? '').normalize('NFC').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** 'data/x.bin?v=3' -> { logical: 'data/x.bin', query: '?v=3' } (percent-escapes decoded, as a server would). */
function split(path) {
  const s = String(path);
  const i = s.search(/[?#]/);
  let logical = (i < 0 ? s : s.slice(0, i)).replace(/^(?:\.\/|\/)+/, '');
  try { logical = decodeURIComponent(logical); } catch { /* keep as given */ }
  return { logical, query: i < 0 ? '' : s.slice(i).split('#')[0] };
}

/** One byte range (bytes=s-e, s-, -n), or null for none / a form a server would ignore. */
function parseRange(v) {
  const m = v && /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(v);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') return +m[2] > 0 ? { suffix: +m[2] } : null;
  const start = +m[1];
  const end = m[2] === '' ? null : +m[2];
  return end !== null && end < start ? null : { start, end };
}

function stores() {
  const out = [];
  try { out.push(sessionStorage); } catch { /* storage blocked */ }
  try { out.push(localStorage); } catch { /* storage blocked */ }
  return out;
}

/** Drop this browser's stored keys for an environment (both stores). */
export function forget(env) {
  for (const s of stores()) { try { s.removeItem(slot(env)); } catch { /* storage blocked */ } }
}

const keyFiles = new Map(); // base -> Promise<key.json> (read once per page)
function keyFile(base) {
  if (!keyFiles.has(base)) {
    const p = patient(() => fetch(`${base}key.json`, { cache: 'no-cache' })).then(async (r) => {
      if (!r.ok) throw new Error(`key.json: ${r.status}`);
      const k = await r.json();
      if (k.format !== FORMAT || k.kdf !== KDF) throw new Error(`key.json: unsupported format ${k.format} / ${k.kdf}`);
      return k;
    });
    p.catch(() => keyFiles.delete(base));
    keyFiles.set(base, p);
  }
  return keyFiles.get(base);
}

/** Fetch key.json ahead (while the passphrase is typed). */
export function warm(base) { keyFile(base).catch(() => {}); }

/** PBKDF2-HMAC-SHA256 to a 32-byte master key, HKDF-SHA256 to 96 bytes (pipeline/crypt.py derive). */
async function deriveBytes(passphrase, salt, iterations) {
  const pw = await subtle.importKey('raw', utf8.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const master = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, pw, 256);
  const hk = await subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);
  const info = utf8.encode('ihx-enc-1 keys');
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, hk, 768));
}

async function importKeys(raw) {
  const [gcm, ctr, mac] = await Promise.all([
    subtle.importKey('raw', raw.slice(0, 32), 'AES-GCM', false, ['decrypt']),
    subtle.importKey('raw', raw.slice(32, 64), 'AES-CTR', false, ['decrypt']),
    subtle.importKey('raw', raw.slice(64, 96), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  ]);
  return { gcm, ctr, mac };
}

/** Do these keys open key.json's check value? */
async function opens(keys, kj) {
  try {
    const c = fromB64(kj.check);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: c.subarray(0, 12), additionalData: utf8.encode('key.json') }, keys.gcm, c.subarray(12));
    return text.decode(pt) === 'ihx-check';
  } catch {
    return false;
  }
}

/**
 * Open an environment with the team passphrase. Resolves to a session; rejects with Error('bad-passphrase')
 * when the passphrase does not open it (other errors: the data could not be loaded).
 */
export async function unlock(baseUrl, env, passphrase, { remember = false, prefetch = [] } = {}) {
  if (!subtle) throw new Error('no-webcrypto');
  const pass = normalise(passphrase);
  if (!pass) throw new Error('bad-passphrase');
  const kj = await keyFile(baseUrl);
  const raw = await deriveBytes(pass, fromB64(kj.salt), kj.iter);
  const keys = await importKeys(raw);
  if (!(await opens(keys, kj))) throw new Error('bad-passphrase');
  forget(env);
  try { (remember ? localStorage : sessionStorage).setItem(slot(env), toB64(raw)); } catch { /* this page only */ }
  raw.fill(0);
  return open(baseUrl, env, keys, prefetch);
}

/**
 * A session from the keys this browser stored at the last unlock (sessionStorage, then localStorage), or null
 * when there are none or they no longer open the data (they are then forgotten).
 */
export async function restore(baseUrl, env, { prefetch = [] } = {}) {
  if (!subtle) return null;
  let b = null;
  for (const s of stores()) {
    try { b = s.getItem(slot(env)); } catch { /* storage blocked */ }
    if (b) break;
  }
  if (!b) return null;
  let raw = null;
  try { raw = fromB64(b); } catch { /* not base64 */ }
  if (!raw || raw.length !== 96) { forget(env); return null; }
  const keys = await importKeys(raw);
  raw.fill(0);
  const session = open(baseUrl, env, keys, prefetch); // its first files download while key.json is checked
  if (!(await opens(keys, await keyFile(baseUrl)))) { forget(env); return null; }
  return session;
}

/** The server refuses a connection that asked for very many files in a short time (429; 503 when it is busy): ask again a
 *  little later, three times, before the reply counts. */
async function patient(ask) {
  for (const wait of [1500, 4000, 9000]) {
    const r = await ask();
    if (r.status !== 429 && r.status !== 503) return r;
    await new Promise((go) => setTimeout(go, wait * (0.7 + 0.6 * Math.random())));
  }
  return ask();
}

/** gzip-compressed plaintext (a writer may compress JSON before sealing it) -> the original bytes. */
async function inflate(pt) {
  if (pt.length < 2 || pt[0] !== 0x1f || pt[1] !== 0x8b || typeof DecompressionStream === 'undefined') return pt;
  return new Uint8Array(await new Response(new Blob([pt]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/**
 * A session: decrypting fetch() over the environment's files. `prefetch`: logical paths (with their ?v=) that
 * are fetched at once, each taken by the first plain read of the same path (no second download).
 */
function open(base, env, keys, prefetch = []) {
  const mac = async (...parts) => new Uint8Array(await subtle.sign('HMAC', keys.mac, concat(parts.map(bytes))));
  const names = new Map();
  const name = (logical) => {
    if (!names.has(logical)) names.set(logical, mac('name\0', logical).then((h) => hex(h.subarray(0, 12)) + extOf(logical)));
    return names.get(logical);
  };
  const urlOf = async (logical, query = '') => `${base}x/${await name(logical)}${query}`;

  const gcmOpen = async (logical, buf) => {
    try {
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(0, 12), additionalData: utf8.encode(logical) }, keys.gcm, buf.subarray(12)));
    } catch {
      throw new Error(`decrypt-failed: ${logical}`);
    }
  };
  const ctr = async (nonce, block, data) => {
    const counter = new Uint8Array(16);
    counter.set(nonce);
    new DataView(counter.buffer).setBigUint64(8, BigInt(block));
    return new Uint8Array(await subtle.decrypt({ name: 'AES-CTR', counter, length: 64 }, keys.ctr, data));
  };
  /** A whole range-read file: decrypt, then check the content against its nonce (which commits to it). */
  const wholeBin = async (logical, nonce, buf) => {
    const pt = await ctr(nonce, 0, buf);
    const digest = new Uint8Array(await subtle.digest('SHA-256', pt));
    if (!same((await mac('ctr\0', logical, '\0', digest)).subarray(0, 8), nonce)) throw new Error(`decrypt-failed: ${logical}`);
    return pt;
  };

  // the nonces of the range-read files: needed by the first hexagon read, not before (JSON files go ahead meanwhile)
  const ivsP = urlOf('ivs.json').then((u) => patient(() => fetch(u, { cache: 'no-cache' }))).then(async (r) => {
    if (!r.ok) throw new Error(`ivs.json: ${r.status}`);
    return JSON.parse(text.decode(await gcmOpen('ivs.json', new Uint8Array(await r.arrayBuffer()))));
  });
  let ivsHere = false;
  ivsP.then(() => { ivsHere = true; }, () => {});
  const early = new Map(); // logical path + query -> Promise<Response | null>
  const ahead = (p) => {
    const { logical, query } = split(p);
    if (!early.has(logical + query)) early.set(logical + query, urlOf(logical, query).then((u) => patient(() => fetch(u, query ? {} : { cache: 'no-cache' }))).catch(() => null));
  };
  prefetch.forEach(ahead);

  const part = (pt, s, e, total, logical) => new Response(pt, {
    status: 206,
    headers: { 'Content-Type': typeOf(logical), 'Content-Length': String(pt.length), 'Content-Range': `bytes ${s}-${e}/${total}` },
  });
  const unsatisfiable = (total) => new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });

  /**
   * fetch() for one logical file, decrypted: a real Response. With a Range header (bytes=s-e, s-, -n) it is a 206
   * with Content-Range (a range-read file asks the server only for the 16-byte blocks it needs); without one, or when the
   * server ignores Range, a 200 with the whole file. Missing files give the server's status (404); a file
   * that does not decrypt to what was written rejects with Error('decrypt-failed: <path>').
   */
  async function response(path, init = {}) {
    const { logical, query } = split(path);
    const headers = new Headers(init.headers);
    const range = parseRange(headers.get('Range'));
    headers.delete('Range');
    const isBin = RANGED.test(logical);
    const get = async () => { const u = await urlOf(logical, query); return patient(() => fetch(u, { ...init, headers, ...(query || init.cache ? {} : { cache: 'no-cache' }) })); };
    let nonce = null;
    let sent = null;
    if (isBin) {
      if (range) headers.set('Range', range.suffix ? `bytes=-${range.suffix + 15}` : `bytes=${range.start - (range.start % 16)}-${range.end ?? ''}`);
      // a data site's first read: its nonces are still on their way, and are needed only to decrypt
      if (range && !ivsHere) sent = get().catch(() => null);
      const ivs = await ivsP;
      if (!ivs[logical]) return new Response(null, { status: 404, statusText: 'Not Found' });
      nonce = fromB64(ivs[logical]);
    }
    const pre = !range && !init.cache && early.has(logical + query) ? early.get(logical + query) : null;
    if (pre) early.delete(logical + query);
    const r = (sent && (await sent)) || (pre && (await pre)) || (await get());
    if (r.status === 416) return new Response(null, { status: 416, headers: { 'Content-Range': r.headers.get('Content-Range') || '' } });
    if (!r.ok) return new Response(null, { status: r.status, statusText: r.statusText });
    const body = new Uint8Array(await r.arrayBuffer());

    if (r.status === 206) {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('Content-Range') || '');
      if (!isBin || !range || !m) throw new Error(`bad range reply: ${logical}`);
      const [got, last, total] = [+m[1], +m[2], +m[3]];
      const want = range.suffix ? Math.max(0, total - range.suffix) : range.start;
      if (want > last) return unsatisfiable(total);
      const from = want - (want % 16);
      if (from < got) throw new Error(`bad range reply: ${logical}`);
      const pt = await ctr(nonce, from / 16, body.subarray(from - got));
      return part(pt.subarray(want - from), want, last, total, logical);
    }

    const pt = isBin ? await wholeBin(logical, nonce, body) : await inflate(await gcmOpen(logical, body));
    if (range && !isBin) {
      const total = pt.length;
      const s = range.suffix ? Math.max(0, total - range.suffix) : range.start;
      if (s >= total) return unsatisfiable(total);
      const e = Math.min(range.end ?? total - 1, total - 1);
      return part(pt.subarray(s, e + 1), s, e, total, logical);
    }
    return new Response(pt, { status: 200, headers: { 'Content-Type': typeOf(logical), 'Content-Length': String(pt.length) } });
  }

  /** A logical JSON file, parsed; rejects on a missing file. */
  async function json(path, init) {
    const r = await response(path, init);
    if (!r.ok) throw new Error(`${r.status} ${path}`);
    return r.json();
  }

  /** The physical URL a logical path is read from (query kept), e.g. '../data-kapoc/x/3f…a1.bin?v=7'. */
  const physical = (path) => { const { logical, query } = split(path); return urlOf(logical, query); };

  /** The same keys on another data site encrypted with the same salt and passphrase (pipeline/locksite.py). */
  const at = (other) => open(other, env, keys);

  return Object.freeze({ env, base, response, json, physical, at, ahead }); // ahead(path): fetch it now, the first plain read of the same path takes it
}
