// Tiny reactive store. Every feature reads state and subscribes to the keys it cares about,
// so new features plug in without touching existing ones:
//   store.on(['var', 'year'], (state, prev) => …)
// URL-hash persistence lives here too (HASH_KEYS: which keys are shareable and how).

export function createStore(initial) {
  let state = { ...initial };
  const subs = [];
  let queued = null;

  function flush() {
    const { prev, changed } = queued;
    queued = null;
    for (const [keys, fn] of subs) {
      if (!keys || keys.some((k) => changed.has(k))) {
        try { fn(state, prev, changed); } catch (e) { console.error(e); }
      }
    }
  }

  return {
    get: () => state,
    /** Merge a patch; subscribers run once per microtask with the union of changed keys. */
    set(patch) {
      const prev = state;
      const next = { ...state, ...patch };
      const changed = Object.keys(patch).filter((k) => !Object.is(prev[k], next[k]));
      if (!changed.length) return;
      state = next;
      if (!queued) {
        queued = { prev, changed: new Set(changed) };
        queueMicrotask(flush);
      } else changed.forEach((k) => queued.changed.add(k));
    },
    on(keys, fn) { subs.push([keys, fn]); return fn; },
  };
}

// ----------------------------------------------------------------------------------------------
// URL hash: short names, only non-default values
// ----------------------------------------------------------------------------------------------
const HASH_KEYS = {
  sel: 's', level: 'l', res: 'h', scope: 'sc', var: 'v', year: 'y', mode: 'md', from: 'f',
  density: 'pk', scale: 'k', basemap: 'b', overlays: 'o', threeD: '3d', hex: 'x', compare: 'cmp', view: 'at',
  // booth layers: pins on/off, catchments off/line/fill (off unless chosen; '' in old links = off),
  // election, selected booth or location; boundary lines drawn besides the active level, and their
  // width multipliers; footprint of the selected booth on click
  pins: 'bp', catch: 'bc', bel: 'be', booth: 'bt', lines: 'ln', lw: 'lw', fp: 'fp',
  // names on the hexagons (Labels menu)
  hexNames: 'hn',
  // several hexagons read as one (x: the one chosen last), and what more is being added: 'place' or 'hex'
  hexes: 'xs', adding: 'ad',
  // several places each on its own (ui/compare.js); a second variable, its year, and how the map shows it: 'maps' | 'height' (map/two.js)
  each: 'ea', var2: 'v2', year2: 'y2', view2: 'w2',
  // a third to fifth variable, only in the panel: 'id' or 'id:year' each, the first one colours the dots (ui/more.js)
  more: 'v3',
  // results on the outlines of districts to villages in place of the hexagons (areas.js): 'auto' or a level; the chosen area, by
  // its key: a letter (d district, t taluk, h hobli, p gram panchayat, n town, v village, w ward) and its official code
  areas: 'ar', area: 'ax',
  // property pins in the chosen hexagon (listings.js): '0' when switched off
  lpins: 'pl',
  // the official outlines of the polling stations (pollareas.js)
  pareas: 'pa',
  // environment (data/env.js): '' = India, else a team environment's id (the page reloads to switch)
  env: 'e',
};

const enc = {
  sel: (v) => (v ? `${v.level}:${v.key}` : ''),
  overlays: (v) => v.join(','),
  compare: (v) => (v ? `${v.kind}:${v.value}` : ''),
  view: (v) => (v ? v.join('/') : ''),
  booth: (v) => (v ? `${v.el}:${v.k}${v.id}:${v.ac}` : ''),
  lines: (v) => v.join(','), hexes: (v) => v.join(','), more: (v) => v.join(','),
  lw: (v) => Object.entries(v || {}).filter(([, x]) => x !== 1).map(([l, x]) => `${l}:${x}`).join(','),
};
const dec = {
  sel: (s) => { const i = s.indexOf(':'); return i > 0 ? { level: s.slice(0, i), key: s.slice(i + 1) } : null; },
  overlays: (s) => (s ? s.split(',') : []),
  compare: (s) => { const i = s.indexOf(':'); return i > 0 ? { kind: s.slice(0, i), value: s.slice(i + 1) } : null; },
  res: (s) => (/^\d$/.test(s) ? +s : s),
  year: (s) => (s ? +s : null), from: (s) => (s ? +s : null), year2: (s) => (s ? +s : null), each: (s) => s === '1',
  density: (s) => s === '1', threeD: (s) => s === '1', fp: (s) => s === '1', hexNames: (s) => s === '1', lpins: (s) => s === '1', pareas: (s) => s === '1',
  view: (s) => s.split('/').map(Number),
  booth: (s) => { const m = /^([a-z]{2}_[a-z]{2}\d{4}):([bc])(\d+):(\d+)$/.exec(s); return m ? { el: m[1], k: m[2], id: +m[3], ac: +m[4] } : null; },
  lines: (s) => (s ? s.split(',') : []), hexes: (s) => (s ? s.split(',') : []), more: (s) => (s ? s.split(',') : []),
  lw: (s) => Object.fromEntries(s.split(',').map((p) => p.split(':')).filter(([l, x]) => l && Number.isFinite(+x)).map(([l, x]) => [l, +x])),
};

export function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const out = {};
  for (const [k, short] of Object.entries(HASH_KEYS)) {
    if (!p.has(short)) continue;
    const raw = p.get(short);
    out[k] = dec[k] ? dec[k](raw) : raw;
  }
  return out;
}

export function writeHash(state, defaults) {
  const p = new URLSearchParams();
  for (const [k, short] of Object.entries(HASH_KEYS)) {
    let v = state[k];
    if (v == null || v === '' || (Array.isArray(v) && !v.length && !(defaults[k] || []).length)) continue;
    if (typeof v === 'boolean') { if (v === !!defaults[k]) continue; v = v ? '1' : '0'; }
    const s = enc[k] ? enc[k](v) : String(v);
    const d = defaults[k] == null ? '' : (enc[k] ? enc[k](defaults[k]) : String(defaults[k]));
    if (s === '' || s === d) continue;
    p.set(short, s);
  }
  const str = p.toString().replace(/%7C/gi, '|').replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/').replace(/%3B/gi, ';');
  // the entry keeps its mark (addStep below; poc/politics.js: the page an election was opened from)
  history.replaceState(history.state, '', str ? `#${str}` : location.pathname + location.search);
}

// ----------------------------------------------------------------------------------------------
// Browser history: changes replace the address, except where a step is added (the button "Clear", poc/bar.js)
// ----------------------------------------------------------------------------------------------
const STEP = 'step'; // the mark of the entries on both sides of a step; with a mark, start.js does not load the page again
let marked = history.state?.ihx === STEP;
let follow = null;

/** Call before a change that the browser's back button is to undo: the address as it is now stays behind as an entry of its own. */
export function addStep() {
  history.replaceState({ ihx: STEP }, '', location.href);
  history.pushState({ ihx: STEP }, '', location.href);
  marked = true;
}
/** fn: takes over what the address says, after back or forward to or from such an entry. */
export function onStep(fn) { follow = fn; }
window.addEventListener('popstate', (e) => {
  const from = marked;
  marked = e.state?.ihx === STEP;
  if (!marked && !(from && e.state?.ihx)) return; // a new link, or a page of the politics panel
  if (follow) follow(); else location.reload(); // a passphrase is still asked for: the address may not need it
});
