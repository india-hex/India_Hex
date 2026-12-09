// "Map shows" (Karnataka POC): the one control for what the map shows, bottom centre of the map.
//   the variable   a button with its name and audit badge; its list is grouped by topic, has a search box at the
//                  top and "All variables…" (the tree / columns explorer) as its last line
//   the legend     India's own legend element (#legend), moved in here
//   the years      large steps: every election in order, or the variable's own years
//   the view       Seats | Vote share | Swing and a party (elections), else Value | Change
// Every list opens upward in a fixed layer above everything (#pocPop), scrolling inside itself.
// It reads the store, so whatever put a variable on the map (explorer, topic cards, search, stories) shows here,
// and writes to it the same way the explorer does.
import { lensOf, seriesById } from '../lens.js';
import { esc, escName, periodLabel } from '../scales.js';
import { auditBadge } from '../data/env.js';
import { openExplorer } from '../ui/explorer.js';
import { model, seriesFor, partiesIn, readLens, HOUSE_NAME } from './model.js';

let CTX = null;
let el = null;
/** The bar's memory: the election and party it last showed, and the view (seats, share, swing). */
const pref = { e: null, party: null, view: null };

const CHEV_L = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>';
const CHEV_R = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>';
const VIEWS = [['seats', 'Seats'], ['share', 'Vote share'], ['swing', 'Swing']];

export const barPref = () => pref;

export function initBar(ctx) {
  CTX = ctx;
  const M = model();
  const lastAe = [...M.list].reverse().find((e) => e.house === 'ae' && e.seats);
  pref.e = lastAe || M.list[M.list.length - 1] || null;
  pref.party = M.parties[0] || null;
  el = document.createElement('section');
  el.className = 'poc-bar';
  el.id = 'pocBar';
  el.setAttribute('aria-label', 'What the map shows');
  el.innerHTML = '<div class="pb-top"></div><div class="pb-mid"><div class="pb-years"></div></div>';
  const lg = document.getElementById('legend');
  if (lg) el.querySelector('.pb-mid').appendChild(lg); // India's legend, kept up to date by its own code, shown here
  document.getElementById('stage').appendChild(el);
  // the stories card sits just above the bar, whatever its height
  if (window.ResizeObserver) {
    new ResizeObserver(() => { fit(); document.documentElement.style.setProperty('--pb-h', `${el.offsetHeight}px`); }).observe(el);
    new ResizeObserver(() => fit()).observe(document.getElementById('stage'));
  }
  el.addEventListener('click', onClick);
  document.addEventListener('pointerdown', (e) => { if (POP && !POP.contains(e.target) && !e.target.closest?.('[data-pp-open]')) closePop(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && POP) { e.stopPropagation(); closePop(); } }, true);
  window.addEventListener('resize', () => closePop());
  ctx.S.on(['var', 'year', 'mode', 'from'], () => render());
  ctx.poc.bar = { apply, setElection, pref };
  // the map style and its labels: one compact chooser in the bottom-left corner (India's switch stays, hidden, and
  // does the work)
  const bm = document.createElement('button');
  bm.type = 'button';
  bm.className = 'poc-bm';
  bm.id = 'pocBm';
  bm.setAttribute('data-pp-open', '');
  bm.setAttribute('aria-haspopup', 'listbox');
  bm.setAttribute('aria-expanded', 'false');
  document.getElementById('stage').appendChild(bm);
  bm.addEventListener('click', () => (POP?.dataset.kind === 'bm' ? closePop() : bmList(bm)));
  ctx.S.on(['basemap', 'overlays'], () => requestAnimationFrame(bmLabel));
  bmLabel();
  render();
}

