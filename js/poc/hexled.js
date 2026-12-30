// "Hexagons led" (politics panel): how many hexagons of a place each party, or each alliance, leads in an election.
//   states, districts, Lok Sabha seats, Vidhan Sabha seats (H7 and H8) and all India (2014, 2019, 2024)
//   two switches: H6 | H7 | H8 and Parties | Alliances. They are the map's own (owner, 25 Dec 2026: everything in step): a
//   click changes the hexagon size, or puts "Leading party" or "Leading alliance" of this election on the map, and a
//   change on the map changes the card. The card keeps no choice of its own.
//   an alliance is the sum of its parties, and its line opens to them
// Data: data/results/<election>/hexled.json (pipeline/hexled.py, which describes it), named in config.json as the election's
// files.hexled (an election without an official result here: results.hexled_only) and, for all India,
// results.hexled_india[year]; a team's page has the form of before ("v": 1), without the parties of an alliance. `read` makes
// one form of them. The total is always every hexagon of the place, so the lines add up to it.
import { units, LEVEL_FIELD } from '../data/units.js';
import { cellSet } from '../data/hexstore.js';
import { allSeries, lensOf, markOf, resAvailable } from '../lens.js';
import { esc, escName } from '../scales.js';
import { load } from '../ui/results.js';
import { nationalOf, slug } from '../data/alliances.js';
import { model, heldIn, homeState, HOUSE_NAME } from './model.js';

const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const RES = [6, 7, 8];
const KM2 = { 6: '36', 7: '5', 8: '0.7' };
const TOP = 8;       // parties listed before "Show all"
const OTHERS = new Set(['oth', 'others']); // the id of "Others" in India's and in a team's layers
const PATIENCE = 350; // ms the panel waits for the file before it shows the rest with a placeholder
let CTX = null;
let FOLD = null;     // {open(id, dflt), keep(id, open)}: the panel's memory for the visit
let lastH = 0;       // height of the last block: a placeholder takes as much room
const files = new Map(); // path -> the file, or null when it could not be loaded
const asked = new Map(); // question id -> question (the block on show names its own)

const n = (x) => Math.round(x).toLocaleString('en-IN');
const U = () => units();

export function initHexled(ctx, box, fold) {
  CTX = ctx;
  FOLD = fold;
  box.addEventListener('click', onClick);
  // the map says nothing when its Auto setting draws another hexagon size: look at each frame (one comparison)
  let seen;
  ctx.view.map.on('render', () => { if (ctx.rt.shownRes !== seen) { seen = ctx.rt.shownRes; follow(); } });
  ctx.S.on(['res', 'var', 'year'], follow);
}

// ---- what to show ---------------------------------------------------------------------------------------
/** The hexagon layers of an election (they say whether it has a hexagon map, and carry a year's mark such as 2013*). */
const maps = new WeakMap();
function layersOf(e) {
  if (!maps.has(e)) {
    const st = model().state?.key || U().state[0]?.key;
    maps.set(e, allSeries().filter((s) => !s.results && !s.nation && !s.unit_levels && s.menu?.[0] === 'Elections' && s.menu[2] === HOUSE_NAME[e.house]
      && (s.states || []).includes(st) && (s.years || []).includes(e.year)));
  }
  return maps.get(e);
}

/** An election with a hexagon map but no official result here (results.hexled_only: "as_ge2024" -> its file). */
function hexOnly(e) {
  const p = model().prefix[e.house];
  return p ? CTX.cfg.results?.hexled_only?.[`${p.replace(/_$/, '')}${e.year}`] : '';
}

/** The question the block answers for a place in an election; null when it stays out (settings from before these counts). */
export function ask(e, level, id, ids = null) {
  const path = e?.el?.files?.hexled || hexOnly(e) || '';
  const on = layersOf(e);
  if (id == null || (!path && on.length)) return null;
  const s = on.find((x) => markOf(x, e.year));
  return keep({ path, level, id, ids, year: e.year, on, mark: markOf(s, e.year), markNote: s?.mark_note || '' });
}

