// The list that opens from "Map shows" (bar.js), for India, a state, a team environment and phones alike.
//   a category   (Vidhan Sabha, Lok Sabha, Built environment, Land cover ...) is a heading that folds, with examples of
//                what is inside in small letters under it (ui/categories.js); one is open at a time, and its heading
//                stays at the top of the list while its variables scroll, so one press always leads back to the short list
//   one variable a category with a single variable is that variable's own row, with the category's name beside it
//   in a category the parties' vote shares, the official results of the election on the bar, a team environment's further
//                lists, and the kinds of a place (Shops: Clothes shops ...) fold in the same way
//   the search   looks through every variable there is; the categories with a match open by themselves
// The list opens on the variable the map shows, and follows when that, its year or the state in view changes meanwhile.
// Keyboard: ↓ from the search into the list; ↑ ↓ Home End move, → opens, ← closes or goes up to the heading, Enter
// chooses (or opens a heading), a letter goes on with the search, Escape closes.
import { allSeries, seriesById, partsOf, lensOf, lens2Of, moreOf } from '../lens.js';
import { units, unit } from '../data/units.js';
import { SCOPE } from '../data/env.js';
import { canSecond, called } from '../map/two.js';
import { showMore } from '../ui/more.js';
import { esc, escName, periodLabel } from '../scales.js';
import { matches, openExplorer } from '../ui/explorer.js';
import { houseText, rowName, exampleName, examples, isVoteShare } from '../ui/categories.js';
import { model, many, heldIn, homeState } from './model.js';

let BAR = null; // from bar.js: {ctx, openPop, closePop, pref}
let FOR = 'var'; // what the open list chooses: 'var' the map's, 'var2' its second variable, 'var3' one more for the left panel (map/two.js)
let P = null; // the open list
let CATS = [];
let DRAWN = ''; // what the open list was drawn for: the state in view, the variable and the year
let OPEN = new Set(); // keys of the open headings
let WORDS = []; // the search
let HIDE = new Set(); // headings closed during a search
const MOST = 80; // rows of a search: more than this and another word is the better way

const TRI = '<svg class="pp-tri" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => window.matchMedia('(max-width: 820px)').matches;
const isOpen = () => !!P?.isConnected;

export function initVarList(bar) { BAR = bar; }

/** The variables of the list. */
const listed = () => {
  if (FOR === 'var') return allSeries();
  const st = BAR.ctx.S.get();
  const used = new Set([st.var, ...(FOR === 'var3' ? [st.var2, ...moreOf(st).map((l) => l.id)] : [])]);
  return allSeries().filter((s) => !used.has(s.id) && canSecond(s)); // only those that can be a second one
};

// ---- the categories ------------------------------------------------------------------------------------------
const isElection = (s) => s.menu?.[0] === 'Elections' && s.menu.length >= 3;
const houseOf = (s) => (!isElection(s) ? null : s.menu[2] === 'Lok Sabha' ? 'ge' : 'ae');
const HOUSES = [['ae', 'Vidhan Sabha', 'VS'], ['ge', 'Lok Sabha', 'LS']];
/** A house's measures in the order they are most used; the parties' vote shares follow the leading party and alliance. */
const ORDER = [/^leading party/i, /^party with the most/i, /^leading alliance/i, null, /margin/i, /turnout/i, /^(valid votes|votes polled)/i, /^nota/i, /^booths/i];
const rank = (s) => { const i = ORDER.findIndex((r) => r?.test(s.label)); return i < 0 ? ORDER.length : i; };
const setOf = (id) => /^[a-z]{2}_(?:[ag]e|vs)_/.exec(id)?.[0] || '';
const yearsOf = (ss) => [...new Set(ss.flatMap((s) => s.years || []))].sort((a, b) => a - b);
const yearText = (ys, s = null) => ys.map((y) => periodLabel(y, false, s?.period)).join(', ');

