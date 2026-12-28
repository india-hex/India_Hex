// Exports: PNG of the map (with title, legend and credits), CSV of lists/tables, GeoJSON of hexes.
import { legendNum, legendTicks } from '../scales.js';

function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');

export function csv(name, header, rows) {
  const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const text = [header, ...rows].map((r) => r.map(q).join(',')).join('\n');
  download(`${slug(name)}.csv`, new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }));
}

export function geojson(name, fc) {
  download(`${slug(name)}.geojson`, new Blob([JSON.stringify(fc)], { type: 'application/geo+json' }));
}

/**
 * Map canvas(es) + editorial frame: title, subtitle, legend, credits.
 * second (a second variable, map/two.js): {place, names: [first, second], legend: the second one's, words: what taller means}. Two maps
 * lie in the picture as on the screen, each with its name above it and its colours below it.
 */
export async function png(ctx, { title, subtitle, second = null }) {
  const main = ctx.view.map;
  const other = second && !second.words ? ctx.view.twin?.map : null;
  await Promise.all([main, other].filter(Boolean).map((x) => new Promise((r) => { x.once('render', r); x.triggerRepaint(); })));
  const c1 = main.getCanvas();
  const W = c1.width; const H = c1.height;
  const dpr = W / c1.clientWidth;
  const pad = 28 * dpr;
  const head = 86 * dpr;
  const gap = 12 * dpr;
  const small = `${10.5 * dpr}px Inter, sans-serif`;
  const lh = 15 * dpr;
  // everything is measured first, so the image is tall enough: the legends (category rows wrap at the map's width),
  // then the credits wrapped to the picture's width, then the link
  const m = document.createElement('canvas').getContext('2d');
  const maps = [{ canvas: c1, name: other ? second.names[0] : '', lg: ctx.rt.legend, words: second?.words || '' }];
  if (other) maps.push({ canvas: other.getCanvas(), name: second.names[1], lg: second.legend, words: '' });
  const beside = other && other.getContainer().offsetLeft > main.getContainer().offsetLeft;
  const cap = other ? 26 * dpr : 0;
  let y = head;
  maps.forEach((b, k) => {
    b.size = legendSize(m, b.lg, W, dpr, !!other);
    b.x = pad + (beside ? k * (W + gap) : 0);
    b.y = beside ? head : y;
    b.end = b.y + cap + H + 20 * dpr + b.size.h + (b.words ? 18 * dpr : 0);
    y = b.end + gap;
  });
  const wide = beside ? 2 * W + gap : W;
  m.font = small;
  const lines = [];
  for (const w of `${ctx.cfg.site.title} · ${ctx.cfg.site.data_credit || ''} · basemap © its providers`.split(' ')) {
    const t = lines.length ? `${lines[lines.length - 1]} ${w}` : w;
    if (lines.length && m.measureText(t).width <= wide) lines[lines.length - 1] = t;
    else lines.push(w);
  }
  lines.push(location.href.length < 140 ? location.href : location.origin + location.pathname);
  const foot = Math.max(...maps.map((b) => b.end)); // the credits' first row
  const out = document.createElement('canvas');
  out.width = wide + 2 * pad;
  out.height = foot + lines.length * lh + 14 * dpr;
  const g = out.getContext('2d');
  const dark = document.documentElement.dataset.theme === 'dark';
  const ink = dark ? '#ece9e2' : '#1b1a17';
  const ink3 = dark ? '#8b867b' : '#857f73';
  g.fillStyle = dark ? '#131417' : '#f5f3ee';
  g.fillRect(0, 0, out.width, out.height);
  for (const b of maps) {
    g.drawImage(b.canvas, b.x, b.y + cap);
    drawLegend(g, b.lg, b.size, b.x, b.y + cap + H + 20 * dpr, W, dpr, ink3);
    g.fillStyle = ink;
    g.font = `600 ${14 * dpr}px Inter, sans-serif`;
    if (b.name) g.fillText(b.name, b.x, b.y + 16 * dpr, W);
    g.font = `${12 * dpr}px Inter, sans-serif`;
    if (b.words) g.fillText(b.words, b.x, b.end - 6 * dpr, W);
  }
  if (ctx.cview && ctx.S.get().compare) {
    const c2 = ctx.cview.map.getCanvas();
    const x = Math.round(W * ctx.S.get().comparePos);
    g.drawImage(c2, x, 0, W - x, H, pad + x, head, W - x, H);
    g.fillStyle = '#fff';
    g.fillRect(pad + x - dpr, head, 2 * dpr, H);
  }
  g.fillStyle = ink;
  g.font = `${36 * dpr}px "Instrument Serif", Georgia, serif`;
  let text = title;
  if (second) { // two names in one line: smaller letters, or the place alone (the names stand above the maps)
    const fit = (t) => Math.min(36, (36 * wide) / g.measureText(t).width);
    if (other && fit(title) < 20) text = second.place;
    g.font = `${fit(text) * dpr}px "Instrument Serif", Georgia, serif`;
  }
  g.fillText(text, pad, 48 * dpr);
  g.fillStyle = ink3;
  g.font = `${13 * dpr}px Inter, sans-serif`;
  g.fillText(subtitle, pad, 72 * dpr);
  g.font = small;
  lines.forEach((l, k) => g.fillText(l, pad, foot + 10 * dpr + k * lh));
  await new Promise((r) => out.toBlob((b) => { download(`${slug(title)}.png`, b); r(); }, 'image/png'));
}

