/* global maplibregl, h3 */
// Two variables on show: how they go together, in the left panel. In view: a heading with the number, a small scale, a sentence, a warning in
// a few words where the number needs one, one dot per hexagon or seat. In one fold under it (moreInfo): the facts in plain words (the gap, how
// often it holds, the wider area, the exceptions), how it is measured, all remarks. Then a third variable (ui/more.js).
//
// relationBlock() returns an empty frame; what goes into it (NODE) is built once per question and put into the new frame each
// time the panel is drawn, so nothing flickers and a dot pointed at stays marked. The numbers and the words: data/relate.js.
// What is measured: the hexagons the map draws (ctx.cs), inside the chosen places; without hexagons, or when one of the
// two variables has none, the seats, districts or states, by their own values.
// The wider area takes long to look through: it is asked for when the block stands, and its line keeps its place until then.
import '../whole.js';
import { esc, escName, fmtValue, legendNums, rampFor } from '../scales.js';
import { lensOf, lens2Of, hexValues, unitValues, resAvailable } from '../lens.js';
import { units, unit, isCombo, idsOf, childrenOf, manyOf, stateName, LEVEL_FIELD } from '../data/units.js';
import { SCOPE } from '../data/env.js';
import { comparing, placesOf } from '../data/places.js';
import { renderPanel } from './panel.js';
import { namesOfState, nameNow, loadNames } from '../data/hexnames.js';
import { FEW, relation, spread, byCategory, alike, tagOf, sentence, remarks, expected, level, num, shown, wordsOf, HEADS, axisOf, dotColour,
  facts, gapWords, pairWords, chanceWords, widerWords, resting } from '../data/relate.js';
import { wider } from '../data/wider.js';
import { thirdFor, drawMore, stopMore, THIRD } from './more.js';

