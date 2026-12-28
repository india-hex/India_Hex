// Colour ramps, scales and number formatting.

export const RAMPS = {
  magma: ['#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
  viridis: ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'],
  cividis: ['#00224e', '#123570', '#3b496c', '#575d6d', '#707173', '#8a8779', '#a69d75', '#c4b56c', '#fee838'],
  ylorrd: ['#ffffcc', '#ffeda0', '#fed976', '#feb24c', '#fd8d3c', '#fc4e2a', '#e31a1c', '#bd0026', '#800026'],
  greens: ['#f7fcf5', '#e5f5e0', '#c7e9c0', '#a1d99b', '#74c476', '#41ab5d', '#238b45', '#006d2c', '#00441b'],
  ylgn: ['#ffffe5', '#f7fcb9', '#d9f0a3', '#addd8e', '#78c679', '#41ab5d', '#238443', '#006837', '#004529'],
  blues: ['#f7fbff', '#deebf7', '#c6dbef', '#9ecae1', '#6baed6', '#4292c6', '#2171b5', '#08519c', '#08306b'],
  purples: ['#fcfbfd', '#efedf5', '#dadaeb', '#bcbddc', '#9e9ac8', '#807dba', '#6a51a3', '#54278f', '#3f007d'],
  rdbu: ['#b2182b', '#d6604d', '#f4a582', '#fddbc7', '#f7f7f7', '#d1e5f0', '#92c5de', '#4393c3', '#2166ac'],
  brbg: ['#8c510a', '#bf812d', '#dfc27d', '#f6e8c3', '#f5f5f5', '#c7eae5', '#80cdc1', '#35978f', '#01665e'],
  puor: ['#b35806', '#e08214', '#fdb863', '#fee0b6', '#f7f7f7', '#d8daeb', '#b2abd2', '#8073ac', '#542788'],
  // election palette: BJP/NDA orange, INC/MGB blue, JD(S) green, JSP pink, others grey (colour-blind safe)
  oranges: ['#fff5eb', '#fee6ce', '#fdd0a2', '#fdae6b', '#fd8d3c', '#f16913', '#d94801', '#a63603', '#7f2704'],
  bugn: ['#f7fcfd', '#e5f5f9', '#ccece6', '#99d8c9', '#66c2a4', '#41ae76', '#238b45', '#006d2c', '#00441b'],
  rdpu: ['#fff7f3', '#fde0dd', '#fcc5c0', '#fa9fb5', '#f768a1', '#dd3497', '#ae017e', '#7a0177', '#49006a'],
  greys: ['#ffffff', '#f0f0f0', '#d9d9d9', '#bdbdbd', '#969696', '#737373', '#525252', '#252525', '#000000'],
  reds: ['#fff5f0', '#fee0d2', '#fcbba1', '#fc9272', '#fb6a4a', '#ef3b2c', '#cb181d', '#a50f15', '#67000d'],
  ylorbr: ['#ffffe5', '#fff7bc', '#fee391', '#fec44f', '#fe9929', '#ec7014', '#cc4c02', '#993404', '#662506'],
  ylgnbu: ['#ffffd9', '#edf8b1', '#c7e9b4', '#7fcdbb', '#41b6c4', '#1d91c0', '#225ea8', '#253494', '#081d58'],
  buor: ['#08519c', '#3182bd', '#6baed6', '#c6dbef', '#f7f7f7', '#fdd0a2', '#fd8d3c', '#e6550d', '#a63603'],
};

/**
 * Theme colours: one colour per theme for everything that is not an election, light = low, dark = high. Nine steps of one
 * hue whose lightness falls evenly (OKLCH, 0.935 to 0.415), so the order also reads without colour; the darkest step still
 * stands out on the satellite picture and on the dark panel. Grey has a blue tint: never the grey of no data or of NOTA.
 */
export const THEME_RAMPS = {
  forest: ['#d5f3da', '#aee4b8', '#88d498', '#63c37b', '#41b062', '#249c4e', '#0a873e', '#007132', '#015c27'],
  water: ['#d8ecff', '#b0d9ff', '#86c6ff', '#59b2fc', '#329dee', '#0a89d9', '#0075bc', '#01629e', '#014f81'],
  built: ['#e5eaf2', '#ccd5e3', '#b3c0d4', '#9cacc3', '#8798b1', '#74849d', '#617189', '#4f5f75', '#3e4d62'],
  crops: ['#e2f0c8', '#cadea2', '#b2cb7d', '#9cb75b', '#88a43d', '#749024', '#627b10', '#526707', '#425406'],
  open: ['#f7e6da', '#ebceb9', '#ddb79b', '#cda07f', '#bb8b67', '#a77753', '#926542', '#7c5332', '#674224'],
  people: ['#eee5fe', '#ddc9ff', '#cdadff', '#be8fff', '#ac76f2', '#9961dd', '#854ec6', '#713bad', '#5e2a94'],
  economy: ['#f8e8c0', '#ebd292', '#ddbc63', '#cda531', '#b99101', '#a17e02', '#8a6c02', '#745a02', '#5e4902'],
  prices: ['#ffe1e7', '#ffc1cf', '#ff9fb7', '#fc7a9f', '#ed5d8a', '#d74676', '#be3364', '#a32353', '#881642'],
  places: ['#ccf3ee', '#a3e3dc', '#79d2ca', '#4dc0b7', '#1aada4', '#04978f', '#03817a', '#036c66', '#015853'],
  industry: ['#e4e8fe', '#cad1fe', '#b1bafb', '#9aa3f3', '#858ee4', '#7279d0', '#6066ba', '#4e53a5', '#3e4090'],
  lost: ['#ffe2db', '#ffc5b4', '#fda68e', '#f4896c', '#e47050', '#ce5a3b', '#b6492b', '#9b3a1f', '#802d16'],
};

/**
 * The theme of a variable from its category and the words of its name, so that a new variable gets its colour without
 * code: [theme, categories (null: any), words (null: any name)]; the first line that fits decides. The words are looked
 * for in the label, the id and the unit. A variable's own `theme` (settings) comes before all of them.
 */
const PLACES = ['Places', 'Commerce', 'Facilities and services', 'Connectivity'];
const THEME_RULES = [
  ['economy', null, /\b(gdp|gva|gsdp|gross (domestic|state|district|value)|night ?lights?|ntl|per capita income)\b/],
  ['prices', ['Property'], null],
  ['lost', null, /\b(forests?|trees?|canopy)\b.*\b(lost|loss)\b|deforest/],
  ['water', null, /\b(water|watershed|rainwater|groundwater|wetlands?|rivers?|lakes?|reservoirs?|check dams?|irrigat\w+|rainfall)\b/],
  ['people', ['People'], null],
  ['places', ['Villages'], /\bin village\b/],                    // a service the village has: bank, bus, warehouse, credit society
  ['industry', null, /\b(industr(y|ies|ial)|manufacturing|factor(y|ies)|kilns?|stone crushers?|sand lease|warehouses?|godowns?|cold storages?)\b/],
  ['places', PLACES, null],
  ['people', ['Economy'], /\bpopulation\b/],
  ['crops', null, /\b(crops?|cropland|sown|farm ?land|agricultur(e|al))\b/],
  ['economy', ['Economy'], null],
  ['forest', null, /\b(forests?|trees?|canopy|mangroves?)\b/],
  ['built', null, /\bbuilt[- ]?(up|area|share|surface|volume|environment)\b|\b(building|avg|average) height\b|\bnon[- ](farm|agri\w*) use\b/],
  ['built', ['Built environment'], null],
  ['people', null, /\b(people|persons?|population|households?|houses?|families)\b/],
  ['open', null, /\b(open|natural|barren|bare|fallow|waste|grass|shrub|range) ?(land|ground)?\b|\b(village|land) area\b/],
  ['open', ['Land cover'], null],
  ['forest', ['Forest'], null],
  ['prices', null, /\b(sale|rent|property|land|house|housing) (rates?|prices?)\b/],
];
const signed = (s) => scaleKind(s) === 'diverging';
const ofElection = (s) => s.menu?.[0] === 'Elections' || !!(s.states || s.nation || s.results);
const nameWords = (s) => `${s.label || ''} | ${(s.id || '').replace(/_/g, ' ')} | ${s.unit || ''}`.toLowerCase();
/** The line of THEME_RULES that fits a series, and the words it found (the list of all variables shows both). */
export function themeRule(s) {
  const words = nameWords(s);
  const rule = THEME_RULES.find(([, groups, re]) => (!groups || groups.includes(s.group)) && (!re || re.test(words)));
  return rule ? { theme: rule[0], group: rule[1] && s.group, word: rule[2]?.exec(words)[0] } : { theme: 'places' };
}

/** The theme of a series: a name of THEME_RAMPS; null for elections, categories and signed series (they keep their colours). */
export function themeOf(s) {
  if (!s || s.type === 'categorical' || signed(s)) return null;
  if (Object.hasOwn(THEME_RAMPS, s.theme || '')) return s.theme;   // the Karnataka page writes its own words there: not a name of ours
  if (ofElection(s)) return null;
  return themeRule(s).theme;
}

/**
 * Colours for a lens: its theme's, light = low. Without a theme (elections, change between years, signed series) the ramp
 * its settings name: a series with its own diverging ramp (vote margins: buor) or from a state-scoped election dataset
 * keeps its palette, in colour-blind mode too (it is safe already).
 */
export function rampFor(lens) {
  const s = lens.series;
  const theme = lens.mode === 'change' ? null : themeOf(s);
  if (theme) return THEME_RAMPS[theme];
  if (s && lens.mode !== 'change' && (s.diverging || s.states) && RAMPS[lens.ramp]) return RAMPS[lens.ramp];
  if (lens.diverging) return RAMPS.rdbu;
  return RAMPS[lens.ramp] || RAMPS.viridis;
}

/** Scale of a categorical lens: one colour per category code (labels for the legend). */
export function catScale(lens) {
  const cats = lens.series.categories;
  return { cat: true, breaks: [], colors: cats.map((c) => c.color), labels: cats.map((c) => c.label),
    shown: cats.map((c, i) => (lens.year == null || c.years.includes(lens.year) ? i : -1)).filter((i) => i >= 0), rel: false };
}

const quantile = (v, p) => v.at(Math.min(v.length - 1, Math.max(0, Math.floor(p * v.length))));

// ---- values in ascending order ----------------------------------------------------------------------------
// A scale only reads a few places of the sorted values. A large set of hexagons (up to 4.4 million) holds few different
// values (they are stored as one- or two-byte codes), so those are counted and sorted, not every hexagon's.
const COUNT_FROM = 50000;    // fewer values are simply sorted
const MOST_DIFFERENT = 100000;
const plain = (v) => ({ length: v.length, at: (i) => v[i], above0: () => plain(v.filter((x) => x > 0)), abs: () => plain(v.map(Math.abs).filter((x) => x > 0).sort()) });

/** The same from different values d (ascending) and how often each occurs. */
function counted(d, times) {
  const end = new Float64Array(d.length); // the place after a value's last one
  let t = 0;
  for (let k = 0; k < d.length; k++) { t += times[k]; end[k] = t; }
  const at = (i) => { let a = 0; let b = d.length - 1; while (a < b) { const x = (a + b) >> 1; if (end[x] > i) b = x; else a = x + 1; } return d[a]; };
  const above0 = () => { let k = 0; while (k < d.length && !(d[k] > 0)) k++; return counted(d.subarray(k), times.subarray(k)); };
  const abs = () => {
    const m = new Map();
    d.forEach((x, k) => { const a = Math.abs(x); if (a > 0) m.set(a, (m.get(a) || 0) + times[k]); });
    const ds = Float64Array.from(m.keys()).sort();
    return counted(ds, Float64Array.from(ds, (x) => m.get(x)));
  };
  return { length: t, at, above0, abs };
}

function ranked(values) {
  if (values instanceof Float32Array && values.length > COUNT_FROM) {
    const bits = new Int32Array(values.buffer, values.byteOffset, values.length);
    const SIZE = 1 << 18;
    const key = new Int32Array(SIZE); const times = new Uint32Array(SIZE); // a hash table of the values met so far
    const slot = (b) => { let h = Math.imul(b ^ (b >>> 15), 0x9e3779b1) >>> 14; while (times[h] && key[h] !== b) h = (h + 1) & (SIZE - 1); return h; };
    let n = 0;
    for (let i = 0; i < bits.length && n <= MOST_DIFFERENT; i++) {
      const x = values[i];
      if (x - x !== 0) continue; // not a number
      const b = x === 0 ? 0 : bits[i];
      const h = slot(b);
      if (!times[h]) { key[h] = b; n++; }
      times[h]++;
    }
    if (n <= MOST_DIFFERENT) {
      const f = new Float32Array(1); const fb = new Int32Array(f.buffer);
      const d = new Float64Array(n);
      for (let h = 0, j = 0; h < SIZE; h++) if (times[h]) { fb[0] = key[h]; d[j++] = f[0]; }
      d.sort();
      return counted(d, Float64Array.from(d, (x) => { f[0] = x; return times[slot(fb[0])]; }));
    }
  }
  let n = 0;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) n++;
  const v = new Float64Array(n); // numbers only: sorts quickly
  for (let i = 0, j = 0; i < values.length; i++) if (Number.isFinite(values[i])) v[j++] = values[i];
  return plain(v.sort());
}

