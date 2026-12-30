/* global pmtiles, maplibregl */
// Booth pins and catchments (polling locations) per election, from PMTiles in data/booths/<election>/,
// plus per-AC detail files for the cards. In a team environment the archives are encrypted like every data file:
// they are read by byte range through xfetch (data/crypt.js decrypts each range), not by plain fetch. Which election, which layers and which colours follow the
// state: an election variable on the map couples them to its state and year; otherwise the election
// chips (`bel`) decide, and the layers stay off until switched on (`pins`, `catch`).

import { base, xfetch, inSession } from './data/shards.js';
import { SCOPE } from './data/env.js';

let CFG = null;
let BY_ID = new Map();
const details = new Map(); // `${el}/${ac}` -> Promise<detail>

export const NONE = 'rgba(0,0,0,0)';

/** A booth layer archive's path, as the map's sources ask for it (absolute: new URL(path, location.href)). */
export const boothTilesPath = (el, kind) => `${base(el.shard)}data/booths/${el.id}/${kind}.pmtiles?v=${el.v}`;

/** PMTiles Source over xfetch: byte ranges of an archive, decrypted in a team environment. */
class XSource {
  constructor(key, path) { this.key = key; this.path = path; }

  getKey() { return this.key; }

  async getBytes(offset, length, signal) {
    const range = `${offset}-${offset + length - 1}`;
    const r = await xfetch(`${this.path}&r=${range}`, { signal, headers: { Range: `bytes=${range}` } }); // &r=: see data/hexstore.js readRange
    if (!r.ok) throw new Error(`${r.status} ${this.path}`);
    const data = await r.arrayBuffer();
    // a server that ignores Range sends the whole file (200)
    return { data: r.status === 200 && data.byteLength > length ? data.slice(offset, offset + length) : data };
  }
}

