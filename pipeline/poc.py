"""A team-only environment's data (BUILD_SPEC sections 1 and 3): one state's files in the team's hexagon template
become a plaintext tree that mirrors site/, which the app reads unchanged:

  config.json                       same schema as site/config.json (+ scope_name, env, bbox; audit/method per variable)
  data/units.json                   the state's units only, ids from 0
  data/boundaries/{state,district,pc,ac}.json, data/detail/<level>/<id>.json
  data/hex/h{6,7,8}/{manifest.json,index.bin,v/<series>[_<year>].bin}
  data/units/v/<series>/<level>.json
  data/results/<election>/{ac,pc}.json   official AC/PC results (pipeline/results.py, joined by unit key)
  build_report.json                 checks, counts and sizes (not read by the app)

pipeline/crypt.py then encrypts the tree into the environment's data site.

    python -I pipeline/poc.py --config india_hex_kapoc.yaml [--res 6,7,8] [--only <var>[,<var>]]

-I keeps the working directory off sys.path, so `python -I -m pipeline.poc` cannot find the package; run as a
script, the module puts the repository root back itself. Without -I, `python -m pipeline.poc ...` works the same.
--res limits which resolutions' hexagon files are rewritten; --only rebuilds the named variables (hexagon and unit
files) on top of an earlier full build. Both rewrite config.json from the saved build state.

Generic over the template (any state): elections and parties are read from the political column names
({ge|ae}{year}_{measure} (unit); a party p has {p}_votes and {p}_vote_share columns), economy series from
<measure>_<year> (unit) (also financial years _2014_15 and mid-name periods _2019q2_), and labels, units, methods,
themes, kinds of value and AC coverage from the Data Guide (Variables, Consistency, Coverage by AC, Sources) and the
Variables Audit. The names the site shows (label, group, election sub-list) come from the label table, yaml
variables.labels (kapoc_labels.csv: one row per series id; Poc.apply_labels); the guide's wording stays in aka and
definition. The economy files and the audit are optional. India Hex's own machinery does the work: hexes (index,
quantising, value files), geo (units, boundaries), build (class breaks, client config, index decoding), results
(official AC/PC results) and catalog (Series, name inference).

Geography: the cells are every h3_index of the per-hexagon files at each resolution. Cell -> AC is main_ac_no, cell ->
district is district_of_hexagon_centre matched to India Hex's district names (other names: the AC's district), cell ->
PC is AC -> PC of India Hex's units. Unit keys are India Hex's, so the official results join by key.

Unit values (data/units/v/<series>/<level>.json), from H8:
  counts     AC = sum(value x the cell's share in the AC, the shares of each cell normalised to add up to 1) over the
             by-AC rows (a cell without one: its own AC), so the ACs add up to the state; district and state = sum
             of the cells whose centre is in them; PC = sum of its ACs
  ratios     vote shares, turnout, margins and winners recomputed from those sums (ratio of sums, top two, argmax)
  averages   area-weighted mean: by-AC overlap area for ACs and PCs, the cell's area for districts and the state
  medians    the median of the unit's cells
  elections  a series with an official equivalent (votes, shares, NOTA, electors, turnout, margins, winner and the
             derived series): the official ECI results, by India Hex's conventions (Poc.official; config `official`);
             the others (booths, electors by group, winners by booths): the team's sums, no-booth-data ACs masked
             first, NA where the team's votes are under 90% of the official ones (Poc.unit_coverage); tie flags: none
  India Hex  India Hex's own unit values (its units/v files)
A layer with no H8 (some India Hex layers) uses its finest resolution, with that resolution's by-AC file.
An AC with no booth data in an election is listed in the series' na_acs: its H8 cells are written with the NA code
(grey, "No booth data"); an H6/H7 cell touching such an AC is worked out from its other H8 cells (Poc.coarse_masked).

India Hex parity: every non-election layer India Hex shows with values in the state is either the team's own (same
quantity, the team's wins) or borrowed per cell from India Hex's hexstore (yaml `borrow`, audit and source "India
Hex"). India Hex's election measures are never borrowed (its booth catchments stay out): the ones the team's columns do
not hold as such (Others incl. NOTA, alliance shares, the BJP side - INC side margin, the leading party or alliance)
are worked out from the team's own votes (yaml `derived`, Poc.derived).
"""
import argparse
import csv
import gzip
import hashlib
import json
import math
import os
import re
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

# pipeline modules, bound by _bind() once INDIA_HEX_CONFIG names this environment's settings (config.SITE/DATA)
C = build = catalog = geo = hexes = results = obj_sig = None
log = print

LEVELS = ["state", "district", "pc", "ac"]
AUDIT_ORDER = ["Ready", "India Hex", "Use with care", "Do not use yet"]   # worst last
COUNT_UNITS = {"count", "people", "votes", "households", "persondays", "houses", "ha", "sq km", "sq m", "Rs crore",
               "Rs lakh", "booths"}
UNIT_SHOW = {"%": "", "share 0 to 1": "", "change in share": "", "count": "", "Rs/sq ft": "₹/sq ft",
             "Rs crore": "₹ crore", "Rs lakh": "₹ lakh", "nW/cm2/sr": "nW/cm²/sr", "sq km": "km²", "sq m": "m²",
             "per sq km": "per km²"}
NOT_A_PARTY = {"nota", "total", "margin"}
OTHERS = {"others", "other", "oth"}
CAT_COLOURS = ["#D55E00", "#999999", "#56B4E9", "#CC79A7", "#F0E442"]   # text categories that are not parties
MAX_FILE = 50e6
OFFICIAL_CORES = {"total_votes", "electors_est", "turnout_pct_est", "margin_votes", "margin_pct", "winner_by_votes"}
COVERAGE_MIN = 0.90   # an election unit of the team's sums with less of the official votes than this is NA
MAX_TOTAL = 1e9


# ------------------------------------------------------------------------------------------------
# Small helpers
# ------------------------------------------------------------------------------------------------

def _bind(cfg_path):
    """Import the pipeline with INDIA_HEX_CONFIG = this environment's settings: config.SITE and config.DATA (and so
    every module writing through them: hexes, geo, build, results) point at its output folder."""
    global C, build, catalog, geo, hexes, results, obj_sig, log
    os.environ["INDIA_HEX_CONFIG"] = str(cfg_path)
    import pipeline.config as c
    if Path(c.CONFIG_PATH).resolve() != Path(cfg_path).resolve():
        raise RuntimeError(f"pipeline.config was loaded for {c.CONFIG_PATH}; run pipeline/poc.py in its own process")
    from pipeline import build as b, catalog as ca, geo as g, hexes as h, results as r
    from pipeline.util import log as lg, obj_sig as os_
    C, build, catalog, geo, hexes, results, obj_sig, log = c, b, ca, g, h, r, os_, lg


def norm(s):
    return re.sub(r"[^a-z0-9]", "", str(s).lower())


def _num(x, k=5):
    """Finite x to k significant digits, else None (JSON null)."""
    if x is None:
        return None
    x = float(x)
    return float(f"{x:.{k}g}") if math.isfinite(x) else None


def _worst(verdicts):
    vs = [v for v in verdicts if v]
    return max(vs, key=lambda v: AUDIT_ORDER.index(v) if v in AUDIT_ORDER else 2) if vs else ""


def _sheet(path, want, key="Variable Name"):
    """Rows of one sheet as dicts keyed by its header row (the first row whose first cell is `key`). The sheet is
    `want` itself, else the first whose name starts with it; [] if there is none."""
    import openpyxl
    if not path or not Path(path).exists():
        return []
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        names = [n for n in wb.sheetnames if n == want] or [n for n in wb.sheetnames if n.startswith(want)]
        if not names:
            return []
        hdr, out, blank = None, [], 0
        for row in wb[names[0]].iter_rows(values_only=True):
            if not row or not any(v is not None and str(v).strip() for v in row):
                blank += 1
                if blank > 200:
                    break
                continue
            blank = 0
            if hdr is None:
                if str(row[0]).strip() == key:
                    hdr = [str(h).strip() if h is not None else f"_{i}" for i, h in enumerate(row)]
                continue
            out.append(dict(zip(hdr, row)))
        return out
    finally:
        wb.close()


def _first_sentence(d):
    d = " ".join(str(d).split())
    i = d.find(". ")
    return (d[:i] if i > 0 else d).rstrip(". ")


def label_from(defn, tokens, fallback):
    """A short label from a guide definition: its first sentence, without the period the column is for (the app
    shows the year itself) and with '(shared out by voter area)' as '(voter area)'."""
    if not defn or str(defn).strip() in ("", "None"):
        return fallback
    d = _first_sentence(defn)
    for tok in tokens:
        t = re.escape(str(tok))
        for p in (rf"\s*\(\s*{t}\b[^()]*\)",
                  rf"\s+(?:in|on|for|during|at|of)\s+(?:the\s+)?(?:(?:calendar|financial)\s+year\s+)?(?:\d{{1,2}}\s+[A-Z][a-z]+\s+)?{t}\b(?:-\d{{2}})?",
                  rf",\s*[^,()]*?\b{t}\b(?:-\d{{2}})?",
                  rf"\s*\b{t}\b(?:-\d{{2}})?"):
            new = re.sub(p, "", d, count=1)
            if new != d:
                d = new
                break
    d = d.replace("(shared out by voter area)", "(voter area)")
    d = re.sub(r",\s+(?:from|for example)\b.*$", "", d)
    d = re.sub(r"\s+([,:;)])", r"\1", d)
    d = re.sub(r"\(\s*\)", "", d)
    d = re.sub(r"\s{2,}", " ", d).strip(" ,;:")
    return (d[:1].upper() + d[1:]) if d else fallback


LABEL_MAX = 100
LABEL_SHOW_MAX = 55   # a name from the label table (yaml variables.labels) longer than this is reported

# where the hexagon is named, the label would be wrong for a constituency, district or state total; the definition
# keeps the guide's own wording. Applied in order.
_HEX = [
    (r"\s+whose polling building lies (?:in|inside|within) the hexagon\b", ""),
    (r",?\s+shared to the hexagon by homes\b", ""),
    (r"\s+that contains the hexagon\b", ""),
    (r"\b(?:the\s+)?hexagon[’']s\s+", "the "),
    (r"\bShare of the hexagon\b", "Share of the area"),
    (r"\bArea of the hexagon\s+", "Area "),
    (r"\s+(?:living|located|run|lies)\s+(?:in|inside|within)\s+the\s+hexagon\b", ""),
    (r"\s+(?:in|inside|within)\s+the\s+hexagon\b", ""),
    (r"\bmapped places of all kinds mapped\b", "places of all kinds mapped"),   # the guide's doubled 'mapped'
    (r"\bhouseholds living in a village that has\b", "households whose village has"),   # same meaning, shorter
    (r"\bNumber of Solar\b", "Number of solar"),
]
# trailing parentheticals that stay on a shortened label (family, period, edition, unit of the value)
_KEEP_TAIL = re.compile(r"\s*\((?:voter area|financial year|monthly rent|Census \d{4}|(?:19|20)\d{2}(?: layer)?|"
                        r"[^(),]{1,24} layer|coast|urban|state owned|quarterly)\)$")
# a comma that starts a clause (not one inside a list "a, b and c")
_CLAUSE = re.compile(r",\s+(?=(?:not|which|whose|where|as|from|for example|including|excluding|shared|that|with|"
                     r"counted|recorded|measured|estimated)\b)|;\s+|:\s+")


def neutral(lab, categorical=False):
    """The label without hexagon wording (it reads right for a hexagon and for a unit total) and, for a
    categorical series, without its list of categories. Nothing else is cut."""
    if categorical:
        lab = re.sub(r"\s*\([^()]*\bor\b[^()]*\)(?=( \(voter area\))?$)", "", lab)
    for p, r in _HEX:
        lab = re.sub(p, r, lab)
    lab = re.sub(r"\s+([,:;)])", r"\1", lab)
    lab = re.sub(r"\s{2,}", " ", lab).strip(" ,;:")
    return lab[:1].upper() + lab[1:] if lab else lab


def short_label(lab, shared_prefixes=(), categorical=False):
    """A label fit for the variable menu. Hexagon wording and a categorical series' list of categories go
    (neutral); a label still over LABEL_MAX characters loses, in turn: the part before or after a colon (the part
    after it when the part before is shared by the group's labels, else the part before it), whole parentheticals
    that list examples (never a part of a list), then other inner parentheticals, then a trailing clause (', not
    counting ...', '; ...'). Short trailing tags ((voter area), (financial year), (monthly rent), (Census 2011),
    (2020), (2026 layer)) always stay. A label that cannot be shortened at a whole clause stays complete."""
    lab = neutral(lab, categorical)
    if ": " in lab and lab.split(": ", 1)[0] in shared_prefixes:   # the group's common heading: drop it on every label
        post = lab.split(": ", 1)[1]
        lab = post[:1].upper() + post[1:]
    if len(lab) <= LABEL_MAX:
        return lab
    tail = ""
    while True:
        m = _KEEP_TAIL.search(lab)
        if not m:
            break
        tail, lab = m.group(0) + tail, lab[: m.start()]
    room = LABEL_MAX - len(tail)
    core = lab
    if len(core) > room and ": " in core:
        pre, post = core.split(": ", 1)
        core = (post[:1].upper() + post[1:]) if pre in shared_prefixes else pre
    if len(core) > room:   # parentheticals that list or give examples, whole
        core = re.sub(r"\s*\((?:[^()]*,[^()]*|[^()]*\bfor example\b[^()]*)\)", "", core)
    while len(core) > room:   # other inner parentheticals, longest first
        ps = re.findall(r"\s*\([^()]*\)", core)
        if not ps:
            break
        core = core.replace(max(ps, key=len), "", 1)
    if len(core) > room:   # end at a whole clause
        cuts = [m.start() for m in _CLAUSE.finditer(core) if m.start() >= 25]
        fit = [c for c in cuts if c <= room]
        if fit or cuts:
            core = core[: (fit[-1] if fit else cuts[0])]
    core = re.sub(r"\s{2,}", " ", core).strip(" ,;:")
    return core + tail


def house_label(label, house):
    """An election label with its house: 'X (voter area)' -> 'X (Assembly, voter area)', 'X' -> 'X (Assembly)'.
    Assembly and Lok Sabha series share their guide wording; the house tells them apart in search and in lists."""
    fam = " (voter area)"
    if label.endswith(fam):
        return f"{label[: -len(fam)]} ({house}, voter area)"
    return f"{label} ({house})"


def method_of(text):
    t = str(text or "").lower()
    if "copied" in t:
        return "copied from a larger area"
    if t.startswith("estimated"):
        return "estimated"
    if t.startswith("direct"):
        return "direct"
    return ""


def read_dashboard_layer(path):
    """A dashboard layer file: 'Z85:<bytes>:<Z85 text>' of gzipped JSON {q, cols, f: [[attrs..., rings]]}, rings
    as delta-coded (lat, lng) * q."""
    t = Path(path).read_text(encoding="ascii").strip()
    if not t.startswith("Z85:"):
        raise ValueError(f"{path}: not a Z85 layer file")
    alpha = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#"
    dec = {c: i for i, c in enumerate(alpha)}
    j = t.index(":", 4)
    n, s = int(t[4:j]), t[j + 1:]
    out = bytearray()
    for i in range(0, len(s), 5):
        v = 0
        for ch in s[i:i + 5]:
            v = v * 85 + dec[ch]
        out += v.to_bytes(4, "big")
    return json.loads(gzip.decompress(bytes(out[:n])))


def layer_geometries(d):
    """[(attrs dict, geometry)]: each feature's rings combined even-odd (holes and separate parts alike)."""
    import shapely
    q, cols = d["q"], d["cols"]
    out = []
    for f in d["f"]:
        geom = None
        for r in f[-1]:
            a = np.cumsum(np.asarray(r, dtype="float64").reshape(-1, 2), axis=0) / q   # (lat, lng)
            if len(a) < 3:
                continue
            p = shapely.make_valid(shapely.Polygon(a[:, ::-1]))
            geom = p if geom is None else shapely.make_valid(geom.symmetric_difference(p))
        if geom is not None and geom.geom_type not in ("Polygon", "MultiPolygon"):   # only the areas (no stray lines)
            parts = [g for g in getattr(geom, "geoms", [geom]) if g.geom_type in ("Polygon", "MultiPolygon")]
            geom = shapely.unary_union(parts) if parts else None
        out.append((dict(zip(cols, f[:-1])), geom))
    return out


def _file_sig(paths):
    h = hashlib.blake2b(digest_size=8)
    for p in paths:
        h.update(Path(p).read_bytes())
    return h.hexdigest()


