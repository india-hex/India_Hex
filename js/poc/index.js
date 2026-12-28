// The three-column layout, for India and for team environments (main.js loads it unless features.columns is off).
// Three columns: the place panel (left), the map (centre), politics cards (right). On narrow screens and phones the
// right column becomes a second tab of the place panel (the phone's bottom sheet): Place | Politics.
// On the map: the map bar (bar.js) and stories (stories.js). In the place panel: an "All variables" icon inside the
// search box (the explorer), and a selected hexagon's identity folded to one line.
import { SCOPE } from '../data/env.js';
import { unit, units } from '../data/units.js';
import { findCell } from '../data/hexstore.js';
import { lensOf, allSeries, seriesById } from '../lens.js';
import { nationPart } from '../data/nation.js';
import { fillStates } from '../data/seatfill.js';
import { buildModel, setState, many, homeState, model, seriesFor } from './model.js';
import { initBar, barPref, resetPref, render as renderBar } from './bar.js';
import { initPolitics, staysClosed, render as renderPolitics } from './politics.js';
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
  buildModel(ctx.cfg, many() ? stateInView(ctx.S.get()) : null);
  document.documentElement.classList.toggle('poc-india', many());
  if (many()) followState(ctx);
  layout(ctx);
  softYears(document.getElementById('side'));
  hexFold(document.getElementById('panel'));
  autoLayers();
  initBar(ctx);
  initPolitics(ctx);
  initTopics(ctx);
  initStories(ctx);
  initSeatHex(ctx);
  import('./boothsearch.js').then((m) => m.initBoothSearch(ctx)).catch((e) => console.error(e));
  import('./register.js') // the data register: a team environment's travels inside its data; India's sits beside its config
   .then((m) => m.initRegister(ctx, !SCOPE.env)).catch((e) => console.error(e));
  renderPanel();
  // the map's padding when it flies to a place: clear of the map bar and the floating buttons
  ctx.poc.padding = () => {
    if (isPhone()) return null;
    const bar = document.getElementById('pocBar');
    const lens = document.getElementById('lens');
    // keep clear of an open Layers panel only while that still leaves the map a useful width
    const lw = lens.classList.contains('closed') ? 40 : lens.offsetLeft + lens.offsetWidth + 30;
    const left = document.getElementById('stage').offsetWidth - lw - 70 >= 150 ? lw : 40;
    // all of India: as large as the map allows (a tall legend may cover some sea)
    if (many() && !ctx.S.get().sel) return { top: 16, bottom: Math.min(bar ? bar.offsetHeight : 100, 100) + 62, left, right: 64 };
    return { top: 60, bottom: (bar ? bar.offsetHeight : 110) + 78, left, right: 70 };
  };
  ctx.poc.renderPanel = renderPanel;
  // guide content arriving after the boot (tests): topics and stories again
  ctx.poc.setGuide = (g) => { ctx.cfg.guide = g; buildModel(ctx.cfg); initStories(ctx); renderPanel(); renderBar(); };
  window.indiaHex.poc = ctx.poc; // for the browser console and outside test scripts (no script in tools/ reads it)
  zoomTip();
  const home = () => ctx.fit(SCOPE.bbox, { duration: 0, maxZoom: SCOPE.env ? 7 : 5 });
  if (!ctx.S.get().sel && !view) {
    home();
    if (many() && !isPhone()) { // the columns take a moment to slide: frame India again in the map's final width
      const m = ctx.view.map;
      let moved = false;
      const own = (e) => { if (e.originalEvent) moved = true; };
      m.on('movestart', own);
      setTimeout(() => { m.off('movestart', own); if (!moved && !ctx.S.get().sel) { m.resize(); home(); } }, 420);
    }
  }
}

/** India: the state in view: the selected place's, else that of the election on the map; null for none. */
function stateInView(st) {
  const U = units();
  const s = lensOf(st).series;
  if (s?.nation) return null;   // an all-India layer (data/nation.js): the panels stay on India
  if (st.sel) return U.state[homeState(st.sel.level, unit(st.sel))] || null;
  return s?.menu?.[0] === 'Elections' ? U.state.find((u) => u.key === s.states?.[0]) || null : null;
}

