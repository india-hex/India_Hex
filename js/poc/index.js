// Karnataka POC (team environment only; main.js loads this when one is open, so India never does).
// Three columns: the place panel (left), the map (centre), politics cards (right). On narrow screens and phones the
// right column becomes a second tab of the place panel (the phone's bottom sheet): Place | Politics.
// On the map: the map bar (bar.js), an "All variables" button for the explorer, and stories (stories.js).
import { buildModel } from './model.js';
import { initBar, render as renderBar } from './bar.js';
import { initPolitics } from './politics.js';
import { initTopics } from './topics.js';
import { initStories } from './stories.js';
import { initSeatHex } from './seathex.js';
import { renderPanel } from '../ui/panel.js';
import { toggleExplorer, isExplorerOpen } from '../ui/explorer.js';

const NARROW = '(max-width: 1100px)';
const PHONE = '(max-width: 820px)';
const isPhone = () => window.matchMedia(PHONE).matches;
const chev = (dir) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${dir === 'l' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'}"/></svg>`;
const kept = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const keep = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage off */ } };
const GRID = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/></svg>';

export function initPoc(ctx, { view = false } = {}) {
  ctx.poc = ctx.poc || {};
  buildModel(ctx.cfg);
  layout(ctx);
  initBar(ctx);
  initPolitics(ctx);
  initTopics(ctx);
  initStories(ctx);
  initSeatHex(ctx);
  import('./boothsearch.js').then((m) => m.initBoothSearch(ctx)).catch((e) => console.error(e));
  renderPanel();
  // the map's padding when it flies to a place: clear of the map bar and the floating buttons
  ctx.poc.padding = () => {
    if (window.matchMedia('(max-width: 820px)').matches) return null;
    const bar = document.getElementById('pocBar');
    const lens = document.getElementById('lens');
    // keep clear of an open Layers panel only while that still leaves the map a useful width
    const lw = lens.classList.contains('closed') ? 60 : lens.offsetLeft + lens.offsetWidth + 30;
    const left = document.getElementById('stage').offsetWidth - lw - 90 >= 150 ? lw : 60;
    return { top: (document.getElementById('lensbar')?.offsetHeight || 52) + 30, bottom: (bar ? bar.offsetHeight : 170) + 86, left, right: 90 };
  };
  // guide content arriving after the boot (tests): topics and stories again
  ctx.poc.setGuide = (g) => { ctx.cfg.guide = g; buildModel(ctx.cfg); initStories(ctx); renderPanel(); renderBar(); };
  window.indiaHex.poc = ctx.poc; // test hook (tools/)
  if (!ctx.S.get().sel && !view) ctx.fit(ctx.cfg.bbox || [74, 11.5, 78.6, 18.5], { duration: 0, maxZoom: 7 });
}

function layout(ctx) {
  const root = document.documentElement;
  const app = document.getElementById('app');
  const side = document.getElementById('side');
  // the left column keeps a width the viewer dragged it to; else the calibrated one (css/poc.css)
  try { if (localStorage.getItem('indiahex.sidew')) root.classList.add('poc-sidew'); } catch { /* storage off */ }
  document.getElementById('sideResize')?.addEventListener('pointerdown', () => root.classList.add('poc-sidew'));
  document.getElementById('sideResize')?.addEventListener('dblclick', () => root.classList.remove('poc-sidew'));

  const right = document.createElement('aside');
  right.className = 'poc-right';
  right.id = 'pocRight';
  right.setAttribute('aria-label', 'Politics');
  app.appendChild(right);

  // Place | Politics tabs (narrow screens and phones), under the search box
  const tabs = document.createElement('div');
  tabs.className = 'poc-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.innerHTML = '<button role="tab" data-ptab="place" aria-selected="true" class="on">Place</button><button role="tab" data-ptab="politics" aria-selected="false">Politics</button>';
  side.querySelector('.search').after(tabs);
  const setTab = (t) => {
    root.classList.toggle('poc-tab-politics', t === 'politics');
    tabs.querySelectorAll('[data-ptab]').forEach((b) => { const on = b.dataset.ptab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  };
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ptab]');
    if (!b) return;
    setTab(b.dataset.ptab);
    if (window.matchMedia('(max-width: 820px)').matches && side.classList.contains('peek')) side.classList.remove('peek');
  });
  const place = () => {
    const narrow = window.matchMedia(NARROW).matches;
    if (narrow && right.parentElement !== side) side.insertBefore(right, document.getElementById('pins'));
    if (!narrow && right.parentElement !== app) { app.appendChild(right); setTab('place'); }
    requestAnimationFrame(() => ctx.view.map.resize());
  };
  window.matchMedia(NARROW).addEventListener('change', place);
  place();

  // the explorer, always one labelled tap away on the map
  const all = document.createElement('button');
  all.className = 'poc-allvars';
  all.id = 'pocAllVars';
  all.dataset.exToggle = '';
  all.setAttribute('aria-haspopup', 'dialog');
  all.title = 'Every variable, as a tree or in columns (/)';
  all.innerHTML = `${GRID}<span>All variables</span>`;
  all.addEventListener('click', () => { toggleExplorer(); all.setAttribute('aria-expanded', String(isExplorerOpen())); });
  document.getElementById('stage').appendChild(all);

  const search = document.getElementById('search');
  if (search) search.placeholder = 'Search a place, variable or story';

  edges(ctx, app);
  strip();
}

