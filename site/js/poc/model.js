// Karnataka POC (team environment): what its map bar, topic cards and stories work with, read from the
// environment's config and nothing else.
//   topics     cfg.guide.topics (kapoc_ui.json, passed in by the POC build), else one per config group
//   elections  every election with official results (config "results") in time order; for each house,
//              year and party the series that shows it: seats (official winner), vote share (hexagon
//              estimate where there is one, else the official seat share) and swing (the same hexagon
//              series between this election and the house's previous one)
import { allSeries, seriesById } from '../lens.js';

const HOUSE = { VS: 'ae', LS: 'ge' };
export const HOUSE_NAME = { ae: 'Assembly', ge: 'Lok Sabha' };
const OTHERS = 'Others';

let M = null;
export const model = () => M;

const isElection = (s) => s?.menu?.[0] === 'Elections';
/** "<party> vote share" (with "(incl. NOTA)" for Others): the party, or null for blocs, NOTA and the like. */
function partyOf(label) {
  const m = /^(.+?) vote share(?: \((incl|excl)\. NOTA\))?$/.exec(label || '');
  if (!m || /[+]/.test(m[1]) || m[1] === 'NOTA' || m[2] === 'excl') return null;
  return m[1];
}
const hexYears = (s) => new Set(Object.values(s.res_years || {}).flat());

export function buildModel(cfg) {
  const R = cfg.results || { elections: [], prefixes: {} };
  const prefix = {};
  for (const [p, v] of Object.entries(R.prefixes || {})) if (HOUSE[v.house]) prefix[HOUSE[v.house]] = p;
  const houseOfId = (id) => Object.keys(prefix).find((h) => id.startsWith(prefix[h])) || null;

  // hexagon vote share series of each house's own list (Elections > state > house), by party
  const hexShare = { ae: new Map(), ge: new Map() };
  for (const s of allSeries()) {
    if (s.results || s.unit_levels || !isElection(s) || s.menu.length !== 3 || s.format !== 'pct') continue;
    const h = houseOfId(s.id);
    const p = h && partyOf(s.label);
    if (p && !hexShare[h].has(p)) hexShare[h].set(p, s);
  }

  // elections: the official ones, plus any year that only the hexagon series have
  const list = (R.elections || []).filter((e) => HOUSE[e.house]).map((e) => ({ key: e.key, house: HOUSE[e.house], year: e.year, el: e }));
  for (const h of ['ae', 'ge']) {
    const ys = new Set([...hexShare[h].values()].flatMap((s) => s.years || []));
    for (const y of ys) if (!list.some((e) => e.house === h && e.year === y)) list.push({ key: null, house: h, year: y, el: null });
  }
  list.sort((a, b) => a.year - b.year || (a.house === 'ae' ? -1 : 1));
  list.forEach((e, i) => {
    e.i = i;
    e.label = `${HOUSE_NAME[e.house]} ${e.year}`;
    e.short = `${e.house === 'ae' ? 'AS' : 'LS'} ${e.year}`;
    e.prev = [...list.slice(0, i)].reverse().find((x) => x.house === e.house) || null;
    e.seats = e.key && seriesById(`r_${e.key}_win`) ? `r_${e.key}_win` : null;
    // official seat shares of this election, by party (results series, blocs left out)
    e.official = new Map();
    for (const s of allSeries()) {
      if (s.results !== e.key || !e.key || /_bloc/.test(s.id)) continue;
      const p = partyOf(s.label);
      if (p) e.official.set(p, s);
    }
    e.hex = [...hexShare[e.house].values()].some((s) => (s.years || []).includes(e.year) && hexYears(s).has(e.year));
  });

  // parties: the hexagon ones in their order, then the official-only ones, Others last
  const parties = [];
  const add = (p) => { if (p && !parties.includes(p)) parties.push(p); };
  for (const h of ['ae', 'ge']) for (const p of hexShare[h].keys()) add(p);
  for (const e of list) for (const p of e.official.keys()) add(p);
  parties.sort((a, b) => (a === OTHERS) - (b === OTHERS));

  M = { cfg, list, parties, prefix, hexShare, houseOfId, topics: firstTopics(topics(cfg)) };
  return M;
}

/** The series (and year, start year) that show a party in an election, by view; null when there is none. */
export function seriesFor(e, party, view) {
  if (!e) return null;
  if (view === 'seats') return e.seats ? { id: e.seats, year: e.year } : null;
  const hs = M.hexShare[e.house].get(party);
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
  if (e && p && M.hexShare[h].get(p) === s) {
    if (lens.mode === 'change') return lens.from === e.prev?.year ? { e, party: p, view: 'swing' } : { e, party: p };
    return { e, party: p, view: 'share' };
  }
  return e ? { e } : null;
}

// ---- topics --------------------------------------------------------------------------------------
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
  for (const g of cfg.groups || []) {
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

/** The topic a variable belongs to: the first that lists it, else the one of its group (elections: the Elections one). */
export function topicOf(id) {
  if (!M) return null;
  const s = seriesById(id);
  if (!s) return null;
  if (isElection(s)) return M.topics.find((t) => t.elections) || null;
  return M.topics.find((t) => !t.elections && t.vars.includes(id)) || M.topics.find((t) => t.group === s.group) || null;
}
