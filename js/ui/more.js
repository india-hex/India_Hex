// A third to fifth variable beside the two on the map (store more), in the left panel only, under the dots of ui/relation.js.
//   the first of them   colours the dots (thirdFor); and the relation of the two is worked out again with it taken into account,
//                       and where it is low, middle and high
//   all of them         a table with the number of every pair; a click shows that pair on the map
// The rules for the list itself (never one of the two, gone with the second, another state's elections): map/two.js.
// The numbers and the words: data/relate.js. drawMore() writes only into the box it was given, so an older request never
// writes into a newer block.
import '../whole.js';
import { RAMPS, esc, escName, fmtValue, legendNums, rampFor } from '../scales.js';
import { lensOf, lens2Of, moreOf, hexValues, unitValues, yearLabel } from '../lens.js';
import { units, unit, isCombo, idsOf, childrenOf, LEVEL_FIELD } from '../data/units.js';
import { FEW, HEADS, resting, relation, withThird, thirdWords, level, expected, strength, shown, num, wordsOf } from '../data/relate.js';
import { called, moreEntry, MOST_MORE } from '../map/two.js';
import { showSide } from './panels.js';

let CTX = null;
let tok = 0;          // of the newest box: work for an older one stops
let BOX = null;       // the newest one
let KEYS = '';        // the button here that has the keyboard: drawn again, it gets it back

let SHOW = 0;         // one was chosen in the bar: until this moment its answer is brought into view and kept there

/** What a third variable is for: said in the fold of ui/relation.js until one is chosen. */
export const THIRD = 'does this hold where a third one is low, and where it is high? It colours the dots; the map stays.';

const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
const n0 = (x) => Math.round(x).toLocaleString('en-IN');