function uniqueAsc(arr) {
  const out = [];
  for (const v of arr) if (!out.length || v > out[out.length - 1] + Math.abs(out[out.length - 1]) * 1e-9 + 1e-12) out.push(v);
  return out;
}

/** Two significant digits, so symmetric change breaks read as round numbers (never 0 for x > 0). */
const nice = (x) => (x > 0 ? Number(x.toPrecision(2)) : x);

/**
 * Colour classes (D6), from the series' properties; mirrored in pipeline/build.py scale_kind:
 *   count     counts and intensities (sums, night lights): anchored at 0, zero has its own class
 *   share     shares (format pct): anchored at 0%, quantiles within 0–100%
 *   level     prices and heights: from the minimum, quantiles (0 is not meaningful)
 *   diverging change between years and signed series: symmetric around 0
 */
export function scaleKind(s, mode = 'value') {
  if (!s) return null;
  if (s.type === 'categorical') return 'cat';
  if (mode === 'change') return 'diverging';
  if (s.scale) return s.scale;
  if (s.diverging || DIVERGING_RAMPS.includes(s.ramp)) return 'diverging';
  if (s.format === 'pct') return 'share';
  if (s.format === 'inr' || s.agg === 'median') return 'level';
  return 'count';
}
export const DIVERGING_RAMPS = ['rdbu', 'brbg', 'puor', 'buor'];