/**
 * All India and one state show the same Lok Sabha map: a state opened from the all-India layer goes on with its own
 * layer (its bar then has all its elections), and from there back to all India with the all-India one, where both
 * exist. The id of that other layer, or null.
 */
function otherScope(st, prev) {
  const s = lensOf(st).series;
  if (!s || s.menu?.[0] !== 'Elections') return null;
  if (s.nation) {
    const u = st.sel && units().state[homeState(st.sel.level, unit(st.sel))];
    return (u && nationPart(s, u.key, st.year)?.id) || null;
  }
  // back to all India; also when places of another state are added to the one shown: only Lok Sabha has them together
  if (st.sel ? homeState(st.sel.level, unit(st.sel)) >= 0 : !prev?.sel) return null;
  const all = allSeries();
  if (/^r_\w+_ge\d{4}_win$/.test(s.id)) return all.find((x) => x.id === 'in_ge_lead' && fillStates(x, s.years[0]).some((f) => s.id.startsWith(`r_${f.el.key}_`)))?.id || null;
  return all.find((x) => x.nation?.parts.get(st.year)?.some((p) => p.s === s))?.id || null;
}

/**
 * The same for a state that the all-India map colours by seat result (data/seatfill.js: Telangana 2014, Andhra Pradesh
 * 2019 ...): its own official result, {e, party, view} for the bar. Null for a measure that results have no map of
 * (alliances, votes): the all-India map stays.
 */
function ownResult(st) {
  const s = lensOf(st).series;
  const u = s?.nation && st.sel && units().state[homeState(st.sel.level, unit(st.sel))];
  if (!u || !fillStates(s, st.year).some((f) => f.st === u.key)) return null;
  const party = /^(.+) vote share$/.exec(s.label)?.[1];
  if (s.id !== 'in_ge_lead' && !party) return null;
  setState(u);
  resetPref();
  const e = model().list.find((x) => x.house === 'ge' && x.year === st.year && x.el);
  const view = party ? 'share' : 'seats';
  if (e && seriesFor(e, party || barPref().party, view)) return { e, party: party || barPref().party, view };
  setState(null);
  resetPref();
  return null;
}

/** India: the bar, topics and politics follow the state in view (a hexagon's own state when no place is selected). */
function followState(ctx) {
  let t = 0;
  const go = (u) => {
    const view = barPref().view;
    const was = barPref().e;
    const lens = lensOf(ctx.S.get());
    const s = lens.series;
    const pre = s && !s.results && model().prefixOfId(s.id);
    if (!setState(u)) return;
    const kept = resetPref();
    if (staysClosed(ctx.S.get())) barPref().e = null; // "back" in the politics panel: its start page stays
    renderBar();
    // another state's election on the map: show this state's instead: the same house, the same year or the nearest one,
    // the same measure (leading party, leading alliance, turnout ...), else the same view (seats unless a party was chosen)
    if (u && barPref().e && s?.menu?.[0] === 'Elections' && s.states && !s.states.includes(u.key)) {
      const y = lens.year ?? was?.year;
      const e = was && model().list.filter((x) => x.house === was.house).sort((a, b) => Math.abs(a.year - y) - Math.abs(b.year - y) || b.year - a.year)[0] || barPref().e;
      const like = pre && view == null && (model().prefixes[e.house] || []).map((p) => seriesById(p + s.id.slice(pre.length))).find((x) => x && (x.years || []).includes(e.year));
      if (like) { barPref().e = e; ctx.S.set({ var: like.id, year: e.year, mode: 'value', level: e.house === 'ge' ? 'pc' : 'ac' }); } else ctx.poc.bar?.apply(e, barPref().party, view && (kept || view === 'seats') ? view : 'seats');
    }
    renderPolitics();
    renderPanel();
  };
  ctx.S.on(['sel', 'hex', 'var', 'year'], async (st, prev, changed) => {
    const k = ++t;
    const twin = changed?.has('sel') && !changed.has('var') && otherScope(st, prev);
    if (twin) { ctx.S.set({ var: twin, year: st.year }); return; }
    const own = changed?.has('sel') && !changed.has('var') && !st.hex && ownResult(st);
    if (own) { ctx.poc.bar.apply(own.e, own.party, own.view); renderBar(); renderPolitics(); renderPanel(); return; }
    if (lensOf(st).series?.nation) { if (setState(null)) { resetPref(); renderBar(); renderPanel(); } renderPolitics(); return; }
    if (st.hex && !st.sel) {
      const c = await findCell(st.hex).catch(() => null);
      if (k === t && c && c.s >= 0) go(units().state[c.s]);
    } else go(stateInView(st));
  });
}

