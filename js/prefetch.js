// Fetching ahead, so that the next change on the map finds its numbers already here:
//   - resting on (or pressing) a button or list row that would change the variable or the year: that variable and year
//   - a moment after the map is still: what the bar's neighbouring buttons would show (the year or election before and
//     after, the other views)
//   - resting on the 3D button: the drawing library for it
// Only the stored numbers are fetched (hexstore.js warmValues), for the hexagons on the map; nothing is drawn, decoded
// or kept beyond the usual limits. Nothing is fetched ahead for a very large set, while the map still loads what was
// asked for, by a finger (a touch may be the start of a scroll), or on a data-saving browser or a slow connection.
import { lensOf, resAvailable } from './lens.js';
import { rawUnitValues } from './data/units.js';
import * as HX from './data/hexstore.js';
import * as NX from './data/nation.js';

const MOST = 1.6e6;    // bytes of one variable and year, for the hexagons on the map
const REST = 70;       // ms on a button before its numbers are fetched
const STILL = 1500;    // ms without a change before the neighbours' are
const BUTTONS = '[data-pb], [data-pv], [data-year], [data-k="var"][data-v], [data-tool="3d"]';

let CTX = null;
let warmed = new Set(); // what this set of hexagons has been given ahead
let of = null;

const net = () => navigator.connection || {};
const TOUCH = !!window.matchMedia?.('(pointer: coarse)').matches;
/** Data to be saved: asked for, a slow connection, or a phone that does not tell what connection it has. */
const frugal = () => !!net().saveData || (net().effectiveType ? /[23]g/.test(net().effectiveType) : TOUCH);

/** What a button would change on the map, or null. */
function change(b) {
  const d = b.dataset;
  if (b.disabled) return null;
  if (d.pb) return CTX.poc?.bar?.peek?.(b) || null;
  if (d.pv) return { var: d.pv, mode: 'value', density: false, ...(d.y ? { year: +d.y } : {}) };
  if (d.year) return { year: +d.year };
  if (d.tool) { CTX.view.warm3D(); return null; }
  if (d.k === 'var') return { var: d.v, mode: 'value', density: false };
  return null;
}

async function ahead(patch) {
  const st = { ...CTX.S.get(), ...patch };
  const lens = lensOf(st);
  if (lens.none) return;
  const { cs } = CTX;
  if (of !== cs) { of = cs; warmed = new Set(); }
  const key = `${lens.id}|${lens.year}|${lens.mode === 'change' ? lens.from : ''}|${st.level}`;
  if (warmed.has(key)) return;
  warmed.add(key);
  const s = lens.series;
  const years = lens.mode === 'change' ? [lens.year, lens.from] : [lens.year];
  if (!s.nation && (!s.unit_levels || s.unit_levels.includes(st.level))) rawUnitValues(lens.id, st.level, lens.year).catch(() => {});
  if (!cs || !cs.n || s.unit_levels || !resAvailable(lens, cs.res)) return;
  const width = s.nation ? 1 : s.q?.[String(cs.res)]?.dtype === 'u8' ? 1 : 2;
  if (cs.n * width > MOST) return;
  for (const y of years) await (s.nation ? NX.warmNation(cs, s, y) : HX.warmValues(cs, s, y)).catch(() => {});
}

/** The bar's buttons on both sides of the ones in use, then the other views. */
function neighbours() {
  const bar = document.getElementById('pocBar');
  if (!bar) return [];
  const steps = [...bar.querySelectorAll('[data-pb="etick"], [data-pb="year"]')];
  const on = steps.findIndex((b) => b.classList.contains('on'));
  return [steps[on - 1], steps[on + 1], ...bar.querySelectorAll('[data-pb="view"]:not(.on), [data-pb="yprev"], [data-pb="ynext"]')].filter((b) => b && !b.disabled).slice(0, 5);
}

let still;
let round = 0;
function later() {
  clearTimeout(still);
  const t = ++round;
  const go = async () => {
    if (document.hidden || frugal() || CTX.view.map.isMoving()) return;
    if (CTX.busy) { still = setTimeout(go, STILL); return; } // what was asked for comes first
    for (const p of neighbours().map(change)) {
      if (t !== round || CTX.busy) return;
      if (p) await ahead(p).catch(() => {});
    }
  };
  still = setTimeout(go, STILL);
}

export function initPrefetch(ctx) {
  CTX = ctx;
  let on = null;
  let rest;
  const over = (e) => {
    if (e.pointerType === 'touch') return;
    const b = e.target.closest?.(BUTTONS) || null;
    if (b === on) return;
    on = b;
    clearTimeout(rest);
    if (!b || frugal()) return;
    rest = setTimeout(() => { const p = !CTX.busy && b.isConnected && change(b); if (p) ahead(p).catch(() => {}); }, e.type === 'pointerdown' ? 0 : REST);
  };
  document.addEventListener('pointerover', over, { passive: true });
  document.addEventListener('pointerdown', over, { passive: true, capture: true });
  ctx.S.on(['var', 'year', 'mode', 'from', 'level', 'res', 'sel', 'scope'], later);
  ctx.view.map.on('moveend', later);
  later();
}