/** Desktop: a labelled tab on each side panel's inner edge folds it, and at the screen edge brings it back;
 *  the right panel's inner edge is a grip that resizes it (kept on this device; double-click resets). The left
 *  panel keeps India's own fold and resize logic (js/ui/panels.js); only its controls look different here. */
function edges(ctx, app) {
  const root = document.documentElement;
  const stage = document.getElementById('stage');
  const resize = () => { requestAnimationFrame(() => ctx.view.map.resize()); setTimeout(() => ctx.view.map.resize(), 320); };
  const tab = (side) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `poc-edge poc-edge-${side}`;
    b.id = side === 'l' ? 'pocLTab' : 'pocRTab';
    stage.appendChild(b);
    return b;
  };
  const paint = (b, off, side, name) => {
    b.innerHTML = `${chev(off === (side === 'l') ? 'r' : 'l')}<span>${off ? name : 'Hide'}</span>`;
    b.title = `${off ? 'Show' : 'Hide'} the ${name.toLowerCase()} panel`;
    b.setAttribute('aria-expanded', String(!off));
    b.classList.toggle('off', off);
  };
  const lt = tab('l');
  const paintL = () => paint(lt, app.classList.contains('side-off'), 'l', 'Place');
  lt.addEventListener('click', () => document.getElementById(app.classList.contains('side-off') ? 'sideTab' : 'sideFold')?.click());
  new MutationObserver(paintL).observe(app, { attributes: true, attributeFilter: ['class'] });
  paintL();

  const rt = tab('r');
  const setR = (off, remember = true) => {
    root.classList.toggle('poc-r-off', off);
    paint(rt, off, 'r', 'Politics');
    if (remember) { keep('indiahex.fold.pocr', off ? '1' : null); resize(); }
  };
  rt.addEventListener('click', () => setR(!root.classList.contains('poc-r-off')));
  setR(kept('indiahex.fold.pocr') === '1', false);

  const grip = document.createElement('div');
  grip.className = 'poc-rgrip';
  grip.id = 'pocRGrip';
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.title = 'Drag to resize the panel · double-click to reset';
  stage.appendChild(grip);
  const clamp = (w) => Math.round(Math.min(Math.min(600, window.innerWidth * 0.42), Math.max(300, w)));
  const setW = (w, remember = false) => {
    if (w == null) { root.style.removeProperty('--poc-rw'); root.classList.remove('poc-rw'); } else { root.style.setProperty('--poc-rw', `${clamp(w)}px`); root.classList.add('poc-rw'); }
    if (remember) keep('indiahex.pocrw', w == null ? null : String(clamp(w)));
  };
  let drag = false;
  let raf = 0;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    drag = true;
    document.body.classList.add('resizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    setW(app.getBoundingClientRect().right - e.clientX);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; ctx.view.map.resize(); });
  });
  const end = (e) => {
    if (!drag) return;
    drag = false;
    document.body.classList.remove('resizing');
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
    setW(parseFloat(root.style.getPropertyValue('--poc-rw')), true);
    resize();
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { setW(null, true); resize(); });
  const w = +kept('indiahex.pocrw');
  if (w) setW(w);
}

/** Desktop: "Map shows" is one slim strip (name, badge, legend); its round button opens the scale, notes and years.
 *  Its own remembered state, so India's legend keeps its own. Phones keep India's behaviour. */
function strip() {
  const lb = document.getElementById('lensbar');
  const fb = document.getElementById('barFold');
  if (!lb || !fb) return;
  const paint = () => {
    const f = lb.classList.contains('folded');
    fb.innerHTML = chev('l');
    fb.title = f ? 'Show the scale, notes and years' : 'Back to one line';
    fb.setAttribute('aria-label', f ? 'Show the scale, notes and years' : 'Back to one line');
    fb.setAttribute('aria-expanded', String(!f));
  };
  if (!isPhone()) lb.classList.toggle('folded', kept('indiahex.pocbar') !== 'open');
  fb.addEventListener('click', (e) => {
    if (isPhone()) { setTimeout(paint); return; }
    e.stopImmediatePropagation();
    const f = lb.classList.toggle('folded');
    keep('indiahex.pocbar', f ? null : 'open');
    paint();
  }, true);
  window.matchMedia(PHONE).addEventListener('change', paint);
  paint();
  // "All variables" and Layers sit just under the strip's one-line height
  if (window.ResizeObserver) new ResizeObserver(() => { if (lb.classList.contains('folded') || isPhone()) document.documentElement.style.setProperty('--lb-h', `${lb.offsetHeight}px`); }).observe(lb);
}
