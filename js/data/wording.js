// One name for one thing in every text of the website: the state's house is the Vidhan Sabha (VS), as the national one
// is the Lok Sabha (LS). The sources and the settings also write "Assembly"; their texts are changed here once, when a
// view's config arrives (env.js), so notes, menus, labels and credits of all states and environments, now and later,
// read the same. The title of a report ("... to the Legislative Assembly of Nagaland") stays as printed.
const RE = /(Legislative )?\b[Aa]ssembly\b(?:-(?=segment|seat|constituenc))?/g;

export const wording = (t) => (/ssembly/.test(t) ? t.replace(RE, (m, title) => (title ? m : `Vidhan Sabha${m.endsWith('-') ? ' ' : ''}`)) : t);

/** Every text inside a value (config objects and lists), in place; ids, paths and numbers hold no such word. */
export function reword(x) {
  if (typeof x === 'string') return wording(x);
  if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) if (typeof x[i] === 'string' || (x[i] && typeof x[i] === 'object')) x[i] = reword(x[i]); return x; }
  if (x && typeof x === 'object') for (const k of Object.keys(x)) { const v = x[k]; if (typeof v === 'string') { if (/ssembly/.test(v)) x[k] = wording(v); } else if (v && typeof v === 'object') x[k] = reword(v); }
  return x;
}