/** Quantile breaks above the lowest value: an empty first class is never left at the low end. */
function quantileBreaks(v, n, above) {
  return uniqueAsc(Array.from({ length: n - 1 }, (_, i) => quantile(v, (i + 1) / n))).filter((b) => b > above);
}

/** Colours of a symmetric scale: the middle (neutral) colour for the class around 0, outward from it. */
function divColours(breaks, ramp) {
  const k = breaks.filter((b) => b > 0).length;
  const mid = Math.floor(ramp.length / 2);
  return Array.from({ length: 2 * k + 1 }, (_, i) => ramp[mid + Math.round(((i - k) * mid) / Math.max(1, k))]);
}

/**
 * Scale {breaks: n, colors: n+1, rel, kind, lo, hi} from values; null only when there is no finite
 * value at all. lo / hi are the true extremes (legend ends). Classes by scaleKind:
 * count / share: a 0 minimum has its own (faint) class, quantiles of the values above it; else
 * quantiles of all values; the legend starts at 0. level: quantiles from the minimum. diverging:
 * the same breaks mirrored around 0 (|change| quantiles, outer class open-ended: `cap`).
 * One distinct value: one class (0 → lightest colour, anything else → a mid colour; `one`).
 */
export function scaleFromValues(values, lens, ramp) {
  if (lens.categorical) return catScale(lens);
  const v = ranked(values);
  const lo = v.length ? v.at(0) : null; const hi = v.length ? v.at(v.length - 1) : null;
  const kind = lens.kind || scaleKind(lens.series, lens.mode);
  if (lens.fixedBreaks) return { breaks: lens.fixedBreaks, colors: ramp, rel: false, fixed: true, kind, lo, hi };
  if (!v.length) return null;
  if (kind === 'diverging') {
    const a = v.abs();
    if (!a.length) return { breaks: [], colors: [ramp[Math.floor(ramp.length / 2)]], rel: true, kind, lo, hi, one: true }; // no change anywhere
    let cap = nice(quantile(a, 0.95));
    if (lens.pctChange) cap = Math.min(cap, 100);   // −100% is the floor: keep the range readable
    const pos = uniqueAsc([0.1, 0.4, 0.7].map((q) => nice(quantile(a, q))).filter((b) => b < cap).concat(cap));
    const breaks = [...pos.map((b) => -b).reverse(), ...pos];
    return { breaks, colors: divColours(breaks, ramp), rel: true, kind, lo, hi, cap };
  }
  if (lo === hi) {   // one value: 0 is the lightest colour, any other value a mid colour
    const anchored = kind !== 'level' && lo === 0;
    return { breaks: [], colors: [anchored ? ramp[0] : ramp[Math.round((ramp.length - 1) * 0.6)]], rel: true, kind, lo, hi, one: true };
  }
  let br;
  let zero = false;
  if (kind !== 'level' && lo === 0) {
    const rest = v.above0();
    br = uniqueAsc([rest.at(0), ...quantileBreaks(rest, 8, rest.at(0))]);
    zero = true;
  } else br = quantileBreaks(v, 9, lo);
  const sc = spread(br, ramp, true);
  Object.assign(sc, { kind, lo, hi, zero });
  // extreme outliers (e.g. a few listings at crores per sq ft): the legend ends at the 99.5th percentile "+", if that
  // lies above the last class (it does not for a layer that is 0 almost everywhere: its legend ends at the maximum)
  if ((kind === 'count' || kind === 'level') && v.length > 100) {
    const p = v.at(Math.floor(0.995 * v.length));
    if (hi > 3 * p && p > (br[br.length - 1] ?? lo)) Object.assign(sc, { hi: p, hiMore: true });
  }
  // the zero class is drawn faintly so the imagery shows through (empty cells, dark night lights)
  sc.faintFirst = zero;
  return sc;
}

