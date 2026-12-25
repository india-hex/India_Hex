// Data register: what the website holds, from where, under which licence, and its releases. "Data register" in the
// ⋯ menu opens it; the file (data/register.json) is written by every build (the POC's inside its encrypted data site,
// India's beside its config), so it always matches the data on show. India's has no team columns (Data from, Quality)
// but Coverage, Licence and Terms; the view shows whichever columns the file has. Cards, chips and a source chooser filter the variables (several
// picks in one group mean "any of them"; groups combine), search reads every column, headers sort, and Download gives
// the rows on show as a spreadsheet (CSV, opens in Excel).
import { xfetch } from '../data/shards.js';
import { reword } from '../data/wording.js';
import { esc } from '../scales.js';

let CTX = null;
let REG = null;
let ROWS = [];
let box = null;
const S = { q: '', sel: {}, sort: '', dir: 1 }; // sel: column -> Set of picked values; sort: column, dir 1 / -1

// the filters, in order; a group whose column the register lacks is left out
const FACETS = [
  { col: 'Data from', kind: 'cards' },
  { col: 'Quality', kind: 'cards', order: ['Ready', 'Use with care', 'Do not use yet', 'Not rated by the team'] },
  { col: 'Licence', kind: 'cards', order: ['Open', 'Open, share-alike', 'Non-commercial'] },
  { col: 'Topic', kind: 'chips' },
  { col: 'Source', kind: 'select' },
];
// Name carries the id under it; Why India Hex shows only when a row on show has a reason
const SHOW = ['Name', 'Topic', 'Quality', 'Data from', 'Why India Hex', 'Years', 'Hexagon levels', 'Coverage', 'Source', 'Licence', 'Terms', 'Unit', 'Method'];
const WIDE = new Set(['Source', 'Why India Hex', 'Terms']);
const NOWRAP = new Set(['Quality', 'Hexagon levels']);

/** `probe`: add the menu entry only once the register file has loaded (a build without one shows no entry). */
export async function initRegister(ctx, probe = false) {
  CTX = ctx;
  const menu = document.getElementById('menu');
  if (!menu) return;
  if (probe && !(await load())) return;
  const add = () => {
    if (menu.querySelector('[data-m="register"]')) return;
    const b = document.createElement('button');
    b.dataset.m = 'register';
    b.textContent = 'Data register';
    const lock = menu.querySelector('[data-m="lock"]');
    menu.insertBefore(b, lock || null);
  };
  add();
  menu.addEventListener('click', (e) => { if (e.target.closest('[data-m="register"]')) open(); });
}

async function load() {
  if (!REG) {
    REG = await xfetch(`data/register.json?v=${CTX.cfg.version}`).then((r) => (r.ok ? r.json() : null)).then(reword).catch(() => null);
    ROWS = (REG?.variables || []).map((v, i) => ({ v, i, t: v.join(' ').toLowerCase() }));
  }
  return REG;
}

