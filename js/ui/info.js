// The one small "i" of a card: sources, method, ids and other notes, closed until asked for.
//   infoFold([html, …], label, key)   the button with its notes, or '' when there are none
// `key`: a card drawn again (a year, a variable) keeps its notes open while the reader has them open.
const open = new Set();

export function infoFold(parts, label = 'Sources and notes', key = label) {
  const xs = [].concat(parts).filter(Boolean);
  if (!xs.length) return '';
  return `<details class="inf" data-inf="${key}"${open.has(key) ? ' open' : ''}><summary class="inf-i" title="${label}" aria-label="${label}">i</summary><div class="inf-n">${xs.map((x) => (/^<(p|div|h2)\b/.test(x) ? x : `<p>${x}</p>`)).join('')}</div></details>`;
}

document.addEventListener('toggle', (e) => {
  const k = e.target.dataset?.inf;
  if (k) open[e.target.open ? 'add' : 'delete'](k);
}, true);