let CTX = null;
const DOTS = 1500;    // up to this many every dot is drawn
const SOME = 4000;    // above it: this many, spread evenly over the area
const ODD = 3;        // exceptions named
const MOST = 6;       // places compared with a colour each
// One colour and one shape per place, so that no two are told apart by colour alone; for the dark and the light interface
const PLACE = { dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#9887ef'], light: ['#257de0', '#f47230', '#00a383', '#c98a00', '#e0609a', '#6a4ce2'] };
const SHAPE = ['M-1 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0z', 'M0-1.2L1.15.85H-1.15z', 'M-.9-.9H.9V.9H-.9z', 'M0-1.3L1.3 0 0 1.3-1.3 0z', 'M0 1.2L1.15-.85H-1.15z', 'M-.38-1.2H.38V-.38H1.2V.38H.38V1.2H-.38V.38H-1.2V-.38H-.38z'];
const n0 = (x) => Math.round(x).toLocaleString('en-IN');
const ONE_OF = { state: 'state or union territory', district: 'district', pc: 'Lok Sabha seat', ac: 'Vidhan Sabha seat' };
const isPlace = (u) => !u.nod;

export function initRelation(ctx) {
  CTX = ctx;
  ctx.S.on(['var2', 'year2', 'more'], () => renderPanel());
  ctx.S.on(['theme'], () => setTimeout(() => NODE?.paint(), 0));
  wireMap(ctx.view.map);
}

// ---- which question, and its answer ------------------------------------------------------------------------------
let tok = 0;
let LATEST = Promise.resolve('');
let ANSWER = null;    // {key, cs, a: the answer, f: the facts, z: the third variable, wide: the wider area}: kept while nothing it depends on changes
let ASKED = null;     // {key, cs, p}: the one being worked out: a panel drawn again meanwhile waits for the same one
let NODE = null;      // what stands in the panel: {el, key, paint(), mark(dot), ...}
let tall = 180;       // of the last chart: a new one has its height at once, else the panel would move by it
let height = 420;     // of the last one: the frame of the next is as high while it is worked out
let opened = null;    // the tab that was open before a second variable opened this one

/** The block for the variable on the map and the second one (store var2); '' without a second variable. */
export function relationBlock(st, lens) {
  const t = ++tok;
  const mine = answer(st, lens, () => t === tok).then((html) => (t === tok ? html : LATEST), // an older request gives what the newest one gives
    (e) => { if (e !== GONE || t === tok) throw e; return LATEST; });
  LATEST = mine;
  return mine;
}

async function answer(st, lens, newest) {
  const lens2 = CTX && !lens.none ? lens2Of(st) : null;
  showTab(!!lens2);
  if (!lens2) { ASKED = null; drop(); return ''; }
  if (CTX.cview) wireMap(CTX.cview.map);
  if (waiting(st) || seatsComing(lens)) { ASKED = null; return frame('<div class="ph" aria-hidden="true"><i></i><i></i></div>'); }
  const q = await question(st, lens, lens2);
  const [places, z] = await Promise.all([comparing(st) ? placesOf(st) : [], numbers(q, lens, lens2) ? thirdFor(q, st).catch(() => null) : null]);
  if (!newest()) return ''; // asked again meanwhile: that one builds the block
  q.z = z;
  const key = JSON.stringify([q.key, st.hexes.length ? st.hexes : st.hex, places.map((p) => p.k), st.more || []]);
  if (NODE?.key !== key || NODE.a !== q.a) { drop(); NODE = build(q, st, lens, lens2, places); NODE.key = key; NODE.a = q.a; }
  place();
  return frame('');
}

const frame = (inner) => `<div class="rel-slot" style="min-height:${height}px">${inner}</div>`;
/** The node into its frame, once the panel has written it and before the browser shows it. */
function place() {
  const node = NODE;
  const go = () => {
    const slot = document.querySelector('#sec-relation > .rel-slot');
    if (!slot || NODE !== node || !node || slot.firstChild === node.el) return;
    slot.replaceChildren(node.el);
    slot.style.minHeight = '';
    if (node.el.offsetHeight) height = node.el.offsetHeight;
    node.later?.();
  };
  if (document.hidden) setTimeout(go, 0); else requestAnimationFrame(go);
}
function drop() { mapMark(null); NODE?.away(); NODE = null; stopMore(); }

/** The hexagons of another place are still on the map: the new ones come in a moment, and the panel is drawn again then. */
function waiting(st) {
  if (st.res === 'off') return false;
  if (!('shownRes' in CTX.rt)) return true;                 // none so far
  const { cs } = CTX;
  if (!cs || !st.sel) return false;
  const mine = !(st.scope === 'view' || st.adding === 'hex');
  const of = /^\d\|(.*?)\|/.exec(cs.key || '')?.[1];
  return mine && !!of && of !== `${LEVEL_FIELD[st.sel.level]}${st.sel.ids ? st.sel.ids.join('.') : st.sel.id}`;
}

/** A swing leaves out the seats the party did not contest both times. Which ones they are comes a moment later (poc/bar.js), and the panel is
 *  drawn again then; until that part of the website is there itself, nobody else knows. */
let alone = 0;           // the timer that ends the wait for it, should it never come; then false
function seatsComing(lens) {
  if (lens.mode !== 'change' || lens.series.menu?.[0] !== 'Elections') return false;
  if (CTX.poc) return !!CTX.poc.swingComing?.(lens);
  if (!SCOPE.columns || alone === false) return false;
  alone ||= setTimeout(() => { alone = false; if (!CTX.poc) renderPanel(); }, 15000);
  return true;
}

/** A second variable opens the tab this block is on, also when the reader had chosen another (panel.js tabNow does the rest; an open
 *  hexagon or booth stays); without one the tab from before comes back. */
function showTab(on) {
  const tab = (id) => document.querySelector(`#panel [data-pltab="${id}"]`);
  const now = document.querySelector('#panel [data-pltab].on')?.dataset.pltab;
  if (!now || now === 'spot') return;
  if (on && opened === null) { opened = now; if (now !== 'over') tab('over')?.click(); }
  if (!on && opened !== null) { const back = opened; opened = null; if (back !== 'over' && now === 'over') tab(back)?.click(); }
}

const of = (l) => [l.id, l.year, l.mode, l.from, l.density];
const GONE = new Error('a newer question');
/** The pause for long work: once nobody asks for it any more, it ends there. */
const pause = (live) => { const rest = resting(); return async () => { await rest(); if (!live()) throw GONE; }; };
async function question(st, lens, lens2) {
  const { cs } = CTX;
  const hex = !!cs?.n && resAvailable(lens, cs.res) && resAvailable(lens2, cs.res);
  const level = hex ? '' : levelOf(st);
  const key = JSON.stringify([of(lens), of(lens2), st.sel && [st.sel.level, st.sel.id], hex ? 'hex' : level, CTX.poc?.naAcs?.(lens)?.size ?? '']);
  const from = hex ? cs : null;
  if (ANSWER && ANSWER.key === key && ANSWER.cs === from) { ASKED = null; return ANSWER; }
  if (ASKED && ASKED.key === key && ASKED.cs === from) return ASKED.p;
  const mine = ASKED = { key, cs: from };          // the one before is asked for no more: it stops at its next pause
  mine.p = work(st, lens, lens2, cs, hex, key, pause(() => ASKED === mine));
  try {
    const q = await mine.p;
    // only the newest one is kept, and not one with a file that did not load: that is asked for again
    if (ASKED === mine && !q.x.partial && !q.y.partial && (!cs || cs === CTX.cs)) ANSWER = q;
    return q;
  } finally { if (ASKED === mine) ASKED = null; }
}

async function work(st, lens, lens2, cs, hex, key, rest) {
  let q = hex ? await ofHexes(st, lens, lens2, cs) : null;
  q ||= await ofUnits(st, lens, lens2, levelOf(st));
  await rest();
  q.key = key;
  q.a = await relation(q.x, q.y, q.inside, rest);
  if (lens.categorical !== lens2.categorical && q.a.n) await groups(q.a, lens, lens2, rest);
  if (numbers(q, lens, lens2) && q.a.rho != null) {
    q.f = await facts(q.a, lens, lens2, rest);
    if (q.cs) for (const i of q.f.odd.slice(0, ODD)) nameOfDot(q, i, () => {}); // on their way before they are shown
  }
  return q;
}
const same = (a, b) => a.id === b.id && a.year === b.year && a.mode === 'value' && !a.density;
/** Two amounts with dots of their own: they have a chart, and mostly a number. */
const numbers = (q, a, b) => !a.categorical && !b.categorical && !same(a, b) && q.a.n > 1;

const BOTH = 'that the party contested both times';
async function ofHexes(st, lens, lens2, cs) {
  const [x, y] = await Promise.all([hexValues(cs, lens), hexValues(cs, lens2)]);
  if (!x || !y) return null;
  const left = CTX.poc?.naAcs?.(lens);       // seats the map shows as without data
  let inside = null; let out = 0;
  if (st.sel || left?.size) {
    inside = new Uint8Array(cs.n).fill(1);
    if (st.sel) { const f = cs[LEVEL_FIELD[st.sel.level]]; const on = new Set(idsOf(st.sel)); const is = Uint8Array.from({ length: Math.max(...on) + 1 }, (_, i) => +on.has(i)); for (let i = 0; i < cs.n; i++) inside[i] = is[f[i]] || 0; }
    if (left?.size) {                        // what is left are the seats the party contested both times, in the states of this election
      const its = Uint8Array.from(units().state, (u) => +(!lens.states || lens.states.includes(u.key)));
      for (let i = 0; i < cs.n; i++) if (inside[i] && (cs.a[i] < 0 || left.has(cs.a[i]) || !its[cs.s[i]])) { inside[i] = 0; out++; }
    }
  }
  const name = st.sel && `${isCombo(st.sel) ? 'the ' : ''}${unit(st.sel).name}`;
  const where = !out ? (name ? `in ${name}` : 'on the map now') : `in the seats ${name ? `of ${name}` : 'on the map'} ${BOTH}`;
  return { cs, level: '', x, y, inside, out, what: `H${cs.res} hexagon`, many: `H${cs.res} hexagons`, where };
}

/** Which places are measured without hexagons: those the map draws; inside a seat or district its Vidhan Sabha seats. */
const levelOf = (st) => (!st.sel ? st.level : st.sel.level === 'state' ? (st.level === 'state' ? st.tab || 'ac' : st.level) : 'ac');
async function ofUnits(st, lens, lens2, first) {
  const U = units();
  let x = null; let y = null; let level = first;
  for (level of new Set([first, 'ac', 'pc'])) { // results of a Lok Sabha election have no values for smaller places
    [x, y] = await Promise.all([lens, lens2].map((l) => unitValues(level, l, U).catch(() => null)));
    if (x && y) break;
  }
  const { sel } = st;
  let xs = U[level].filter(isPlace); let where = `of ${SCOPE.name}`;
  if (sel) {
    const one = sel.level === level && !isCombo(sel); // one seat has nothing inside it: it stands among those of its state
    xs = (one ? xs.filter((u) => u.st === unit(sel).st) : childrenOf(sel, level).filter(isPlace));
    where = one ? `of ${stateName(unit(sel).st)}` : isCombo(sel) && sel.level === level ? 'chosen' : `in ${isCombo(sel) ? 'the ' : ''}${unit(sel).name}`;
  }
  const inside = new Uint8Array(U[level].length);
  let out = 0;
  for (const u of xs) if (CTX.poc?.naUnit?.(lens, level, u)) out++; else inside[u.id] = 1; // a swing: as with hexagons
  const none = () => new Float64Array(U[level].length).fill(NaN);
  // several places on show have a value of their own under a name (units.js): the list itself is all that is read here
  return { cs: null, level, x: x || none(), y: y || none(), inside, out, what: ONE_OF[level], many: manyOf(level, xs.map((u) => u.id)), where: out ? `${where} ${BOTH}` : where };
}

/** One of the two is a category (leading party): what the other is where each leads. */
async function groups(a, lens, lens2, rest) {
  const first = lens.categorical;
  const num = first ? lens2 : lens;
  const [c, v, rk] = first ? [a.x, a.y, a.sy] : [a.y, a.x, a.sx];
  a.by = await byCategory(c, v, rk, false, rest);
  a.mean = num.series.agg === 'sum' && a.by.slice(0, MOST).filter((g) => g.n >= FEW).every((g) => g.v === 0); // most hexagons have none: the middle one says nothing
  if (a.mean) a.by = await byCategory(c, v, rk, true, rest);
}

// ---- the block ------------------------------------------------------------------------------------------------------
const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const unitOf = (lens) => (lens.unitLabel && !['people', 'places', 'POIs', 'listings', 'votes', 'booths', 'electors'].includes(lens.unitLabel) ? `, ${lens.unitLabel}` : '');
/** A value with its unit: "41%", "₹12,300/sqft", "18.2 nW/cm²/sr"; counted things need none. */
const value = (v, lens) => {
  const t = fmtValue(v, lens); const u = unitOf(lens).slice(2);
  return !u || /(%|pp)$/.test(t) ? t : `${t}${u[0] === '₹' ? u.slice(1) : u[0] === '%' ? u : ` ${u}`}`; // a change in % or percentage points already says so
};
/** Both names; two that are called the same with their elections. */
const titles = (a, b) => (alike(a, b) ? [a, b].map((l) => `${l.label.replace(/ \([^()]*\)$/, '')}, ${tagOf(l)}`) : [a.title, b.title]);
/** A value in a sentence or a small table: with its unit where that is short ("₹12,300/sqft", "2.5 m", not "18.2 nW/cm²/sr"). */
const short = (v, lens) => (/^(₹.*|%|pp|k?m|km²|ha)$/.test(lens.unitLabel || '') ? value(v, lens) : fmtValue(v, lens));

function build(q, st, lens, lens2, places) {
  const { a } = q;
  const el = document.createElement('section');
  el.className = 'rel';
  el.setAttribute('aria-label', 'How the two variables go together');
  const cat = lens.categorical || lens2.categorical;
  let head; let text; let number = false; let made = ''; const small = [];
  const twice = same(lens, lens2);
  const have = a.n === a.all ? `All ${n0(a.n)} ${q.many} ${q.where} have both values.` : `${n0(a.n)} of the ${n0(a.all)} ${q.many} ${q.where} have both values.`;
  const dots = `Each dot is one ${q.what}.${a.n < FEW ? '' : ` ${have}`}`;
  if (twice) { head = 'The same variable twice'; text = 'Choose another second variable to see how two of them go together.'; }
  else if (!a.all && q.out) { head = 'Nothing to compare here'; text = `The party did not contest ${st.sel && !isCombo(st.sel) && ['ac', 'pc'].includes(st.sel.level) ? unit(st.sel).name : 'any of the seats here'} both times, so there is no change to compare.`; }
  else if (!a.n) { head = 'Nothing to compare here'; text = a.all ? `None of the ${n0(a.all)} ${q.many} ${q.where} has both values.` : `There are no ${q.many} ${q.where} with values.`; }
  else if (cat) ({ head, text } = inCategories(q, lens, lens2));
  else if (a.n < FEW) { head = 'Too few places to say'; text = `Only ${plural(a.n, q.what, q.many)} ${q.where} ${a.n === 1 ? 'has' : 'have'} both values; at least ${FEW} are needed.${!q.cs && st.res === 'off' && [6, 7, 8].some((x) => resAvailable(lens, x) && resAvailable(lens2, x)) ? ' With hexagons on the map there are more dots.' : q.cs?.res < 8 && [lens, lens2].every((l) => resAvailable(l, q.cs.res + 1)) ? ` Smaller hexagons (H${q.cs.res + 1}) give more dots.` : ''}`; }
  else if (a.same) { head = 'No relation can be seen'; const w = wordsOf(a.same === 'x' ? lens : lens2); text = `${cap(w.s)} ${w.there || w.be === 'are' ? 'are' : 'is'} the same everywhere here.`; }
  else if (a.few) { head = 'Too few places to say'; const w = wordsOf(a.few === 'x' ? lens : lens2); const k = a.n - (a.few === 'x' ? a.sx : a.sy).zeros; text = `${cap(w.there ? `there are ${w.s}` : `${w.s} ${w.be} above 0`)} in only ${plural(k, q.what, q.many)} ${q.where}.`; }
  else { number = true; head = HEADS[level(a)]; text = sentence(lens, lens2, a, short, q.many); el.dataset.k = level(a); }
  const chart = numbers(q, lens, lens2);
  const name = titles(lens, lens2);
  if (number) {
    made = expected(lens, lens2, q.many);   // that the relation was to be expected stands right under the sentence; the other remarks are small print
    small.push(...remarks(lens, lens2, a.rho, [a.sx, a.sy].map((x) => x.zeros / a.n)).filter((r) => r !== made).map(esc));
  }
  // a warning that changes how the number is read, in a few words; the whole of it is in the fold
  const warn = [made.split(', so ')[0], number && q.f?.chance ? 'Few places: this can be chance' : ''].filter(Boolean);
  el.innerHTML = `<p class="rel-of"><b>${escName(name[0])}</b> and <b>${escName(name[1])}</b></p>
    <div class="rel-top"><h2 class="rel-h">${esc(head)}</h2>${number ? `<b class="rel-n">${num(a.rho)}</b>` : ''}</div>
    ${number ? scale(q) : ''}<p class="rel-p">${escName(text)}</p>${warn.map((t) => `<p class="rel-w">${esc(t)}</p>`).join('')}`;
  const fold = moreInfo();
  const node = { el, q, fold: fold.lastChild, paint() {}, mark() {}, show() {}, away() {} };
  const tuck = (html) => node.fold.insertAdjacentHTML('beforeend', html);
  if (made) tuck(`<p class="rel-ex">${esc(made)}</p>`);
  if (number) tuck(scaleWords(q, lens, lens2));
  if (!twice && a.n && cat) { const [list, how] = bars(q, lens, lens2); el.insertAdjacentHTML('beforeend', list); if (how) tuck(`<p class="rel-s">${how}</p>`); }
  if (chart) plot(node, st, lens, lens2, places, dots);
  if (number && q.f) factList(node, st, lens, lens2);
  if (number && q.f?.odd.length) exceptions(node, st, lens, lens2);
  if (node.about) tuck(`<p class="rel-s rel-about">${esc(node.about)}</p>`);
  if (cat && a.n && !twice) small.push(...(a.by ? ['This shows a pattern, not a cause.'] : []), esc(have));
  const drawn = (node.note || []).map(esc);
  if (chart && a.both0 > a.n / 10) drawn.unshift(esc(`In ${n0((100 * a.both0) / a.n)}% of the ${q.many} both are 0 (the dot at the bottom left).`));
  for (const x of [small, drawn]) if (x.length) tuck(`<p class="rel-s">${x.join(' ')}</p>`);
  if (number && !st.more?.length) tuck(`<p class="rel-s">Third variable: ${esc(THIRD)}</p>`);
  if (node.fold.childElementCount) el.append(fold);
  if (!twice) {
    const more = document.createElement('div');
    more.className = 'rel-more';
    el.append(more);
    drawMore(more, q, st, lens, lens2);
  }
  return node;
}

/** The one fold under the chart, closed until asked for; once opened it stays open for the next year or variable. */
let unfolded = false;
function moreInfo() {
  const d = document.createElement('details');
  d.className = 'rel-i';
  d.open = unfolded;
  d.innerHTML = '<summary>More about this relation</summary><div class="rel-in"></div>';
  d.addEventListener('toggle', () => {
    if (!d.isConnected) return;
    unfolded = d.open;
    if (NODE?.el.offsetHeight) height = NODE.el.offsetHeight;
  });
  return d;
}

/** The number as a mark between −1 and +1; for the eye only, the number stands beside the heading. */
function scale({ a }) {
  const at = 50 + 50 * shown(a.rho);
  return `<div class="rel-scale" aria-hidden="true"><div class="rel-t"><i class="f" style="left:${Math.min(50, at)}%;width:${Math.abs(at - 50)}%"></i><i class="o"></i><i class="m" style="left:${at}%"></i></div><span>−1</span><span>0</span><span>+1</span></div>`;
}
const withThose = (r, many, lens, lens2) => `${esc(many)} with ${escName(wordsOf(r.by === 'x' ? lens : lens2).s.replace(/ vote share\b/, ' votes'))} against those without`;
/** What the scale measures, in the fold. */
function scaleWords({ a, many }, lens, lens2) {
  const of = a.by ? `, ${withThose(a, many, lens, lens2)}` : '';
  return `<p class="rel-sc">Scale −1 to +1${of} · a pattern, not a cause</p>`;
}

// ---- a few facts in plain words -----------------------------------------------------------------------------------
const FACTS = { chance: 'Few places', gap: 'Size of the gap', pairs: 'How often it holds', wider: 'In the wider area' };

/** A fact's sentence as html, with the number it is about in bold (which: what to look for). */
const bold = (t, which) => escName(t).replace(which, '<b>$&</b>');
/** With and without in the wider area only (a party that stood in a part of it): the number says something else there than here, so it is said. */
const ofWider = (w, a, many, lens, lens2) => bold(widerWords(a, w.r, w.name, many), /−?\d\.\d\d/)
  .replace(/\.$/, w.r?.by && w.r.by !== a.by ? `, ${withThose(w.r, many, lens, lens2)}.` : '.');

function factList(node, st, lens, lens2) {
  const { q } = node; const { a, f, many } = q;
  const say = {
    chance: f.chance && escName(chanceWords(a, many)),
    gap: f.gap && escName(gapWords(lens, lens2, f.gap, (v, l) => `\u0001${short(v, l)}\u0002`, many)).replace(/\u0001(.*?)\u0002/g, '<b>$1</b>'),
    pairs: f.pairs && bold(pairWords(lens, lens2, a, f.pairs, q.what, many), /(more than )?\d+ of 100\b/),
    wider: q.wide === undefined ? st.sel && 'Looking at the wider area…' : q.wide && ofWider(q.wide, a, many, lens, lens2),
  };
  const ul = document.createElement('ul');
  ul.className = 'rel-f';
  ul.innerHTML = Object.keys(FACTS).filter((k) => say[k]).map((k) => `<li data-f="${k}"><b>${FACTS[k]}</b> <span>${say[k]}</span></li>`).join('');
  if (!ul.childElementCount) return;
  node.fold.append(ul);
  const line = (k) => ul.querySelector(`[data-f="${k}"]`);
  if (q.wide !== undefined || !line('wider')) return;
  line('wider').classList.add('wait');
  node.later = async () => { // once the block stands in the panel
    node.later = null;
    const w = q.wide = await wider(q, st, lens, lens2, CTX).catch(() => null); // of this question only: another one has its own q and its own line
    const li = line('wider'); const text = w && ofWider(w, a, many, lens, lens2);
    if (text) { li.querySelector('span').innerHTML = text; li.classList.remove('wait'); } else (ul.childElementCount > 1 ? li : ul).remove();
    if (NODE === node && node.el.offsetHeight) height = node.el.offsetHeight;
  };
}

/** The places furthest from the pattern, as buttons: pointed at, one is marked as its dot would be; a click opens it. */
function exceptions(node, st, lens, lens2) {
  const { q } = node; const { a } = q;
  const where = q.cs || !st.sel || isCombo(st.sel) ? aboutDot : () => ''; // the seats of one place are all in one state
  const names = alike(lens, lens2) ? [tagOf(lens), tagOf(lens2)].map(cap) : [lens.label, lens2.label];
  const box = document.createElement('div');
  box.className = `rel-odd${q.cs ? ' hx' : ''}`;    // a hexagon's name is long: it has a line of its own
  const ul = document.createElement('ul');
  ul.className = 'rel-f';
  ul.innerHTML = '<li data-f="odd"><b>Exceptions</b> <span>Furthest from the pattern:</span></li>';
  ul.firstChild.append(box);
  node.fold.append(ul);
  let was = '';
  const draw = () => {
    const xs = []; const seen = new Set();
    for (const i of q.f.odd) {                  // never the same name twice; a hexagon's name comes from a file: then this is done again
      if (xs.length === ODD) break;
      const name = nameOfDot(q, i, draw); const about = where(q, i);
      const k = name === 'Hexagon' ? `${name} ${about}` : name.replace(/ \([^()]*\)$/, ''); // "(4)" and "(16)" of one village are one place
      if (!seen.has(k)) { seen.add(k); xs.push({ i, name, about }); }
    }
    const as = JSON.stringify(xs);
    if (as === was) return;
    was = as;
    const at = box.contains(document.activeElement) ? document.activeElement.dataset.i : '';
    box.innerHTML = `<div class="rel-oh" aria-hidden="true">${names.map((t) => `<span>${escName(t)}</span>`).join('')}</div>${xs.map(({ i, name, about }) => {
      const v = [value(a.x[i], lens), value(a.y[i], lens2)];
      return `<button type="button" data-i="${i}" aria-label="${esc(`${name}${about && ` ${about}`}: ${names[0]} ${v[0]}, ${names[1]} ${v[1]}. Open it`)}"><span>${escName(name)}${q.cs ? '</span> ' : ' '}${about ? `<small>${escName(about)}</small>` : ''}${q.cs ? '' : '</span>'} <b>${esc(short(a.x[i], lens))}</b><b>${esc(short(a.y[i], lens2))}</b></button>`;
    }).join('')}`;
    if (at) box.querySelector(`[data-i="${at}"]`)?.focus({ preventScroll: true });
  };
  draw();
  const of = (e) => { const b = e.target.closest('button'); return b ? +b.dataset.i : -1; };
  box.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') node.show(of(e)); });
  box.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') node.show(-1); });
  box.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) node.show(of(e)); });
  box.addEventListener('focusout', () => node.show(-1));
  box.addEventListener('click', (e) => { const i = of(e); if (i >= 0) openDot(q, i); });
}

