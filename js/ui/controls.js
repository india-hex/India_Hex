// Map chrome, generated from config.json and kept in sync with the store:
//   lens bar   (top)        what the map is coloured by: variable, mode, scale, legend, years
//   Layers     (top-left)   a stack: hexagons, booth pins + catchments (election chips), boundaries
//                            (extra lines, widths), fill, display options
//   tools      (right)      zoom, home, find me, compass, 3D, compare, export, full screen
//   bases      (bottom-left) Map / Satellite / Terrain tabs + a Labels popover
//   compare bar              what the right side of a swipe compare shows
import { esc, escName, legendNum, legendTicks, periodLabel } from '../scales.js';
import { lensOf, familyOf, yearLabel } from '../lens.js';
import { SCOPE, auditBadge } from '../data/env.js';
import { unit, units, stateOf } from '../data/units.js';
import { stateNotice, changeNotice } from '../data/nation.js';
import { nameSets } from '../data/hexnames.js';
import { boothElections, boothColour, pinless } from '../booths.js';
import { standsUp, twoMode } from '../map/two.js';
import { initExplorer, toggleExplorer, closeExplorer, isExplorerOpen } from './explorer.js';

let CTX = null;
let playTimer = null;
let LAYERS = null;
/** Team environments (js/poc): an extra row of the Layers panel (st -> html). */
export function layersHook(fn) { LAYERS = fn; }

const I = {
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/></svg>',
  locate: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/><circle cx="12" cy="12" r="7.5"/></svg>',
  ruler: '<svg viewBox="0 0 24 24"><path d="M3.5 16.5L16.5 3.5l4 4-13 13z"/><path d="M7.5 12.5l1.8 1.8M10 10l2.6 2.6M12.5 7.5l1.8 1.8M15 5l2.6 2.6"/></svg>',
  compass: '<svg viewBox="0 0 24 24"><path d="M12 3l3.5 9h-7z" fill="currentColor" stroke="none" opacity=".9"/><path d="M12 21l-3.5-9h7z"/></svg>',
  three: '<span class="txt">3D</span>',
  compare: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M12 3v18"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  layers: '<svg viewBox="0 0 24 24"><path d="M12 4l9 5-9 5-9-5z"/><path d="M3 14l9 5 9-5"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
};

const isMobile = () => window.matchMedia('(max-width: 820px)').matches;

