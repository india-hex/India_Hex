// Draws a bulk CellSet (data/hexstore.js: more than BULK cells, up to the whole country at H8, 4.4 million) as flat
// hexagons, in the map's own WebGL context. The smaller sets stay with deck.gl (map/view.js); this exists because one
// object and one id per cell, which deck's hexagon layer needs, is too slow and too large for millions of them.
//
// What keeps it fast:
//   - the GPU holds one point and one colour per cell; the six corners are shared by a whole chunk (c.shape)
//   - only the chunks on screen are drawn
//   - zoomed out until several hexagons share a screen pixel, groups of 7 (or 49) cells are drawn as one hexagon of
//     their own size and place, in the group's mean colour (a category: its first coloured cell). No value is
//     recomputed: hover, export and the legend always read the cells themselves, and zooming in shows each one.
import { ORIGIN, foldRuns } from '../data/hexstore.js';

// Cell spacing, in screen pixels, below which groups of 7 and of 49 are drawn
const GROUP_7 = 0.45;
const GROUP_49 = 0.17;
const CLOSE = 6; // from this spacing up, chunks across a fold of H3's grid are drawn with finer shapes
const LINE_M = { 6: 188, 7: 70, 8: 26 }; // outline width in metres, as the deck.gl hexagons
const EARTH_M = 40075016.686;

const VS = `#version 300 es
uniform mat4 m; uniform vec2 v[6]; uniform vec4 one; // one: a single colour for every cell, instead of its own
layout(location = 0) in vec2 p; layout(location = 1) in vec4 c;
flat out vec4 col;
void main() {
  gl_Position = m * vec4(p + v[gl_VertexID], 0.0, 1.0);
  vec4 x = one.a > 0.0 ? one : c;
  col = vec4(x.rgb * x.a, x.a);
}`;
const FS = `#version 300 es
precision mediump float; flat in vec4 col; out vec4 o;
void main() { if (col.a == 0.0) discard; o = col; }`;

/** The groups of `up` levels of every part: where each starts in the set, and its centre. */
function groups(cs, up) {
  const bits = 3 * up;
  let n = 0;
  for (const { c, idx } of cs.parts) {
    let g = -1;
    for (let j = 0, k = idx ? idx.length : c.n; j < k; j++) { const x = c.codes[idx ? idx[j] : j] >> bits; if (x !== g) { g = x; n++; } }
  }
  const out = { n, from: new Uint32Array(n + 1), xy: new Float32Array(2 * n), first: [], count: [] };
  let o = 0;
  for (const { c, idx, at } of cs.parts) {
    out.first.push(o);
    let g = -1;
    for (let j = 0, k = idx ? idx.length : c.n; j < k; j++) {
      const i = idx ? idx[j] : j;
      const x = c.codes[i] >> bits;
      if (x === g) continue;
      g = x;
      out.from[o] = at + j;
      // the group's centre is its middle cell's: that cell comes first in the group, when the set holds it
      out.xy[2 * o] = c.xy[2 * i]; out.xy[2 * o + 1] = c.xy[2 * i + 1];
      o++;
    }
    out.count.push(o - out.first[out.first.length - 1]);
  }
  out.from[n] = cs.n;
  return out;
}

/** One colour per group: the mean of its cells' (weighted by opacity), or its first coloured cell's (categories). */
function groupColours(g, rgba, cat) {
  const out = new Uint8Array(4 * g.n);
  for (let j = 0; j < g.n; j++) {
    const a = g.from[j]; const b = g.from[j + 1];
    let r = 0; let gr = 0; let bl = 0; let w = 0;
    for (let i = a; i < b; i++) {
      const k = rgba[4 * i + 3];
      if (!k) continue;
      r += rgba[4 * i] * k; gr += rgba[4 * i + 1] * k; bl += rgba[4 * i + 2] * k; w += k;
      if (cat) { w *= b - a; r *= b - a; gr *= b - a; bl *= b - a; break; }
    }
    if (!w) continue;
    out[4 * j] = r / w; out[4 * j + 1] = gr / w; out[4 * j + 2] = bl / w; out[4 * j + 3] = Math.round(w / (b - a));
  }
  return out;
}

export class BulkHexLayer {
  constructor(id) {
    this.id = id;
    this.type = 'custom';
    this.renderingMode = '2d';
    this.cs = null;      // the set shown
    this.hover = -1;     // the cell under the pointer (index in the set)
    this.drawn = null;   // {cells, level} of the last frame (tests read it)
  }

  onAdd(map, gl) {
    this.map = map;
    this.gl = gl;
    this._lost = () => { this.prog = null; this.up = null; }; // the browser dropped the GPU's copy: upload again
    map.getCanvas().addEventListener('webglcontextlost', this._lost);
    this._program();
  }

  onRemove(map, gl) {
    map.getCanvas().removeEventListener('webglcontextlost', this._lost);
    this._drop(gl);
    if (this.prog) gl.deleteProgram(this.prog);
    this.prog = null;
  }

  _program() {
    const gl = this.gl;
    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    this.prog = prog;
    this.u = Object.fromEntries(['m', 'v', 'one'].map((k) => [k, gl.getUniformLocation(prog, k)]));
  }

  _drop(gl) {
    for (const l of this.up || []) { gl.deleteBuffer(l.xy); gl.deleteBuffer(l.col); gl.deleteVertexArray(l.vao); }
    this.up = null;
  }

