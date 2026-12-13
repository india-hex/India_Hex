"""Unit values from official results (one row per assembly constituency) for election datasets.

india_hex.yaml, per dataset:
  units_table:
    path:    .../karnataka_ae{year}_ac_official.parquet   ({year} filled in per election)
    state:   KARNATAKA                                   (state key as in units.json)
    key:     ac_no                                       (AC number column)
    weights: {votes_{year}: total_valid_{year}}          (series weight -> table column used to combine ACs)
    lead:    {column: lead_bucket_{year}, share: "{cat}_share_{year}"}
    na_flag: incomplete_booth_data                       (ACs whose missing cells the map draws grey)
    fallback: false     an AC without a value stays empty (default: the hexagon aggregate stands in)
    extra:   {located: booths_located_{year}}           (more AC columns, written beside the AC values)
    pc_map:  .../PB_2008_ac_pc.csv                       AC -> PC by this table (columns ac_no, pc_no; {year}
                                                         allowed) instead of the PC holding most of the AC's cells
    pc_table: {path: ..._pc_{year}.parquet, key: pc_no}  official PC rows (Lok Sabha): PC values are the table's
                                                         own (postal votes included) and the state combines PCs
    state_only: [2024]  years whose AC and PC numbers are on another seat map than the site's units (Assam's 2023
                        seats; pipeline/bcexport.py): the state value only, from the PC rows (pc_table) or else all
                        AC rows; AC, PC and district stay empty, as do the `extra` columns. Their rows are never
                        matched to the site's units by number (that would put them on other seats)

AC values are the table's own. PC, district and state values combine their ACs exactly: a share or
margin weighted by the share denominator (valid votes) equals summed party votes over summed valid
votes, turnout weighted by electors equals summed votes over summed electors, and counts are summed.
A unit's leading category is the one with the largest combined share. Districts group ACs by the
district holding most of the AC's H8 cells, so district values are approximate.

An AC without a value (e.g. incomplete booth data) is left out of its PC, district and state; the
unit files record how many were left out ("x"), so the site can say "excl. k ACs".
"""
import duckdb
import numpy as np

from .hexes import _sig4
from .util import file_sig, log

LEVELS = ("state", "district", "pc", "ac")


def table_path(spec, year):
    return spec["path"].format(year=year)


FORMAT = 2   # 2: whole numbers exact (was 5 significant digits)


def signature(series):
    spec = series.units_table
    if not spec:
        return None
    sig = [FORMAT, [file_sig(table_path(spec, y)) for y in series.years]]
    if spec.get("pc_map"):
        sig.append([file_sig(spec["pc_map"].format(year=y)) for y in series.years])
    if spec.get("pc_table"):
        sig.append([file_sig(spec["pc_table"]["path"].format(year=y)) for y in series.years])
    return sig


def _table(spec, year, cache={}):
    p = table_path(spec, year)
    if p not in cache:
        cache[p] = duckdb.sql(f"SELECT * FROM '{p}'").df()
    return cache[p]


def _read(path, cache={}):
    if path not in cache:
        cache[path] = duckdb.sql(f"SELECT * FROM '{path}'").df() if path.endswith(".parquet") else             duckdb.sql(f"SELECT * FROM read_csv_auto('{path}')").df()
    return cache[path]


def state_only(spec, year):
    """True for a year whose AC and PC numbers are not the site's units (units_table `state_only`)."""
    return int(year) in {int(y) for y in (spec or {}).get("state_only") or []}


def flagged_acs(spec, units, years):
    """{year: [site AC ids]} whose `na_flag` column is true (e.g. incomplete booth data); none in a state-only year."""
    if not spec or not spec.get("na_flag"):
        return None
    st = next(u["id"] for u in units["state"] if u["key"] == spec["state"])
    by_no = {u["no"]: u["id"] for u in units["ac"] if u["st"] == st}
    out = {}
    for y in years:
        if state_only(spec, y):
            out[str(y)] = []
            continue
        df = _table(spec, y)
        out[str(y)] = sorted(by_no[k] for k, f in zip(df[spec["key"]], df[spec["na_flag"]]) if bool(f))
    return out


