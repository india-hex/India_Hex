// "Map shows": the one control for what the map shows, bottom centre of the map.
//   the variable   a button with its name and audit badge; its list (varlist.js) has a folding heading for each
//                  category, a search box at the top and "All variables…" (the tree / columns explorer) as its last line
//   the legend     India's own legend element (#legend), moved in here
//   the years      large steps: the elections of each house under its name (VS, LS), or the variable's own years
//   the view       Seats | Vote share | Swing and a party (elections), else Value | Change
// Every list opens upward in a fixed layer above everything (#pocPop), scrolling inside itself. The list for a third variable opens
// from the bar and from a button in the left panel (ui/more.js), wherever that has scrolled to: upward, downward or beside it.
// It reads the store, so whatever put a variable on the map (explorer, topic cards, search, stories) shows here,
// and writes to it the same way the explorer does.
import { lensOf, lens2Of, seriesById, familyOf, yearLabel, markOf } from '../lens.js';
import { esc, escName } from '../scales.js';
import { auditBadge } from '../data/env.js';
import { togglePlay, isPlaying, coverageNote } from '../ui/controls.js';
import { twoMode, whyFlat, heightWords, called, canSecond, NO_SECOND } from '../map/two.js';
import { canMore } from '../ui/more.js';
import { addStep } from '../store.js';
import { model, many, seriesFor, partiesIn, readLens, sameIn } from './model.js';
import { initVarList, openVarList, followVarList, pick } from './varlist.js';

let CTX = null;
let el = null;
/** The bar's memory: the election and party it last showed, and the view (seats, share, swing). */
const pref = { e: null, party: null, view: null };
/** India: the party was chosen by the viewer (kept from state to state), not just the one a state starts with. */
let chosen = false;

const CHEV_L = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>';
const CHEV_R = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>';
/** The houses on the bar: the short name stands once, before that house's years. */
const HOUSES = [['ae', 'VS', 'Vidhan Sabha'], ['ge', 'LS', 'Lok Sabha']];
const HOUSE = Object.fromEntries(HOUSES.map(([h, code, name]) => [h, { code, name }]));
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
  ctx.poc.swingComing = swingComing;
  resetPref();
  initVarList({ ctx, openPop, closePop, pref });
  el = document.createElement('section');
  el.className = 'poc-bar';
  el.id = 'pocBar';
  el.setAttribute('aria-label', 'What the map shows');
  el.innerHTML = '<button type="button" class="pb-fold" data-pb="fold" aria-controls="pocBar"></button><div class="pb-top"></div><div class="pb-mid"><div class="pb-years"></div></div><div class="pb-two" hidden></div>';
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
  document.addEventListener('pointerdown', (e) => { if (POP && !POP.contains(e.target) && !e.target.closest?.('[data-pp-open], .pp-scrim')) closePop(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && POP) { e.stopPropagation(); closePop(true); } }, true);
  let wide = window.innerWidth;
  window.addEventListener('resize', () => { // a phone's keyboard makes the window lower, not narrower: its sheet stays
    if (!POP?.classList.contains('is-sheet') || window.innerWidth !== wide) closePop();
    wide = window.innerWidth;
  });
  // the timer of "play the years" stops a moment after the last year: draw its button again then
  ctx.S.on(['var', 'year', 'mode', 'from', 'density', 'scale', 'var2', 'year2', 'view2'], () => { render(); if (isPlaying()) setTimeout(render, 1500); });
  ctx.S.on(['more'], () => { secondLine(); fit(); });
  // an election chosen by its booths (Layers) while another kind of variable is on the map: the bar and the right panel
  // take that election too
  ctx.S.on(['bel'], (st) => {
    const e = st.bel && !readLens(lensOf(st)) && model().list.find((x) => x.key === st.bel);
    if (!e || e === pref.e) return;
    pref.e = e;
    render();
    ctx.poc.onElection?.();
  });
  el.addEventListener('change', (e) => {
    if (e.target.dataset?.pbKind != null) ctx.act.pickVar(e.target.value);
    else if (e.target.dataset?.pbFrom != null) ctx.S.set({ from: +e.target.value });
    else if (e.target.dataset?.pbYear2 != null) ctx.S.set({ year2: +e.target.value });
  });
  ctx.poc.bar = { apply, setElection, pref, lead, peek, pick, draw: render, fit, second: secondLine, short: (on) => fold(on || folded()), third: (b) => (POP?.dataset.kind === 'var3' ? closePop() : openVarList(b, 'var3')) };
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
  ctx.two.barHere();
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
    const s = sameIn(lens.id, e);
    if (s) {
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
    const s = sameIn(lens.id, e);
    if (s) return { var: s.id, year: e.year, mode: 'value', level };
  }
  const v = k === 'view' ? b.dataset.v : r?.view || pref.view || 'seats';
  const x = seriesFor(e, pref.party, v) || seriesFor(e, pref.party, 'share') || seriesFor(e, pref.party, 'seats');
  return x && { var: x.id, year: x.year, mode: x.mode || 'value', from: x.from ?? null, density: false, level };
}