/** Several places read as one, of several states, in a Lok Sabha year: the files of their states put together. */
export function askSeveral(year, level, id, ids) {
  if (!CTX.cfg.results?.hexled_india?.[String(year)]) return null;
  return keep({ path: `several|${year}|${level}|${id}`, several: true, level, id, ids, year, mark: '', markNote: '' });
}
/** One file for them in the form of all India's: parties joined by name, alliances by their national front. A place whose state
 *  has no hexagon map that year has its hexagons in "States without a booth map". */
async function gather(q) {
  const R = CTX.cfg.results;
  const parties = new Map(); const blocs = new Map(); const missing = new Set();
  const at = (m, k, make) => { if (!m.has(k)) m.set(k, make()); return m.get(k); };
  const rows = Object.fromEntries(RES.map((r) => [r, { n: [0, 0, 0, 0], led: new Map(), of: new Map(), none: 0, on: false }]));
  const byState = new Map();
  for (const id of q.ids) at(byState, homeState(q.level, U()[q.level][id]), () => []).push(id);
  await Promise.all([...byState].map(async ([st, ids]) => {
    const { key } = U().state[st];
    const el = R.elections.find((e) => e.house === 'LS' && e.year === q.year && heldIn(e, key) && e.files?.hexled);
    const only = !el && Object.entries(R.hexled_only || {}).find(([k]) => k === `${allSeries().find((s) => s.states?.length === 1 && s.states[0] === key && /^[a-z]{2}_ge_/.test(s.id))?.id.slice(0, 2)}_ge${q.year}`)?.[1];
    const f = el || only ? await load({ files: { hexled: el?.files.hexled || only } }, 'hexled') : null;
    const none = {};
    if (!f?.r) { // its hexagons, counted from the grid
      missing.add(st);
      const us = ids.map((id) => U()[q.level][id]);
      await Promise.all(RES.map(async (r) => { none[r] = r === 8 ? us.reduce((a, u) => a + (u.h8 || 0), 0) : (await cellSet(r, us.map((u) => u.bbox), { filter: { field: LEVEL_FIELD[q.level], ids }, places: false })).n; }));
    }
    return { st, ids, f, none };
  })).then((xs) => { // in the order of the states, so the lists are the same each time
    for (const { ids, f, none } of xs.sort((a, b) => a.st - b.st)) {
      for (const r of RES) {
        const T = rows[r];
        if (!f?.r) { T.none += none[r]; T.n[0] += none[r]; if (none[r]) T.on = true; continue; }
        for (const id of ids) {
          const row = f.r[r]?.[q.level]?.[String(id)];
          if (!row) continue;
          T.on = true;
          for (let i = 0; i < 4; i++) T.n[i] += row[i] || 0;
          const names = f.p.map(([, label, colour]) => { const k = label.toUpperCase(); at(parties, k, () => [slug(label), label, colour]); return k; });
          row[4].forEach((x, i) => T.led.set(names[i], (T.led.get(names[i]) || 0) + x));
          const list = f.b || f.p.map(([pid, label, colour], i) => [pid, label, colour, [i]]);
          const few = row[5] || [];
          list.forEach(([bid, label, colour, ps], i) => {
            const b = nationalOf(CTX.cfg, f.key, bid, label);
            const B = at(blocs, b.id, () => ({ id: b.id, label: b.label, colour, of: new Set() }));
            const S = at(T.of, b.id, () => new Map());
            for (const j of ps) { B.of.add(names[j]); S.set(names[j], (S.get(names[j]) || 0) + (row[4][j] || 0)); }
            const extra = bid === 'oth' ? -few.reduce((a, x) => a + x, 0) : few[i] || 0;
            S.set('', (S.get('') || 0) + extra);
          });
        }
      }
    }
  });
  const ps = [...parties.keys()];
  const bs = [...blocs.values()].map((b) => ({ ...b, of: [...b.of] }));
  const r = {};
  for (const k of RES) {
    const T = rows[k];
    if (!T.on) continue;
    r[k] = { [q.level]: { [String(q.id)]: [...T.n, ps.map((p) => T.led.get(p) || 0), bs.map((b) => { const S = T.of.get(b.id); return [...b.of.map((p) => S?.get(p) || 0), S?.get('') || 0]; }), T.none] } };
  }
  return { v: 2, key: `in_ge${q.year}`, year: q.year, p: ps.map((p) => parties.get(p)), b: bs.map((b) => [b.id, b.label, b.colour, b.of.map((p) => ps.indexOf(p))]), r, missing: [...missing] };
}