// ---- categories: one bar each -------------------------------------------------------------------------------------
const leads = (lens) => /^(leading|party (that|with)|winner)/i.test(lens.label);
const whereCat = (lens, c) => { const l = lens.series.categories[c]?.label ?? '–'; return leads(lens) ? `${l} leads` : `${wordsOf(lens).s} is “${l}”`; };
/** Categories with enough places, at most six. */
const enough = (a) => (a.by || []).filter((g) => g.n >= FEW).slice(0, MOST);

function inCategories({ a, many, where }, lens, lens2) {
  if (lens.categorical && lens2.categorical) {
    const name = (l, c) => l.series.categories[c]?.label;
    let same = 0; let known = 0;
    const both = new Set(lens.series.categories.map((c) => c.label));
    if (!lens2.series.categories.some((c) => both.has(c.label))) return { head: 'Two kinds of categories', text: 'Neither of the two is an amount, so there is nothing to measure. The maps show where each one lies.' };
    for (let i = 0; i < a.n; i++) { known++; if (name(lens, a.x[i]) === name(lens2, a.y[i])) same++; }
    return { head: `The same in ${n0((100 * same) / known)}%`, text: `In ${n0(same)} of ${n0(known)} ${many} ${where} ${lens.id === lens2.id ? `the ${wordsOf(lens).s} is the same in both years` : 'both maps show the same'}.` };
  }
  const [c, v] = lens.categorical ? [lens, lens2] : [lens2, lens];
  const gs = enough(a);
  const head = `${v.label}, by ${wordsOf(c).s}`;
  if (!gs.length) return { head: 'Too few places to say', text: `Fewer than ${FEW} ${many} ${where} for each of the categories.` };
  const say = (g) => short(g.v, v);
  const w = a.mean ? 'average' : 'middle value';
  return { head, text: `Where ${whereCat(c, gs[0].c)}, the ${w} is ${say(gs[0])}${gs.length === 1 ? `. There is no second category with enough ${many} to compare.` : `; where ${whereCat(c, gs[1].c)}, it is ${say(gs[1])}.`}` };
}