/**
 * Scale from precomputed (All-India) breaks; range = [min, max] of the published file. A symmetric
 * (diverging) set is coloured outward from the neutral middle; a count / share set whose minimum is
 * 0 starts with the zero class (faint).
 */
export function scaleFromBreaks(breaks, lens, ramp, range = null) {
  const kind = lens.kind || scaleKind(lens.series, lens.mode);
  const [lo, hi, capped] = range || [null, null];
  if (kind === 'diverging') return { breaks, colors: divColours(breaks, ramp), rel: false, kind, lo, hi, cap: breaks[breaks.length - 1] };
  const sc = spread(breaks, ramp, false);
  const zero = kind !== 'level' && lo === 0;
  return Object.assign(sc, { kind, lo, hi, zero, faintFirst: zero, hiMore: !!capped });
}

export function spread(breaks, ramp, rel) {
  const k = breaks.length + 1;
  const colors = Array.from({ length: k }, (_, i) => ramp[Math.round((i * (ramp.length - 1)) / Math.max(1, k - 1))]);
  return { breaks, colors, rel };
}

export function classIndex(v, sc) {
  let i = 0;
  while (i < sc.breaks.length && v >= sc.breaks[i]) i++;
  return i;
}

export function colourOf(v, sc) {
  if (!sc || v == null || !Number.isFinite(v)) return null;
  return sc.cat ? sc.colors[v] || null : sc.colors[classIndex(v, sc)];
}