export function initControls(ctx) {
  CTX = ctx;
  const { S, cfg } = ctx;

  // ---- Layers panel ----
  const lens = document.getElementById('lens');
  document.getElementById('lensToggle').onclick = () => {
    lens.classList.toggle('closed');
    document.getElementById('lensToggle').setAttribute('aria-expanded', String(!lens.classList.contains('closed')));
  };
  if (isMobile()) lens.classList.add('closed');
  const body = document.getElementById('lensBody');
  body.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    let v = b.dataset.v;
    if (b.dataset.k === 'res') v = /^\d$/.test(v) ? +v : v;
    if (b.dataset.k === 'bel') { ctx.act.pickElection(v); return; }
    S.set({ [b.dataset.k]: v });
  });
  body.addEventListener('input', (e) => {
    if (e.target.id === 'opacity') S.set({ opacity: +e.target.value });
    else if (e.target.id === 'lineScale') S.set({ lineScale: +e.target.value });
    else if (e.target.dataset?.lw) {
      S.set({ lw: { ...S.get().lw, [e.target.dataset.lw]: +e.target.value } });
      const out = e.target.parentElement.querySelector('output');
      if (out) out.textContent = `${(+e.target.value).toFixed(1)}×`;
    }
  });
  body.addEventListener('change', (e) => {
    const k = e.target.dataset?.tog;
    const line = e.target.dataset?.line;
    if (k === 'theme') S.set({ theme: e.target.checked ? 'dark' : 'light' });
    else if (k === 'hexOn') S.set({ res: e.target.checked ? ctx.rt.lastRes || 'auto' : 'off' });
    else if (k === 'pins') S.set({ pins: e.target.checked ? 'on' : 'off' });
    else if (k === 'fp') S.set({ fp: e.target.checked });
    else if (line) { const cur = S.get().lines.filter((l) => l !== line); S.set({ lines: e.target.checked ? [...cur, line] : cur }); }
    else if (k) S.set({ [k]: e.target.checked });
  });
  if (S.get().res !== 'off') ctx.rt.lastRes = S.get().res;

  // ---- lens bar ----
  const bar = document.getElementById('lensbar');
  bar.addEventListener('click', (e) => {
    if (e.target.closest('#varBtn')) { toggleExplorer(); return; }
    const b = e.target.closest('button[data-k]');
    if (b) {
      const k = b.dataset.k;
      if (k === 'var') { closeExplorer(); ctx.act.pickVar(b.dataset.v); return; }
      if (k === 'density') { S.set({ density: !S.get().density }); return; }
      S.set({ [k]: b.dataset.v });
      return;
    }
    if (e.target.closest('.play')) { togglePlay(); return; }
    const y = e.target.closest('[data-year]');
    if (y) {
      const yr = +y.dataset.year;
      const l = lensOf(S.get());
      if (l.mode === 'change' && yr < l.year) S.set({ from: yr });
      else S.set({ year: yr });
    }
  });
  bar.addEventListener('change', (e) => { if (e.target.dataset?.kind != null) ctx.act.pickVar(e.target.value); });
  initExplorer(ctx); // "Map shows": the variable explorer (tree, columns, search, "/")

  // ---- tools ----
  const f = cfg.features;
  const groups = [
    [['layers', I.layers, 'Layers'], ['zin', I.plus, 'Zoom in'], ['zout', I.minus, 'Zoom out'], ['north', I.compass, 'Reset north and tilt']],
    [['home', I.home, `All of ${SCOPE.name}`], ...(f.locate_me ? [['locate', I.locate, 'Find me']] : []),
      ...(f.measure ? [['measure', I.ruler, 'Measure distance and area']] : [])],
    [...(f.three_d ? [['3d', I.three, '3D hexagons']] : []), ...(f.compare ? [['compare', I.compare, 'Swipe compare']] : []),
      ...(f.export_png ? [['png', I.camera, 'Save map as PNG']] : []), ['full', I.full, 'Full screen']],
  ];
  const tools = document.getElementById('tools');
  tools.innerHTML = groups.map((g) => `<div class="tgroup">${g.map(([id, ic, t]) => `<button data-tool="${id}" title="${t}" aria-label="${t}">${ic}</button>`).join('')}</div>`).join('');
  tools.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (!b) return;
    if (b.dataset.tool === 'layers') { lens.classList.toggle('closed'); return; }
    ctx.act.tool(b.dataset.tool);
  });
  ctx.view.map.on('rotate', renderCompass);
  ctx.view.map.on('pitch', renderCompass);

  // ---- bases ----
  const bases = document.getElementById('bases');
  bases.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bm]');
    if (b) { S.set({ basemap: b.dataset.bm }); return; }
    if (e.target.closest('#ovBtn')) {
      const p = document.getElementById('ovPop');
      p.hidden = !p.hidden;
      e.target.closest('#ovBtn').setAttribute('aria-expanded', String(!p.hidden));
    }
  });
  bases.addEventListener('keydown', (e) => {
    const p = document.getElementById('ovPop');
    if (e.key !== 'Escape' || !p || p.hidden) return;
    p.hidden = true;
    document.getElementById('ovBtn').focus();
  });
  if (nameSets().length) { // the names' switch shows where there are names; its hint follows the zoom
    const again = () => { if (namesLine(S.get()) !== namesHtml) renderBases(); };
    ctx.view.map.on('moveend', again);
    ctx.act.namesHint = again;
  }
  bases.addEventListener('change', (e) => {
    if (e.target.dataset?.hxn != null) { S.set({ hexNames: e.target.checked }); return; }
    const id = e.target.dataset?.ov;
    if (!id) return;
    const cur = S.get().overlays.filter((x) => x !== id);
    S.set({ overlays: e.target.checked ? [...cur, id] : cur });
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#bases')) { const p = document.getElementById('ovPop'); if (p) p.hidden = true; } });

  // ---- compare bar ----
  document.getElementById('compareBar').addEventListener('change', (e) => {
    const st = S.get();
    if (e.target.id === 'cmpKind') S.set({ compare: { kind: e.target.value, value: defaultCompareValue(e.target.value, st) } });
    else if (e.target.id === 'cmpValue') S.set({ compare: { ...st.compare, value: e.target.value } });
  });
  document.getElementById('compareBar').addEventListener('click', (e) => { if (e.target.closest('.x')) S.set({ compare: null }); });

  S.on(null, (st, prev, changed) => {
    if (changed.has('res') && st.res !== 'off') ctx.rt.lastRes = st.res;
    if (['level', 'res', 'scope', 'mask', 'labels', 'stateLines', 'hexLines', 'theme', 'sel', 'pins', 'catch', 'bel', 'lines', 'var', 'year', 'fp', 'areas', 'mode', 'density'].some((k) => changed.has(k))) renderLens();
    if (['var', 'year', 'mode', 'from', 'density', 'scale'].some((k) => changed.has(k))) { renderBar(); renderTimeline(); }
    if (['basemap', 'overlays', 'hexNames', 'res'].some((k) => changed.has(k))) renderBases();
    if (['threeD', 'compare', 'measuring', 'var', 'var2', 'view2'].some((k) => changed.has(k))) renderTools();
    if (['compare', 'var', 'year', 'basemap'].some((k) => changed.has(k))) renderCompareBar();
  });
  renderLens(); renderBar(); renderBases(); renderTimeline(); renderTools(); renderCompareBar();
}

export function defaultCompareValue(kind, st) {
  const l = lensOf(st);
  if (kind === 'year') return String(l.years.length ? l.years[0] : '');
  return visibleBasemaps().find((b) => b.id !== st.basemap)?.id || st.basemap;
}

const visibleBasemaps = () => CTX.cfg.basemaps.filter((b) => b.show !== false);

// ------------------------------------------------------------------------------------------------
function seg(key, items, cur, cls = '') {
  return `<div class="seg ${cls}">${items.map(([v, label, dis, title]) => `<button data-k="${key}" data-v="${v}" class="${String(cur) === String(v) ? 'on' : ''}" ${dis ? 'disabled' : ''} ${title ? `title="${esc(title)}"` : ''}>${label}</button>`).join('')}</div>`;
}

/** Mark the resolution actually drawn (it can differ from the one asked for: Auto, size limits, data). */
function markShownRes() {
  const shown = CTX.rt.shownRes;
  document.querySelectorAll('#lensBody [data-k="res"]').forEach((b) => b.classList.toggle('shown', shown != null && String(shown) === b.dataset.v));
}

function tog(key, label, on) {
  return `<label class="tog">${label}<input type="checkbox" data-tog="${key}" ${on ? 'checked' : ''}><i></i></label>`;
}

/** Layers panel: where things are drawn (not what they're coloured by), as a stack of layers. */
export function renderLens() {
  const { S, cfg, rt } = CTX;
  const st = S.get();
  const AREA = { 6: '≈36 km²', 7: '≈5.2 km²', 8: '≈0.74 km²' };
  const hexOn = st.res !== 'off';
  const resItems = [['auto', 'Auto', false, 'Resolution follows the zoom or the size of the selected place'],
    ...cfg.hex.resolutions.map((r) => [r, `H${r}`, false, `H${r} cells, ${AREA[r] || ''} each`])];
  const L = cfg.boundaries.levels;
  // one row for each extra line: its switch, its width
  const widthRow = (l) => `<div class="slider wl"><label class="chk"><input type="checkbox" data-line="${l}" ${st.level === l || st.lines.includes(l) ? 'checked' : ''} ${st.level === l ? 'disabled title="The active level always draws its lines"' : ''}>${esc(L[l].label)} lines</label><input type="range" data-lw="${l}" min="0.5" max="4" step="0.1" value="${st.lw?.[l] ?? 1}" aria-label="${esc(L[l].label)} line width"><output>${(st.lw?.[l] ?? 1).toFixed(1)}×</output></div>`;
  const hexagons = `<div class="stack-row">
      <div class="lab row">${tog('hexOn', 'Hexagons', hexOn)}<span id="hexHint">${esc(hexOn ? rt.hexHint || '' : '')}</span></div>
      ${hexOn ? `${seg('res', resItems, st.res)}
      ${seg('scope', [['sel', 'Selected place', false, st.sel ? 'Only the cells of the selected place' : 'Nothing is selected yet: cells in view are shown'], ['view', 'Everything in view', false, 'All cells on screen; the selected place stays highlighted']], st.scope, 'sm')}` : ''}
    </div>`;
  document.getElementById('lensBody').innerHTML = `
    ${CTX.areas ? CTX.areas.rows(st, hexagons) : hexagons}
    ${boothRows(st)}${CTX.listings?.row(st) || ''}${LAYERS ? LAYERS(st) : ''}
    <div class="stack-row">
      <div class="lab">Boundaries</div>${seg('level', Object.entries(L).map(([id, l]) => [id, l.label]), st.level)}
      <div class="also">${['ac', 'pc'].filter((l) => L[l]).map(widthRow).join('')}</div>
    </div>
    <div class="slider">Fill<input type="range" id="opacity" min="0.1" max="1" step="0.02" value="${st.opacity}" aria-label="Fill opacity"></div>
    <details class="drawer"${rt.drawerOpen ? ' open' : ''} id="drawer"><summary>Display options</summary>
      ${tog('mask', 'Dim outside selection', st.mask)}
      ${tog('labels', 'Unit names', st.labels)}
      ${tog('stateLines', 'State borders', st.stateLines)}
      ${tog('hexLines', 'Hexagon outlines', st.hexLines)}
      ${tog('theme', 'Dark interface', st.theme === 'dark')}
      <div class="slider">Boundaries<input type="range" id="lineScale" min="0.3" max="1.8" step="0.05" value="${st.lineScale}" aria-label="Boundary strength"></div>
    </details>`;
  document.getElementById('drawer').addEventListener('toggle', (e) => { rt.drawerOpen = e.target.open; });
  document.getElementById('boothGroup')?.addEventListener('toggle', (e) => { rt.boothsOpen = e.target.open; });
  markShownRes();
}

/**
 * The Booths group: pins, catchments and footprints (each off until chosen), and the election chips.
 * Collapsible; open by default, the viewer's choice is kept for the visit.
 */
function boothRows(st) {
  const els = boothElections();
  if (!els.length) return '';
  const bv = CTX.rt.booth;
  const pinsOn = st.pins === 'on';
  const mode = ['line', 'fill'].includes(st.catch) ? st.catch : 'off';
  // India: only the booth elections of the state in view; the whole list folds away until there is one
  const here = !SCOPE.env && st.sel ? units().state[stateOf(st.sel)]?.key : null;
  const states = [...new Set(els.map((e) => e.state))].filter((k) => !here || k === here);
  const none = pinless(lensOf(st));
  const cur = none ? null : bv?.el?.id;   // no chip is lit for a map without pins
  const chips = `<div class="echips">${states.map((k) => {
    const es = els.filter((e) => e.state === k).sort((a, b) => a.year - b.year);
    return `<div class="erow"><span>${esc(es[0].state_name)}</span>${es.map((e) => `<button data-k="bel" data-v="${e.id}" class="${e.id === cur ? 'on' : ''}" title="${esc(e.state_name)} ${esc(e.label)}">${e.house === 'Lok Sabha' ? 'LS' : 'VS'} ${e.year}</button>`).join('')}</div>`;
  }).join('')}</div>`;
  const anySplit = els.some((e) => e.split);
  const anyCatch = els.some((e) => e.catchments !== false);   // a team environment's booth layers carry no catchments
  const on = pinsOn || mode !== 'off';
  const open = CTX.rt.boothsOpen ?? (!!SCOPE.env || !!here || on);
  if (none) { // no switches; the chips still lead to the elections with pins
    return `<details class="stack-row bgroup" id="boothGroup"${open ? ' open' : ''}>
      <summary class="lab"><span>Booths</span><span class="hint2"></span></summary>
      <div class="lab row">No booth pins for this election</div>
      ${chips}
    </details>`;
  }
  return `<details class="stack-row bgroup" id="boothGroup"${open ? ' open' : ''}>
      <summary class="lab"><span>Booths</span><span class="hint2">${on && bv?.el ? esc(`${bv.el.state_name} ${bv.el.label}`) : ''}</span></summary>
      <div class="lab row">${tog('pins', 'Booth pins', pinsOn)}</div>
      ${CTX.pollareas?.row(st) || ''}
      ${anyCatch ? `<div class="lab">Booth catchments</div>
      ${seg('catch', [['off', 'Off'], ['line', 'Outline'], ['fill', 'Fill']], mode, 'sm')}` : ''}
      ${anySplit ? `<div class="lab row">${tog('fp', 'Footprint on click', !!st.fp)}</div>` : ''}
      ${chips}
    </details>`;
}

/** Lens bar: what the map is coloured by. */
function renderBar() {
  const { S, cfg } = CTX;
  const st = S.get();
  const lens = lensOf(st);
  const f = cfg.features;
  const s = lens.series;
  const chips = [];
  const fam = familyOf(s); // a category with parts, or one of its parts: step between them here
  if (fam) chips.push(`<select class="chip kind" data-kind aria-label="Kind" title="${esc(`Which kind of ${fam[0].label}`)}">${fam.map((x, i) => `<option value="${esc(x.id)}"${x.id === s.id ? ' selected' : ''}>${i ? esc(x.label) : 'All kinds'}</option>`).join('')}</select>`);
  if (s && s.years.length >= 2 && f.change_mode && s.type !== 'categorical') {
    chips.push(`<button class="chip${lens.mode === 'value' ? ' on' : ''}" data-k="mode" data-v="value">Value</button>`);
    chips.push(`<button class="chip${lens.mode === 'change' ? ' on' : ''}" data-k="mode" data-v="change" title="Difference between two years">Change</button>`);
  }
  if (s && s.density && f.density_toggle) chips.push(`<button class="chip${lens.density ? ' on' : ''}" data-k="density" title="Divide by area">Per km²</button>`);
  if (s && !lens.categorical && !lens.fixedBreaks) chips.push(`<button class="chip${st.scale === 'india' ? ' on' : ''}" data-k="scale" data-v="${st.scale === 'india' ? 'relative' : 'india'}" title="${st.scale === 'india' ? `Same colour breaks everywhere in ${SCOPE.name} (click for breaks relative to the view)` : `Colour breaks relative to the view (click for All-${SCOPE.name} breaks)`}">${st.scale === 'india' ? `All-${SCOPE.name} scale` : 'Relative scale'}</button>`);
  document.getElementById('lbRow').innerHTML = `
    <button class="var-btn" id="varBtn" aria-haspopup="dialog" aria-controls="explorer" aria-expanded="${isExplorerOpen()}" title="Choose what the map shows (/)"><span class="vk">Map shows</span><span class="vv">${escName(s ? s.label : 'Choose a variable')}</span>${s ? auditBadge(s, lens.year) : ''}${I.chev}</button>
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}`;
  document.getElementById('lensbar').classList.toggle('empty', !s);
  updateLegend();
}

/** The booth layers' line: election, zoom hint, EVM note and, when they show the lead, its swatches. */
function boothLegend(lens, sc) {
  const bv = CTX.rt.booth;
  if (!bv || (!bv.pins && bv.catchMode === 'off')) return '';
  const el = bv.el;
  const minz = CTX.cfg.booths.minzoom;
  const z = CTX.view.map.getZoom();
  const col = boothColour(el, lens, sc);
  const sameLead = lens && !lens.none && lens.categorical && lens.id === `${el.prefix}lead`;
  const sw = col.kind === 'lead' && !sameLead
    ? `<div class="cats">${el.lead.flatMap((c) => (c.of ? el.parties.filter((p) => c.of.includes(p.id)) : [c])).map((c) => `<span><i style="background:${c.color}"></i>${esc(c.label)}</span>`).join('')}</div>` : '';
  return `<div class="lbooth"><b>Booths</b> · ${esc(el.state_name)} ${esc(el.label)}${z < minz ? ` · <span class="zh">zoom in to see them</span>` : ''}${sw}</div>`;
}

/** The booth-catchment producer's plain "votes on the map" message for an election map, for the year or years on
 * the map (owner, 12 Dec 2026: every coverage gap visible; notice and strong levels drawn more strongly). */
export function coverageNote(lens) {
  const c = lens?.series?.coverage;
  if (!c) return '';
  const ys = lens.mode === 'change' ? [lens.from, lens.year] : [lens.year];
  // an all-India layer with a place open whose state is coloured by seat result (data/seatfill.js): that state's words only
  const { sel } = CTX.S.get();
  const st = sel && lens.series.nation ? units().state[stateOf(sel)]?.key : null;
  if (lens.series.nation && lens.mode === 'change') return `<div class="lnote lcov notice">${esc(changeNotice(lens.series, lens.from, lens.year, st) || changeNotice(lens.series, lens.from, lens.year))}</div>`;
  const own = (y) => { const message = st && stateNotice(lens.series, y, st); return message ? { warn: 'notice', message } : null; };
  const xs = ys.map((y) => [y, own(y) || c[String(y)]]).filter(([, x]) => x);
  if (!SCOPE.env && xs.length === 2) { // each year's own sentences, then those both years share, said once
    const [a, b] = xs.map(([, x]) => x.message.split(/(?<=\.) /));
    const both = a.filter((t) => b.includes(t));
    const only = (k, ts) => { const o = ts.filter((t) => !both.includes(t)); return o.length ? `${xs[k][0]}: ${o.join(' ')} ` : ''; };
    const warn = ['strong', 'notice'].find((w) => xs.some(([, x]) => x.warn === w)) || 'none';
    if (both.length) return noteBox(warn, `${xs[0][0]} and ${xs[1][0]}: ${both.join(' ')} ${only(0, a)}${only(1, b)}`.trim());
  }
  return xs
    .map(([y, x]) => noteBox(x.warn === 'strong' || x.warn === 'notice' ? x.warn : 'none', `${ys.length > 1 ? `${y}: ` : ''}${x.message}`)).join('');
}

/** The note's first sentence (how much of the vote the map shows); the rest opens with "More". A strong warning is always whole,
 * and so is every note of a team environment. */
function noteBox(warn, text) {
  const cut = SCOPE.env || warn === 'strong' ? -1 : text.search(/(?<=[a-z)%]\.) (?=[A-Z])/);
  return `<div class="lnote lcov ${warn}">${cut < 0 ? esc(text) : `${esc(text.slice(0, cut))}<span class="lcov-r">${esc(text.slice(cut))}</span> <button type="button" class="lcov-m" aria-expanded="false">More</button>`}</div>`;
}

