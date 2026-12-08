// The map bar (Karnataka POC): one compact tile on the map that adapts to what the map shows.
//   Elections        ‹ Assembly 2023 › over every election in order, a party chooser, Seats | Vote share | Swing
//   any other topic  the topic, a measure chooser (its main variables), ‹ year › over the variable's own years,
//                    Value | Change (the legend's Change mode)
// It reads the store, so whatever put a variable on the map (explorer, topic cards, search, stories) shows here,
// and writes to it the same way the explorer does.
import { lensOf, seriesById } from '../lens.js';
import { esc, periodLabel } from '../scales.js';
import { model, seriesFor, partiesIn, readLens, topicOf } from './model.js';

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
  document.getElementById('stage').appendChild(el);
  // the stories card sits just above the bar, whatever its height
  if (window.ResizeObserver) new ResizeObserver(() => document.documentElement.style.setProperty('--pb-h', `${el.offsetHeight}px`)).observe(el);
  el.addEventListener('click', onClick);
  el.addEventListener('change', onChange);
  ctx.S.on(['var', 'year', 'mode', 'from'], () => render());
  ctx.poc.bar = { apply, setElection, pref };
  render();
}

const electionsTopic = () => model().topics.find((t) => t.elections) || null;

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
  if (k === 'eprev' || k === 'enext') {
    const i = pref.e ? pref.e.i : M.list.length - 1;
    setElection(M.list[Math.max(0, Math.min(M.list.length - 1, i + (k === 'enext' ? 1 : -1)))]);
  } else if (k === 'etick') setElection(M.list[+b.dataset.i]);
  else if (k === 'view') apply(pref.e, pref.party, b.dataset.v);
  else if (k === 'yprev' || k === 'ynext') {
    const ys = lens.years || [];
    const i = ys.indexOf(lens.year) + (k === 'ynext' ? 1 : -1);
    if (ys[i] != null) CTX.S.set({ year: ys[i] });
  } else if (k === 'mode') CTX.S.set({ mode: b.dataset.v });
  else if (k === 'all') CTX.poc.openExplorer?.();
}

function onChange(e) {
  const t = e.target;
  const { S, act } = CTX;
  if (t.dataset.pb === 'party') {
    pref.party = t.value;
    const r = readLens(lensOf(S.get()));
    apply(pref.e, t.value, r?.view === 'seats' ? 'share' : r?.view || 'share');
  } else if (t.dataset.pb === 'topic') {
    const topic = model().topics[+t.value];
    if (!topic) return;
    if (topic.elections) apply(pref.e, pref.party, pref.view || 'seats');
    else if (topic.vars[0]) act.pickVar(topic.vars[0]);
  } else if (t.dataset.pb === 'measure') {
    const change = S.get().mode === 'change';
    act.pickVar(t.value);
    const s = seriesById(t.value);
    if (change && (s?.years || []).length >= 2 && s.type !== 'categorical') S.set({ mode: 'change' });
  }
}

const select = (k, label, opts) => `<label class="pb-sel pb-${k}"><span class="pb-k">${label}</span><select data-pb="${k}" aria-label="${label}">${opts}</select><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></label>`;

function topicSelect(cur) {
  const ts = model().topics;
  const i = ts.indexOf(cur);
  return select('topic', 'Topic', `${i < 0 ? '<option value="" selected>Choose a topic</option>' : ''}${ts.map((t, j) => `<option value="${j}"${j === i ? ' selected' : ''}>${esc(t.title)}</option>`).join('')}`);
}