/** [the bars with their numbers, what they are and what is left out (for the fold)] */
function bars({ a, what, many }, lens, lens2) {
  if (lens.categorical === lens2.categorical) return ['', ''];
  const [c, v] = lens.categorical ? [lens, lens2] : [lens2, lens];
  const gs = enough(a);
  if (!gs.length) return ['', ''];
  const lo = Math.min(0, ...gs.map((g) => g.v)); const hi = Math.max(0, ...gs.map((g) => g.v));
  const at = (x) => (100 * (x - lo)) / ((hi - lo) || 1);
  const left = a.n - gs.reduce((t, g) => t + g.n, 0);
  return [`<ul class="rel-bars">${gs.map((g) => {
    const k = c.series.categories[g.c];
    return `<li><span class="rel-c"><i style="background:${k?.color || 'var(--ink-3)'}"></i>${escName(k?.label ?? '–')} <small>${plural(g.n, what, many).replace(/H\d /, '')}</small></span><b>${esc(value(g.v, v))}</b>
      <span class="rel-b"><i style="left:${Math.min(at(0), at(g.v)).toFixed(1)}%;width:${Math.max(0.6, Math.abs(at(g.v) - at(0))).toFixed(1)}%;background:${k?.color || 'var(--ink-3)'}"></i></span></li>`;
  }).join('')}</ul>`, `${a.mean ? `Each bar is the average per ${esc(what)}.` : `Each bar is the middle value: half of the ${esc(many)} lie above it, half below.`}${left ? ` Not shown: ${plural(left, what, many)} of other categories.` : ''}`];
}