def ac_district(ids8, n_ac):
    """District id holding most of each AC's H8 cells (-1 when the AC has none)."""
    a, d = ids8["a"].astype(np.int64), ids8["d"].astype(np.int64)
    ok = (a >= 0) & (d >= 0)
    out = np.full(n_ac, -1)
    if ok.any():
        pairs = np.unique(np.stack([a[ok], d[ok]]), axis=1, return_counts=True)
        (aa, dd), cnt = pairs
        order = np.lexsort((-cnt, aa))
        first = np.r_[True, aa[order][1:] != aa[order][:-1]]
        out[aa[order][first]] = dd[order][first]
    return out


def _combine(vals, wts, groups, n, how):
    """Combine AC values into n units by group id (wmean or sum), leaving out ACs without a value.
    Returns (values, left_out): NaN where a unit has no AC with a value; left_out = ACs skipped per unit."""
    inside = groups >= 0
    ok = inside & np.isfinite(vals)
    if wts is not None:
        ok &= np.isfinite(wts)
    left_out = np.bincount(groups[inside & ~ok], minlength=n)[:n]
    if how == "sum":
        s = np.bincount(groups[ok], weights=vals[ok], minlength=n)[:n]
        c = np.bincount(groups[ok], minlength=n)[:n]
        return np.where(c > 0, s, np.nan), left_out
    s = np.bincount(groups[ok], weights=vals[ok] * wts[ok], minlength=n)[:n]
    c = np.bincount(groups[ok], weights=wts[ok], minlength=n)[:n]
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(c > 0, s / c, np.nan), left_out