/** A scale's colours with the numbers at their edges. */
function rampHTML(sc, lens, cells) {
  const t = sc.one ? null : legendTicks(sc, lens);
  const ticks = !t ? `<span style="flex:1">${cells ? 'every cell' : 'every unit'}: ${esc(sc.lo == null || !Number.isFinite(sc.lo) ? '' : legendNum(sc.lo, lens))}</span>`
    : `<span style="text-align:left;overflow:visible">${esc(t[0])}</span>${t.slice(1, -1).map((l) => `<span>${esc(l)}</span>`).join('')}<span style="display:flex;justify-content:flex-end;overflow:visible">${esc(t[t.length - 1])}</span>`;
  return `<div class="ramp">${sc.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
    <div class="ticks">${ticks}</div>`;
}
const catsHTML = (sc, na) => sc.shown.filter((i) => !sc.present || sc.present.has(i)).map((i) => `<span><i style="background:${sc.colors[i]}"></i>${esc(sc.labels[i])}</span>`).join('') + na;
const naHTML = (sc) => (sc.na ? `<span class="na"><i></i>${esc(sc.na)}</span>` : '');

/** Why a map has no colours, in one line; '' when it has. */
function emptyWhy(lg) {
  const { lens, coverage: cov } = lg;
  if (cov && lg.scopeName && !cov.n) return `${lens.label} covers ${lg.scopeName} only: zoom there, or choose it from the state list.`;
  if (cov && cov.n && !cov.fin) return `No ${lens.label.toLowerCase()} data for these ${cov.n.toLocaleString('en-IN')} cells.`;
  const ul = lens.series?.unit_levels;
  if (!lg.sc && ul && !ul.includes(CTX.S.get().level)) return `${lens.label} is mapped for ${ul.map((l) => CTX.cfg.boundaries.levels[l]?.label || l).join(' and ')} only: switch Boundaries.`;
  return '';
}

