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

/** Map canvas(es) + editorial frame: title, subtitle, legend, credits. */
export async function png(ctx, { title, subtitle }) {
  const main = ctx.view.map;
  await new Promise((r) => { main.once('render', r); main.triggerRepaint(); });
  const c1 = main.getCanvas();
  const W = c1.width; const H = c1.height;
  const dpr = W / c1.clientWidth;
  const pad = 28 * dpr;
  const head = 86 * dpr;
  const small = `${10.5 * dpr}px Inter, sans-serif`;
  const catFont = `${11 * dpr}px Inter, sans-serif`;
  const lh = 15 * dpr;
  // the footer is measured first, so the image is tall enough for it: the legend (category rows wrap at the map's
  // width), then the credits wrapped to the map's width, then the link
  const m = document.createElement('canvas').getContext('2d');
  const lg = ctx.rt.legend;
  const show = !!(lg && lg.sc && !lg.lens.none);
  const cats = [];   // {i, x, row}
  let legendH = 0;
  if (show && lg.sc.cat) {
    m.font = catFont;
    let x = 0; let row = 0;
    for (const i of [...lg.sc.shown.filter((k) => !lg.sc.present || lg.sc.present.has(k)), ...(lg.sc.na ? ['na'] : [])]) {   // 'na': the no-data swatch, as on screen
      const w = 17 * dpr + m.measureText(i === 'na' ? lg.sc.na : lg.sc.labels[i]).width + 14 * dpr;
      if (x && x + w > W) { x = 0; row += 1; }
      cats.push({ i, x, row });
      x += w;
    }
    legendH = (row + 1) * 18 * dpr + 10 * dpr;
  } else if (show) legendH = 38 * dpr;
  m.font = small;
  const lines = [];
  for (const w of `${ctx.cfg.site.title} · ${ctx.cfg.site.data_credit || ''} · basemap © its providers`.split(' ')) {
    const t = lines.length ? `${lines[lines.length - 1]} ${w}` : w;
    if (lines.length && m.measureText(t).width <= W) lines[lines.length - 1] = t;
    else lines.push(w);
  }
  lines.push(location.href.length < 140 ? location.href : location.origin + location.pathname);
  const top = head + H + 20 * dpr;   // the footer's first row
  const foot = 20 * dpr + legendH + lines.length * lh + 14 * dpr;
  const out = document.createElement('canvas');
  out.width = W + 2 * pad;
  out.height = H + head + foot;
  const g = out.getContext('2d');
  const dark = document.documentElement.dataset.theme === 'dark';
  g.fillStyle = dark ? '#131417' : '#f5f3ee';
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(c1, pad, head);
  if (ctx.cview && ctx.S.get().compare) {
    const c2 = ctx.cview.map.getCanvas();
    const x = Math.round(W * ctx.S.get().comparePos);
    g.drawImage(c2, x, 0, W - x, H, pad + x, head, W - x, H);
    g.fillStyle = '#fff';
    g.fillRect(pad + x - dpr, head, 2 * dpr, H);
  }
  const ink = dark ? '#ece9e2' : '#1b1a17';
  const ink3 = dark ? '#8b867b' : '#857f73';
  g.fillStyle = ink;
  g.font = `${36 * dpr}px "Instrument Serif", Georgia, serif`;
  g.fillText(title, pad, 48 * dpr);
  g.fillStyle = ink3;
  g.font = `${13 * dpr}px Inter, sans-serif`;
  g.fillText(subtitle, pad, 72 * dpr);
  if (show && lg.sc.cat) { // categories: swatch + label, in rows
    g.font = catFont;
    for (const { i, x, row } of cats) {
      const y = top + row * 18 * dpr;
      if (i === 'na') naSwatch(g, pad + x, y, 12 * dpr, 12 * dpr, dpr);
      else { g.fillStyle = lg.sc.colors[i]; g.fillRect(pad + x, y, 12 * dpr, 12 * dpr); }
      g.fillStyle = ink3;
      g.fillText(i === 'na' ? lg.sc.na : lg.sc.labels[i], pad + x + 17 * dpr, y + 10 * dpr);
    }
  } else if (show) { // ramp: the on-screen legend's ticks, ends at the ramp's edges
    const { sc, lens } = lg;
    const n = sc.colors.length;
    const lw = Math.min(360 * dpr, W * 0.5);
    const sw = lw / n;
    const y = top;
    sc.colors.forEach((c, i) => { g.fillStyle = c; g.fillRect(pad + i * sw, y, sw, 10 * dpr); });
    g.fillStyle = ink3;
    g.font = `${10.5 * dpr}px Inter, sans-serif`;
    const t = sc.one ? null : legendTicks(sc, lens);
    if (sc.one) g.fillText(`every value: ${legendNum(sc.lo, lens)}`, pad, y + 24 * dpr);
    else if (t.length === n + 1) {
      t.forEach((l, i) => {
        if (!l) return;
        g.textAlign = i === 0 ? 'left' : i === n ? 'right' : 'center';
        g.fillText(l, pad + i * sw, y + 24 * dpr);
      });
    } else { // breaks only, should a scale ever carry more colours than edges
      g.textAlign = 'center';
      sc.breaks.forEach((b, i) => g.fillText(legendNum(b, lens), pad + (i + 1) * sw, y + 24 * dpr));
    }
    g.textAlign = 'left';
    if (sc.na) { // the no-data swatch, as on screen
      const x = pad + lw + 18 * dpr;
      naSwatch(g, x, y, 12 * dpr, 10 * dpr, dpr);
      g.fillStyle = ink3;
      g.fillText(sc.na, x + 17 * dpr, y + 9 * dpr);
    }
  }
  g.fillStyle = ink3;
  g.font = small;
  lines.forEach((l, k) => g.fillText(l, pad, top + legendH + 10 * dpr + k * lh));
  await new Promise((r) => out.toBlob((b) => { download(`${slug(title)}.png`, b); r(); }, 'image/png'));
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