/**
 * Layers hides itself on a desktop with a mouse: it starts open, folds to its button when the pointer has been away
 * for 1.2 s (not while a field in it has the keyboard, a slider is held or a story plays) and opens again when the
 * pointer comes back to where it was (plus 24 px) for 150 ms. A click on its button pins it open or closed; a second
 * click lets it hide itself again. The map does not move.
 */
function autoLayers() {
  const lens = document.getElementById('lens');
  const btn = document.getElementById('lensToggle');
  if (!lens || !btn || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let pinned = false; let auto = false; let armed = false; let box = null; let tOut = 0; let tIn = 0; let held = false; let raf = 0; let px = -1; let py = -1;
  const isOpen = () => !lens.classList.contains('closed');
  const set = (open) => { lens.classList.toggle('closed', !open); btn.setAttribute('aria-expanded', String(open)); };
  const clear = () => { clearTimeout(tOut); clearTimeout(tIn); tOut = 0; tIn = 0; };
  const story = () => document.documentElement.classList.contains('poc-storying');
  const busy = () => held || !!lens.querySelector(':focus-visible, select:focus, input[type="text"]:focus, input[type="search"]:focus, [aria-expanded="true"]:not(#lensToggle)');
  const within = (r, m) => px >= r.left - m && px <= r.right + m && py >= r.top - m && py <= r.bottom + m;
  const fold = () => {
    tOut = 0;
    if (pinned || story() || !isOpen()) return;
    if (busy() || within(lens.getBoundingClientRect(), 0)) { tOut = setTimeout(fold, 600); return; }
    box = lens.getBoundingClientRect();
    auto = true;
    armed = !within(box, 24); // it opens again only once the pointer has been away from its area
    set(false);
  };
  const look = () => {
    raf = 0;
    if (pinned || story()) { clear(); return; }
    if (isOpen()) {
      auto = false;
      box = lens.getBoundingClientRect();
      if (within(box, 0)) { clearTimeout(tOut); tOut = 0; } else if (!tOut) tOut = setTimeout(fold, 1200);
    } else if (auto && box) {
      if (!within(box, 24)) { armed = true; clearTimeout(tIn); tIn = 0; } else if (armed && !tIn) tIn = setTimeout(() => { tIn = 0; if (!pinned && !story() && within(box, 24)) set(true); }, 150);
    }
  };
  document.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse') return; px = e.clientX; py = e.clientY; if (!raf) raf = requestAnimationFrame(look); }, { passive: true });
  lens.addEventListener('makeroom', fold); // two maps need its place (map/two.js)
  lens.addEventListener('pointerdown', () => { held = true; });
  window.addEventListener('pointerup', () => { held = false; });
  btn.addEventListener('click', () => { // after India's own handler has folded or opened it
    pinned = !pinned;
    auto = false;
    clear();
    lens.classList.toggle('poc-pin', pinned);
    btn.setAttribute('aria-pressed', String(pinned));
    btn.title = pinned ? (isOpen() ? 'Layers kept open: click to let it hide itself' : 'Layers kept closed: click to let it hide itself') : 'Layers';
    if (!pinned && !isOpen()) { auto = !!box; armed = false; }
  });
}

/** A selected hexagon's identity (H8 hexagon · area · state, its id, seats, centre, links) folds to one line,
 *  "H8 hexagon in Gandhi Nagar", folded at first; the reader's choice is kept for the visit. */
function hexFold(root) {
  if (!root) return;
  const KEY = 'indiahex.pochid';
  const open = () => { try { return sessionStorage.getItem(KEY) === 'open'; } catch { return false; } };
  const fix = () => {
    // this fold replaces the card fold of the place panel (js/ui/panels.js), whose button is hidden here
    for (const band of root.querySelectorAll('section.band.folded')) band.classList.remove('folded');
    for (const band of root.querySelectorAll('section.band:not([data-hf])')) {
      band.dataset.hf = '';
      const kick = [...band.querySelectorAll(':scope > .kicker')].find((k) => /^H\d+ hexagon/.test(k.textContent.trim()));
      const acts = band.querySelector(':scope > .acts');
      if (!kick || !acts) continue;
      const body = document.createElement('div');
      body.className = 'poc-hid-body';
      body.id = 'pocHidBody';
      kick.before(body);
      for (let x = kick; x;) { const next = x.nextElementSibling; body.appendChild(x); if (x === acts) break; x = next; }
      const ac = band.querySelector('.meta [data-sel^="ac:"]')?.textContent.trim();
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'poc-hid';
      b.setAttribute('aria-controls', body.id);
      b.innerHTML = '<span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
      b.firstChild.textContent = `H${/^H(\d+)/.exec(kick.textContent.trim())[1]} hexagon${ac ? ` in ${ac}` : ''}`;
      // where hexagons have names (data/hexnames.js) the H3 index shows with the fold closed too
      if (band.dataset.hx) b.firstChild.insertAdjacentHTML('beforeend', `<small class="poc-hid-id">${band.dataset.hx}</small>`);
      const set = (on) => { b.setAttribute('aria-expanded', String(on)); body.hidden = !on; };
      b.addEventListener('click', () => {
        set(body.hidden);
        try { sessionStorage.setItem(KEY, body.hidden ? 'fold' : 'open'); } catch { /* storage off */ }
      });
      const row = document.createElement('div');
      row.className = 'poc-hid-row';
      body.before(row);
      row.append(b);
      const close = band.querySelector(':scope > .close');
      if (close) row.append(close);
      set(open());
    }
  };
  new MutationObserver(fix).observe(root, { childList: true, subtree: true });
  fix();
}

/** The figures' names in the place panel: the year after the name (" · 2025") in its own span, so it can take a softer tone. */
function softYears(root) {
  if (!root) return;
  const fix = () => {
    for (const fl of root.querySelectorAll('.fl:not([data-w])')) {
      fl.dataset.w = '';
      const t = [...fl.childNodes].find((x) => x.nodeType === 3 && x.data.includes(' · '));
      if (!t) continue;
      const i = t.data.indexOf(' · ');
      const w = document.createElement('span');
      w.className = 'fl-w';
      w.textContent = t.data.slice(i);
      t.data = t.data.slice(0, i);
      t.after(w);
    }
  };
  new MutationObserver(fix).observe(root, { childList: true, subtree: true });
  fix();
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
    if (isPhone() && side.classList.contains('peek')) side.classList.remove('peek');
  });
  const place = () => {
    const narrow = window.matchMedia(NARROW).matches;
    if (narrow && right.parentElement !== side) side.append(right);
    if (!narrow && right.parentElement !== app) { app.appendChild(right); setTab('place'); }
    requestAnimationFrame(() => ctx.view.map.resize());
  };
  window.matchMedia(NARROW).addEventListener('change', place);
  place();

  // the explorer: a grid icon at the right end inside the search box (and the last line of the variable list in the bar)
  const search = document.getElementById('search');
  if (search && ctx.cfg.guide?.stories?.length) search.title = search.title.replace('a variable', 'a variable, a story');
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'poc-allbtn';
  all.id = 'pocAllBtn';
  all.dataset.exToggle = '';
  all.setAttribute('aria-haspopup', 'dialog');
  all.title = 'All variables';
  all.setAttribute('aria-label', 'All variables');
  all.innerHTML = GRID;
  all.addEventListener('click', () => { toggleExplorer(); all.setAttribute('aria-expanded', String(isExplorerOpen())); });
  search?.after(all);

  edges(ctx, app, right);
}

