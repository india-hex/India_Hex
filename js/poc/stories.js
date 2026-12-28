// Stories (Karnataka POC): short guided tours from cfg.guide.stories (kapoc_ui.json, whose figures a script derives
// from the POC's own data). Each step flies to a place, sets what the map shows (an election, party and view on the
// map bar, or a variable and year), shows one headline number (with a small chart) and says in one line what to look
// for. A step can play years on the map before it settles, and ring the seat it talks about. Play and pause; Esc leaves.
import { addSearchItems } from '../ui/search.js';
import { units } from '../data/units.js';
import { esc, escName } from '../scales.js';
import { model } from './model.js';

let CTX = null;
let card = null;
let cur = null; // {story, i, year}: the step on show, and the year being played
let timer = null;
let playing = false;
let token = 0; // bumps on every step: a step's flights and year plays stop when another step starts
let res0 = null; // the hexagon setting before the story (a step can show seats only, without hexagons)
let lensWasOpen = false; // a story folds an open Layers panel (its card sits there) and opens it again after
/** Fold or restore the Layers panel without saving it as the reader's choice. */
const lensOpen = (open) => {
  const lens = document.getElementById('lens');
  if (!lens) return;
  lens.classList.toggle('closed', !open);
  document.getElementById('lensToggle')?.setAttribute('aria-expanded', String(open));
};
const isMobile = () => window.matchMedia('(max-width: 820px)').matches;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Until the map has drawn what it was given (or a cap), so each played year is seen for its full time. */
const drawn = (cap = 1500) => new Promise((r) => {
  const m = CTX.view.map;
  const onIdle = () => { clearTimeout(t); r(); };
  const t = setTimeout(() => { m.off('idle', onIdle); r(); }, cap);
  m.once('idle', onIdle);
  m.triggerRepaint();
});
const YEAR_MS = 1200;
const FLY_MS = 1800;
const I = {
  prev: '<svg viewBox="0 0 24 24"><path d="M14.5 6l-6 6 6 6"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9.5 6l6 6-6 6"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

const stories = () => (Array.isArray(CTX.cfg.guide?.stories) ? CTX.cfg.guide.stories : []);
/** Time on a step while playing: longer lines stay longer. */
const dwell = (s) => Math.min(12000, Math.max(6500, 3500 + 45 * String(s.text || '').length));
const unitByKey = (k) => {
  for (const lv of ['ac', 'pc', 'district']) {
    const u = units()[lv]?.find((x) => x.key === k);
    if (u) return { lv, u };
  }
  return null;
};

export function initStories(ctx) {
  CTX = ctx;
  ctx.poc.stories = { play, stop, current: () => cur && { id: cur.story.id, step: cur.i } };
  const ss = stories();
  if (!ss.length) return;
  addSearchItems(ss.map((s) => ({ kind: 'story', id: s.id, name: s.title, sub: s.sub || `${s.steps.length} steps`, tag: 'Story', aka: s.keywords || [] })), (id) => play(id));
  if (card) return;
  card = document.createElement('section');
  card.className = 'poc-story';
  card.id = 'pocStory';
  card.hidden = true;
  card.setAttribute('aria-live', 'polite');
  card.setAttribute('aria-label', 'Story');
  document.getElementById('stage').appendChild(card);
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ps]');
    if (!b) return;
    const k = b.dataset.ps;
    if (k === 'x') stop();
    else if (k === 'prev') step(cur.i - 1, false);
    else if (k === 'next') step(cur.i + 1, false);
    else if (k === 'play') { if (playing) pause(); else resume(); }
    else if (k === 'dot') step(+b.dataset.i, false);
  });
  document.addEventListener('keydown', (e) => {
    if (!cur) return;
    const t = document.activeElement;
    if (t && ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
    if (e.key === 'Escape') { e.stopPropagation(); stop(); }
    else if (e.key === 'ArrowRight') step(cur.i + 1, false);
    else if (e.key === 'ArrowLeft') step(cur.i - 1, false);
  });
}