# ------------------------------------------------------------------------------------------------
# Per-resolution context: the index, the source files aligned to it, the by-AC rows
# ------------------------------------------------------------------------------------------------

class Res:
    def __init__(self, poc, res, order, ids):
        self.poc, self.res, self.order, self.ids = poc, res, order, ids
        self.n = len(order)
        self.al = hexes.Aligner(order)
        self._pf, self._pos, self._area, self._byac, self._agg = {}, {}, None, None, None

    def pf(self, ds):
        if ds not in self._pf:
            self._pf[ds] = pq.ParquetFile(self.poc.path(ds, "hex", self.res))
        return self._pf[ds]

    def has(self, ds):
        return self.poc.path(ds, "hex", self.res).exists()

    def pos(self, ds):
        if ds not in self._pos:
            h = self.pf(ds).read(columns=["h3_index"]).column(0).to_numpy(zero_copy_only=False)
            self._pos[ds] = self.al.positions(hexes.h3_to_u64(h))
        return self._pos[ds]

    def read(self, ds, cols):
        """{column: values in index order} (float64 with NaN, or object for text columns)."""
        t = self.pf(ds).read(columns=list(cols))
        pos = self.pos(ds)
        ok = pos >= 0
        out = {}
        for c in cols:
            a = t.column(c).to_numpy(zero_copy_only=False)
            if a.dtype == object:
                o = np.full(self.n, None, dtype=object)
            else:
                a = a.astype("float64")
                o = np.full(self.n, np.nan)
            o[pos[ok]] = a[ok]
            out[c] = o
        return out

    @property
    def area(self):
        """km² of every cell (index order)."""
        if self._area is None:
            import h3
            self._area = np.array([h3.cell_area(format(int(x), "x"), unit="km^2") for x in self.order])
        return self._area

    def byac(self):
        """By-AC rows of this resolution: (cell position, AC unit id, hexagon_share_in_ac, overlap km²)."""
        if self._byac is None:
            path = next((p for p in (self.poc.path(ds, "by_ac", self.res) for ds in self.poc.datasets) if p and p.exists()), None)
            if path is None:
                raise FileNotFoundError(f"no by-AC file at H{self.res}")
            cols = pq.ParquetFile(path).schema_arrow.names
            share = next(c for c in cols if c.startswith("hexagon_share_in_ac"))
            over = next(c for c in cols if c.startswith("overlap_area"))
            t = pq.read_table(path, columns=["h3_index", "ac_no", share, over]).to_pandas()
            pos = self.al.positions(hexes.h3_to_u64(t.h3_index.to_numpy()))
            ac = t.ac_no.map(self.poc.ac_id_by_no).fillna(-1).astype(int).to_numpy()
            ok = (pos >= 0) & (ac >= 0)
            self.poc.note_byac(self.res, int((pos < 0).sum()), int((ac < 0).sum()))
            self._byac = (pos[ok], ac[ok], t[share].to_numpy("float64")[ok], t[over].to_numpy("float64")[ok])
        return self._byac

    def agg(self):
        if self._agg is None:
            self._agg = UnitAgg(self)
        return self._agg


class UnitAgg:
    """Unit values from one resolution's cells (raw floats; NaN = no value)."""

    def __init__(self, R):
        p = R.poc
        self.n = {lvl: len(p.units[lvl]) for lvl in LEVELS}
        self.rp, self.ra, self.rs, self.ro = R.byac()
        self.ac_pc = np.array([u["pc"] for u in p.units["ac"]], dtype=int)
        self.rpc = self.ac_pc[self.ra]
        self.cd = R.ids["d"].astype(int)
        self.ca = R.ids["a"].astype(int)
        self.cp = R.ids["p"].astype(int)
        self.area = R.area
        # sums: a cell with no by-AC row (offshore, past the outlines) goes whole to its own AC, so that the ACs of a
        # count add up to the state
        orphan = np.setdiff1d(np.flatnonzero(self.ca >= 0), self.rp)
        self.sp = np.concatenate([self.rp, orphan])
        self.sa = np.concatenate([self.ra, self.ca[orphan]])
        self.ss = np.concatenate([self.rs, np.ones(len(orphan))])

    def _bin(self, g, w, n):
        return np.bincount(g, weights=w, minlength=n)[:n]

    def sums(self, v, na=None):
        """Unit sums of a count. A cell's value is split over its ACs by its shares in them, normalised to add up to 1
        (a coastal or border cell's shares fall short of 1 by the sea or the land outside: its points would be lost),
        so the ACs add up to the state. na (AC ids, an election's ACs with no booth data): masked first, then
        aggregated: their cells are left out of every level (they are NA on the map), their shares of other cells go
        to the cells' other ACs, and their AC values are NA."""
        v = np.asarray(v, dtype="float64")
        if na is not None and len(na):
            v = np.where(np.isin(self.ca, na), np.nan, v)
        fin = np.isfinite(v)
        rv = v[self.sp]
        keep = np.isfinite(rv) & (self.ss > 0)
        if na is not None and len(na):
            keep &= ~np.isin(self.sa, na)
        w = np.where(keep, self.ss, 0.0)
        tot = np.bincount(self.sp, weights=w, minlength=len(v))[self.sp]
        share = np.where(keep & (tot > 0), w / np.where(tot > 0, tot, 1.0), 0.0)
        nac = self.n["ac"]
        ac = self._bin(self.sa[keep], rv[keep] * share[keep], nac)
        acn = np.bincount(self.sa[keep], minlength=nac)[:nac]
        ac = np.where(acn > 0, ac, np.nan)
        if na is not None and len(na):
            ac[np.asarray(na, dtype=int)] = np.nan
        okac = np.isfinite(ac) & (self.ac_pc >= 0)
        npc = self.n["pc"]
        pc = self._bin(self.ac_pc[okac], ac[okac], npc)
        pcn = np.bincount(self.ac_pc[okac], minlength=npc)[:npc]
        pc = np.where(pcn > 0, pc, np.nan)
        m = fin & (self.cd >= 0)
        nd = self.n["district"]
        d = self._bin(self.cd[m], v[m], nd)
        dn = np.bincount(self.cd[m], minlength=nd)[:nd]
        d = np.where(dn > 0, d, np.nan)
        s = np.array([v[fin].sum() if fin.any() else np.nan])
        return {"state": s, "district": d, "pc": pc, "ac": ac}

    def wmean(self, v):
        v = np.asarray(v, dtype="float64")
        rv = v[self.rp]
        rf = np.isfinite(rv) & (self.ro > 0)
        out = {}
        for lvl, g in (("ac", self.ra), ("pc", self.rpc)):
            n = self.n[lvl]
            ok = rf & (g >= 0)
            sw = self._bin(g[ok], rv[ok] * self.ro[ok], n)
            w = self._bin(g[ok], self.ro[ok], n)
            with np.errstate(invalid="ignore", divide="ignore"):
                out[lvl] = np.where(w > 0, sw / w, np.nan)
        fin = np.isfinite(v)
        m = fin & (self.cd >= 0)
        nd = self.n["district"]
        sw = self._bin(self.cd[m], v[m] * self.area[m], nd)
        w = self._bin(self.cd[m], self.area[m], nd)
        with np.errstate(invalid="ignore", divide="ignore"):
            out["district"] = np.where(w > 0, sw / w, np.nan)
        a = self.area[fin]
        out["state"] = np.array([(v[fin] * a).sum() / a.sum() if fin.any() else np.nan])
        return out

    def medians(self, v):
        """Median of the cells with a value in each unit (a cell in the unit holding its centre)."""
        v = np.asarray(v, dtype="float64")
        fin = np.isfinite(v)
        out = {"state": np.array([np.median(v[fin]) if fin.any() else np.nan])}
        for lvl, g in (("ac", self.ca), ("pc", self.cp), ("district", self.cd)):
            ok = fin & (g >= 0)
            s = pd.Series(v[ok]).groupby(g[ok]).median()
            a = np.full(self.n[lvl], np.nan)
            a[s.index.to_numpy()] = s.to_numpy()
            out[lvl] = a
        return out


# ------------------------------------------------------------------------------------------------
# A variable: a catalog.Series plus what the builder needs to fill it
# ------------------------------------------------------------------------------------------------

class Var:
    def __init__(self, s, ds, kind, **kw):
        self.s = s                    # catalog.Series (id, group, label, cols {period: column}, res_years, ...)
        self.ds = ds                  # politics | economy | india
        self.kind = kind              # count | mean | median | ratio | cat
        self.rule = kw.get("rule")    # ratio/categorical recompute rule
        self.pct100 = kw.get("pct100", False)   # source in % (0-100): published as a share (0-1)
        self.house = kw.get("house")
        self.rank = kw.get("rank", 3)
        self.order = kw.get("order", 0)
        self.extra = kw.get("extra", {})       # audit, method, source, theme (+ by year)
        self.india = kw.get("india", {})       # period -> India Hex series id (borrowed years)
        self.codes = kw.get("codes", {})       # categorical: normalised text -> code
        self.calc = kw.get("calc")             # derived series (Poc.derived): year -> how its hexagons are worked out

    @property
    def id(self):
        return self.s.id


# ------------------------------------------------------------------------------------------------
# The builder
# ------------------------------------------------------------------------------------------------