  /** cs: a bulk CellSet; rgba: Uint8Array(4 per cell); cat: its colours are categories; lines: draw outlines; line: their RGBA. */
  set({ cs, rgba, cat = false, lines = false, line = [0, 0, 0, 0] }) {
    if (cs !== this.cs) {
      this.cs = cs;
      this.hover = -1;
      this.levels = [null, groups(cs, 1), groups(cs, 2)];
      if (this.gl) this._drop(this.gl);
    }
    this.rgba = rgba;
    this.cat = cat;
    this.lines = lines;
    this.line = line;
    this.stale = [true, true, true]; // colours to upload, per level, when it is drawn
    this.map?.triggerRepaint();
  }

  setHover(i) {
    if (i === this.hover) return;
    this.hover = i;
    this.map?.triggerRepaint();
  }

  _upload(level) {
    const gl = this.gl;
    const { cs, levels } = this;
    if (!this.up) {
      this.up = [0, 1, 2].map((l) => {
        const xy = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, xy);
        if (l) gl.bufferData(gl.ARRAY_BUFFER, levels[l].xy, gl.STATIC_DRAW);
        else {
          gl.bufferData(gl.ARRAY_BUFFER, 8 * cs.n, gl.STATIC_DRAW);
          for (const { c, idx, at } of cs.parts) {
            let a = c.xy;
            if (idx) { a = new Float32Array(2 * idx.length); for (let j = 0; j < idx.length; j++) { a[2 * j] = c.xy[2 * idx[j]]; a[2 * j + 1] = c.xy[2 * idx[j] + 1]; } }
            gl.bufferSubData(gl.ARRAY_BUFFER, 8 * at, a);
          }
        }
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        for (const k of [0, 1]) { gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1); }
        gl.bindVertexArray(null);
        return { xy, col: gl.createBuffer(), vao };
      });
      this.stale = [true, true, true];
    }
    if (this.stale[level]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.up[level].col);
      gl.bufferData(gl.ARRAY_BUFFER, level ? groupColours(levels[level], this.rgba, this.cat) : this.rgba, gl.DYNAMIC_DRAW);
      this.stale[level] = false;
    }
  }

  render(gl, matrix) {
    const { cs } = this;
    if (!cs) return;
    if (!this.prog) this._program();
    const map = this.map;
    const world = 512 * 2 ** map.getZoom();
    const px = cs.parts[0].c.size * world * (window.devicePixelRatio || 1); // spacing of the cells on screen
    const level = px >= GROUP_7 ? 0 : px >= GROUP_49 ? 1 : 2;
    this._upload(level);
    const b = map.getBounds();
    const pad = 0.0002;
    const x0 = (b.getWest() + 180) / 360 - ORIGIN[0] - pad; const x1 = (b.getEast() + 180) / 360 - ORIGIN[0] + pad;
    const y = (la) => (1 - Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) / 2 - ORIGIN[1];
    const y0 = y(b.getNorth()) - pad; const y1 = y(b.getSouth()) + pad;
    const on = [];
    cs.parts.forEach(({ c }, j) => { if (c.box[0] <= x1 && c.box[2] >= x0 && c.box[1] <= y1 && c.box[3] >= y0) on.push(j); });

    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.u.m, false, moved(matrix, ORIGIN));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // colours carry their opacity already (premultiplied), as the map's
    gl.disable(gl.CULL_FACE);
    const { xy, col, vao } = this.up[level];
    gl.bindVertexArray(vao);
    const at = (first) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, xy); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 8 * first);
      gl.bindBuffer(gl.ARRAY_BUFFER, col); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 4 * first);
    };
    let cells = 0;
    const draw = (mode) => {
      for (const j of on) {
        const part = cs.parts[j];
        const { c, at: first, n } = part;
        const g = this.levels[level];
        if (c.fold && px >= CLOSE) {
          for (const r of part.runs || (part.runs = foldRuns(part))) {
            at(r.at);
            gl.uniform2fv(this.u.v, r.shape);
            gl.drawArraysInstanced(mode, 0, 6, r.n);
          }
          cells += n;
          continue;
        }
        at(g ? g.first[j] : first);
        gl.uniform2fv(this.u.v, c.shape[level]);
        gl.drawArraysInstanced(mode, 0, 6, g ? g.count[j] : n);
        cells += g ? g.count[j] : n;
      }
    };
    gl.uniform4f(this.u.one, 0, 0, 0, 0);
    draw(gl.TRIANGLE_FAN);
    this.drawn = { cells, level };

    // outlines: a share of a pixel wide zoomed out, so they fade in as their width (in metres) reaches one pixel
    const wide = ((LINE_M[cs.res] || 38) / (EARTH_M * Math.cos((map.getCenter().lat * Math.PI) / 180))) * world;
    if (this.lines && level === 0 && wide > 0.12) {
      const [r, g, bl, a] = this.line;
      gl.uniform4f(this.u.one, r / 255, g / 255, bl / 255, (a / 255) * Math.min(1, wide));
      draw(gl.LINE_LOOP);
    }
    if (this.hover >= 0 && this.hover < cs.n) {
      const part = cs.parts.find((q) => this.hover < q.at + q.n);
      gl.bindVertexArray(this.up[0].vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.up[0].xy); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 8 * this.hover);
      gl.disableVertexAttribArray(1); // one colour: the cell's own is not read
      gl.uniform2fv(this.u.v, part.c.shape[0]);
      gl.uniform4f(this.u.one, 1, 214 / 255, 140 / 255, 150 / 255);
      gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 6, 1);
      gl.enableVertexAttribArray(1);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
}

/** The map's matrix, for points measured from `o`: worked out in double precision, then rounded once. */
function moved(m, [x, y]) {
  const out = Float32Array.from(m);
  for (let i = 0; i < 4; i++) out[12 + i] = m[i] * x + m[4 + i] * y + m[12 + i];
  return out;
}