/** Desktop. Each side panel hides from a round arrow in its own header row; folded, a slim labelled tab flush at
 *  the top of the screen edge brings it back. The right panel starts folded on screens under 1500 px and opens
 *  when a seat, district or Lok Sabha seat is chosen; once the reader folds or opens it, that wins for the visit.
 *  Its inner edge is a grip that resizes it (kept on this device; double-click resets). The left panel keeps
 *  India's own fold and resize logic (js/ui/panels.js); only its controls look different here. */
function edges(ctx, app, right) {
  const root = document.documentElement;
  const stage = document.getElementById('stage');
  const resize = () => { requestAnimationFrame(() => ctx.view.map.resize()); setTimeout(() => ctx.view.map.resize(), 320); };
  const tab = (side, name, open) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `poc-edge poc-edge-${side}`;
    b.id = side === 'l' ? 'pocLTab' : 'pocRTab';
    b.title = `Show the ${name.toLowerCase()} panel`;
    b.innerHTML = `${chev(side === 'l' ? 'r' : 'l')}<span>${name}</span>`;
    b.addEventListener('click', open);
    stage.appendChild(b);
  };
  tab('l', 'Place', () => document.getElementById('sideTab')?.click());

  const KEY = 'indiahex.pocr';
  const mine = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
  const setR = (off, byReader = false) => {
    root.classList.toggle('poc-r-off', off);
    if (byReader) { try { sessionStorage.setItem(KEY, off ? 'off' : 'open'); } catch { /* storage off */ } }
    resize();
  };
  tab('r', 'Politics', () => setR(false, true));
  const hide = document.createElement('button');
  hide.type = 'button';
  hide.className = 'poc-rhide';
  hide.id = 'pocRHide';
  hide.title = 'Hide the politics panel';
  hide.setAttribute('aria-label', 'Hide the politics panel');
  hide.innerHTML = chev('r');
  hide.addEventListener('click', () => setR(true, true));
  right.prepend(hide);
  const was = mine();
  const seat = (st) => st.sel && ['ac', 'pc', 'district'].includes(st.sel.level);
  // a link that already names a seat opens with its politics showing
  setR(was ? was === 'off' : window.innerWidth < 1500 && !seat(ctx.S.get()));
  ctx.S.on(['sel'], (st) => {
    if (!mine() && seat(st) && root.classList.contains('poc-r-off')) setR(false);
  });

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

