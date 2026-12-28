// What the map bar, topic cards, politics cards and stories work with, read from the config and nothing else.
// A team environment covers one state, so its model is built once. India's follows the state in view (setState):
// the elections, parties and election topics are that state's; with no state in view there are none.
//   topics     cfg.guide.topics (kapoc_ui.json, passed in by the POC build), else one per config group
//   elections  every election with official results (config "results") in time order; for each house,
//              year and party the series that shows it: seats (official winner), vote share (hexagon
//              estimate where there is one, else the official seat share) and swing (the same hexagon
//              series between this election and the house's previous one)
import { allSeries, seriesById } from '../lens.js';
import { SCOPE } from '../data/env.js';
import { units } from '../data/units.js';

const HOUSE = { VS: 'ae', LS: 'ge' };
/** The house as the website writes it, in texts and in the variables' menus alike (data/wording.js renames the menus' "Assembly"). */
export const HOUSE_NAME = { ae: 'Vidhan Sabha', ge: 'Lok Sabha' };
const OTHERS = 'Others';

let M = null;
export const model = () => M;
/** India: many states, one in view at a time. */
export const many = () => !SCOPE.env;
/** India: put a state's elections in the model (a units.json state, or null for none); true when that changed it. */
export function setState(u) {
  if (!many() || (M.state?.id ?? null) === (u?.id ?? null)) return false;
  buildModel(M.cfg, u || null);
  return true;
}

/** A state formed out of another, whose earlier elections were held in the undivided state. */
const FORMED_FROM = { TELANGANA: 'ANDHRA PRADESH', LADAKH: 'JAMMU & KASHMIR' };
/** India: an election is a state's when held in it, or in the undivided state it was formed from (never the other way round). */
export const heldIn = (e, key) => e.state === key || (!!FORMED_FROM[key] && e.state === FORMED_FROM[key] && (e.states || []).includes(key));

/** The state id whose elections a unit votes in. One Assembly seat of Telangana lies in the units under Andhra Pradesh.
 *  Several places read as one: the state they share, or -1 (then only what all of India votes in together: Lok Sabha). */
export function homeState(level, u) {
  if (u.combo) { const [a, ...more] = u.ids.map((id) => homeState(level, units()[level][id])); return more.every((x) => x === a) ? a : -1; }
  if (level === 'state') return u.id;
  if (level === 'ac' && u.name === 'Bhadrachalam (ST)') return units().state.find((s) => s.key === 'TELANGANA')?.id ?? u.st;
  return u.st;
}

const isElection = (s) => s?.menu?.[0] === 'Elections';
/** "<party> vote share" (with "(incl. NOTA)" for Others): the party, or null for blocs, NOTA and the like. */
export function partyOf(label) {
  const m = /^(.+?) vote share(?: \((incl|excl)\. NOTA\))?$/.exec(label || '');
  if (!m || /[+]/.test(m[1]) || m[1] === 'NOTA' || m[2] === 'excl') return null;
  return m[1];
}