// ---- the dots -------------------------------------------------------------------------------------------------------
const css = (k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim();

function plot(node, st, lens, lens2, places, about) {
  const { q } = node; const { a, z } = q;
  const whole = (l) => l.format === 'int' && !l.density && l.mode === 'value';
  const X = axisOf(a.sx, a.x, { whole: whole(lens), most: 4 }); const Y = axisOf(a.sy, a.y, { whole: whole(lens2), most: 5 });
  const some = a.n > DOTS;
  const { dots: picked, of: from } = spread(a, some ? SOME : DOTS);
  const dots = picked.filter((j) => a.x[j] >= X.lo && a.x[j] <= X.hi && a.y[j] >= Y.lo && a.y[j] <= Y.hi);
  const m = picked.length;
  // the places compared: the group of a dot
  const groupOf = placeOfDot(q, places);
  const coloured = !!groupOf && places.length <= MOST;
  const per = places.map(() => 0);        // dots of each place
  if (coloured) for (let i = 0; i < a.n; i++) { const k = groupOf(i); if (k >= 0) per[k]++; }
  const chosen = chosenDots(q, st);
  const note = [];
  const out = X.over + X.under + Y.over + Y.under;
  if (from > SOME) note.push(`The chart shows ${n0(SOME)} of ${from < a.n ? 'the others' : 'them'}, spread evenly${out ? ', without a few extreme values' : ''}; the sentence uses all.`);
  else if (out) note.push('A few extreme values lie outside the chart; the sentence uses them too.');
  if (X.root || Y.root) note.push(`Low values are drawn further apart${X.root && Y.root ? '' : X.root ? ' from left to right' : ' from bottom to top'}.`);
  node.note = note;

  const name = titles(lens, lens2);
  const box = document.createElement('div');
  box.className = 'rel-chart';
  box.innerHTML = `<div class="rel-y"><span aria-hidden="true">↑</span> ${escName(name[1])}${esc(unitOf(lens2))}</div>
    <div class="rel-plot" style="height:${tall}px" role="group" tabindex="0" data-dots="${dots.length}"><svg aria-hidden="true"></svg><canvas aria-hidden="true"></canvas><i class="rel-on" hidden></i></div>
    <div class="rel-x">${escName(name[0])}${esc(unitOf(lens))} <span aria-hidden="true">→</span></div>
    ${z ? `<div class="rel-z">${z.legend}</div>` : ''}
    ${coloured ? `<div class="rel-key${z ? ' ink' : ''}">${places.map((p, k) => `<span data-k="${k}">${shapeOf(k)}${escName(p.name)} <small>${per[k] ? n0(per[k]) : 'no dots'}</small></span>`).join('')}</div>` : ''}
    <div class="rel-rr"><p class="rel-r"></p></div>`;
  node.el.append(box);
  const pl = box.querySelector('.rel-plot'); const svg = pl.querySelector('svg'); const cv = pl.querySelector('canvas'); const on = pl.querySelector('.rel-on'); const read = box.querySelector('.rel-r');
  const range = (l, s) => `${value(s.lo, l)} to ${value(s.hi, l)}`;
  pl.setAttribute('aria-label', `Chart with one dot per ${q.what}. Left to right: ${name[0]}, ${range(lens, a.sx)}. Bottom to top: ${name[1]}, ${range(lens2, a.sy)}. ${a.rho != null ? `${HEADS[level(a)]}, ${num(a.rho)}: ${sentence(lens, lens2, a, short, q.many)}` : ''}${z ? ` The colour of a dot: ${z.lens.title}.` : ''} The arrow keys go from dot to dot.`);
  const fine = window.matchMedia('(hover: hover)').matches;
  node.about = `${about} ${chosen.length ? `The chosen ${chosen.length > 1 ? 'ones are' : 'one is'} ringed. ` : ''}${fine ? 'Point at' : 'Tap'} a dot to see it on the map.`;
  const hint = `Each dot is one ${q.what}.`;
  read.textContent = hint;

  // where things are, in pixels of the plot
  const wide = (t) => { const g = cv.getContext('2d'); g.font = `12px ${css('--body')}`; return g.measureText(t).width; };
  let W = 0; let H = 0; let L = 0; const T = 8; const R = 8; const B = 22;
  const px = new Float32Array(dots.length); const py = new Float32Array(dots.length);
  const xOf = (v) => L + X.to(v) * (W - L - R); const yOf = (v) => H - B - Y.to(v) * (H - T - B);
  const tidy = (t) => t.replace(/(\.\d*?)0+(?=\D|$)/, '$1').replace(/\.(?=\D|$)/, '');
  const xt = legendNums(X.ticks, lens).map(tidy); const yt = legendNums(Y.ticks, lens2).map(tidy);
  let at = -1; let bright = -1;   // the position (in the answer) pointed at; the place shown alone

  node.paint = () => {
    const w = pl.clientWidth;
    if (!w) return;
    W = w; H = Math.round(Math.min(200, Math.max(180, w * 0.55)));
    L = Math.ceil(Math.max(...yt.map(wide))) + 9;
    pl.style.height = `${tall = H}px`;
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    svg.innerHTML = Y.ticks.map((v, i) => `<line x1="${L}" x2="${W - R}" y1="${yOf(v).toFixed(1)}" y2="${yOf(v).toFixed(1)}"/><text x="${L - 7}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end">${esc(yt[i])}</text>`).join('')
      + X.ticks.map((v, i) => `<line class="t" x1="${xOf(v).toFixed(1)}" x2="${xOf(v).toFixed(1)}" y1="${H - B}" y2="${H - B + 4}"/><text x="${Math.min(W - wide(xt[i]) / 2 - 1, Math.max(wide(xt[i]) / 2, xOf(v))).toFixed(1)}" y="${H - 4}" text-anchor="middle">${esc(xt[i])}</text>`).join('');
    const k = window.devicePixelRatio || 1;
    cv.width = W * k; cv.height = H * k; cv.style.width = `${W}px`; cv.style.height = `${H}px`;
    const g = cv.getContext('2d');
    g.scale(k, k);
    const dark = document.documentElement.dataset.theme === 'dark';
    const ground = css('--paper');
    const own = PLACE[dark ? 'dark' : 'light'];
    const one = dotColour(rampFor(lens), /^#\w{6}$/.test(ground) ? ground : dark ? '#131417' : '#f5f3ee');
    const r = some ? (z ? 1.9 : 1.6) : a.n > 400 ? 2.5 : a.n > 120 ? 3.2 : 4;
    const ring = !some && a.n <= 400;       // a thin edge in the colour of the ground keeps dots apart
    const paths = SHAPE.map((d) => new Path2D(d));
    const grey = css('--ink-3');
    const tint = z && Array.from(dots, (i) => z.colourOf(i) || grey);   // the third variable's colours, in this theme; grey: no value
    const draw = (j, p, s, colour) => {
      g.fillStyle = colour;
      if (s) { g.save(); g.translate(px[j], py[j]); g.scale(p, p); g.fill(paths[s]); g.restore(); return; }
      g.beginPath(); g.arc(px[j], py[j], p, 0, 7); g.fill();
    };
    for (let j = 0; j < dots.length; j++) { px[j] = xOf(a.x[dots[j]]); py[j] = yOf(a.y[dots[j]]); }
    const put = (only) => {
      for (let j = 0; j < dots.length; j++) {
        const k2 = groupOf ? groupOf(dots[j]) : -1;
        if (only !== undefined && (k2 === bright) !== only) continue;
        const s = coloured && k2 > 0 ? k2 : 0;
        if (ring) { g.globalAlpha = 1; draw(j, r + 1, s, ground); }
        g.globalAlpha = only === false ? 0.16 : some ? (tint ? 0.8 : m < 3000 ? 0.55 : 0.4) : ring ? 0.92 : 0.7;
        draw(j, only ? r + 0.4 : r, s, tint ? tint[j] : coloured && k2 >= 0 ? own[k2] : one);
      }
    };
    if (bright >= 0 && groupOf) { put(false); put(true); } else put();
    g.globalAlpha = 1;
    g.lineWidth = 2; g.strokeStyle = css('--ink');
    for (const c of chosen) { if (!inChart(c)) continue; g.beginPath(); g.arc(xOf(a.x[c]), yOf(a.y[c]), r + 3.5, 0, 7); g.stroke(); }
    ringAt(at);
  };
  const inChart = (i) => a.x[i] >= X.lo && a.x[i] <= X.hi && a.y[i] >= Y.lo && a.y[i] <= Y.hi;
  const ringAt = (i) => { on.hidden = i < 0 || !inChart(i); if (!on.hidden) on.style.transform = `translate(${xOf(a.x[i]).toFixed(1)}px,${yOf(a.y[i]).toFixed(1)}px)`; };

  /** Mark a dot (its position in the answer; -1: none) here and in words. */
  node.mark = (i, touch = false) => {
    if (i === at) return;
    at = i;
    ringAt(i);
    const k = i >= 0 && groupOf && !coloured ? groupOf(i) : -1;    // many places: the one pointed at comes forward
    if (k !== bright) { bright = k; node.paint(); }
    pl.classList.toggle('on', i >= 0);
    read.classList.toggle('on', i >= 0);
    if (i < 0) { read.textContent = hint; return; }
    read.innerHTML = `<b>${escName(nameOfDot(q, i, () => { if (at === i) { at = -2; node.mark(i, touch); } }))}</b> ${escName(aboutDot(q, i))}<br>${escName(alike(lens, lens2) ? cap(tagOf(lens)) : lens.label)}: <b>${esc(value(a.x[i], lens))}</b><br>${escName(alike(lens, lens2) ? cap(tagOf(lens2)) : lens2.label)}: <b>${esc(value(a.y[i], lens2))}</b>${z ? `<br>${escName(z.lens.label)}: <b>${z.v[i] - z.v[i] === 0 ? esc(value(z.v[i], z.lens)) : 'no value'}</b>` : ''}${inChart(i) ? '' : '<br>Outside the chart: an extreme value.'}${touch ? '<br>Tap it again to open it.' : ''}`;
  };
  const near = (e) => {
    const b = pl.getBoundingClientRect(); const x = e.clientX - b.left; const y = e.clientY - b.top;
    let best = -1; let d = (e.pointerType === 'touch' ? 26 : 16) ** 2;
    for (let j = 0; j < dots.length; j++) { const w = (px[j] - x) ** 2 + (py[j] - y) ** 2; if (w < d) { d = w; best = dots[j]; } }
    return best;
  };
  const show = node.show = (i, touch) => { byMap = false; node.mark(i, touch); mapMark(i < 0 ? null : q, i); };
  let first = false; // a finger: the first tap shows, the second opens
  pl.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') show(near(e)); });
  pl.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') show(-1); });
  pl.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') { first = false; return; } const i = near(e); first = i !== at; show(i, true); });
  pl.addEventListener('click', () => { if (at >= 0 && !first) openDot(q, at); });
  // by keyboard: the arrows go from dot to dot, from left to right; Enter opens one, Escape lets go
  let row = null;
  pl.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (e.metaKey || e.ctrlKey || e.altKey || !(step || (at >= 0 && (e.key === 'Enter' || e.key === 'Escape')))) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Enter') { openDot(q, at); return; }
    if (!step) { show(-1); return; }
    row ||= [...dots].sort((i, j) => a.x[i] - a.x[j] || a.y[i] - a.y[j]);
    const k = row.indexOf(at);
    show(row[k < 0 ? (step > 0 ? 0 : row.length - 1) : Math.min(row.length - 1, Math.max(0, k + step))]);
  });
  pl.addEventListener('focus', () => read.setAttribute('aria-live', 'polite'));
  pl.addEventListener('blur', () => { read.removeAttribute('aria-live'); if (!byMap) show(-1); });
  const key = box.querySelector('.rel-key');
  const alone = (k) => { if (k !== bright) { bright = k; node.paint(); } };
  key?.addEventListener('pointerover', (e) => { const s = e.target.closest('[data-k]'); alone(s ? +s.dataset.k : -1); });
  key?.addEventListener('pointerleave', () => alone(-1));

  let was = 0;
  const seen = new ResizeObserver(() => { if (pl.clientWidth && pl.clientWidth !== was) { was = pl.clientWidth; node.paint(); if (node.el.offsetHeight) height = node.el.offsetHeight; } });
  seen.observe(pl);
  node.away = () => seen.disconnect();
}

