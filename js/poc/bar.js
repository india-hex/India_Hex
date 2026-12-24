// "Map shows": the one control for what the map shows, bottom centre of the map.
//   the variable   a button with its name and audit badge; its list is grouped by topic, has a search box at the
//                  top and "All variables…" (the tree / columns explorer) as its last line
//   the legend     India's own legend element (#legend), moved in here
//   the years      large steps: every election in order, or the variable's own years
//   the view       Seats | Vote share | Swing and a party (elections), else Value | Change
// Every list opens upward in a fixed layer above everything (#pocPop), scrolling inside itself.
// It reads the store, so whatever put a variable on the map (explorer, topic cards, search, stories) shows here,
// and writes to it the same way the explorer does.
import { lensOf, seriesById, familyOf, yearLabel, markOf } from '../lens.js';
import { esc, escName } from '../scales.js';
import { auditBadge } from '../data/env.js';
import { openExplorer, matches } from '../ui/explorer.js';
import { togglePlay, isPlaying } from '../ui/controls.js';
import { model, many, seriesFor, partiesIn, readLens, HOUSE_NAME } from './model.js';

let CTX = null;
let el = null;
/** The bar's memory: the election and party it last showed, and the view (seats, share, swing). */
const pref = { e: null, party: null, view: null };
/** India: the party was chosen by the viewer (kept from state to state), not just the one a state starts with. */
let chosen = false;

const CHEV_L = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>';
const CHEV_R = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>';
const VIEWS = [['seats', 'Seats'], ['share', 'Vote share'], ['swing', 'Swing']];

export const barPref = () => pref;

/** The small arrow at the bar's top right folds it to one line (the variable and its year); kept for the next visit. */
const FOLD = 'indiahex.barfold';
const folded = () => { try { return localStorage.getItem(FOLD) === '1'; } catch { return false; } };
function fold(on, keep = false) {
  const b = el.querySelector('.pb-fold');
  el.classList.toggle('is-fold', on);
  b.innerHTML = on ? CARET : '<svg class="pb-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  b.title = on ? 'Show the years, views and legend' : 'Fold this bar to one line';
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-expanded', String(!on));
  if (keep) { try { localStorage.setItem(FOLD, on ? '1' : '0'); } catch { /* private mode */ } }
}

/** The election and party the bar starts from in the model's state: its latest Assembly election, its first party.
 *  True when the party is one the viewer chose. */
export function resetPref() {
  const M = model();
  const lastAe = [...M.list].reverse().find((e) => e.house === 'ae' && e.seats);
  pref.e = lastAe || M.list[M.list.length - 1] || null;
  if (!chosen || !M.parties.includes(pref.party)) { pref.party = M.parties[0] || null; chosen = false; }
  pref.view = null;
  return chosen;
}

/** India: a state starts with the party that won most seats in its latest election, until the viewer chooses one. */
function lead(e, party) {
  if (!many() || chosen || e !== pref.e || pref.view === 'share' || pref.view === 'swing' || party === pref.party || !seriesFor(e, party, 'share')) return;
  pref.party = party;
  render();
  CTX.poc.renderPanel?.(); // the Elections card names the party too
}

