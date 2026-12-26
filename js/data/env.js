// Environments (config.json "environments"): the public India site, or a team-only one such as the
// Karnataka POC, whose data sits encrypted in its own data site (crypt.js). The hash key e= picks one.
// Switching reloads the page: every module reads the config once at boot.
import '../whole.js';
import { reword } from './wording.js';
import { useSession } from './shards.js';
import { loadVectorStyle } from '../map/overlays.js';

const INDIA_BBOX = [68.0, 6.5, 97.5, 35.8];

/** What the open environment covers: its name ("India", "Karnataka") and bounding box; columns: the three-column layout
 *  (js/poc) is on, as it is everywhere unless the config says features.columns: false. */
export const SCOPE = { id: '', name: 'India', bbox: INDIA_BBOX, env: null, columns: false, locked: false };

export const envId = () => new URLSearchParams(location.hash.slice(1)).get('e') || '';

/** Address of the app in environment `id` ('' = India), starting from its home view. */
export const envHref = (id) => `${location.pathname}${location.search}${id ? `#e=${encodeURIComponent(id)}` : ''}`;

// The map's position as the hash key `at` writes it ([zoom, lat, lng]), from main.js: a switch keeps the view.
let viewNow = () => null;
export function setViewSource(fn) { viewNow = fn; }

/**
 * Go to environment `id` ('' = India), keeping the map where it is (`at`), the boundary level, the hexagon size and the names on hexagons.
 * `sel`: a selection to open there ("ac:KARNATAKA|151|K.R.Pura"), which the map then zooms to; variables are not
 * carried (each environment has its own). `hex`: a hexagon {id, res, at: [zoom, lat, lng]} to select there; the map then
 * opens on it. adding: more places are to be added to `sel` there.
 */
