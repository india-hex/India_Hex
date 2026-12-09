// Data register (team environments): what the website holds, from where, and its releases. "Data register" in the
// ⋯ menu opens it; the file (data/register.json) is written by every POC build and travels inside the encrypted
// data site, so it always matches the data on show. Download gives the variables as a spreadsheet (CSV, opens in Excel).
import { xfetch } from '../data/shards.js';
import { esc } from '../scales.js';

let CTX = null;
let REG = null;
let box = null;

export function initRegister(ctx) {
  CTX = ctx;
  const menu = document.getElementById('menu');
  if (!menu) return;
  const add = () => {
    if (menu.querySelector('[data-m="register"]')) return;
    const b = document.createElement('button');
    b.dataset.m = 'register';
    b.textContent = 'Data register';
    const lock = menu.querySelector('[data-m="lock"]');
    menu.insertBefore(b, lock || null);
  };
  add();
  document.getElementById('menuBtn')?.addEventListener('click', add); // the menu may be redrawn
  menu.addEventListener('click', (e) => { if (e.target.closest('[data-m="register"]')) open(); });
}

async function load() {
  if (!REG) REG = await xfetch(`data/register.json?v=${CTX.cfg.version}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return REG;
}

const table = (cols, rows, cls = '') => `<div class="rg-tw"><table class="rg-t ${cls}"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${esc(typeof x === 'number' ? x.toLocaleString('en-IN') : x ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

async function open() {
  document.getElementById('menu').hidden = true;
  if (!box) {
    box = document.createElement('div');
    box.className = 'rg-back';
    box.innerHTML = '<section class="rg" role="dialog" aria-modal="true" aria-label="Data register"><div class="rg-body"><p class="rg-note">Loading…</p></div></section>';
    box.addEventListener('click', (e) => { if (e.target === box || e.target.closest('[data-rg="x"]')) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box?.isConnected) close(); });
    box.addEventListener('input', (e) => { if (e.target.matches('.rg-q')) filter(e.target.value); });
    box.addEventListener('click', (e) => { if (e.target.closest('[data-rg="csv"]')) csv(); });
  }
  document.body.appendChild(box);
  const r = await load();
  const body = box.querySelector('.rg-body');
  if (!r) { body.innerHTML = '<p class="rg-note">The data register is not in this build.</p><button class="rg-x" data-rg="x" aria-label="Close">×</button>'; return; }
  const chips = (pairs) => pairs.map(([k, n]) => `<span class="rg-chip">${esc(k)} <b>${n}</b></span>`).join('');
  body.innerHTML = `<header class="rg-h"><div><h2>${esc(r.name)}</h2><p>${r.summary.variables} variables · built ${esc(r.built)}</p></div>
      <div class="rg-acts"><button data-rg="csv">Download variables (Excel)</button><button class="rg-x" data-rg="x" aria-label="Close">×</button></div></header>
    <h3>Topics</h3><div class="rg-chips">${chips(r.summary.topics)}</div>
    <h3>Quality</h3><div class="rg-chips">${chips(r.summary.quality)}</div>
    <h3>Variables</h3><input class="rg-q" type="search" placeholder="Search name, topic or source" autocomplete="off">
    ${table(r.columns.variables.slice(0, 9), r.variables.map((v) => v.slice(0, 9)), 'rg-vars')}
    <h3>Sources</h3>${table(['Source', 'Variables'], r.summary.sources)}
    ${r.booths.length ? `<h3>Booths</h3>${table(r.columns.booths, r.booths)}` : ''}
    ${r.left_out.length ? `<h3>Left out</h3>${table(r.columns.left_out, r.left_out)}` : ''}
    <h3>Releases</h3>${table(r.columns.releases, r.releases)}`;
}

function close() { box?.remove(); }

function filter(q) {
  const t = q.trim().toLowerCase();
  for (const tr of box.querySelectorAll('.rg-vars tbody tr')) tr.hidden = !!t && !tr.textContent.toLowerCase().includes(t);
}

function csv() {
  const r = REG;
  if (!r) return;
  const cell = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const text = [r.columns.variables, ...r.variables].map((row) => row.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }));
  a.download = `${r.name.replace(/\s+/g, '_')}_${r.built.slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