export function initBar(ctx) {
  CTX = ctx;
  resetPref();
  el = document.createElement('section');
  el.className = 'poc-bar';
  el.id = 'pocBar';
  el.setAttribute('aria-label', 'What the map shows');
  el.innerHTML = '<button type="button" class="pb-fold" data-pb="fold" aria-controls="pocBar"></button><div class="pb-top"></div><div class="pb-mid"><div class="pb-years"></div></div>';
  fold(folded());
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
  // the timer of "play the years" stops a moment after the last year: draw its button again then
  ctx.S.on(['var', 'year', 'mode', 'from', 'density', 'scale'], () => { render(); if (isPlaying()) setTimeout(render, 1500); });
  el.addEventListener('change', (e) => {
    if (e.target.dataset?.pbKind != null) ctx.act.pickVar(e.target.value);
    else if (e.target.dataset?.pbFrom != null) ctx.S.set({ from: +e.target.value });
  });
  ctx.poc.bar = { apply, setElection, pref, lead, peek };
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
  ctx.act.basesDrawn = () => requestAnimationFrame(() => { bmLabel(); if (POP?.dataset.kind === 'bm') bmFill(); }); // hexagon names: the switch and its hint follow the map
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
  if (r && !r.view) {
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

/** What a button of the bar would put on the map, or null: its numbers are fetched ahead (js/prefetch.js). */
function peek(b) {
  const M = model();
  const k = b.dataset.pb;
  const lens = lensOf(CTX.S.get());
  if (k === 'year') return { year: +b.dataset.y };
  if (k === 'mode') return { mode: b.dataset.v };
  if (k === 'yprev' || k === 'ynext') return { year: (lens.years || [])[(lens.years || []).indexOf(lens.year) + (k === 'ynext' ? 1 : -1)] ?? lens.year };
  if (k !== 'etick' && k !== 'view') return null;
  const r = readLens(lens);
  const e = k === 'view' ? pref.e : M.list[+b.dataset.i];
  const level = e?.house === 'ge' ? 'pc' : 'ac';
  if (k === 'etick' && r && !r.view) { // another series of an election: the same one in that election (setElection)
    const from = M.houseOfId(lens.id);
    const s = from && seriesById(`${M.prefix[e.house]}${lens.id.slice(M.prefix[from].length)}`);
    if (s && (s.years || []).includes(e.year)) return { var: s.id, year: e.year, mode: 'value', level };
  }
  const v = k === 'view' ? b.dataset.v : r?.view || pref.view || 'seats';
  const x = seriesFor(e, pref.party, v) || seriesFor(e, pref.party, 'share') || seriesFor(e, pref.party, 'seats');
  return x && { var: x.id, year: x.year, mode: x.mode || 'value', from: x.from ?? null, density: false, level };
}

function onClick(e) {
  e.target.closest('.lcov')?.classList.toggle('open'); // phones show the data note's first line until it is tapped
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
  else if (k === 'density') CTX.S.set({ density: !CTX.S.get().density });
  else if (k === 'scale') CTX.S.set({ scale: CTX.S.get().scale === 'india' ? 'relative' : 'india' });
  else if (k === 'fold') { closePop(); fold(!el.classList.contains('is-fold'), true); fit(); }
  else if (k === 'play') { togglePlay(); render(); }
}

// ---- the map style chooser ----------------------------------------------------------------------------------
const bmState = () => {
  const b = document.getElementById('bases');
  const styles = [...(b?.querySelectorAll('[data-bm]') || [])].map((x) => ({ id: x.dataset.bm, label: x.textContent.trim(), on: x.classList.contains('on') }));
  const labels = [...(b?.querySelectorAll('input[data-ov], input[data-hxn]') || [])].map((x) => ({ id: x.dataset.ov || 'hexnames', label: x.closest('label')?.textContent.trim() || x.dataset.ov, on: x.checked, off: x.disabled }));
  return { styles, labels, hint: b?.querySelector('.ov-hint')?.textContent || '' };
};
function bmLabel() {
  const bm = document.getElementById('pocBm');
  if (!bm) return;
  const { styles, labels } = bmState();
  const k = labels.filter((x) => x.on && !x.off).length;
  bm.innerHTML = `${esc(styles.find((x) => x.on)?.label || 'Map')}${CARET}`;
  bm.title = `Map style and labels${k ? ` (${k} label layer${k > 1 ? 's' : ''} on)` : ''}`;
}
function bmHtml() {
  const { styles, labels, hint } = bmState();
  return `<div class="pp-list" role="listbox"><div class="pp-h">Map style</div>${styles.map((x) => `<button class="pp-i${x.on ? ' on' : ''}" data-bmx="${esc(x.id)}" role="option" aria-selected="${x.on}">${esc(x.label)}</button>`).join('')}
    ${labels.length ? `<div class="pp-h">Labels</div>${labels.map((x) => `<button class="pp-i pp-tog${x.on && !x.off ? ' on' : ''}" data-ovx="${esc(x.id)}"${x.off ? ' disabled title="Already part of this map style"' : ''}>${esc(x.label)}</button>`).join('')}` : ''}${hint ? `<div class="pp-none">${esc(hint)}</div>` : ''}</div>`;
}
/** The open chooser drawn again; the keyboard and the scroll stay where they were. */
function bmFill() {
  const at = POP.contains(document.activeElement) ? document.activeElement.dataset.ovx : null;
  const top = POP.scrollTop;
  POP.innerHTML = bmHtml();
  POP.scrollTop = top;
  if (at) POP.querySelector(`[data-ovx="${at}"]`)?.focus({ preventScroll: true });
}
function bmList(anchor) {
  const p = openPop(anchor, 'bm', bmHtml());
  p.addEventListener('click', (e) => {
    const s = e.target.closest('[data-bmx]');
    const o = e.target.closest('[data-ovx]');
    if (s) { document.querySelector(`#bases [data-bm="${s.dataset.bmx}"]`)?.click(); closePop(); return; }
    if (o && !o.disabled) { document.querySelector(o.dataset.ovx === 'hexnames' ? '#bases input[data-hxn]' : `#bases input[data-ov="${o.dataset.ovx}"]`)?.click(); requestAnimationFrame(() => { if (POP === p) bmFill(); }); }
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
/** 1 when every word is in the name itself: those come first in the search (the rest match by theme, note or place). */
const inName = (s, words) => (words.every((w) => `${s.label} ${(s.aka || []).join(' ')}`.toLowerCase().includes(w)) ? 1 : 0);
const ALL = '<button class="pp-i pp-all" data-pall data-ex-toggle>All variables…</button>';

function varList(anchor) {
  const cur = CTX.S.get().var;
  const M = model();
  const shown = new Set(); // a variable once, under its first topic
  const groups = M.topics.map((t) => {
    const vs = t.vars.map(seriesById).filter((s) => s && !shown.has(s.id));
    vs.forEach((s) => shown.add(s.id));
    if (!vs.length) return t.elections && many() ? `<div class="pp-h">${esc(t.title)}</div><div class="pp-none">${M.state ? `No votes on hexagons for ${escName(M.state.name)} yet: use Seats and Vote share in the bar.` : 'Choose a state first: elections are held state by state.'}</div>` : '';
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
    const hits = CTX.cfg.variables.filter((s) => matches(s, words)).sort((a, b) => inName(b, words) - inName(a, words)).slice(0, 60);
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
    chosen = true;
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

const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
/** India: the other ways to read a variable: its kinds (Places), per km², one scale for all of India, playing the years. */
function options(s, lens, st) {
  const f = CTX.cfg.features;
  const out = [];
  const fam = familyOf(s);
  if (fam) out.push(`<select class="pb-opt" data-pb-kind aria-label="Kind" title="${esc(`Which kind of ${fam[0].label}`)}">${fam.map((x, i) => `<option value="${esc(x.id)}"${x.id === s.id ? ' selected' : ''}>${i ? esc(x.label) : 'All kinds'}</option>`).join('')}</select>`);
  if (s.density && f.density_toggle) out.push(`<button class="pb-opt${lens.density ? ' on' : ''}" data-pb="density" aria-pressed="${!!lens.density}" title="Divide by area">Per km²</button>`);
  if (!lens.categorical && !lens.fixedBreaks) out.push(`<button class="pb-opt${st.scale === 'india' ? ' on' : ''}" data-pb="scale" aria-pressed="${st.scale === 'india'}" title="On: the same colours mean the same values everywhere in India. Off: colours fit the place in view">All-India scale</button>`);
  if (f.timeline && (lens.years || []).length >= 2) out.push(`<button class="pb-opt pb-play" data-pb="play" aria-label="${isPlaying() ? 'Pause' : 'Play through the years'}" title="${isPlaying() ? 'Pause' : 'Play through the years'}">${isPlaying() ? PAUSE : PLAY}</button>`);
  return out.join('');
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
  const elections = (lens.none && M.list.length > 0) || !!r;
  el.classList.toggle('is-none', lens.none);
  const chooser = `<div class="pb-var"><span class="pb-k">Map shows</span><button class="pb-vbtn" id="pocVarBtn" data-pb="var" data-pp-open aria-haspopup="listbox" aria-expanded="false" title="Choose what the map shows"><span class="pb-vn">${escName(s ? s.label : 'Choose a variable')}</span>${CARET}</button>${s ? auditBadge(s, lens.year) : ''}${s && lens.year != null ? `<span class="pb-when">${esc(r ? `${r.e.short}${markOf(s, lens.year)}` : yearLabel(s, lens.year))}</span>` : ''}</div>${lens.markNote ? `<div class="pb-mark" role="note">${esc(lens.markNote)}</div>` : ''}`;
  let views = '';
  let years = '';
  if (elections) {
    const e = pref.e;
    const on = r?.view || null;
    views = `<div class="seg pb-views" role="group" aria-label="View">${VIEWS.map(([v, l]) => {
      const ok = !!seriesFor(e, pref.party, v);
      const tip = !ok && v === 'swing' ? ` title="${esc(many() ? `No swing map: it needs this party's votes on hexagons in ${e?.prev ? `both ${e.prev.label} and ${e.label}` : 'an earlier election too'}` : `No ${e?.prev ? e.prev.label : 'earlier election'} figures to compare with`)}"` : '';
      return `<button data-pb="view" data-v="${v}" class="${on === v ? 'on' : ''}"${ok ? '' : ' disabled'}${tip} aria-pressed="${on === v}">${l}</button>`;
    }).join('')}</div><button class="pb-party" data-pb="party" data-pp-open aria-haspopup="listbox" aria-expanded="false" title="Party"><span class="pb-k">Party</span><span class="pb-pn">${esc(pref.party || '')}</span>${CARET}</button>`;
    // a hexagon view (not seats) of an election whose hexagons carry a mark (e.g. 2013*: India Hex's own estimate)
    // with no view on (e.g. Leading party), the series on the map marks its own house's years
    const sHouse = { Assembly: 'ae', 'Lok Sabha': 'ge' }[s?.menu?.[2]] || null;
    const hexOf = (x) => {
      const f = on && on !== 'seats' ? seriesFor(x, pref.party, on) : null;
      if (f) return seriesById(f.id);
      return !on && s && x.house === sHouse && (s.years || []).includes(x.year) ? s : null;
    };
    years = `<div class="pb-steps" role="group" aria-label="Elections">${M.list.map((x) => {
      const hs = hexOf(x), mk = markOf(hs, x.year);
      return `<button data-pb="etick" data-i="${x.i}" class="pb-y ${x.house}${x === e ? ' on' : ''}" title="${esc(x.label)}${mk ? ` (${mk} ${esc(hs.mark_note || '')})` : ''}" aria-pressed="${x === e}"><small>${x.house === 'ae' ? 'AS' : 'LS'}</small><b>${x.year}${mk}</b></button>`;
    }).join('')}</div>`;
  } else if (s) {
    const ys = lens.years || [];
    const canChange = ys.length >= 2 && !lens.categorical && CTX.cfg.features.change_mode;
    const ch = lens.mode === 'change';
    if (canChange) views = `<div class="seg pb-views" role="group" aria-label="Value or change">${[['value', 'Value'], ['change', 'Change']].map(([v, l]) => `<button data-pb="mode" data-v="${v}" class="${lens.mode === v ? 'on' : ''}" aria-pressed="${lens.mode === v}">${l}</button>`).join('')}</div>`;
    const since = !ch ? '' : many() && ys.length > 2
      ? `<label class="pb-since">since <select data-pb-from aria-label="Compare with">${ys.filter((y) => y < lens.year).map((y) => `<option value="${y}"${y === lens.from ? ' selected' : ''}>${esc(yearLabel(s, y))}</option>`).join('')}</select></label>`
      : `<span class="pb-since">since ${esc(yearLabel(s, lens.from))}</span>`;
    if (many()) views += options(s, lens, st);
    if (ys.length >= 2 && ys.length <= 9) {
      years = `<div class="pb-steps" role="group" aria-label="Years">${ys.map((y) => `<button data-pb="year" data-y="${y}" class="pb-y${y === lens.year ? ' on' : ''}" aria-pressed="${y === lens.year}"${ch && y <= lens.from ? ' disabled' : ''}${markOf(s, y) ? ` title="${esc(s.mark_note || '')}"` : ''}><b>${esc(yearLabel(s, y))}</b></button>`).join('')}${since}</div>`;
    } else if (ys.length > 9) {
      const i = ys.indexOf(lens.year);
      years = `<div class="pb-steps pb-stepper"><button data-pb="yprev" class="pb-arrow" aria-label="Earlier year"${i <= 0 || (ch && ys[i - 1] <= lens.from) ? ' disabled' : ''}>${CHEV_L}</button><span class="pb-y on"><b>${esc(yearLabel(s, lens.year))}</b></span><button data-pb="ynext" class="pb-arrow" aria-label="Later year"${i >= ys.length - 1 ? ' disabled' : ''}>${CHEV_R}</button>${since}</div>`;
    } else if (lens.year != null) years = `<div class="pb-steps"><span class="pb-y on pb-only"><b>${esc(yearLabel(s, lens.year))}</b></span></div>`;
  }
  el.querySelector('.pb-top').innerHTML = `${chooser}<div class="pb-view">${views}</div>`;
  el.querySelector('.pb-years').innerHTML = years;
  el.querySelector('.pb-years').hidden = !years;
  fit();
  if (POP?.dataset.kind === 'party') closePop();
}