/** All India in a Lok Sabha year. */
export function askIndia(year) {
  const path = CTX.cfg.results?.hexled_india?.[String(year)];
  return path ? keep({ path, level: 'india', id: 0, year, mark: '', markNote: '' }) : null;
}

function keep(q) {
  q.key = `${q.path}|${q.level}|${q.id}|${q.year}`;
  asked.set(q.key, q);
  return q;
}

const fetchFile = (q) => (q.several ? gather(q).catch((x) => { console.error(x); return null; }) : load({ files: { hexled: q.path } }, 'hexled')).then((f) => { files.set(q.path, f?.r ? f : null); });
const later = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
/** Resolves when the block can be drawn: at once for a file read before, else when it is here or the wait is over. */
export const ready = (q) => (!q?.path || files.has(q.path) ? Promise.resolve() : Promise.race([fetchFile(q), later(PATIENCE)]));

/** The hexagon size on the map; with no hexagons on it, the size it would draw for this place. */
function mapRes(q) {
  const st = CTX.S.get();
  const shown = CTX.rt.shownRes;
  if (RES.includes(st.res)) return shown && !resAvailable(lensOf(st), st.res) ? shown : st.res;
  if (st.res !== 'off' && RES.includes(shown)) return shown;
  if (q.level === 'india') return 6;
  const h8 = U()[q.level][q.id]?.h8 || 0;
  return [8, 7].find((r) => h8 / 7 ** (8 - r) <= (CTX.cfg.hex.auto_max_cells || 90000)) || 6;
}

/** Parties or alliances: what the map shows; the only one there is where an election has one. */
function kindOf(f) {
  if (f.k) return f.k;
  if (!f.b || !f.p) return f.b ? 'b' : 'p';
  const lens = lensOf(CTX.S.get());
  return !lens.none && isAlliances(lens.series, lens.year, f) ? 'b' : 'p';
}
/** Is it a layer of alliances? By its name, else (a team's) by its list: more alliances that are no party ("bjp_jds") than
 *  parties that are no alliance. */
function isAlliances(s, year, f) {
  if (/(^|_)bloc(_|$)/.test(s.id)) return true;
  if (!f.b || !f.p) return !f.p; // a list of one kind only (a team's Vidhan Sabha elections: parties)
  if (f.v > 1) return false;
  const only = (xs, ys) => xs.map(([id]) => id).filter((id) => !OTHERS.has(id) && !ys.some(([y]) => y === id));
  const own = only(f.b, f.p);
  const cats = (s.categories || []).filter((c) => (c.years || []).includes(year));
  const has = (ids) => cats.filter((c) => ids.includes(c.id)).length;
  return own.some((id) => s.id.includes(`_${id}_`)) || has(own) > has(only(f.p, f.b));
}

/** The map layer the card counts: "Leading party" or "Leading alliance" of its election. */
function layerOf(q, f, kind) {
  if (q.level === 'india' || q.several) return allSeries().find((s) => s.nation && s.id === (kind === 'p' ? 'in_ge_lead' : 'in_ge_bloc_lead') && s.years.includes(q.year));
  const lead = q.on.filter((s) => s.type === 'categorical' && s.menu.length === 3);
  return f.k ? lead[0] : lead.find((s) => isAlliances(s, q.year, f) === (kind === 'b'));
}

/** Put a hexagon size, or parties or alliances, on the map; the card follows it. */
function toMap(q, { res = null, kind = null }) {
  const f = files.get(q.path);
  const s = f && layerOf(q, f, kind || kindOf(f));
  const st = CTX.S.get();
  const lens = lensOf(st);
  // seats have no hexagons, and some variables none of this size: a hexagon size then brings the layer that is counted here
  if (s && (kind || lens.series?.unit_levels || (res && !resAvailable(lens, res))) && (st.var !== s.id || st.mode !== 'value')) CTX.act.pickVar(s.id);
  // a size asks for hexagons: they take the place of the areas (areas.js), which have no size
  CTX.S.set({ ...(res ? { res, ...(st.areas ? { areas: '', area: null } : {}) } : {}), ...(s && CTX.S.get().var === s.id ? { year: q.year } : {}) });
}

