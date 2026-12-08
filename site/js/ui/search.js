/* global h3 */
// Search across places (states, districts, PCs, ACs), variables and H3 ids.
import { esc } from '../scales.js';
import { units, stateName } from '../data/units.js';
import { allSeries } from '../lens.js';
import { auditBadge } from '../data/env.js';

let index = [];
let active = 0;
let onExtra = null;
/** Team environments (js/poc): more entries ({kind, id, name, sub, tag}, e.g. stories) and what choosing one does. */
export function addSearchItems(items, choose) {
  for (const x of items) index.push({ ...x, n: x.name.toLowerCase(), aka: (x.aka || []).map((a) => String(a).toLowerCase()) });
  onExtra = choose;
}
let BOOTHS = null; // team environments (js/poc/boothsearch.js): {parse(q), lookup(query), choose(id)} for booth numbers
export function boothSearch(h) { BOOTHS = h; }
let SEQ = 0;

// Old and new spellings of place names (renamed cities and districts; constituencies often keep the old one):
// a query with one also looks for the other, so "Bangalore" finds the Bengaluru districts and "Mysuru" the Mysore PC.
const RENAMED = [
  ['bangalore', 'bengaluru'], ['mysore', 'mysuru'], ['tumkur', 'tumakuru'], ['belgaum', 'belagavi'], ['gulbarga', 'kalaburagi'],
  ['bellary', 'ballari'], ['bijapur', 'vijayapura'], ['shimoga', 'shivamogga'], ['hubli', 'hubballi'], ['mangalore', 'mangaluru'],
  ['chikmagalur', 'chikkamagaluru'], ['hospet', 'hosapete'], ['bagalkot', 'bagalkote'], ['chikballapur', 'chikkaballapura'],
  ['bombay', 'mumbai'], ['madras', 'chennai'], ['calcutta', 'kolkata'], ['poona', 'pune'], ['gurgaon', 'gurugram'],
  ['trivandrum', 'thiruvananthapuram'], ['cochin', 'kochi'], ['baroda', 'vadodara'], ['allahabad', 'prayagraj'],
];
/** The query and its other spellings. */
export function variants(ql) {
  const out = [ql];
  for (const [a, b] of RENAMED) {
    if (ql.includes(a)) out.push(ql.replace(a, b));
    else if (ql.includes(b)) out.push(ql.replace(b, a));
  }
  return out;
}

export function initSearch(ctx) {
  if (!ctx.cfg.features.search) { document.querySelector('.search').hidden = true; return; }
  const U = units();
  const L = ctx.cfg.boundaries.levels;
  for (const level of ['state', 'pc', 'district', 'ac']) {
    for (const u of U[level]) {
      index.push({ kind: level, id: u.id, name: u.name, n: u.name.toLowerCase(), sub: [u.no != null ? `No. ${u.no}` : '', level === 'state' ? '' : stateName(u.st)].filter(Boolean).join(' · '), tag: L[level].short });
    }
  }
  // AC/PC results maps (hundreds of per-election series) are found in the explorer, not here
  // a variable is found by its label or another name it goes by (aka: e.g. India Hex's label and id)
  for (const s of allSeries().filter((x) => !x.results)) index.push({ kind: 'var', id: s.id, name: s.label, n: s.label.toLowerCase(), aka: (s.aka || []).map((a) => String(a).toLowerCase()), sub: s.group, tag: 'Data', badge: auditBadge(s) });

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

function run(q, box) {
  q = q.trim();
  const seq = ++SEQ;
  if (!q) { box.hidden = true; return; }
  const bq = BOOTHS?.parse(q) || null;
  const ql = q.toLowerCase();
  let hits = [];
  if (/^[0-9a-f]{15}$/i.test(q) && h3.isValidCell(q.toLowerCase())) {
    hits = [{ kind: 'hex', id: q.toLowerCase(), name: q.toLowerCase(), sub: `H${h3.getResolution(q.toLowerCase())} hexagon`, tag: 'Hex', i: -1 }];
  } else {
    const rank = { story: 0, var: 0, state: 1, pc: 2, district: 3, ac: 4 };
    const qs = variants(ql);
    const at = (n, i) => (i === 0 ? 0 : n[i - 1] === ' ' || n[i - 1] === '(' ? 1 : 2);
    for (const e of index) {
      let best = null;
      for (const v of qs) {
        const i = e.n.indexOf(v);
        if (i >= 0 && (!best || at(e.n, i) < best.w)) best = { i, len: v.length, w: at(e.n, i) };
      }
      if (!best && e.aka?.length) { // another name: ranked like a match inside the label, nothing to mark
        const a = e.aka.map((x) => x.indexOf(ql)).filter((i) => i >= 0);
        if (a.length) best = { i: -1, len: 0, w: 2 };
      }
      if (!best) continue;
      hits.push({ ...e, i: best.i, len: best.len, score: best.w * 10 + rank[e.kind] });
    }
    hits.sort((a, b) => a.score - b.score || a.name.length - b.name.length);
    hits = hits.slice(0, 30);
  }
  active = 0;
  const vars = hits.filter((h) => h.kind === 'var');
  const stories = hits.filter((h) => h.kind === 'story');
  const places = hits.filter((h) => h.kind !== 'var' && h.kind !== 'story');
  const item = (h, k) => {
    const len = h.len ?? q.length;
    const nm = h.i >= 0 ? `${esc(h.name.slice(0, h.i))}<mark>${esc(h.name.slice(h.i, h.i + len))}</mark>${esc(h.name.slice(h.i + len))}` : esc(h.name);
    return `<button class="sr${k === 0 ? ' on' : ''}" data-kind="${h.kind}" data-id="${h.id}"><span class="t">${h.tag}</span><span><div class="n">${nm}</div><div class="m">${esc(h.sub)}${h.badge ? ` ${h.badge}` : ''}</div></span></button>`;
  };
  let k = 0;
  box.innerHTML = (bq ? '<div class="sr-head">Booths</div><div class="sr-booths"><div class="sr-empty">Looking up booths…</div></div>' : '')
    + (!hits.length ? (bq ? '' : '<div class="sr-empty">No place or variable matches</div>')
    : `${places.length ? `<div class="sr-head">Places</div>${places.map((h) => item(h, k++)).join('')}` : ''}${vars.length ? `<div class="sr-head">Variables</div>${vars.map((h) => item(h, k++)).join('')}` : ''}${stories.length ? `<div class="sr-head">Stories</div>${stories.map((h) => item(h, k++)).join('')}` : ''}`);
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