const catFont = (dpr) => `${11 * dpr}px Inter, sans-serif`;
/** How much room a legend takes under a map of width W: {h, cats: [{i, x, row}]}; full: its colours take the whole width (a map half as wide). */
function legendSize(m, lg, W, dpr, full = false) {
  const cats = [];
  if (!lg?.sc || lg.lens.none) return { h: 0, cats };
  if (!lg.sc.cat) return { h: (full && lg.sc.na ? 58 : 38) * dpr, cats, full };
  m.font = catFont(dpr);
  let x = 0; let row = 0;
  for (const i of [...lg.sc.shown.filter((k) => !lg.sc.present || lg.sc.present.has(k)), ...(lg.sc.na ? ['na'] : [])]) {   // 'na': the no-data swatch, as on screen
    const w = 17 * dpr + m.measureText(i === 'na' ? lg.sc.na : lg.sc.labels[i]).width + 14 * dpr;
    if (x && x + w > W) { x = 0; row += 1; }
    cats.push({ i, x, row });
    x += w;
  }
  return { h: (row + 1) * 18 * dpr + 10 * dpr, cats };
}

function drawLegend(g, lg, { h, cats, full }, left, top, W, dpr, ink3) {
  if (!h) return;
  if (lg.sc.cat) { // categories: swatch + label, in rows
    g.font = catFont(dpr);
    for (const { i, x, row } of cats) {
      const y = top + row * 18 * dpr;
      if (i === 'na') naSwatch(g, left + x, y, 12 * dpr, 12 * dpr, dpr);
      else { g.fillStyle = lg.sc.colors[i]; g.fillRect(left + x, y, 12 * dpr, 12 * dpr); }
      g.fillStyle = ink3;
      g.fillText(i === 'na' ? lg.sc.na : lg.sc.labels[i], left + x + 17 * dpr, y + 10 * dpr);
    }
    return;
  }
  // ramp: the on-screen legend's ticks, ends at the ramp's edges
  const { sc, lens } = lg;
  const n = sc.colors.length;
  const lw = full ? W : Math.min(360 * dpr, W * 0.5);
  const sw = lw / n;
  const y = top;
  sc.colors.forEach((c, i) => { g.fillStyle = c; g.fillRect(left + i * sw, y, sw, 10 * dpr); });
  g.fillStyle = ink3;
  g.font = `${10.5 * dpr}px Inter, sans-serif`;
  const t = sc.one ? null : legendTicks(sc, lens);
  if (sc.one) g.fillText(`every value: ${legendNum(sc.lo, lens)}`, left, y + 24 * dpr);
  else if (t.length === n + 1) {
    t.forEach((l, i) => {
      if (!l) return;
      g.textAlign = i === 0 ? 'left' : i === n ? 'right' : 'center';
      g.fillText(l, left + i * sw, y + 24 * dpr);
    });
  } else { // breaks only, should a scale ever carry more colours than edges
    g.textAlign = 'center';
    sc.breaks.forEach((b, i) => g.fillText(legendNum(b, lens), left + (i + 1) * sw, y + 24 * dpr));
  }
  g.textAlign = 'left';
  if (sc.na) { // the no-data swatch, as on screen
    const x = full ? left : left + lw + 18 * dpr;
    const at = full ? y + 34 * dpr : y;
    naSwatch(g, x, at, 12 * dpr, 10 * dpr, dpr);
    g.fillStyle = ink3;
    g.fillText(sc.na, x + 17 * dpr, at + 9 * dpr);
  }
}

/** The no-data swatch as on screen: grey; in a team environment the hatched pale tone (css/app.css). */
function naSwatch(g, x, y, w, h, dpr) {
  if (!document.documentElement.dataset.env) { g.fillStyle = 'rgba(128, 128, 128, .75)'; g.fillRect(x, y, w, h); return; }
  g.save();
  g.fillStyle = 'rgba(236, 233, 226, .9)';
  g.fillRect(x, y, w, h);
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.strokeStyle = 'rgba(58, 56, 52, .8)';
  g.lineWidth = dpr;
  for (let d = -h; d < w; d += 4 * dpr) { g.moveTo(x + d, y + h); g.lineTo(x + d + h, y); }
  g.stroke();
  g.restore();
}