const shapeOf = (k) => `<svg class="rel-k k${k}" viewBox="-1.5 -1.5 3 3" aria-hidden="true"><path d="${SHAPE[k]}"/></svg>`;

/** The place (its number in the list) a dot belongs to, as a function; null when places are not compared one by one. */
function placeOfDot(q, places) {
  if (places.length < 2 || places[0].hex) return null;           // chosen hexagons are ringed instead
  const by = new Map(places.map((p, k) => [p.id, k]));
  const { level } = places[0];
  if (q.cs) { const f = q.cs[LEVEL_FIELD[level]]; return (i) => by.get(f[q.a.at[i]]) ?? -1; }
  if (level === q.level) return (i) => by.get(q.a.at[i]) ?? -1;
  const f = { state: 'st', pc: 'pc', district: 'd' }[level]; const us = units()[q.level];
  return (i) => by.get(us[q.a.at[i]][f]) ?? -1;
}

/** The dots of what is chosen: hexagons opened on the map, or the one seat that stands among its state's. */
function chosenDots(q, st) {
  const at = (pos) => { const i = posOf(q.a.at, pos); return i >= 0 ? [i] : []; };
  if (!q.cs) return st.sel && !isCombo(st.sel) && st.sel.level === q.level ? at(st.sel.id) : [];
  return (st.hexes.length ? st.hexes : st.hex ? [st.hex] : []).filter((h) => h3.getResolution(h) === q.cs.res).flatMap((h) => { const i = q.cs.find(h); return i >= 0 ? at(i) : []; });
}
/** Where x is in an ascending list, or -1. */
function posOf(xs, x) { let a = 0; let b = xs.length - 1; while (a <= b) { const m = (a + b) >> 1; if (xs[m] === x) return m; if (xs[m] < x) a = m + 1; else b = m - 1; } return -1; }

