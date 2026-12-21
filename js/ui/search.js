/* global h3 */
// Search across places (states, districts, PCs, ACs), variables and hexagon IDs (H3 indexes, any size on the map).
import { esc } from '../scales.js';
import { units, stateName } from '../data/units.js';
import { allSeries } from '../lens.js';
import { auditBadge } from '../data/env.js';
import { plain, nameFinder, findIn } from './names.js';

let index = [];
let active = 0;
let onExtra = null;
/** Team environments (js/poc): more entries ({kind, id, name, sub, tag}, e.g. stories) and what choosing one does. */
export function addSearchItems(items, choose) {
  for (const x of items) index.push({ ...x, n: plain(x.name), aka: (x.aka || []).map((a) => plain(a)) });
  onExtra = choose;
}
let BOOTHS = null; // team environments (js/poc/boothsearch.js): {parse(q), lookup(query), choose(id)} for booth numbers
export function boothSearch(h) { BOOTHS = h; }
let SEQ = 0;

export function initSearch(ctx) {
  if (!ctx.cfg.features.search) { document.querySelector('.search').hidden = true; return; }
  const U = units();
  const L = ctx.cfg.boundaries.levels;
  for (const level of ['state', 'pc', 'district', 'ac']) {
    for (const u of U[level]) {
      index.push({ kind: level, id: u.id, name: u.name, n: plain(u.name), sub: [u.no != null ? `No. ${u.no}` : '', level === 'state' ? '' : stateName(u.st)].filter(Boolean).join(' · '), tag: L[level].short });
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
    box.hidden = true;
    input.blur();
    if (kind === 'var') ctx.S.set({ var: id, mode: 'value', density: false });
    else if (kind === 'hex') ctx.act.goToHex(id);
    else if (kind === 'story') onExtra?.(id);
    else if (kind === 'booth') BOOTHS?.choose(id);
    else ctx.act.select(kind, +id);
  };
  input.addEventListener('input', () => run(input.value, box));
  input.addEventListener('focus', () => input.value && run(input.value, box));
  input.addEventListener('keydown', (e) => {
    const items = [...box.querySelectorAll('.sr')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((it, i) => it.classList.toggle('on', i === active));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') choose(items[active]);
    else if (e.key === 'Escape') { box.hidden = true; input.blur(); }
  });
  box.addEventListener('click', (e) => choose(e.target.closest('.sr')));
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

function run(q, box) {
  q = q.trim();
  const seq = ++SEQ;
  if (!q) { box.hidden = true; return; }
  const bq = BOOTHS?.parse(q) || null;
  const ql = plain(q);
  let hits = [];
  const hq = hexQuery(q);
  if (hq?.id) { // the hexagon itself, then the larger ones it belongs to
    hits = SIZES.filter((r) => r <= hq.res).reverse().map((r) => {
      const id = h3.cellToParent(hq.id, r);
      return { kind: 'hex', id, name: id, sub: r === hq.res ? `H${r} hexagon` : `the H${r} hexagon it belongs to`, tag: `H${r}`, i: -1 };
    });
  } else if (ql) { // nothing left to look for in a query of brackets, hyphens or dots only
    const rank = { story: 0, var: 0, state: 1, pc: 2, district: 3, ac: 4 };
    const find = nameFinder(ql);
    for (const e of index) {
      let best = find(e.n);
      if (!best && e.aka?.some((x) => findIn(x, ql))) best = { i: -1, len: 0, w: 2 }; // another name: ranked like a match inside the label, nothing to mark
      if (!best) continue;
      hits.push({ ...e, i: best.i, len: best.len, score: best.w * 10 + rank[e.kind] });
    }
    hits.sort((a, b) => a.score - b.score || a.name.length - b.name.length);
    hits = hits.slice(0, 30);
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
    return `<button class="sr${k === 0 ? ' on' : ''}" data-kind="${h.kind}" data-id="${h.id}"><span class="t">${h.tag}</span><span><div class="n">${nm}</div><div class="m">${esc(h.sub)}${h.badge ? ` ${h.badge}` : ''}</div></span></button>`;
  };
  let k = 0;
  box.innerHTML = (bq ? '<div class="sr-head">Booths</div><div class="sr-booths"><div class="sr-empty">Looking up booths…</div></div>' : '')
    + (!hits.length ? (bq ? '' : `<div class="sr-empty">${esc(hq?.hint || 'No place, variable or hexagon matches')}</div>`)
    : `${hexes.length ? `<div class="sr-head">Hexagons</div>${hexes.map((h) => item(h, k++)).join('')}` : ''}${places.length ? `<div class="sr-head">Places</div>${places.map((h) => item(h, k++)).join('')}` : ''}${vars.length ? `<div class="sr-head">Variables</div>${vars.map((h) => item(h, k++)).join('')}` : ''}${stories.length ? `<div class="sr-head">Stories</div>${stories.map((h) => item(h, k++)).join('')}` : ''}`);
  box.hidden = false;
  if (bq) {
    BOOTHS.lookup(bq).then(({ rows, note }) => {
      const slot = box.querySelector('.sr-booths');
      if (seq !== SEQ || !slot) return;
      slot.innerHTML = `${note ? `<div class="sr-empty">${esc(note)}</div>` : ''}${rows.map((r) => `<button class="sr" data-kind="booth" data-id="${esc(r.id)}"><span class="t">Booth</span><span><div class="n">${esc(r.name)}</div><div class="m">${esc(r.sub)}</div></span></button>`).join('')}`;
      if (rows.length) { box.querySelectorAll('.sr.on').forEach((x) => x.classList.remove('on')); slot.querySelector('.sr').classList.add('on'); active = 0; }
    }).catch(() => {});
  }
}
