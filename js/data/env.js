// Environments (config.json "environments"): the public India site, or a team-only one such as the
// Karnataka POC, whose data sits encrypted in its own data site (crypt.js). The hash key e= picks one.
// Switching reloads the page: every module reads the config once at boot.
import { useSession } from './shards.js';

const INDIA_BBOX = [68.0, 6.5, 97.5, 35.8];

/** What the open environment covers: its name ("India", "Karnataka") and bounding box. */
export const SCOPE = { id: '', name: 'India', bbox: INDIA_BBOX, env: null };

export const envId = () => new URLSearchParams(location.hash.slice(1)).get('e') || '';

/** Address of the app in environment `id` ('' = India), starting from its home view. */
export const envHref = (id) => `${location.pathname}${location.search}${id ? `#e=${encodeURIComponent(id)}` : ''}`;

export function switchEnv(id) {
  history.replaceState(null, '', envHref(id));
  location.reload();
}

/** Forget this browser's key for an environment and go back to India. */
export async function lockEnv(id) {
  const { forget } = await import('./crypt.js');
  forget(id);
  switchEnv('');
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The environment's name with its badge in small subscript: Karnataka<sub>POC</sub>. */
export const envName = (e) => `${esc(e.label)}${e.badge ? `<sub class="env-badge">${esc(e.badge)}</sub>` : ''}`;

/**
 * The config the app runs on: India's (`app`) or, after unlocking, the environment's own. Settings the
 * environment's config leaves out (site, basemaps, overlays, features, ui, ...) come from the app's.
 */
export async function openEnv(app) {
  const id = envId();
  const env = id ? (app.environments || []).find((e) => e.id === id && e.base) : null;
  if (!env) {
    if (id) history.replaceState(null, '', envHref(''));
    return finish(app, app, null);
  }
  let session;
  if (env.lock) {
    const crypt = await import('./crypt.js');
    session = await crypt.restore(env.base, env.id).catch(() => null);
    if (!session) session = await gate(env, (pass, remember) => crypt.unlock(env.base, env.id, pass, { remember }));
  } else {
    session = {
      response: (p, init) => fetch(env.base + p, init),
      json: (p) => fetch(env.base + p, { cache: 'no-cache' }).then((r) => r.json()),
    };
  }
  useSession(session);
  const cfg = await session.json('config.json');
  return finish(cfg, app, env);
}

function finish(cfg, app, env) {
  for (const k of ['site', 'ui', 'basemaps', 'overlays', 'features', 'palette', 'boundaries', 'hex', 'defaults']) {
    if (cfg[k] == null) cfg[k] = app[k];
  }
  // India's own data sites (hex.res_base) never apply to an environment that has its own files
  if (env && cfg.hex === app.hex) { cfg.hex = { ...app.hex }; delete cfg.hex.res_base; }
  cfg.site = { ...app.site, ...cfg.site, title: app.site.title };
  cfg.environments = app.environments || [];
  cfg.env = env ? env.id : '';
  Object.assign(SCOPE, { id: cfg.env, name: cfg.scope_name || 'India', bbox: cfg.bbox || INDIA_BBOX, env });
  return cfg;
}

/** Passphrase screen: stays until `tryUnlock` gives a session; "Back to India" leaves. */
function gate(env, tryUnlock) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'env-gate';
    d.innerHTML = `<form class="env-card" autocomplete="off">
        <div class="kicker">Team data</div>
        <h1 class="title small">${envName(env)}</h1>
        <label class="env-field"><span>Passphrase</span><input type="password" name="p" autocomplete="current-password" required></label>
        <label class="env-rem"><input type="checkbox" name="r"> Remember on this device</label>
        <p class="env-err" hidden>That passphrase does not open this data.</p>
        <div class="env-btns"><button type="submit" class="env-go">Open</button><a class="textbtn" href="${envHref('')}" data-back>Back to India</a></div>
      </form>`;
    document.body.appendChild(d);
    const f = d.querySelector('form');
    const err = d.querySelector('.env-err');
    const go = d.querySelector('.env-go');
    f.p.focus();
    d.querySelector('[data-back]').onclick = (e) => { e.preventDefault(); switchEnv(''); };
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
  return `<div class="env-links">${others.map((e) => `<button class="env-link" data-env="${esc(e.id === 'india' ? '' : e.id)}">${e.lock ? LOCK : ''}<span>${e.id === 'india' ? `Back to ${esc(e.label)}` : envName(e)}</span></button>`).join('')}</div>`;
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

const AUDIT = { Ready: 'ok', 'Use with care': 'care', 'Do not use yet': 'no', 'India Hex': 'ih' };

/** The data team's audit verdict on a variable (team environments), as a small badge; '' when none. */
export const auditBadge = (s) => (s.audit
  ? `<span class="ex-aud ${AUDIT[s.audit] || 'care'}" title="${esc([s.audit, s.method].filter(Boolean).join(' · '))}">${esc(s.audit)}</span>` : '');