const MENU_HOUSE = { Assembly: 'ae', 'Vidhan Sabha': 'ae', 'Lok Sabha': 'ge' };
export function buildModel(cfg, state = null) {
  const R = cfg.results || { elections: [], prefixes: {} };
  const all = many();
  const here = (s) => !all || (!!state && (s.states || []).includes(state.key));
  const prefixes = {}; // house -> how its hexagon series begin: one set, or two (Bihar Assembly: 2010 to 2020 by party, br_vs_; 2025 by alliance, br_ae_)
  const know = (h, p) => { const l = (prefixes[h] ||= []); if (!l.includes(p)) l.push(p); };
  if (!all) for (const [p, v] of Object.entries(R.prefixes || {})) if (HOUSE[v.house]) prefixes[HOUSE[v.house]] = [p];
  // India: a state's hexagon elections say their house in their menu (Elections > state > house)
  if (all && state) {
    for (const s of allSeries()) {
      if (s.results || s.nation || !isElection(s) || s.menu.length !== 3 || !here(s)) continue; // nation: the all-India layers
      const h = MENU_HOUSE[s.menu[2]];
      const p = /^[a-z]{2}_(?:[ag]e|vs)_/.exec(s.id)?.[0];
      if (h && p) know(h, p);
    }
    for (const l of Object.values(prefixes)) l.sort((a, b) => /_vs_$/.test(a) - /_vs_$/.test(b));
  }
  const prefix = Object.fromEntries(Object.entries(prefixes).map(([h, l]) => [h, l[0]]));
  const prefixOfId = (id) => Object.values(prefixes).flat().find((p) => id.startsWith(p)) || null;
  const houseOfId = (id) => Object.keys(prefixes).find((h) => prefixes[h].some((p) => id.startsWith(p))) || null;

  // hexagon vote share series of each house's own list (Elections > state > house), by party: one, or one for each set of series
  const hexShare = { ae: new Map(), ge: new Map() };
  for (const s of allSeries()) {
    if (s.results || s.nation || s.unit_levels || !isElection(s) || s.menu.length !== 3 || s.format !== 'pct' || !here(s) || (all && /_bloc_/.test(s.id))) continue;
    const h = houseOfId(s.id);
    const p = h && partyOf(s.label);
    if (!p) continue;
    const l = hexShare[h].get(p);
    if (!l) hexShare[h].set(p, [s]);
    else if (!l.some((x) => prefixOfId(x.id) === prefixOfId(s.id))) l.push(s);
  }

  // elections: the official ones, plus any year that only the hexagon series have
  const list = (R.elections || []).filter((e) => HOUSE[e.house] && (!all || (state && heldIn(e, state.key)))).map((e) => ({ key: e.key, house: HOUSE[e.house], year: e.year, el: e }));
  for (const h of ['ae', 'ge']) {
    const ys = new Set([...hexShare[h].values()].flat().flatMap((s) => s.years || []));
    for (const y of ys) if (!list.some((e) => e.house === h && e.year === y)) list.push({ key: null, house: h, year: y, el: null });
  }
  list.sort((a, b) => a.year - b.year || (a.house === 'ae' ? -1 : 1));
  list.forEach((e, i) => {
    e.i = i;
    e.label = `${HOUSE_NAME[e.house]} ${e.year}`;
    e.short = `${e.house === 'ae' ? 'VS' : 'LS'} ${e.year}`;
    e.prev = [...list.slice(0, i)].reverse().find((x) => x.house === e.house) || null;
    e.seats = e.key && seriesById(`r_${e.key}_win`) ? `r_${e.key}_win` : null;
    // official seat shares of this election, by party (results series, blocs left out)
    e.official = new Map();
    for (const s of allSeries()) {
      if (s.results !== e.key || !e.key || /_bloc/.test(s.id)) continue;
      const p = partyOf(s.label);
      if (p) e.official.set(p, s);
    }
  });

  // parties: the hexagon ones in their order, then the official-only ones, Others last
  const parties = [];
  const add = (p) => { if (p && !parties.includes(p)) parties.push(p); };
  for (const h of ['ae', 'ge']) for (const p of hexShare[h].keys()) add(p);
  for (const e of list) for (const p of e.official.keys()) add(p);
  parties.sort((a, b) => (a === OTHERS) - (b === OTHERS));

  M = { cfg, state, list, parties, prefix, prefixes, hexShare, houseOfId, prefixOfId, topics: [] };
  M.topics = firstTopics(topics(cfg));
  if (all) for (const t of M.topics) if (t.elections) t.vars = electionVars();
  return M;
}

/** India: the measures of the state's hexagon elections besides the parties' shares, Assembly first. */
function electionVars() {
  const want = ['lead', 'bloc_lead', 'margin_pp', 'votes', 'nota_share', 'booths'];
  return ['ae', 'ge'].flatMap((h) => M.prefixes[h] || []).flatMap((pre) => {
    const ss = allSeries().filter((s) => !s.results && s.id.startsWith(pre));
    return want.map((w) => ss.find((s) => s.id === pre + w) || (w === 'margin_pp' ? ss.find((s) => s.id.endsWith(w)) : null)).filter(Boolean).map((s) => s.id);
  });
}

/** The hexagon vote share series of a party for an election: the one that has its year, else the first; undefined without any. */
export const shareOf = (e, party) => { const l = M.hexShare[e.house].get(party) || []; return l.find((s) => (s.years || []).includes(e.year)) || l[0]; };

/** The same measure as series `id`, in election `e` (e.g. Leading party of the Vidhan Sabha for the Lok Sabha); null when it
 *  has none. Leading alliance in an election without alliances: its leading party. */
export function sameIn(id, e) {
  const from = M.prefixOfId(id);
  if (!from) return null;
  const at = (what) => (M.prefixes[e.house] || []).map((p) => seriesById(p + what)).find((s) => s && (s.years || []).includes(e.year)) || null;
  const what = id.slice(from.length);
  return at(what) || (what === 'bloc_lead' ? at('lead') : null);
}