/** 0..1 position of v within the scale (piecewise linear between breaks); used for 3D height. */
export function position(v, sc) {
  if (!sc || !Number.isFinite(v)) return 0;
  const b = sc.breaks;
  if (!b.length) return 0.5;
  const i = classIndex(v, sc);
  const lo = i === 0 ? Math.min(b[0], v) : b[i - 1];
  const hi = i === b.length ? Math.max(b[b.length - 1], v) : b[i];
  const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
  return Math.max(0, Math.min(1, (i + t) / (b.length + 1)));
}

const hexCache = new Map();
export function rgba(hex, a = 255) {
  let c = hexCache.get(hex);
  if (!c) {
    const h = hex.replace('#', '');
    c = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    hexCache.set(hex, c);
  }
  return [c[0], c[1], c[2], a];
}

// ----------------------------------------------------------------------------------------------
// Formatting
// ----------------------------------------------------------------------------------------------
export function compact(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e7) return `${(n / 1e7).toFixed(a >= 1e9 ? 0 : 2)} Cr`;
  if (a >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return a >= 10 ? String(Math.round(n)) : n.toFixed(a >= 1 ? 1 : 2);
}

/** Display a value of a lens (handles shares, change, density, currency). */
export function fmtValue(v, lens, { short = false } = {}) {
  if (v == null || !Number.isFinite(v)) return '–';
  const sign = lens.mode === 'change' && v > 0 ? '+' : '';
  if (lens.format === 'cat') return lens.series?.categories?.[v]?.label ?? '–';
  if (lens.format === 'pp') return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`; // unit (pp) shown beside it
  if (lens.mode === 'change' && lens.pctChange) return `${sign}${v.toFixed(Math.abs(v) < 10 ? 1 : 0)}%`;
  if (lens.format === 'pct') {
    const p = v * 100;
    const s = Math.abs(p) < 10 ? p.toFixed(1) : p.toFixed(0);
    return `${sign}${s}${lens.mode === 'change' ? ' pp' : '%'}`;
  }
  if (lens.format === 'inr') return `${sign}₹${short ? compact(v) : Math.round(v).toLocaleString('en-IN')}`;
  const a = Math.abs(v);
  if (short || a >= 1e5) return sign + compact(v);
  if (lens.format === 'int' && !lens.density) return sign + Math.round(v).toLocaleString('en-IN');
  if (a >= 100) return sign + Math.round(v).toLocaleString('en-IN');
  if (a >= 10) return sign + v.toFixed(1);
  return sign + v.toFixed(a >= 1 ? 2 : a >= 0.01 ? 3 : 4).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Short number for legend ticks; in change mode signed (+ / −). `more` adds decimals (the legend
 * raises it until neighbouring ticks differ, e.g. 2.5 | 2.6 rather than 2.5 | 2.5).
 */
export function legendNum(v, lens, more = 0) {
  const s = rawLegendNum(v, lens, more);
  if (lens.format === 'pp') return s;
  if (lens.mode === 'change' && v > 0 && Number(s.replace(/[^\d.]/g, '')) !== 0) return `+${s}`;
  return s.replace(/^-/, '−');
}

/** Tick labels for a list of breaks, with just enough decimals to tell neighbours apart. */
export function legendNums(vs, lens) {
  let out = [];
  for (let more = 0; more < 4; more++) {
    out = vs.map((v) => legendNum(v, lens, more));
    // neighbours that are the same number (an extreme on the outer break) can never be told apart: no decimals for them
    if (out.every((l, i) => !i || l !== out[i - 1] || Math.abs(vs[i] - vs[i - 1]) <= 1e-4 * Math.abs(vs[i]))) break;
  }
  return out;
}

/**
 * A ramp's tick labels, one per class edge (colours + 1): the true extremes at the ends (counts and shares from 0;
 * a symmetric or fixed scale shows an end only beyond its outer break, else ''), the breaks between. Shared by the
 * on-screen legend and the PNG export.
 */
export function legendTicks(sc, lens) {
  const kind = sc.kind || lens.kind;
  const anchored = kind === 'count' || kind === 'share';
  const sym = (kind === 'diverging' || sc.fixed) && sc.breaks.length;
  const lo = sc.lo == null || (sym && sc.lo > sc.breaks[0]) ? null : anchored ? Math.min(0, sc.lo) : sc.lo;
  const hi = sc.hi == null || (sym && sc.hi < sc.breaks[sc.breaks.length - 1]) ? null : sc.hi;
  const vs = [lo, ...sc.breaks, hi];
  const lab = legendNums(vs.filter((x) => x != null), lens);
  let j = 0;
  const t = vs.map((x) => (x == null ? '' : lab[j++]));
  if (sc.zero) t[1] = `>${legendNum(0, lens)}`;   // the zero class ends just above 0
  if (sc.hiMore && t[t.length - 1]) t[t.length - 1] += '+';   // capped at the 99.5th percentile
  return t;
}

function rawLegendNum(v, lens, more = 0) {
  const fx = (x, d) => x.toFixed(d + more);
  if (lens.format === 'pp') return `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) >= 10 || Number.isInteger(v)) && !more ? Math.round(Math.abs(v)) : fx(Math.abs(v), Math.abs(v) >= 10 ? 0 : 1)}`;
  if (lens.format === 'pct' && !(lens.mode === 'change' && lens.pctChange)) {
    const p = v * 100;
    const ap = Math.abs(p);
    return `${ap === 0 ? '0' : ap < 0.1 ? fx(p, 2) : ap < 1 ? fx(p, 1) : fx(p, 0)}${lens.mode === 'change' ? '' : '%'}`;
  }
  const a = Math.abs(v);
  if (a >= 1e7) return `${fx(v / 1e7, 1)}Cr`;
  if (a >= 1e5) return `${fx(v / 1e5, a >= 1e6 ? 0 : 1)}L`;
  if (a >= 1e4) return `${fx(v / 1000, 0)}k`;
  if (a >= 1000) return `${fx(v / 1000, 1)}k`;
  if (a >= 10 || (a >= 1 && !more && Number.isInteger(v) && lens.format === 'int' && !lens.density)) return fx(v, 0);
  if (a >= 1) return fx(v, 1);
  if (a === 0) return '0';
  return (a >= 0.001 ? fx(v, a >= 0.1 ? 2 : 3) : v.toPrecision(1 + more)).replace(/^(-?)0\./, '$1.');
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A series' time step for display: a year (2025) or a month coded YYYYMM (202603 -> Mar 2026, short: Mar '26).
 *  With period 'quarter' (series.period) YYYYMM is the quarter's first month: 201904 -> Q2 2019, short: Q2 '19. */
export function periodLabel(p, short = false, period = null) {
  if (p == null) return '';
  if (p < 100000) return String(p);
  const y = Math.floor(p / 100);
  const yr = short ? `'${String(y).slice(2)}` : y;
  if (period === 'quarter') return `Q${Math.floor(((p % 100) - 1) / 3) + 1} ${yr}`;
  return `${MON[(p % 100) - 1]} ${yr}`;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** A safe line-break point after this character in a displayed name: after "+" or "/" joining two parts
 *  (party alliances such as RJD+INC+VIP), and before "@". Long joined names then wrap between parts, never inside one. */
export const breakAfter = (s, i) => {
  const c = s[i], n = s[i + 1];
  return n != null && /\S/.test(n) && /\S/.test(c) && (c === '+' || c === '/' || n === '@');
};
/** One displayed character of a name: a hyphen between digits (a year range such as 2018-19) becomes a
 *  non-breaking hyphen, so the range never splits across two lines. */
export const escChar = (s, i) => (s[i] === '-' && /\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || '') ? '&#8209;' : esc(s[i]));
/** Escape a name for display (HTML text, not attributes), with those break points as <wbr>. */
export const escName = (s) => {
  const t = String(s ?? '');
  let out = '';
  for (let i = 0; i < t.length; i++) out += escChar(t, i) + (breakAfter(t, i) ? '<wbr>' : '');
  return out;
};