export function play(id) {
  const story = stories().find((s) => s.id === id);
  if (!story?.steps?.length || !card) return;
  clearTimeout(timer); // the story playing before this one must not move this one on
  timer = null;
  if (!cur) {
    res0 = CTX.S.get().res;
    lensWasOpen = !document.getElementById('lens')?.classList.contains('closed');
    if (lensWasOpen) lensOpen(false);
    if (CTX.S.get().var2) CTX.two.remove(); // a story is told on one map
  }
  cur = { story, i: -1, year: null };
  playing = true;
  document.documentElement.classList.add('poc-storying');
  step(0, true);
}

export function stop() {
  clearTimeout(timer);
  timer = null;
  playing = false;
  token++;
  ring(null);
  if (cur && res0 != null) CTX.S.set({ res: res0 });
  if (cur && lensWasOpen) lensOpen(true);
  lensWasOpen = false;
  cur = null;
  if (card) card.hidden = true;
  document.documentElement.classList.remove('poc-storying');
  CTX.poc.seatHex?.get() !== 'off' && CTX.poc.seatHex?.set('off');
}

function pause() { playing = false; clearTimeout(timer); timer = null; render(); }
function resume() {
  if (!cur) return;
  playing = true;
  if (cur.i >= cur.story.steps.length - 1) step(0, true);
  else { render(); schedule(); }
}
function schedule() {
  clearTimeout(timer);
  if (!playing || !cur) return;
  const s = cur.story.steps[cur.i];
  const pr = card.querySelector('.ps-prog');
  if (pr) { pr.classList.remove('run'); void pr.offsetWidth; pr.classList.add('run'); }
  timer = setTimeout(() => {
    if (!cur) return;
    if (cur.i < cur.story.steps.length - 1) step(cur.i + 1, true);
    else { playing = false; render(); }
  }, dwell(s));
}

/** Put a step's `show` on the map, at its own year or at another one (while playing years). */
async function show(sh, year = sh.year) {
  const { act, S } = CTX;
  if (sh.house) {
    const e = model().list.find((x) => x.house === sh.house && x.year === year);
    if (e) await CTX.poc.bar.apply(e, sh.party, sh.view);
  } else if (sh.var) {
    if (S.get().var !== sh.var) act.pickVar(sh.var);
    const playingYear = year !== sh.year;
    S.set({ ...(year != null ? { year } : {}), mode: playingYear ? 'value' : sh.mode || 'value', ...(!playingYear && sh.from != null ? { from: sh.from } : {}) });
  }
}

/** Go to step i: place, what the map shows, seat hexagons; then its line. Stepping by hand pauses the tour. */
async function step(i, auto) {
  if (!cur) return;
  const n = cur.story.steps.length;
  if (i < 0 || i >= n) return;
  if (!auto) { playing = false; clearTimeout(timer); }
  const tok = ++token;
  cur.i = i;
  cur.year = null;
  const s = cur.story.steps[i];
  render();
  const { act, S } = CTX;
  const p = s.place || { level: 'state' };
  let bbox = CTX.cfg.bbox || null;
  if (p.level === 'state') {
    const st = S.get();
    if (st.sel || st.hex) S.set({ sel: null, hex: null, panel: 'place', filter: '' }); // as clearSelection, without its own flight
  } else {
    const u = units()[p.level]?.find((x) => x.key === p.key);
    if (u) { act.select(p.level, u.id, { fly: false }); bbox = u.bbox; }
  }
  if (isMobile()) {
    const side = document.getElementById('side');
    if (!side.classList.contains('peek')) { side.classList.add('peek'); await wait(320); if (tok !== token) return; }
  }
  fly(bbox, p.level === 'state');
  ring(s.ring || null);
  const sh = s.show || {};
  const years = (s.play?.years || []).filter((y) => y != null);
  await show(sh, years.length ? years[0] : sh.year);
  if (tok !== token) return;
  if (s.level) S.set({ level: s.level });
  S.set({ res: s.hex === 'off' ? 'off' : res0 === 'off' ? 'auto' : res0 });
  CTX.poc.seatHex?.set(s.seathex || 'off');
  for (const [k, y] of years.entries()) { // play the years on the map, then settle on the step's own
    if (k) { await show(sh, y); if (tok !== token) return; if (s.level) S.set({ level: s.level }); }
    await drawn();
    if (tok !== token) return;
    cur.year = y;
    render(true);
    await wait(calm() ? 300 : YEAR_MS);
    if (tok !== token) return;
  }
  if (years.length) {
    cur.year = null;
    if (years[years.length - 1] !== sh.year || sh.mode || sh.from != null) { await show(sh); if (s.level) S.set({ level: s.level }); }
    render(true);
  }
  if (tok === token) schedule();
}

