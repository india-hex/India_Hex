// Topic cards and stories: the "Topics" tab of the place panel (ui/panel.js). A card per topic: its name, how many variables
// it has and some of them in small letters; opened, its main variables with their value for the place in view (one click
// puts one on the map) and "All N" for the explorer at that topic. The Elections card works the map bar (Seats, Vote share,
// Swing). For India, a state or a team environment the stories follow.
import { panelHook, scopeValue } from '../ui/panel.js';
import { openExplorer, explorerPath, explorerCount } from '../ui/explorer.js';
import { rawUnitValues, units } from '../data/units.js';
import { SCOPE } from '../data/env.js';
import { lensOf, seriesById, yearLabel } from '../lens.js';
import { esc, escName, fmtValue, compact } from '../scales.js';
import { model, many, readLens } from './model.js';
import { barPref, resetPref } from './bar.js';

let CTX = null;
let OPEN = ''; // the one open topic (an accordion); all folded at first, so every topic shows at a glance
let MORE = false; // every story shown, after "Show more"
const FIRST = 3; // stories shown before "Show more"
const CHEV = '<svg class="pt-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';

export function initTopics(ctx) {
  CTX = ctx;
  panelHook({ topics });
  document.getElementById('panel').addEventListener('click', (e) => {
    const h = e.target.closest('[data-ptopic]');
    if (h) { // one topic open at a time, without redrawing the panel
      e.preventDefault();
      const k = h.dataset.ptopic;
      OPEN = OPEN === k ? '' : k;
      for (const d of document.querySelectorAll('#panel .pt-card[data-pt]')) d.open = d.dataset.pt === OPEN;
      return;
    }
    const b = e.target.closest('[data-pv],[data-pex],[data-pst],[data-pbv]');
    if (!b) return;
    if (b.dataset.pv) { ctx.act.pickVar(b.dataset.pv); if (b.dataset.y) ctx.S.set({ year: +b.dataset.y }); }
    else if (b.dataset.pex) {
      const [kind, key] = b.dataset.pex.split('|');
      openExplorer({ at: explorerPath(kind, key), focus: false });
    } else if (b.dataset.pst === '+') { // "Show more" stories, without redrawing the panel
      MORE = true;
      for (const x of document.querySelectorAll('#panel .pt-story[hidden]')) x.hidden = false;
      b.remove();
    } else if (b.dataset.pst) ctx.poc.stories?.play(b.dataset.pst);
    else if (b.dataset.pbv) { if (!barPref().e) resetPref(); const p = barPref(); ctx.poc.bar.apply(p.e, p.party, b.dataset.pbv); }
  });
  ctx.poc.openExplorer = () => openExplorer({ focus: false });
}

/** The state's name in the Elections menu (Elections > <state> > house), for the explorer path. */
const electionState = () => model().cfg.variables.find((s) => s.menu?.[0] === 'Elections' && s.menu.length >= 3 && (!many() || (s.states || []).includes(model().state?.key)))?.menu[1] || '';

async function value(id, sel, year = null) {
  const s = seriesById(id);
  if (!s) return null;
  const ys = s.years || [];
  const y = ys.includes(year) ? year : ys.length ? (ys.includes(s.default_year) ? s.default_year : ys[ys.length - 1]) : null;
  const v = await (many() || sel ? scopeValue(s, sel, y) : rawUnitValues(id, 'state', y).then((a) => (a ? a[0] : null))).catch(() => null);
  if (v == null || !Number.isFinite(v)) return { s, y, txt: '–' };
  const lens = lensOf({ var: id, year: y, mode: 'value', density: false });
  const txt = lens.categorical ? (s.categories?.[v]?.label || '–') : s.agg === 'sum' && v >= 1e5 ? compact(v) : fmtValue(v, lens, { short: true });
  return { s, y, txt };
}

function storiesBlock() {
  const ss = CTX.cfg.guide?.stories || [];
  if (!ss.length) return '';
  const rest = MORE ? 0 : Math.max(0, ss.length - FIRST);
  return `<h2 class="h2">Stories<small>what to look for</small></h2><div class="pt-stories">${ss.map((s, i) => `<button class="pt-story" data-pst="${esc(s.id)}"${!MORE && i >= FIRST ? ' hidden' : ''}>
      <span class="pt-play">${PLAY}</span><span class="pt-st"><b>${escName(s.title)}</b>${s.sub ? `<span>${esc(s.sub)}</span>` : ''}</span><small>${s.steps.length} steps</small></button>`).join('')}${rest ? `<button class="pt-more" data-pst="+">Show more<small>${rest} more ${rest === 1 ? 'story' : 'stories'}</small></button>` : ''}</div>`;
}

