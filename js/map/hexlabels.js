/* global h3 */
// Names on the hexagons (the Labels menu's "Hexagon names" switch): one symbol layer per map, whose text MapLibre draws
// and keeps from overlapping. Only the hexagons in view (and a little around) have a label, only from the zoom where a
// hexagon is wide enough, and only names of the resolution on the map; a pan inside that area changes nothing.
// The short name first; the full one ("H8-173-Jayanagar") from the zoom where it fits inside the hexagon.
import { loadNamesIn, nameAt, nameSets } from '../data/hexnames.js';

const SRC = 'hexnames';
const LAYER = 'hex-names';
const UNIT = 'hex-names-units'; // the seat (or state, district) names again, above the hexagons' own
const EMPTY = { type: 'FeatureCollection', features: [] };
const KM2 = { 6: 36.1, 7: 5.15, 8: 0.736 }; // a hexagon's average area
const MIN_PX = 46; // width of a hexagon on the screen from which names are drawn
const MOST = 6000; // hexagons looked at in one view (a tilted map can see very far)
const EM = 0.56; // width of a letter in text sizes: a little more than the average of these names

const width = (res) => 1074.6 * Math.sqrt(KM2[res]); // side to side, metres
const metresPerPx = (z, lat) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z);
/** The zoom at which hexagons of `res` are `px` wide. */
const zoomFor = (res, px, lat) => Math.log2((px * metresPerPx(0, lat)) / width(res));

export class HexLabels {
  constructor(ctx, views) {
    this.ctx = ctx;
    this.views = views; // () -> the maps on screen (main, and the one of a compare)
    this.cache = new Map(); // id -> feature
    this.box = null; // what the labels on the map cover: {res, cs, b}
    this.tok = 0;
    const m = ctx.view.map;
    m.on('moveend', () => this.update());
    let t = 0;
    m.on('move', () => { // a long pan: names for the new area before the hand lets go
      if (!this.on() || performance.now() - t < 300) return;
      t = performance.now();
      this.update();
    });
  }

  on() { return !!this.ctx.S.get().hexNames && !this.ctx.areas?.on(); }

  /** Why no name can be seen just now, in words for the switch ('' when they can). */
  hint() {
    const { cs, view } = this.ctx;
    if (!this.on()) return '';
    if (!cs?.n) return 'Shown once hexagons are on the map';
    return view.map.getZoom() < zoomFor(cs.res, MIN_PX, view.map.getCenter().lat) ? `Zoom in to see names on H${cs.res}` : '';
  }

  /** Bring the labels in line with the map: called after every change of the hexagons, the switch and the map's position. */
  async update() {
    const { ctx } = this;
    const { cs } = ctx;
    const m = ctx.view.map;
    const lat = m.getCenter().lat;
    const shown = this.on() && !!cs?.n && m.getZoom() >= zoomFor(cs.res, MIN_PX, lat);
    if (!shown) { this.tok++; if (this.box) { this.box = null; this.put([]); } return; }
    const g = m.getBounds();
    const v = [g.getWest(), g.getSouth(), g.getEast(), g.getNorth()];
    const at = this.box;
    // hexagons of a chosen place only, or all that are in view? (hexstore.js: the set's key names its filter)
    const part = cs.key?.split('|')[1];
    if (at && (at.cs === cs || (part === '' && at.part === '' && at.res === cs.res)) && v[0] >= at.b[0] && v[1] >= at.b[1] && v[2] <= at.b[2] && v[3] <= at.b[3]) return;
    const t = ++this.tok;
    const b = this.area(v, cs.res, lat);
    let ids = h3.polygonToCells([[b[1], b[0]], [b[1], b[2]], [b[3], b[2]], [b[3], b[0]]], cs.res);
    if (part !== '') ids = ids.filter((id) => cs.find(id) >= 0);
    try { await loadNamesIn(b, ids); } catch (e) { console.warn(e); return; } // the next move tries again
    if (t !== this.tok) return;
    this.box = { cs, res: cs.res, part, b };
    this.put(ids.map((id) => this.feature(id, cs.res, lat)).filter(Boolean), cs.res, lat);
  }

  /** The view with a margin, held to MOST hexagons around its middle. */
  area([w, s, e, n], res, lat) {
    const x = (w + e) / 2; const y = (s + n) / 2;
    let dx = (e - w) * 0.75; let dy = (n - s) * 0.75; // half of 1.5 times the view
    const many = (4 * dx * dy * 111.3 * 110.6 * Math.cos((lat * Math.PI) / 180)) / KM2[res] / MOST;
    if (many > 1) { dx /= Math.sqrt(many); dy /= Math.sqrt(many); }
    return [x - dx, y - dy, x + dx, y + dy];
  }

