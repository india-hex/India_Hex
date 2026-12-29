/* global h3 */
// Search across places (states, districts, PCs, ACs), variables and hexagon IDs (H3 indexes, any size on the map).
import { esc } from '../scales.js';
import { units, stateName, idsOf } from '../data/units.js';
import { allSeries } from '../lens.js';
import { auditBadge } from '../data/env.js';
import { plain, nameFinder, findIn, fold, Grams } from './names.js';
import { nameSets, nameAt } from '../data/hexnames.js';

let CTX = null;
let index = [];
let active = 0;
let onExtra = null;
/** Team environments (js/poc): more entries ({kind, id, name, sub, tag}, e.g. stories) and what choosing one does. */
export function addSearchItems(items, choose) {
  for (const x of items) index.push({ ...x, n: plain(x.name), aka: (x.aka || []).map((a) => plain(a)) });
  onExtra = choose;
}
let AREAS = null; // environments with areas (js/areas.js): {list() -> [{id, name, sub, tag, rank}], choose(id)}; the list is loaded with the first letters
export function searchNames(h) { AREAS = h; }
/** Taluks, hoblis, panchayats, towns and villages join the index; again(): the search runs once more with them. */
function loadAreas(again) {
  if (!AREAS || AREAS.asked) return;
  AREAS.asked = true;
  AREAS.list().then((xs) => { for (const x of xs) index.push({ ...x, kind: 'area', n: plain(x.name), aka: x.aka.map((a) => plain(a)) }); again(); })
    .catch((e) => { console.warn(e); AREAS.asked = false; }); // tried again with the next letter
}
let BOOTHS = null; // team environments (js/poc/boothsearch.js): {parse(q), lookup(query), choose(id)} for booth numbers
export function boothSearch(h) { BOOTHS = h; }
let SEQ = 0;
let ADD = ''; // places are being added to a list (main.js startAdding): only those of this level are found; 'hex': only hexagons
// Hexagons' names (js/ui/namesearch.js), where there are any: {find, hexagons, hexFor} once their index is made; until then
// `loading`. `near`: the places' own names for misspelt queries that find nothing.
const NAMES = { api: null, loading: null, busy: false, near: null, near_: [] };
const WIDE = { on: false, q: '' }; // all of India's names are searched too, from the click on that line until the box is empty or a result is chosen
let names = () => {}; // load the names of the state on the map, unless they are there

/** Load the names and make their index: with the first use of the search box, or (team environments) when the page is idle; again once the map is on another state. */
function loadNames(ctx, again) {
  NAMES.busy = true;
  NAMES.loading = import('./namesearch.js').then(async (m) => {
    await m.initNameSearch(ctx);
    if (!NAMES.near) await nearPlaces();
    NAMES.api = m;
  }).catch((e) => { console.warn(e); NAMES.loading = null; }).then(() => { NAMES.busy = false; again(); }); // a failed download: tried again with the next use
}
async function nearPlaces() {
  NAMES.near_ = index.filter((e) => PLACES.includes(e.kind)).flatMap((e) => [e, ...(e.was || []).map((w, j) => ({ ...e, n: e.wasN[j], sub: formerly(e, w) }))]);
  NAMES.near = await new Grams().build(NAMES.near_.map((e) => fold(e.n)), () => new Promise((r) => { setTimeout(r, 0); }));
}
const PLACES = ['state', 'pc', 'district', 'ac'];
const formerly = (e, was) => [e.sub, `formerly ${was}`].filter(Boolean).join(' · ');