/** The colours alone (each of two maps carries its own, map/two.js): the scale with its numbers, or why there is none. */
export function scaleHTML(lg) {
  const why = emptyWhy(lg);
  if (why) return `<div class="lnote nodata">${esc(why)}</div>`;
  const { sc, lens, coverage } = lg;
  if (!sc) return '';
  if (sc.cat) return `<div class="cats">${catsHTML(sc, naHTML(sc))}</div>`;
  return `${rampHTML(sc, lens, coverage)}${sc.na ? `<div class="cats">${naHTML(sc)}</div>` : ''}`;
}

export function legendHTML() {
  const lg = CTX.rt.legend;
  if (!lg) return '';
  if (lg.lens.none) return boothLegend(null, null);
  const cov = lg.coverage;
  const { lens } = lg;
  // a marked year (config mark_by_year, e.g. 2013* in a team environment): its footnote, under the legend
  const caveat = (lg.area ? `<div class="lnote lar">${esc(CTX.areas.note())}</div>` : '') + coverageNote(lens) + boothLegend(lens, lg.sc) + (CTX.listings?.legend() || '') + (lens.markNote ? `<div class="lnote lmark">${esc(lens.markNote)}</div>` : '');
  const why = emptyWhy(lg);
  if (why) return `<div class="lnote nodata">${esc(why)}</div>${caveat}`;
  if (!lg.sc) return '';
  const { sc, scopeLabel } = lg;
  const na = naHTML(sc);
  const per = lens.series?.period;
  const when = lens.year ? (lens.mode === 'change' ? `${yearLabel(lens.series, lens.from)}–${yearLabel(lens.series, lens.year)}` : yearLabel(lens.series, lens.year)) : '';
  if (sc.cat) {
    const full = `${lens.title}.${lens.note ? ` ${lens.note}.` : ''}`;
    return `<div class="cats">${catsHTML(sc, na)}</div>
      ${when ? `<div class="lnote lwhen" title="${esc(full)}">${esc(when)}</div>` : ''}${caveat}`;
  }
  // D6: scope and method on the note line, the true extremes (0 for counts and shares) at the ends
  const n = (x) => (x == null || !Number.isFinite(x) ? '' : legendNum(x, lens));
  const scope = sc.rel ? `relative to ${scopeLabel}` : lg.scopeName ? `in ${lg.scopeName}` : `All-${SCOPE.name}`;
  const kind = sc.kind || lens.kind;
  const anchored = kind === 'count' || kind === 'share';
  const method = sc.fixed ? 'fixed breaks' : kind === 'diverging' ? 'symmetric breaks' : 'quantile breaks';
  const range = sc.lo != null ? `${n(anchored ? Math.min(0, sc.lo) : sc.lo)} to ${n(sc.hi)}` : '';
  const how = sc.fixed ? 'Fixed breaks, the same everywhere.'
    : sc.one ? 'Every value is the same.'
    : kind === 'diverging' ? `Breaks symmetric around 0, relative to ${scope === `All-${SCOPE.name}` ? `all of ${SCOPE.name}` : scope.replace(/^relative to /, '')}: the middle class is about no change (between ${n(sc.breaks[(sc.breaks.length >> 1) - 1])} and ${n(sc.breaks[sc.breaks.length >> 1])}); the outer classes hold ${n(-sc.cap)} or less and ${n(sc.cap)} or more.`
    : `Quantile breaks ${sc.rel ? scope : `over ${lg.scopeName ? `all of ${lg.scopeName}` : SCOPE.name}`}, ${kind === 'level' ? 'from the minimum' : kind === 'share' ? 'within 0–100%, anchored at 0%' : 'anchored at 0'}${sc.zero ? ': cells at 0 have their own faint class' : ''}.`;
  const full = `${lens.title}${lens.unitLabel ? ` (${lens.unitLabel})` : ''}. ${how}${range ? ` Values from ${range}.` : ''}${lens.note ? ` ${lens.note}.` : ''}`;
  return `${rampHTML(sc, lens, cov)}
    ${na ? `<div class="cats">${na}</div>` : ''}
    <div class="lnote${lens.unitLabel ? '' : ' lwhen'}" title="${esc(full)}">${esc(lens.unitLabel || '')}${when ? `<span class="lwhen">${lens.unitLabel ? ' · ' : ''}${esc(when)}</span>` : ''}</div>${caveat}`;
}