  feature(id, res, lat) {
    if (!this.cache.has(id)) {
      const nm = nameAt(id);
      if (this.cache.size > 30000) this.cache.clear();
      const [la, ln] = h3.cellToLatLng(id);
      this.cache.set(id, nm ? {
        type: 'Feature',
        properties: { n: nm.label, f: nm.full, z: Math.ceil(zoomFor(res, sizeAt(20) * EM * nm.full.length, lat)), r: nm.label.length },
        geometry: { type: 'Point', coordinates: [ln, la] },
      } : null);
    }
    return this.cache.get(id);
  }

  put(feats, res, lat) {
    for (const v of this.views()) this.draw(v, feats, res, lat);
    this.last = { feats, res, lat };
    this.ctx.act.namesHint?.();
  }

  /** A second map (compare) starts with what the main one shows. */
  mirror(view) { if (this.last) this.draw(view, this.last.feats, this.last.res, this.last.lat); }

  draw(view, feats, res, lat) {
    const m = view.map;
    if (!m.getSource(SRC)) {
      if (!feats.length) return;
      const credit = [...new Set(nameSets().map((s) => s.credit).filter(Boolean))].join('; '); // shown under the map's "i" while names are on it
      m.addSource(SRC, { type: 'geojson', data: EMPTY, attribution: credit && `${credit[0].toUpperCase()}${credit.slice(1)}` });
      // above the map's own place names (these win where both want the room), below booth numbers and the ruler
      const top = ['pin-label', 'ms-fill'].find((id) => m.getLayer(id));
      const step = (f) => ['step', ['zoom'], f(8), ...[9, 10, 11, 12, 13, 14, 15, 16, 17, 18].flatMap((z) => [z, f(z)])];
      m.addLayer({
        id: LAYER, type: 'symbol', source: SRC,
        layout: {
          'text-field': step((z) => ['case', ['<=', ['get', 'z'], z], ['get', 'f'], ['get', 'n']]),
          'text-font': [view.vs ? 'Noto Sans Bold' : 'Noto Sans Medium'], // as the other names on the map: no other font is fetched
          'symbol-sort-key': ['get', 'r'], 'text-padding': 1, 'text-line-height': 1.1,
        },
        paint: { 'text-halo-width': 1.3 },
      }, top);
      const unit = m.getStyle().layers.find((l) => l.id === 'unit-labels');
      m.addLayer({ ...unit, id: UNIT }, top);
    }
    m.getSource(SRC).setData({ type: 'FeatureCollection', features: feats });
    if (feats.length) {
      const z0 = zoomFor(res, MIN_PX, lat);
      m.setLayerZoomRange(LAYER, z0, 24);
      const size = ['interpolate', ['linear'], ['zoom'], z0, sizeAt(0), z0 + 4, sizeAt(4)];
      m.setLayoutProperty(LAYER, 'text-size', size);
      // lines no longer than the hexagon is wide
      m.setLayoutProperty(LAYER, 'text-max-width', ['step', ['zoom'], ...[8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].flatMap((z) => {
        const em = Math.min(30, Math.max(4.5, (0.96 * width(res)) / metresPerPx(z, lat) / sizeAt(z - z0)));
        return z === 8 ? [em] : [z, em];
      })]);
    }
    this.paint(view);
  }

  /** Colours of the map style in use, and the unit names' own state (their switch, level and colours). */
  paint(view) {
    const m = view.map;
    if (!m.getLayer(LAYER)) return;
    m.setPaintProperty(LAYER, 'text-color', view.dark ? '#ffffff' : '#1f1d19');
    m.setPaintProperty(LAYER, 'text-halo-color', view.dark ? 'rgba(0,0,0,0.85)' : 'rgba(255,255,255,0.95)');
    const u = m.getLayer('unit-labels');
    m.setLayerZoomRange(UNIT, u.minzoom, 24);
    m.setLayoutProperty(UNIT, 'visibility', this.box ? m.getLayoutProperty('unit-labels', 'visibility') : 'none');
    for (const p of ['text-color', 'text-halo-color']) m.setPaintProperty(UNIT, p, m.getPaintProperty('unit-labels', p));
  }

  paintAll() { for (const v of this.views()) this.paint(v); }
}

/** Text size, `dz` zoom steps after names appear. */
const sizeAt = (dz) => 10 + Math.min(4, Math.max(0, dz)) * 0.9;