/** The state whose elections the list holds: the one in view, also while an all-India layer is on the map; null for none. */
function stateHere() {
  if (!many()) return { key: SCOPE.env?.state || null, name: SCOPE.name };
  const st = BAR.ctx.S.get();
  return model().state || (st.sel ? units().state[homeState(st.sel.level, unit(st.sel))] : null) || null;
}

const leaf = (s, heads, more = {}) => ({ id: s.id, s, name: rowName(s.label, heads), ...more });
/** Every variable under a node, itself included. */
const under = (x) => [...(x.s ? [x] : []), ...(x.kids || []).flatMap(under)];

/** The rows of one house: its measures, the vote shares in a list of their own, then the lists its variables name. */
function houseRows(key, title, ss, ys) {
  const own = ss.filter((s) => s.menu.length === 3);
  const share = own.filter(isVoteShare);
  const row = (s, name = null) => {
    const y = s.years || [];
    const x = leaf(s, [title, s.menu[3]], y.length && y.length < ys.length ? { note: yearText(y, s) } : {}); // only some of the heading's years
    return name ? { ...x, name } : x;
  };
  const out = own.filter((s) => !share.includes(s)).sort((a, b) => rank(a) - rank(b)).map((s) => row(s));
  if (share.length) {
    const at = out.findIndex((x) => rank(x.s) > 3);
    const kids = share.map((s) => row(s, rowName(s.label.replace(/ vote share\b/, ''), [title])));
    out.splice(at < 0 ? out.length : at, 0, share.length > 1 ? { key: `${key}/share`, name: 'Vote share', like: 'Vote share', kids } : row(share[0]));
  }
  for (const name of new Set(ss.map((s) => s.menu[3]).filter(Boolean))) {
    out.push({ key: `${key}/${name}`, name, like: name, kids: ss.filter((s) => s.menu[3] === name).map((s) => row(s)) });
  }
  return out;
}

/** A state's elections, a category for each house; then the all-India layers. */
function electionCats(here) {
  const all = listed().filter(isElection);
  const hex = here ? all.filter((s) => !s.nation && !s.results && (!many() || s.states?.includes(here.key))) : [];
  const now = BAR.pref.e; // the election on the bar: its official results are listed
  const held = (BAR.ctx.cfg.results?.elections || []).filter((e) => here && (!many() || heldIn(e, here.key)));
  const out = [];
  for (const [h, title, code] of HOUSES) {
    const ss = hex.filter((s) => houseOf(s) === h);
    const es = held.filter((e) => e.house === code).sort((a, b) => a.year - b.year);
    const e = es.find((x) => x.key === now?.key) || es[es.length - 1];
    const res = e ? all.filter((s) => s.results === e.key) : [];
    if (!ss.length && !res.length) continue;
    const ys = yearsOf(ss);
    // two sets of series in one house (Bihar: parties until 2020, alliances in 2025): each under its years, the latest first
    const sets = [...new Set(ss.map((s) => setOf(s.id)))].map((p) => ss.filter((s) => setOf(s.id) === p)).sort((a, b) => Math.max(...yearsOf(b)) - Math.max(...yearsOf(a)));
    const rows = sets.flatMap((xs, i) => [...(sets.length > 1 ? [{ head: yearText(yearsOf(xs)) }] : []), ...houseRows(`${h}${i || ''}`, title, xs, yearsOf(xs))]);
    const official = res.map((s) => leaf(s, [title]));
    if (official.length) rows.push(...(ss.length ? [{ key: `${h}/results`, name: `Official results ${e.year}`, like: 'Official results', kids: official }] : [{ head: `Official results ${e.year}` }, ...official]));
    out.push({ key: h, title, note: yearText(ys.length ? ys : es.map((x) => x.year)), rows });
  }
  const nat = all.filter((s) => s.nation);
  if (nat.length) out.push({ key: 'in', title: 'Lok Sabha, all India', note: yearText(yearsOf(nat)), rows: houseRows('in', 'Lok Sabha, all India', nat, yearsOf(nat)) });
  return out;
}