/** Fly to a place, clear of the map bar, the floating buttons and the story card itself. */
function fly(bbox, state) {
  if (!bbox || !CTX.fit) return;
  const m = CTX.view.map;
  const box = m.getContainer().getBoundingClientRect();
  const c = card.getBoundingClientRect();
  const base = CTX.poc.padding?.();
  let pad;
  if (base && !isMobile()) {
    pad = { ...base, bottom: Math.max(base.bottom, box.bottom - c.top + 18) };
  } else {
    const below = [document.getElementById('pocBar'), document.getElementById('side')].map((el) => el?.getBoundingClientRect().top).filter((t) => t > box.top + 100);
    pad = { top: Math.max(20, c.bottom - box.top + 14), bottom: Math.max(20, box.bottom - Math.min(box.bottom, ...below) + 14), left: 16, right: 64 };
  }
  const room = box.height - pad.top - pad.bottom;
  if (room < 120) { const k = Math.max(0, (box.height - 120) / (pad.top + pad.bottom)); pad.top *= k; pad.bottom *= k; }
  if (box.width - pad.left - pad.right < 120) { pad.left = 10; pad.right = 10; }
  CTX.fit(bbox, { padding: pad, duration: calm() ? 0 : FLY_MS, ...(state ? { maxZoom: 7 } : {}) });
}

// ---- the ring on the seat a step talks about ----------------------------------------------------------------------
// A map marker with a CSS pulse: it moves with the map and costs no map repaints (the map still goes idle).
let ringMarker = null;
function ring(k) {
  const hit = k && unitByKey(k);
  if (!hit?.u?.lp || !window.maplibregl) { ringMarker?.remove(); ringMarker = null; return; }
  if (!ringMarker) {
    const el = document.createElement('div');
    el.className = 'ps-ring';
    el.setAttribute('aria-hidden', 'true');
    ringMarker = new window.maplibregl.Marker({ element: el });
  }
  ringMarker.setLngLat(hit.u.lp).addTo(CTX.view.map);
}

// ---- the card ---------------------------------------------------------------------------------------------------
const NUM = /^([+−×]?)(\d[\d,]*(?:\.\d+)?)(.*)$/;
function fmtLike(x, model_) {
  const d = (model_.split('.')[1] || '').length;
  let s = x.toFixed(d);
  if (model_.includes(',')) {
    const [a, b] = s.split('.');
    const head = a.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    s = (a.length > 3 ? `${head},${a.slice(-3)}` : a) + (b ? `.${b}` : '');
  }
  return s;
}
/** The headline number counts up when a step opens. */
function countUp(el) {
  const m = el && NUM.exec(el.dataset.v || '');
  if (!m || calm()) return;
  const end = parseFloat(m[2].replace(/,/g, ''));
  if (!Number.isFinite(end) || end === 0) return;
  const t0 = performance.now();
  const go = (t) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (t - t0) / 700);
    const e = 1 - (1 - k) ** 3;
    el.textContent = `${m[1]}${fmtLike(end * e, m[2])}${m[3]}`;
    if (k < 1) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