export function switchEnv(id, { sel = '', hex = null, adding = false } = {}) {
  const old = new URLSearchParams(location.hash.slice(1));
  const p = new URLSearchParams();
  if (id) p.set('e', id);
  if (sel) p.set('s', sel);
  if (adding) p.set('ad', 'place');
  const v = hex ? hex.at : sel ? null : viewNow(); // with a selection the other side zooms to it, as a selection does here
  if (v && v.length === 3 && v.every(Number.isFinite)) p.set('at', v.join('/'));
  for (const k of ['l', 'h', 'hn']) if (old.has(k)) p.set(k, old.get(k));
  if (hex) { p.set('h', hex.res); p.set('x', hex.id); }
  const str = p.toString().replace(/%7C/gi, '|').replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/').replace(/%3B/gi, ';');
  history.replaceState(null, '', `${location.pathname}${location.search}${str ? `#${str}` : ''}`);
  location.reload();
}

// The whole website locked (config "locked"): the browser's name for its keys, shared with the team environment whose
// salt it took (pipeline/locksite.py --slot), so one unlock, and one Lock, covers both.
let LOCK_SLOT = '';

/** Forget this browser's key for an environment (and the whole website's) and go back to India. */
export async function lockEnv(id) {
  const { forget } = await import('./crypt.js');
  forget(id);
  if (LOCK_SLOT) forget(LOCK_SLOT);
  switchEnv('');
}

/** The keys of an address with one place or several: "KARNATAKA|151;152;KERALA|3" -> each with its state (units.js keysOf). */
export function keyList(text) {
  let state = '';
  return String(text || '').split(';').filter(Boolean).map((k) => {
    if (k.includes('|')) { state = k.slice(0, k.indexOf('|')); return k; }
    return state ? `${state}|${k}` : k;
  });
}

/** The team environment that covers the unit `key` ("KARNATAKA", "KARNATAKA|151|K.R.Pura"): its `state`, or null. Several places:
 *  only when it covers them all; with places of other states they are read from the data of all India. */
export function routeFor(key, environments) {
  const keys = keyList(key);
  if (!keys.length) return null;
  return (environments || []).find((e) => e.base && e.state && keys.every((k) => k === e.state || k.startsWith(`${e.state}|`))) || null;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The environment's name with its badge in small subscript: Karnataka<sub>POC</sub>. */
export const envName = (e) => `${esc(e.label)}${e.badge ? `<sub class="env-badge">${esc(e.badge)}</sub>` : ''}`;

// ---- early boot ----------------------------------------------------------------------------------
// index.html loads this module on its own, ahead of the map libraries and config.json, so a team
// environment's passphrase screen shows at once (from the environments index.html declares) and its data
// starts downloading while the passphrase is typed: key.json at once; after the keys, config.json and the
// first view's files (the version and level remembered from the last visit) in parallel. The locked website itself
// does the same as soon as config.json (preloaded by index.html) says that it is locked, and the vector map style,
// from another server, is asked for at the same moment: none of these wait for the map libraries or the app's modules.
const HINT = (id) => `ihx.boot.${id}`;

function declared() {
  try { return JSON.parse(document.getElementById('environments')?.textContent || '[]'); } catch { return []; }
}

/** The files the first view reads, as the app will ask for them (config.json; with a hint, its versioned files). */
function bootFiles(id) {
  let h = null;
  try { h = JSON.parse(localStorage.getItem(HINT(id)) || 'null'); } catch { /* storage off */ }
  const out = ['config.json'];
  if (h?.v) {
    const q = `?v=${h.v}`;
    const level = new URLSearchParams(location.hash.slice(1)).get('l') || h.level;
    out.push(`data/units.json${q}`, `data/boundaries/state.json${q}`);
    if (level && level !== 'state' && /^[a-z]+$/.test(level)) out.push(`data/boundaries/${level}.json${q}`);
    if (h.res) out.push(`data/hex/h${h.res}/manifest.json${q}`);
  }
  return out;
}

const storedKey = (id) => {
  for (const k of ['sessionStorage', 'localStorage']) { try { if (window[k].getItem(`ihx.k.${id}`)) return true; } catch { /* storage off */ } }
  return false;
};

/** A session for an environment: plain files, stored keys (no passphrase screen), or the passphrase screen. */
async function openSession(env) {
  if (!env.lock) {
    return {
      response: (p, init) => fetch(env.base + p, init),
      json: (p) => fetch(env.base + p, { cache: 'no-cache' }).then((r) => r.json()),
    };
  }
  const cryptP = import('./crypt.js');
  const files = bootFiles(env.id);
  const slot = env.slot || env.id; // where the keys are kept: shared by the locked website and its team environment
  if (storedKey(slot)) { // keys kept from the last unlock (crypt.js): no passphrase screen at all
    const s = await (await cryptP).restore(env.base, slot, { prefetch: files }).catch(() => null);
    if (s) return s;
  }
  cryptP.then((c) => c.warm(env.base)).catch(() => {});
  return gate(env, async (pass, remember) => {
    const s = await (await cryptP).unlock(env.base, slot, pass, { remember, prefetch: files });
    const config = s.json('config.json');
    await config; // the data opens: a failure shows on this screen
    return { ...s, config };
  });
}

/** The app's own config.json. */
export const appConfig = fetch('config.json', { cache: 'no-cache' }).then((r) => r.json());

let EARLY = null;
let LOCKED = null; // the whole website behind one passphrase: the promise of its config
(() => {
  const id = envId();
  const env = id ? declared().find((e) => e.id === id && e.base) : null;
  if (env) EARLY = { env, session: openSession(env) };
  appConfig.then((app) => {
    if (app.overlays?.vector_style) loadVectorStyle(app.overlays.vector_style);
    if (!id && app.locked && !covering(app)) { LOCKED = openLocked(app); LOCKED.catch(() => {}); }
  }).catch(() => {}); // openEnv's caller meets the same failure
})();

/** The team environment that a link into its state opens (s=ac:KARNATAKA|...), when the website is locked; or null. Not while
 *  places are being added (ad=): those of other states are still to come. */
function covering(app) {
  const p = new URLSearchParams(location.hash.slice(1));
  if (envId() || !app.locked || p.get('ad')) return null;
  const s = p.get('s') || '';
  return routeFor(s.slice(s.indexOf(':') + 1), app.environments);
}

/**
 * The config the app runs on: India's (`app`) or, after unlocking, the environment's own. Settings the
 * environment's config leaves out (site, basemaps, overlays, features, ui, ...) come from the app's.
 */
export async function openEnv(app) {
  LOCK_SLOT = app.locked?.slot || '';
  let id = envId();
  const to = covering(app);
  if (to) {
    const p = new URLSearchParams(location.hash.slice(1));
    p.delete('e');
    const rest = p.toString().replace(/%7C/gi, '|').replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/').replace(/%3B/gi, ';');
    history.replaceState(null, '', `${location.pathname}${location.search}#e=${encodeURIComponent(to.id)}${rest ? `&${rest}` : ''}`);
    id = to.id;
  }
  const env = id ? (app.environments || []).find((e) => e.id === id && e.base) : null;
  if (!env) {
    if (id || !app.locked) document.querySelector('.env-gate')?.remove();
    if (id) history.replaceState(null, '', envHref(''));
    if (!app.locked) return finish(app, app, null);
    return finish(await (LOCKED || openLocked(app)), app, null);
  }
  let session;
  if (EARLY && EARLY.env.base === env.base && !!EARLY.env.lock === !!env.lock) session = await EARLY.session;
  else {
    document.querySelector('.env-gate')?.remove(); // index.html declared it otherwise: the config decides
    session = await openSession(env);
  }
  // files beside the environment's own ("../data-ka/": the hexagons' names): the website's data sites, locked with the same
  // keys when it is locked, else plain
  const near = app.locked && session.at ? besides(session, app.locked.sites) : (path, init) => (path.startsWith('../') ? fetch(path, init) : session.response(path, init));
  useSession({ response: near });
  const cfg = await (session.config || session.json('config.json'));
  try { localStorage.setItem(HINT(env.id), JSON.stringify({ v: cfg.version, level: cfg.defaults?.level || app.defaults?.level, res: (cfg.hex || app.hex)?.resolutions?.[0] })); } catch { /* storage off */ }
  return finish(cfg, app, env);
}

/**
 * The whole website behind one passphrase: config.json then holds only the look of the app and
 * "locked": {base, sites}; India's own config and data sit encrypted under `base`, and each data site in `sites`
 * (the state ones, "../data-ka/") is encrypted with the same passphrase and salt (pipeline/locksite.py).
 */
async function openLocked(app) {
  // one screen for the whole website: no links to team environments, they open with the same keys
  const s = await openSession({ id: 'india', slot: app.locked.slot, label: app.site?.title || 'India', base: app.locked.base, lock: true, others: app.locked.slot ? [] : app.environments });
  useSession({ response: besides(s, app.locked.sites) });
  const cfg = await (s.config || s.json('config.json'));
  s.ahead?.(`data/units.json?v=${cfg.version}`); // the app reads it first, once its modules and the map libraries are here
  return cfg;
}

/** response() over a session's own files and those of the data sites locked with the same keys ("../data-ka/"). */
function besides(s, bases) {
  const sites = new Map((bases || []).map((b) => [b, null]));
  return (path, init) => {
    for (const b of sites.keys()) {
      if (!path.startsWith(b)) continue;
      if (!sites.get(b)) sites.set(b, s.at(b));
      return sites.get(b).response(path.slice(b.length), init);
    }
    return s.response(path, init);
  };
}

function finish(cfg, app, env) {
  for (const k of ['site', 'ui', 'basemaps', 'overlays', 'features', 'palette', 'boundaries', 'hex', 'defaults']) {
    if (cfg[k] == null) cfg[k] = app[k];
  }
  if (cfg.hexnames == null && app.hexnames) cfg.hexnames = app.hexnames; // names of hexagons (data/hexnames.js): the same files for every view
  if (cfg.hexnames_all == null && app.hexnames_all) cfg.hexnames_all = app.hexnames_all; // and the lists for a search of all of India (ui/namesearch.js)
  // India's own data sites (hex.res_base) never apply to an environment that has its own files
  if (env && cfg.hex === app.hex) { cfg.hex = { ...app.hex }; delete cfg.hex.res_base; }
  cfg.site = { ...app.site, ...cfg.site, title: app.site.title };
  // their sources are credited in every view that shows them (India's build writes them into its own credit line)
  const names = [...new Set((cfg.hexnames || []).filter((x) => x.credit && (!env?.state || env.state === x.state)).map((x) => x.credit))];
  cfg.site.data_credit = [cfg.site.data_credit, ...names.filter((c) => !cfg.site.data_credit?.includes(c))].filter(Boolean).join(' · ');
  cfg.environments = app.environments || [];
  cfg.env = env ? env.id : '';
  for (const k of ['variables', 'groups', 'results', 'booths', 'boundaries', 'seathex', 'bypolls', 'guide', 'seats']) if (cfg[k]) cfg[k] = reword(cfg[k]);
  Object.assign(SCOPE, { id: cfg.env, name: cfg.scope_name || 'India', bbox: cfg.bbox || INDIA_BBOX, env, locked: !env && !!app.locked, columns: !!env || cfg.features?.columns !== false });
  return cfg;
}

/** Passphrase screen: stays until `tryUnlock` gives a session; "Back to India" leaves. */
function gate(env, tryUnlock) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'env-gate';
    d.innerHTML = `<form class="env-card" autocomplete="off">
        <h1 class="title small">${envName(env)}</h1>
        <label class="env-field"><span>Passphrase</span><input type="password" name="p" autocomplete="current-password" required></label>
        <label class="env-rem"><input type="checkbox" name="r"> Remember on this device</label>
        <p class="env-err" hidden>That passphrase does not open this data.</p>
        <div class="env-btns"><button type="submit" class="env-go">Open</button>${env.id === 'india'
    ? (env.others || []).filter((e) => e.id !== 'india').map((e) => `<a class="textbtn" href="${envHref(e.id)}" data-back="${esc(e.id)}">${envName(e)}</a>`).join('')
    : `<a class="textbtn" href="${envHref('')}" data-back="">Back to India</a>`}</div>
      </form>`;
    document.body.appendChild(d);
    const f = d.querySelector('form');
    const err = d.querySelector('.env-err');
    const go = d.querySelector('.env-go');
    f.p.focus();
    d.querySelectorAll('[data-back]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); switchEnv(b.dataset.back); }; });
    f.onsubmit = async (e) => {
      e.preventDefault();
      err.hidden = true;
      go.disabled = true;
      go.textContent = 'Opening…';
      try {
        const s = await tryUnlock(f.p.value, f.r.checked);
        d.remove();
        resolve(s);
      } catch (x) {
        err.textContent = x?.message === 'bad-passphrase' ? 'That passphrase does not open this data.' : 'The data could not be loaded. Try again.';
        err.hidden = false;
        go.disabled = false;
        go.textContent = 'Open';
        f.p.select();
      }
    };
  });
}