/** Every other category: the topics in their order (model.js), then any group of variables no topic names. */
function topicCats() {
  const by = new Map();
  for (const s of listed()) if (!s.results && s.menu?.[0] !== 'Elections') { if (!by.has(s.group)) by.set(s.group, []); by.get(s.group).push(s); }
  const topics = model().topics.filter((t) => !t.elections);
  const named = new Set(topics.map((t) => t.group));
  return [...topics, ...[...by.keys()].filter((g) => !named.has(g)).map((g) => ({ title: g, group: g, vars: [] }))].map((t) => {
    const own = by.get(t.group) || [];
    // the topic's own choice first (featured, most used); each variable stands in its own group, once
    const ss = [...new Set([...t.vars.map(seriesById).filter((s) => own.includes(s)), ...own])];
    const heads = [t.title, t.group];
    const rows = ss.filter((s) => !ss.includes(seriesById(s.parent))).map((s) => {
      const kinds = partsOf(s.id).filter((k) => ss.includes(k));
      return leaf(s, heads, kinds.length ? { key: `k/${s.id}`, kids: kinds.map((k) => leaf(k, heads)) } : {});
    });
    return { key: `t/${t.group}`, title: t.title, rows };
  }).filter((c) => c.rows.length);
}

/** One name for every variable of a category or of a list in it, for its examples: the main ones first, then the kinds. */
function namesOf(rows, like = null) {
  const main = []; const more = [];
  for (const x of rows) {
    if (x.like) main.push(...under(x).map(() => x.like));
    else if (x.s) { main.push(exampleName(x.name)); more.push(...(x.kids || []).flatMap(under).map((k) => exampleName(k.name))); }
  }
  return like || [...main, ...more];
}

// ---- drawing -------------------------------------------------------------------------------------------------
const cur = () => BAR.ctx.S.get()[FOR] || ''; // one more: none is chosen yet
/** Keys of the headings above a variable: its category, then the list in it. */
function pathTo(id) {
  for (const c of CATS) {
    for (const x of c.rows) {
      if (x.s?.id === id) return [c.key];
      if (x.kids && under(x).some((k) => k.id === id)) return [c.key, x.key];
    }
  }
  return [];
}
const opened = (key) => (WORDS.length ? !HIDE.has(key) : OPEN.has(key));
const lineWidth = () => (P.querySelector('.pp-list').clientWidth || 380) - 62;

const variable = (x, level, inner = '') => {
  const on = x.id === cur();
  return `<button type="button" class="pp-i${on ? ' on' : ''}" data-pv="${esc(x.id)}" role="treeitem" aria-level="${level}" aria-selected="${on}"${x.key ? ` aria-expanded="${opened(x.key)}"` : ''} tabindex="-1"${x.name !== x.s.label ? ` title="${esc(x.s.label)}"` : ''}><span class="pp-n">${inner}${escName(x.name)}</span>${x.note ? `<small>${esc(x.note)}</small>` : ''}</button>`;
};

function rowsHtml(rows, level) {
  return rows.map((x) => {
    if (x.head) return `<div class="pp-sh" role="none">${esc(x.head)}</div>`;
    if (!x.kids) return variable(x, level);
    const on = opened(x.key);
    const body = `<div class="pp-gb" role="group"${on ? '' : ' hidden'}>${on ? rowsHtml(x.kids, level + 1) : ''}</div>`;
    if (x.s) { // a place and its kinds: the name shows it, the button beside it opens the kinds
      return `<div class="pp-sub pp-two${on ? ' open' : ''}" data-node="${esc(x.key)}" role="none"><div class="pp-tw" role="none">${variable(x, level)}<button type="button" class="pp-kb" data-pg="${esc(x.key)}" tabindex="-1" aria-expanded="${on}" aria-label="${esc(`${x.name}: ${x.kids.length} kinds`)}">${x.kids.length} kinds${TRI}</button></div>${body}</div>`;
    }
    return `<div class="pp-sub${on ? ' open' : ''}" data-node="${esc(x.key)}" role="none">${heading(x.key, x.name, '', namesOf(x.kids), level, under(x))}${body}</div>`;
  }).join('');
}