/** The series (and year, start year) that show a party in an election, by view; null when there is none. */
export function seriesFor(e, party, view) {
  if (!e) return null;
  if (view === 'seats') return e.seats ? { id: e.seats, year: e.year } : null;
  const hs = shareOf(e, party);
  if (view === 'swing') {
    const from = e.prev?.year;
    return hs && from != null && hs.years.includes(e.year) && hs.years.includes(from) ? { id: hs.id, year: e.year, from, mode: 'change' } : null;
  }
  if (hs && hs.years.includes(e.year)) return { id: hs.id, year: e.year, mode: 'value' };
  const os = e.official.get(party);
  return os ? { id: os.id, year: e.year, mode: 'value' } : null;
}

/** Parties with a vote share in an election. */
export const partiesIn = (e) => M.parties.filter((p) => seriesFor(e, p, 'share'));

/**
 * What the map shows, read as the bar's terms: {e, party, view} for seats, a party's share or swing; {e} for
 * another series of an election (turnout, margin...); null for anything else.
 */
export function readLens(lens) {
  if (!M || !lens || lens.none) return null;
  const s = lens.series;
  if (s.results) {
    const e = M.list.find((x) => x.key === s.results);
    if (!e) return null;
    if (s.id === e.seats) return { e, view: 'seats' };
    const p = partyOf(s.label);
    return p && e.official.get(p) === s ? { e, party: p, view: 'share' } : { e };
  }
  const h = M.houseOfId(s.id);
  if (!h || !isElection(s)) return null;
  const e = M.list.find((x) => x.house === h && x.year === lens.year) || null;
  const p = partyOf(s.label);
  if (e && p && shareOf(e, p) === s) {
    if (lens.mode === 'change') return lens.from === e.prev?.year ? { e, party: p, view: 'swing' } : { e, party: p };
    return { e, party: p, view: 'share' };
  }
  return e ? { e } : null;
}

// ---- topics --------------------------------------------------------------------------------------
const POC_ORDER = ['People', 'Economy', 'Built environment', 'Land cover', 'Commerce', 'Places', 'Property', 'Forest',
  'Facilities and services', 'Villages', 'Connectivity'];
/**
 * Topic cards and the map bar's topics: kapoc_ui.json's when the config has them ({title, group, vars, elections}),
 * else one per config group (election groups merged into one Elections topic), its featured variables first.
 */
function topics(cfg) {
  const all = allSeries().filter((s) => !s.results);
  const own = cfg.guide?.topics;
  if (Array.isArray(own) && own.length) {
    return own.map((t) => ({ ...t, vars: (t.vars || []).filter((id) => seriesById(id)), n: groupSize(t) }));
  }
  const out = [];
  let el = null;
  // India and any environment without its own list: the groups in the Karnataka POC's topic order (kapoc_ui.json),
  // where India's Places sit in the POC's Commerce place; a group the POC has not named keeps its own order after them
  const at = (g) => { const i = POC_ORDER.indexOf(g); return i < 0 ? POC_ORDER.length : i; };
  const groups = (cfg.groups || []).map((g, i) => [g, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([g]) => g);
  for (const g of groups) {
    const ss = all.filter((s) => s.group === g);
    if (!ss.length) continue;
    if (ss.every(isElection)) {
      if (!el) { el = { title: 'Elections', elections: true, group: 'Elections', vars: [] }; out.push(el); }
      continue;
    }
    const feat = (cfg.featured || []).filter((id) => ss.some((s) => s.id === id));
    const vars = [...new Set([...feat, ...ss.map((s) => s.id)])].slice(0, 5);
    out.push({ title: g, group: g, vars });
  }
  for (const t of out) t.n = groupSize(t);
  return out;
}
/** Elections, People and Economy first, the others in their own order (topic cards and the map bar's list alike). */
function firstTopics(ts) {
  const rank = (x) => (x.elections ? 0 : /^people$/i.test(x.title || x.group || '') ? 1 : /^economy$/i.test(x.title || x.group || '') ? 2 : 3);
  return ts.map((x, i) => [x, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([x]) => x);
}
function groupSize(t) {
  if (t.elections) return allSeries().filter((s) => isElection(s) && !s.results).length;
  return allSeries().filter((s) => s.group === t.group).length;
}
