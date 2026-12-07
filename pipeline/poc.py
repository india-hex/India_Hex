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
Variables Audit. The economy files and the audit are optional. India Hex's own machinery does the work: hexes (index,
quantising, value files), geo (units, boundaries), build (class breaks, client config, index decoding), results
(official AC/PC results) and catalog (Series, name inference).

Geography: the cells are every h3_index of the per-hexagon files at each resolution. Cell -> AC is main_ac_no, cell ->
district is district_of_hexagon_centre matched to India Hex's district names (other names: the AC's district), cell ->
PC is AC -> PC of India Hex's units. Unit keys are India Hex's, so the official results join by key.

Unit values (data/units/v/<series>/<level>.json), from H8:
  counts     AC = sum(value x hexagon_share_in_ac) over the by-AC rows; district and state = sum of the cells whose
             centre is in them; PC = sum of its ACs
  ratios     vote shares, turnout, margins and winners recomputed from those sums (ratio of sums, top two, argmax)
  averages   area-weighted mean: by-AC overlap area for ACs and PCs, the cell's area for districts and the state
  medians    null
A layer with no H8 (some India Hex layers) uses its finest resolution, with that resolution's by-AC file.
An AC with no booth data in an election is listed in the series' na_acs: its hexagons are NA (grey) and its AC value
is null.
"""
import argparse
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


LABEL_MAX = 70


def short_label(lab, shared_prefixes=(), categorical=False):
    """A label fit for the variable menu: a categorical series without its list of categories; a label over
    LABEL_MAX characters without its explanation (after a colon, unless the part before it is shared by the group's
    labels; parentheses; after the first comma; after a semicolon). '(voter area)' at the end stays."""
    if categorical:
        lab = re.sub(r"\s*\([^()]*\bor\b[^()]*\)(?=( \(voter area\))?$)", "", lab)
    if len(lab) <= LABEL_MAX:
        return lab
    sfx = " (voter area)" if lab.endswith(" (voter area)") else ""
    core = lab[: -len(sfx)] if sfx else lab
    if ": " in core:
        pre, post = core.split(": ", 1)
        core = (post[:1].upper() + post[1:]) if pre in shared_prefixes else pre
    if len(core) > LABEL_MAX:
        core = re.sub(r"\s*\([^()]*\)", "", core)
    if len(core) > LABEL_MAX:
        i = core.find(", ", 25)
        core = core[:i] if i > 0 else core
    if len(core) > LABEL_MAX:
        core = core.split("; ", 1)[0]
    return core.strip(" ,;:") + sfx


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
        self.area = R.area

    def _bin(self, g, w, n):
        return np.bincount(g, weights=w, minlength=n)[:n]

    def sums(self, v):
        v = np.asarray(v, dtype="float64")
        fin = np.isfinite(v)
        rv = v[self.rp]
        rf = np.isfinite(rv)
        na = self.n["ac"]
        ac = self._bin(self.ra[rf], rv[rf] * self.rs[rf], na)
        acn = np.bincount(self.ra[rf], minlength=na)[:na]
        ac = np.where(acn > 0, ac, np.nan)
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
            for base, cols, unit in self.economy_groups(eco):
                self.vars.append(self.economy_var(base, cols, unit, eco, eorder))
        pre = Counter((v.s.group, v.s.label.split(": ", 1)[0]) for v in self.vars if ": " in v.s.label)
        for v in self.vars:   # menu labels (India Hex layers keep their own)
            shared = {p for (g, p), n in pre.items() if g == v.s.group and n >= 3}
            v.s.label = short_label(v.s.label, shared, v.kind == "cat")
        self.borrow()
        for v in self.vars:
            ov = (self.cfg.get("variables") or {}).get("overrides", {}).get(v.id) or {}
            for k, val in ov.items():
                setattr(v.s, k, val)
        self.vars.sort(key=lambda v: (v.rank, v.order))
        ids = Counter(v.id for v in self.vars)
        dup = [i for i, n in ids.items() if n > 1]
        if dup:
            raise ValueError(f"duplicate variable ids: {dup}")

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
            s.format, s.agg, s.density, s.ramp = ("pct" if pct else "int"), "mean", False, "viridis"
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

    def economy_groups(self, eco):
        """[(base, {period: column}, unit)] in file order."""
        groups, kinds, unit_of, first = defaultdict(dict), defaultdict(set), {}, {}
        for i, (col, (typ, rs)) in enumerate(eco.items()):
            if self.is_ident(col) or typ in ("string", "large_string"):
                continue
            m = re.match(r"^(.*?)(?: \(([^()]*)\))?$", col)
            name, unit = m.group(1), m.group(2) or ""
            base, per, kind = self.economy_period(name)
            if kind == "mid":
                groups[("mid", base)][per] = col
            else:
                groups[("n", base)][per] = col
            unit_of[col] = unit
            first.setdefault(base, i)
        out = []
        for (k, base), cols in groups.items():
            if k == "mid" and (len(cols) < 2 or ("n", base) in groups):   # a lone mid-name period stays in the name
                for per, col in cols.items():
                    out.append((col.split(" (")[0], {None: col}, unit_of[col]))
                continue
            out.append((base, cols, unit_of[next(iter(cols.values()))]))
        out.sort(key=lambda x: min(first.get(x[0], 0), *(first.get(self.economy_period(c.split(" (")[0])[0], 0) for c in x[1].values())))
        return out

    def economy_var(self, base, cols, unit, eco, eorder):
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
        return Var(s, "economy", kind, pct100=unit == "%", rank=3, order=eorder[cols[pers[0]]], extra=extra)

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
                into.extra["source_by_year"] = {str(y): "India Hex" for y in add}
                self.borrowed.append({"id": b["id"], "into": into.id, "years": add})
                continue
            sid = b.get("as", b["id"])
            s = catalog.Series(id=sid, dataset="india", group=b.get("group") or iv["group"], file="",
                               cols={y: ("india", b["id"]) for y in want})
            for k in ("label", "unit", "note", "ramp", "format", "density", "scale", "diverging", "default_year"):
                if k in iv:
                    setattr(s, k, iv[k])
            s.note = ""
            kind = "median" if iv.get("agg") == "median" else "count" if iv.get("agg") == "sum" else "mean"
            s.agg = iv.get("agg") or {"count": "sum", "median": "median"}.get(kind, "mean")
            s.res_years = {r: [y for y in want if y in ys] for r, ys in ires.items() if r in self.all_res}
            s.res_years = {r: ys for r, ys in s.res_years.items() if ys}
            gi = max((i for i, v in enumerate(self.vars) if v.s.group == s.group), default=None)
            order = (self.vars[gi].order + 0.5) if gi is not None else 1e7
            v = Var(s, "india", kind, rank=3, order=order, india={y: b["id"] for y in want},
                    extra={"audit": "India Hex", "method": b.get("method", "direct"), "source": "India Hex", "theme": s.group})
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

    def count_sums(self, col, res=8):
        key = (col, res)
        if key not in self._sum_cache:
            R = self.R(res)
            ds = "politics" if col in self.pol_cols else "economy"
            self._sum_cache[key] = R.agg().sums(R.read(ds, [col])[col])
        return self._sum_cache[key]

    # ---- hexagon files ---------------------------------------------------------------------------
    def years_values(self, v, ys, R):
        """{period: float64 values in index order} for one resolution (categorical: codes)."""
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
                out[y] = a
        for y in ys:
            if isinstance(v.s.cols[y], tuple):
                out[y] = self.india_values(v.s.cols[y][1], y, R)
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
        if v.ds == "politics":
            for y in ys:
                na = self.na.get((v.house, y))
                if na:
                    arr[y] = arr[y].copy()
                    arr[y][np.isin(R.ids["a"], na)] = np.nan
        if v.kind == "cat":
            v.s.dtype = "u8"
        elif v.s.format == "pct":
            fin = np.concatenate([a[np.isfinite(a)] for a in arr.values()])
            v.s.dtype = "u8" if (not len(fin) or (fin.min() >= -1e-9 and fin.max() <= 1 + 1e-9)) else "u16"
        else:
            v.s.dtype = "u16"
        q = hexes.quant_params(v.s, [arr[y] for y in ys])
        hexes.write_series(res, v.s, arr, q)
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
            if lv is not None and v.ds == "politics":
                na = self.na.get((v.house, y))
                if na:
                    lv["ac"] = lv["ac"].copy()
                    lv["ac"][na] = np.nan
            for lvl in LEVELS:
                n = len(self.units[lvl])
                a = lv[lvl] if lv is not None else np.full(n, np.nan)
                if v.kind == "cat":
                    per[lvl].append([int(x) if np.isfinite(x) else None for x in a])
                else:
                    k = 7 if v.kind == "count" else 5
                    per[lvl].append([_num(x, k) for x in a])
        build._write_unit_files(v.id, {"y": years, **per})
        return per

    def unit_year(self, v, y, r):
        R = self.R(r)
        col = v.s.cols[y]
        if v.kind == "median":
            return None
        if v.kind in ("count", "mean") and not isinstance(col, tuple):
            if v.kind == "count":
                return self.count_sums(col, r)
            a = self.years_values(v, [y], R)[y]
            return R.agg().wmean(a)
        if isinstance(col, tuple):
            a = self.india_values(col[1], y, R)
            return R.agg().sums(a) if v.kind == "count" else R.agg().wmean(a)
        rule = v.rule
        if not rule:
            return None
        h = v.house

        def sums(measure):
            c = self.colof.get((h, y, measure))
            return self.count_sums(c, r) if c else None
        out = {}
        if rule["t"] == "share":
            num, den = sums(rule["num"]), sums(rule["den"])
            if num is None or den is None:
                return None
            with np.errstate(invalid="ignore", divide="ignore"):
                return {lvl: np.where(den[lvl] > 0, num[lvl] / den[lvl], np.nan) for lvl in LEVELS}
        if rule["t"] in ("margin", "winner", "tie"):
            parties = rule["parties"] if rule["t"] != "margin" else [p for p in self.parties.get((h, rule["sfx"]), []) if p not in NOT_A_PARTY]
            of = rule.get("of") or "{p}_votes" + rule["sfx"]
            ps = [sums(of.format(p=p)) for p in parties]
            if any(x is None for x in ps) or not ps:
                return None
            for lvl in LEVELS:
                m = np.vstack([x[lvl] for x in ps])              # parties x units
                tot = np.nansum(m, axis=0)
                srt = np.sort(np.nan_to_num(m), axis=0)
                top, second = srt[-1], (srt[-2] if len(ps) > 1 else np.zeros_like(srt[-1]))
                empty = ~(tot > 0) | np.all(np.isnan(m), axis=0)
                if rule["t"] == "margin":
                    mv = top - second
                    if rule["pct"]:
                        t = sums("total_votes" + rule["sfx"])
                        with np.errstate(invalid="ignore", divide="ignore"):
                            mv = np.where(t[lvl] > 0, mv / t[lvl], np.nan)
                    out[lvl] = np.where(empty, np.nan, mv)
                elif rule["t"] == "winner":
                    code = np.array([v.codes[norm(p)] for p in parties], dtype="float64")
                    out[lvl] = np.where(empty, np.nan, code[np.argmax(np.nan_to_num(m), axis=0)])
                else:
                    yes, no = v.codes.get("yes"), v.codes.get("no")
                    out[lvl] = np.where(empty, np.nan, np.where(top == second, yes, no)).astype("float64")
            return out
        return None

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
            for v in self.vars:
                if v.kind != "count" or v.id not in published:
                    continue
                for i, y in enumerate(published[v.id]["y"]):
                    col = v.s.cols.get(y)
                    t = self.st["totals"].get(col) if isinstance(col, str) else None
                    sv = published[v.id]["v"]["state"][i][0]
                    if t and t.get("8") and sv is not None:
                        diffs.append((abs(sv - t["8"]) / abs(t["8"]) * 100, f"{v.id} {y}"))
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
        for k in ("basemaps", "overlays", "features", "ui", "boundaries"):
            c.pop(k, None)
        c["site"] = site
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
            f"{sum(1 for v in self.vars if v.ds == 'india')} India Hex)")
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
            "borrowed": self.borrowed, "borrow_agreement": self.st.get("agree"),
            "columns_without_guide_row": self.unmatched["no_guide"], "columns_without_audit_row": self.unmatched["no_audit"],
            "notes": self.rep["notes"],
        })
        p.write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
        self.rep["final"] = rep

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