export function initSearch(ctx) {
  if (!ctx.cfg.features.search) { document.querySelector('.search').hidden = true; return; }
  const U = units();
  const L = ctx.cfg.boundaries.levels;
  for (const level of ['state', 'pc', 'district', 'ac']) {
    for (const u of U[level]) {
      index.push({ kind: level, id: u.id, name: u.name, n: plain(u.name), ...(u.aka?.length ? { was: u.aka, wasN: u.aka.map((a) => plain(a)) } : {}), sub: [u.no != null ? `No. ${u.no}` : '', level === 'state' ? '' : stateName(u.st)].filter(Boolean).join(' · '), tag: L[level].short });
    }
  }
  // AC/PC results maps (hundreds of per-election series) are found in the explorer, not here
  // a variable is found by its label or another name it goes by (aka: e.g. India Hex's label and id)
  for (const s of allSeries().filter((x) => !x.results)) index.push({ kind: 'var', id: s.id, name: s.label, n: plain(s.label), aka: (s.aka || []).map((a) => plain(a)), sub: s.group, tag: 'Data', badge: auditBadge(s) });

  const input = document.getElementById('search');
  const box = document.getElementById('searchResults');
  const choose = (el) => {
    if (!el) return;
    const [kind, id] = [el.dataset.kind, el.dataset.id];
    if (kind === 'wide') { WIDE.on = true; run(input.value, box); input.focus(); return; }
    WIDE.on = false;
    box.hidden = true;
    if (ADD) { // ready for the next one
      input.value = '';
      if (kind === ADD) { ctx.act.addPlace(kind, +id); return; }
    } else input.blur();
    if (kind === 'var') ctx.S.set({ var: id, mode: 'value', density: false });
    else if (kind === 'hex') ctx.act.goToHex(id);
    else if (kind === 'name') NAMES.api.hexFor(id).then((h) => (h ? ctx.act.goToHex(h, NAMES.api.outside(id)) : ctx.act.toast('That hexagon could not be loaded', { ttl: 4000 }))).catch(() => ctx.act.toast('That hexagon could not be loaded', { ttl: 4000 }));
    else if (kind === 'story') onExtra?.(id);
    else if (kind === 'booth') BOOTHS?.choose(id);
    else if (kind === 'area') AREAS.choose(id);
    else ctx.act.select(kind, +id);
  };
  const usual = () => [input.placeholder, input.title];
  let was = null;
  ctx.act.searchFor = (what) => {
    if ((what || '') === ADD) return;
    ADD = what || '';
    was ||= usual();
    const one = ADD && (ADD === 'hex' ? 'a hexagon: its name or ID' : `${/^[aeiou]/i.test(L[ADD].one) ? 'an' : 'a'} ${L[ADD].one}`);
    [input.placeholder, input.title] = ADD ? [`Add ${one}`, `Search for ${one} to add to the list`] : was;
    if (!ADD) was = null;
    input.value = '';
    box.hidden = true;
  };
  ctx.rt.listed = (h) => ADD === h.kind && idsOf(ctx.S.get().sel).includes(h.id);
  CTX = ctx;
  input.addEventListener('input', () => {
    run(input.value, box); names();
    if (!ADD && plain(input.value).length > 1) loadAreas(() => { if (document.activeElement === input && input.value) run(input.value, box); });
  });
  input.addEventListener('focus', () => input.value && run(input.value, box));
  if (nameSets().length) {
    input.placeholder = 'Place, variable, hexagon name';
    input.title = 'Search a place, a hexagon by its name (H8-173-Jayanagar, or part of it) or its ID (H3 index: starts with 86, 87 or 88), or a variable';
    const again = () => { if (document.activeElement === input && input.value) run(input.value, box); };
    names = () => { if (!NAMES.loading || (NAMES.api && !NAMES.busy && NAMES.api.stale())) loadNames(ctx, again); };
    input.addEventListener('focus', names);
    // the state's own view: ready before the first letter (India's visitors load the list only when they search)
    if (ctx.cfg.env && !navigator.connection?.saveData) setTimeout(() => (window.requestIdleCallback || setTimeout)(() => { names(); }), 8000);
  }
  input.addEventListener('keydown', (e) => {
    const items = [...box.querySelectorAll('.sr')];
    active = Math.max(0, items.findIndex((it) => it.classList.contains('on')));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((it, i) => it.classList.toggle('on', i === active));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') choose(items[active]);
    else if (e.key === 'Escape') { box.hidden = true; input.blur(); }
  });
  box.addEventListener('click', (e) => { e.stopPropagation(); choose(e.target.closest('.sr')); }); // the clicked line may be gone by then: not a click outside
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) box.hidden = true; });
  // Ctrl K / Cmd K: the place search ("/" opens the variable explorer, js/ui/explorer.js)
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const kbd = document.getElementById('searchKbd');
  if (kbd && mac) kbd.textContent = '⌘ K';
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); input.select(); }
  });
}

/**
 * A typed hexagon ID (H3 index): {id, res} when it names one hexagon, {hint} when it only looks like one, else null.
 * Spaces, quotes and a leading 0x are ignored, and the f's that end every ID may be left out.
 */