// ---- drawing --------------------------------------------------------------------------------------------
/** The block as HTML, '' for no question. A file still on its way: a placeholder that fills itself. */
export function card(q) {
  if (!q) return '';
  if (q.path && !files.has(q.path)) fetchFile(q).then(() => paint(q.key));
  const [html, r, k] = inner(q);
  const wait = q.path && !files.has(q.path);
  return `<section class="pr-card pr-hl" id="pocHexled" data-hl="${esc(q.key)}" data-r="${r}" data-k="${k}" aria-label="Hexagons led"${wait ? ` aria-busy="true" style="min-height:${lastH || 300}px"` : ''}>${html}</section>`;
}

const head = (q, right = '') => `<div class="pr-h hl-h"><span>Hexagons led${esc(q.mark)}</span>${right}</div>`;
const line = (t) => `<p class="pr-none hl-msg">${t}</p>`;

/** [HTML, hexagon size, kind] of a question's block. */
function inner(q) {
  if (!q.path) return [`${head(q)}${line('No hexagon map for this election.')}`, '', ''];
  if (!files.has(q.path)) return [`${head(q)}<div class="ph pr-ph" role="status" aria-label="Loading"><i></i><i></i><i></i></div>`, '', ''];
  const f = files.get(q.path);
  if (!f) return [`${head(q)}${line('The hexagon counts could not be loaded.')}`, '', ''];
  const at = (r) => f.r[r]?.[q.level];
  if (!RES.some(at)) return [`${head(q)}${line(['ac', 'pc'].includes(q.level) ? 'Not counted by seat: this election used other seat outlines.' : 'No hexagon counts for this place.')}`, '', ''];
  const res = mapRes(q);
  const kind = kindOf(f);
  const row = rowOf(at(res), q);
  const D = row ? read(f, row, kind, q.level === 'india' || !!q.several) : null;
  const open = FOLD.open('hl-i', false);
  const seg = (name, label, xs) => `<div class="seg hl-seg" role="group" aria-label="${label}">${xs.map(([v, t, on, tip, no]) => `<button type="button" data-${name}="${v}" class="${on ? 'on' : ''}" aria-pressed="${on}"${no ? ' aria-disabled="true"' : ''} title="${esc(tip)}">${t}</button>`).join('')}</div>`;
  const sizes = seg('hlr', 'Hexagon size, here and on the map', RES.map((r) => {
    const no = !rowOf(at(r), q);
    return [r, `H${r}`, r === res, no ? missing(q, f, r) : `H${r}: hexagons of about ${KM2[r]} sq km`, no];
  }));
  const kinds = f.p && f.b
    ? seg('hlk', 'Parties or alliances, here and on the map', [['p', 'Parties', kind === 'p', 'Leading party in each hexagon'], ['b', 'Alliances', kind === 'b', 'Leading alliance in each hexagon']])
    : `<span class="hl-by">${kind === 'b' ? 'By alliance' : 'By party'}</span>`;
  const info = `<button type="button" class="hl-i" data-hli aria-expanded="${open}" aria-controls="hlNote" aria-label="What these counts mean" title="What these counts mean">i</button>`;
  const html = `<div class="pr-h hl-h"><span>Hexagons led${esc(q.mark)}${info}</span>${sizes}</div>
    <div class="hl-sub">${kinds}${D ? `<span class="hl-tot"><b>${n(D.total)}</b> H${res} hexagons</span>` : ''}</div>
    <div class="hl-note" id="hlNote"${open ? '' : ' hidden'}>${q.mark ? `<p class="pr-mark">${esc(`${q.mark} ${q.markNote}`)}</p>` : ''}${note(q, f, D, res, kind)}</div>
    ${D ? list(D, res, kind, q) : line(missing(q, f, res))}
    ${q.mark ? `<p class="pr-absent pr-mark">${esc(`${q.mark} ${/estimate/i.test(q.markNote) ? 'own estimate' : 'see the notes'}`)}</p>` : ''}`;
  return [html, `${res}`, kind];
}