function heading(key, title, note, names, level, vars) {
  const on = opened(key);
  const has = vars.some((x) => x.id === cur());
  return `<button type="button" class="pp-gh${has ? ' has' : ''}" data-pg="${esc(key)}" role="treeitem" aria-level="${level}" aria-expanded="${on}" tabindex="-1">${TRI}<span class="pp-gt"><span class="pp-gn">${esc(title)}</span>${has ? '<span class="cx-sr"> (on the map now)</span>' : ''}${note ? `<small>${esc(note)}</small>` : ''}</span><span class="pp-ex">${examples(names, lineWidth() - (level > 1 ? 22 : 0))}</span></button>`;
}

function catHtml(c) {
  const vars = c.rows.flatMap(under);
  if (vars.length === 1) return `<div class="pp-g pp-one" role="none">${variable({ ...vars[0], note: c.title }, 1)}</div>`;
  const on = opened(c.key);
  return `<div class="pp-g${on ? ' open' : ''}" data-node="${esc(c.key)}" role="none">${heading(c.key, c.title, c.note, namesOf(c.rows), 1, vars)}<div class="pp-gb" role="group"${on ? '' : ' hidden'}>${on ? rowsHtml(c.rows, 2) : ''}</div></div>`;
}

/** The categories of a search: those of the list, then the other states' elections and results; the best match first. */
function found() {
  const hit = (s) => matches(s, WORDS);
  const inName = (x) => (WORDS.every((w) => `${x.name} ${x.s.label} ${(x.s.aka || []).join(' ')}`.toLowerCase().includes(w)) ? 1 : 0);
  const seen = new Set();
  const cats = CATS.map((c) => ({
    key: c.key, title: c.title, note: c.note,
    rows: c.rows.flatMap((x) => under(x).filter((k) => hit(k.s)).map((k) => { seen.add(k.id); return { ...k, kids: null, key: null, of: k !== x && x.name }; })),
  }));
  CATS.forEach((c) => c.rows.flatMap(under).forEach((x) => seen.add(x.id)));
  const more = new Map();
  for (const s of listed()) {
    if (seen.has(s.id) || !hit(s)) continue;
    const title = isElection(s) ? [s.menu[1], houseText(s.menu[2]), ...s.menu.slice(3)].join(' · ') : s.group;
    if (!more.has(title)) more.set(title, { key: `m/${title}`, title, rows: [] });
    more.get(title).rows.push(leaf(s, [title]));
  }
  const out = [...cats, ...more.values()].filter((c) => c.rows.length);
  for (const c of out) c.rows.sort((a, b) => inName(b) - inName(a));
  out.sort((a, b) => inName(b.rows[0]) - inName(a.rows[0]));
  return out;
}

function searchHtml() {
  const cats = found();
  const n = cats.reduce((a, c) => a + c.rows.length, 0);
  let left = MOST;
  const html = cats.map((c) => {
    const rows = c.rows.slice(0, Math.max(0, left));
    left -= c.rows.length;
    if (!rows.length) return '';
    const on = opened(c.key);
    return `<div class="pp-g${on ? ' open' : ''}" data-node="${esc(c.key)}" role="none"><button type="button" class="pp-gh" data-pg="${esc(c.key)}" role="treeitem" aria-level="1" aria-expanded="${on}" tabindex="-1">${TRI}<span class="pp-gt"><span class="pp-gn">${esc(c.title)}</span><small>${c.rows.length}</small></span></button>
      <div class="pp-gb" role="group"${on ? '' : ' hidden'}>${rows.map((x) => variable(x, 2, x.of ? `<i>${esc(x.of)} › </i>` : '')).join('')}</div></div>`;
  }).join('');
  P.querySelector('.pp-say').textContent = n ? `${n} variable${n === 1 ? '' : 's'} match` : 'No variable matches';
  return n ? `${html}${n > MOST ? `<div class="pp-none">${n - MOST} more match: add a word to the search.</div>` : ''}` : '<div class="pp-none">No variable matches. Try one word: a theme, a party or a state.</div>';
}