async function topics(st, lens) {
  const M = model();
  if (!M) return '';
  const sel = st.sel && ['state', 'district', 'pc', 'ac'].includes(st.sel.level) ? st.sel : null;
  const landing = !st.hex && !st.booth && (!sel || sel.level === 'state'); // the stories only here
  const cards = await Promise.all(M.topics.map(async (t) => {
    const at = t.elections ? `el|${electionState()}` : `feat|${t.group}`;
    const n = explorerCount(t.elections ? ['el', electionState()] : ['feat', t.group]);
    const all = n ? `<button class="pt-all" data-pex="${esc(at)}">All ${n}${ARROW}</button>` : '';
    if (t.elections && many() && !M.list.length) { // India, no state in view: the states whose votes are on hexagons
      const keys = new Set(M.cfg.variables.filter((s) => s.menu?.[0] === 'Elections' && s.menu.length === 3).flatMap((s) => s.states || []));
      const us = units().state.filter((u) => keys.has(u.key)).sort((a, b) => a.name.localeCompare(b.name));
      return `<details class="pt-card pt-el" data-pt="${esc(t.title)}"${OPEN === t.title ? ' open' : ''}>${head(t, 0, 'Choose a state')}
        <div class="pt-rows">${us.map((u) => `<button class="pt-row" data-sel="state:${u.id}"><span class="pt-l">${escName(u.name)}</span><span class="pt-v">${ARROW}</span></button>`).join('')}</div></details>`;
    }
    if (t.elections) {
      const p = barPref();
      const r = readLens(lens);
      const views = [['seats', 'Seats'], ['share', `${p.party || ''} vote share`], ['swing', `${p.party || ''} swing`]];
      const h = p.e?.house || 'ae';
      const two = M.prefixes[h]?.length > 1; // two sets of series in one house: the one that has the year
      const extra = await Promise.all(t.vars.filter((id) => M.houseOfId(id) === h && (!two || M.cfg.variables.find((s) => s.id === id)?.years?.includes(p.e?.year))).slice(0, 4).map((id) => value(id, sel, p.e?.year)));
      return `<details class="pt-card pt-el" data-pt="${esc(t.title)}"${OPEN === t.title ? ' open' : ''}>${head(t, n, p.e?.label || '')}
        <div class="pt-rows">${views.map(([v, l]) => `<button class="pt-row${r?.view === v ? ' on' : ''}" data-pbv="${v}"><span class="pt-l">${esc(l.trim())}</span><span class="pt-v">${ARROW}</span></button>`).join('')}
        ${extra.filter(Boolean).map((x) => row(x, st)).join('')}</div>${all}</details>`;
    }
    const vals = (await Promise.all(t.vars.slice(0, 6).map((id) => value(id, sel)))).filter(Boolean);
    // a small topic may also show variables of other topics: its number is then what it shows, and "All 2" is not offered
    return `<details class="pt-card" data-pt="${esc(t.title)}"${OPEN === t.title ? ' open' : ''}>${head(t, Math.max(n, vals.length))}
      <div class="pt-rows">${vals.map((x) => row(x, st)).join('')}</div>${n >= vals.length ? all : ''}</details>`;
  }));
  return `<div class="pt-grid">${cards.join('')}</div>${landing ? storiesBlock() : ''}`;
}

/** A topic's header: its name and how many variables it has, under them some of these in small letters. */
function head(t, n, note = '') {
  const k = n || t.n || 0;
  const many = `${k} variable${k === 1 ? '' : 's'}`;
  const some = [...new Set(t.vars.slice(0, 6).map((id) => seriesById(id)?.label).filter(Boolean))].join(', ');
  return `<summary class="pt-h" data-ptopic="${esc(t.title)}"><span>${esc(t.title)}</span>${k ? `<small title="${many}" aria-label="${many}">${k}</small>` : ''}${CHEV}<small class="pt-ex">${esc(note || some)}</small></summary>`;
}

function row(x, st) {
  const on = st.var === x.s.id;
  const y = x.y;
  return `<button class="pt-row${on ? ' on' : ''}" data-pv="${x.s.id}"${y != null ? ` data-y="${y}"` : ''} title="Show ${esc(x.s.label)} on the map"><span class="pt-l">${escName(x.s.label)}${y != null ? ` <small>${esc(yearLabel(x.s, y))}</small>` : ''}</span><span class="pt-v">${esc(x.txt)}</span></button>`;
}
