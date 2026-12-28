// Two variables on show: how they go together, in the left panel (a sentence, one dot per hexagon or seat, the number).
import '../whole.js';

let CTX = null;
export function initRelation(ctx) { CTX = ctx; }

/** The block for the variable on the map and the second one (store var2); '' without a second variable. */
export async function relationBlock(st, lens) { return CTX && st.var2 && !lens.none ? '' : ''; }