/** A dot's name; a hexagon's comes from a file: `again` is called when it is there. */
function nameOfDot(q, i, again) {
  const k = q.a.at[i];
  if (!q.cs) return units()[q.level][k].name;
  const id = q.cs.id(k);
  const set = namesOfState(q.cs.s[k]);
  const name = set ? nameNow(set, id) : null;
  if (name === undefined) loadNames(set, [id]).then(() => { if (nameNow(set, id)) again(); }, () => {});
  return name ? name.full : 'Hexagon';
}
function aboutDot(q, i) {
  const k = q.a.at[i]; const U = units();
  if (!q.cs) { const u = U[q.level][k]; return q.level === 'state' || U.state.length === 1 || u.name === stateName(u.st) ? '' : `in ${stateName(u.st)}`; }
  const seat = U.ac[q.cs.a[k]];
  return `in ${seat ? seat.name : stateName(q.cs.s[k])}`;
}

/** As a click on the map: the hexagon's card, or the seat. */
function openDot(q, i) {
  const k = q.a.at[i]; const { act, S } = CTX; const st = S.get();
  mapMark(null);
  if (!q.cs) { if (st.adding === 'place' && st.level === q.level) act.addPlace(q.level, k); else act.select(q.level, k); return; }
  const id = q.cs.id(k);
  if (st.adding === 'hex') act.addHex(id); else S.set({ hex: id, hexes: [], booth: null });
}