const fmt = (x) => esc(typeof x === 'number' ? x.toLocaleString('en-IN') : x ?? '');
const table = (cols, rows, cls = '') => `<div class="rg-tw"><table class="rg-t ${cls}"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${fmt(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const ix = (c) => REG.columns.variables.indexOf(c);
const val = (row, c) => row[ix(c)] || '–';
const facets = () => FACETS.filter((f) => ix(f.col) >= 0);

function open() {
  document.getElementById('menu').hidden = true;
  if (!box) {
    box = document.createElement('div');
    box.className = 'rg-back';
    box.innerHTML = '<section class="rg" role="dialog" aria-modal="true" aria-label="Data register"><div class="rg-body"><p class="rg-note">Loading…</p></div></section>';
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box?.isConnected) close(); });
    box.addEventListener('click', onClick);
    box.addEventListener('input', (e) => { if (e.target.matches('.rg-q')) { S.q = e.target.value.trim().toLowerCase(); view(); } });
    box.addEventListener('change', (e) => {
      const s = e.target.closest('select[data-f]');
      if (s) { S.sel[s.dataset.f] = new Set(s.value ? [s.value] : []); view(); }
    });
  }
  document.body.appendChild(box);
  load().then(draw);
}

function onClick(e) {
  const t = e.target;
  if (t === box || t.closest('[data-rg="x"]')) return close();
  if (t.closest('[data-rg="csv"]')) return csv();
  if (t.closest('[data-rg="clear"]')) { S.q = ''; S.sel = {}; box.querySelector('.rg-q').value = ''; return view(); }
  const f = t.closest('[data-f][data-v]');
  if (f) {
    const set = (S.sel[f.dataset.f] ||= new Set());
    set.has(f.dataset.v) ? set.delete(f.dataset.v) : set.add(f.dataset.v);
    return view();
  }
  const src = t.closest('tr[data-src]'); // a row of the Sources table picks that source
  if (src) {
    S.sel.Source = new Set([src.dataset.src]);
    view();
    box.querySelector('.rg-vtop')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    return;
  }
  const th = t.closest('th[data-sort]');
  if (th) { // ascending, then descending, then the register's own order
    const c = th.dataset.sort;
    if (S.sort !== c) { S.sort = c; S.dir = 1; } else if (S.dir === 1) S.dir = -1; else S.sort = '';
    view();
  }
}

function draw(r) {
  const body = box.querySelector('.rg-body');
  if (!r) { body.innerHTML = '<p class="rg-note">The data register is not in this build.</p><button class="rg-x" data-rg="x" aria-label="Close">×</button>'; return; }
  body.innerHTML = `<header class="rg-h"><div><h2>${esc(r.name)}</h2><p>${r.summary.variables} variables · built ${esc(r.built)}</p></div>
      <div class="rg-acts"><button data-rg="csv"></button><button class="rg-x" data-rg="x" aria-label="Close">×</button></div></header>
    <div class="rg-vtop"></div><div class="rg-f"></div>
    <div class="rg-bar"><input class="rg-q" type="search" placeholder="Search every column: name, id, source, definition…" autocomplete="off" value="${esc(S.q)}">
      <span class="rg-n" aria-live="polite"></span><button class="rg-clear" data-rg="clear">Clear filters</button></div>
    <div class="rg-tw"><table class="rg-t rg-vars"><thead></thead><tbody></tbody></table></div>
    <h3>Sources <small>pick one to show its variables</small></h3>
    <div class="rg-tw"><table class="rg-t rg-src"><thead><tr><th>Source</th><th>Variables</th></tr></thead>
      <tbody>${r.summary.sources.map(([s, n]) => `<tr data-src="${esc(s)}"><td>${esc(s)}</td><td>${n}</td></tr>`).join('')}</tbody></table></div>
    ${r.layers?.length ? `<h3>Other layers <small>names, counts and outlines: not variables</small></h3>${table(r.columns.layers, r.layers, 'rg-lay')}` : ''}
    ${r.booths.length ? `<h3>Booths</h3>${table(r.columns.booths, r.booths, 'rg-bt')}` : ''}
    ${r.left_out.length ? `<h3>Left out</h3>${table(r.columns.left_out, r.left_out)}` : ''}
    <h3>Releases</h3>${table(r.columns.releases, r.releases)}`;
  view();
}

const pass = (row, skip) => facets().every((f) => f.col === skip || !S.sel[f.col]?.size || S.sel[f.col].has(val(row.v, f.col)))
  && (!S.q || row.t.includes(S.q));

function shown() {
  const out = ROWS.filter((r) => pass(r));
  if (!S.sort) return out;
  const k = ix(S.sort);
  const key = S.sort === 'Years' ? (r) => (String(r[k] ?? '').match(/\b(?:19|20)\d\d\b/) || [''])[0] : (r) => r[k] ?? ''; // years by the first year
  return out.sort((a, b) => {
    const x = key(a.v), y = key(b.v);
    if (!x !== !y) return x ? -1 : 1; // empty cells last either way
    return S.dir * String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' }) || a.i - b.i;
  });
}

function group(f) {
  const total = new Map(), now = new Map();
  for (const r of ROWS) {
    const v = val(r.v, f.col);
    total.set(v, (total.get(v) || 0) + 1);
    if (pass(r, f.col)) now.set(v, (now.get(v) || 0) + 1); // counts under the other groups' filters
  }
  const vals = [...total.keys()].sort((a, b) => {
    const o = f.order || [];
    const ia = o.indexOf(a), ib = o.indexOf(b);
    return (ia < 0) - (ib < 0) || ia - ib || total.get(b) - total.get(a) || a.localeCompare(b);
  });
  const on = S.sel[f.col] || new Set();
  const head = `<span class="rg-fl">${esc(f.col)}</span>`;
  if (f.kind === 'select') {
    return `<div class="rg-fg">${head}<select class="rg-sel" data-f="${esc(f.col)}"><option value="">All ${vals.length} sources</option>${vals.map((v) => `<option value="${esc(v)}"${on.has(v) ? ' selected' : ''}>${esc(v)} (${now.get(v) || 0})</option>`).join('')}</select></div>`;
  }
  const b = (v) => {
    const n = now.get(v) || 0;
    const attrs = `data-f="${esc(f.col)}" data-v="${esc(v)}" aria-pressed="${on.has(v)}"${n || on.has(v) ? '' : ' disabled'}`;
    return f.kind === 'cards'
      ? `<button class="rg-card${v.includes('India Hex') ? ' rg-ihc' : ''}" ${attrs}><b>${n}</b><span>${esc(v)}</span></button>`
      : `<button class="rg-chip" ${attrs}>${esc(v)} <b>${n}</b></button>`;
  };
  return `<div class="rg-fg rg-${f.kind}">${head}<div class="rg-row">${vals.map(b).join('')}</div></div>`;
}

function cell(row, c) {
  const x = row[ix(c)] ?? '';
  if (c === 'Data from') return `<td><span class="rg-tag${String(x).includes('India Hex') ? ' rg-ih' : ''}">${esc(x)}</span></td>`;
  if (c === 'Name') {
    const d = row[ix('Definition')];
    return `<td class="rg-nm"><b${d ? ` title="${esc(d)}"` : ''}>${esc(x)}</b><code>${esc(row[ix('Id')] ?? '')}</code></td>`;
  }
  return `<td${WIDE.has(c) ? ' class="rg-w"' : NOWRAP.has(c) ? ' class="rg-nw"' : ''}>${fmt(x)}</td>`;
}

function view() {
  if (!REG || !box) return;
  const rows = shown();
  const why = ix('Why India Hex');
  const cols = SHOW.filter((c) => ix(c) >= 0 && (c !== 'Why India Hex' || rows.some((r) => r.v[why])));
  box.querySelector('.rg-f').innerHTML = facets().map(group).join('');
  box.querySelector('.rg-vars thead').innerHTML = `<tr>${cols.map((c) => `<th data-sort="${esc(c)}" title="Sort">${esc(c)}</th>`).join('')}</tr>`;
  box.querySelector('.rg-vars tbody').innerHTML = rows.length
    ? rows.map((r) => `<tr>${cols.map((c) => cell(r.v, c)).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols.length}" class="rg-none">No variable matches. Clear filters to see all.</td></tr>`;
  for (const th of box.querySelectorAll('.rg-vars th[data-sort]')) {
    th.setAttribute('aria-sort', th.dataset.sort === S.sort ? (S.dir === 1 ? 'ascending' : 'descending') : 'none');
  }
  const any = !!S.q || Object.values(S.sel).some((s) => s.size);
  box.querySelector('.rg-n').textContent = `${rows.length} of ${ROWS.length} variables`;
  box.querySelector('.rg-clear').hidden = !any;
  box.querySelector('[data-rg="csv"]').textContent = any ? `Download these ${rows.length} (Excel)` : 'Download all variables (Excel)';
  for (const tr of box.querySelectorAll('.rg-src tr[data-src]')) tr.classList.toggle('on', !!S.sel.Source?.has(tr.dataset.src));
}

function close() { box?.remove(); }

function csv() {
  const r = REG;
  if (!r) return;
  const cell = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const text = [r.columns.variables, ...shown().map((x) => x.v)].map((row) => row.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
  a.download = `${r.name.replace(/\s+/g, '_')}_${r.built.slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