/** Put an election on the map: a party in a view, falling back swing → share → seats where a view has no series. */
export async function apply(e, party = pref.party, view = pref.view || 'seats') {
  if (!e) return;
  const order = view === 'swing' ? ['swing', 'share', 'seats'] : view === 'share' ? ['share', 'seats'] : ['seats', 'share'];
  let x = null; let v = view;
  for (const k of order) { x = seriesFor(e, party, k); if (x) { v = k; break; } }
  if (!x) return;
  Object.assign(pref, { e, party, view: v });
  if (v === 'swing') await CTX.poc.prepareSwing?.(e, party);
  const { S, act } = CTX;
  if (S.get().var !== x.id) act.pickVar(x.id);
  S.set({ year: x.year, mode: x.mode || 'value', ...(x.from != null ? { from: x.from } : {}), level: e.house === 'ge' ? 'pc' : 'ac' });
  CTX.poc.onElection?.();
}

/**
 * Step to another election, keeping what the map shows: the same view and party; another series of an election
 * (turnout, margin...) in that election's house; else its seats.
 */
export function setElection(e) {
  if (!e) return;
  const lens = lensOf(CTX.S.get());
  const r = readLens(lens);
  if (r && !r.view && !lens.none) {
    const M = model();
    const from = M.houseOfId(lens.id);
    const id = from ? `${M.prefix[e.house]}${lens.id.slice(M.prefix[from].length)}` : null;
    const s = id && seriesById(id);
    if (s && (s.years || []).includes(e.year)) {
      pref.e = e;
      if (CTX.S.get().var !== s.id) CTX.act.pickVar(s.id);
      CTX.S.set({ year: e.year, mode: 'value', level: e.house === 'ge' ? 'pc' : 'ac' });
      CTX.poc.onElection?.();
      return;
    }
  }
  apply(e, pref.party, r?.view || pref.view || 'seats');
}

function onClick(e) {
  const b = e.target.closest('[data-pb]');
  if (!b || b.disabled) return;
  const M = model();
  const k = b.dataset.pb;
  const lens = lensOf(CTX.S.get());
  if (k === 'var') { if (POP?.dataset.kind === 'var') closePop(); else varList(b); } else if (k === 'party') { if (POP?.dataset.kind === 'party') closePop(); else partyList(b); } else if (k === 'eprev' || k === 'enext') {
    const i = pref.e ? pref.e.i : M.list.length - 1;
    setElection(M.list[Math.max(0, Math.min(M.list.length - 1, i + (k === 'enext' ? 1 : -1)))]);
  } else if (k === 'etick') setElection(M.list[+b.dataset.i]);
  else if (k === 'view') apply(pref.e, pref.party, b.dataset.v);
  else if (k === 'year') CTX.S.set({ year: +b.dataset.y });
  else if (k === 'yprev' || k === 'ynext') {
    const ys = lens.years || [];
    const i = ys.indexOf(lens.year) + (k === 'ynext' ? 1 : -1);
    if (ys[i] != null) CTX.S.set({ year: ys[i] });
  } else if (k === 'mode') CTX.S.set({ mode: b.dataset.v });
}

// ---- the map style chooser ----------------------------------------------------------------------------------
const bmState = () => {
  const b = document.getElementById('bases');
  const styles = [...(b?.querySelectorAll('[data-bm]') || [])].map((x) => ({ id: x.dataset.bm, label: x.textContent.trim(), on: x.classList.contains('on') }));
  const labels = [...(b?.querySelectorAll('input[data-ov]') || [])].map((x) => ({ id: x.dataset.ov, label: x.closest('label')?.textContent.trim() || x.dataset.ov, on: x.checked, off: x.disabled }));
  return { styles, labels };
};
function bmLabel() {
  const bm = document.getElementById('pocBm');
  if (!bm) return;
  const { styles, labels } = bmState();
  const k = labels.filter((x) => x.on && !x.off).length;
  bm.innerHTML = `${esc(styles.find((x) => x.on)?.label || 'Map')}${CARET}`;
  bm.title = `Map style and labels${k ? ` (${k} label layer${k > 1 ? 's' : ''} on)` : ''}`;
}
function bmList(anchor) {
  const html = () => {
    const { styles, labels } = bmState();
    return `<div class="pp-list" role="listbox"><div class="pp-h">Map style</div>${styles.map((x) => `<button class="pp-i${x.on ? ' on' : ''}" data-bmx="${esc(x.id)}" role="option" aria-selected="${x.on}">${esc(x.label)}</button>`).join('')}
      ${labels.length ? `<div class="pp-h">Labels</div>${labels.map((x) => `<button class="pp-i pp-tog${x.on && !x.off ? ' on' : ''}" data-ovx="${esc(x.id)}"${x.off ? ' disabled title="Already part of this map style"' : ''}>${esc(x.label)}</button>`).join('')}` : ''}</div>`;
  };
  const p = openPop(anchor, 'bm', html());
  p.addEventListener('click', (e) => {
    const s = e.target.closest('[data-bmx]');
    const o = e.target.closest('[data-ovx]');
    if (s) { document.querySelector(`#bases [data-bm="${s.dataset.bmx}"]`)?.click(); closePop(); return; }
    if (o && !o.disabled) { document.querySelector(`#bases input[data-ov="${o.dataset.ovx}"]`)?.click(); requestAnimationFrame(() => { if (POP === p) p.innerHTML = html(); }); }
  });
}