export function render() {
  if (!el) return;
  const M = model();
  const st = CTX.S.get();
  const lens = lensOf(st);
  const r = readLens(lens);
  if (r) { pref.e = r.e; if (r.party) pref.party = r.party; pref.view = r.view || null; }
  if (r?.view === 'swing' && !CTX.poc.swingReady?.(r.e, r.party)) CTX.poc.prepareSwing?.(r.e, r.party).then(() => CTX.repaint());
  const topic = lens.none ? electionsTopic() : r ? electionsTopic() : topicOf(lens.id);
  const elections = lens.none || !!r || !!topic?.elections;
  el.classList.toggle('is-el', elections);
  if (elections) {
    const e = pref.e;
    const ps = e ? partiesIn(e) : [];
    const on = r?.view || null;
    const party = `${M.parties.map((p) => `<option value="${esc(p)}"${p === pref.party ? ' selected' : ''}${ps.includes(p) ? '' : ' disabled'}>${esc(p)}</option>`).join('')}`;
    const views = VIEWS.map(([v, l]) => {
      const ok = !!seriesFor(e, pref.party, v);
      const tip = !ok && v === 'swing' ? ` title="${esc(`No ${e?.prev ? e.prev.label : 'earlier election'} figures to compare with`)}"` : '';
      return `<button data-pb="view" data-v="${v}" class="${on === v ? 'on' : ''}"${ok ? '' : ' disabled'}${tip} aria-pressed="${on === v}">${l}</button>`;
    }).join('');
    const i = e ? e.i : -1;
    const ticks = M.list.map((x) => `<button data-pb="etick" data-i="${x.i}" class="pb-tick ${x.house}${x === e ? ' on' : ''}" title="${esc(x.label)}" aria-label="${esc(x.label)}"><i></i><span>${x.year}</span></button>`).join('');
    el.innerHTML = `<div class="pb-row">${topicSelect(electionsTopic())}${select('party', 'Party', party)}</div>
      <div class="pb-step"><button data-pb="eprev" aria-label="Earlier election"${i <= 0 ? ' disabled' : ''}>${CHEV_L}</button>
        <div class="pb-cur"><span class="pb-house">${esc(e ? (e.house === 'ae' ? 'Assembly' : 'Lok Sabha') : '')}</span> <b>${e ? e.year : ''}</b></div>
        <button data-pb="enext" aria-label="Later election"${i >= M.list.length - 1 ? ' disabled' : ''}>${CHEV_R}</button></div>
      <div class="pb-ticks" role="group" aria-label="Elections">${ticks}</div>
      <div class="seg sm pb-views" role="group" aria-label="View">${views}</div>`;
    return;
  }
  // another topic: its measures, the variable's years, value or change
  const s = lens.series;
  const vars = topic ? [...topic.vars] : [];
  if (!vars.includes(s.id)) vars.unshift(s.id);
  const measure = vars.map((id) => { const x = seriesById(id); return x ? `<option value="${x.id}"${x.id === s.id ? ' selected' : ''}>${esc(x.label)}</option>` : ''; }).join('');
  const ys = lens.years || [];
  const i = ys.indexOf(lens.year);
  const canChange = ys.length >= 2 && !lens.categorical && CTX.cfg.features.change_mode;
  const per = s.period;
  const cur = lens.mode === 'change' ? `${periodLabel(lens.from, false, per)}–${periodLabel(lens.year, false, per)}` : periodLabel(lens.year, false, per);
  const step = ys.length >= 2 ? `<div class="pb-step"><button data-pb="yprev" aria-label="Earlier year"${i <= 0 || (lens.mode === 'change' && ys[i - 1] <= lens.from) ? ' disabled' : ''}>${CHEV_L}</button>
      <div class="pb-cur"><b>${esc(cur)}</b></div><button data-pb="ynext" aria-label="Later year"${i >= ys.length - 1 ? ' disabled' : ''}>${CHEV_R}</button></div>` : (lens.year != null ? `<div class="pb-cur pb-one"><b>${esc(cur)}</b></div>` : '');
  const modes = canChange ? `<div class="seg sm pb-views" role="group" aria-label="Value or change">${[['value', 'Value'], ['change', 'Change']].map(([v, l]) => `<button data-pb="mode" data-v="${v}" class="${lens.mode === v ? 'on' : ''}" aria-pressed="${lens.mode === v}">${l}</button>`).join('')}</div>` : '';
  el.innerHTML = `<div class="pb-row">${topicSelect(topic)}${select('measure', 'Measure', measure)}</div>
    <div class="pb-row pb-row2">${step}${modes}</div>`;
  el.querySelector('.pb-measure select').title = s.label;
}
