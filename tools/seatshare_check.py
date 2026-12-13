"""Booth results against the official results, seat by seat (assembly constituency, AC).

python tools/seatshare_check.py [--csv out.csv] [--strict [--live <live site/config.json> --changed <changed_files.json>]]
                                [election keys ...]

For every booth election: per AC, the booths' summed votes and party shares against the official AC series
(units/v/<prefix>votes and <prefix><party>_share). Each AC whose booths differ from the official shares by
TOL percentage points or more for some party is put in one class:
  party columns    the booths carry 80-120% of the official votes, yet a party's share is far off; or, at any coverage,
                   a party with 15% or more officially keeps under a quarter of it in the booths, or the booths hold
                   the official shares (within 5 points) under other parties' names. Votes filed under
                   the wrong party, the wrong poll (e.g. a by-election) or "others". A data error.
  duplicate booths the booths carry more than 120% of the official votes. A data error.
  partial coverage the booths carry 25-80% of the official votes; a gap of this size can come from which booths have
                   a location. Not an error by itself (the legend's "votes on the map" note shows the coverage).
Seats under 25% coverage are skipped. An election whose AC numbers are not the site's (config booths entry
`keyed: false`, Assam's 2023 seats) is compared with the official AC table the build caches for it instead.

Found 13 Dec 2026: boothcard_check's per-AC margin correlation only fails when such errors are large or many
(Odisha 2019); this check names each seat. It is fast, so every election is checked on every run. With --strict
(the round, owner 13 Dec 2026) it exits 1 when an election that is new or changed has a data error; a data error in
an election already live and unchanged is reported only. Live and unchanged: --live names the live website's
config.json (the real folder's) and the election's booth pins are in it, and --changed (the compare's
changed_files.json) lists no file under its data/booths/<key>/. Without --live and --changed, tools/focus.py decides
(INDIAHEX_FOCUS names the election, or is "all": changed). Without --strict it always exits 0. Elections withheld in india_hex.yaml (bcexport.exclude, booths.exclude) are not
listed by pipeline.booths.elections, so they are not checked.
"""
import csv
import json
import sys
from pathlib import Path

import duckdb

import focus  # noqa: E402  which elections this run checks fully (tools/focus.py)

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from pipeline.bcexport import CACHE  # noqa: E402
from pipeline.booths import elections  # noqa: E402
from pipeline.config import SITE, load_config  # noqa: E402

TOL, MINCOV, LOCOV, HICOV = 12.0, 0.25, 0.8, 1.2
ERRORS = ("party columns", "duplicate booths")
args = sys.argv[1:]


def opt(name):
    if name not in args:
        return None
    v = args.pop(args.index(name) + 1)
    args.remove(name)
    return Path(v)


OUT, LIVE, CHANGED = opt("--csv"), opt("--live"), opt("--changed")
STRICT = "--strict" in args
ONLY = {a for a in args if not a.startswith("--")}


def live_unchanged():
    """Election keys whose booth pins are live and whose booth files this run leaves unchanged (None: unknown)."""
    if not (LIVE and CHANGED and LIVE.exists() and CHANGED.exists()):
        return None
    live = {e["id"] for e in (json.loads(LIVE.read_text(encoding="utf-8")).get("booths") or {}).get("elections") or []}
    touched = set()   # data/booths/<key>/ac_NNN.json, or a file named after the key beside them (<key>.pmtiles)
    for ps in json.loads(CHANGED.read_text(encoding="utf-8")).values():
        for p in ps:
            if "data/booths/" in p:
                touched.add(p.split("data/booths/", 1)[1].split("/")[0].split(".")[0])
    return live - touched

CC = json.loads((SITE / "config.json").read_text(encoding="utf-8"))
UNITS = json.loads((SITE / "data" / "units.json").read_text(encoding="utf-8"))


def series(sid, year):
    p = SITE / "data/units/v" / sid / "ac.json"
    if not p.exists():
        return None
    f = json.loads(p.read_text(encoding="utf-8"))
    return f["v"][f["y"].index(year)] if year in f["y"] else None


def pq_path(src, el):
    for p in (Path(src) / "booths" / f"{el}_booths.parquet", Path(src) / f"{el}_booths.parquet"):
        if p.exists():
            return p
    return None