class Poc:
    def __init__(self, cfg_path, res=None, only=None):
        self.t0 = time.time()
        self.cfg = C.load_config(cfg_path)
        cfg = self.cfg
        self.root = C.ROOT
        if C.SITE.resolve() == (C.ROOT / "site").resolve() or not cfg.get("env"):
            raise ValueError("the settings need `output` (the environment's own folder, not site/) and `env`")
        self.out, self.data = C.SITE, C.DATA
        self.india_cfg = C.load_config(self.root / cfg.get("india_config", "india_hex.yaml"))
        for k in ("hex", "boundaries", "palettes", "basemaps", "overlays", "features", "ui"):
            cfg.setdefault(k, self.india_cfg.get(k))
        cfg["hex"] = {k: v for k, v in cfg["hex"].items() if k != "res_base"}   # India's own data sites never apply here
        self.india_site = self.root / cfg.get("india_site", "site")
        self.state_key, self.state_code = cfg["state"]["key"], cfg["state"]["code"]
        self.src = Path(cfg["sources"]["root"])
        self.datasets = [d for d in ("politics", "economy") if (cfg["sources"].get(d) or {}).get("hex")
                         and self.path(d, "hex", 8).exists()]
        if "politics" not in self.datasets:
            raise FileNotFoundError(f"no political H8 file: {self.path('politics', 'hex', 8)}")
        self.all_res = sorted(self.cfg["hex"]["resolutions"], reverse=True)
        self.res = sorted(res or self.all_res, reverse=True)
        self.only = set(only) if only else None
        self.state_path = self.out.parent / f".{cfg['env']}_state.json"
        try:
            self.st = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.st = {}
        for k in ("q", "bins", "breaks", "totals", "agree"):
            self.st.setdefault(k, {})
        self.rep = {"checks": {}, "notes": [], "byac_dropped": {}}
        self.ctx = {}
        self._sum_cache = {}
        self._india = None
        self._off, self._cov, self._ppos, self._child, self._acd = {}, {}, {}, {}, None
        self.unit_na = {}

    # ---- paths ---------------------------------------------------------------------------------
    def path(self, ds, what, res=None):
        t = (self.cfg["sources"].get(ds) or {}).get(what)
        if not t:
            return None
        p = Path(t.format(res=res))
        return p if p.is_absolute() else self.src / p

    def note_byac(self, res, no_cell, no_ac):
        self.rep["byac_dropped"][f"h{res}"] = {"rows_without_cell": no_cell, "rows_without_ac": no_ac}

    # ---- the guides --------------------------------------------------------------------------------
    def read_guides(self):
        self.guide, self.kindof, self.audit, self.coverage, self.credits, self.consist = {}, {}, {}, {}, [], {}
        for ds in self.datasets:
            g = self.path(ds, "guide")
            for r in _sheet(g, "Variables"):
                if r.get("Variable Name"):
                    self.guide[str(r["Variable Name"]).strip()] = r
            for r in _sheet(g, "Consistency"):
                if r.get("Variable Name"):
                    name = str(r["Variable Name"]).strip()
                    self.kindof[name] = str(r.get("Kind of value") or "")
                    tot = {k.lower(): v for k, v in r.items() if k.lower().startswith("total h")}
                    self.consist[name] = {"h7": tot.get("total h7 vs h8 (%)"), "h6": tot.get("total h6 vs h8 (%)")}
            for r in _sheet(g, "Sources", key="Source"):   # the credit line: every external source (not the team's own work)
                lic = str(r.get("Licence") or "").strip().lower()
                if r.get("Source") and lic != "internal" and str(r["Source"]).strip() not in self.credits:
                    self.credits.append(str(r["Source"]).strip())
            if ds == "politics":
                for r in _sheet(g, "Coverage by AC", key="AC number"):
                    try:
                        no = int(r["AC number"])
                    except (TypeError, ValueError):
                        continue
                    for k, v in r.items():
                        m = re.match(r"^((?:19|20)\d{2}) votes placed", str(k))
                        if m:
                            self.coverage.setdefault(int(m.group(1)), {})[no] = v
            for r in _sheet(self.path(ds, "audit"), "Variables"):
                if r.get("Variable Name"):
                    self.audit[str(r["Variable Name"]).strip()] = r

    # ---- catalogue -------------------------------------------------------------------------------
    def columns(self, ds):
        """{column: (arrow type string, set of resolutions)} of a dataset's per-hexagon files."""
        out = {}
        for res in self.all_res:
            p = self.path(ds, "hex", res)
            if p and p.exists():
                s = pq.ParquetFile(p).schema_arrow
                for n, t in zip(s.names, s.types):
                    out.setdefault(n, [str(t), set()])[1].add(res)
        return out

    def is_ident(self, col):
        g = self.guide.get(col) or {}
        return str(g.get("Hexagon value is") or "").strip().lower() == "identifier" or col.split(" (")[0] in (
            "h3_index", "h3_resolution", "hexagon_centre_lat", "hexagon_centre_lng", "main_ac_no", "main_ac_name",
            "main_ac_share_of_hexagon", "district_of_hexagon_centre", "pin_code_of_hexagon_centre", "ac_no",
            "ac_name", "overlap_area", "hexagon_share_in_ac", "ac_share")

    def meta(self, col):
        """(verdict, theme, method, source, definition) of one column from the audit and the guide."""
        g, a = self.guide.get(col) or {}, self.audit.get(col) or {}
        return (str(a.get("Verdict") or "").strip(), str(a.get("Theme") or "").strip(),
                method_of(g.get("Hexagon value is") or a.get("Hexagon value is")),
                str(g.get("Source") or a.get("Source") or "").strip(), g.get("Variable Definition") or a.get("Variable Definition"))

    def kind_from(self, col, unit, name):
        k = self.kindof.get(col, "").lower()
        if "median" in name:
            return "median"
        if k.startswith("adds up"):
            return "count"
        if k.startswith("not additive"):
            return "mean"
        return "count" if unit in COUNT_UNITS else "mean"

    def catalogue(self):
        houses = self.cfg.get("houses") or {"ae": {"label": "Assembly", "results": "VS"}, "ge": {"label": "Lok Sabha", "results": "LS"}}
        self.houses = houses
        rx = re.compile(rf"^({'|'.join(map(re.escape, houses))})(\d{{4}})_(.+?)(?: \((.*)\))?$")
        self.vars, self.unmatched = [], {"no_guide": [], "no_audit": []}
        pol = self.columns("politics")
        self.pol_cols = pol
        meas = defaultdict(dict)        # (house, measure) -> {year: column}
        self.colof = {}                  # (house, year, measure) -> column
        units = {}
        for col, (typ, rs) in pol.items():
            m = rx.match(col)
            if not m:
                continue
            h, y, mea, unit = m.group(1), int(m.group(2)), m.group(3), m.group(4) or ""
            meas[(h, mea)][y] = col
            self.colof[(h, y, mea)] = col
            units[(h, mea)] = unit
        self.elections = sorted({(h, y) for (h, y, _) in self.colof}, key=lambda e: (e[1], e[0]))
        # parties: p with both {p}_votes{sfx} and {p}_vote_share{sfx}; booth parties from booths_won_{p}
        self.parties = {}
        for (h, mea) in meas:
            m = re.match(r"^(.+)_vote_share(_area_est)?$", mea)
            if m and (h, f"{m.group(1)}_votes{m.group(2) or ''}") in meas:
                self.parties.setdefault((h, m.group(2) or ""), []).append(m.group(1))
        file_order = {c: i for i, c in enumerate(pol)}
        for k in self.parties:
            self.parties[k].sort(key=lambda p: file_order[self.first_col(meas[(k[0], f"{p}_votes{k[1]}")])])
        self.booth_parties = {h: sorted((mea[len("booths_won_"):] for (hh, mea) in meas if hh == h and mea.startswith("booths_won_")),
                                        key=lambda p: file_order[self.first_col(meas[(h, f'booths_won_{p}')])]) for h in houses}
        for (h, mea), cols in meas.items():
            self.vars.append(self.political_var(h, mea, cols, units[(h, mea)], pol, file_order))
        if "economy" in self.datasets:
            eco = self.columns("economy")
            eorder = {c: i for i, c in enumerate(eco)}
            for base, cols, unit, ed in self.economy_groups(eco):
                self.vars.append(self.economy_var(base, cols, unit, eco, eorder, ed))
        pre = Counter((v.s.group, v.s.label.split(": ", 1)[0]) for v in self.vars if ": " in v.s.label)
        for v in self.vars:   # menu labels (India Hex layers keep their own); a shortened label's full text -> definition
            shared = {p for (g, p), n in pre.items() if g == v.s.group and n >= 3}
            full = v.s.label
            v.s.label = short_label(full, shared, v.kind == "cat")
            if v.s.label != neutral(full, v.kind == "cat"):
                v.extra["definition"] = full
            if getattr(v, "tag", None):   # the edition, on the label (CCDI 2001-02 and 2015-16 vs 2018-19: two scales)
                v.s.label += f" ({v.tag})"
        self.derived()
        for v in self.vars:   # the house on every election label (Assembly and Lok Sabha series share the guide's wording)
            if v.ds == "politics" and v.house:
                v.s.label = house_label(v.s.label, self.houses[v.house]["label"])
        self.borrow()
        for v in self.vars:
            ov = (self.cfg.get("variables") or {}).get("overrides", {}).get(v.id) or {}
            for k, val in ov.items():
                setattr(v.s, k, val)
            aka = ((self.cfg.get("variables") or {}).get("aka") or {}).get(v.id)
            if aka:   # India Hex's label and id for the same series: the explorer's search finds it by them (s.aka)
                v.extra["aka"] = list(aka)
        self.vars.sort(key=lambda v: (v.rank, v.order))
        ids = Counter(v.id for v in self.vars)
        dup = [i for i, n in ids.items() if n > 1]
        if dup:
            raise ValueError(f"duplicate variable ids: {dup}")
        self.apply_labels()

    def apply_labels(self):
        """The names the site shows (yaml variables.labels): a UTF-8 CSV id,label,group,menu_sub with one row per
        series, so a variable is renamed by editing one cell. A row's label, group and, for an election series, the
        sub-list of its house (menu_sub: '' = the house's own list) replace the generated ones; an empty cell keeps
        the generated value. Ids and data never change. The generated label stays findable: it goes into aka (with
        India Hex's label and id) and, as the long text, into definition (India Hex layers keep India's note). Row
        order is menu order: groups in order of first appearance (config.groups), series in row order; series
        without a row follow, with their generated names. Rows naming no series are reported, never matched to
        another id (build_report checks.labels)."""
        spec = (self.cfg.get("variables") or {}).get("labels")
        self.label_rep = None
        if not spec:
            return
        path = Path(spec) if Path(spec).is_absolute() else self.root / spec
        with path.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        need = {"id", "label", "group", "menu_sub"}
        if rows and not need <= set(rows[0]):
            raise ValueError(f"{path.name}: columns {sorted(need)} needed, found {sorted(rows[0])}")
        clean = lambda x: " ".join(str(x or "").split())
        by_id = {v.id: v for v in self.vars}
        pos, unknown, twice, ignored, renamed = {}, [], [], [], 0
        for i, r in enumerate(rows):
            vid = clean(r.get("id"))
            if not vid:
                continue
            if vid in pos:
                twice.append(vid)
                continue
            if vid not in by_id:
                unknown.append(vid)
                continue
            pos[vid] = i
            v = by_id[vid]
            lab, grp, sub = clean(r.get("label")), clean(r.get("group")), clean(r.get("menu_sub"))
            old = v.s.label
            if lab and lab != old:
                if v.ds != "india" and not v.extra.get("definition"):
                    v.extra["definition"] = old
                aka = [old] + list(v.extra.get("aka") or [])
                aka = [a for a in dict.fromkeys(aka) if str(a).casefold() != lab.casefold()]
                if aka:
                    v.extra["aka"] = aka
                v.s.label = lab
                renamed += 1
            if grp:
                v.s.group = grp
            if v.ds == "politics" and v.house:
                v.s.menu = ["Elections", self.cfg["scope_name"], self.houses[v.house]["label"]] + ([sub] if sub else [])
            elif sub:
                ignored.append(vid)
        self.vars.sort(key=lambda v: pos.get(v.id, len(rows)))   # stable: series without a row keep their order
        groups = defaultdict(list)
        for v in self.vars:
            groups[(v.s.group, v.s.label)].append(v.id)
        self.label_rep = {
            "table": str(spec), "rows": len(rows), "series_renamed": renamed,
            "series_without_row": [v.id for v in self.vars if v.id not in pos],
            "rows_without_series": unknown, "rows_twice": twice, "menu_sub_ignored_not_election": ignored,
            "labels_over_max": {v.id: v.s.label for v in self.vars if len(v.s.label) > LABEL_SHOW_MAX},
            "same_label_in_group": {f"{g} | {lab}": ids for (g, lab), ids in groups.items() if len(ids) > 1},
            "longest_label": max((v.s.label for v in self.vars), key=len, default=""),
        }
        for k in ("series_without_row", "rows_without_series", "rows_twice", "labels_over_max", "same_label_in_group"):
            if self.label_rep[k]:
                log(f"labels: {k}: {self.label_rep[k] if len(self.label_rep[k]) < 20 else len(self.label_rep[k])}")

    @staticmethod
    def first_col(cols):
        return cols[min(cols, key=lambda y: (y is None, y or 0))]

    def political_var(self, h, mea, cols, unit, pol, file_order):
        hl = self.houses[h]["label"]
        years = sorted(cols)
        verdicts, themes, methods, sources = {}, [], [], []
        for y in years:
            vd, th, me, so, _ = self.meta(cols[y])
            verdicts[y] = vd
            themes.append(th)
            methods.append(me)
            sources.append(so)
            if cols[y] not in self.guide:
                self.unmatched["no_guide"].append(cols[y])
            if cols[y] not in self.audit:
                self.unmatched["no_audit"].append(cols[y])
        theme = next((t for t in themes if t), "")
        sfx = "_area_est" if mea.endswith("_area_est") else ""
        core = mea[: -len(sfx)] if sfx else mea
        if not theme:   # no audit: a theme from the name
            theme = ("Electors by group" if re.search(r"_electors_est$", core) and core != "electors_est" else
                     "Booths" if core.startswith(("booths", "winner_by_booths")) else "Votes and results") + (" (voter area)" if sfx else " (booth location)")
        elect_group = theme.lower().startswith("electors by group")
        rank = 2 if elect_group else (0 if sfx or "voter area" in theme.lower() else 1)
        typ = pol[cols[years[-1]]][0]
        latest = cols[years[-1]]
        _, _, _, _, defn = self.meta(latest)
        label = label_from(defn, [str(years[-1])], catalog._humanise(mea))
        s = catalog.Series(id=f"{h}_{mea}", dataset="politics", group=f"{hl} · {theme}", file="", cols=dict(cols))
        catalog._infer(s, mea)
        s.label = label
        s.states = [self.state_key]
        subs = self.cfg.get("menu_subs") or {}
        s.menu = ["Elections", self.cfg["scope_name"], hl] + ([] if rank == 0 else [subs.get("electors" if rank == 2 else "booth",
                                                                                            "Electors by group" if rank == 2 else "Votes by booth location")])
        s.res_years = {r: [y for y in years if r in pol[cols[y]][1]] for r in self.all_res}
        s.res_years = {r: ys for r, ys in s.res_years.items() if ys}
        kw = dict(house=h, rank=rank, extra={"audit": _worst(verdicts.values()) or "Use with care",
                                            "method": next((m for m in methods if m), "direct"),
                                            "source": next((x for x in sources if x), ""), "theme": theme})
        if len(set(v for v in verdicts.values() if v)) > 1:
            kw["extra"]["audit_by_year"] = {str(y): v for y, v in verdicts.items()}
        # order inside a menu list: winner, shares, margin, turnout, votes, electors, booths, then file order
        parties = self.parties.get((h, sfx), [])
        pri = [("winner_by_votes", 0), ("vote_share", 1), ("margin_pct", 2), ("turnout_pct_est", 3), ("total_votes", 4),
               ("_votes", 5), ("margin_votes", 6), ("electors_est", 7), ("winner_by_booths", 8), ("booths", 9),
               ("booths_won_", 10), ("winner_by_booths_tie", 11)]
        p = next((i for k, i in pri if core == k or (k.startswith("_") and core.endswith(k)) or (k.endswith("_") and core.startswith(k))
                  or (k == "vote_share" and core.endswith("_vote_share"))), 20)
        kw["order"] = (0 if h == list(self.houses)[0] else 1) * 1e6 + p * 1e4 + file_order[cols[years[0]]]
        m = re.match(r"^(.+)_vote_share$", core)
        if typ in ("string", "large_string"):
            kw.update(self.categorical(s, h, core, sfx, cols, years))
            return Var(s, "politics", "cat", **kw)
        if m and m.group(1) in parties:
            party = m.group(1)
            s.format, s.agg, s.density, s.ramp = "pct", "mean", False, self.party_ramp(party)
            return Var(s, "politics", "ratio", rule={"t": "share", "num": f"{party}_votes{sfx}", "den": f"total_votes{sfx}"}, pct100=unit == "%", **kw)
        if core == "turnout_pct_est":
            s.format, s.agg, s.density, s.ramp = "pct", "mean", False, "viridis"
            return Var(s, "politics", "ratio", rule={"t": "share", "num": f"total_votes{sfx}", "den": f"electors_est{sfx}"}, pct100=unit == "%", **kw)
        if core in ("margin_votes", "margin_pct") and parties:
            pct = core == "margin_pct"
            # a margin in votes is a per-hexagon count (it grows with the cell): styled as India's counts (sum, density),
            # so the legend holds across resolutions
            s.format, s.agg, s.density, s.ramp = ("pct", "mean", False, "viridis") if pct else ("int", "sum", True, "viridis")
            s.unit = "" if pct else UNIT_SHOW.get(unit, unit)
            return Var(s, "politics", "ratio", rule={"t": "margin", "pct": pct, "sfx": sfx}, pct100=pct and unit == "%", **kw)
        kind = self.kind_from(cols[years[-1]], unit, mea)
        self.style(s, kind, unit, mea)
        if kind == "count" and "electors" in core:
            s.ramp = "purples"
        if core.startswith("booths"):
            s.ramp = "purples"
            s.unit = "booths"
        return Var(s, "politics", kind, pct100=unit == "%", **kw)

    def party_label(self, code):
        n = norm(code)
        if n in OTHERS:
            return "Others"
        if n == "nota":
            return "NOTA"
        for k in list(results.PALETTE) + list(self._party_names()):
            if norm(k) == n:
                return k
        return code.upper()

    def _party_names(self):
        if not hasattr(self, "_pnames"):
            try:
                self._pnames = json.loads((Path(self.cfg["results"]["root"]) / "parties.json").read_text(encoding="utf-8"))["parties"]
            except (OSError, ValueError, KeyError, TypeError):
                self._pnames = {}
        return self._pnames

    def party_colour(self, code):
        lab = self.party_label(code)
        if lab in ("Others", "NOTA"):
            return results.GREY
        return results.PALETTE.get(lab) or (self._party_names().get(lab) or {}).get("colour") or results.GREY

    def party_ramp(self, code):
        lab = self.party_label(code)
        return "greys" if lab in ("Others", "NOTA") else results.RAMP.get(self.party_colour(code), "purples")

    def categorical(self, s, h, core, sfx, cols, years):
        """Text columns: winners (categories = the parties, in column order) or other text (categories = values)."""
        if core.startswith("winner_by_booths") and not core.endswith("_tie"):
            parties, rule = self.booth_parties.get(h, []), {"t": "winner", "of": "booths_won_{p}", "sfx": ""}
        elif core.startswith("winner_by_votes"):
            parties = [p for p in self.parties.get((h, sfx), []) if p not in NOT_A_PARTY]
            rule = {"t": "winner", "of": "{p}_votes" + sfx, "sfx": sfx}
        else:
            parties, rule = None, None
        if parties is not None:
            cats = [{"id": p, "label": self.party_label(p), "color": self.party_colour(p), "years": years} for p in parties]
        else:
            vals = Counter()
            for r in self.all_res[-1:]:
                t = pq.read_table(self.path("politics", "hex", r), columns=[cols[y] for y in years])
                for c in t.column_names:
                    vals.update(x for x in t.column(c).to_pylist() if x is not None)
            vs = sorted(vals, key=lambda x: (norm(x) not in ("yes", "true"), x))
            cats = [{"id": norm(x) or "x", "label": str(x), "color": CAT_COLOURS[i % len(CAT_COLOURS)], "years": years} for i, x in enumerate(vs)]
            if core.endswith("_tie") and {c["id"] for c in cats} <= {"yes", "no"}:
                base = core[: -len("_tie")]
                bp = self.booth_parties.get(h, []) if base == "winner_by_booths" else [p for p in self.parties.get((h, sfx), []) if p not in NOT_A_PARTY]
                of = "booths_won_{p}" if base == "winner_by_booths" else "{p}_votes" + sfx
                rule = {"t": "tie", "of": of, "parties": bp, "sfx": sfx}
        codes = {}
        for i, c in enumerate(cats):
            codes[norm(c["id"])] = i
            codes.setdefault(norm(c["label"]), i)
        s.type, s.categories, s.dtype, s.format, s.agg, s.density, s.ramp = "categorical", cats, "u8", "cat", "lead", False, "cat"
        if rule and rule["t"] == "winner":
            rule["parties"] = parties
        return {"rule": rule, "codes": codes}

    def style(self, s, kind, unit, name):
        """Format, aggregation, ramp and unit from the kind of value and the unit (India's inference as the base)."""
        if kind == "count":   # whole numbers, except amounts that are small in one hexagon (km², ₹ lakh, ₹ crore)
            s.format, s.agg, s.density = {"sq km": "dec2", "Rs lakh": "dec1", "Rs crore": "dec2"}.get(unit, "int"), "sum", True
            if s.ramp in ("ylgn", "magma", "viridis"):
                s.ramp = "ylorrd"
        elif kind == "median":
            s.format, s.agg, s.density = ("inr" if unit.startswith("Rs") else "dec1"), "median", False
            s.ramp = "viridis"
        else:
            s.agg, s.density = "mean", False
            if unit in ("%", "share 0 to 1", "change in share"):
                s.format = "pct"
                if s.ramp not in ("rdbu",):
                    s.ramp = "ylgn"
            else:
                s.format = "dec2" if unit in ("index", "nW/cm2/sr", "Mbps") else "dec1"
                if s.ramp in ("ylorrd", "ylgn"):
                    s.ramp = "magma"
        if unit == "change in share" or "change" in name:
            s.ramp, s.diverging = "rdbu", True
        s.unit = UNIT_SHOW.get(unit, unit)

    @staticmethod
    def economy_period(name):
        """(base, period, kind): financial years (_2014_15 -> 2014), years (_2020), mid-name periods (ccdi_2001_x,
        ookla_x_2019q2_y -> YYYYMM, the quarter's first month); spans (_2012_2025) stay in the name."""
        m = re.match(r"^(.*)_((?:19|20)\d{2})_(\d{2})$", name)
        if m and int(m.group(3)) == (int(m.group(2)) + 1) % 100:
            return m.group(1), int(m.group(2)), "fy"
        m = re.match(r"^(.*)_((?:19|20)\d{2})$", name)
        if m and not re.search(r"_(?:19|20)\d{2}$", m.group(1)):
            return m.group(1), int(m.group(2)), "year"
        m = re.match(r"^(.*?)_((?:19|20)\d{2})(?:q([1-4]))?_(.+)$", name)
        if m and not re.match(r"^(?:19|20)\d{2}(?:_|$)", m.group(4)):
            y = int(m.group(2))
            return f"{m.group(1)}_{m.group(4)}", (y * 100 + 3 * int(m.group(3)) - 2) if m.group(3) else y, "mid"
        return name, None, None

    def is_vintage(self, col, year):
        """A year in a column name that dates the source layer ('(2026 layer)' in the guide), not a period."""
        d = str((self.guide.get(col) or {}).get("Variable Definition") or "")
        return bool(re.search(rf"\b{year}\s+(?:layer|vintage|snapshot)\b", d))

    def economy_groups(self, eco):
        """[(base, {period: column}, unit)] in file order."""
        groups, kinds, unit_of, first = defaultdict(dict), defaultdict(set), {}, {}
        for i, (col, (typ, rs)) in enumerate(eco.items()):
            if self.is_ident(col) or typ in ("string", "large_string"):
                continue
            m = re.match(r"^(.*?)(?: \(([^()]*)\))?$", col)
            name, unit = m.group(1), m.group(2) or ""
            base, per, kind = self.economy_period(name)
            if kind == "year" and self.is_vintage(col, per):   # kgis_anganwadis_2026: the 2026 layer, not a year
                per, kind = None, None
            if kind == "mid":
                groups[("mid", base)][per] = col
            else:
                groups[("n", base)][per] = col
            unit_of[col] = unit
            first.setdefault(base, i)
        out = []
        eds = self.cfg.get("editions") or []
        for (k, base), cols in groups.items():
            if k == "mid" and (len(cols) < 2 or ("n", base) in groups):   # a lone mid-name period stays in the name
                for per, col in cols.items():
                    out.append((col.split(" (")[0], {None: col}, unit_of[col], None))
                continue
            ed = next((e for e in eds if base.startswith(e["prefix"])), None)
            if ed:   # one column family on two scales (yaml `editions`): the later edition is a series of its own
                old = {p: c for p, c in cols.items() if p is not None and p < ed["from"]}
                new = {p: c for p, c in cols.items() if p is not None and p >= ed["from"]}
                if ed.get("min_values"):   # a sub-index with too few values to map is left out
                    for p, c in list(new.items()):
                        a = pq.read_table(self.path("economy", "hex", 8), columns=[c]).column(0).to_numpy(zero_copy_only=False).astype("float64")
                        nv = len(np.unique(a[np.isfinite(a) & ((a != 0) if ed.get("zero_na") else True)]))
                        if nv < ed["min_values"]:
                            self.rep["notes"].append(f"editions: {c} left out ({nv} distinct values)")
                            del new[p]
                if old:
                    out.append((base, old, unit_of[next(iter(old.values()))], {"tag": ed.get("before_tag")}))
                if new:
                    out.append((base + ed["suffix"], new, unit_of[next(iter(new.values()))], {"tag": ed.get("tag"), "zero_na": ed.get("zero_na", False)}))
                continue
            out.append((base, cols, unit_of[next(iter(cols.values()))], None))
        out.sort(key=lambda x: min(first.get(x[0], 0), *(first.get(self.economy_period(c.split(" (")[0])[0], 0) for c in x[1].values())))
        return out

    def economy_var(self, base, cols, unit, eco, eorder, ed=None):
        pers = sorted(cols, key=lambda p: (p is None, p or 0))
        verdicts, themes, methods, sources = {}, [], [], []
        for p in pers:
            vd, th, me, so, _ = self.meta(cols[p])
            verdicts[p] = vd
            themes.append(th)
            methods.append(me)
            sources.append(so)
            if cols[p] not in self.guide:
                self.unmatched["no_guide"].append(cols[p])
            if cols[p] not in self.audit:
                self.unmatched["no_audit"].append(cols[p])
        latest = cols[pers[-1]]
        g = self.guide.get(latest) or {}
        theme = next((t for t in themes if t), "") or str(g.get("Type of Variable") or "").strip() or "Economy"
        name = latest.split(" (")[0]
        tok = [] if pers[-1] is None else [str(pers[-1] // 100 if pers[-1] > 9999 else pers[-1])]
        label = label_from(self.meta(latest)[4], tok, catalog._humanise(base))
        s = catalog.Series(id=base, dataset="economy", group=theme, file="", cols=dict(cols))
        catalog._infer(s, base)
        kind = self.kind_from(latest, unit, name)
        self.style(s, kind, unit, name)
        s.label = label + (" (financial year)" if re.search(r"_(?:19|20)\d{2}_\d{2} \(", latest) else "")
        s.res_years = {r: [p for p in pers if r in eco[cols[p]][1]] for r in self.all_res}
        s.res_years = {r: ys for r, ys in s.res_years.items() if ys}
        extra = {"audit": _worst(verdicts.values()) or "Use with care", "method": next((m for m in methods if m), "direct"),
                 "source": next((x for x in sources if x), ""), "theme": theme}
        if len(set(v for v in verdicts.values() if v)) > 1:
            extra["audit_by_year"] = {str(p): v for p, v in verdicts.items()}
        if re.match(r"^ookla_", base) and all(p is not None and p > 9999 and p % 100 in (1, 4, 7, 10) for p in pers):
            extra["period"] = "quarter"   # YYYYMM = the quarter's first month: the app can show "Q2 2019" (s.period)
        v = Var(s, "economy", kind, pct100=unit == "%", rank=3, order=eorder[cols[pers[0]]], extra=extra)
        v.tag, v.zero_na = (ed or {}).get("tag"), (ed or {}).get("zero_na", False)   # an edition of a series (yaml `editions`)
        return v

    # ---- India Hex's election measures, worked out from the team's votes ----------------------------
    def derived(self):
        """India Hex's election measures for the state that the team's columns do not hold as such, worked out here
        from the team's own votes (never from India Hex's booth catchments), with India Hex's definitions, for both of
        the team's families (voter area: ids end in _area_est, like the team's columns; booth location):

          {h}_oth_share          Others vote share, incl. NOTA = (others + NOTA) / total votes   (India Hex ka_{h}_oth_share)
          {h}_<alliance>_share   an alliance's vote share, in the years it stood                (ka_ge_inc_jds_share, ...)
          {h}_bloc_margin_pp     first side's share − second side's share, in percentage points; a side is the party or
                                 the alliance it is in that year                                (ka_{h}_bloc_margin_pp)
          {h}_lead               the party or alliance with the most votes (Others incl. NOTA)  (ka_{h}_lead)
                                 only for a house with alliances: elsewhere the team's winner_by_votes is the same measure

        yaml `derived`: alliances {house: {year: {alliance id: [parties]}}} (the team's party codes) and margin_sides
        [first, second]. Hexagons are worked out from the team's per-hexagon shares (their NA kept) or votes (lead);
        units from the summed votes, like every POC ratio. Audit: the worst of the columns used."""
        spec = self.cfg.get("derived") or {}
        self.derived_ids = []
        if not spec:
            return
        by_id = {v.id: v for v in self.vars}
        blocs = {h: {int(y): bl for y, bl in ys.items()} for h, ys in (spec.get("alliances") or {}).items()}
        sides = spec.get("margin_sides") or []
        for (h, sfx), parties in sorted(self.parties.items()):
            col = lambda y, m: self.colof.get((h, y, f"{m}{sfx}"))
            years = sorted(y for (hh, y) in self.elections if hh == h and col(y, "total_votes"))
            named = [p for p in parties if p not in NOT_A_PARTY and norm(p) not in OTHERS]
            rest = [p for p in parties if p not in named]          # others and NOTA: India Hex's "Others (incl. NOTA)"
            hb = blocs.get(h, {})
            # (id, parties) of the party alone, or of the alliance it is in that year
            side = lambda p, y: next(((b, ps) for b, ps in hb.get(y, {}).items() if p in ps), (p, [p]))
            names = lambda ps: "+".join(self.party_label(p) for p in ps)
            fam = " (voter area)" if sfx else ""
            told = "; worked out from the team's votes"
            alliances = "; ".join(f"{y}: {names(ps)}" for y in sorted(hb) for ps in hb[y].values())

            def make(core, label, ys, ref, order, hexcalc, rule, note, kind="ratio", **style):
                """One derived series, placed in the menu after the team's series `ref` (the same group and list)."""
                ref = by_id.get(f"{h}_{ref}{sfx}")
                ys = [y for y in ys if y in hexcalc]
                if ref is None or not ys:
                    return None
                codes = style.pop("codes", {})
                s = catalog.Series(id=f"{h}_{core}{sfx}", dataset="politics", group=ref.s.group, file="",
                                   cols={y: hexcalc[y]["text"] for y in ys})   # server only: what each year is made of
                s.label, s.note, s.states, s.menu = label + fam, note, ref.s.states, ref.s.menu
                s.format, s.agg, s.density, s.unit = "pct", "mean", False, ""
                for k, val in style.items():
                    setattr(s, k, val)
                inputs = {y: hexcalc[y]["cols"] for y in ys}
                s.res_years = {r: [y for y in ys if all(r in self.pol_cols[c][1] for c in inputs[y])] for r in self.all_res}
                s.res_years = {r: x for r, x in s.res_years.items() if x}
                verdicts = {y: _worst(self.meta(c)[0] for c in inputs[y]) for y in ys}
                extra = {"audit": _worst(verdicts.values()) or "Use with care", "method": ref.extra.get("method", ""),
                         "source": ref.extra.get("source", ""), "theme": ref.extra.get("theme", "")}
                if len(set(v for v in verdicts.values() if v)) > 1:
                    extra["audit_by_year"] = {str(y): vd for y, vd in verdicts.items()}
                v = Var(s, "politics", kind, rule=rule, house=h, rank=ref.rank, order=ref.order + order, extra=extra,
                        calc={y: hexcalc[y] for y in ys}, codes=codes)
                self.vars.append(v)
                by_id[v.id] = v
                self.derived_ids.append(v.id)
                return v

            def adds(y, ps, what, scale):   # hexagons: the team's per-hexagon columns `what` of parties ps, added up
                cs = [col(y, f"{p}_{what}") for p in ps]
                return {"t": "sum", "of": cs, "scale": scale, "cols": cs, "text": " + ".join(cs)} if all(cs) else None

            def shares(ps, ys):   # {year: hexagon calc} of the parties' share added up (where their votes exist too)
                out = {}
                for y in ys:
                    c = adds(y, ps, "vote_share", 0.01)   # the team's shares are in % (0-100)
                    if c and adds(y, ps, "votes", 1):
                        out[y] = c
                return out

            def votes(ps):   # unit rule input: the parties' votes, added up
                return [f"{p}_votes{sfx}" for p in ps]

            # Others vote share, incl. NOTA
            if rest:
                make("oth_share", "Others vote share, incl. NOTA", years, "nota_vote_share", 0.1, shares(rest, years),
                     {"t": "share", "num": votes(rest), "den": f"total_votes{sfx}"},
                     "All other candidates and NOTA together, as a share of total votes" + told, ramp="greys")

            # an alliance's vote share, in the years it stood
            seen = []
            for y in sorted(hb):
                for b, ps in hb[y].items():
                    if b in seen:
                        continue
                    seen.append(b)
                    ys = [yy for yy in years if hb.get(yy, {}).get(b) == ps]
                    make(f"{b}_share", f"{names(ps)} vote share", ys, "nota_vote_share", 0.2 + 0.01 * len(seen), shares(ps, ys),
                         {"t": "share", "num": votes(ps), "den": f"total_votes{sfx}"},
                         f"{' and '.join(self.party_label(p) for p in ps)} together, as a share of total votes, in the years "
                         f"they stood as an alliance ({', '.join(map(str, ys))})" + told, ramp=self.party_ramp(ps[0]))

            # Margin, first side − second side (percentage points of total votes)
            if len(sides) == 2 and all(p in named for p in sides):
                hexcalc, plus, minus = {}, {}, {}
                for y in years:
                    a, b = side(sides[0], y)[1], side(sides[1], y)[1]
                    pa, pb = [col(y, f"{p}_vote_share") for p in a], [col(y, f"{p}_vote_share") for p in b]
                    if all(pa + pb) and not set(a) & set(b):
                        hexcalc[y] = {"t": "diff", "plus": pa, "minus": pb, "scale": 1, "cols": pa + pb,   # % - % = pp
                                      "text": f"({' + '.join(pa)}) - ({' + '.join(pb)})"}
                        plus[y], minus[y] = votes(a), votes(b)
                first, second = self.party_label(sides[0]), self.party_label(sides[1])
                make("bloc_margin_pp", f"Margin, {first} side − {second} side", years, "margin_pct", 0.1, hexcalc,
                     {"t": "diff", "plus": plus, "minus": minus, "den": f"total_votes{sfx}", "scale": 100},
                     f"{first} side's share minus {second} side's share, in percentage points of total votes; positive = "
                     f"{first} side ahead" + (f" (alliances {alliances})" if alliances else "") + told,
                     format="pp", unit="pp", ramp="buor", diverging=True, breaks=[-20, -10, -5, -2, 2, 5, 10, 20])

            # Leading party or alliance (only where alliances make it differ from the team's winner_by_votes)
            if hb and named:
                buckets = {}   # year -> [(category id, parties)]: each party alone or its alliance (once), then Others
                for y in years:
                    bl = []
                    for p in named:
                        b, ps = side(p, y)
                        if ps[0] == p:   # an alliance is listed once, at its first party
                            bl.append((b, ps))
                    buckets[y] = bl + [("oth", rest)]
                cats = []        # each party, then the alliances it leads, then Others (incl. NOTA), as India Hex
                for p in named:
                    for cid, ps in [(p, [p])] + [(b, ps) for y in sorted(hb) for b, ps in hb[y].items() if ps[0] == p]:
                        ys = [y for y in years if any(b == cid for b, _ in buckets[y])]
                        if ys and cid not in [c["id"] for c in cats]:
                            cats.append({"id": cid, "label": names(ps), "color": self.party_colour(ps[0]), "years": ys})
                cats.append({"id": "oth", "label": "Others (incl. NOTA)", "color": results.GREY, "years": years})
                codes = {}
                for i, c in enumerate(cats):
                    codes[norm(c["id"])] = i
                    codes.setdefault(norm(c["label"]), i)
                hexcalc = {}
                for y in years:
                    bc = [(b, [col(y, f"{p}_votes") for p in ps]) for b, ps in buckets[y]]
                    cs = [c for _, x in bc for c in x]
                    if all(cs):
                        hexcalc[y] = {"t": "lead", "buckets": bc, "cols": cs,
                                      "text": "most votes of " + ", ".join(f"{b} = {' + '.join(x)}" for b, x in bc)}
                make("lead", "Leading party or alliance", years, "winner_by_votes", 0.1, hexcalc,
                     {"t": "lead", "buckets": {y: [(b, votes(ps)) for b, ps in buckets[y]] for y in years}},
                     f"The party or alliance with the most votes ({alliances}); Others includes NOTA" + told
                     + "; not a seat winner", kind="cat", type="categorical", categories=cats, dtype="u8", format="cat",
                     agg="lead", ramp="cat", codes=codes)

    def calc_values(self, v, y, R):
        """A derived series' hexagons for one year (Poc.derived), in index order."""
        c = v.calc[y]
        if c["t"] in ("sum", "diff"):
            a = R.read("politics", c["cols"])
            if c["t"] == "sum":
                return sum(a[x] for x in c["of"]) * c["scale"]
            return (sum(a[x] for x in c["plus"]) - sum(a[x] for x in c["minus"])) * c["scale"]
        # lead: the bucket with the most votes; NA under 1 vote, the team's own rule for its shares and winner columns
        # (the voter-area method can give a cell a small part of a vote)
        a = R.read("politics", c["cols"])
        m = np.vstack([sum(a[x] for x in cs) for _, cs in c["buckets"]])
        code = np.array([v.codes[norm(b)] for b, _ in c["buckets"]], dtype="float64")
        return np.where(np.nansum(m, axis=0) >= 1, code[np.argmax(np.nan_to_num(m), axis=0)], np.nan)

    # ---- India Hex layers ---------------------------------------------------------------------------
    def india(self):
        if self._india is None:
            c = json.loads((self.india_site / "config.json").read_text(encoding="utf-8"))
            self._india = {"cfg": c, "vars": {v["id"]: v for v in c["variables"]}, "pos": {}}
        return self._india

    def india_data(self, res):
        for d in (self.india_site / "data", self.root / "shards" / "data-in" / "data"):
            if (d / "hex" / f"h{res}" / "index.bin").exists():
                return d
        raise FileNotFoundError(f"India Hex H{res} index not found")

    def borrow(self):
        """Borrowed India Hex layers: new series, or years joined to a POC series (`into`)."""
        self.borrowed = []
        if not self.cfg.get("borrow"):
            return
        I = self.india()
        by_id = {v.id: v for v in self.vars}
        for b in self.cfg["borrow"]:
            iv = I["vars"].get(b["id"])
            if not iv:
                self.rep["notes"].append(f"borrow: {b['id']} is not in India Hex's config; skipped")
                continue
            iyears = iv.get("years") or [None]
            want = [y for y in (b.get("years") or iyears) if y in iyears]
            ires = {int(r): ys for r, ys in iv["res_years"].items()}
            into = by_id.get(b.get("into")) if b.get("into") else None
            if b.get("into") and not into:
                self.rep["notes"].append(f"borrow: {b['id']} into {b['into']}: no such POC series; built as its own series")
            if into:
                s = into.s
                own = set(s.cols)
                add = [y for y in want if y not in own]
                for y in add:
                    s.cols[y] = ("india", b["id"])
                    into.india[y] = b["id"]
                for r in self.all_res:
                    ys = set(s.res_years.get(r, [])) | {y for y in add if r in ires and y in ires[r]}
                    if ys:
                        s.res_years[r] = sorted(ys)
                into.extra["audit_by_year"] = {**{str(y): into.extra["audit"] for y in own if y is not None},
                                               **(into.extra.get("audit_by_year") or {}), **{str(y): "India Hex" for y in add}}
                into.extra["source_by_year"] = {str(y): b.get("source") or "India Hex" for y in add}
                self.borrowed.append({"id": b["id"], "into": into.id, "years": add})
                continue
            sid = b.get("as", b["id"])
            s = catalog.Series(id=sid, dataset="india", group=b.get("group") or iv["group"], file="",
                               cols={y: ("india", b["id"]) for y in want})
            for k in ("label", "unit", "note", "ramp", "format", "density", "scale", "diverging", "default_year"):
                if k in iv:
                    setattr(s, k, iv[k])
            s.note = b.get("note", iv.get("note") or "")   # India Hex's own note, unless it does not fit the state (yaml)
            if len(want) == 1 and want[0] is not None:   # the app shows the year itself: not in the label too
                s.label = re.sub(rf"\s*\b{want[0]}\b\s*$", "", s.label) or s.label
            pct100 = iv.get("unit") == "%" and iv.get("format") != "pct"   # 0-100: published as a share (0-1), as the POC's
            if pct100:
                s.unit, s.format = "", "pct"
            kind = "median" if iv.get("agg") == "median" else "count" if iv.get("agg") == "sum" else "mean"
            s.agg = iv.get("agg") or {"count": "sum", "median": "median"}.get(kind, "mean")
            s.res_years = {r: [y for y in want if y in ys] for r, ys in ires.items() if r in self.all_res}
            s.res_years = {r: ys for r, ys in s.res_years.items() if ys}
            gi = max((i for i, v in enumerate(self.vars) if v.s.group == s.group), default=None)
            order = (self.vars[gi].order + 0.5) if gi is not None else 1e7
            v = Var(s, "india", kind, rank=3, order=order, india={y: b["id"] for y in want}, pct100=pct100,
                    extra={"audit": "India Hex", "method": b.get("method", "direct"), "source": b.get("source") or "India Hex",
                           "theme": s.group})
            self.vars.append(v)
            by_id[sid] = v
            self.borrowed.append({"id": b["id"], "as": sid, "years": want})

    def india_pos(self, R):
        """For each cell of this resolution: its position in India Hex's index (-1 where India has none)."""
        I = self.india()
        if R.res not in I["pos"]:
            d = self.india_data(R.res)
            man = json.loads((d / "hex" / f"h{R.res}" / "manifest.json").read_text())
            keep = build.DATA
            build.DATA = d      # _decode_index reads <DATA>/hex/h{res}/index.bin: India's, for this call only
            try:
                order, _ = build._decode_index(R.res, man, self.india_cfg["hex"].get("chunk_levels", 4))
            finally:
                build.DATA = keep
            I["pos"][R.res] = (hexes.Aligner(order).positions(R.order), man["start"])
        return I["pos"][R.res]

    def india_values(self, vid, year, R):
        I = self.india()
        iv = I["vars"][vid]
        q = iv["q"][str(R.res)]
        name = f"{vid}_{year}.bin" if year is not None else f"{vid}.bin"
        base = self.india_data(R.res) if not iv.get("shard") else self.root / "shards" / iv["shard"] / "data"
        vals = hexes.decode((base / "hex" / f"h{R.res}" / "v" / name).read_bytes(), q)
        pos, start = self.india_pos(R)
        if iv.get("sparse"):
            chunks = I["cfg"]["chunks"][iv["sparse"]][str(R.res)]
            full = np.full(start[-1], np.nan)
            o = 0
            for k in chunks:
                m = start[k + 1] - start[k]
                full[start[k]:start[k + 1]] = vals[o:o + m]
                o += m
            vals = full
        out = np.full(R.n, np.nan)
        ok = pos >= 0
        out[ok] = vals[pos[ok]]
        return out

    # ---- geography ---------------------------------------------------------------------------------
    def india_units(self):
        U = json.loads((self.india_site / "data" / "units.json").read_text(encoding="utf-8"))
        st = next(u for u in U["state"] if u["key"] == self.state_key)
        return {"state": [st], **{lvl: [u for u in U[lvl] if u.get("st") == st["id"]] for lvl in ("district", "pc", "ac")}}

    def geography(self):
        import geopandas as gpd
        import h3
        import shapely
        IU = self.india_units()
        self.iu = IU
        det = self.india_site / "data" / "detail"
        ac_by_no = {u["no"]: u for u in IU["ac"]}
        pc_key = {u["id"]: u["key"] for u in IU["pc"]}
        ac_pc_key = {u["key"]: pc_key.get(u["pc"]) for u in IU["ac"]}
        dist_by_name = {norm(u["name"]): u["key"] for u in IU["district"]}
        geo_rep = self.rep.setdefault("geography", {})

        # cells per resolution, finest first (coarser cells fall back on their H8 children)
        frames = {}
        dist_of_ac = {}
        for res in self.all_res:
            cols = ["h3_index", "main_ac_no", "district_of_hexagon_centre"]
            df = pq.read_table(self.path("politics", "hex", res), columns=cols).to_pandas()
            fb = Counter()
            for ds in self.datasets[1:]:
                p = self.path(ds, "hex", res)
                if p.exists():
                    e = pq.read_table(p, columns=cols).to_pandas()
                    extra = e[~e.h3_index.isin(df.h3_index)]
                    if len(extra):
                        df = pd.concat([df, extra], ignore_index=True)
                        fb[f"cells only in {ds}"] += len(extra)
            ac = df.main_ac_no.astype("float64")
            miss = ac.isna() | ~ac.isin(list(ac_by_no))
            if miss.any():
                bp = self.path("politics", "by_ac", res)
                share = next(c for c in pq.ParquetFile(bp).schema_arrow.names if c.startswith("hexagon_share_in_ac"))
                b = pq.read_table(bp, columns=["h3_index", "ac_no", share]).to_pandas()
                best = b.sort_values(share).drop_duplicates("h3_index", keep="last").set_index("h3_index").ac_no
                fill = df.h3_index[miss].map(best)
                fb["AC from the by-AC file"] += int(fill.notna().sum())
                ac[miss] = fill
                miss = ac.isna()
            if miss.any() and 8 in frames and res != 8:
                h8 = frames[8]
                par = pd.Series([h3.cell_to_parent(x, res) for x in h8.h3_index], index=h8.index)
                maj = h8.assign(p=par).groupby("p").ac_no.agg(lambda s: s.mode().iloc[0])
                fill = df.h3_index[miss].map(maj)
                fb["AC from H8 children"] += int(fill.notna().sum())
                ac[miss] = fill
                miss = ac.isna()
            if miss.any():
                known = dict(zip(df.h3_index[~miss], ac[~miss]))
                for i in np.flatnonzero(miss.to_numpy()):
                    h = df.h3_index.iat[i]
                    for k in range(1, 6):
                        near = [known[x] for x in h3.grid_disk(h, k) if x in known]
                        if near:
                            ac.iat[i] = Counter(near).most_common(1)[0][0]
                            fb["AC from nearest cells"] += 1
                            break
            df["ac_no"] = ac
            df["ac_key"] = ac.map(lambda n: ac_by_no[int(n)]["key"] if n == n and int(n) in ac_by_no else None)
            df["pc_key"] = df.ac_key.map(ac_pc_key)
            dn = df.district_of_hexagon_centre
            df["district_lgd_key"] = dn.map(lambda x: dist_by_name.get(norm(x)) if x is not None and x == x else None)
            bad = df.district_lgd_key.isna()
            unmatched = Counter(str(x) for x in dn[bad & dn.notna()])
            if res == 8:
                ok = ~bad & df.ac_key.notna()
                dist_of_ac = df[ok].groupby("ac_key").district_lgd_key.agg(lambda s: s.mode().iloc[0]).to_dict()
                for u in IU["ac"]:   # an AC without in-state cells: India Hex's own AC -> district
                    if u["key"] not in dist_of_ac and u.get("d", -1) >= 0:
                        dist_of_ac[u["key"]] = next((x["key"] for x in IU["district"] if x["id"] == u["d"]), None)
            df.loc[bad, "district_lgd_key"] = df.ac_key[bad].map(dist_of_ac)
            fb["district from the cell's AC (name outside the state's districts)"] += int((bad & dn.notna()).sum())
            fb["district from the cell's AC (no district name)"] += int((bad & dn.isna()).sum())
            df["state"] = self.state_key
            df["hex_area_m2"] = [h3.cell_area(x, unit="m^2") for x in df.h3_index]
            frames[res] = df
            geo_rep[f"h{res}"] = {"cells": int(len(df)), "fallbacks": dict(fb),
                                  "without_ac": int(df.ac_key.isna().sum()), "without_district": int(df.district_lgd_key.isna().sum()),
                                  "without_pc": int(df.pc_key.isna().sum()), "unmatched_district_names": dict(unmatched.most_common())}

        # unit outlines: state, districts, PCs from India Hex; ACs from the configured layer (else India Hex)
        def detail(lvl, uid):
            return shapely.from_geojson((det / lvl / f"{uid}.json").read_text(encoding="utf-8"))
        st = IU["state"][0]
        bounds = {
            "state": gpd.GeoDataFrame({"key": [st["key"]], "name": [st["name"]], "state": [st["key"]]}, geometry=[detail("state", st["id"])]),
            "district": gpd.GeoDataFrame({"key": [u["key"] for u in IU["district"]], "name": [u["name"] for u in IU["district"]],
                                          "state": [self.state_key] * len(IU["district"])}, geometry=[detail("district", u["id"]) for u in IU["district"]]),
            "pc": gpd.GeoDataFrame({"key": [u["key"] for u in IU["pc"]], "name": [u["key"].split("|", 2)[2] for u in IU["pc"]],
                                    "no": [u["no"] for u in IU["pc"]]}, geometry=[detail("pc", u["id"]) for u in IU["pc"]]),
        }
        lay = (self.cfg.get("outlines") or {}).get("ac")
        ac_geom, ac_src = {}, "India Hex"
        if lay and Path(lay["layer"]).exists():
            feats = layer_geometries(read_dashboard_layer(lay["layer"]))
            names_off, pc_off = [], []
            for attrs, g in feats:
                no = int(attrs[lay.get("no", "ASBLY_CSTNY_NUM")])
                u = ac_by_no.get(no)
                if u is None or g is None or g.is_empty:
                    names_off.append([no, attrs.get(lay.get("name")), "no India Hex AC with this number" if u is None else "empty outline"])
                    continue
                ac_geom[no] = g
                nm = attrs.get(lay.get("name"))
                if nm and norm(nm) != norm(u["name"]):
                    names_off.append([no, nm, u["name"]])
                if lay.get("pc_no") and attrs.get(lay["pc_no"]) is not None:
                    ipc = next((p["no"] for p in IU["pc"] if p["id"] == u["pc"]), None)
                    if ipc != int(attrs[lay["pc_no"]]):
                        pc_off.append([no, int(attrs[lay["pc_no"]]), ipc])
            ac_src = f"layer {Path(lay['layer']).name}"
            geo_rep["ac_outlines"] = {"source": ac_src, "features": len(feats), "used": len(ac_geom),
                                      "names_differing_from_india_hex": names_off, "pc_differing_from_india_hex": pc_off}
        missing = [u for u in IU["ac"] if u["no"] not in ac_geom]
        for u in missing:
            ac_geom[u["no"]] = detail("ac", u["id"])
        if missing:
            geo_rep.setdefault("ac_outlines", {})["from_india_hex"] = [u["no"] for u in missing]
        bounds["ac"] = gpd.GeoDataFrame({"key": [u["key"] for u in IU["ac"]], "name": [u["key"].split("|", 2)[2] for u in IU["ac"]],
                                         "no": [u["no"] for u in IU["ac"]]}, geometry=[ac_geom[u["no"]] for u in IU["ac"]])
        log("geography: units and boundaries")
        units = geo.build_units(self.cfg, frames[8], bounds)
        geo.build_boundaries(self.cfg, units, bounds)
        self.units = units
        self.index = {}
        for res in self.all_res:
            order, ids = hexes.build_index(self.cfg, res, frames[res], units)
            self.index[res] = (order, ids)
            for k, name in (("a", "ac"), ("d", "district"), ("p", "pc")):
                geo_rep[f"h{res}"][f"index_without_{name}"] = int((ids[k] < 0).sum())
        self.bbox = units["state"][0]["bbox"]

    def load_geography(self):
        self.units = json.loads((self.data / "units.json").read_text(encoding="utf-8"))
        self.index = {}
        for res in self.all_res:
            man = json.loads((self.data / "hex" / f"h{res}" / "manifest.json").read_text())
            self.index[res] = build._decode_index(res, man, self.cfg["hex"].get("chunk_levels", 4))
        self.bbox = self.units["state"][0]["bbox"]

    def R(self, res):
        if res not in self.ctx:
            order, ids = self.index[res]
            self.ctx[res] = Res(self, res, order, ids)
        return self.ctx[res]

    @property
    def ac_id_by_no(self):
        if not hasattr(self, "_acno"):
            self._acno = {u["no"]: u["id"] for u in self.units["ac"]}
        return self._acno

    # ---- empty ACs per election -----------------------------------------------------------------
    def empty_acs(self):
        """{(house, year): sorted AC ids}: ACs with no booth rows (Coverage by AC 0 or NA) or no votes in the data."""
        R8 = self.R(8)
        A = R8.agg()
        out, rep = {}, {}
        for (h, y) in self.elections:
            cov = self.coverage.get(y, {})
            twice = sum(1 for (hh, yy) in self.elections if yy == y) > 1
            by_cov = {no for no, v in cov.items() if v is None or str(v).strip().upper() in ("NA", "", "0", "0.0") or v == 0}
            data = set()
            cols = [self.colof.get((h, y, m)) for m in ("total_votes", "total_votes_area_est")]
            cols = [c for c in cols if c]
            if cols:
                sums = [self.count_sums(c)["ac"] for c in cols]
                for u in self.units["ac"]:
                    if all(not (s[u["id"]] >= 1) for s in sums):
                        data.add(u["no"])
            nos = (by_cov if not twice else set()) | data
            ids = sorted(self.ac_id_by_no[n] for n in nos if n in self.ac_id_by_no)
            out[(h, y)] = ids
            rep[f"{h}{y}"] = {"coverage_sheet": sorted(by_cov), "no_votes_in_data": sorted(data), "na_acs": sorted(nos),
                              **({"note": "two elections this year: coverage sheet not used"} if twice else {})}
        self.na = out
        self.rep["checks"]["empty_acs"] = rep

    def count_sums(self, col, res=8, na=None):
        """Unit sums of one count column (UnitAgg.sums); na: AC ids masked first (an election's no-booth-data ACs)."""
        key = (col, res, tuple(na) if na else ())
        if key not in self._sum_cache:
            R = self.R(res)
            ds = "politics" if col in self.pol_cols else "economy"
            self._sum_cache[key] = R.agg().sums(R.read(ds, [col])[col], na)
        return self._sum_cache[key]

    # ---- official results: the unit values of election series ------------------------------------------
    def ac_district(self):
        """District of each AC as India Hex combines official AC results: the district holding most of its H8 cells."""
        if self._acd is None:
            from pipeline import official
            self._acd = official.ac_district(self.index[8][1], len(self.units["ac"])).astype(int)
        return self._acd

    def official(self, h, y):
        """The official ECI results of one election on this environment's units, by India Hex's conventions
        (pipeline/official.py, results.py): ACs = the AC result (Assembly, postal votes included) or the
        assembly-segment result (Lok Sabha, EVM votes); PCs = the official PC result (Lok Sabha, postal votes
        included) or their ACs combined (Assembly); districts = their ACs combined (an AC goes to the district holding
        most of its H8 cells); the state = its ACs (Assembly) or PCs (Lok Sabha) combined. A combined unit's winner is
        the party with the most votes (independents are not one party) and its margin that party's votes minus the
        next party's. A unit without an official result has none (NaN; an AC without one is left out of its PC,
        district and state). {level: {"tv", "e", "nota", "evm", "m", "mp": arrays, "pv": {party: array},
        "w": [party or None]}}, or None when the store has no such election."""
        if (h, y) in self._off:
            return self._off[(h, y)]
        root = Path((self.cfg.get("results") or {}).get("root", ""))
        try:
            els = json.loads((root / "elections.json").read_text(encoding="utf-8"))
        except OSError:
            els = []
        e = next((e for e in els if e["state"] == self.state_code and e["house"] == self.houses[h]["results"] and e["year"] == y), None)
        if e is None:
            self._off[(h, y)] = None
            return None
        U = pq.read_table(root / e["key"] / "units.parquet").to_pandas()
        Cd = pq.read_table(root / e["key"] / "candidates.parquet",
                           columns=["level", "unit_no", "party", "votes", "evm_votes", "is_nota"]).to_pandas()
        n = {lvl: len(self.units[lvl]) for lvl in LEVELS}

        def num(x):
            return np.nan if x is None or pd.isna(x) else float(x)

        def rows(level, id_of, nn):
            o = {k: np.full(nn, np.nan) for k in ("tv", "e", "nota", "evm", "m", "mp")}
            o["w"], o["pv"] = [None] * nn, {}
            for r in U[U.level == level].itertuples(index=False):
                i = id_of.get(int(r.unit_no))
                tv = num(r.total_valid)
                if i is None or not tv > 0:   # no result (e.g. a poll countermanded and held later)
                    continue
                o["tv"][i], o["e"][i], o["nota"][i] = tv, num(r.electors), num(r.nota) if num(r.nota) == num(r.nota) else 0.0
                o["m"][i], o["mp"][i] = num(r.margin_votes), num(r.margin_pct) / 100
                o["w"][i] = r.winner_party if isinstance(r.winner_party, str) and r.winner_party else None
                pv_ = num(r.postal_valid)
                o["evm"][i] = tv - (pv_ if pv_ == pv_ else 0.0)
            c = Cd[Cd.level == level]
            for no, val in c.groupby("unit_no").evm_votes.sum(min_count=1).items():   # booth (EVM) votes incl. NOTA
                i = id_of.get(int(no))
                if i is not None and np.isfinite(o["tv"][i]) and not pd.isna(val):
                    o["evm"][i] = float(val)
            c = c[~c.is_nota.astype(bool)]
            for (no, party), val in c.groupby(["unit_no", "party"]).votes.sum(min_count=1).items():
                i = id_of.get(int(no))
                if i is None or not np.isfinite(o["tv"][i]) or pd.isna(val):
                    continue
                o["pv"].setdefault(party, np.where(np.isfinite(o["tv"]), 0.0, np.nan))[i] += float(val)
            return o

        def combine(src, g, nn):
            ok = np.isfinite(src["tv"]) & (g >= 0)
            cnt = np.bincount(g[ok], minlength=nn)[:nn]
            add = lambda a: np.where(cnt > 0, np.bincount(g[ok], weights=np.nan_to_num(a[ok]), minlength=nn)[:nn], np.nan)
            o = {k: add(src[k]) for k in ("tv", "e", "nota", "evm")}
            o["pv"] = {p: add(a) for p, a in src["pv"].items()}
            ps = [p for p in o["pv"] if norm(p) not in ("ind", "nota")]
            M = np.vstack([np.nan_to_num(o["pv"][p]) for p in ps]) if ps else np.zeros((1, nn))
            srt, top, has = np.sort(M, axis=0), np.argmax(M, axis=0), cnt > 0
            o["w"] = [ps[top[i]] if has[i] and ps else None for i in range(nn)]
            o["m"] = np.where(has, srt[-1] - (srt[-2] if len(M) > 1 else 0.0), np.nan)
            with np.errstate(invalid="ignore", divide="ignore"):
                o["mp"] = np.where(has & (o["tv"] > 0), o["m"] / o["tv"], np.nan)
            return o

        ac = rows("ac", self.ac_id_by_no, n["ac"])
        ac_pc = np.array([u["pc"] for u in self.units["ac"]], dtype=int)
        out = {"ac": ac, "district": combine(ac, self.ac_district(), n["district"])}
        if self.houses[h]["results"] == "LS":
            out["pc"] = rows("pc", {u["no"]: u["id"] for u in self.units["pc"]}, n["pc"])
            out["state"] = combine(out["pc"], np.zeros(n["pc"], dtype=int), 1)
        else:
            out["pc"] = combine(ac, ac_pc, n["pc"])
            out["state"] = combine(ac, np.zeros(n["ac"], dtype=int), 1)
        self._off[(h, y)] = out
        return out

    def named(self, h, sfx=""):
        """The team's named parties of a house (not others, NOTA, total, margin)."""
        return [p for p in self.parties.get((h, sfx), []) if p not in NOT_A_PARTY and norm(p) not in OTHERS]

    def core_of(self, v):
        """(measure, family suffix) of a political series: ae_bjp_votes_area_est -> (bjp_votes, _area_est)."""
        rest = v.id[len(v.house) + 1:]
        sfx = "_area_est" if rest.endswith("_area_est") else ""
        return (rest[: -len(sfx)] if sfx else rest), sfx

    def is_official(self, v):
        """An election series with an official equivalent: votes by party (both families), vote shares, total votes,
        NOTA, electors, turnout, margins, the winner and the series worked out from them (Poc.derived). Its unit
        values are the official results (India Hex's convention); its hexagons stay the team's."""
        if v.ds != "politics" or not v.house:
            return False
        if v.calc:
            return bool(v.rule) and v.rule["t"] in ("share", "diff", "lead")
        core, sfx = self.core_of(v)
        if core in OFFICIAL_CORES:
            return True
        m = re.match(r"^(.+)_(?:votes|vote_share)$", core)
        return bool(m and m.group(1) in self.parties.get((v.house, sfx), []))

    def off_sums(self, h, y, measure, sfx):
        """{level: official values} of one of the team's count measures (total_votes, electors_est, {party}_votes:
        a named party's, NOTA's, or Others = every other candidate), or None."""
        O = self.official(h, y)
        if O is None:
            return None
        m = measure[: -len(sfx)] if sfx and measure.endswith(sfx) else measure
        named = self.named(h, sfx)

        def party(o, p):
            hit = [a for q, a in o["pv"].items() if norm(q) == norm(p)]
            return np.sum(hit, axis=0) if hit else np.where(np.isfinite(o["tv"]), 0.0, np.nan)
        out = {}
        for lvl in LEVELS:
            o = O[lvl]
            if m == "total_votes":
                a = o["tv"]
            elif m == "electors_est":
                a = o["e"]
            elif m == "nota_votes":
                a = o["nota"]
            elif m.endswith("_votes") and norm(m[: -len("_votes")]) in OTHERS:
                a = o["tv"] - o["nota"] - np.sum([party(o, p) for p in named], axis=0)
            elif m.endswith("_votes"):
                a = party(o, m[: -len("_votes")])
            else:
                return None
            out[lvl] = np.asarray(a, dtype="float64")
        return out

    def unit_coverage(self, h, y, sfx):
        """{level: the team's votes in the unit / the official (EVM) votes} of one election and family, over the ACs
        with an official result, the team's votes masked first (no-booth-data ACs); None without official results.
        PCs, districts (India Hex's AC -> district) and the state add up their ACs."""
        key = (h, y, sfx)
        if key not in self._cov:
            O, col, out = self.official(h, y), self.colof.get((h, y, "total_votes" + sfx)), None
            if O is not None and col:
                team = self.count_sums(col, 8, self.na.get((h, y)))["ac"]
                off = O["ac"]["evm"]
                ok = np.isfinite(off) & (off > 0)
                t, o = np.where(ok, np.nan_to_num(team), 0.0), np.where(ok, off, 0.0)
                out = {"ac": np.where(ok, t / np.where(ok, o, 1.0), np.nan)}
                nac = len(self.units["ac"])
                ac_pc = np.array([u["pc"] for u in self.units["ac"]], dtype=int)
                for lvl, g in (("pc", ac_pc), ("district", self.ac_district()), ("state", np.zeros(nac, dtype=int))):
                    nn, m = len(self.units[lvl]), g >= 0
                    tt = np.bincount(g[m], weights=t[m], minlength=nn)[:nn]
                    oo = np.bincount(g[m], weights=o[m], minlength=nn)[:nn]
                    out[lvl] = np.where(oo > 0, tt / np.where(oo > 0, oo, 1.0), np.nan)
            self._cov[key] = out
        return self._cov[key]

    def others_may_win(self, h, y, lvl, n):
        """Units where Others (every minor candidate summed) may win: only where the official winner is an
        independent or a party outside the named ones (ACs; Lok Sabha PCs). Elsewhere a winner is a named party."""
        O = self.official(h, y)
        if O is None or not (lvl == "ac" or (lvl == "pc" and self.houses[h]["results"] == "LS")):
            return np.zeros(n, dtype=bool)
        named = {norm(p) for p in self.named(h)}
        return np.array([w is not None and norm(w) not in named for w in O[lvl]["w"]], dtype=bool)

    # ---- coarse cells of elections with no-booth-data ACs ---------------------------------------------
    def parent_pos(self, res):
        """Position at resolution res of every H8 cell's parent (-1 where that index lacks it)."""
        if res not in self._ppos:
            x = np.asarray(self.R(8).order, dtype=np.uint64)
            par = (x & ~(np.uint64(0xF) << np.uint64(52))) | (np.uint64(res) << np.uint64(52))
            par |= np.uint64((1 << (3 * (15 - res))) - 1)
            self._ppos[res] = self.R(res).al.positions(par)
        return self._ppos[res]

    def child_sum(self, col, res, na):
        """Per cell at resolution res: the sum of its H8 cells' values of one political column outside the ACs na."""
        key = (col, res, tuple(na))
        if key not in self._child:
            R8 = self.R(8)
            a = R8.read("politics", [col])[col]
            a = np.where(np.isin(R8.ids["a"], na), np.nan, a)
            pp, n = self.parent_pos(res), self.R(res).n
            ok = (pp >= 0) & np.isfinite(a)
            s = np.bincount(pp[ok], weights=a[ok], minlength=n)[:n]
            c = np.bincount(pp[ok], minlength=n)[:n]
            self._child[key] = np.where(c > 0, s, np.nan)
        return self._child[key]

    def children_values(self, v, y, res, na):
        """A political series at a coarser resolution, worked out from its H8 cells outside the ACs na: counts added
        up, shares, margins and winners from the added-up votes (the units' rules, the team's categories)."""
        n = self.R(res).n
        if v.kind == "count" and not v.calc:
            return self.child_sum(v.s.cols[y], res, na)
        if v.rule:
            h = v.house

            def sums(measure):
                c = self.colof.get((h, y, measure))
                return {"cell": self.child_sum(c, res, na)} if c else None
            lv = self.rule_values(v, y, sums, levels=("cell",), hexagon=True)
            return lv["cell"] if lv else np.full(n, np.nan)
        R8 = self.R(8)   # anything else: the area-weighted mean of the H8 cells
        a = np.where(np.isin(R8.ids["a"], na), np.nan, self.years_values(v, [y], R8)[y])
        pp = self.parent_pos(res)
        ok = (pp >= 0) & np.isfinite(a)
        w = R8.area[ok]
        s = np.bincount(pp[ok], weights=a[ok] * w, minlength=n)[:n]
        c = np.bincount(pp[ok], weights=w, minlength=n)[:n]
        return np.where(c > 0, s / np.where(c > 0, c, 1.0), np.nan)

    def coarse_masked(self, v, y, R, team, na):
        """H6/H7 cells of an election with no-booth-data ACs: (values, NA mask).

        Masking a coarse cell by its single main AC hid the covered ACs' votes inside it (AE2023 H6: 5.4% of the
        votes, 6.8% of the electors) and kept the no-data parts of other cells, so state totals drifted 6-9% from H8.
        A share of the cell's area in those ACs would not fix it either: votes are not spread by area. So a coarse
        cell that holds any H8 cell of those ACs (or whose main AC is one) is worked out from its H8 cells outside
        them, the cells the H8 map shows, by the units' rules (counts added up; shares, margins and winners from the
        added-up votes). Its total is then the H8 map's, and every other coarse cell keeps the team's own value. NA
        (no booth data): an affected cell with no H8 cell outside those ACs."""
        if v.kind == "cat" and not v.rule:   # text categories without a rule: by the cell's main AC, as before
            return team, np.isin(R.ids["a"], na)
        pp = self.parent_pos(R.res)
        bad8 = np.isin(self.R(8).ids["a"], na)
        ok = pp >= 0
        has_bad = np.bincount(pp[ok & bad8], minlength=R.n)[:R.n] > 0
        has_good = np.bincount(pp[ok & ~bad8], minlength=R.n)[:R.n] > 0
        aff = has_bad | np.isin(R.ids["a"], na)
        out = team.copy()
        out[aff] = self.children_values(v, y, R.res, na)[aff]
        return out, aff & ~has_good

    # ---- hexagon files ---------------------------------------------------------------------------
    def years_values(self, v, ys, R):
        """{period: float64 values in index order} for one resolution (categorical: codes)."""
        if v.calc:   # derived from the team's columns (Poc.derived)
            return {y: self.calc_values(v, y, R) for y in ys}
        out = {}
        own = [y for y in ys if not isinstance(v.s.cols[y], tuple)]
        if own:
            ds = "politics" if v.ds == "politics" else "economy"
            vals = R.read(ds, [v.s.cols[y] for y in own])
            for y in own:
                a = vals[v.s.cols[y]]
                if v.kind == "cat":
                    codes = np.full(R.n, np.nan)
                    for i, x in enumerate(a):
                        if x is not None:
                            c = v.codes.get(norm(x))
                            if c is None:
                                c = v.codes.setdefault(norm(x), len(v.s.categories))
                                v.s.categories.append({"id": norm(x), "label": str(x), "color": results.GREY, "years": v.s.years})
                            codes[i] = c
                    a = codes
                elif v.pct100:
                    a = a / 100.0
                if getattr(v, "zero_na", False):   # an edition whose missing taluks are 0 in the source
                    a = np.where(a == 0, np.nan, a)
                out[y] = a
        for y in ys:
            if isinstance(v.s.cols[y], tuple):
                out[y] = self.india_values(v.s.cols[y][1], y, R) / (100.0 if v.ds == "india" and v.pct100 else 1.0)
        return out

    def write_hex(self, v, res):
        R = self.R(res)
        ys = v.s.res_years.get(res)
        if not ys:
            return
        arr = self.years_values(v, ys, R)
        if v.kind == "count":
            for y in ys:
                if not isinstance(v.s.cols[y], tuple):
                    self.st["totals"].setdefault(v.s.cols[y], {})[str(res)] = float(np.nansum(arr[y]))
        masks = {}   # year -> cells with no booth data (their AC's), written with the NA code (q["na"]): grey in the app
        if v.ds == "politics":
            for y in ys:
                na = self.na.get((v.house, y))
                if na:
                    if res == max(self.all_res):
                        a, m = arr[y].copy(), np.isin(R.ids["a"], na)
                    else:
                        a, m = self.coarse_masked(v, y, R, arr[y], na)
                    a[m] = np.nan
                    arr[y], masks[y] = a, m
        # categories u8; every other series u16, shares too: u8's 0.004 step wiped out small shares (NOTA 0.4-1.2%,
        # non-residential built-up, water, industrial land); u16 (sqrt for shares) keeps them, 0 stays exactly 0
        v.s.dtype = "u8" if v.kind == "cat" else "u16"
        q = hexes.quant_params(v.s, [arr[y] for y in ys], na=bool(masks))
        hexes.write_series(res, v.s, arr, q, na_masks=masks or None)
        files = [self.data / "hex" / f"h{res}" / "v" / v.s.bin_name(y) for y in ys]
        if v.kind == "count":   # what the published file adds up to, against the values written (quantising)
            for y, f in zip(ys, files):
                if not isinstance(v.s.cols[y], tuple):
                    t = self.st["totals"][v.s.cols[y]]
                    t[f"w{res}"] = float(np.nansum(arr[y]))
                    t[f"f{res}"] = float(np.nansum(hexes.decode(f.read_bytes(), q)))
        self.st["q"][f"{res}/{v.id}"] = q
        self.st["bins"][f"{res}/{v.id}"] = _file_sig(files)

    # ---- unit values ------------------------------------------------------------------------------
    def agg_res(self, v, y):
        rs = [r for r in self.all_res if y in v.s.res_years.get(r, [])]
        return max(rs) if rs else None

    def unit_values(self, v):
        years = v.s.years or [None]
        per = {lvl: [] for lvl in LEVELS}
        for y in years:
            r = self.agg_res(v, y)
            lv = self.unit_year(v, y, r) if r else None
            for lvl in LEVELS:
                n = len(self.units[lvl])
                a = lv[lvl] if lv is not None else np.full(n, np.nan)
                if v.kind == "cat":
                    per[lvl].append([int(x) if np.isfinite(x) else None for x in a])
                else:
                    k = 7 if v.kind == "count" else 5
                    per[lvl].append([_num(x, k) for x in a])
            if v.ds == "politics":
                self.unit_na[(v.id, y)] = {lvl: sum(1 for x in per[lvl][-1] if x is None) for lvl in LEVELS}
        build._write_unit_files(v.id, {"y": years, **per})
        return per

    def unit_year(self, v, y, r):
        """{level: values} of one year (None: no unit values).
          election series with an official equivalent (Poc.is_official): the official ECI results (Poc.official),
            as India Hex's units; NA where there is no official result
          other election series: the team's sums, masked first (no-booth-data ACs), then aggregated; NA where the
            team's votes in the unit are under COVERAGE_MIN of the official votes (Poc.unit_coverage)
          India Hex layers: India Hex's own unit values (its units/v files); medians: the median of the unit's cells"""
        R = self.R(r)
        col = v.s.cols[y]
        if isinstance(col, tuple):
            lv = self.india_unit_values(col[1], y)
            if lv is None:
                a = self.india_values(col[1], y, R)
                lv = R.agg().sums(a) if v.kind == "count" else R.agg().wmean(a)
            return {lvl: a / 100.0 for lvl, a in lv.items()} if v.ds == "india" and v.pct100 else lv
        if v.kind == "median":
            return R.agg().medians(self.years_values(v, [y], R)[y])
        if v.ds == "politics" and self.is_official(v):
            O, (core, sfx) = self.official(v.house, y), self.core_of(v)
            if O is None:
                return None
            if v.kind == "count":
                return self.off_sums(v.house, y, core + sfx, sfx)
            return self.rule_values(v, y, lambda m: self.off_sums(v.house, y, m, sfx), official=O) if v.rule else None
        na = self.na.get((v.house, y)) if v.ds == "politics" else None
        if v.kind == "count":
            lv = self.count_sums(col, r, na)
        elif v.kind == "mean":
            a = self.years_values(v, [y], R)[y]
            if na:
                a = np.where(np.isin(R.ids["a"], na), np.nan, a)
            lv = R.agg().wmean(a)
            if na:
                lv["ac"] = lv["ac"].copy()
                lv["ac"][na] = np.nan
        elif v.rule and v.rule["t"] != "tie":   # a yes/no tie flag has no unit value: it is not a winner
            h = v.house
            lv = self.rule_values(v, y, lambda m: self.count_sums(self.colof[(h, y, m)], r, na) if self.colof.get((h, y, m)) else None)
        else:
            return None
        if lv is not None and v.ds == "politics":
            cov = self.unit_coverage(v.house, y, self.core_of(v)[1])
            if cov is not None:
                lv = {lvl: np.where(cov[lvl] >= COVERAGE_MIN, a, np.nan) for lvl, a in lv.items()}
        return lv

    def india_unit_values(self, vid, y):
        """India Hex's own unit values of a borrowed layer and year (its units/v/<id>/<level>.json, by India Hex's unit
        ids), on this environment's units by key; None if India Hex has none."""
        I = self.india()
        iv = I["vars"][vid]
        d = (self.root / "shards" / iv["shard"] / "data" if iv.get("shard") else self.india_site / "data") / "units" / "v" / vid
        if not (d / "ac.json").exists():
            return None
        if "uid" not in I:
            IU = json.loads((self.india_site / "data" / "units.json").read_text(encoding="utf-8"))
            I["uid"] = {lvl: {u["key"]: u["id"] for u in IU[lvl]} for lvl in LEVELS}
        out = {}
        for lvl in LEVELS:
            f = json.loads((d / f"{lvl}.json").read_text(encoding="utf-8"))
            if y not in f["y"]:
                return None
            row, o = f["v"][f["y"].index(y)] or [], f.get("o") or 0
            a = np.full(len(self.units[lvl]), np.nan)
            for u in self.units[lvl]:
                j = I["uid"][lvl].get(u["key"], -1) - o
                if 0 <= j < len(row) and row[j] is not None:
                    a[u["id"]] = row[j]
            out[lvl] = a
        return out

    def rule_values(self, v, y, sums, levels=LEVELS, official=None, hexagon=False):
        """A ratio or categorical election series from summed counts: sums(measure) -> {level: array} (a list of
        measures is added up). official (Poc.official): winners and margins are the official ones. hexagon: cells
        (H6/H7 from H8 cells), with the team's categories and its NA under 1 vote."""
        rule, h = v.rule, v.house
        if not rule:
            return None

        def S(measure):
            if isinstance(measure, list):
                parts = [S(m) for m in measure]
                if not parts or any(x is None for x in parts):
                    return None
                return {lvl: np.sum([x[lvl] for x in parts], axis=0) for lvl in levels}
            return sums(measure)
        out = {}
        t = rule["t"]
        if t == "share":
            num, den = S(rule["num"]), S(rule["den"])
            if num is None or den is None:
                return None
            with np.errstate(invalid="ignore", divide="ignore"):
                return {lvl: np.where(den[lvl] > 0, num[lvl] / den[lvl], np.nan) for lvl in levels}
        if t == "diff":   # derived margin: (plus - minus) / den x scale, from the summed votes
            a, b, den = S(rule["plus"].get(y)), S(rule["minus"].get(y)), S(rule["den"])
            if a is None or b is None or den is None:
                return None
            with np.errstate(invalid="ignore", divide="ignore"):
                return {lvl: np.where(den[lvl] > 0, (a[lvl] - b[lvl]) / den[lvl] * rule["scale"], np.nan) for lvl in levels}
        if t == "lead":   # derived lead: the category (party or alliance) with the most summed votes
            bs = [(b, S(ms)) for b, ms in rule["buckets"].get(y, [])]
            if not bs or any(x is None for _, x in bs):
                return None
            code = np.array([v.codes[norm(b)] for b, _ in bs], dtype="float64")
            for lvl in levels:
                m = np.vstack([x[lvl] for _, x in bs])
                tot = np.nansum(m, axis=0)
                out[lvl] = np.where(tot >= 1 if hexagon else tot > 0, code[np.argmax(np.nan_to_num(m), axis=0)], np.nan)
            return out
        if t not in ("margin", "winner", "tie"):
            return None
        sfx = rule.get("sfx", "")
        if official is not None and t in ("winner", "margin"):   # the official winner (elected or leading) and margin
            oth = v.codes.get("others")
            for lvl in levels:
                o = official[lvl]
                if t == "margin":
                    out[lvl] = np.asarray(o["mp"] if rule["pct"] else o["m"], dtype="float64")
                else:
                    out[lvl] = np.array([np.nan if w is None else v.codes.get(norm(w), np.nan if oth is None else oth)
                                         for w in o["w"]], dtype="float64")
            return out
        parties = rule["parties"] if t != "margin" else [p for p in self.parties.get((h, sfx), []) if p not in NOT_A_PARTY]
        of = rule.get("of") or "{p}_votes" + sfx
        ps = [S(of.format(p=p)) for p in parties]
        if any(x is None for x in ps) or not ps:
            return None
        oi = [i for i, p in enumerate(parties) if norm(p) in OTHERS]
        for lvl in levels:
            m = np.vstack([x[lvl] for x in ps])              # parties x units
            tot = np.nansum(m, axis=0)
            empty = (~(tot >= 1) if hexagon else ~(tot > 0)) | np.all(np.isnan(m), axis=0)
            m = np.nan_to_num(m)
            if t == "winner" and oi and not hexagon:   # Others (all minor candidates summed) is not a party
                allow = self.others_may_win(h, y, lvl, m.shape[1])
                m[oi] = np.where(allow, m[oi], -1.0)
            srt = np.sort(m, axis=0)
            top, second = srt[-1], (srt[-2] if len(ps) > 1 else np.zeros_like(srt[-1]))
            if t == "margin":
                mv = top - second
                if rule["pct"]:
                    tt = S("total_votes" + sfx)
                    with np.errstate(invalid="ignore", divide="ignore"):
                        mv = np.where(tt[lvl] > 0, mv / tt[lvl], np.nan)
                out[lvl] = np.where(empty, np.nan, mv)
            elif t == "winner":
                code = np.array([v.codes[norm(p)] for p in parties], dtype="float64")
                out[lvl] = np.where(empty, np.nan, code[np.argmax(m, axis=0)])
            else:
                yes, no = v.codes.get("yes"), v.codes.get("no")
                out[lvl] = np.where(empty, np.nan, np.where(top == second, yes, no)).astype("float64")
        return out

    # ---- checks ----------------------------------------------------------------------------------
    def check_totals(self, published=None):
        """Count columns: (1) the sum over all cells at H6, H7 and H8, against the guide's own Consistency figures
        (the differences are the source's: a coarser hexagon reaches further over the state border); (2) the
        published files against the values written (quantising); (3) the state row against the sum of the H8 cells."""
        rows, worst, guide_d, quant = 0, [], [], {f"h{r}": [] for r in self.all_res}
        for col, t in self.st["totals"].items():
            vals = [t.get(str(r)) for r in self.all_res if t.get(str(r)) is not None]
            for r in self.all_res:
                w, f = t.get(f"w{r}"), t.get(f"f{r}")
                if w is not None and f is not None and abs(w) > 0:
                    quant[f"h{r}"].append((abs(f - w) / abs(w) * 100, col))
            if len(vals) < 2:
                continue
            rows += 1
            ref = max(abs(x) for x in vals) or 1.0
            spread = (max(vals) - min(vals)) / ref * 100
            g = self.consist.get(col) or {}
            ours = {r: (t[str(r)] / t["8"] * 100 if t.get("8") and t.get(str(r)) is not None else None) for r in (7, 6)}   # as the guide: H7/H8 x 100
            for r in (7, 6):
                gv = g.get(f"h{r}")
                if ours[r] is not None and isinstance(gv, (int, float)):
                    guide_d.append(abs(ours[r] - gv))
            worst.append((spread, col, {f"h{r}": _num(t.get(str(r)), 10) for r in self.all_res},
                          {"guide_h7_vs_h8_pct": g.get("h7"), "guide_h6_vs_h8_pct": g.get("h6")}))
        worst.sort(key=lambda w: -w[0])
        out = {"rule": "sum of every count column over all cells at H6, H7 and H8; the guide's Consistency sheet has the same "
                       "comparison (total H7/H6 vs H8)",
               "columns": rows, "within_0.05pct": sum(1 for w in worst if w[0] <= 0.05),
               "within_0.5pct": sum(1 for w in worst if w[0] <= 0.5),
               "same_as_guide_within_0.1pp": f"{sum(1 for d in guide_d if d <= 0.1)} of {len(guide_d)}",
               "largest_differences": [{"column": c, "diff_pct": round(s, 4), **v, **g} for s, c, v, g in worst[:12]],
               "published_files_vs_values_written_pct": {
                   r: {"columns": len(q), "max": _num(max(q)[0], 3) if q else None, "worst": max(q)[1] if q else None,
                       "over_0.1pct": sum(1 for x in q if x[0] > 0.1)} for r, q in quant.items()}}
        if published:   # the state row of a count series = the sum of its H8 cells (written to 7 significant digits)
            diffs = []
            acs = []   # the ACs of a count add up to its state row (the team's sums; NA units left out)
            for v in self.vars:
                if v.kind != "count" or v.id not in published or self.is_official(v):   # official: ECI's, not the cells'
                    continue
                for i, y in enumerate(published[v.id]["y"]):
                    col = v.s.cols.get(y)
                    t = self.st["totals"].get(col) if isinstance(col, str) else None
                    sv = published[v.id]["v"]["state"][i][0]
                    ref = t.get("w8", t.get("8")) if t else None   # the values written (no-booth-data cells masked)
                    if ref and sv is not None:
                        diffs.append((abs(sv - ref) / abs(ref) * 100, f"{v.id} {y}"))
                    av = [x for x in published[v.id]["v"]["ac"][i] if x is not None]
                    if sv and av and v.ds != "india" and not any(x is None for x in published[v.id]["v"]["ac"][i]):
                        acs.append((abs(sum(av) - sv) / abs(sv) * 100, f"{v.id} {y}"))
            acs.sort(reverse=True)
            out["sum_of_acs_vs_state_row_pct"] = {"series_years": len(acs), "max": _num(acs[0][0], 3) if acs else None,
                                                  "over_0.1pct": [f"{n} {_num(d, 3)}" for d, n in acs if d > 0.1][:10]}
            out["state_row_vs_sum_of_h8_cells_pct"] = {"series_years": len(diffs), "max": _num(max(diffs)[0], 3) if diffs else None,
                                                       "over_0.001pct": sum(1 for d in diffs if d[0] > 0.001)}
        return out

    def check_official(self):
        """AC sums of the voter-area total votes against the official EVM AC totals (results store)."""
        spec = self.cfg.get("results") or {}
        root = Path(spec.get("root", ""))
        out = {}
        try:
            els = json.loads((root / "elections.json").read_text(encoding="utf-8"))
        except OSError:
            return {"note": "no results store"}
        for (h, y) in self.elections:
            col = self.colof.get((h, y, "total_votes_area_est"))
            e = next((e for e in els if e["state"] == self.state_code and e["house"] == self.houses[h]["results"] and e["year"] == y), None)
            if not col or not e:
                continue
            c = pq.read_table(root / e["key"] / "candidates.parquet", columns=["level", "unit_no", "evm_votes"]).to_pandas()
            c = c[c.level == "ac"]
            evm = c.groupby("unit_no").evm_votes.sum(min_count=1)
            u = pq.read_table(root / e["key"] / "units.parquet", columns=["level", "unit_no", "unit_name", "total_valid", "postal_valid", "winner_party"]).to_pandas()
            u = u[u.level == "ac"].set_index("unit_no")
            alt = u.total_valid - u.postal_valid.fillna(0)
            sums = self.count_sums(col)["ac"]
            bcol = self.colof.get((h, y, "total_votes"))
            booth = self.count_sums(bcol)["ac"] if bcol else None
            # AC winner from the summed voter-area party votes, against the official winner (other parties: Others)
            parties = [p for p in self.parties.get((h, "_area_est"), []) if p not in NOT_A_PARTY]
            pv = [self.count_sums(self.colof[(h, y, f"{p}_votes_area_est")])["ac"] for p in parties if (h, y, f"{p}_votes_area_est") in self.colof]
            named = {norm(p) for p in parties if norm(p) not in OTHERS}
            cov = self.coverage.get(y, {})
            na = set(self.na.get((h, y), []))
            rows = []
            for au in self.units["ac"]:
                no = au["no"]
                off = evm.get(no)
                basis = "candidates evm_votes"
                if off is None or pd.isna(off):
                    off, basis = alt.get(no), "total_valid - postal_valid"
                if off is None or pd.isna(off) or not off or au["id"] in na:
                    continue
                i = au["id"]
                win = None
                if len(pv) == len(parties) and parties:
                    m = np.array([x[i] for x in pv])
                    win = norm(parties[int(np.nanargmax(m))]) if np.isfinite(m).any() and np.nansum(m) > 0 else None
                ow = norm(u.winner_party.get(no) or "")
                ow = ow if ow in named else "others"
                rows.append({"ac": no, "name": au["name"], "poc": round(float(sums[i]), 1), "official_evm": int(off),
                             "diff_pct": round(float((sums[i] - off) / off * 100), 2) if np.isfinite(sums[i]) else None,
                             "booth_location_diff_pct": round(float((booth[i] - off) / off * 100), 2) if booth is not None and np.isfinite(booth[i]) else None,
                             "votes_placed_pct": cov.get(no), "winner_same": (win == ow) if win else None, "basis": basis})
            ad = np.array([abs(r["diff_pct"]) for r in rows if r["diff_pct"] is not None])
            bd = np.array([abs(r["booth_location_diff_pct"]) for r in rows if r["booth_location_diff_pct"] is not None])
            full = [r for r in rows if isinstance(r["votes_placed_pct"], (int, float)) and r["votes_placed_pct"] >= 99]
            fd = np.array([abs(r["diff_pct"]) for r in full if r["diff_pct"] is not None])
            over = sorted((r for r in rows if r["diff_pct"] is not None and abs(r["diff_pct"]) > 2), key=lambda r: r["diff_pct"])
            tot_off = sum(r["official_evm"] for r in rows)
            stat = lambda a: {"median_abs_diff_pct": _num(np.median(a), 3), "max_abs_diff_pct": _num(a.max(), 4)} if len(a) else {}
            out[f"{h}{y}"] = {
                "election": e["key"], "acs_compared": len(rows), "na_acs_left_out": len(na), **stat(ad),
                "over_2pct": len(over),
                "acs_with_99pct_votes_placed": {"acs": len(full), **stat(fd), "over_2pct": int((fd > 2).sum())},
                "booth_location_total_votes": stat(bd),
                "state_poc_vs_official_pct": _num((sum(r["poc"] for r in rows) - tot_off) / tot_off * 100, 4) if tot_off else None,
                "ac_winner_same_as_official": f"{sum(1 for r in rows if r['winner_same'])} of {sum(1 for r in rows if r['winner_same'] is not None)}",
                "acs_over_2pct": [[r["ac"], r["name"], r["diff_pct"], r["votes_placed_pct"]] for r in over]}
        return out

    def check_shares(self, published):
        """Sum of the recomputed party shares (incl. others and NOTA) per unit, as published: 100 ± 0.1."""
        out = {}
        for (h, sfx), parties in sorted(self.parties.items()):
            for y in sorted({y for (hh, y) in self.elections if hh == h}):
                ids = [f"{h}_{p}_vote_share{sfx}" for p in parties]
                if not all(i in published for i in ids):
                    continue
                yi = published[ids[0]]["y"].index(y) if y in published[ids[0]]["y"] else None
                if yi is None:
                    continue
                res = {}
                for lvl in LEVELS:
                    arr = [published[i]["v"][lvl][yi] for i in ids]
                    tot = [sum(x for x in col if x is not None) * 100 for col in zip(*arr) if any(x is not None for x in col)]
                    bad = [round(t, 3) for t in tot if abs(t - 100) > 0.1]
                    res[lvl] = {"units": len(tot), "off_by_more_than_0.1": len(bad), **({"examples": bad[:5]} if bad else {})}
                out[f"{h}{y}{sfx}"] = res
        return out

    def sizes(self):
        by, big, total = defaultdict(int), (0, ""), 0
        for p in self.out.rglob("*"):
            if not p.is_file() or p.name == "build_report.json":
                continue
            n = p.stat().st_size
            total += n
            rel = p.relative_to(self.out).as_posix()
            m = re.match(r"^data/hex/(h\d)/", rel)
            by[m.group(1) if m else rel.split("/")[1] if rel.startswith("data/") and "/" in rel[5:] else rel] += n
            if n > big[0]:
                big = (n, rel)
        return {"total_mb": round(total / 1e6, 1), "by_part_mb": {k: round(v / 1e6, 2) for k, v in sorted(by.items())},
                "largest_file": {"path": big[1], "mb": round(big[0] / 1e6, 2)},
                "every_file_under_50mb": big[0] < MAX_FILE, "total_under_1gb": total < MAX_TOTAL}

    # ---- config ----------------------------------------------------------------------------------
    def client_config(self, series, st):
        cfg = C.Config(self.cfg)
        site = dict(self.cfg.get("site") or {})
        if not site.get("data_credit"):
            site["data_credit"] = " · ".join(self.credits + ([self.cfg["credit_extra"]] if self.cfg.get("credit_extra") else []))
        cfg["site"] = site
        cfg["defaults"] = {**self.india_cfg["defaults"], **(self.cfg.get("defaults") or {})}
        prefixes = {}
        for h, hv in self.houses.items():
            prefixes[f"poc_{h}"] = {"prefix": f"{h}_", "menu": ["Elections", self.cfg["scope_name"], hv["label"]], "states": [self.state_key]}
        cfg["variables"] = {"datasets": prefixes, "featured": (self.cfg.get("variables") or {}).get("featured", [])}
        p = self.out / "config.json"
        try:
            old = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            old = None
        build.write_client_config(cfg, series, st)
        c = json.loads(p.read_text(encoding="utf-8"))
        extra = {v.id: v.extra for v in self.vars}
        for d in c["variables"]:
            d.update(extra.get(d["id"], {}))
            v = self.by_id.get(d["id"])
            if v is not None and v.ds == "politics":
                na = {str(y): self.na.get((v.house, y), []) for y in v.s.years}
                if any(na.values()):
                    d["na_acs"] = na
                    d["na_label"] = self.cfg.get("na_label", "No booth data")
                if self.is_official(v):   # unit values are the official ECI results (India Hex's flag)
                    d["official"] = True
        for k in ("basemaps", "overlays", "features", "ui", "boundaries"):
            c.pop(k, None)
        c["site"] = site
        # key figures shown upfront in the panel, with the POC's ids: top level (a `ui` block would replace India's)
        for k in ("panel_upfront", "panel_upfront_elections"):
            if self.cfg.get(k):
                c[k] = list(self.cfg[k])
        c["scope_name"], c["env"], c["bbox"] = self.cfg["scope_name"], self.cfg["env"], self.bbox
        if old and {k: v for k, v in old.items() if k != "version"} == {k: v for k, v in c.items() if k != "version"}:
            c["version"] = old["version"]
        p.write_text(json.dumps(c, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return c

    # ---- run --------------------------------------------------------------------------------------
    def run(self):
        log(f"poc: {self.cfg['env']} -> {self.out}")
        self.read_guides()
        self.catalogue()
        self.by_id = {v.id: v for v in self.vars}
        if self.only:
            bad = sorted(self.only - set(self.by_id))
            if bad:
                raise SystemExit(f"--only: unknown variable(s) {bad}")
        log(f"catalogue: {len(self.vars)} variables "
            f"({sum(1 for v in self.vars if v.ds == 'politics')} political, {sum(1 for v in self.vars if v.ds == 'economy')} economy, "
            f"{sum(1 for v in self.vars if v.ds == 'india')} India Hex; {len(self.derived_ids)} political worked out here)")
        partial = bool(self.only)
        if partial and (self.data / "units.json").exists():
            self.load_geography()
        else:
            self.geography()
        self.empty_acs()
        todo = [v for v in self.vars if not self.only or v.id in self.only]

        # hexagon files, per resolution (finest first)
        for res in self.res:
            log(f"h{res}: {len(todo)} variables")
            for i, v in enumerate(todo):
                self.write_hex(v, res)
                if i % 100 == 99:
                    log(f"  h{res}: {i + 1}/{len(todo)}")
            if 8 not in self.res or res != 8:
                self.ctx.pop(res, None)   # keep H8 (unit values); free the coarser ones
        if not self.only:
            self.borrow_agreement()
        for v in self.vars:   # the series' storage type in config.json: its H8 file's, else its finest
            q = next((self.st["q"].get(f"{r}/{v.id}") for r in self.all_res if self.st["q"].get(f"{r}/{v.id}")), None)
            if q:
                v.s.dtype = q["dtype"]

        # unit values (counts first: ratios reuse their sums)
        log("unit values")
        published = {}
        for v in sorted(todo, key=lambda v: v.kind != "count"):
            per = self.unit_values(v)
            published[v.id] = {"y": v.s.years or [None], "v": per}

        # official AC/PC results joined to these units
        rseries = []
        if self.cfg.get("results"):
            if partial:
                rseries = results.cached_series(self.cfg, self.st)
            else:
                log("results: official AC/PC results")
                if not self.st.get("results_colours"):
                    try:
                        ist = json.loads((self.india_site / "data" / ".build.json").read_text())
                        self.st["results_colours"] = {k: v for k, v in (ist.get("results_colours") or {}).items() if k == self.state_key}
                    except (OSError, ValueError):
                        pass
                rseries = results.build(self.cfg, self.st, self.units, obj_sig(self.units))

        # stale files of earlier builds (only this environment's folder)
        if not partial:
            self.clean(rseries)

        # class breaks, config.json
        series = [v.s for v in self.vars]
        missing = [v.id for v in self.vars if not any(self.st["q"].get(f"{r}/{v.id}") for r in v.s.res_years)]
        if missing:
            raise RuntimeError(f"no hexagon files yet for {missing[:5]}...: run a full build first")
        build.compute_breaks(series, self.st)
        c = self.client_config(series + rseries, self.st)
        self.save_state()

        # report
        self.report(c, published, partial)
        log(f"done in {time.time() - self.t0:.0f}s · {self.rep['sizes']['total_mb']} MB")

    def clean(self, rseries):
        keep_bins = {(r, v.s.bin_name(y)) for v in self.vars for r, ys in v.s.res_years.items() for y in ys}
        n = 0
        for r in self.all_res:
            d = self.data / "hex" / f"h{r}" / "v"
            for f in d.glob("*.bin") if d.exists() else []:
                if (r, f.name) not in keep_bins:
                    f.unlink()
                    n += 1
        ids = {v.id for v in self.vars} | {s.id for s in rseries}
        ud = self.data / "units" / "v"
        for d in ud.iterdir() if ud.exists() else []:
            if d.is_dir() and d.name not in ids:
                for f in d.glob("*"):
                    f.unlink()
                d.rmdir()
                n += 1
        live = {f"{r}/{v.id}" for v in self.vars for r in v.s.res_years}
        for k in ("q", "bins"):
            self.st[k] = {x: y for x, y in self.st[k].items() if x in live}
        if n:
            log(f"  removed {n} stale files")

    def save_state(self):
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(self.st, separators=(",", ":"), default=str), encoding="utf-8")

    def report(self, c, published, partial):
        p = self.out / "build_report.json"
        try:
            prev = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            prev = {}
        rep = prev if partial else {}
        chk = rep.setdefault("checks", {})
        chk["state_totals_across_resolutions"] = self.check_totals(published)
        if self.label_rep:
            chk["labels"] = self.label_rep
        if not partial:
            chk["ac_sums_vs_official_evm"] = self.check_official()
            chk["shares_sum_to_100"] = self.check_shares(published)
            chk["empty_acs"] = self.rep["checks"]["empty_acs"]
            g = self.rep.get("geography", {})
            chk["cells_have_ac_and_district"] = {k: {kk: vv for kk, vv in v.items() if kk != "unmatched_district_names"}
                                                 for k, v in g.items() if k.startswith("h")}
            chk["unmatched_district_names"] = {k: v.get("unmatched_district_names", {}) for k, v in g.items() if k.startswith("h")}
            rep["ac_outlines"] = g.get("ac_outlines")
            rep["by_ac_rows_dropped"] = self.rep["byac_dropped"]
        self.rep["sizes"] = chk["sizes"] = self.sizes()
        vs = [d for d in c["variables"]]
        rep.update({
            "generated": time.strftime("%Y-%m-%d %H:%M:%S"), "run_seconds": round(time.time() - self.t0),
            "run": {"res": self.res, "only": sorted(self.only) if self.only else None},
            "env": self.cfg["env"], "scope_name": self.cfg["scope_name"], "version": c["version"],
            "cells": c.get("cells"), "units": {k: len(v) for k, v in self.units.items()},
            "variables": {"total": len(vs), "by_source": dict(Counter(self.by_id[d["id"]].ds for d in vs)),
                          "by_group": dict(Counter(d["group"] for d in vs)), "by_audit": dict(Counter(d.get("audit") for d in vs)),
                          "by_method": dict(Counter(d.get("method") for d in vs)),
                          "series_years": sum(len(d["years"] or [None]) for d in vs),
                          "files": sum(len(ys) for d in vs for ys in d["res_years"].values())},
            "results": {"elections": [e["key"] for e in (c.get("results") or {}).get("elections", [])],
                        "map_series": sum(len(e["maps"]) for e in (c.get("results") or {}).get("elections", []))},
            "derived": self.derived_ids, "borrowed": self.borrowed, "borrow_agreement": self.st.get("agree"),
            "unit_values": self.unit_report(published),
            "columns_without_guide_row": self.unmatched["no_guide"], "columns_without_audit_row": self.unmatched["no_audit"],
            "notes": self.rep["notes"],
        })
        p.write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
        self.rep["final"] = rep

    def unit_report(self, published):
        """Election unit values: which series are official and which the team's sums, NA units per election and level,
        and the published AC winners against the official ones (the seats)."""
        pol = [v for v in self.vars if v.ds == "politics" and v.id in published]
        out = {"official": sorted(v.id for v in pol if self.is_official(v)),
               "team_sums": sorted(v.id for v in pol if not self.is_official(v)), "na_units": {}, "winners": {}}
        for v in pol:
            src = "official" if self.is_official(v) else "team_sums"
            for (vid, y), n in self.unit_na.items():
                if vid == v.id and any(n[lvl] < len(self.units[lvl]) for lvl in LEVELS):   # not a series without unit values (tie flags)
                    d = out["na_units"].setdefault(f"{v.house}{y}", {}).setdefault(src, {lvl: 0 for lvl in LEVELS})
                    for lvl in LEVELS:
                        d[lvl] = max(d[lvl], n[lvl])
        for (h, y) in self.elections:
            O = self.official(h, y)
            for sfx in ("_area_est", ""):
                vid = f"{h}_winner_by_votes{sfx}"
                if O is None or vid not in published or y not in published[vid]["y"]:
                    continue
                v, i = self.by_id[vid], published[vid]["y"].index(y)
                cats = v.s.categories
                pub = published[vid]["v"]["ac"][i]
                seats = Counter(cats[x]["label"] if x is not None else "none" for x in pub)
                named = {norm(p) for p in self.named(h)}
                diff = [self.units["ac"][j]["no"] for j, (x, w) in enumerate(zip(pub, O["ac"]["w"]))
                        if x is not None and w is not None and cats[x]["id"] != (norm(w) if norm(w) in named else "others")]
                out["winners"][f"{h}{y}{sfx}"] = {"ac_seats": dict(seats.most_common()), "ac_differing_from_official": diff}
        return out

    def borrow_agreement(self):
        """POC's own year against India Hex's same year, where a borrowed layer joins a POC series (finest common res)."""
        out = {}
        for b in self.borrowed:
            if not b.get("into"):
                continue
            v = self.by_id[b["into"]]
            I = self.india()["vars"][b["id"]]
            for y in [y for y in v.s.years if not isinstance(v.s.cols[y], tuple)]:
                rs = [r for r in self.all_res if y in v.s.res_years.get(r, []) and y in (I["res_years"].get(str(r)) or [])]
                if not rs:
                    continue
                R = self.R(max(rs))
                a = self.years_values(v, [y], R)[y]
                b_ = self.india_values(b["id"], y, R)
                ok = np.isfinite(a) & np.isfinite(b_)
                if ok.sum() > 10:
                    out[f"{b['into']} {y} vs India Hex {b['id']}"] = {
                        "res": max(rs), "cells": int(ok.sum()), "correlation": _num(np.corrcoef(a[ok], b_[ok])[0, 1], 4),
                        "mean_abs_diff": _num(np.abs(a[ok] - b_[ok]).mean(), 4), "poc_mean": _num(a[ok].mean(), 4), "india_mean": _num(b_[ok].mean(), 4)}
        self.st["agree"] = out


def _args(argv=None):
    p = argparse.ArgumentParser(prog="pipeline/poc.py", description="Build a team-only environment's plaintext data tree.")
    p.add_argument("--config", default="india_hex_kapoc.yaml", help="the environment's settings (default india_hex_kapoc.yaml)")
    p.add_argument("--res", default=None, help="resolutions whose hexagon files are written, e.g. 6,7 (default: all)")
    p.add_argument("--only", default=None, help="variable ids to rebuild, comma separated (after a full build)")
    return p.parse_args(argv)


def main(argv=None):
    a = _args(argv)
    root = Path(__file__).resolve().parent.parent
    cfg_path = Path(a.config)
    if not cfg_path.is_absolute():
        cfg_path = (Path.cwd() / cfg_path) if (Path.cwd() / cfg_path).exists() else root / cfg_path
    _bind(cfg_path.resolve())
    res = [int(x) for x in a.res.split(",")] if a.res else None
    only = [x.strip() for x in a.only.split(",") if x.strip()] if a.only else None
    Poc(cfg_path.resolve(), res=res, only=only).run()


if __name__ == "__main__":
    if not __package__:   # run as a script (python -I pipeline/poc.py): put the repository root on the path
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    main()