function draw() {
  const list = P.querySelector('.pp-list');
  if (WORDS.length) { list.innerHTML = searchHtml(); tabStop(); return; }
  P.querySelector('.pp-say').textContent = '';
  const here = stateHere();
  const el = CATS.filter((c) => !c.key.startsWith('t/'));
  const votes = !here || el.some((c) => c.key !== 'in' && c.rows.some((x) => under(x).some((k) => !k.s.results)));
  const none = !here ? 'Choose a state for its Vidhan Sabha and Lok Sabha elections.'
    : el.some((c) => c.key !== 'in') ? (votes ? '' : 'Results by seat; no votes on hexagons yet.') : FOR !== 'var' ? 'No votes on hexagons here yet.' : `No elections of ${here.name} yet.`;
  list.innerHTML = `<div class="pp-sec" role="none">${here ? `${escName(here.name)} elections` : 'Elections'}${none ? `<small>${esc(none)}</small>` : ''}</div>${el.map(catHtml).join('')}<div class="pp-sec pp-line" role="none"></div>${CATS.filter((c) => c.key.startsWith('t/')).map(catHtml).join('')}`;
  tabStop();
}

/** One row of the list takes the Tab key: the last one used, else the variable on the map, else the first. */
function tabStop(to = null) {
  const xs = items();
  const at = to || xs.find((x) => x.classList.contains('on')) || xs[0];
  for (const x of xs) x.tabIndex = x === at ? 0 : -1;
}

/** The row of the variable on the map, brought to the middle of the list. */
function reveal() {
  const list = P.querySelector('.pp-list');
  const x = list.querySelector('.pp-i.on');
  if (x) list.scrollTop += x.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - x.offsetHeight) / 2;
}

// ---- opening and closing headings ------------------------------------------------------------------------------
const nodeEl = (key) => [...P.querySelectorAll('[data-node]')].find((x) => x.dataset.node === key);

/** Fold or open a heading. It keeps its place on the screen; an opened one moves up only as far as its rows need. */
function toggle(key, on = !opened(key)) {
  const list = P.querySelector('.pp-list');
  const top = (k) => nodeEl(k)?.querySelector('[data-pg], [data-pv]').getBoundingClientRect().top;
  const was = top(key);
  if (WORDS.length) { if (on) HIDE.delete(key); else HIDE.add(key); } else {
    if (on) { // one at a time: opening a heading folds the others of its level
      const sub = !CATS.some((c) => c.key === key);
      if (!sub) OPEN.clear(); else for (const k of [...OPEN]) if (!CATS.some((c) => c.key === k)) OPEN.delete(k);
      OPEN.add(key);
    } else OPEN.delete(key);
  }
  draw();
  list.scrollTop += top(key) - was;
  if (!on) return;
  const box = nodeEl(key).getBoundingClientRect();
  const v = list.getBoundingClientRect();
  const head = WORDS.length || CATS.some((c) => c.key === key) ? 0 : 40; // a list in a category opens under its heading
  const by = Math.min(box.bottom - v.bottom + 8, box.top - v.top - head);
  if (by > 0) list.scrollBy({ top: by, behavior: calm() ? 'auto' : 'smooth' });
}

/** Put a variable on the map as the bar does (bar.js setElection): of an election the same year, or the nearest one of the
 *  other house, and that house's seats. */