export function updateLegend() {
  const el = document.getElementById('legend');
  if (el) { el.innerHTML = legendHTML(); el.hidden = !el.innerHTML.trim(); }
  const st = CTX.S.get();
  const hintEl = document.getElementById('hexHint');
  if (hintEl) hintEl.textContent = st.res === 'off' ? '' : CTX.rt.hexHint || '';
  markShownRes();
}

/** The Labels menu's switch for the names on hexagons: only where the map shows a state that has them. */
let namesHtml = '';
function namesLine(st) {
  const b = nameSets().length ? CTX.view.map.getBounds() : null;
  if (!b || !nameSets([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]).length) return '';
  const hint = CTX.hexLabels?.hint() || '';
  return `<label class="tog" title="The name of each hexagon${CTX.cfg.env || nameSets().length > 3 ? '' : ` (${esc(nameSets().map((s) => s.unit.name).join(', '))})`}">Hexagon names<input type="checkbox" data-hxn${st.hexNames ? ' checked' : ''}><i></i></label>${hint ? `<div class="ov-hint">${esc(hint)}</div>` : ''}`;
}

function renderBases() {
  const { S, cfg } = CTX;
  const st = S.get();
  const ovs = [...Object.entries(cfg.overlays.groups || {}), ...Object.entries(cfg.overlays.raster || {})];
  const off = cfg.basemaps.find((b) => b.id === st.basemap)?.overlays_off || [];
  const pop = document.getElementById('ovPop');
  const open = !!pop && !pop.hidden;
  namesHtml = namesLine(st);
  const on = st.overlays.filter((o) => !off.includes(o)).length + (namesHtml && st.hexNames ? 1 : 0);
  const had = document.activeElement?.closest?.('#bases') ? document.activeElement : null; // the keyboard stays where it was
  const focus = !had ? '' : had.id === 'ovBtn' ? '#ovBtn' : had.dataset.ov ? `[data-ov="${had.dataset.ov}"]` : had.dataset.hxn != null ? '[data-hxn]' : had.dataset.bm ? `[data-bm="${had.dataset.bm}"]` : '';
  document.getElementById('bases').innerHTML = `
    <div class="tabs-bm" role="tablist">${visibleBasemaps().map((b) => `<button role="tab" aria-selected="${st.basemap === b.id}" class="${st.basemap === b.id ? 'on' : ''}" data-bm="${b.id}">${esc(b.label)}</button>`).join('')}</div>
    <div class="ov-wrap"><button class="ov-btn" id="ovBtn" aria-haspopup="true" aria-expanded="${open}">Labels${on ? ` · ${on}` : ''}</button>
      <div class="ov-pop" id="ovPop"${open ? '' : ' hidden'}>${ovs.map(([id, o]) => {
    const dis = off.includes(id);
    return `<label class="tog${dis ? ' dis' : ''}" ${dis ? 'title="Already part of this map style"' : ''}>${esc(o.label)}<input type="checkbox" data-ov="${id}" ${st.overlays.includes(id) && !dis ? 'checked' : ''} ${dis ? 'disabled' : ''}><i></i></label>`;
  }).join('')}${namesHtml}</div></div>`;
  if (focus) document.querySelector(`#bases ${focus}`)?.focus({ preventScroll: true });
  CTX.act.basesDrawn?.(); // the map style chooser of the wide layout shows the same switches
}

