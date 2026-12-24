/* global h3 */
// Draws a CellSet (data/hexstore.js: from one seat's cells to the whole country at H8, 4.4 million) as flat hexagons, in
// the map's own WebGL context. Only hexagons standing up in 3D are drawn by deck.gl (map/view.js), which needs one
// object and one id per cell: too slow and too large for millions of them.
//
// What keeps it fast:
//   - the GPU holds one point, one colour and the number of its shape per cell; the six corners are shared (a bulk set:
//     by a whole chunk; a smaller one: by 7 or 49 neighbours, so that they fit exactly when looked at closely) and read
//     from a small texture, so chunks that follow one another are one drawing call
//   - only the chunks on screen are drawn
//   - triangles and lines come in the forms every graphics driver draws directly (strips: on Windows, fans and loops
//     are taken apart by the browser at every call)
//   - a bulk set zoomed out until several hexagons share a screen pixel: groups of 7 (or 49) cells are drawn as one hexagon of
//     their own size and place, in the group's mean colour (a category: its first coloured cell). No value is
//     recomputed: hover, export and the legend always read the cells themselves, and zooming in shows each one.
import '../whole.js';
import * as HX from '../data/hexstore.js'; // as a whole: see view.js

const { ORIGIN, NEAR, foldRuns } = HX;

// Cell spacing, in screen pixels, below which groups of 7 and of 49 are drawn
const GROUP_7 = 0.45;
const GROUP_49 = 0.17;
const CLOSE = 6; // from this spacing up, chunks across a fold of H3's grid are drawn with finer shapes
const LINE_M = { 6: 188, 7: 70, 8: 26 }; // outline width in metres (~5% of the cell edge): crisp up close, fades out when zoomed out
const LINE_PX = 1.75;                    // and at most this many pixels (the outlines of a set that is not bulk)
const HATCH_M = { 6: 150, 7: 56, 8: 21 }; // hatching of no-data cells: the same, for its lines
const HATCH_PX = 1.3;
const HATCH_RGBA = [58, 56, 52, 190];
const HOVER_RGBA = [255, 214, 140, 150];
const EARTH_M = 40075016.686;
const ROW = 64; // shapes per row of the corners' texture