rows, errors = [], {}
for el, src, _meta, _ in elections(load_config()):
    if ONLY and el not in ONLY:
        continue
    e = next((x for x in CC["booths"]["elections"] if x["id"] == el), None)
    p = pq_path(src, el)
    if not e or not p:
        continue
    t = duckdb.sql(f"SELECT * EXCLUDE (geometry) FROM '{p}'").df()
    pre, yr = e["prefix"], e["year"]
    num = lambda c: c not in ("votes", "oth", "nota") and not c.endswith("_pm") and not c.startswith("bloc") \
        and t[c].dtype.kind in "if"
    if e.get("keyed") is False:
        # its AC numbers are another seat map's (Assam's 2023 seats), so the site has no AC series for that year:
        # compare with the official AC table the build wrote for it (pipeline/bcexport.py Dataset.ac_table)
        ot = CACHE / pre.rstrip("_") / "units" / f"{pre.rstrip('_')}_ac_{yr}.parquet"
        if not ot.exists():
            print(f"{el}: AC numbers not the site's and no official AC table {ot.name}; skipped")
            continue
        o = duckdb.sql(f"SELECT * FROM '{ot}'").df().set_index("ac_no")
        names = t.groupby("ac_no")["ac_name"].first().to_dict() if "ac_name" in t.columns else {}
        no = {int(a): (int(a), names.get(a)) for a in o.index}
        offv = {int(a): v for a, v in o[f"votes_{yr}"].items()}
        parties = [c for c in t.columns if num(c) and f"{c}_share_{yr}" in o.columns]
        offs = {c: {int(a): (None if v != v else v) for a, v in o[f"{c}_share_{yr}"].items()} for c in parties}
    else:
        st = next(u["id"] for u in UNITS["state"] if u["key"] == e["state"])
        no = {u["no"]: (u["id"], u.get("name")) for u in UNITS["ac"] if u["st"] == st}
        offv = series(f"{pre}votes", yr)
        if not offv:
            print(f"{el}: no official votes series {pre}votes for {yr}; skipped")
            continue
        parties = [c for c in t.columns if num(c) and series(f"{pre}{c}_share", yr) is not None]
        offs = {c: series(f"{pre}{c}_share", yr) for c in parties}
    g = t.groupby("ac_no")[["votes"] + parties].sum()
    n_err = n_part = 0
    for a, r in g.iterrows():
        a = int(a)
        if a not in no or r["votes"] <= 0 or not offv[no[a][0]]:
            continue
        uid, name = no[a]
        cov = r["votes"] / offv[uid]
        if cov < MINCOV:
            continue
        booth = {c: 100 * r[c] / r["votes"] for c in parties}
        off = {c: 100 * offs[c][uid] for c in parties if offs[c][uid] is not None}
        diff = {c: booth[c] - off[c] for c in off}
        # duplicate booths are an error whatever the shares (up_ae2017 Kunda: 3.06 x the official votes, largest
        # gap 11 points: the winner was in "others", which is not compared)
        if not diff or (max(abs(d) for d in diff.values()) < TOL and cov <= HICOV):
            continue
        # a party with >= 15% officially that keeps under a quarter of it in the booths is missing from them, whatever
        # the coverage (gj_ae2017 Mehmedabad: BJP 0.0% in 236 booths, 50% officially)
        missing = any(off[c] >= 15 and booth[c] < 0.25 * off[c] for c in off)
        # the same shares, filed under other parties (od_ge2019 Korei: booths BJP 46.0, INC 36.1, BJD 15.7; officially
        # BJD 46.0, BJP 36.4, INC 15.5)
        permuted = max(abs(a - b) for a, b in zip(sorted(booth[c] for c in off), sorted(off.values()))) < 5
        cls = ("duplicate booths" if cov > HICOV else "party columns" if cov >= LOCOV or missing or permuted
               else "partial coverage")
        n_err += cls in ERRORS
        n_part += cls not in ERRORS
        big = sorted((c for c in diff if abs(diff[c]) >= 5), key=lambda c: -abs(diff[c])) \
            or sorted(diff, key=lambda c: -abs(diff[c]))[:2]
        rows.append({"election": el, "ac_no": a, "ac_name": name, "class": cls, "coverage": round(cov, 2),
                     "booth_votes": int(r["votes"]), "official_votes": int(offv[uid]),
                     "booth_shares": "; ".join(f"{c} {booth[c]:.1f}" for c in big),
                     "official_shares": "; ".join(f"{c} {off[c]:.1f}" for c in big),
                     "largest_gap_pp": round(diff[big[0]], 1)})
    if n_err:
        errors[el] = n_err
    print(f"{el}: {len(g)} seats; data errors {n_err}, partial-coverage gaps {n_part}")

for r in rows:
    if r["class"] in ERRORS:
        print(f"  {r['class'].upper()} {r['election']} AC {r['ac_no']} {r['ac_name']}: coverage {r['coverage']}; "
              f"booths {r['booth_shares']} / official {r['official_shares']}")
if OUT:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]) if rows else ["election"])
        w.writeheader()
        w.writerows(rows)
    print(f"wrote {OUT} ({len(rows)} seats)")
kept = live_unchanged()
stop = {el: n for el, n in errors.items()   # new or changed in this run
        if (el not in kept if kept is not None else (focus.ALL or el in focus.KEYS))}
if not errors:
    print("\nNO DATA ERRORS")
else:
    print(f"\nDATA ERRORS in {len(errors)} elections: {errors}")
    print(f"  new or changed (stop the run with --strict): {stop or 'none'}")
    print(f"  live and unchanged (reported only): {({k: v for k, v in errors.items() if k not in stop}) or 'none'}")
sys.exit(1 if STRICT and stop else 0)
