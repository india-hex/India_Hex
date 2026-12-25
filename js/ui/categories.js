// What every list of variables says about a category (the map bar's list, js/poc/varlist.js, and the explorer,
// ui/explorer.js): a few examples of what is inside, in small letters under its name. They are made from the category's
// own variables, so a category added later gets its line without any extra work.
import { esc } from '../scales.js';

/** The houses as the website writes them. The variables' menus may still say "Assembly": the ids and menus do not change. */
export const houseText = (menuHouse) => (menuHouse === 'Assembly' ? 'Vidhan Sabha' : menuHouse);

/** A name as a row under its headings: a note in brackets that a heading already says is dropped ("Crops (land cover)"
 *  under Land cover: Crops). Any other note (unit, source, kind of count) stays. */
export function rowName(label, headings = []) {
  const said = headings.map((h) => String(h || '').toLowerCase());
  return String(label).replace(/\s+\(([^()]+)\)/g, (all, x) => (said.some((h) => h.includes(x.toLowerCase())) ? '' : all)) || label;
}

/** A party's or alliance's vote share in an election: together they are one example, "Vote share" (NOTA's stands alone). */
export const isVoteShare = (s) => s.menu?.[0] === 'Elections' && / vote share\b/.test(s.label) && !/^nota\b/i.test(s.label);

/** A name as an example: without its notes in brackets and what follows a comma ("Margin, NDA − MGB": Margin). */
export const exampleName = (label) => String(label).replace(/\s+\([^()]*\)/g, '').split(',')[0].trim() || label;

let pen = null;
const widthOf = (text, font) => {
  pen ||= document.createElement('canvas').getContext('2d');
  pen.font = font;
  return pen.measureText(text).width;
};

/**
 * The examples of a category as HTML: "Leading party · Vote share · Margin … +14", as many names as fit in `width`
 * pixels, always whole names, then how many of its variables are not named. `names`: one name for every variable, the
 * most used first; variables that share a name (all "Vote share") count as one example.
 */
export function examples(names, width, font = '12px Inter, sans-serif') {
  const count = new Map();
  for (const x of names) count.set(x, (count.get(x) || 0) + 1);
  const all = [...count.keys()];
  const rest = (k) => names.length - all.slice(0, k).reduce((n, x) => n + count.get(x), 0);
  const line = (k) => all.slice(0, k).join(' · ');
  let k = all.length;
  while (k > 1 && widthOf(line(k) + (k < all.length ? ` … +${rest(k)}` : ''), font) > width) k--;
  return `${esc(line(k))}${k < all.length ? ` … <span class="cx-n">+${rest(k)}<span class="cx-sr"> more</span></span>` : ''}`;
}