export function pick(id) {
  const { S, act, poc } = BAR.ctx;
  const s = seriesById(id);
  if (!s) { act.pickVar(id); return; } // boundaries only
  const second = S.get().var2 === id ? lens2Of(S.get()) : null; // it was the second variable: the two trade places, each keeps its year
  const from = lensOf(S.get());
  const h = houseOf(s);
  const h0 = from.none ? null : houseOf(from.series);
  const ys = s.years || [];
  const near = h && (h0 ? from.year : BAR.pref.e?.year);
  const y = near != null && ys.length ? [...ys].sort((a, b) => Math.abs(a - near) - Math.abs(b - near) || b - a)[0] : null;
  act.pickVar(id);
  const level = h && !s.nation && h !== h0 ? (h === 'ge' ? 'pc' : 'ac') : null;
  S.set({ year: second?.year ?? y ?? lensOf(S.get()).year ?? S.get().year, ...(level && (!s.unit_levels || s.unit_levels.includes(level)) ? { level } : {}) });
  if (h) poc.onElection?.();
}

// ---- the open list ---------------------------------------------------------------------------------------------
const items = () => [...P.querySelectorAll('.pp-list [role="treeitem"]')].filter((x) => x.getClientRects().length);
const stamp = () => { const st = BAR.ctx.S.get(); return [stateHere()?.key, BAR.pref.e?.key, st.var, ...(FOR === 'var' ? [] : [st.var2]), ...(FOR === 'var3' ? st.more : [])].join('|'); };

function refresh() {
  CATS = [...electionCats(stateHere()), ...topicCats()];
  DRAWN = stamp();
}
/** The same categories, with every variable, for the tables of the left panel (ui/compare.js); none before the map bar is there. */
export function categories() {
  if (!BAR) return [];
  const now = FOR; // the list for a second or third variable holds fewer, open or closed since
  FOR = 'var';
  try { return [...electionCats(stateHere()), ...topicCats()]; } finally { FOR = now; }
}

/** The open list follows what the map shows: another variable, election or state chosen elsewhere. */
export function followVarList() {
  if (!isOpen() || DRAWN === stamp()) return;
  if (FOR === 'var3' && !BAR.ctx.S.get().var2) { BAR.closePop(); return; } // nothing it could stand beside
  const had = P.querySelector('.pp-list').contains(document.activeElement);
  refresh();
  OPEN = new Set(pathTo(cur()));
  draw();
  if (!WORDS.length) reveal();
  if (had) focusOn(items().find((x) => x.classList.contains('on')) || items()[0]);
}

function focusOn(x) {
  if (!x) return;
  tabStop(x);
  x.focus({ preventScroll: true });
  const v = P.querySelector('.pp-list').getBoundingClientRect();
  const r = x.getBoundingClientRect();
  const head = x.closest('.pp-gb') ? 44 : 0; // clear of the heading that stays at the top
  if (r.top < v.top + head) P.querySelector('.pp-list').scrollTop -= v.top + head - r.top;
  else if (r.bottom > v.bottom) P.querySelector('.pp-list').scrollTop += r.bottom - v.bottom + 6;
}

function onKey(e) {
  const q = P.querySelector('#pocVarQ');
  const t = e.target.closest?.('.pp-list [role="treeitem"]');
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (e.target === q) {
    if (e.key === 'ArrowDown') { stop(); focusOn((!WORDS.length && items().find((x) => x.classList.contains('on'))) || items()[0]); }
    if (e.key === 'Enter' && WORDS.length) { stop(); P.querySelector('.pp-list [data-pv]')?.click(); }
    return;
  }
  if (!t) return;
  const xs = items();
  const i = xs.indexOf(t);
  const key = t.dataset.pg || t.closest('.pp-tw')?.querySelector('.pp-kb')?.dataset.pg || null; // a place's row opens its kinds
  const again = (k) => { const n = nodeEl(k); return n?.querySelector('[role="treeitem"]'); };
  if (e.key === 'ArrowDown') { stop(); focusOn(xs[i + 1] || t); } else if (e.key === 'ArrowUp') { stop(); if (i > 0) focusOn(xs[i - 1]); else q.focus(); } else if (e.key === 'Home') { stop(); focusOn(xs[0]); } else if (e.key === 'End') { stop(); focusOn(xs[xs.length - 1]); } else if (e.key === 'ArrowRight') {
    stop();
    if (key && !opened(key)) { toggle(key, true); focusOn(again(key)); } else if (key) focusOn(xs[i + 1] || t);
  } else if (e.key === 'ArrowLeft') {
    stop();
    if (key && opened(key)) { toggle(key, false); focusOn(again(key)); } else {
      const up = (t.closest('.pp-tw') || t).parentElement.closest('.pp-gb')?.closest('[data-node]') || (key ? t.closest('[data-node]').parentElement.closest('[data-node]') : null);
      if (up) focusOn(up.querySelector('[role="treeitem"]'));
    }
  } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) q.focus(); // the letter goes on with the search
}