class Official:
    """Official AC rows of one dataset mapped onto the site's units."""

    def __init__(self, spec, units, ids8):
        self.spec, self.units = spec, units
        st = [u for u in units["state"] if u["key"] == spec["state"]]
        if not st:
            raise ValueError(f"units_table: state {spec['state']} not in units.json")
        self.state = st[0]["id"]
        self.n = {lvl: len(units[lvl]) for lvl in LEVELS}
        acs = [u for u in units["ac"] if u["st"] == self.state]
        self.ac_by_no = {u["no"]: u["id"] for u in acs}
        self.pc_by_no = {u["no"]: u["id"] for u in units["pc"] if u["st"] == self.state}
        self.ac_pc = np.array([u.get("pc", -1) for u in units["ac"]])
        self.ac_d = ac_district(ids8, self.n["ac"])
        self.n_district_fallback = 0

    def rows(self, year):
        """Table for `year` plus the site AC id of every row."""
        df = _table(self.spec, year)
        ids = df[self.spec["key"]].map(self.ac_by_no)
        missing = df[self.spec["key"]][ids.isna()].tolist()
        if missing:
            raise ValueError(f"{table_path(self.spec, year)}: AC numbers not in the site's {self.spec['state']} ACs: {missing[:10]}")
        return df, ids.astype(int).to_numpy()

    def pc_rows(self, year):
        """Official PC table for `year` plus the site PC id of every row, or (None, None)."""
        pt = self.spec.get("pc_table")
        if not pt:
            return None, None
        df = _read(pt["path"].format(year=year))
        ids = df[pt.get("key", "pc_no")].map(self.pc_by_no)
        if ids.isna().any():
            raise ValueError(f"pc_table {year}: PC numbers not in the site's {self.spec['state']} PCs: {df[pt.get('key', 'pc_no')][ids.isna()].tolist()}")
        return df, ids.astype(int).to_numpy()

    def ac_pc_ids(self, ac_ids, year):
        """Site PC id of each AC: by the seat map (`pc_map`) when given, else India Hex's AC -> PC."""
        pm = self.spec.get("pc_map")
        if not pm:
            return self.ac_pc[ac_ids]
        m = _read(pm.format(year=year))
        pc_of = dict(zip(m["ac_no"].astype(int), m["pc_no"].astype(int)))
        no_of = {v: k for k, v in self.ac_by_no.items()}
        out = []
        for a in ac_ids:
            pc = pc_of.get(no_of[int(a)])
            if pc is None or pc not in self.pc_by_no:
                raise ValueError(f"pc_map {pm}: AC {no_of[int(a)]} has no PC of the site ({pc})")
            out.append(self.pc_by_no[pc])
        return np.array(out)

    def _groups(self, ac_ids, lvl, year=None):
        if lvl == "ac":
            return ac_ids
        if lvl == "pc":
            return self.ac_pc_ids(ac_ids, year)
        if lvl == "district":
            return self.ac_d[ac_ids]
        return np.full(len(ac_ids), self.state)

    def state_values(self, series, year):
        """values() of a state-only year: only the state's, combined from the official PC rows (pc_table) or else
        from every AC row; no row is matched to a site AC or PC (their numbers are another seat map's)."""
        df = _table(self.spec, year)
        pt = self.spec.get("pc_table")
        src = _read(pt["path"].format(year=year)) if pt else df   # Lok Sabha: PC rows, postal votes included
        g = np.full(len(src), self.state)
        out = {lvl: np.full(self.n[lvl], np.nan) for lvl in LEVELS}
        left = {}
        if series.type == "categorical":
            lead = self.spec["lead"]
            col = lead["column"].format(year=year)
            codes = {c["id"]: i for i, c in enumerate(series.categories)}
            cats = [c["id"] for c in series.categories if year in c["years"]]
            for t, what in [(df, "AC")] + ([(src, "PC")] if pt else []):
                bad = set(t[col].dropna()) - set(cats)
                if bad:
                    raise ValueError(f"{series.id} {year}: official {what} {col} has categories {bad} not in the series")
            w = src[self._weight_col(series, year, lead_weight=True)].to_numpy(float)
            shares = np.stack([_combine(src[lead["share"].format(cat=c, year=year)].to_numpy(float), w, g, self.n["state"], "wmean")[0]
                               for c in cats])
            have = ~np.all(np.isnan(shares), axis=0)
            best = np.nanargmax(np.where(np.isnan(shares), -1, shares), axis=0)
            out["state"][have] = np.array([codes[cats[b]] for b in best[have]], float)
            return out, left
        col = (series.official_col or series.cols[year]).format(year=year)
        if col not in src:
            raise ValueError(f"{series.id} {year}: column {col} not in the {'PC' if pt else 'AC'} table")
        how = "sum" if series.agg == "sum" else "wmean"
        w = src[self._weight_col(series, year)].to_numpy(float) if how == "wmean" else None
        out["state"], left["state"] = _combine(src[col].to_numpy(float), w, g, self.n["state"], how)
        return out, left

    def values(self, series, year):
        """({level: per-unit array}, {level: ACs left out per unit}) for one year; NaN for units
        without official values."""
        if state_only(self.spec, year):
            return self.state_values(series, year)
        df, ac_ids = self.rows(year)
        pdf, pc_ids = self.pc_rows(year)
        out, left = {}, {}
        if series.type == "categorical":
            lead = self.spec["lead"]
            col = lead["column"].format(year=year)
            codes = {c["id"]: i for i, c in enumerate(series.categories)}
            cats = [c["id"] for c in series.categories if year in c["years"]]
            bad = set(df[col].dropna()) - set(cats)   # no lead (a unit without votes) is no value
            if bad:
                raise ValueError(f"{series.id} {year}: official {col} has categories {bad} not in the series")
            w = df[self._weight_col(series, year, lead_weight=True)].to_numpy(float)
            if pdf is not None:
                bad = set(pdf[col].dropna()) - set(cats)
                if bad:
                    raise ValueError(f"{series.id} {year}: official PC {col} has categories {bad} not in the series")
                pw = pdf[self._weight_col(series, year, lead_weight=True)].to_numpy(float)
            for lvl in LEVELS:
                arr = np.full(self.n[lvl], np.nan)
                if lvl == "ac":
                    arr[ac_ids] = df[col].map(codes).to_numpy(float)
                elif lvl == "pc" and pdf is not None:
                    arr[pc_ids] = pdf[col].map(codes).to_numpy(float)
                else:
                    # the state of a Lok Sabha election combines its PCs (postal votes included)
                    src, ww, g = (pdf, pw, np.full(len(pc_ids), self.state)) if lvl == "state" and pdf is not None                         else (df, w, self._groups(ac_ids, lvl, year))
                    shares = np.stack([_combine(src[lead["share"].format(cat=c, year=year)].to_numpy(float), ww, g, self.n[lvl], "wmean")[0]
                                       for c in cats])
                    have = ~np.all(np.isnan(shares), axis=0)
                    best = np.nanargmax(np.where(np.isnan(shares), -1, shares), axis=0)
                    arr[have] = np.array([codes[cats[b]] for b in best[have]], float)
                out[lvl] = arr
            return out, left
        col = (series.official_col or series.cols[year]).format(year=year)
        if col not in df:
            raise ValueError(f"{series.id} {year}: column {col} not in {table_path(self.spec, year)}")
        v = df[col].to_numpy(float)
        how = "sum" if series.agg == "sum" else "wmean"
        w = df[self._weight_col(series, year)].to_numpy(float) if how == "wmean" else None
        if pdf is not None:
            if col not in pdf:
                raise ValueError(f"{series.id} {year}: column {col} not in the PC table")
            pv = pdf[col].to_numpy(float)
            pw = pdf[self._weight_col(series, year)].to_numpy(float) if how == "wmean" else None
        for lvl in LEVELS:
            if lvl == "ac":
                arr = np.full(self.n["ac"], np.nan)
                arr[ac_ids] = v
            elif lvl == "pc" and pdf is not None:
                arr = np.full(self.n["pc"], np.nan)
                arr[pc_ids] = pv
                left[lvl] = np.zeros(self.n["pc"], int)
            elif lvl == "state" and pdf is not None:
                arr, left[lvl] = _combine(pv, pw, np.full(len(pc_ids), self.state), self.n[lvl], how)
            else:
                arr, left[lvl] = _combine(v, w, self._groups(ac_ids, lvl, year), self.n[lvl], how)
            out[lvl] = arr
        return out, left

    def extras(self, year):
        """{name: per-AC array} of the table's `extra` columns (e.g. located / unlocated booths); empty in a
        state-only year (its ACs are not the site's)."""
        if state_only(self.spec, year):
            return {name: np.full(self.n["ac"], np.nan) for name in self.spec.get("extra") or {}}
        df, ac_ids = self.rows(year)
        out = {}
        for name, col in (self.spec.get("extra") or {}).items():
            arr = np.full(self.n["ac"], np.nan)
            arr[ac_ids] = df[col.format(year=year)].to_numpy(float)
            out[name] = arr
        return out

    def _weight_col(self, series, year, lead_weight=False):
        wmap = self.spec.get("weights") or {}
        name = self.spec["lead"].get("weight", "votes_{year}") if lead_weight else series.weight
        if not name:
            raise ValueError(f"{series.id}: needs a weight to combine official AC values")
        return wmap.get(name, name).format(year=year)

    def apply(self, series, agg):
        """Overwrite hexagon aggregates with official values wherever the table has them. Where it has
        none, the hexagon value stands in, or (fallback: false) the unit stays empty."""
        fallback = self.spec.get("fallback", True)
        n_fallback = {lvl: 0 for lvl in LEVELS}
        left_out = {lvl: [] for lvl in LEVELS if lvl != "ac"}
        extras = {}
        for j, y in enumerate(agg["y"]):
            off, left = self.values(series, y)
            for lvl in LEVELS:
                cur = agg[lvl][j]
                o = off[lvl]
                for i, x in enumerate(o):
                    if np.isfinite(x):
                        # whole numbers (votes, electors, booth counts) stay exact: 5 significant digits turned
                        # West Bengal 2021's 101,266 booths into 101,270; shares keep 5 digits
                        cur[i] = int(x) if float(x).is_integer() else _sig4(x)
                    elif cur[i] is not None:
                        if fallback:
                            n_fallback[lvl] += 1
                        else:
                            cur[i] = None
                if lvl in left_out:
                    k = left.get(lvl)
                    left_out[lvl].append([int(x) for x in k] if k is not None else [0] * self.n[lvl])
            for name, arr in self.extras(y).items():
                extras.setdefault(name, []).append([None if not np.isfinite(x) else int(x) if float(x).is_integer() else _sig4(x) for x in arr])
        fb = {k: v for k, v in n_fallback.items() if v}
        if fb:
            log(f"  {series.id}: hexagon fallback (no official rows) for {fb}")
        x = {lvl: per_year for lvl, per_year in left_out.items() if any(any(r) for r in per_year)}
        if x:
            agg["x"] = x          # ACs left out per unit and year ("excl. k ACs")
        if extras:
            agg["e"] = extras     # AC-level extra columns
        return agg