/** The counts of a place; of several places: their counts added up (a hexagon lies in one place only). */
function rowOf(rows, q) {
  if (!rows || !q.ids || q.several) return rows?.[String(q.id)];
  const add = (a, b) => (Array.isArray(a) || Array.isArray(b) ? Array.from({ length: Math.max(a?.length || 0, b?.length || 0) }, (_, i) => add(a?.[i] ?? 0, b?.[i] ?? 0)) : (a || 0) + (b || 0));
  const xs = q.ids.map((id) => rows[String(id)]).filter(Boolean);
  return xs.length ? xs.reduce(add) : undefined;
}

/** Why a place has no counts at this size. */
function missing(q, f, res) {
  if (q.level === 'ac' && !f.r[res]?.ac) return `H${res} hexagons (about ${KM2[res]} sq km each) are too coarse for one Vidhan Sabha seat. Choose ${RES.filter((r) => f.r[r]?.ac).map((r) => `H${r}`).join(' or ')}.`;
  return `No H${res} hexagon has its centre here.${res < 8 ? ' Choose a smaller size.' : ''}`;
}

/** All India: the map gives each party a colour of its own across the states; its colours by name, and by id for alliances. */
const nationColours = (kind) => new Map((allSeries().find((s) => s.nation && s.id === (kind === 'p' ? 'in_ge_lead' : 'in_ge_bloc_lead'))?.categories || []).map((c) => [kind === 'p' ? c.label.toUpperCase() : c.id, c.color]));

/** A row of the file for parties or alliances: those that lead somewhere, largest first (Others last), and the rest. An
 *  alliance has its parties with it (of), the last of them its partners without a colour of their own on the map. */
function read(f, row, kind, india) {
  const own = india && nationColours('p');
  const ps = (f.p || f.b).map(([id, label, colour], i) => ({ id, label, colour: (own && own.get(label.toUpperCase())) || colour, n: (f.p ? row[4] : row[6])[i] || 0 }));
  let all = ps;
  if (kind === 'b' && f.v > 1 && f.b) {
    const blocs = india && nationColours('b');
    all = f.b.map(([id, label, colour, at], i) => {
      const led = india ? row[5][i] : at.map((k) => row[4][k]);
      const few = india ? led[at.length] : id === 'oth' ? -(row[5] || []).reduce((a, x) => a + x, 0) : row[5]?.[i] || 0;
      const of = at.map((k, j) => ({ ...ps[k], n: led[j] })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
      const total = of.reduce((a, x) => a + x.n, few);
      if (few > 0) of.push({ label: 'smaller partners', colour, n: few });
      return { id, label, colour: (blocs && blocs.get(id)) || colour, n: total, of: OTHERS.has(id) || (of.length === 1 && of[0].label === label) ? null : of };
    });
  } else if (kind === 'b' && f.b && f.p) all = f.b.map(([id, label, colour], i) => ({ id, label, colour, n: row[6][i] || 0 }));
  all = all.filter((x) => x.n > 0);
  return {
    total: row[0], grey: row[1], none: row[2], tied: f.v > 1 || kind === 'p' ? row[3] : row[5], noMap: (india && row[6]) || 0,
    main: all.filter((x) => !OTHERS.has(x.id)).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)),
    others: all.find((x) => OTHERS.has(x.id)) || null,
  };
}

/** 21.7%; a share too small for one decimal says so, and so does one just short of all. */
function share(x, total) {
  const p = (100 * x) / total;
  if (x > 0 && p < 0.05) return '&lt;0.1%';
  if (p >= 99.95) return x < total ? '&gt;99.9%' : '100%';
  return `${p.toFixed(1)}%`;
}

