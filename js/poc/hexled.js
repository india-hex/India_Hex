// "Hexagons led" (politics panel): how many hexagons of a place each party, or each alliance, leads in an election.
//   states, districts, Lok Sabha seats, Assembly seats (H7 and H8) and all India (2014, 2019, 2024)
//   two switches: H6 | H7 | H8 (follows the map until the reader picks one) and Parties | Alliances (starts with the kind
//   the map shows)
// Data: data/results/<election>/hexled.json (pipeline/hexled.py), named in config.json as the election's files.hexled (an
// election without an official result here: results.hexled_only) and, for all India, results.hexled_india[year]. A place's row, for one hexagon size:
//   [total, no data: grey on the map, no data: no votes on the map there, tied, [led per party], tied, [led per alliance],
//    all India only: led in states without alliances on the map, hexagons of states without a hexagon map]
// The total is always every hexagon of the place, so the lines add up to it.
import { units } from '../data/units.js';
import { allSeries, lensOf, markOf, resAvailable } from '../lens.js';
import { esc, escName } from '../scales.js';
import { load } from '../ui/results.js';
import { model, HOUSE_NAME } from './model.js';

const RES = [6, 7, 8];
const KM2 = { 6: '36', 7: '5', 8: '0.7' };
const TOP = 8;       // parties listed before "Show all"
const OTHERS = new Set(['oth', 'others']); // the id of "Others" in India's and in a team's layers
const PATIENCE = 350; // ms the panel waits for the file before it shows the rest with a placeholder
let CTX = null;
let FOLD = null;     // {open(id, dflt), keep(id, open)}: the panel's memory for the visit
let lastH = 0;       // height of the last block: a placeholder takes as much room
const pick = { res: null, kind: null }; // the reader's own choices; null follows the map
const files = new Map(); // path -> the file, or null when it could not be loaded
const asked = new Map(); // question id -> question (the block on show names its own)

const n = (x) => Math.round(x).toLocaleString('en-IN');
const U = () => units();