/** Laptop screens at 100% browser zoom: the three columns fit best at about 80%. A website cannot set the browser's
 *  zoom, so a one-line tip says how, once per device; it leaves by itself when the reader zooms out (the page then
 *  has the room), on "OK", or after 25 s. Not on phones or touch screens. */
function zoomTip() {
  const KEY = 'indiahex.ztip';
  const roomy = () => window.innerWidth >= 1600;
  try { if (localStorage.getItem(KEY)) return; } catch { return; }
  if (roomy() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const stage = document.getElementById('stage');
  if (!stage) return;
  try { localStorage.setItem(KEY, '1'); } catch { /* storage off */ }
  const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || ''); // Chrome says "macOS", Safari "MacIntel"
  const k = mac ? '⌘' : 'Ctrl';
  const tip = document.createElement('div');
  tip.className = 'poc-ztip';
  tip.setAttribute('role', 'status');
  tip.innerHTML = `<span>This screen fits best at <b>80%</b> browser zoom: press <kbd>${k}</kbd> and <kbd>−</kbd> twice (<kbd>${k}</kbd> and <kbd>0</kbd> goes back).</span><button type="button">OK</button>`;
  const bye = () => { tip.remove(); window.removeEventListener('resize', onSize); clearTimeout(t); };
  const onSize = () => { if (roomy()) bye(); };
  const t = setTimeout(bye, 25000);
  tip.querySelector('button').addEventListener('click', bye);
  window.addEventListener('resize', onSize);
  stage.appendChild(tip);
  // between the Layers panel and the tools, so that it covers neither; where that is too narrow, above the map's bar
  const lens = document.getElementById('lens');
  const from = lens?.offsetParent ? lens.offsetLeft + lens.offsetWidth + 10 : 54;
  if (stage.clientWidth - from - 64 < 270) tip.classList.add('low');
  else { tip.style.left = `${from}px`; tip.style.right = '64px'; }
}