function renderCompass() {
  const m = CTX.view.map;
  const b = document.querySelector('[data-tool="north"]');
  if (!b) return;
  b.querySelector('svg').style.transform = `rotate(${-m.getBearing()}deg)`;
  b.classList.toggle('on', Math.abs(m.getBearing()) > 0.5 || m.getPitch() > 1);
}

function renderTools() {
  const st = CTX.S.get();
  const two = twoMode(st); // a second variable: the button switches between the two ways to show it
  document.querySelectorAll('[data-tool="3d"]').forEach((b) => {
    b.classList.toggle('on', standsUp(st));
    b.title = !two ? '3D hexagons' : two === 'height' ? 'Back to two maps' : 'Height: the second variable as how tall the hexagons stand';
    b.setAttribute('aria-label', b.title);
  });
  document.querySelectorAll('[data-tool="compare"]').forEach((b) => b.classList.toggle('on', !!st.compare));
  document.querySelectorAll('[data-tool="measure"]').forEach((b) => { b.classList.toggle('on', !!st.measuring); b.setAttribute('aria-pressed', String(!!st.measuring)); });
  renderCompass();
}

export function renderTimeline() {
  const st = CTX.S.get();
  const lens = lensOf(st);
  const el = document.getElementById('timeline');
  if (!CTX.cfg.features.timeline || lens.none || lens.years.length < 2) { el.hidden = true; stopPlay(); return; }
  el.hidden = false;
  el.innerHTML = `<button class="play" aria-label="${playTimer ? 'Pause' : 'Play through the years'}">${playTimer ? I.pause : I.play}</button>
    <div class="years">${lens.years.map((y) => {
    let cls = y === lens.year ? 'on' : '';
    if (lens.mode === 'change') { if (y === lens.from) cls = 'from'; else if (y > lens.from && y < lens.year) cls = 'span'; }
    return `<button data-year="${y}" class="${cls}" ${lens.mode === 'change' && y < lens.year ? 'title="Set as the start"' : ''}>${yearLabel(lens.series, y, true)}</button>`;
  }).join('')}</div>`;
  el.querySelector('.years .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export const isPlaying = () => !!playTimer;
export function togglePlay() {
  if (playTimer) { stopPlay(); return; }
  const step = () => {
    const lens = lensOf(CTX.S.get());
    const ys = lens.years;
    const i = ys.indexOf(lens.year);
    if (i >= ys.length - 1) { stopPlay(); return; }
    CTX.S.set({ year: ys[i + 1] });
    if (ys[i + 2] != null) CTX.act.prefetchYear(ys[i + 2]);
  };
  const lens = lensOf(CTX.S.get());
  if (lens.year === lens.years[lens.years.length - 1]) CTX.S.set({ year: lens.mode === 'change' ? lens.years[1] : lens.years[0] });
  playTimer = setInterval(step, 1300);
  renderTimeline();
}

function stopPlay() {
  if (playTimer) { clearInterval(playTimer); playTimer = null; renderTimeline(); }
}

function renderCompareBar() {
  const { S } = CTX;
  const st = S.get();
  const bar = document.getElementById('compareBar');
  if (!st.compare) { bar.hidden = true; return; }
  bar.hidden = false;
  const lens = lensOf(st);
  const years = lens.years || []; // none: boundaries only
  const kinds = [['year', 'Year', years.length >= 2], ['basemap', 'Map style', true]]; // another variable: "+ Second variable" (map/two.js)
  let opts = '';
  if (st.compare.kind === 'year') opts = years.map((y) => `<option value="${y}" ${String(y) === st.compare.value ? 'selected' : ''}>${yearLabel(lens.series, y)}</option>`).join('');
  else opts = visibleBasemaps().map((b) => `<option value="${b.id}" ${b.id === st.compare.value ? 'selected' : ''}>${esc(b.label)}</option>`).join('');
  bar.innerHTML = `<span>Right side</span>
    <select id="cmpKind" aria-label="Compare by">${kinds.filter((k) => k[2]).map(([k, l]) => `<option value="${k}" ${k === st.compare.kind ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <select id="cmpValue" aria-label="What the right side shows">${opts}</select><button class="x" title="Close compare" aria-label="Close compare">✕</button>`;
  bar.style.setProperty('--cw', `${bar.offsetWidth}px`); // it stays on the map wherever the line stands (css/two.css)
}