/** The title of the list and what the choice does. */
function title() {
  const st = BAR.ctx.S.get();
  if (FOR === 'var') return 'Map shows';
  if (FOR === 'var2') return `Second variable<small>Shown beside ${escName(called(lensOf(st)).name)}. Only variables with numbers on hexagons are listed.</small>`;
  return `${st.more.length ? 'Another' : 'Third'} variable<small>${st.more.length ? 'It joins the table of pairs.' : 'Colours the dots in the chart.'} The map stays as it is.</small>`;
}

/** what: 'var', the list for the variable the map shows; 'var2' for the second one; 'var3' for one more in the left panel. */
export function openVarList(anchor, what = 'var') {
  FOR = what;
  WORDS = [];
  HIDE = new Set();
  P = BAR.openPop(anchor, what, `<div class="pp-top"><h2 class="pp-tt" id="ppTitle">${title()}</h2><button type="button" class="pp-x" data-px aria-label="Close">${X}</button></div>
    <div class="pp-q"><input type="text" id="pocVarQ" placeholder="Search variables" autocomplete="off" spellcheck="false" aria-label="Search variables" aria-controls="ppList" data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other"><span class="cx-sr pp-say" role="status"></span></div>
    <div class="pp-list" id="ppList" role="tree" aria-label="Variables by category"></div>${what !== 'var' ? '' : '<button type="button" class="pp-all" data-pall data-ex-toggle>All variables…</button>'}`);
  P.setAttribute('role', 'dialog');
  P.setAttribute('aria-labelledby', 'ppTitle');
  const q = P.querySelector('#pocVarQ');
  refresh();
  OPEN = new Set(pathTo(cur()));
  draw();
  reveal();
  q.addEventListener('input', () => {
    const had = WORDS.length;
    WORDS = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    HIDE = new Set();
    draw();
    if (WORDS.length) P.querySelector('.pp-list').scrollTop = 0; else if (had) reveal();
  });
  P.addEventListener('keydown', onKey);
  P.addEventListener('focusin', (e) => { const t = e.target.closest('.pp-list [role="treeitem"]'); if (t) tabStop(t); });
  P.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pg], [data-pv], [data-pall], [data-px]');
    if (!b) return;
    const keys = e.detail === 0; // pressed with the keyboard: it stays in use afterwards
    if (b.dataset.pg) { const k = b.dataset.pg; toggle(k); if (keys) focusOn(nodeEl(k)?.querySelector('[role="treeitem"]')); return; }
    BAR.closePop(keys || b.dataset.px != null);
    if (b.dataset.pall != null) openExplorer();
    else if (b.dataset.pv && what === 'var2') BAR.ctx.two.choose(b.dataset.pv);
    else if (b.dataset.pv && what === 'var3') { if (anchor.dataset.pb) showMore(); BAR.ctx.two.addMore(b.dataset.pv); } // chosen in the bar: its answer comes into view
    else if (b.dataset.pv) pick(b.dataset.pv); // the bar keeps the keyboard on its button when it is drawn again
  });
  if (!phone() && window.matchMedia('(pointer: fine)').matches) q.focus({ preventScroll: true });
}