function sparkHtml(sp, year) {
  if (!sp || !Array.isArray(sp.values) || !sp.values.length) return '';
  const vs = sp.values;
  const labels = sp.labels || [];
  let hi = sp.hi ?? -1;
  if (year != null) { const j = labels.indexOf(String(year)); if (j >= 0) hi = j; }
  const max = Math.max(...vs, 0) || 1;
  const min = Math.min(...vs, 0);
  const col = (j) => (sp.colors ? sp.colors[j] : sp.color) || null;
  if (sp.kind === 'line') {
    const w = 132; const h = 40; const lo = Math.min(...vs); const span = (Math.max(...vs) - lo) || 1;
    const pts = vs.map((v, j) => [(j / Math.max(1, vs.length - 1)) * (w - 6) + 3, h - 4 - ((v - lo) / span) * (h - 8)]);
    const [hx, hy] = pts[hi >= 0 ? hi : pts.length - 1];
    return `<div class="ps-spark line" aria-hidden="true"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="area" d="M${pts[0][0]},${h} L${pts.map((p) => p.join(',')).join(' L')} L${pts[pts.length - 1][0]},${h} Z"/><polyline points="${pts.map((p) => p.join(',')).join(' ')}"/><circle cx="${hx}" cy="${hy}" r="3.2"/></svg>
      <div class="ps-sl"><span>${esc(labels[0] || '')}</span><span>${esc(labels[labels.length - 1] || '')}</span></div></div>`;
  }
  const bars = vs.map((v, j) => {
    const c = col(j);
    const hpx = Math.max(3, Math.round(((v - min) / (max - min || 1)) * 100));
    return `<span class="ps-b${j === hi ? ' hi' : ''}"><span class="ps-bw"><i style="height:${hpx}%${c ? `;background:${esc(c)}` : ''}"></i></span><em>${esc(labels[j] || '')}</em></span>`;
  }).join('');
  return `<div class="ps-spark bars" aria-hidden="true">${bars}</div>`;
}

function render(yearOnly = false) {
  if (!card || !cur) return;
  const { story, i } = cur;
  const s = story.steps[i];
  const n = story.steps.length;
  if (yearOnly) {
    const sp = card.querySelector('.ps-spark');
    if (sp) sp.outerHTML = sparkHtml(s.spark, cur.year);
    const y = card.querySelector('.ps-year');
    if (y) { y.textContent = cur.year ?? ''; y.hidden = cur.year == null; }
    return;
  }
  card.hidden = false;
  const b = s.big;
  const hero = b ? `<div class="ps-hero${s.spark ? '' : ' solo'}">
      <span class="ps-num" data-v="${esc(b.value)}">${esc(b.value)}</span>
      <span class="ps-cap"><span class="ps-unit">${esc(b.unit || '')}</span>${b.note ? `<span class="ps-note">${esc(b.note)}</span>` : ''}</span>
      ${sparkHtml(s.spark, cur.year)}
    </div>` : '';
  card.innerHTML = `<div class="ps-top"><span class="ps-k">Story · ${i + 1} of ${n}</span><span class="ps-year"${cur.year == null ? ' hidden' : ''}>${cur.year ?? ''}</span>
      <div class="ps-ctl"><div class="ps-dots">${story.steps.map((_, j) => `<button data-ps="dot" data-i="${j}" class="${j === i ? 'on' : j < i ? 'done' : ''}" aria-label="Step ${j + 1}"></button>`).join('')}</div>
        <button data-ps="prev" aria-label="Previous step"${i === 0 ? ' disabled' : ''}>${I.prev}</button>
        <button class="ps-play" data-ps="play" aria-label="${playing ? 'Pause' : 'Play'}">${playing ? I.pause : I.play}</button>
        <button data-ps="next" aria-label="Next step"${i === n - 1 ? ' disabled' : ''}>${I.next}</button></div>
      <button class="ps-x" data-ps="x" aria-label="Leave the story" title="Leave the story (Esc)">${I.x}</button></div>
    <h3 class="ps-title">${escName(story.title)}</h3>
    ${hero}
    <p class="ps-text"><span class="ps-look">Look for</span>${esc(s.text)}</p>
    <div class="ps-prog"><i style="animation-duration:${dwell(s)}ms"></i></div>`;
  if (card.dataset.at !== `${story.id}:${i}`) { card.dataset.at = `${story.id}:${i}`; countUp(card.querySelector('.ps-num')); }
}