// ---- lists: one fixed layer above everything, opening upward from their button -----------------------------
let POP = null;
function closePop() {
  if (!POP) return;
  POP.remove();
  POP = null;
  document.querySelectorAll('[data-pp-open]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
}
function openPop(anchor, kind, html) {
  closePop();
  const p = document.createElement('div');
  p.className = `poc-pop poc-pop-${kind}`;
  p.id = 'pocPop';
  p.dataset.kind = kind;
  p.innerHTML = html;
  document.body.appendChild(p);
  POP = p;
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  p.style.maxHeight = `${Math.max(160, Math.min(window.innerHeight * 0.6, r.top - 14))}px`;
  p.style.bottom = `${Math.round(window.innerHeight - r.top + 6)}px`;
  p.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - p.offsetWidth - 8, kind === 'party' ? r.right - p.offsetWidth : r.left)))}px`;
  return p;
}

const varRow = (s, cur, sub = '') => `<button class="pp-i${s.id === cur ? ' on' : ''}" data-pv="${esc(s.id)}" role="option" aria-selected="${s.id === cur}"><span class="pp-n">${escName(s.label)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
const ALL = '<button class="pp-i pp-all" data-pall data-ex-toggle>All variables…</button>';

function varList(anchor) {
  const cur = CTX.S.get().var;
  const M = model();
  const shown = new Set(); // a variable once, under its first topic
  const groups = M.topics.map((t) => {
    const vs = t.vars.map(seriesById).filter((s) => s && !shown.has(s.id));
    vs.forEach((s) => shown.add(s.id));
    if (!vs.length) return '';
    const rows = (xs) => xs.map((s) => varRow(s, cur)).join('');
    if (!t.elections) return `<div class="pp-h">${esc(t.title)}</div>${rows(vs)}`;
    // elections: the same measure exists for both houses, so each house under its own sub-header
    const by = new Map();
    for (const s of vs) { const h = M.houseOfId(s.id) || ''; if (!by.has(h)) by.set(h, []); by.get(h).push(s); }
    return `<div class="pp-h">${esc(t.title)}</div>${[...by].map(([h, xs]) => `${HOUSE_NAME[h] ? `<div class="pp-sh">${esc(HOUSE_NAME[h])}</div>` : ''}${rows(xs)}`).join('')}`;
  }).join('');
  const p = openPop(anchor, 'var', `<div class="pp-q"><input type="text" id="pocVarQ" placeholder="Search variables" autocomplete="off" spellcheck="false" aria-label="Search variables" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other"></div><div class="pp-list" role="listbox">${groups}${ALL}</div>`);
  const list = p.querySelector('.pp-list');
  const q = p.querySelector('#pocVarQ');
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    if (!t) { list.innerHTML = groups + ALL; return; }
    const words = t.split(/\s+/);
    const hits = CTX.cfg.variables.filter((s) => { const hay = `${s.label} ${(s.aka || []).join(' ')} ${s.group}`.toLowerCase(); return words.every((w) => hay.includes(w)); }).slice(0, 60);
    list.innerHTML = (hits.length ? hits.map((s) => varRow(s, cur, s.group)).join('') : '<div class="pp-none">No variable matches</div>') + ALL;
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') list.querySelector('[data-pv]')?.click(); });
  p.addEventListener('click', (e) => {
    const r = e.target.closest('[data-pv], [data-pall]');
    if (!r) return;
    closePop();
    if (r.dataset.pall != null) openExplorer();
    else if (r.dataset.pv !== CTX.S.get().var) CTX.act.pickVar(r.dataset.pv);
  });
  if (window.matchMedia('(pointer: fine)').matches) q.focus();
  p.querySelector('.pp-i.on')?.scrollIntoView({ block: 'center' });
}

function partyList(anchor) {
  const M = model();
  const ps = pref.e ? partiesIn(pref.e) : [];
  const p = openPop(anchor, 'party', `<div class="pp-list" role="listbox">${M.parties.map((x) => `<button class="pp-i${x === pref.party ? ' on' : ''}" data-pp="${esc(x)}" role="option" aria-selected="${x === pref.party}"${ps.includes(x) ? '' : ' disabled'}><span class="pp-n">${esc(x)}</span></button>`).join('')}</div>`);
  p.addEventListener('click', (e) => {
    const r = e.target.closest('[data-pp]');
    if (!r || r.disabled) return;
    closePop();
    pref.party = r.dataset.pp;
    const v = readLens(lensOf(CTX.S.get()))?.view;
    apply(pref.e, pref.party, v === 'seats' || !v ? 'share' : v);
  });
}

// ---- the bar ------------------------------------------------------------------------------------------------
const CARET = '<svg class="pb-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>';

/** Keep the bar short: name and view switch on one line, the year steps on one row (when they and the legend do not fit
 *  side by side, the legend goes under them). */
function fit() {
  if (!el) return;
  el.classList.remove('pb-stack', 'pb-tight', 'pb-raise');
  if (window.innerWidth <= 820) return;
  requestAnimationFrame(raise);
  // name and view switch on one line: on a narrow map the small "Map shows" and "Party" labels give way
  const top = el.querySelector('.pb-var');
  const view = el.querySelector('.pb-view');
  if (top && view?.childElementCount && view.offsetTop > top.offsetTop + 4) el.classList.add('pb-tight');
  const steps = el.querySelector('.pb-steps');
  const a = steps?.firstElementChild;
  const b = steps?.lastElementChild;
  const wrapped = () => a && b && b.offsetTop > a.offsetTop + 4;
  if (!wrapped()) return;
  el.classList.add('pb-stack');
  if (wrapped()) el.classList.remove('pb-stack'); // too narrow even alone: the legend stays beside them
}

/** The bar shares the bottom line with the map style chooser (left) and the scale (right); where they would meet,
 *  it sits just above them. */
function raise() {
  if (!el || window.innerWidth <= 820) return;
  const b = el.getBoundingClientRect();
  const l = document.getElementById('pocBm')?.getBoundingClientRect();
  const sb = document.getElementById('statusbar');
  const r = sb && !sb.hidden ? sb.getBoundingClientRect() : null;
  el.classList.toggle('pb-raise', !!((l && l.width && b.left < l.right + 8) || (r && r.width && b.right > r.left - 8)));
}

export function render() {
  if (!el) return;
  const M = model();
  const st = CTX.S.get();
  const lens = lensOf(st);
  const r = readLens(lens);
  if (r) { pref.e = r.e; if (r.party) pref.party = r.party; pref.view = r.view || null; }
  if (r?.view === 'swing' && !CTX.poc.swingReady?.(r.e, r.party)) CTX.poc.prepareSwing?.(r.e, r.party).then(() => CTX.repaint());
  const s = lens.none ? null : lens.series;
  const elections = lens.none || !!r;
  el.classList.toggle('is-el', elections);
  el.classList.toggle('is-none', lens.none);
  const chooser = `<div class="pb-var"><span class="pb-k">Map shows</span><button class="pb-vbtn" id="pocVarBtn" data-pb="var" data-pp-open aria-haspopup="listbox" aria-expanded="false" title="Choose what the map shows"><span class="pb-vn">${escName(s ? s.label : 'Choose a variable')}</span>${CARET}</button>${s ? auditBadge(s, lens.year) : ''}</div>`;
  let views = '';
  let years = '';
  if (elections) {
    const e = pref.e;
    const on = r?.view || null;
    views = `<div class="seg pb-views" role="group" aria-label="View">${VIEWS.map(([v, l]) => {
      const ok = !!seriesFor(e, pref.party, v);
      const tip = !ok && v === 'swing' ? ` title="${esc(`No ${e?.prev ? e.prev.label : 'earlier election'} figures to compare with`)}"` : '';
      return `<button data-pb="view" data-v="${v}" class="${on === v ? 'on' : ''}"${ok ? '' : ' disabled'}${tip} aria-pressed="${on === v}">${l}</button>`;
    }).join('')}</div><button class="pb-party" data-pb="party" data-pp-open aria-haspopup="listbox" aria-expanded="false" title="Party"><span class="pb-k">Party</span><span class="pb-pn">${esc(pref.party || '')}</span>${CARET}</button>`;
    years = `<div class="pb-steps" role="group" aria-label="Elections">${M.list.map((x) => `<button data-pb="etick" data-i="${x.i}" class="pb-y ${x.house}${x === e ? ' on' : ''}" title="${esc(x.label)}" aria-pressed="${x === e}"><small>${x.house === 'ae' ? 'AS' : 'LS'}</small><b>${x.year}</b></button>`).join('')}</div>`;
  } else {
    const ys = lens.years || [];
    const per = s.period;
    const canChange = ys.length >= 2 && !lens.categorical && CTX.cfg.features.change_mode;
    const ch = lens.mode === 'change';
    if (canChange) views = `<div class="seg pb-views" role="group" aria-label="Value or change">${[['value', 'Value'], ['change', 'Change']].map(([v, l]) => `<button data-pb="mode" data-v="${v}" class="${lens.mode === v ? 'on' : ''}" aria-pressed="${lens.mode === v}">${l}</button>`).join('')}</div>`;
    const since = ch ? `<span class="pb-since">since ${esc(periodLabel(lens.from, false, per))}</span>` : '';
    if (ys.length >= 2 && ys.length <= 9) {
      years = `<div class="pb-steps" role="group" aria-label="Years">${ys.map((y) => `<button data-pb="year" data-y="${y}" class="pb-y${y === lens.year ? ' on' : ''}" aria-pressed="${y === lens.year}"${ch && y <= lens.from ? ' disabled' : ''}><b>${esc(periodLabel(y, false, per))}</b></button>`).join('')}${since}</div>`;
    } else if (ys.length > 9) {
      const i = ys.indexOf(lens.year);
      years = `<div class="pb-steps pb-stepper"><button data-pb="yprev" class="pb-arrow" aria-label="Earlier year"${i <= 0 || (ch && ys[i - 1] <= lens.from) ? ' disabled' : ''}>${CHEV_L}</button><span class="pb-y on"><b>${esc(periodLabel(lens.year, false, per))}</b></span><button data-pb="ynext" class="pb-arrow" aria-label="Later year"${i >= ys.length - 1 ? ' disabled' : ''}>${CHEV_R}</button>${since}</div>`;
    } else if (lens.year != null) years = `<div class="pb-steps"><span class="pb-y on pb-only"><b>${esc(periodLabel(lens.year, false, per))}</b></span></div>`;
  }
  el.querySelector('.pb-top').innerHTML = `${chooser}<div class="pb-view">${views}</div>`;
  el.querySelector('.pb-years').innerHTML = years;
  el.querySelector('.pb-years').hidden = !years;
  fit();
  if (POP?.dataset.kind === 'party') closePop();
}