export function hexQuery(q) {
  const t = q.toLowerCase().replace(/[\s"'`,;]/g, '').replace(/^0x/, '');
  if (!/^8[0-9a-f]{5,}$/.test(t)) return null;
  const id = t.length >= 9 ? t.padEnd(15, 'f') : t;
  if (id.length === 15 && h3.isValidCell(id)) {
    const res = h3.getResolution(id);
    return SIZES.includes(res) ? { id, res } : { hint: `This is an H${res} hexagon. The map has H6, H7 and H8.` };
  }
  return /^8[678]/.test(t) ? { hint: 'Not a complete hexagon ID. An ID has 15 characters and starts with 86 (H6), 87 (H7) or 88 (H8).' } : null;
}
const SIZES = [6, 7, 8];

/** Fills the last part of the results with the places of all other states (NAMES.api.findAll). */
async function wide(q, seq, box, item) {
  const got = await NAMES.api.findAll(q).catch((e) => { console.warn(e); return null; });
  const slot = box.querySelector('.sr-wide');
  if (seq !== SEQ || !slot) return;
  const line = got ? (got.short ? 'Type three letters or more of the name' : 'No hexagon of another state has this name') : 'The names of all of India could not be loaded. Try again';
  slot.innerHTML = `<div class="sr-head">Hexagons by name · all of India</div>${got?.items.length ? got.items.map((h) => item(h, -1)).join('') : `<div class="sr-empty">${line}</div>`}`;
  if (got?.items.length) box.querySelector(':scope > .sr-empty')?.remove();
  if (!box.querySelector('.sr.on')) box.querySelector('.sr')?.classList.add('on');
}

function run(q, box) {
  q = q.trim();
  const seq = ++SEQ;
  if (!q) { box.hidden = true; WIDE.on = false; return; }
  const only = ADD && ADD !== 'hex'; // one level's places are being added
  const bq = (!ADD && BOOTHS?.parse(q)) || null;
  const ql = plain(q);
  let hits = [];
  const hq = only ? null : hexQuery(q);
  if (hq?.id) { // the hexagon itself, then the larger ones it belongs to
    hits = SIZES.filter((r) => r <= hq.res).reverse().map((r) => {
      const id = h3.cellToParent(hq.id, r);
      return { kind: 'hex', id, name: id, sub: `${r === hq.res ? `H${r} hexagon` : `the H${r} hexagon it belongs to`}${nameAt(id) ? ` · ${nameAt(id).full}` : ''}`, tag: `H${r}`, i: -1 };
    });
  } else if (ql) { // nothing left to look for in a query of brackets, hyphens or dots only
    const rank = { story: 0, var: 0, state: 1, pc: 2, district: 3, ac: 4 };
    const find = nameFinder(ql);
    for (const e of index) {
      if (ADD && e.kind !== ADD) continue;
      let best = find(e.n);
      let was = '';
      if (e.was) e.wasN.forEach((x, j) => { const f = find(x); if (f && (!best || f.w < best.w)) { best = { ...f, i: -1 }; was = e.was[j]; } }); // a place's former name
      if (!best && e.aka?.some((x) => findIn(x, ql))) best = { i: -1, len: 0, w: 2 }; // another name: ranked like a match inside the label, nothing to mark
      if (!best) continue;
      hits.push({ ...e, i: best.i, len: best.len, score: best.w * 10 + (rank[e.kind] ?? 4 + e.rank), ...(was ? { sub: formerly(e, was) } : {}) });
    }
    hits.sort((a, b) => a.score - b.score || a.name.length - b.name.length);
    hits = hits.slice(0, 30);
  }
  // hexagons by name, below everything else
  const byName = !hq && !only && NAMES.api ? NAMES.api.find(q) : [];
  const more = !hq && !only && NAMES.api ? NAMES.api.hexagons(q, byName) : null;
  if (!hits.length && !hq && ADD !== 'hex' && NAMES.near && (!byName.length || byName[0].near)) { // nothing is spelt so: the places spelt nearly so
    hits = NAMES.near.near(fold(ql), 6).filter((x) => !byName.length || x.d <= byName[0].d + 0.25).map(({ k }) => ({ ...NAMES.near_[k], i: -1 })).filter((x) => !only || x.kind === ADD); // not when a hexagon's name is clearly nearer
  }
  active = 0;
  const vars = hits.filter((h) => h.kind === 'var');
  const stories = hits.filter((h) => h.kind === 'story');
  const hexes = hits.filter((h) => h.kind === 'hex');
  const places = hits.filter((h) => !['var', 'story', 'hex'].includes(h.kind));
  const item = (h, k) => {
    let nm = esc(h.name);
    if (h.i >= 0) { // mark the match in the name as it is written
      const at = [];
      plain(h.name, at);
      const [a, b] = [at[h.i], at[h.i + h.len - 1] + 1];
      nm = `${esc(h.name.slice(0, a))}<mark>${esc(h.name.slice(a, b))}</mark>${esc(h.name.slice(b))}`;
    }
    return `<button class="sr${k === 0 ? ' on' : ''}" data-kind="${h.kind}" data-id="${h.id}"><span class="t">${CTX.rt.listed(h) ? 'Added' : h.tag}</span><span><div class="n">${nm}</div><div class="m">${esc(h.sub)}${h.badge ? ` ${h.badge}` : ''}</div></span></button>`;
  };
  let k = 0;
  const none = `<div class="sr-empty">${esc(hq?.hint || only ? hq?.hint || `No ${CTX.cfg.boundaries.levels[ADD].one} matches` : `No place, variable or hexagon matches${NAMES.api?.where() ? `. Of the hexagons’ names, those of ${NAMES.api.where()} were searched` : ''}`)}</div>`;
  const all = !hq && !bq && !only && NAMES.api?.hasAll() && ql.replace(/[\s\d]/g, '').length > 2; // the last line: the names of all other states too
  const wait = `<div class="sr-empty">${more ? 'Looking up hexagons…' : 'Loading the hexagons’ names…'}</div>`;
  const named = () => (byName.length || more ? `<div class="sr-names"${byName.length ? '' : ' hidden'}><div class="sr-head">Hexagons by name${NAMES.api?.where() ? ` · ${esc(NAMES.api.where())}` : ''}</div>${byName.map((h) => item(h, k++)).join('')}</div>` : '');
  box.innerHTML = (bq ? '<div class="sr-head">Booths</div><div class="sr-booths"><div class="sr-empty">Looking up booths…</div></div>' : '')
    + (!hits.length ? (bq || byName.length ? '' : more || (NAMES.loading && !NAMES.api && !hq && !only) ? wait : none)
    : `${hexes.length ? `<div class="sr-head">Hexagons</div>${hexes.map((h) => item(h, k++)).join('')}` : ''}${places.length ? `<div class="sr-head">Places</div>${places.map((h) => item(h, k++)).join('')}` : ''}${vars.length ? `<div class="sr-head">Variables</div>${vars.map((h) => item(h, k++)).join('')}` : ''}${stories.length ? `<div class="sr-head">Stories</div>${stories.map((h) => item(h, k++)).join('')}` : ''}`) + named()
    + (all ? `<div class="sr-wide">${WIDE.on ? '<div class="sr-head">Hexagons by name · all of India</div><div class="sr-empty">Searching all of India…</div>' : `<button class="sr${k === 0 ? ' on' : ''}" data-kind="wide" data-id=""><span class="t">All</span><span><div class="n">Search all of India</div><div class="m">The hexagons’ names in every other state</div></span></button>`}</div>` : '');
  box.hidden = false;
  if (all && WIDE.on) wide(q, seq, box, item);
  more?.catch(() => ({ items: [] })).then(({ after, exact, items }) => {
    const slot = box.querySelector('.sr-names');
    if (seq !== SEQ || !slot) return;
    const at = after && [...slot.querySelectorAll('.sr')].find((x) => x.dataset.id === after);
    const html = items.map((h) => item(h, -1).replace('class="sr"', `class="sr${at ? ' sub' : ''}"`)).join('');
    if (at) at.insertAdjacentHTML('afterend', html); else slot.querySelector('.sr-head').insertAdjacentHTML('afterend', html);
    slot.hidden = !slot.querySelector('.sr');
    const empty = box.querySelector(':scope > .sr-empty');
    if (empty) { if (slot.hidden) empty.outerHTML = none; else empty.remove(); }
    const on = box.querySelector('.sr.on');
    const top = exact && items.length && !hits.length ? slot.querySelector('.sr') : on ? null : box.querySelector('.sr');
    if (top) { on?.classList.remove('on'); top.classList.add('on'); }
  });
  if (bq) {
    BOOTHS.lookup(bq).then(({ rows, note }) => {
      const slot = box.querySelector('.sr-booths');
      if (seq !== SEQ || !slot) return;
      slot.innerHTML = `${note ? `<div class="sr-empty">${esc(note)}</div>` : ''}${rows.map((r) => `<button class="sr" data-kind="booth" data-id="${esc(r.id)}"><span class="t">Booth</span><span><div class="n">${esc(r.name)}</div><div class="m">${esc(r.sub)}</div></span></button>`).join('')}`;
      if (rows.length) { box.querySelectorAll('.sr.on').forEach((x) => x.classList.remove('on')); slot.querySelector('.sr').classList.add('on'); active = 0; }
    }).catch(() => {});
  }
}