function list(D, res, kind, q) {
  const tr = (cls, sw, label, x, colour, sub = '') => `<div class="hl-r${cls}" role="row"><span class="hl-n" role="cell"><i class="sw" style="${sw}"></i>${label}</span><span class="hl-w" role="presentation"><span class="hl-v" role="cell"><b>${n(x)}</b> / ${n(D.total)}</span><span class="hl-s" role="cell">${share(x, D.total)}</span></span><span class="hl-t" aria-hidden="true">${x ? `<i style="width:${Math.max(0.5, (100 * x) / D.total).toFixed(2)}%${colour ? `;background:${colour}` : ''}"></i>` : ''}</span>${sub}</div>`;
  const led = (x) => {
    if (!x.of) return tr('', `background:${esc(x.colour)}`, esc(x.label), x.n, esc(x.colour));
    const open = FOLD.open(`hl-b-${x.id}`, false);
    const btn = `<button type="button" class="hl-o" data-hlo="${esc(x.id)}" aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} its parties">${esc(x.label)}${CHEV}</button>`;
    const of = open ? `<span class="hl-x hl-of" role="cell">${x.of.map((y) => `<span><i class="sw" style="background:${esc(y.colour)}"></i>${esc(y.label)} <b>${n(y.n)}</b></span>`).join(' ')}</span>` : '';
    return tr(' hl-b', `background:${esc(x.colour)}`, btn, x.n, esc(x.colour), of);
  };
  const more = D.main.length > TOP;
  const all = more && FOLD.open('hl-all', false);
  const what = kind === 'p' ? 'parties' : 'alliances';
  const rest = D.main.slice(TOP);
  const rows = (all ? D.main : D.main.slice(0, TOP)).map(led);
  const btn = more ? `<div class="hl-more" role="row"><span role="cell"><button type="button" class="hl-all" data-hla aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${D.main.length} ${what}`}</button>${all ? '' : `<small>${rest.length} more: ${n(rest.reduce((a, x) => a + x.n, 0))} / ${n(D.total)}</small>`}</span></div>` : '';
  if (D.others) rows.push(led(D.others));
  const nd = D.grey + D.none;
  const split = nd ? `<span class="hl-x" role="cell">${[D.grey ? `${n(D.grey)} incomplete or booths not placed` : '', D.none ? `${n(D.none)} no votes on the map there` : ''].filter(Boolean).join(' · ')}</span>` : '';
  const end = [tr(' hl-q', '', 'Tied', D.tied, ''),
    tr(' hl-q hl-nd', '', 'No data', nd, '', split),
    ...(D.noMap ? [tr(' hl-q hl-nd', '', 'States without a booth map', D.noMap, '', '<span class="hl-x" role="cell">not counted here</span>')] : [])];
  // Others stays in view when the smaller parties are folded: the button sits between them
  if (btn) rows.splice(all ? D.main.length : TOP, 0, btn);
  return `<div class="hl-list" role="table" aria-label="${esc(`Hexagons led by ${what}, H${res}${q.mark ? ` (${q.markNote})` : ''}`)}"><div class="hl-sr" role="row"><span role="columnheader">${kind === 'p' ? 'Party' : 'Alliance'}</span><span role="columnheader">Hexagons led, of all</span><span role="columnheader">Share</span></div>${rows.join('')}${end.join('')}</div>`;
}

/** Where NOTA goes. The leader is looked for among parties only; but Karnataka's own maps from 2018 on (India's data), and
 *  a team's list that says so in its name ("Others (incl. NOTA)"), have NOTA inside Others. */
function notaText(q, f, kind, one) {
  const ka = !CTX.cfg.env && q.year > 2014;
  if ((ka && /^ka_/.test(f.key)) || (f[kind] || []).some(([id, label]) => OTHERS.has(id) && /NOTA/.test(label))) return 'its votes are part of Others here.';
  return `where it has the most votes, the ${one} with the next most leads the hexagon${ka && q.level === 'india' ? '; in Karnataka its votes are part of Others' : ''}.`;
}

/** What the numbers mean, in plain words. */
function note(q, f, D, res, kind) {
  const one = f.k === 'b' ? 'alliance' : 'party'; // the one with the most votes: an alliance has what its parties lead
  const name = q.level === 'india' ? 'India' : (q.ids ? 'the ' : '') + escName(U()[q.level][q.id]?.name || '');
  const out = [
    ['Led', `the ${one} with the most votes in that hexagon. It is not a seat won.`],
    ...(kind === 'b' && one === 'party' ? [['Alliances', `an alliance has the hexagons of its parties, as they stood in this election${q.level === 'india' || q.several ? ' in each state' : ''}. A party that stood on its own is listed under its own name.${D?.main.some((x) => x.of) ? ' Open an alliance to see its parties; "smaller partners" are those too small for a line of their own.' : ''}`]] : []),
    ['Hexagons are areas, not voters', 'a large, thinly peopled area has many hexagons and few votes.'],
    ['Tied', `the two largest are level to one decimal of a percentage point (0.0 points apart). A tied hexagon counts for no ${one}.`],
  ];
  if (!D || D.others) out.push(['Others', 'all parties and candidates not listed one by one, as on the map. Together they can have the most votes in a hexagon where none of them alone does; it then counts for Others.']);
  if (q.year > 2013) out.push(['NOTA', notaText(q, f, kind, one)]); // the choice "none of the above" came in October 2013
  const nd = (D && [D.grey && `${n(D.grey)} where results are incomplete or most booths could not be placed (grey on the map)`, D.none && `${n(D.none)} where the map has no votes (nobody lives there, or the booths of that place are not on the map)`].filter(Boolean).join(' and ')) || 'results are incomplete, booths could not be placed, or the map has no votes there';
  out.push(['No data', `${nd}. It does not mean zero votes for anyone.`]);
  if (D?.noMap) {
    const lead = allSeries().find((s) => s.id === 'in_ge_lead');
    const filled = new Set((lead?.nation?.fills.get(q.year) || []));   // the keys of the states coloured by seat result
    const names = (on) => (f.missing || []).map((id) => U().state[id]).filter((u) => u && filled.has(u.key) === on).map((u) => escName(u.name)).sort((a, b) => a.localeCompare(b)).join(', ');
    const [seat, blank] = [names(true), names(false)];
    out.push(['States without a booth map', `not counted for anyone in ${q.year}, because a seat's winner says nothing about its single hexagons.${seat ? ` On the map they have the colour of their seat's official result: ${seat}.` : ''}${blank ? ` Not coloured: ${blank}.` : ''}`]);
  }
  out.push(['Total', D ? `all ${n(D.total)} H${res} hexagons with their centre in ${name}, with or without data.` : `every hexagon with its centre in ${name}, with or without data.`]);
  out.push(['H6, H7, H8', 'hexagon sizes: about 36, 5 and 0.7 sq km. Each size is counted on its own.']);
  return `<dl>${out.map(([t, d]) => `<div><dt>${t}</dt><dd>${d}</dd></div>`).join('')}</dl>`;
}