const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>';

/** Links to the team environments on India's landing panel (in a team one, the bar under the masthead links back). */
export function envLinks(envs) {
  if (SCOPE.id) return '';
  const others = (envs || []).filter((e) => e.id !== 'india');
  if (!others.length) return '';
  // on the locked website the passphrase is already given: the button is a plain shortcut to the state (19 Dec 2026)
  const name = (e) => (SCOPE.locked ? esc(e.label) : envName(e));
  return `<div class="env-links">${others.map((e) => `<button class="env-link" data-env="${esc(e.id)}">${e.lock && !SCOPE.locked ? LOCK : ''}<span>${name(e)}</span></button>`).join('')}</div>`;
}

/** In a team environment: its name under the masthead, always in view, with the way back to India. */
export function decorateEnv() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.env-link[data-env]');   // only the switch buttons: <html data-env> marks the environment
    if (b) { e.preventDefault(); switchEnv(b.dataset.env); }
  });
  if (!SCOPE.env) return;
  document.documentElement.dataset.env = SCOPE.id;
  const home = document.getElementById('home');
  if (home) home.title = `All of ${SCOPE.name}`;
  document.querySelector('.mast')?.insertAdjacentHTML('afterend',
    `<div class="env-bar">${LOCK}<span class="env-name">${envName(SCOPE.env)}</span><button class="env-link" data-env="">Back to India</button></div>`);
}

const AUDIT = { Ready: 'ok', 'Use with care': 'care', 'Do not use yet': 'no', 'India Hex': 'ih', 'Not rated by the team': 'ih' };

/** The data team's verdict on a variable: for one year when given (audit_by_year), else its overall one; '' when none. */
export const auditOf = (s, year) => (s ? (year != null && s.audit_by_year?.[String(year)]) || s.audit || '' : '');

/** The data team's audit verdict on a variable (team environments), as a small badge; '' when none. */
export const auditBadge = (s, year) => {
  const a = auditOf(s, year);
  return a ? `<span class="ex-aud ${AUDIT[a] || 'care'}" title="${esc([a, a === 'India Hex' ? '' : s.method].filter(Boolean).join(' · '))}">${esc(a)}</span>` : '';
};