export function initHexled(ctx, box, fold) {
  CTX = ctx;
  FOLD = fold;
  box.addEventListener('click', onClick);
  // the map says nothing when it draws another hexagon size: look at each frame (one comparison)
  let seen;
  ctx.view.map.on('render', () => { if (ctx.rt.shownRes !== seen) { seen = ctx.rt.shownRes; follow(); } });
  ctx.S.on(['res', 'var'], follow);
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
export function ask(e, level, id) {
  const path = e?.el?.files?.hexled || hexOnly(e) || '';
  const on = layersOf(e);
  if (id == null || (!path && on.length)) return null;
  const s = on.find((x) => markOf(x, e.year));
  return keep({ path, level, id, year: e.year, mark: markOf(s, e.year), markNote: s?.mark_note || '' });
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

const fetchFile = (q) => load({ files: { hexled: q.path } }, 'hexled').then((f) => { files.set(q.path, f?.r ? f : null); });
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
const resOf = (q) => pick.res || mapRes(q);
/** The hexagon size drawn on the map now, 0 for none. */
const mapHas = () => (CTX.S.get().res !== 'off' && CTX.rt.shownRes) || 0;

/** Parties or alliances: the reader's choice, else what the map shows; the only one there is where an election has one. */
function kindOf(f) {
  if (!f.p) return 'b';
  if (!f.b) return 'p';
  return pick.kind || (mapsAlliances(lensOf(CTX.S.get()), f) ? 'b' : 'p');
}
/** Does the map show alliances? By the layer's name, else by its list: more alliances that are no party ("bjp_jds") than parties that are no alliance. */
function mapsAlliances(lens, f) {
  if (lens.none) return false;
  if (/(^|_)bloc(_|$)/.test(lens.id)) return true;
  const only = (xs, ys) => xs.map(([id]) => id).filter((id) => !OTHERS.has(id) && !ys.some(([y]) => y === id));
  const own = only(f.b, f.p);
  const cats = (lens.series.categories || []).filter((c) => (c.years || []).includes(lens.year));
  const has = (ids) => cats.filter((c) => ids.includes(c.id)).length;
  return own.some((id) => lens.id.includes(`_${id}_`)) || has(own) > has(only(f.p, f.b));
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
  const res = resOf(q);
  const kind = kindOf(f);
  const row = at(res)?.[String(q.id)];
  const D = row ? read(f, row, kind, q.level === 'india') : null;
  const open = FOLD.open('hl-i', false);
  const seg = (name, label, xs) => `<div class="seg hl-seg" role="group" aria-label="${label}">${xs.map(([v, t, on, tip, cls = '']) => `<button type="button" data-${name}="${v}" class="${on ? 'on' : ''}${cls}" aria-pressed="${on}" title="${esc(tip)}">${t}</button>`).join('')}</div>`;
  const onMap = mapHas();
  const sizes = seg('hlr', 'Hexagon size', RES.map((r) => [r, `H${r}`, r === res, `H${r}: hexagons of about ${KM2[r]} sq km${r === onMap ? ', on the map now' : ''}`, r === onMap && r !== res ? ' shown' : '']));
  const kinds = f.p && f.b
    ? seg('hlk', 'Count by', [['p', 'Parties', kind === 'p', 'Hexagons led by each party'], ['b', 'Alliances', kind === 'b', 'Hexagons led by each alliance']])
    : `<span class="hl-by">${kind === 'b' ? 'By alliance' : 'By party'}</span>`;
  const info = `<button type="button" class="hl-i" data-hli aria-expanded="${open}" aria-controls="hlNote" aria-label="What these counts mean" title="What these counts mean">i</button>`;
  const html = `<div class="pr-h hl-h"><span>Hexagons led${esc(q.mark)}${info}</span>${sizes}</div>
    <div class="hl-sub">${kinds}${D ? `<span class="hl-tot"><b>${n(D.total)}</b> H${res} hexagons</span>` : ''}</div>
    <div class="hl-note" id="hlNote"${open ? '' : ' hidden'}>${note(q, f, D, res, kind)}</div>
    ${D ? list(D, res, kind, q) : line(missing(q, f, res))}
    ${q.mark ? `<p class="pr-absent pr-mark">${esc(`${q.mark} ${q.markNote}`)}</p>` : ''}`;
  return [html, `${res}|${onMap}`, kind];
}

/** Why a place has no counts at this size. */
function missing(q, f, res) {
  if (q.level === 'ac' && !f.r[res]?.ac) return `H${res} hexagons (about ${KM2[res]} sq km each) are too coarse for one Assembly seat. Choose ${RES.filter((r) => f.r[r]?.ac).map((r) => `H${r}`).join(' or ')}.`;
  return `No H${res} hexagon has its centre here.${res < 8 ? ' Choose a smaller size.' : ''}`;
}

/** All India: the map gives each party a colour of its own across the states; label -> that colour. */
const nationColours = (kind) => new Map((allSeries().find((s) => s.nation && s.id === (kind === 'p' ? 'in_ge_lead' : 'in_ge_bloc_lead'))?.categories || []).map((c) => [c.label, c.color]));

/** A row of the file for parties or alliances: those that lead somewhere, largest first (Others last), and the rest. */
function read(f, row, kind, india) {
  const [tied, led] = kind === 'p' ? [row[3], row[4]] : [row[5], row[6]];
  const own = india ? nationColours(kind) : null;
  const all = (f[kind] || []).map(([id, label, colour], i) => ({ id, label, colour: own?.get(label) || colour, n: led[i] || 0 })).filter((x) => x.n > 0);
  return {
    total: row[0], grey: row[1], none: row[2], tied, noBloc: kind === 'b' ? row[7] || 0 : 0, noMap: row[8] || 0,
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
  const led = (x) => tr('', `background:${esc(x.colour)}`, esc(x.label), x.n, esc(x.colour));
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
    ...(D.noBloc ? [tr(' hl-q', '', 'States without alliances on the map', D.noBloc, '')] : []),
    tr(' hl-q hl-nd', '', 'No data', nd, '', split),
    ...(D.noMap ? [tr(' hl-q hl-nd', '', 'States without a hexagon map', D.noMap, '')] : [])];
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
  const one = kind === 'p' ? 'party' : 'alliance';
  const name = q.level === 'india' ? 'India' : escName(U()[q.level][q.id]?.name || '');
  const out = [
    ['Led', `the ${one} with the most votes in that hexagon. It is not a seat won.`],
    ['Hexagons are areas, not voters', 'a large, thinly peopled area has many hexagons and few votes.'],
    ['Tied', `the two largest are level to one decimal of a percentage point (0.0 points apart). A tied hexagon counts for no ${one}.`],
  ];
  if (q.level === 'india' && kind === 'b') out.push(['Alliances', 'as each state\'s own election data defines them; a party that had no partners in a state is listed as "without partners".']);
  if (!D || D.others) out.push(['Others', 'all parties and candidates not listed one by one, as on the map. Together they can have the most votes in a hexagon where none of them alone does; it then counts for Others.']);
  if (q.year > 2013) out.push(['NOTA', notaText(q, f, kind, one)]); // the choice "none of the above" came in October 2013
  const nd = (D && [D.grey && `${n(D.grey)} where results are incomplete or most booths could not be placed (grey on the map)`, D.none && `${n(D.none)} where the map has no votes (nobody lives there, or the booths of that place are not on the map)`].filter(Boolean).join(' and ')) || 'results are incomplete, booths could not be placed, or the map has no votes there';
  out.push(['No data', `${nd}. It does not mean zero votes for anyone.`]);
  if (D?.noMap) {
    const names = (f.missing || []).map((id) => U().state[id]?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
    out.push(['States without a hexagon map', `not counted for anyone in ${q.year}: ${names.map(escName).join(', ')}.`]);
  }
  if (D?.noBloc) out.push(['States without alliances on the map', 'their hexagons have a leading party, but their map has no alliances.']);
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

/** The map shows another hexagon size or kind: follow it, unless the reader has picked one. */
function follow() {
  const el = document.getElementById('pocHexled');
  const q = el && asked.get(el.dataset.hl);
  const f = q && files.get(q.path);
  if (!f) return;
  if (el.offsetHeight) lastH = el.offsetHeight;
  if (el.dataset.r && (el.dataset.r !== `${resOf(q)}|${mapHas()}` || el.dataset.k !== kindOf(f))) paint();
}

function onClick(ev) {
  const b = ev.target.closest('[data-hlr],[data-hlk],[data-hla],[data-hli]');
  if (!b) return;
  const d = b.dataset;
  if (d.hlr) pick.res = +d.hlr;
  else if (d.hlk) pick.kind = d.hlk;
  else if (d.hla != null) FOLD.keep('hl-all', b.getAttribute('aria-expanded') !== 'true');
  else FOLD.keep('hl-i', b.getAttribute('aria-expanded') !== 'true');
  paint();
}