/** Nothing chosen: the first variable and all beside it leave the map in one step; place, zoom, level, hexagon size and base map stay. */
function clearAll() {
  if (POP && POP.dataset.kind !== 'var') closePop(); // the list of the first variable stays open and follows (followVarList)
  if (isPlaying()) togglePlay();
  addStep(); // the browser's back button brings them back
  CTX.S.set({ var: 'none', year: null, mode: 'value', from: null, density: false, compare: null, ...NO_SECOND });
  requestAnimationFrame(() => el.querySelector('#pocVarBtn')?.focus({ preventScroll: true }));
}

function onClick(e) {
  const note = e.target.closest('.lcov');   // the data note shows its first sentence until it is opened
  if (note) { const on = note.classList.toggle('open'), m = note.querySelector('.lcov-m'); if (m) { m.textContent = on ? 'Less' : 'More'; m.setAttribute('aria-expanded', on); } }
  const b = e.target.closest('[data-pb]');
  if (!b || b.disabled) return;
  const M = model();
  const k = b.dataset.pb;
  const lens = lensOf(CTX.S.get());
  if (k === 'var2') { if (POP?.dataset.kind === 'var2') closePop(); else openVarList(b, 'var2'); } else if (k === 'var3') CTX.poc.bar.third(b); else if (k === 'view2') CTX.S.set({ view2: b.dataset.v });
  else if (k === 'off2') { CTX.two.remove(); requestAnimationFrame(() => el.querySelector('#pocVar2Btn')?.focus({ preventScroll: true })); }
  else if (k === 'clear') clearAll();
  else if (k === 'var') { if (POP?.dataset.kind === 'var') closePop(); else openVarList(b); } else if (k === 'party') { if (POP?.dataset.kind === 'party') closePop(); else partyList(b); } else if (k === 'eprev' || k === 'enext') {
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
const OPENER = { var: '#pocVarBtn', var2: '#pocVar2Btn', var3: '.more-add', party: '.pb-party', bm: '#pocBm' };
/** Close the open list; `back`: the keyboard returns to the button that opened it. */
function closePop(back = false) {
  if (!POP) return;
  const { kind, by } = POP.dataset;
  POP.remove();
  POP = null;
  document.querySelector('.pp-scrim')?.remove();
  document.querySelectorAll('[data-pp-open]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
  if (back === true) document.querySelector(by === 'var3' ? '#pocVar3Btn' : OPENER[kind])?.focus({ preventScroll: true });
}
function openPop(anchor, kind, html) {
  closePop();
  const p = document.createElement('div');
  const vars = kind.startsWith('var');
  p.className = `poc-pop poc-pop-${vars ? 'var' : kind}${vars && kind !== 'var' ? ' is-second' : ''}`; // is-second: with a title
  p.id = 'pocPop';
  p.dataset.kind = kind;
  if (anchor.dataset.pb) p.dataset.by = anchor.dataset.pb; // a button of the bar
  p.innerHTML = html;
  document.body.appendChild(p);
  POP = p;
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  if (vars && window.innerWidth <= 820) { // a phone: a sheet from the bottom edge (css), the map dimmed behind it
    p.classList.add('is-sheet');
    const scrim = document.createElement('div');
    scrim.className = 'pp-scrim';
    scrim.addEventListener('click', () => closePop());
    p.before(scrim);
    return p;
  }
  if (kind === 'var3') { putBeside(p, r); return p; }
  // the list of variables keeps one height while its headings open and close, so nothing under the pointer jumps
  if (vars) p.style.height = `${Math.max(240, Math.min(640, window.innerHeight * 0.76, r.top - 14))}px`;
  else p.style.maxHeight = `${Math.max(160, Math.min(window.innerHeight * 0.6, r.top - 14))}px`;
  p.style.bottom = `${Math.round(window.innerHeight - r.top + 6)}px`;
  p.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - p.offsetWidth - 8, kind === 'party' ? r.right - p.offsetWidth : r.left)))}px`;
  return p;
}

/** A list whose button (r) can stand anywhere: above it, else below it, where there is room for a useful height; else on its right,
 *  as high as the window allows; else on the larger side. Always inside the window, and never over the button. */
function putBeside(p, r) {
  const W = window.innerWidth; const H = window.innerHeight;
  const EDGE = 8; const GAP = 6;
  const want = Math.min(640, H * 0.76);
  const up = r.top - GAP - EDGE; const down = H - r.bottom - GAP - EDGE;
  const some = Math.min(want, 400);
  const w = p.offsetWidth;
  const put = (left, top, h, from) => {
    Object.assign(p.style, { left: `${Math.round(Math.max(EDGE, Math.min(W - w - EDGE, left)))}px`, top: `${Math.round(top)}px`, height: `${Math.floor(h)}px`, transformOrigin: from });
  };
  const above = () => { const h = Math.min(want, up); put(r.left, r.top - GAP - h, h, '0 100%'); };
  const below = () => put(r.left, r.bottom + GAP, Math.min(want, down), '0 0');
  if (up >= some) above();
  else if (down >= some) below();
  else if (W - r.right - GAP - EDGE >= w) { const h = Math.min(want, H - 2 * EDGE); put(r.right + GAP, Math.max(EDGE, Math.min(H - EDGE - h, r.top + r.height / 2 - h / 2)), h, '0 50%'); }
  else if (up >= down) above(); else below();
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

/** Takes every chosen variable off the map (clearAll); there only while one is chosen. */
const CLEAR = '<button type="button" class="pb-clear" id="pocClear" data-pb="clear" title="Clear: show the map without any variable" aria-label="Clear all chosen variables from the map"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg><span class="pb-w">Clear</span></button>';

/** How room is made for it, from the least change to the most (css: pb-tight, pb-tighter labels; pb-xx "variable"; pb-x the word "Clear"). */
const WAYS = ['pb-tight', 'pb-tighter', 'pb-xx', 'pb-x'];
const CLEAR_WAYS = [[], ['pb-tight'], ['pb-tight', 'pb-xx'], ['pb-tight', 'pb-tighter'], ['pb-tight', 'pb-tighter', 'pb-xx'], ['pb-tight', 'pb-x'], WAYS];

/** Keep the bar short: name and view switch on one line, the year steps on one row (when they and the legend do not fit
 *  side by side, the legend goes under them). */
function fit() {
  if (!el) return;
  el.classList.remove('pb-stack', 'pb-tight', 'pb-tighter', 'pb-raise', 'pb-x', 'pb-xx');
  const two = el.querySelector('.pb-two');
  two.classList.remove('is-short', 'is-shorter');
  if (window.innerWidth <= 820) return;
  requestAnimationFrame(raise);
  // name and view switch on one line: on a narrow map the small "Party" and "Map shows" labels give way
  const top = el.querySelector('.pb-var');
  const view = el.querySelector('.pb-view');
  const under = () => top && view?.childElementCount && view.offsetTop > top.offsetTop + 4;
  // "Clear" never makes the bar higher than it is without it: the labels and "variable" of "+ Second variable" give way first, then its word
  const clear = el.querySelector('.pb-clear');
  if (clear) clear.style.display = 'none';
  if (under()) el.classList.add('pb-tight');
  if (under()) el.classList.add('pb-tighter');
  if (clear) {
    const most = el.offsetHeight;
    clear.style.display = '';
    const had = ['pb-tight', 'pb-tighter'].filter((c) => el.classList.contains(c));
    for (const way of CLEAR_WAYS) {
      el.classList.remove(...WAYS);
      el.classList.add(...had, ...way);
      if (el.offsetHeight <= most) break;
    }
  }
  // the second variable's line stays one line, so that the bar is as high as without "+ Third variable": first the words "With" and
  // "Remove" give way (its cross stays), then "variable"
  const [name2, view2] = ['.pb-var', '.pb-view'].map((x) => two.querySelector(x));
  const under2 = () => !!view2 && view2.offsetTop > name2.offsetTop + name2.offsetHeight / 2;
  if (under2()) two.classList.add('is-short');
  if (under2()) two.classList.add('is-shorter');
  const steps = el.querySelector('.pb-steps');
  const a = steps?.firstElementChild;
  const b = steps?.lastElementChild;
  const wrapped = () => a && b && b.offsetTop > a.offsetTop + 4;
  if (!wrapped()) return;
  el.classList.add('pb-stack');
  if (wrapped()) el.classList.remove('pb-stack'); // too narrow even alone: the legend stays beside them
}

/** The bar shares the bottom line with the map style chooser (left) and the scale (right). Where it would meet one of them it moves
 *  aside; with too little room between them its small words give way, "Clear" last; else it sits just above them. The scale's width
 *  follows the zoom: its largest is reserved, so that the bar never moves while zooming. */
const SCALE_MOST = 164;
function raise() {
  if (!el || window.innerWidth <= 820) return;
  const l = document.getElementById('pocBm')?.getBoundingClientRect();
  const sb = document.getElementById('statusbar');
  const r = sb && !sb.hidden ? sb.getBoundingClientRect() : null;
  const from = l?.width ? l.right + 8 : -Infinity;
  const to = r?.width ? r.right - Math.max(SCALE_MOST, r.width) - 8 : Infinity;
  const stage = el.offsetParent?.getBoundingClientRect();
  const middle = stage ? stage.left + stage.width / 2 : 0;
  const aside = () => { // how far from the middle it has to stand; null: too wide for the line
    const w = el.offsetWidth;
    return w > to - from ? null : Math.min(0, to - (middle + w / 2)) || Math.max(0, from - (middle - w / 2));
  };
  const was = el.className;
  let dx = aside();
  for (const way of el.querySelector('.pb-clear') ? [['pb-tight', 'pb-tighter', 'pb-xx'], ['pb-x']] : []) {
    if (dx != null) break;
    el.classList.add(...way);
    dx = aside();
  }
  if (dx == null) el.className = was;
  el.classList.toggle('pb-raise', dx == null);
  el.style.setProperty('--pb-dx', `${Math.round(dx || 0)}px`);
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

/**
 * The second variable's line (map/two.js): "With", its name (click: another one), its year, how it is shown, a third one for the left
 * panel (ui/more.js), and away with it.
 * Under it only what must be said: how tall the hexagons stand for what, and the data note of an election.
 */
function secondLine() {
  if (!el) return;
  const st = CTX.S.get();
  const two = twoMode(st);
  const box = el.querySelector('.pb-two');
  el.classList.toggle('is-two', two === 'maps');
  el.classList.toggle('has-two', !!two);
  box.hidden = !two;
  if (!two) { box.innerHTML = ''; return; }
  const l = lens2Of(st);
  const s = l.series;
  const { name, when } = called(l);
  const ys = l.years || [];
  const house = when.startsWith('VS ') || when.startsWith('LS ') ? when.slice(0, 3) : '';
  const year = ys.length > 1 ? `<select class="pb-opt pb-y2" data-pb="year2" data-pb-year2 aria-label="Year of ${esc(name)}">${ys.map((y) => `<option value="${y}"${y === l.year ? ' selected' : ''}>${house}${esc(yearLabel(s, y))}</option>`).join('')}</select>` : when ? `<span class="pb-y1">${esc(when)}</span>` : '';
  const flat = two === 'height' ? whyFlat() : '';
  const { legend: lg, legend2: lg2 } = CTX.rt;
  const words = two !== 'height' ? '' : flat ? `${esc(flat)} <button type="button" class="pb-lnk" data-pb="view2" data-v="maps">Show two maps</button>` : esc(heightWords(l, lg2?.lens.id === l.id && lg2.lens.year === l.year ? lg2.sc : null));
  const note = coverageNote(l);
  const third = !canMore(st) ? '' : `<button type="button" class="pb-opt pb-third" id="pocVar3Btn" data-pb="var3" data-pp-open aria-haspopup="dialog" aria-expanded="${POP?.dataset.by === 'var3'}" title="Does the relation hold when one more variable is taken into account? The answer stands in the left panel; the map stays as it is">+ ${st.more.length ? 'Another' : 'Third'}<span class="pb-w"> variable</span></button>`;
  const at = box.contains(document.activeElement) ? document.activeElement.closest('[data-pb]')?.dataset : null;
  box.innerHTML = `<div class="pb-var"><span class="pb-k">With</span><button type="button" class="pb-vbtn" id="pocVar2Btn" data-pb="var2" data-pp-open aria-haspopup="dialog" aria-expanded="${POP?.dataset.kind === 'var2'}" title="Choose another second variable"><span class="pb-vn">${escName(name)}</span>${CARET}</button>${auditBadge(s, l.year)}${when ? `<span class="pb-when">${esc(when)}</span>` : ''}${year}</div>
    <div class="pb-view"><div class="seg pb-views" role="group" aria-label="How the two variables are shown">${[['maps', 'Two maps', ''], ['height', 'Height', canSecond(s) ? 'One map: the colour is the first variable, how tall a hexagon stands is the second' : 'Only a variable with numbers can be shown as height']].map(([v, t, tip]) => `<button type="button" data-pb="view2" data-v="${v}" class="${two === v ? 'on' : ''}" aria-pressed="${two === v}"${tip ? ` title="${esc(tip)}"` : ''}${v === 'height' && !canSecond(s) ? ' disabled' : ''}>${t}</button>`).join('')}</div>${third}<button type="button" class="pb-opt pb-off" data-pb="off2" title="Remove the second variable" aria-label="Remove the second variable"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg><span class="pb-w">Remove</span></button></div>
    ${words ? `<div class="pb-tall${flat ? ' is-flat' : ''}" role="note">${words}</div>` : ''}${note && note !== coverageNote(lg?.lens) ? `<div class="legend pb-note2">${note}</div>` : ''}`;
  if (at) (box.querySelector(`[data-pb="${at.pb}"]${at.v != null ? `[data-v="${at.v}"]` : ''}`) || box.querySelector('#pocVar2Btn')).focus({ preventScroll: true }); // the last third one takes its button away
}

/** An election by its full name: "Vidhan Sabha 2023". */
const nameOf = (e) => `${HOUSE[e.house].name} ${e.year}`;

// ---- a swing: the seats the party did not contest both times --------------------------------------------------------
// There a hexagon's 0.0 is no swing: the relation block (ui/relation.js) leaves it out, and the map's hover text says so. Which seats they are
// is read from the results of both elections (politics.js): asked for here, once for each election and party; then map and panel are drawn again.
const asked = new Map();   // election and party -> true while it is on its way, false once nothing more comes
const swingId = ({ e, party }) => `${e.key}|${party}`;
async function swingSeats(r) {
  const k = swingId(r);
  if (CTX.poc.swingReady?.(r.e, r.party) || asked.has(k)) return;
  asked.set(k, true);
  await null;              // a page opened with a swing: politics.js starts right after the first drawing of this bar
  await CTX.poc.prepareSwing?.(r.e, r.party).catch((e) => console.error(e));
  asked.set(k, false);
  CTX.repaint();
  CTX.poc.renderPanel?.();
}
/** Is a lens a swing whose list of seats is still on its way? */
function swingComing(lens) {
  const r = readLens(lens);
  return r?.view === 'swing' && !CTX.poc.swingReady?.(r.e, r.party) && asked.get(swingId(r)) !== false;
}

export function render() {
  if (!el) return;
  const M = model();
  const st = CTX.S.get();
  const lens = lensOf(st);
  const r = readLens(lens);
  if (r) { pref.e = r.e; if (r.party) pref.party = r.party; pref.view = r.view || null; }
  if (r?.view === 'swing') swingSeats(r);
  const s = lens.none ? null : lens.series;
  const elections = (lens.none && M.list.length > 0) || !!r;
  el.classList.toggle('is-none', !!lens.none);
  const chooser = `<div class="pb-var"><span class="pb-k">Map shows</span><span class="pb-pair${s ? ' has-x' : ''}"><button class="pb-vbtn" id="pocVarBtn" data-pb="var" data-pp-open aria-haspopup="dialog" aria-expanded="${POP?.dataset.kind === 'var'}" title="Choose what the map shows"><span class="pb-vn">${escName(s ? s.label : 'Choose a variable')}</span>${CARET}</button>${s ? CLEAR : ''}</span>${s ? auditBadge(s, lens.year) : ''}${s && lens.year != null ? `<span class="pb-when">${esc(r ? `${HOUSE[r.e.house].code} ${yearLabel(s, lens.year)}` : yearLabel(s, lens.year))}</span>` : ''}${s && !twoMode(st) ? `<button type="button" class="pb-opt pb-add" id="pocVar2Btn" data-pb="var2" data-pp-open aria-haspopup="dialog" aria-expanded="${POP?.dataset.kind === 'var2'}" title="Show a second variable with this one: two maps side by side, or as height">+ Second<span class="pb-w"> variable</span></button>` : ''}</div>${lens.markNote ? `<div class="pb-mark" role="note">${esc(lens.markNote)}</div>` : ''}`;
  let views = '';
  let years = '';
  if (elections) {
    const e = pref.e;
    const on = r?.view || null;
    views = `<div class="seg pb-views" role="group" aria-label="View">${VIEWS.map(([v, l]) => {
      const ok = !!seriesFor(e, pref.party, v);
      const tip = !ok && v === 'swing' ? ` title="${esc(many() ? `No swing map: it needs this party's votes on hexagons in ${e?.prev ? `both ${nameOf(e.prev)} and ${nameOf(e)}` : 'an earlier election too'}` : `No ${e?.prev ? nameOf(e.prev) : 'earlier election'} figures to compare with`)}"` : '';
      return `<button data-pb="view" data-v="${v}" class="${on === v ? 'on' : ''}"${ok ? '' : ' disabled'}${tip} aria-pressed="${on === v}">${l}</button>`;
    }).join('')}</div><button class="pb-party" data-pb="party" data-pp-open aria-haspopup="listbox" aria-expanded="false" title="Party"><span class="pb-k">Party</span><span class="pb-pn">${esc(pref.party || '')}</span>${CARET}</button>`;
    // a hexagon view (not seats) of an election whose hexagons carry a mark (e.g. 2013*: India Hex's own estimate)
    // with no view on (e.g. Leading party), the series on the map marks its own house's years
    const sHouse = s?.menu?.[2] ? (s.menu[2] === 'Lok Sabha' ? 'ge' : 'ae') : null;
    const hexOf = (x) => {
      const f = on && on !== 'seats' ? seriesFor(x, pref.party, on) : null;
      if (f) return seriesById(f.id);
      return !on && s && x.house === sHouse && (s.years || []).includes(x.year) ? s : null;
    };
    const step = (x) => {
      const hs = hexOf(x), mk = markOf(hs, x.year);
      return `<button data-pb="etick" data-i="${x.i}" class="pb-y ${x.house}${x === e ? ' on' : ''}" title="${esc(nameOf(x))}${mk ? ` (${mk} ${esc(hs.mark_note || '')})` : ''}" aria-label="${esc(nameOf(x))}" aria-pressed="${x === e}"><b>${x.year}${mk}</b></button>`;
    };
    years = `<div class="pb-steps pb-houses${M.list.length > 16 ? ' is-many' : ''}" role="group" aria-label="Elections">${HOUSES.map(([h, code, name]) => {
      const xs = M.list.filter((x) => x.house === h);
      return xs.length ? `<div class="pb-house" style="--n:${xs.length}" role="group" aria-label="${name}"><span class="pb-hk" title="${name}" aria-hidden="true">${code}</span><span class="pb-hy">${xs.map(step).join('')}</span></div>` : '';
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
  // the keyboard stays on the button it was on, though the bar is drawn again
  const at = el.contains(document.activeElement) ? document.activeElement.closest('[data-pb]')?.dataset : null;
  const again = at && `[data-pb="${at.pb}"]${['i', 'v', 'y'].map((k) => (at[k] != null ? `[data-${k}="${at[k]}"]` : '')).join('')}`;
  el.querySelector('.pb-top').innerHTML = `${chooser}<div class="pb-view">${views}</div>`;
  el.querySelector('.pb-years').innerHTML = years;
  el.querySelector('.pb-years').hidden = !years;
  secondLine();
  if (again) el.querySelector(again)?.focus({ preventScroll: true });
  // phones: a house's years run in one row that a finger moves; the chosen one is in view
  for (const row of el.querySelectorAll('.pb-hy')) { const x = row.querySelector('.on'); if (row.scrollWidth > row.clientWidth) row.scrollLeft = x ? x.offsetLeft - row.offsetLeft - (row.clientWidth - x.offsetWidth) / 2 : row.scrollWidth; }
  fit();
  if (POP?.dataset.kind === 'party') closePop();
  followVarList(); // the open list marks what the map shows now
}