export function initMore(ctx) {
  CTX = ctx;
  document.addEventListener('focusin', (e) => {
    const b = e.target.closest?.('.rel-more [data-more]');
    if (b) KEYS = nameOf(b); else if (!e.target.closest?.('#pocPop')) KEYS = '';
  });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.rel-more, #pocPop')) KEYS = ''; }, true);
  for (const k of ['wheel', 'touchmove', 'pointerdown', 'keydown']) document.getElementById('panel').addEventListener(k, () => { SHOW = 0; }, { passive: true });
  // the panel is drawn again after every choice, and takes the block out and puts it back: the keyboard goes on where it was
  new MutationObserver(() => {
    if (!KEYS || !BOX?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
    (BOX.querySelector(KEYS) || BOX.querySelector('.more-add, .more-n'))?.focus({ preventScroll: true });
  }).observe(document.getElementById('panel'), { childList: true, subtree: true });
}
const nameOf = (b) => `${b.dataset.pair ? `[data-pair="${b.dataset.pair}"]` : `${b.closest('[data-id]') ? `.more-v[data-id="${b.closest('[data-id]').dataset.id}"] ` : ''}[data-more="${b.dataset.more}"]`}`;

// ---- values, and the five groups that colour the dots ----------------------------------------------------------------
const twice = (a, b) => a.id === b.id && a.year === b.year && a.mode === 'value' && !a.density;
/** The two have a number of their own: not with a category, one variable twice, or too few places (whyNot() says which). */
const measured = (q, lens, lens2) => !lens.categorical && !lens2.categorical && q.a.n >= FEW && !twice(lens, lens2);
/** Is one more offered beside the two on the map (the button in the bar)? How many places there are is not known yet: the block says it. */
export function canMore(st) {
  const [lens, lens2] = [lensOf(st), lens2Of(st)];
  return !!lens2 && !lens.none && !lens.categorical && !lens2.categorical && !twice(lens, lens2) && st.more.length < MOST_MORE;
}
function whyNot(q, lens, lens2) {
  const cats = [lens, lens2].filter((l) => l.categorical).map(name);
  if (cats.length) return `A third variable needs two amounts to compare: ${cats.join(' and ')} ${cats.length > 1 ? 'are categories' : 'is a category'}.`;
  if (twice(lens, lens2)) return 'Both variables are the same, so a third one has nothing to add.';
  return `Too few places here to look at a third variable: at least ${FEW} are needed.`;
}

/** A variable's values for the places of a question: all hexagons of the map, or all units of its level; null: none at this size. */
const valuesOf = (q, lens) => (q.cs ? hexValues(q.cs, lens) : unitValues(q.level, lens, units()).catch(() => null));

/** Five groups of about as many places each, the lowest values first. Equal values stay together, so there can be fewer.
 *  {of: the group of each value (-1: no value), edges: the lowest value of each group and the highest of all, none: places without a value} */
function fifths(v) {
  const s = v.filter((x) => x - x === 0).sort();
  const n = s.length;
  if (!n) return null;
  const first = (x, over) => { let a = 0; let b = n; while (a < b) { const m = (a + b) >> 1; if (over ? s[m] <= x : s[m] < x) a = m + 1; else b = m; } return a; };
  const from = [0];
  for (let k = 1; k < 5; k++) {
    const p = Math.round((k * n) / 5);
    const a = first(s[p], false); const b = first(s[p], true);   // the places with this very value
    const at = p - a <= b - p ? a : b;                           // the group ends before or after them, whichever is nearer
    if (at > from.at(-1) && at < n) from.push(at);
  }
  const lows = from.map((i) => s[i]);
  const of = new Int8Array(v.length).fill(-1);
  for (let i = 0; i < v.length; i++) if (v[i] - v[i] === 0) { let k = lows.length - 1; while (k && v[i] < lows[k]) k--; of[i] = k; }
  return { of, edges: [...lows, s[n - 1]], none: v.length - n };
}

const GROUND = { light: '#f5f3ee', dark: '#131417' };   // the panel's own colour (css/app.css --paper)
const LEAST = { light: 2.2, dark: 3.2 };                 // to 1 against the ground: many dots are drawn half transparent
const NONE = { light: '#c3beb3', dark: '#50535a' };     // no value: fainter than any group, so that these dots stay behind the others
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => { const p = rgb(a); const q = rgb(b); return hex(p.map((x, i) => x + (q[i] - x) * t)); };
const light = (h) => { const c = rgb(h).map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const contrast = (a, b) => { const p = light(a) + 0.05; const q = light(b) + 0.05; return p > q ? p / q : q / p; };
/** A ramp's colour a share t of the way up. */
const along = (ramp, t) => { const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1); const i = Math.min(ramp.length - 2, Math.floor(x)); return mix(ramp[i], ramp[i + 1], x - i); };

/** The colours of the groups on one of the two grounds: the variable's own ramp without the end that would vanish there. */
function coloursOn(lens, edges, theme) {
  const ground = GROUND[theme]; const least = LEAST[theme];
  const ramp = rampFor(lens);
  const k = edges.length - 1;
  if (lens.diverging) { // below and above 0: each its side; the pale middle in a grey that can be seen
    const most = Math.max(...edges.map(Math.abs)) || 1;
    return Array.from({ length: k }, (_, i) => { let c = along(ramp, 0.5 + (edges[i] + edges[i + 1]) / 4 / most); while (contrast(c, ground) < least) c = mix(c, '#5a5a5a', 0.1); return c; });
  }
  const seen = Array.from({ length: 65 }, (_, i) => i / 64).filter((t) => contrast(along(ramp, t), ground) >= least);
  const [a, b] = [seen[0], seen.at(-1)];
  return Array.from({ length: k }, (_, i) => along(ramp, k === 1 ? (a + b) / 2 : a + ((b - a) * i) / (k - 1)));
}

const KEEP = 2;               // third variables whose values stay in memory: at all-India H8 each takes about 20 MB
const kept = new WeakMap();   // an answer (relation()) -> {of: the newest third variables, by: what withThird() found for each so far}
/** The groups of a counted thing begin at whole numbers, as they are written: 0.3 people are "0". */
const written = (v, lens) => (lens.format === 'int' && !lens.density ? v.map(Math.round) : v);
/**
 * The first of the extra variables for the dots of a question of ui/relation.js: {lens, v: its values, one for each place of the answer
 * (q.a.at), colourOf(i): the colour of place i now, legend: html}; null: there is none, or it has no values here (drawMore says so).
 */
export async function thirdFor(q, st) {
  const lens = moreOf(st)[0];
  if (!lens || !measured(q, lensOf(st), lens2Of(st))) return null;
  const mine = kept.get(q.a) || kept.set(q.a, { of: new Map(), by: new Map() }).get(q.a);
  const key = `${lens.id}|${lens.year}`;
  const had = mine.of.get(key);
  if (had) { mine.of.delete(key); mine.of.set(key, had); return had; }   // the newest stands last
  const all = await valuesOf(q, lens);
  if (!all) return null;
  const { at } = q.a;
  const v = new all.constructor(at.length);
  for (let i = 0; i < v.length; i++) v[i] = all[at[i]];
  const g = fifths(written(v, lens));
  if (!g) return null;
  const z = { lens, v, key, by: all.partial ? new Map() : mine.by, ...paint(lens, g) };
  if (all.partial) return z;             // a file did not load: asked for again
  mine.of.set(key, z);
  for (const k of mine.of.keys()) if (mine.of.size > KEEP) mine.of.delete(k);
  return z;
}

const unitOf = (lens) => (lens.unitLabel && !['people', 'places', 'POIs', 'listings', 'votes', 'booths', 'electors'].includes(lens.unitLabel) ? lens.unitLabel : '');
/** A value in a sentence, as ui/relation.js writes it: only ₹ and % are named. */
const short = (v, lens) => { const u = unitOf(lens); return `${fmtValue(v, lens)}${u[0] === '₹' ? u.slice(1) : u[0] === '%' ? u : ''}`; };
const name = (l) => called(l).name;

/** The groups' colours and what they mean. Both themes at once, so that a change of theme needs nothing new. */
function paint(lens, { of, edges, none }) {
  const pal = { light: coloursOn(lens, edges, 'light'), dark: coloursOn(lens, edges, 'dark') };
  const now = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const k = edges.length - 1;
  const nums = (k === 1 && edges[0] === edges[1] ? [`all ${legendNums([edges[0]], lens)[0]}`] : legendNums(edges, lens)).map((t) => t.replace(/^0\.0+%$/, '0%'));
  const at = (i) => (nums.length === 1 ? 50 : (100 * i) / k);
  const { when } = called(lens);
  const words = `The dots' colours: ${name(lens)}, ${k === 1 ? nums.join(' to ') : `${k} groups from the lowest to the highest value: ${Array.from({ length: k }, (_, i) => `${nums[i]} to ${nums[i + 1]}`).join(', ')}`}${none ? `; grey: no value, ${n0(none)}` : ''}`;
  const legend = `<div class="mz" role="img" aria-label="${esc(words)}"><div class="mz-n"><b>${escName(name(lens))}</b> ${esc([when, unitOf(lens)].filter(Boolean).join(', '))}</div>
    <div class="mz-r">${pal.light.map((c, i) => `<i style="--l:${c};--d:${pal.dark[i]}"></i>`).join('')}</div>
    <div class="mz-t">${nums.map((t, i) => `<span style="left:${at(i)}%"${i && i < nums.length - 1 ? '' : ` class="${nums.length === 1 ? '' : i ? 'e' : 's'}"`}>${esc(t)}</span>`).join('')}</div>
    ${none ? `<div class="mz-0"><i style="--l:${NONE.light};--d:${NONE.dark}"></i>no value <small>${n0(none)}</small></div>` : ''}</div>`;
  return { legend, colourOf: (i) => { const t = now(); return of[i] < 0 ? NONE[t] : pal[t][of[i]]; }, swatch: `linear-gradient(135deg,${[0, 0.5, 1].map((x) => along(rampFor(lens), lens.diverging ? 0.1 + 0.8 * x : 0.3 + 0.6 * x)).join(',')})` };
}

// ---- the block under the chart ----------------------------------------------------------------------------------------
/**
 * Fills `box` for the question q: "+ Third variable"; the extra variables, a row each; whether the relation holds with the first of
 * them taken into account; the table of all pairs. What takes time comes a moment later.
 */
export function drawMore(box, q, st, lens, lens2) {
  const mine = ++tok;
  const live = () => mine === tok;
  const xs = moreOf(st);
  const can = measured(q, lens, lens2);
  BOX = box;
  box.innerHTML = '';
  if (!xs.length && (!can || q.a.rho == null)) return;
  const ls = [lens, lens2, ...xs];
  const pop = document.querySelector('#pocPop')?.dataset;
  const open = pop?.kind === 'var3' && !pop.by;
  box.innerHTML = `${xs.length ? `<ul class="more-l">${xs.map((l, i) => rowHtml(l, !i, xs.length > 1)).join('')}</ul>` : ''}
    ${!can ? `<p class="more-say">${escName(whyNot(q, lens, lens2))}</p>` : xs.length < MOST_MORE ? `<button type="button" class="more-add" data-more="add" data-pp-open aria-haspopup="dialog" aria-expanded="${open}">+ ${xs.length ? 'Another' : 'Third'} variable</button>` : ''}
    ${!can ? '' : xs.length ? `<div class="more-by"></div>${tableHtml(ls)}` : ''}`;
  if (xs.length && performance.now() < SHOW) intoView(box, live);
  const S = () => CTX.S.get();
  const put = (more) => CTX.S.set({ more });
  box.onclick = (e) => {
    const b = e.target.closest('[data-more]');
    if (!b) return;
    const id = b.closest('[data-id]')?.dataset.id;
    const own = S().more.find((x) => x.split(':')[0] === id);
    if (b.dataset.more === 'add') CTX.poc?.bar?.third(b);
    else if (b.dataset.more === 'first' && own !== S().more[0]) put([own, ...S().more.filter((x) => x !== own)]);
    else if (b.dataset.more === 'off') put(S().more.filter((x) => x !== own));
    else if (b.dataset.more === 'pair') { KEYS = '[data-pair="1,0"]'; onMap(ls, ...b.dataset.pair.split(',').map(Number)); }
  };
  box.onchange = (e) => {
    const id = e.target.closest('[data-more="year"]')?.closest('[data-id]').dataset.id;
    if (id) put(S().more.map((x) => (x.split(':')[0] === id ? moreEntry(id, +e.target.value) : x)));
  };
  if (!can) box.querySelector('.more-v').classList.add('no'); // it colours nothing here, but it can be seen and taken away
  if (!can || !xs.length) return;
  const oops = (e) => { if (e !== GONE) console.error(e); };
  holds(box.querySelector('.more-by'), q, st, lens, lens2, xs[0], live).catch(oops)
    .then(() => (live() ? fillTable(box, q, st, ls, live) : null)).catch(oops);
}

/** Before one is chosen in the bar: the panel opens, and the block comes into view when it is drawn with it, unless the reader scrolls first. */
export function showMore() {
  SHOW = performance.now() + 30000;
  showSide();
  document.querySelector('#panel [data-pltab="over"]:not(.on)')?.click();
}
/** Only the panel moves (scrollIntoView would move the whole page as well), at once, and the block stands clear of the tabs that stay at its top.
 *  For a few seconds it is held there: the panel can be drawn again, and what stands above the block can still grow. */
function intoView(box, live) {
  const panel = document.getElementById('panel');
  let seen = false;
  const go = () => {
    if (!live() || performance.now() > SHOW) return;
    if (box.isConnected) {
      if (!seen) { seen = true; box.classList.add('is-new'); SHOW = Math.min(SHOW, performance.now() + 4000); }
      const tabs = document.getElementById('sec-tabs')?.offsetHeight || 0;
      const off = box.getBoundingClientRect().top - panel.getBoundingClientRect().top - tabs;
      if (Math.abs(off) > 1) panel.scrollTo({ top: panel.scrollTop + off, behavior: 'instant' });
    }
    requestAnimationFrame(go);
  };
  go();
}

/** The block is gone: what is still being worked out for it stops. (KEYS stays: a new block may stand there in a moment.) */
export function stopMore() { tok++; BOX = null; }

function rowHtml(l, first, many) {
  const { name: n, when } = called(l);
  const ys = l.years || [];
  const house = /^[VL]S /.test(when) ? when.slice(0, 3) : '';
  const year = ys.length > 1 ? `<select class="more-y" data-more="year" aria-label="Year of ${esc(n)}">${ys.map((y) => `<option value="${y}"${y === l.year ? ' selected' : ''}>${house}${esc(yearLabel(l.series, y))}</option>`).join('')}</select>` : when ? `<span class="more-y1">${esc(when)}</span>` : '';
  return `<li class="more-v${first ? ' on' : ''}" data-id="${esc(l.id)}"><button type="button" class="more-n" data-more="first" aria-pressed="${first}" title="${first ? 'Colours the dots' : 'Colour the dots by this one'}"${many ? '' : ' tabindex="-1"'}><i class="more-d"></i><span>${escName(n)}</span></button>${year}<button type="button" class="more-x" data-more="off" aria-label="${esc(`Remove ${n}`)}" title="Remove">${X}</button></li>`;
}

/** A pair on the map: the variable that stands earlier is the first; the others stay beside them in their order. */
function onMap(ls, i, j) {
  const all = ls.map((l) => [l.id, l.year]);
  const rest = all.filter((_, k) => k !== i && k !== j).map(([id, y]) => moreEntry(id, y));
  CTX.S.set({ var: all[j][0], year: all[j][1], var2: all[i][0], year2: all[i][1], more: rest, ...(j ? { mode: 'value', density: false } : {}) });
}

// ---- does the relation hold with a third variable taken into account ----------------------------------------------------
const GONE = new Error('a newer block');
/** relate.js's pause, which also ends work that nobody waits for any more. */
const pause = (live) => { const rest = resting(); return async () => { await rest(); if (!live()) throw GONE; }; };

async function holds(el, q, st, lens, lens2, third, live) {
  const z = await thirdFor(q, st);
  if (!live()) return;
  const row = el.closest('.rel-more').querySelector('.more-v');
  if (z) row.style.setProperty('--dot', z.swatch);
  else { row.classList.add('no'); el.innerHTML = `<p class="more-say">${escName(noValues(third, q, await valuesOf(q, third)))}</p>`; return; }
  if (q.a.rho == null) return;
  const t = z.by.get(z.key) || await withThird(q.a.x, q.a.y, z.v, pause(live));
  if (t) z.by.set(z.key, t);
  if (!live() || !t) return;
  const w = thirdWords(lens, lens2, third, t, q.a, short, q.many);
  const gs = t.groups;
  el.innerHTML = `<p class="more-say">${escName(w.say)}</p>${gs.length > 1 ? `<p class="more-gh">The number, grouped by ${escName(low(name(third), third))}</p><ul class="more-gs">${gs.map((g, i) => {
    const x = g.rho == null ? 0 : shown(g.rho);
    const quiet = g.rho == null || g.chance || !strength(g.rho);   // nothing to rely on
    return `<li class="more-g${quiet ? ' quiet' : ''}${g.rho == null ? ' none' : ''}" title="${esc(w.hint[i])}"><span class="more-gl">${escName(w.groups[i])}</span>${g.rho == null ? `<span class="more-gx">${esc(w.why[i])}</span>` : `<b>${num(g.rho)}</b><span class="more-gb" aria-hidden="true"><i style="left:${50 + Math.min(0, x) * 50}%;width:${Math.abs(x) * 50}%"></i></span>`}</li>`;
  }).join('')}</ul>` : ''}`;
}
/** Why a variable says nothing about these places. */
const noValues = (l, q, all) => (all ? `${name(l)} has no values here.` : `${name(l)} has no values for ${q.many}, so it cannot colour the dots.`);

// ---- the table: every pair ------------------------------------------------------------------------------------------------
/** The colours of a cell: the two-sided ramp whose ends no party on this website has (brown to blue-green), its middle the panel's own tone. */
const ENDS = [RAMPS.brbg[0], RAMPS.brbg.at(-1)];
const MIDDLE = { light: '#ece8df', dark: '#25282d' };
function tint(rho) {
  const x = shown(rho); const end = ENDS[+(x > 0)];
  return ['light', 'dark'].map((t) => {
    const c = mix(MIDDLE[t], end, Math.abs(x));
    return `--${t[0]}:${c};--${t[0]}t:${contrast(c, '#ffffff') > contrast(c, '#1b1a17') ? '#ffffff' : '#1b1a17'}`;
  }).join(';');
}

const PAIRS = new WeakMap();   // hexagons (or units) -> the pairs worked out for them
/** relation() of two of the variables on the places of the question, as their own block would show it. */
async function pair(q, st, a, b, live) {
  const of = q.cs || units();
  const mine = PAIRS.get(of) || PAIRS.set(of, new Map()).get(of);
  const key = JSON.stringify([q.level, st.sel && [st.sel.level, st.sel.id], a.mode === 'change' && q.out, ...[a, b].map((l) => [l.id, l.year, l.mode, l.from, l.density])]);
  if (mine.has(key)) return mine.get(key);
  const [x, y] = await Promise.all([valuesOf(q, a), valuesOf(q, b)]);
  if (!live()) throw GONE;
  const r = x && y ? await relation(x, y, insideFor(q, st, a), pause(live)) : null;
  const out = r ? { rho: r.rho, level: level(r, a, b), same: r.same } : { rho: null, none: true };
  if (!x?.partial && !y?.partial) mine.set(key, out);
  return out;
}
/** The places of the question. A swing leaves out the seats its party did not contest both times (q.out): only where that swing is one of the two. */
function insideFor(q, st, a) {
  if (!q.out || a.mode === 'change') return q.inside;
  const { sel } = st;
  if (q.cs) {
    if (!sel) return null;
    const f = q.cs[LEVEL_FIELD[sel.level]]; const on = new Set(idsOf(sel));
    return Uint8Array.from({ length: q.cs.n }, (_, i) => +on.has(f[i]));
  }
  const us = units()[q.level]; const of = !sel ? us : sel.level === q.level && !isCombo(sel) ? us.filter((u) => u.st === unit(sel).st) : childrenOf(sel, q.level); // as ui/relation.js has them
  const inside = new Uint8Array(us.length);
  for (const u of of) if (!u.nod) inside[u.id] = 1;
  return inside;
}

/** A name in the middle of a sentence: a small first letter where it is not a name of its own (relate.js decides that). */
const low = (t, l) => { const s = t[0].toLowerCase() + t.slice(1); const w = wordsOf(l).s; return w === 'people' || / of all kinds$/.test(w) || w.includes(s.slice(0, 5)) ? s : t; };
/** What the variables are called side by side: {full, label: html, the short name of a row}. */
function namesOf(ls) {
  const names = ls.map(called);
  const once = (xs, k) => xs.filter((x) => x === xs[k]).length < 2;
  const brief = names.map((x) => x.name.replace(/ \((?!SC\)|ST\))[^()]*\)$/, ''));  // "Crops (land cover)": the remark is left to the full name
  return names.map((x, k) => {
    // one measure of two elections: the election tells them apart
    const when = once(names.map((y) => y.name), k) && ls[k].mode !== 'change' ? '' : x.when;
    return { full: `${x.name}${when ? ` (${when})` : ''}`, label: `${escName(once(brief, k) ? brief[k] : x.name)}${when ? ` <small>${esc(when)}</small>` : ''}` };
  });
}
function tableHtml(ls) {
  const ns = namesOf(ls);
  return `<h3 class="more-h">Every pair</h3><table class="more-t"><thead><tr><td></td>${ns.slice(1).map((_, j) => `<th scope="col" title="${esc(ns[j].full)}"><span class="cx-sr">${escName(ns[j].full)}</span><span aria-hidden="true">${j + 1}</span></th>`).join('')}</tr></thead>
    <tbody>${ns.map((x, i) => `<tr><th scope="row" title="${esc(x.full)}"><i>${i + 1}</i><span>${x.label}</span></th>${ns.slice(1).map((_, j) => (j < i ? `<td><button type="button" data-more="pair" data-pair="${i},${j}"${i === 1 ? ' aria-current="true"' : ''}>·</button></td>` : '<td></td>')).join('')}</tr>`).join('')}</tbody></table>
    <p class="more-hint">${window.matchMedia('(hover: hover)').matches ? 'Click' : 'Tap'} a number to see that pair on the map.<span class="more-made" hidden><i></i>Dotted: the two are linked by the way they are made, so a number is to be expected.</span></p>`;
}
/** The numbers, one pair after the other. */
async function fillTable(el, q, st, ls, live) {
  const ns = namesOf(ls);
  for (let i = 1; i < ls.length; i++) {
    for (let j = 0; j < i; j++) {
      const p = i === 1 ? { rho: q.a.rho, level: level(q.a, ls[0], ls[1]), same: q.a.same } : await pair(q, st, ls[j], ls[i], live);
      if (!live()) return;
      const b = el.querySelector(`[data-pair="${i},${j}"]`);
      const both = `${ns[j].full} and ${low(ns[i].full, ls[i])}`;
      const say = p.rho != null ? `${both}: ${num(p.rho)}, ${HEADS[p.level].toLowerCase()}` : `${both}: ${p.none ? `no values for ${q.many}` : p.same ? 'one of the two is the same everywhere' : 'too few places'}`;
      b.textContent = p.rho == null ? '–' : num(p.rho);
      if (p.rho != null) b.style.cssText = tint(p.rho);
      const why = p.rho == null ? '' : expected(ls[j], ls[i], q.many); // one count includes the other, shares of the same votes: a high number is no finding
      b.title = `${say}.${why ? ` ${why}` : ''}${i === 1 ? ' On the map now.' : ''}`;
      b.setAttribute('aria-label', b.title);
      if (why) { b.classList.add('made'); el.querySelector('.more-made').hidden = false; }
    }
  }
}