// ---- the dot on the map, and the map's hexagon on the chart ---------------------------------------------------------
const maps = () => (CTX.cview ? [CTX.view, CTX.cview] : [CTX.view]);
let marked = null;    // {q, i, pins: [marker]}
/** Mark a dot's hexagon or seat on the map (both maps, when there are two); null: no more. */
function mapMark(q, i) {
  if (marked && marked.q === q && marked.i === i) return;
  if (marked) {
    for (const v of maps()) { if (marked.q.cs) v.bulk?.setHover(-1); else v.setUnitHover(marked.q.level, marked.q.a.at[marked.i], false); }
    marked.pins.forEach((p) => p.remove());
    marked = null;
  }
  if (!q) return;
  const k = q.a.at[i];
  const u = q.cs ? null : units()[q.level][k];
  const at = q.cs ? h3.cellToLatLng(q.cs.id(k)).reverse() : u.lp || [(u.bbox[0] + u.bbox[2]) / 2, (u.bbox[1] + u.bbox[3]) / 2];
  const pins = [];
  for (const v of maps()) {
    if (q.cs) { if (v.hexCs === q.cs) v.bulk?.setHover(k); } else v.setUnitHover(q.level, k, true);
    // small on the map, or standing up: a ring around it as well
    const px = (512 * 2 ** v.map.getZoom()) / 360 * (q.cs ? 2 * Math.sqrt(q.cs.area / 3) / 111 : u.bbox[2] - u.bbox[0]);
    if (px > 40 && v.bulk) continue;
    const el = document.createElement('i');
    el.className = 'rel-pin';
    pins.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(v.map));
  }
  marked = { q, i, pins };
}

/** Pointing at the map marks the dot. The map's own hover text already names the hexagon, standing ones too (main.js). */
const wired = new WeakSet();
let byMap = false;    // the dot is marked because its hexagon is pointed at
function wireMap(map) {
  if (!map || wired.has(map)) return;
  wired.add(map);
  let last = null; let due = 0;
  const look = () => {
    due = 0;
    const node = NODE;
    if (!node?.el.isConnected || !node.el.offsetHeight) return;
    if (last) { byMap = true; node.mark(dotAt(node.q, map, last)); }
    else if (byMap) { byMap = false; node.mark(-1); } // left the map; a dot pointed at in the chart meanwhile stays marked
  };
  map.on('mousemove', (e) => { last = e; due ||= requestAnimationFrame(look); });
  map.getCanvas().addEventListener('mouseleave', () => { last = null; due ||= requestAnimationFrame(look); });
}
function dotAt(q, map, e) {
  const st = CTX.S.get();
  if (st.measuring || map.dragPan.isActive()) return -1;
  if (!q.cs) {
    const f = map.getLayer(`fill-${q.level}`) ? map.queryRenderedFeatures(e.point, { layers: [`fill-${q.level}`] })[0] : null;
    return f ? posOf(q.a.at, f.id) : -1;
  }
  const tip = map === CTX.view.map && CTX.view.hexSolid ? document.querySelector('#tip:not([hidden]) [data-hx]')?.dataset.hx : null;
  const id = tip || h3.latLngToCell(e.lngLat.lat, e.lngLat.lng, q.cs.res);
  const i = q.cs.find(id);
  return i >= 0 ? posOf(q.a.at, i) : -1;
}