let PROTOCOL = null;
/** Address of a .pmtiles file of the app or its environment for a map source; read through the session where there is one. */
export function archiveUrl(path) {
  const key = new URL(path, location.href).href;
  if (!PROTOCOL) { PROTOCOL = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', PROTOCOL.tile); }
  if (inSession()) PROTOCOL.add(new pmtiles.PMTiles(new XSource(key, path)));
  return `pmtiles://${key}`;
}

/** A .pmtiles file that a module reads itself, tile by tile (listings.js); its path carries ?v=. */
export const openArchive = (path) => new pmtiles.PMTiles(new XSource(new URL(path, location.href).href, path));

export function initBooths(cfg) {
  CFG = cfg;
  BY_ID = new Map((cfg.booths?.elections || []).map((e) => [e.id, e]));
  if (cfg.booths && typeof pmtiles !== 'undefined') {
    const protocol = new pmtiles.Protocol();
    PROTOCOL = protocol;
    const none = new Set(); // archives an election does not have (catchments: false): empty tiles, no request
    if (inSession()) {
      for (const el of cfg.booths.elections || []) {
        for (const kind of ['booths', 'catchments']) {
          const path = boothTilesPath(el, kind);
          const key = new URL(path, location.href).href;
          if (kind === 'catchments' && el.catchments === false) none.add(key);
          else protocol.add(new pmtiles.PMTiles(new XSource(key, path)));
        }
      }
    }
    const tile = (params, abort) => {
      const m = /^pmtiles:\/\/(.+)\/\d+\/\d+\/\d+$/.exec(params.url);
      return m && none.has(m[1]) ? Promise.resolve({ data: new Uint8Array() }) : protocol.tile(params, abort);
    };
    maplibregl.addProtocol('pmtiles', none.size ? tile : protocol.tile);
  }
}

export const boothElections = () => CFG.booths?.elections || [];
export const electionById = (id) => BY_ID.get(id) || null;
export const boothMinZoom = () => CFG.booths?.minzoom ?? 10;

/** Elections of one state (by units.json state key), oldest first. */
export const electionsOf = (stateKey) => boothElections().filter((e) => e.state === stateKey).sort((a, b) => a.year - b.year);

/** The election an election-series lens belongs to (same prefix and year), or null. */
export function electionOfLens(lens) {
  if (!lens || lens.none || !lens.states) return null;
  return boothElections().find((e) => e.prefix && lens.id.startsWith(e.prefix) && e.year === lens.year) || null;
}

/** An election map of India whose election has no booth pins (hexagons only: no booth has an exact place). */
export const pinless = (lens) => !SCOPE.env && !!lens && !lens.none && !lens.series?.nation && !!lens.series?.coverage?.[String(lens.year)] && !electionOfLens(lens);

/**
 * The election in effect for a state key: the one on the map (election variable), else the chip
 * choice if it is in that state, else the state's latest election. null when the state has none.
 */
export function electionFor(stateKey, st, lens) {
  const onMap = electionOfLens(lens);
  if (onMap && onMap.state === stateKey) return onMap;
  const chip = electionById(st.bel);
  if (chip && chip.state === stateKey) return chip;
  const all = electionsOf(stateKey);
  return all.length ? all[all.length - 1] : null;
}

/**
 * What the booth layers show: {el, pins, catchMode} or null. Strict: pins only when switched on,
 * catchments only when Outline or Fill is chosen, whatever the variable ('' in old links = off).
 */
export function boothView(st, lens, curStateKey) {
  if (!CFG.booths) return null;
  if (pinless(lens)) return null;   // never another election's pins over this election's hexagons
  const onMap = electionOfLens(lens);
  const el = onMap || electionById(st.bel) || (curStateKey ? electionFor(curStateKey, st, lens) : null);
  if (!el) return null;
  const pins = st.pins === 'on';
  // an election without catchments (team environments: pins only) never shows them
  const catchMode = el.catchments !== false && ['line', 'fill'].includes(st.catch) ? st.catch : 'off';
  return { el, pins, catchMode, coupled: !!onMap };
}

// ---- colours -------------------------------------------------------------------------------------
/** The leading party behind a lead code at a booth. A code can stand for two partners (c.of: Karnataka 2019, INC + JD(S));
 *  one of them stood in each seat: the one with votes. votes: party id -> its votes or share there. */
function leader(el, c, votes) {
  return c?.of ? { ...c.of.map((id) => el.parties.find((p) => p.id === id)).reduce((a, b) => (votes(b.id) > votes(a.id) ? b : a)), code: c.code } : c;
}
/** The leading party at a booth from the tiles' fields: {label, color}, or undefined (no votes). */
export const leadAt = (el, p) => leader(el, el.lead.find((c) => c.code === p.lead_code), (id) => p[`${id}_pm`] ?? 0);

/** match expression on lead_code: party colours, ties grey, no votes transparent. */
export function leadExpr(el, none = NONE) {
  const m = ['match', ['get', 'lead_code']];
  const pm = (id) => ['coalesce', ['get', `${id}_pm`], 0];
  for (const c of el.lead) {
    const [a, b] = (c.of || []).map((id) => el.parties.find((p) => p.id === id));
    m.push(c.code, b ? ['case', ['>', pm(b.id), pm(a.id)], b.color, a.color] : c.color);
  }
  m.push(none);
  return m;
}

/**
 * Colour of the booth layers for a lens: the same share / margin / turnout field on the same scale
 * as the hexagons, else the leading party. sc: the map's scale ({breaks, colors}).
 * Returns {expr, kind: 'lead' | 'field', field, factor}.
 */
export function boothColour(el, lens, sc) {
  const lead = { expr: leadExpr(el), pinExpr: leadExpr(el, '#ffffff'), kind: 'lead' };
  // the leading-alliance map of this election: a pin takes the alliance of its leading party (el.lead[].side), as the
  // hexagons do; led by Others, the tiles' own alliance code tells whose smaller partner it was
  if (lens && !lens.none && lens.mode === 'value' && lens.id === `${el.prefix}bloc_lead` && electionOfLens(lens)?.id === el.id) {
    const cats = new Map(lens.series.categories.map((c) => [c.id, c]));
    const oth = cats.get('oth') || { label: 'Others', color: '#999999' };
    const small = new Map((el.bloc_lead || []).map((c) => [c.code, cats.get(c.id) || oth]));
    const by = new Map(el.lead.map((c) => [c.code, c.id === 'tie' ? c : c.id === 'oth' ? null : cats.get(c.side || c.id) || { label: c.label, color: c.color }]));
    const few = small.size ? ['match', ['get', 'bloc_lead_code'], ...[...small].flatMap(([k, c]) => [k, c.color]), oth.color] : oth.color;
    const m = ['match', ['get', 'lead_code'], ...[...by].flatMap(([k, c]) => [k, c ? c.color : few])];
    return {
      expr: [...m, NONE], pinExpr: [...m, '#ffffff'], kind: 'bloc',
      label: (p) => (by.has(p.lead_code) ? (by.get(p.lead_code) || small.get(p.bloc_lead_code) || oth).label : null),
    };
  }
  if (!lens || lens.none || lens.mode !== 'value' || lens.density || !sc || sc.cat || !electionOfLens(lens) || electionOfLens(lens).id !== el.id) return lead;
  const bare = lens.id.slice(el.prefix.length);
  let field = null; let factor = 1000;
  if (bare === 'turnout_share') field = el.fields.booths.includes('turnout_pm') ? 'turnout_pm' : null;
  else if (bare.endsWith('_share')) field = `${bare.slice(0, -6)}_pm`;
  else if (lens.series.diverging && bare.endsWith('_margin_pp')) { field = 'margin_pm'; factor = 10; }
  // pins only (no catchment layer since 12 Dec 2026): the pins alone need the field; team environments' pins
  // (pin_src) keep their lead colours, as before
  const has = (f) => el.fields.booths.includes(f) && (el.fields.catchments.includes(f) || (el.catchments === false && !el.pin_src));
  // a layer may spell a party's stem otherwise than the series (jd_s_pm for ka_ge_jds_share): match without underscores
  if (field === 'others_pm' && !has(field) && has('oth_pm')) field = 'oth_pm'; // Bihar 2025: 'others' on the hexagons, 'oth' in the pins
  if (field && !has(field)) field = el.fields.booths.find((f) => f.replace(/_/g, '') === field.replace(/_/g, '') && has(f)) || field;
  if (!field || !has(field)) return lead;
  // Others incl. NOTA on the hexagons (the wide layout), NOTA apart in the layer: the pins add it back
  const plus = field === 'oth_pm' && /incl\. NOTA/.test(lens.series?.label || lens.label || '') && has('nota_pm') ? 'nota_pm' : null;
  const raw = plus ? ['+', ['get', field], ['coalesce', ['get', plus], 0]] : ['get', field];
  const value = ['/', raw, field === 'margin_pm' ? factor * marginSign(el, lens) : factor];
  // one class (every value in view the same, e.g. a party that did not stand here): one colour
  const step = sc.breaks.length ? ['step', value, sc.colors[0]] : sc.colors[0];
  sc.breaks.forEach((b, i) => step.push(b, sc.colors[i + 1]));
  return {
    expr: ['case', ['has', field], step, NONE],
    pinExpr: ['case', ['has', field], step, '#ffffff'],
    kind: 'field', field, plus, factor: field === 'margin_pm' ? factor * marginSign(el, lens) : factor,
  };
}

/** The two sides of an election's tile margin ("UDF - LDF": first minus second), as labels. Party names may hold
 * brackets ("AITC - CPI(M)"); the sides are split at the first " - ". */
const marginSides = (el) => (/^(.+?) - (.+)$/.exec(el.margin || '') || []).slice(1).map((s) => s.trim());

/** A margin side's label as a series stem ("CPI(M)" → cpi_m, "BJP+" → bjp_plus), as in the tiles' columns. */
const stemOf = (label) => label.toLowerCase().replace(/\+$/, '_plus').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** −1 when the hexagon margin on the map runs the other way than the tiles' ("Margin, LDF − UDF" vs "UDF - LDF").
 * Matched on the series id (<prefix><a>_<b>_margin_pp), which display names (e.g. "Democratic Front" for UPA) never
 * change; the label is the fallback for series without that id form. */
export function marginSign(el, lens) {
  const [a, b] = marginSides(el);
  if (!a) return 1;
  const id = lens?.series?.id || lens?.id || '';
  const pre = el.prefix || '';
  if (pre && id.startsWith(pre) && id.endsWith('_margin_pp')) {
    const pair = id.slice(pre.length, -'_margin_pp'.length);
    const [sa, sb] = [stemOf(a), stemOf(b)];
    if (pair === `${sb}_${sa}`) return -1;
    if (pair === `${sa}_${sb}`) return 1;
  }
  const m = /^Margin, (.+) − (.+)$/.exec(lens?.series?.label || '');
  return m && m[1] === b && m[2] === a ? -1 : 1;
}

// ---- detail files (per AC, loaded on click) ------------------------------------------------------
const pad3 = (n) => String(n).padStart(3, '0');

/** Booth and location rows of one AC of an election, as objects keyed by uid / loc. */
export function detailFor(el, acNo) {
  const key = `${el.id}/${acNo}`;
  if (!details.has(key)) {
    details.set(key, xfetch(`${base(el.shard)}data/booths/${el.id}/ac_${pad3(acNo)}.json?v=${el.v}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j) return null;
      const rows = (fields, data) => data.map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i]])));
      const booths = rows(j.booth_fields, j.booths);
      const locs = rows(j.location_fields, j.locations);
      const areas = new Map((j.areas || []).map(([loc, a1, a0]) => [loc, [a1, a0]]));
      return {
        ...j,
        booth: new Map(booths.map((b) => [b.uid, b])),
        loc: new Map(locs.map((l) => [l.loc, l])),
        boothsAt: (loc) => booths.filter((b) => b.loc === loc),
        area: (loc) => areas.get(loc) || null,
      };
    }).catch(() => null));
  }
  return details.get(key);
}

/**
 * A booth by AC number and booth number as printed ('106A'; spaces and case ignored), from the AC's detail file:
 * {el, uid, ac, booth, loc, lon, lat} (lon/lat null for a booth without a pin), or null when there is no such booth.
 * With it a booth-number search can select the booth (act.selectBooth(el, 'b', uid, ac)) and fly to its pin.
 */
export async function findBooth(el, acNo, boothNo) {
  const d = el ? await detailFor(el, acNo) : null;
  if (!d) return null;
  const k = (x) => String(x).replace(/\s+/g, '').toUpperCase();
  const want = k(boothNo);
  const b = [...d.booth.values()].find((x) => k(x.booth) === want);
  if (!b) return null;
  const l = b.loc != null ? d.loc.get(b.loc) : null;
  return { el: el.id, uid: b.uid, ac: d.ac_no, booth: b.booth, loc: b.loc ?? null, lon: l?.lon ?? null, lat: l?.lat ?? null };
}

/** Votes per lead category, the leading one (or 'tie') and the bloc margin for a booth/location row. */
export function resultOf(el, row) {
  const v = (p) => row[p] ?? 0;
  // a party has its own column (cpi_m, jd_s); an alliance bucket without one (inc_jds, bjp_jds) sums its parties'
  const own = (id) => (id in row ? v(id) : id.split('_').reduce((t, p) => t + v(p), 0));
  const cats = el.lead.filter((c) => c.id !== 'tie').map((c) => ({ ...c, votes: own(c.id) }));
  const total = row.votes ?? 0;
  const sorted = [...cats].sort((a, b) => b.votes - a.votes);
  let lead = null;
  if (total > 0 && sorted.length) lead = sorted.length > 1 && sorted[0].votes === sorted[1].votes ? el.lead.find((c) => c.id === 'tie') : sorted[0];
  const side = (re) => cats.find((c) => re.test(c.id));
  const a = side(/^(bjp|nda)/); const b = side(/^(inc|mgb)/);
  if (el.fields.booths.includes('src') && !el.pin_src) { // new-layout elections: the tiles' own pair (alliances where there are any); pin_src: a team environment's pin source (team / india_hex), not that layout
    const col = (label) => { const k = label.toLowerCase().replace(/\+$/, '_plus').replace(/[^a-z0-9]+/g, '_').replace(/_$/, ''); return [`bloc_${k}`, k].find((c) => c in row); };
    const [A, B] = marginSides(el);
    const [x, y] = A ? [col(A), col(B)] : [];
    return { cats, lead, total, margin: total > 0 && x && y ? ((v(x) - v(y)) / total) * 100 : null, marginLabel: A ? `${A} − ${B}` : '' };
  }
  const margin = total > 0 && a && b ? ((a.votes - b.votes) / total) * 100 : null;
  return { cats, lead: leader(el, lead, v), margin, total };
}
