// "Property listings": a block of the card of a clicked hexagon, or of several read as one (ui/panel.js). The total of the
// listings with an exact place, the four kinds that make it up, and one quiet line with those at an approximate place, which
// are in none of the others. Each line puts its layer on the map, as every figure of the panel does (data-var).
import { esc, fmtValue } from '../scales.js';
import { seriesById } from '../lens.js';
import { infoFold } from './info.js';

const TOTAL = 'property_listings_total';
const KINDS = ['property_residential_buy_listings', 'property_residential_rent_listings', 'property_commercial_buy_listings', 'property_commercial_rent_listings'];
const APPROX = 'property_listings_approx';
const ALL = [TOTAL, ...KINDS, APPROX];
/** The block's own lines: the variable on the map is not shown a second time above them. */
export const inListings = (id) => ALL.includes(id) && !!listingSeries();
/** The six variables, in the order of the block; null where the page does not have them. */
export function listingSeries() {
  const ss = ALL.map(seriesById);
  return ss.every(Boolean) ? ss : null;
}

/** What is counted, behind the block's "i"; one paragraph for each question. */
const NOTES = [
  'Advertisements of homes and commercial property on NoBroker, MagicBricks and Housing.com, collected from January to August 2026. They ask a price; they are not sales. An advertisement counts once on each portal, so a property on two portals counts twice.',
  'Residential rent includes paying guest. Plots are not counted here.',
  'Approximate place: 50 or more listings share one point on the map, often the middle of a neighbourhood. They are not in the total.',
];

/** values: one number for each of the six, in their order; on: the variable on the map. '' without values. */
export function listingsBlock(values, on) {
  if (!values || !values.some(Number.isFinite)) return '';
  const n = (v) => fmtValue(v, { format: 'int' });
  const [total, approx] = [values[0], values.at(-1)];
  const row = (id, i, cls = '') => `<button type="button" class="fig${cls}${on === id ? ' on' : ''}" data-var="${id}"><div class="fl">${i ? esc(seriesById(id).label) : 'Property listings'}</div><div class="fv">${n(values[i])}</div></button>`;
  const more = approx > 0 ? `<button type="button" class="lst-more${on === APPROX ? ' on' : ''}" data-var="${APPROX}">${n(approx)} ${total > 0 ? 'more ' : ''}at an approximate place</button>` : '';
  const main = total > 0 ? `<div class="figs">${ALL.slice(0, -1).map((id, i) => row(id, i, i ? '' : ' lst-all')).join('')}</div>`
    : `<p class="note">${more ? 'No property listings with an exact place here' : 'No homes, shops or offices listed here'}</p>`;   // there may be plots
  return `<div class="lst" role="group" aria-label="Property listings">${main}${more}${total > 0 || more ? infoFold(NOTES, 'What these counts are', 'listings') : ''}</div>`;
}
