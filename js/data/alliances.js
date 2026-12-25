// Which alliance a party belongs to in a Lok Sabha election: config.json results.alliances, made from
// pipeline/alliances.csv, for every state and also where it has no hexagon map:
//   {"mh_ge2024": [[id, name, national alliance or "", [party, ...]], ...]}
// An alliance is the sum of its parties (owner, 25 Dec 2026): a hexagon belongs to the alliance of the party that leads it, a
// seat to the alliance of the party that won it. The states' own files are made that way already (pipeline/bcexport.py);
// here their alliances are matched over all of India (data/nation.js), and a seat result is given its alliance.
import '../whole.js';

/** The national alliances: name and colour. UPA (to 2019) and INDIA (2024) are never on the map in the same year. */
export const NATIONAL = { nda: ['NDA', '#E69F00'], upa: ['UPA', '#0072B2'], india: ['INDIA', '#0072B2'] };

/** The id of a category of all India from its name, as pipeline/hexled.py `slug` makes it: "SP+BSP+RLD" -> sp_bsp_rld. */
export const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const listed = (cfg, key) => cfg.results?.alliances?.[key] || [];

/** What an alliance of a state (its id there), or a party on its own, is over all of India: {id, label}. election: "mh_ge2024". */
export function nationalOf(cfg, election, id, label) {
  const front = listed(cfg, election).find((x) => x[0] === id)?.[2];
  if (front) return { id: front, label: NATIONAL[front][0] };
  return id === 'oth' ? { id, label: 'Others' } : { id: slug(label), label };
}

/** The category of a party on the map "Leading alliance" of all India: its alliance in that election, else itself. */
export function sideOf(cfg, election, party) {
  const x = listed(cfg, election).filter(([, , , ps]) => ps.includes(party));
  return x.length === 1 ? nationalOf(cfg, election, x[0][0], x[0][1]) : { id: slug(party), label: party };
}
