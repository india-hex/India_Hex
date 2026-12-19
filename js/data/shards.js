// Data repositories ("shards"): heavy per-state election data is published from its own GitHub Pages
// repository in the org and read from the same origin (config.json "shards": name -> URL relative to
// the app, e.g. "../data-ka/"). A series or booth election with `shard` reads its files from there.
// Every data fetch goes through xfetch: plain fetch on the India site; in a team environment
// (data/env.js) the environment's session, which reads its data site and decrypts (data/crypt.js).
let SH = {};
let SESSION = null;

export function initShards(cfg) { SH = cfg.shards || {}; }

/** URL prefix of a dataset's files ('' = the app's own data). */
export const base = (shard) => (shard && SH[shard]) || '';

/** Route every data fetch through an environment's session ({response(path, init)}). */
export function useSession(s) { SESSION = s; }

/** True in a team environment: data files are read (and decrypted) through its session. */
export const inSession = () => !!SESSION;

/** fetch() for data files: `path` as the app builds it (relative, with ?v=); init may carry a Range header. */
export const xfetch = (path, init) => (SESSION ? SESSION.response(path, init) : fetch(path, init));
