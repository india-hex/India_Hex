// Booth-number search (India: in the state in view). "157/12", "157 12", "booth 12 Malleshwaram", "Malleshwaram 12" and
// "booth 12" (with a seat selected) find booth 12 of that seat in the booth election on the map (the Layers
// chips), else in the elections that have it; choosing one turns booth pins on, opens the booth card and flies to the pin.
import { units } from '../data/units.js';
import { boothElections, electionById, findBooth, detailFor } from '../booths.js';
import { boothSearch } from '../ui/search.js';
import { plain, nameFinder } from '../ui/names.js';
import { model, many, homeState } from './model.js';

let CTX = null;
const found = new Map(); // result id -> findBooth result
const NUM = /^\d{1,4}[a-z]?$/;
const WORDS = new Set(['booth', 'booths', 'no', 'no.', 'number', 'ps', 'part', '#', 'at', 'in', 'of']);

const acs = () => (many() ? (units().ac || []).filter((u) => homeState('ac', u) === model().state?.id) : units().ac || []);
/** The booth elections searched: in India, those of the state in view. */
const elections = () => (many() ? boothElections().filter((e) => e.state === model().state?.key) : boothElections());
const acByNo = (no) => acs().find((u) => u.no === no) || null;
const short = (el) => el.label || `${el.house} ${el.year}`;

/** Seats whose name holds the text (whole words first), at most 6. */
function acsNamed(text) {
  const find = nameFinder(text);
  const hit = (u) => find(plain(u.name))?.w ?? null;
  return acs().map((u) => ({ u, w: hit(u) })).filter((x) => x.w != null).sort((a, b) => a.w - b.w || a.u.name.length - b.u.name.length).slice(0, 6).map((x) => x.u);
}

/** A booth query, or null for an ordinary search: {acs: [seat units], no: '12'}. */
function parse(q) {
  const ql = q.toLowerCase().replace(/\s+/g, ' ').trim();
  const pair = /^(\d{1,3})\s*[/\s-]\s*(\d{1,4}[a-z]?)$/.exec(ql);
  if (pair) { const u = acByNo(+pair[1]); return u ? { acs: [u], no: pair[2] } : null; }
  const toks = ql.split(' ');
  const said = toks.some((t) => t === 'booth' || t === 'booths' || t === 'ps');
  const nums = toks.filter((t) => NUM.test(t));
  if (nums.length !== 1) return null;
  const name = toks.filter((t) => !NUM.test(t) && !WORDS.has(t)).join(' ');
  if (!name) {
    if (!said) return null;
    const st = CTX.S.get();
    const ac = st.sel?.level === 'ac' && !st.sel.ids ? st.sel.id : st.booth?.ac ? acByNo(st.booth.ac)?.id : null;
    const u = ac != null ? acs().find((x) => x.id === ac) : null;
    return { acs: u ? [u] : [], no: nums[0] };
  }
  if (name.length < 3) return null;
  const named = acsNamed(name);
  return named.length ? { acs: named, no: nums[0] } : said ? { acs: [], no: nums[0] } : null;
}

/** The booth election in effect: the one on the map or picked in Layers, else the latest Assembly. */
function current() {
  const el = CTX.rt.booth?.el;
  if (el && elections().includes(el)) return el;
  const ae = elections().filter((e) => e.house !== 'Lok Sabha').sort((a, b) => a.year - b.year);
  return ae[ae.length - 1] || null;
}

async function row(el, u, no) {
  const b = await findBooth(el, u.no, no);
  if (!b) return null;
  const d = await detailFor(el, u.no);
  const r = d?.booth.get(b.uid);
  const top = String(r?.top || '').split(';')[0].split(':')[0];
  const id = `${el.id}:${b.uid}:${b.ac}`;
  found.set(id, b);
  const bits = [short(el), r?.votes ? `${r.votes.toLocaleString('en-IN')} votes` : '', top ? `won by ${top}` : '', b.lon == null ? 'not on the map' : ''];
  return { id, name: `Booth ${b.booth} · ${u.name} (${u.no})`, sub: bits.filter(Boolean).join(' · ') };
}

/** Rows for the current election; when it has none, rows from the other elections that have the booth. */
async function lookup(bq) {
  if (!bq.acs.length) return { rows: [], note: 'Add a seat name or number, for example 157/12 or booth 12 Malleshwaram' };
  const cur = current();
  const now = cur ? (await Promise.all(bq.acs.map((u) => row(cur, u, bq.no)))).filter(Boolean) : [];
  if (now.length) return { rows: now, note: '' };
  const others = elections().filter((e) => e !== cur).sort((a, b) => b.year - a.year);
  const rest = (await Promise.all(others.flatMap((e) => bq.acs.map((u) => row(e, u, bq.no))))).filter(Boolean);
  const seats = bq.acs.map((u) => u.name).join(', ');
  if (!rest.length) return { rows: [], note: `No booth ${bq.no} in ${seats}` };
  return { rows: rest, note: cur ? `Not in ${short(cur)}; found in:` : '' };
}

function choose(id) {
  const b = found.get(id);
  if (!b) return;
  const { S, act, view } = CTX;
  if (CTX.rt.booth?.el?.id !== b.el) act.pickElection(b.el);
  if (S.get().pins !== 'on') S.set({ pins: 'on' });
  act.selectBooth(b.el, 'b', b.uid, b.ac);
  const m = view.map;
  const u = acByNo(b.ac);
  const padding = CTX.poc?.padding?.(); // none on a phone; the map stops with an error on `padding: undefined`
  if (b.lon != null) m.flyTo({ center: [b.lon, b.lat], zoom: Math.max(15, m.getZoom()), duration: 1400, ...(padding ? { padding } : {}) });
  else if (u?.bbox) CTX.fit?.(u.bbox);
}

export function initBoothSearch(ctx) {
  CTX = ctx;
  if (!ctx.cfg.booths || !electionById(boothElections()[0]?.id)) return;
  boothSearch({ parse, lookup, choose });
}