const VS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform mat4 m; uniform vec2 eye;   // positions are measured from eye, the middle of the view: exact however close it is
uniform vec2 v[6]; uniform vec4 one; // one: a single colour for every cell, instead of its own
uniform sampler2D shapes; uniform int own; // own: the corners are v, not those of the cell's shape
uniform int draw; // 0 the hexagon, 1 its outline one pixel wide, 2 its outline as a band, 3 hatching
uniform vec3 band; // width of a band or of hatching: metres (as a share of the equator), most pixels, pixels round the equator
uniform float grow; // the hexagon itself: 0 as it is, -1 drawn in to the band's inner edge, 1 out to its outer edge
layout(location = 0) in vec2 p; layout(location = 1) in vec4 c; layout(location = 2) in uint part;
flat out vec4 col;
const int STRIP[6] = int[6](0, 1, 5, 2, 4, 3);
vec2 corner(int k) { return own == 1 ? v[k] : texelFetch(shapes, ivec2(int(part % %ROW%u) * 6 + k, int(part / %ROW%u)), 0).xy; }
void main() {
  float side = 0.0; // half the width of a band here
  if (band.x > 0.0) side = min(band.x * cosh(3.14159265 * (1.0 - 2.0 * (p.y + %OY%))), band.y / band.z) * 0.5;
  vec2 d;
  if (draw == 3) { // five parallel lines from one edge to the one across
    int i = gl_VertexID % 6; float t = float(gl_VertexID / 6) * 0.25;
    vec2 a = mix(corner(1), corner(2), t); vec2 b = mix(corner(5), corner(4), t);
    vec2 way = normalize(b - a);
    d = (i == 0 || i == 1 || i == 3 ? a : b) + vec2(-way.y, way.x) * (i == 0 || i == 2 || i == 4 ? side : -side);
  } else {
    d = corner(draw == 0 ? STRIP[gl_VertexID] : draw == 1 ? gl_VertexID % 6 : (gl_VertexID / 2) % 6);
    // corners move out or in by the band's half width, measured from the middle of an edge
    if (side > 0.0) d *= 1.0 + (draw == 2 ? float(gl_VertexID % 2) * 2.0 - 1.0 : grow) * side / (length(d) * 0.8660254);
  }
  gl_Position = m * vec4((p - eye) + d, 0.0, 1.0);
  vec4 x = one.a > 0.0 ? one : c;
  col = vec4(x.rgb * x.a, x.a);
}`.replaceAll('%ROW%', ROW).replace('%OY%', ORIGIN[1].toFixed(9));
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
    this._lost = () => { this.prog = null; this.up = null; this.upHatch = null; }; // the browser dropped the GPU's copy: upload again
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
    this.u = Object.fromEntries(['m', 'eye', 'v', 'one', 'shapes', 'own', 'draw', 'band', 'grow'].map((k) => [k, gl.getUniformLocation(prog, k)]));
  }

  _drop(gl) {
    for (const l of this.up || []) if (l) { gl.deleteBuffer(l.xy); gl.deleteBuffer(l.col); gl.deleteBuffer(l.part); gl.deleteTexture(l.shapes); gl.deleteVertexArray(l.vao); }
    this.up = null;
    this._dropHatch(gl);
  }

  _dropHatch(gl) {
    const h = this.upHatch;
    if (h) { gl.deleteBuffer(h.xy); gl.deleteBuffer(h.part); gl.deleteVertexArray(h.vao); }
    this.upHatch = null;
  }

  /**
   * cs: a CellSet; rgba: Uint8Array(4 per cell); cat: its colours are categories; lines: draw outlines; line: their RGBA;
   * hatch: the cells (indices) to hatch, or null.
   */
  set({ cs, rgba, cat = false, lines = false, line = [0, 0, 0, 0], hatch = null }) {
    if (cs !== this.cs) {
      this.cs = cs;
      this.hover = -1;
      this.levels = [null, null, null]; // the groups of 7 and of 49: worked out when first drawn
      if (this.gl) this._drop(this.gl);
    }
    this.rgba = rgba;
    this.cat = cat;
    this.lines = lines;
    this.line = line;
    this.hatch = hatch && hatch.length ? hatch : null;
    if (this.gl) this._dropHatch(this.gl);
    this.stale = [true, true, true]; // colours to upload, per level, when it is drawn
    this.map?.triggerRepaint();
  }

  setHover(i) {
    if (i === this.hover) return;
    this.hover = i;
    this.map?.triggerRepaint();
  }

  /** Is the point x, y of the screen on cell i's outline (of a set whose outlines have a width of their own)? */
  onOutline(i, x, y) {
    if (!this.lines || this.cs.bulk) return false;
    const { map } = this;
    const b = h3.cellToBoundary(this.cs.id(i));
    const p = b.map(([lat, lng]) => map.project([lng, lat]));
    const metre = (512 * 2 ** map.getZoom()) / (EARTH_M * Math.cos((b[0][0] * Math.PI) / 180)); // in pixels
    const half = Math.min((LINE_M[this.cs.res] || 38) * metre, LINE_PX) / 2;
    return p.some((a, k) => {
      const c = p[(k + 1) % p.length];
      const dx = c.x - a.x; const dy = c.y - a.y;
      const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - a.x - t * dx, y - a.y - t * dy) <= half;
    });
  }

  /** Bring what a level needs to the GPU: its cells' places once per set, their colours when they changed. */
  _upload(level) {
    const gl = this.gl;
    const { cs } = this;
    if (level && !this.levels[level]) this.levels[level] = groups(cs, level);
    const g = this.levels[level];
    if (!this.up) this.up = [null, null, null];
    if (!this.up[level]) {
      const n = level ? g.n : cs.n;
      const xy = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, xy);
      if (level) gl.bufferData(gl.ARRAY_BUFFER, g.xy, gl.STATIC_DRAW);
      else {
        gl.bufferData(gl.ARRAY_BUFFER, 8 * n, gl.STATIC_DRAW);
        for (const q of cs.parts) {
          const { idx } = q;
          let { xy: a } = cs.placed(q);
          if (idx) { const b = new Float32Array(2 * idx.length); for (let j = 0; j < idx.length; j++) { b[2 * j] = a[2 * idx[j]]; b[2 * j + 1] = a[2 * idx[j] + 1]; } a = b; }
          gl.bufferSubData(gl.ARRAY_BUFFER, 8 * q.at, a);
        }
      }
      // the shapes, and the number of each cell's: a bulk set has one per chunk, a smaller one several
      const own = cs.parts.map((q) => (g || cs.bulk ? { of: null, shapes: q.c.shape[level] } : cs.placed(q)));
      const count = own.reduce((t, w) => t + w.shapes.length / 12, 0);
      const wide = count > 65535;
      const nums = wide ? new Uint32Array(n) : new Uint16Array(n);
      const rows = Math.ceil(count / ROW);
      const corners = new Float32Array(rows * ROW * 12);
      let o = 0;
      cs.parts.forEach(({ idx, at, n: m }, j) => {
        const { of, shapes: v } = own[j];
        if (g) nums.fill(o, g.first[j], g.first[j] + g.count[j]);
        else if (!of) nums.fill(o, at, at + m);
        else for (let i = 0; i < m; i++) nums[at + i] = o + of[idx ? idx[i] : i];
        corners.set(v, 12 * o);
        o += v.length / 12;
      });
      const part = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, part);
      gl.bufferData(gl.ARRAY_BUFFER, nums, gl.STATIC_DRAW);
      const shapes = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shapes);
      // the map leaves these as its last image needed them; for plain numbers they must be off
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, 6 * ROW, rows, 0, gl.RG, gl.FLOAT, corners);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      for (const k of [0, 1, 2]) { gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1); }
      gl.bindVertexArray(null);
      this.up[level] = { xy, part, shapes, col: gl.createBuffer(), vao, nums, type: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
      this.stale[level] = true;
    }
    if (this.stale[level]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.up[level].col);
      gl.bufferData(gl.ARRAY_BUFFER, level ? groupColours(g, this.rgba, this.cat) : this.rgba, gl.DYNAMIC_DRAW);
      this.stale[level] = false;
    }
  }

  /** A cell's centre and corners. */
  _cell(i) {
    const { cs } = this;
    const q = cs.parts.find((x) => i < x.at + x.n);
    const k = q.idx ? q.idx[i - q.at] : i - q.at;
    const { xy, of, shapes } = cs.placed(q);
    return { x: xy[2 * k], y: xy[2 * k + 1], shape: of ? shapes.subarray(12 * of[k], 12 * of[k] + 12) : shapes };
  }

  /** The hatched cells' places and shape numbers, in buffers of their own. */
  _uploadHatch() {
    if (this.upHatch) return this.upHatch;
    const gl = this.gl;
    const { nums, type } = this.up[0];
    const n = this.hatch.length;
    const pts = new Float32Array(2 * n);
    const sh = new nums.constructor(n);
    this.hatch.forEach((i, j) => { const w = this._cell(i); pts[2 * j] = w.x; pts[2 * j + 1] = w.y; sh[j] = nums[i]; });
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffer = (k, data) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(k); gl.vertexAttribDivisor(k, 1);
      return b;
    };
    const xy = buffer(0, pts);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const part = buffer(2, sh);
    gl.vertexAttribIPointer(2, 1, type, 0, 0);
    return (this.upHatch = { xy, part, vao, n });
  }

  render(gl, matrix) {
    const { cs } = this;
    if (!cs) return;
    if (!this.prog) this._program();
    const map = this.map;
    const world = 512 * 2 ** map.getZoom();
    const px = cs.parts[0].c.size * world * (window.devicePixelRatio || 1); // spacing of the cells on screen
    const level = !cs.bulk || px >= GROUP_7 ? 0 : px >= GROUP_49 ? 1 : 2;
    this._upload(level);
    const b = map.getBounds();
    const pad = 0.0002;
    const x0 = (b.getWest() + 180) / 360 - ORIGIN[0] - pad; const x1 = (b.getEast() + 180) / 360 - ORIGIN[0] + pad;
    const y = (la) => (1 - Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) / 2 - ORIGIN[1];
    const y0 = y(b.getNorth()) - pad; const y1 = y(b.getSouth()) + pad;
    const on = [];
    cs.parts.forEach((q, j) => { const c = cs.placed(q); if (c.box[0] <= x1 && c.box[2] >= x0 && c.box[1] <= y1 && c.box[3] >= y0) on.push(j); });

    gl.useProgram(this.prog);
    const mid = map.getCenter();
    const eye = Float32Array.of((mid.lng + 180) / 360 - ORIGIN[0], y(mid.lat));
    gl.uniformMatrix4fv(this.u.m, false, moved(matrix, [ORIGIN[0] + eye[0], ORIGIN[1] + eye[1]]));
    gl.uniform2fv(this.u.eye, eye);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // colours carry their opacity already (premultiplied), as the map's
    gl.disable(gl.CULL_FACE);
    const { xy, col, part: nums, type, shapes, vao } = this.up[level];
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shapes);
    gl.uniform1i(this.u.shapes, 0);
    gl.uniform1i(this.u.own, 0);
    const at = (first) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, xy); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 8 * first);
      gl.bindBuffer(gl.ARRAY_BUFFER, col); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 4 * first);
      gl.bindBuffer(gl.ARRAY_BUFFER, nums); gl.vertexAttribIPointer(2, 1, type, 0, (type === gl.UNSIGNED_INT ? 4 : 2) * first);
    };
    // what to draw, in the set's order: runs of chunks that follow one another, and (up close) chunks across a fold
    const g = this.levels[level];
    const runs = [];
    let cells = 0;
    for (const j of on) {
      const part = cs.parts[j];
      const from = g ? g.first[j] : part.at;
      const n = g ? g.count[j] : part.n;
      cells += n;
      const last = runs[runs.length - 1];
      if (cs.bulk && part.c.fold && px >= CLOSE) runs.push({ fold: part.runs || (part.runs = foldRuns(part)) });
      else if (last && !last.fold && last.from + last.n === from) last.n += n;
      else runs.push({ from, n });
    }
    const draw = (mode, count) => {
      for (const r of runs) {
        if (r.fold) {
          gl.uniform1i(this.u.own, 1);
          for (const f of r.fold) { at(f.at); gl.uniform2fv(this.u.v, f.shape); gl.drawArraysInstanced(mode, 0, count, f.n); }
          gl.uniform1i(this.u.own, 0);
          continue;
        }
        at(r.from);
        gl.drawArraysInstanced(mode, 0, count, r.n);
      }
    };
    const one = ([r, g1, b1, a], k = 1) => gl.uniform4f(this.u.one, r / 255, g1 / 255, b1 / 255, (a / 255) * k);
    const band = (m, most) => gl.uniform3f(this.u.band, m / EARTH_M, most, world);
    const bands = this.lines && !cs.bulk; // outlines with a width of their own; a bulk set's are one pixel wide
    if (bands) band(LINE_M[cs.res] || 38, LINE_PX); else band(0, 0);
    one([0, 0, 0, 0]);
    gl.uniform1i(this.u.draw, 0);
    // from NEAR cells the hexagons stop where their outlines begin, so the ground shows through between two colours
    gl.uniform1f(this.u.grow, bands && cs.n >= NEAR ? -1 : 0);
    draw(gl.TRIANGLE_STRIP, 6);
    this.drawn = { cells, level };

    if (bands) {
      one(this.line);
      gl.uniform1i(this.u.draw, 2);
      draw(gl.TRIANGLE_STRIP, 14);
    } else if (this.lines && level === 0) {
      // a share of a pixel wide zoomed out, so they fade in as their width (in metres) reaches one pixel
      const wide = ((LINE_M[cs.res] || 38) / (EARTH_M * Math.cos((mid.lat * Math.PI) / 180))) * world;
      if (wide > 0.12) {
        one(this.line, Math.min(1, wide));
        gl.uniform1i(this.u.draw, 1);
        draw(gl.LINE_STRIP, 7);
      }
    }
    if (this.hover >= 0 && this.hover < cs.n) {
      const w = this._cell(this.hover);
      for (const k of [0, 1, 2]) gl.disableVertexAttribArray(k); // one cell in one colour: its place is given here
      gl.vertexAttrib2f(0, w.x, w.y);
      gl.vertexAttribI4ui(2, 0, 0, 0, 0);
      gl.uniform1i(this.u.own, 1);
      gl.uniform2fv(this.u.v, w.shape);
      gl.uniform1i(this.u.draw, 0);
      gl.uniform1f(this.u.grow, bands ? 1 : 0);
      one(HOVER_RGBA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 6);
      gl.uniform1i(this.u.own, 0);
      for (const k of [0, 1, 2]) gl.enableVertexAttribArray(k);
    }
    if (this.hatch && level === 0) {
      const h = this._uploadHatch();
      gl.bindVertexArray(h.vao);
      band(HATCH_M[cs.res] || 30, HATCH_PX);
      one(HATCH_RGBA);
      gl.uniform1i(this.u.draw, 3);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, h.n);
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