// ---- keeping it current --------------------------------------------------------------------------------------
/** Draw the block on show again, in place (`key`: only when it still asks that question); the focus stays on its button. */
function paint(key = null) {
  const el = document.getElementById('pocHexled');
  const q = el && asked.get(el.dataset.hl);
  if (!q || (key && key !== q.key)) return;
  const a = el.contains(document.activeElement) ? document.activeElement : null;
  const at = a && Object.entries(a.dataset).map(([k, v]) => `[data-${k}${v ? `="${v}"` : ''}]`).join('');
  const [html, r, k] = inner(q);
  el.innerHTML = html;
  Object.assign(el.dataset, { r, k });
  if (!q.path || files.has(q.path)) { el.style.minHeight = ''; el.removeAttribute('aria-busy'); lastH = el.offsetHeight || lastH; }
  if (at) el.querySelector(at)?.focus({ preventScroll: true });
}

/** The map shows another hexagon size or kind: follow it. */
function follow() {
  const el = document.getElementById('pocHexled');
  const q = el && asked.get(el.dataset.hl);
  const f = q && files.get(q.path);
  if (!f) return;
  if (el.offsetHeight) lastH = el.offsetHeight;
  if (el.dataset.r && (el.dataset.r !== `${mapRes(q)}` || el.dataset.k !== kindOf(f))) paint();
}

function onClick(ev) {
  const b = ev.target.closest('[data-hlr],[data-hlk],[data-hlo],[data-hla],[data-hli]');
  if (!b) return;
  const d = b.dataset;
  const q = asked.get(b.closest('#pocHexled')?.dataset.hl);
  if (d.hlr && b.getAttribute('aria-disabled') === 'true') { CTX.act.toast(esc(b.title), { ttl: 4500 }); return; } // no counts at this size: say why
  if (q && d.hlr) { toMap(q, { res: +d.hlr }); return; }
  if (q && d.hlk) { toMap(q, { kind: d.hlk }); return; }
  FOLD.keep(d.hlo ? `hl-b-${d.hlo}` : d.hla != null ? 'hl-all' : 'hl-i', b.getAttribute('aria-expanded') !== 'true');
  paint();
}
