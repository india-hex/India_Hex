"""Provenance: the master-data registry and its export (schema "provenance v1", BUILD_SPEC section 4).

Registry (curated tables in the master store, D:/india_hex_master/registry/, the only writable folder on D:):
  sources.csv    every file in the master store: path, bytes, sha256, dataset_id, ingested_at
  datasets.csv   Dataset rows  (dataset_id, title, origin, status, licence, access, last_updated, notes,
                 environments, source_files)
  variables.csv  Variable rows (variable_id, label, unit, theme, dataset_id, method, status, audit_verdict,
                 source_files, environments, years, resolutions, first_built, last_built, build_version, kpi,
                 derived_from)
  changes.csv    Change rows   (date, what, why, affects, version, environment, dataset_id, variable_id)
List fields (environments, source_files, years, resolutions, affects) are JSON in the CSV cells.

Export: <work folder>/PROVENANCE.json + PROVENANCE.csv (one row per variable), outside every repo. It joins the
registry with the India config (site/config.json) and each POC build config (poc_build/<env>/config.json) that
exists; run it again after a build and the build is picked up. Metadata only: no hexagon values, and nothing from
secrets/ (no passphrase, key, salt or decryption material) is ever read.

Variable ids: India Hex series keep their site ids (population, ka_ae_bjp_share) and official results are
r_<election key> (the family of unit-only series r_<key>_*). A POC environment's rows are "<env>:<id>", where <id>
is the id its build uses (ae_<measure>, ge_<measure>, <measure>), so ids never collide across environments.
Borrowed India Hex layers are "<env>:<India id>" rows with environments ["india", <env>] and derived_from = the
India id.

Status: India Hex series finalised; a POC variable is pending until its environment's build holds it, then
Ready -> finalised, Use with care -> provisional, Do not use yet -> under_review (audit_verdict keeps the verdict;
borrowed layers carry "India Hex" -> finalised). Identifier columns are not registered.

Commands (python -I; nothing here writes outside D:/india_hex_master/registry and the two export files):
  python -I pipeline/provenance.py                     export PROVENANCE.json + .csv (default)
  python -I pipeline/provenance.py checksums BATCH     write BATCH's checksum list once, after copying it in
  python -I pipeline/provenance.py register-team BATCH --env kapoc [--zip Z ...] [--assign GLOB=DATASET ...]
        [--default-verdict V]
        register a team-format delivery already copied to BATCH = D:/india_hex_master/sources/<env>/<date>/ with
        its checksum list <date>.sha256.csv beside it (folders "<State> Political Data", "<State> Economic Data",
        each with a Data Guide xlsx, optional Variables Audit xlsx, "1 Hexagon data", "2 Hexagon data by AC",
        optional "3 Other geographies")
  python -I pipeline/provenance.py register-india [--publish-git DIR] [--borrow-env kapoc]
        register India Hex's series (via catalog.discover, read only: a stale bcexport cache stops it) and
        official results, and the layers a POC environment borrows (india_hex_<env>.yaml `borrow:` and
        `results.states`; BORROW when that file is absent)
"""
import argparse
import csv
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # maps/ (this repo)
WORK = ROOT.parent                                      # the export goes here, outside every repo
MASTER = Path(os.environ.get("INDIA_HEX_MASTER", "D:/india_hex_master"))
REGISTRY = MASTER / "registry"
INDIA_CONFIG = ROOT / "site" / "config.json"
POC_BUILD = ROOT / "poc_build"                          # poc_build/<env>/config.json (plaintext POC builds)
OUT_JSON, OUT_CSV = WORK / "PROVENANCE.json", WORK / "PROVENANCE.csv"

SCHEMA = "provenance v1"
ENVIRONMENTS = [{"id": "india", "label": "India", "access": "public"},
                {"id": "kapoc", "label": "Karnataka POC", "access": "team"}]
STATUSES = ("finalised", "provisional", "pending", "under_review")
VERDICT_STATUS = {"Ready": "finalised", "Use with care": "provisional", "Do not use yet": "under_review",
                  "India Hex": "finalised"}
CAUTION = {"": 0, "India Hex": 1, "Ready": 1, "Use with care": 2, "Do not use yet": 3}   # most cautious wins
METHODS = {"direct": 0, "estimated": 1, "copied from a larger area": 2}                    # most cautious wins

SOURCE_FIELDS = ["path", "bytes", "sha256", "dataset_id", "ingested_at"]
DATASET_FIELDS = ["dataset_id", "title", "origin", "status", "licence", "access", "last_updated", "notes",
                  "environments", "source_files"]
VARIABLE_FIELDS = ["variable_id", "label", "unit", "theme", "dataset_id", "method", "status", "audit_verdict",
                   "source_files", "environments", "years", "resolutions", "first_built", "last_built",
                   "build_version", "kpi", "derived_from"]
CHANGE_FIELDS = ["date", "what", "why", "affects", "version", "environment", "dataset_id", "variable_id"]
LIST_FIELDS = {"environments", "source_files", "years", "resolutions", "affects"}
FORBIDDEN_KEYS = re.compile(r"passphrase|password|salt|secret|private_key|k_gcm|k_ctr|k_mac", re.I)

# Layers a POC environment borrows from India Hex (BUILD_SPEC section 3). The environment's own settings file,
# india_hex_<env>.yaml (`borrow:` and `results.states`, as pipeline/poc.py reads them), is the source when it
# exists; this list is the fallback. `into`: the POC series whose years the borrowed years join (one row).
BORROW = {"kapoc": {
    "layers": [
        {"id": "landcover_forest_share", "years": list(range(2017, 2024)), "into": "landcover_forest_share"},
        {"id": "landcover_water_wetland_share", "years": list(range(2017, 2024)), "into": "landcover_water_wetland_share"},
        {"id": "landcover_open_natural_share", "years": list(range(2017, 2024)), "into": "landcover_open_natural_share"},
        {"id": "forest_cover_share_canopy10", "years": list(range(2012, 2025)), "into": "forest_cover_share"},
        {"id": "forest_lost_share"}, {"id": "tree_canopy_avg_pct"}, {"id": "permanent_water_share"},
        {"id": "is_industrial"}, {"id": "avg_height_total_m"}],
    "results_states": ["KA"],
}}


def borrow_spec(env):
    """{"layers": [{id, years?, into?, as?}], "results_states": [state codes]} for a POC environment."""
    p = ROOT / f"india_hex_{env}.yaml"
    if p.exists():
        import yaml
        y = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
        return {"layers": y.get("borrow") or [], "results_states": (y.get("results") or {}).get("states") or [],
                "from": p.name}
    return {**BORROW.get(env, {"layers": [], "results_states": []}), "from": "BORROW (pipeline/provenance.py)"}

# India Hex's own source datasets: origin and licence as recorded in the source store's README
# (D:/economy_index_data/processed/h8/README.txt, sections per dataset and SHARING).
INDIA_DATASETS = {
    "population": ("Population (GHSL GHS-POP R2023A)",
                   "European Commission JRC, GHSL GHS-POP R2023A (native 100 m grid), shared between hexagons by area",
                   "CC BY 4.0, (c) European Union, GHSL",
                   "Model estimates on the 2011 Census; 2025 and 2030 are projections"),
    "ntl": ("Night lights (NASA Black Marble)", "NASA Black Marble yearly night-light radiance", "NASA Black Marble: free to use", ""),
    "built": ("Built environment (GHSL R2023A)", "European Commission JRC, GHSL R2023A GHS-BUILT-S and GHS-BUILT-V (3 arc-seconds)",
              "CC BY 4.0, (c) European Union, GHSL", "Height is about 2.5 m wherever GHSL detects no vertical structure"),
    "landcover": ("Land cover classes (Impact Observatory/Esri 10 m)", "Impact Observatory and Esri, 10 m Annual Land Use Land Cover, 2017-2024",
                  "CC BY 4.0", ""),
    "forest": ("Forest (Hansen/UMD Global Forest Change v1.13)", "University of Maryland, Global Forest Change v1.13 (30 m)", "CC BY 4.0", ""),
    "industrial": ("Industrial land use (OpenStreetMap)", "OpenStreetMap industrial landuse, as mapped on 3 Oct 2026", "ODbL 1.0, (c) OpenStreetMap contributors", ""),
    "poi": ("Points of interest (OpenStreetMap)", "OpenStreetMap India extract from Geofabrik, data as of 2026-10-03", "ODbL 1.0, (c) OpenStreetMap contributors",
            "Counts reflect mapping effort as well as activity"),
    "property": ("Property listings (property portals)", "Listings from property portals, aggregated per hexagon",
                 "Portal terms restrict reuse of listing content (internal use)", ""),
    "property_quarterly": ("Locality price panel (Housing.com)", "Housing.com locality averages of asking prices and rents, 2021-2026",
                           "Portal terms restrict reuse of listing content (internal use)", ""),
}


# ------------------------------------------------------------------------------------------------
# Small helpers
# ------------------------------------------------------------------------------------------------

def log(msg):
    print(msg, flush=True)


def posix(p):
    return str(p).replace("\\", "/")


def sha256(path, _cache={}):
    key = posix(path)
    if key not in _cache:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(8 << 20), b""):
                h.update(chunk)
        _cache[key] = h.hexdigest()
    return _cache[key]


def version_time(v):
    """'20261206022854' -> '2026-12-06T02:28:54' (None when the version is not a timestamp)."""
    m = re.fullmatch(r"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})", str(v or ""))
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}" if m else None


def today():
    return datetime.now().strftime("%Y-%m-%d")


def read_table(name):
    path = REGISTRY / name
    if not path.exists():
        return []
    with open(path, encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        for k in LIST_FIELDS & set(r):
            r[k] = json.loads(r[k]) if r[k] else []
    return rows


def write_table(name, fields, rows):
    REGISTRY.mkdir(parents=True, exist_ok=True)
    tmp = REGISTRY / (name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="raise")
        w.writeheader()
        for r in rows:
            w.writerow({k: _cell(k, r.get(k)) for k in fields})
    tmp.replace(REGISTRY / name)


def _cell(k, v):
    if k in LIST_FIELDS:
        return json.dumps(v or [], ensure_ascii=False)
    if isinstance(v, bool):
        return "true" if v else "false"
    return "" if v is None else v


def upsert(rows, new, key):
    """Replace rows with the same key (keeping their position), append the others."""
    at = {r[key]: i for i, r in enumerate(rows)}
    for n in new:
        if n[key] in at:
            rows[at[n[key]]] = n
        else:
            at[n[key]] = len(rows)
            rows.append(n)
    return rows


def add_change(changes, row):
    """Add a change row. A re-run of the same change (same what, environment, dataset_id, variable_id and version)
    keeps the date it was first logged; one with the same date and what is replaced."""
    k = lambda r: (r["what"], r.get("environment", ""), r.get("dataset_id", ""), r.get("variable_id", ""))
    new = {f: row.get(f, [] if f in LIST_FIELDS else "") for f in CHANGE_FIELDS}
    for i, r in enumerate(changes):
        if k(r) == k(new) and str(r.get("version", "")) == str(new["version"]):
            changes[i] = dict(new, date=r["date"])
            return
    for i, r in enumerate(changes):
        if k(r) == k(new) and r["date"] == new["date"]:
            changes[i] = new
            return
    changes.append(new)


def most_cautious(values, order):
    vals = [v for v in values if v]
    return max(vals, key=lambda v: order.get(v, -1)) if vals else ""


def env_ids():
    return [e["id"] for e in ENVIRONMENTS]


# ------------------------------------------------------------------------------------------------
# register-team: a team-format delivery in the master store
# ------------------------------------------------------------------------------------------------

UNIT_RE = re.compile(r"^(.*?) \(([^()]*)\)$")                  # "ge2024_bjp_votes (votes)"
ELECTION_RE = re.compile(r"^(ae|ge)((?:19|20)\d{2})_(.+)$")     # ae2023_<measure>
YEAR_RE = re.compile(r"^(.*?)_((?:19|20)\d{2})$")               # <measure>_<year> (as catalog._group_years)
RES_RE = re.compile(r"_h([678])\.parquet$", re.I)


def split_unit(col):
    m = UNIT_RE.match(col)
    return (m[1], m[2]) if m else (col, "")


def series_of(clean, political):
    """(series id, year or None) for a team column (BUILD_SPEC section 3)."""
    m = ELECTION_RE.match(clean) if political else None
    if m:
        return f"{m[1]}_{m[3]}", int(m[2])
    m = YEAR_RE.match(clean)
    if m and not re.search(r"_(?:19|20)\d{2}$", m[1]):
        return m[1], int(m[2])
    return clean, None


def method_of(text):
    t = (text or "").strip().lower()
    if t.startswith("identifier"):
        return "identifier"
    if t.startswith("direct"):
        return "direct"
    if t.startswith("estimated"):
        return "estimated"
    if t.startswith("not a hexagon value") or "copied" in t:
        return "copied from a larger area"
    return ""


def sheet_rows(path, want):
    """Rows (dicts by header) of the first sheet whose name matches `want` (regex) and that has a 'Variable Name'
    header row. Read only; only the named columns are kept by the callers."""
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        for ws in wb.worksheets:
            if not re.fullmatch(want, ws.title):
                continue
            it = ws.iter_rows(values_only=True)
            for hdr in it:
                if hdr and str(hdr[0] or "").strip() == "Variable Name":
                    names = [str(h).strip() if h is not None else "" for h in hdr]
                    out = []
                    for r in it:
                        if r and r[0] not in (None, ""):
                            out.append({names[i]: r[i] for i in range(min(len(names), len(r))) if names[i]})
                    return out
        return []
    finally:
        wb.close()


def sources_sheet(path):
    """[(source, publisher, licence)] from a Data Guide's Sources sheet."""
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        if "Sources" not in wb.sheetnames:
            return []
        it = wb["Sources"].iter_rows(values_only=True)
        for hdr in it:
            if hdr and str(hdr[0] or "").strip() == "Source":
                names = [str(h).strip() if h is not None else "" for h in hdr]
                return [(r[0], r[names.index("Publisher")] if "Publisher" in names else "",
                         r[names.index("Licence")] if "Licence" in names else "")
                        for r in it if r and r[0]]
        return []
    finally:
        wb.close()


def readme_legal(path):
    """The legal and licence lines of a Data Guide's 'Read me' sheet."""
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        if "Read me" not in wb.sheetnames:
            return ""
        return " ".join(str(r[1]).strip() for r in wb["Read me"].iter_rows(values_only=True)
                        if r and len(r) > 1 and r[1] and re.match(r"(legal|licen[cs]e)", str(r[0] or ""), re.I))
    finally:
        wb.close()


def zip_index(zips):
    """{relative path inside the delivery: (zip name, entry date)} and [(name, sha256, bytes)] per ZIP."""
    idx, info = {}, []
    for z in zips:
        z = Path(z)
        log(f"  sha256 of {z.name} ({z.stat().st_size:,} bytes)")
        info.append((z.name, sha256(z), z.stat().st_size))
        with zipfile.ZipFile(z) as zf:
            for e in zf.infolist():
                if e.is_dir():
                    continue
                rel = e.filename.split("/", 1)[1] if "/" in e.filename else e.filename   # drop the top folder
                idx[rel] = (z.name, "%04d-%02d-%02d" % e.date_time[:3])
    return idx, info


def classify(rel, env, assigns):
    for pat, ds in assigns:
        if fnmatch.fnmatch(rel, pat):
            return ds
    parts = rel.split("/")
    if len(parts) > 2 and parts[1].lower().startswith("3 other geographies"):
        return f"{env}_other_geographies"
    if parts[0].lower().endswith(" political data"):
        return f"{env}_political"
    if parts[0].lower().endswith(" economic data"):
        return f"{env}_economic"
    return f"{env}_unassigned"


def checksums(batch):
    """Write <batch>.sha256.csv (path, bytes, sha256) beside a new batch folder; an existing list is never replaced."""
    batch = Path(batch)
    if MASTER.resolve() not in batch.resolve().parents:
        sys.exit(f"{batch} is not inside the master store {MASTER}")
    out = batch.parent / f"{batch.name}.sha256.csv"
    if out.exists():
        sys.exit(f"{out} exists; a batch's checksum list is written once")
    rows = [{"path": posix(p.relative_to(batch)), "bytes": p.stat().st_size, "sha256": sha256(p)}
            for p in sorted(batch.rglob("*")) if p.is_file()]
    with open(out, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["path", "bytes", "sha256"])
        w.writeheader()
        w.writerows(rows)
    log(f"wrote {out} ({len(rows)} files)")


def register_team(batch, env, zips, assigns, verify=True, default_verdict=""):
    batch = Path(batch)
    if MASTER.resolve() not in batch.resolve().parents:
        sys.exit(f"{batch} is not inside the master store {MASTER}")
    if env not in env_ids():
        sys.exit(f"environment {env} is not in ENVIRONMENTS (pipeline/provenance.py); add it there first")
    label = next(e["label"] for e in ENVIRONMENTS if e["id"] == env)
    date = batch.name if re.fullmatch(r"\d{4}-\d{2}-\d{2}", batch.name) else today()
    manifest = batch.parent / f"{batch.name}.sha256.csv"
    if not manifest.exists():
        sys.exit(f"no checksum list {manifest}")
    with open(manifest, encoding="utf-8", newline="") as f:
        listed = {r["path"].replace("\\", "/"): r for r in csv.DictReader(f)}
    on_disk = {posix(p.relative_to(batch)): p for p in sorted(batch.rglob("*")) if p.is_file()}
    missing, extra, bad = sorted(set(listed) - set(on_disk)), sorted(set(on_disk) - set(listed)), []
    log(f"register-team {batch} ({len(on_disk)} files, env {env})")
    for rel, p in on_disk.items():
        if rel in listed:
            if int(listed[rel]["bytes"]) != p.stat().st_size or (verify and sha256(p) != listed[rel]["sha256"]):
                bad.append(rel)
    if missing or extra or bad:
        sys.exit(f"checksum list and folder disagree: missing {missing}, not listed {extra}, changed {bad}")
    zidx, zinfo = zip_index(zips) if zips else ({}, [])

    # sources.csv: every file of the batch and its checksum list
    assigns = [tuple(a.split("=", 1)) for a in assigns]
    src_rows, files_of = [], {}
    for rel, p in on_disk.items():
        ds = classify(rel, env, assigns)
        if ds.endswith("_unassigned"):
            log(f"  WARNING {rel}: no dataset (use --assign GLOB=DATASET)")
        row = {"path": posix(p), "bytes": p.stat().st_size, "sha256": listed[rel]["sha256"], "dataset_id": ds,
               "ingested_at": date}
        src_rows.append(row)
        files_of.setdefault(ds, []).append((rel, row))
    src_rows.append({"path": posix(manifest), "bytes": manifest.stat().st_size, "sha256": sha256(manifest),
                     "dataset_id": "master_store", "ingested_at": date})
    sources = upsert(read_table("sources.csv"), src_rows, "path")
    write_table("sources.csv", SOURCE_FIELDS, sources)

    # variables from each data folder's guide, audit and parquet schemas
    variables = read_table("variables.csv")
    datasets = read_table("datasets.csv")
    new_vars, ds_meta = [], {}
    folders = [f for f in sorted({rel.split("/")[0] for rel in on_disk if "/" in rel})
               if f.lower().endswith((" political data", " economic data"))]
    # identifier columns: any guide of the delivery that calls a column an identifier decides for every folder
    # (the political files carry main_ac_* columns that only the economic guide describes)
    ident = {"h3_index", "h3_resolution"}
    for f in folders:
        for g in (batch / f).glob("*Data Guide*.xlsx"):
            ident |= {str(r["Variable Name"]).strip() for r in sheet_rows(g, r"Variables")
                      if method_of(r.get("Hexagon value is")) == "identifier"}
    for folder in folders:
        kind = "political" if folder.lower().endswith(" political data") else "economic"
        ds_id = f"{env}_{kind}"
        rows, meta = team_variables(batch / folder, env, kind, ds_id, listed, batch, zidx, ident)
        for v in rows:
            v["audit_verdict"] = v["audit_verdict"] or default_verdict
        ds_meta[ds_id] = meta
        new_vars += rows
    # keep what register-india merged into a team row (a borrowed layer with the same id)
    old = {v["variable_id"]: v for v in variables}
    for v in new_vars:
        o = old.get(v["variable_id"])
        if o and o.get("derived_from"):
            v["derived_from"] = o["derived_from"]
            v["environments"] = sorted(set(v["environments"]) | set(o["environments"]), key=_env_order)
            v["years"] = sorted(set(v["years"]) | set(o["years"]), key=str)
            v["source_files"] = _merge_files(v["source_files"], o["source_files"])
    ids = {v["variable_id"] for v in new_vars}
    gone = [v["variable_id"] for v in variables
            if v["variable_id"].startswith(f"{env}:") and v["dataset_id"] in ds_meta and v["variable_id"] not in ids]
    variables = [v for v in variables if v["variable_id"] not in gone]
    variables = upsert(variables, new_vars, "variable_id")
    write_table("variables.csv", VARIABLE_FIELDS, variables)
    if gone:
        log(f"  {len(gone)} variables no longer in the delivery were removed: {gone[:10]}")

    # datasets.csv: machine fields refreshed, curated fields only set when the row is new
    have = {d["dataset_id"]: d for d in datasets}
    state = next((f.split(" ")[0] for f in {rel.split("/")[0] for rel in on_disk} if " " in f), env)
    for ds, files in sorted(files_of.items()):
        zips_used = sorted({zidx[rel][0] for rel, _ in files if rel in zidx})
        dates = [zidx[rel][1] for rel, _ in files if rel in zidx] or \
                [datetime.fromtimestamp(Path(r["path"]).stat().st_mtime).strftime("%Y-%m-%d") for _, r in files]
        origin = f"Analysis team delivery of {date}" + (": " + "; ".join(
            f"{n} (sha256 {h}, {b:,} bytes)" for n, h, b in zinfo if n in zips_used) if zips_used else "")
        machine = {"last_updated": max(dates),
                   "source_files": [{"path": r["path"], "sha256": r["sha256"]} for _, r in files]}
        template = {f"{env}_political": f"{state} political data on hexagons (team)",
                    f"{env}_economic": f"{state} economic data on hexagons (team)",
                    f"{env}_other_geographies": f"{state} economic data for other geographies (team)"}
        if ds in template:
            machine["environments"] = [env]
        if ds in have:
            have[ds].update(machine)
            have[ds]["origin"] = have[ds].get("origin") or origin
            if ds in ds_meta:                   # licences and audit counts follow the delivery's guide
                have[ds].update({k: ds_meta[ds][k] for k in ("licence", "notes") if ds_meta[ds].get(k)})
            continue
        meta = ds_meta.get(ds, {})
        row = {"dataset_id": ds, "title": template.get(ds, ds), "origin": origin, "status": "pending",
               "licence": meta.get("licence", ""), "access": "team", "notes": meta.get("notes", ""),
               "environments": [], **machine}
        datasets.append(row)
        have[ds] = row
    if "master_store" not in have:
        datasets.append({"dataset_id": "master_store", "title": "Master store checksum lists",
                         "origin": "India Hex ingest (sha256 of every file copied into the master store)",
                         "status": "finalised", "licence": "", "access": "team", "last_updated": date,
                         "notes": "One <date>.sha256.csv per delivery; the registry folder itself is not listed",
                         "environments": [], "source_files": []})
    write_table("datasets.csv", DATASET_FIELDS, datasets)

    changes = read_table("changes.csv")
    for ds, files in sorted(files_of.items()):
        why = f"Source data for the {label} environment" if have[ds].get("environments") else \
              f"Received with the {label} delivery; not an input of any environment"
        add_change(changes, {"date": date, "what": f"Ingested {len(files)} files of {have[ds]['title']} into the master store",
                             "why": why, "affects": [ds], "version": date, "environment": env, "dataset_id": ds})
    if zinfo:
        notin = sorted(set(zidx) - set(on_disk))
        add_change(changes, {"date": date, "what": f"Delivery received as {len(zinfo)} ZIP files ({len(zidx)} files); "
                             f"{len(notin)} of them were not copied to the master store",
                             "why": "Origin of the delivery", "affects": sorted(files_of), "version": date,
                             "environment": env})
        if notin:
            log(f"  {len(notin)} ZIP entries not in the store: {notin}")
    write_table("changes.csv", CHANGE_FIELDS, changes)
    log(f"  sources {len(sources)}, datasets {len(datasets)}, variables {len(variables)}, changes {len(changes)}")


def _env_order(e):
    ids = env_ids()
    return ids.index(e) if e in ids else len(ids)


def _merge_files(a, b):
    seen, out = set(), []
    for f in (a or []) + (b or []):
        if f["path"] not in seen:
            seen.add(f["path"])
            out.append(f)
    return out


def team_variables(folder, env, kind, ds_id, listed, batch, zidx, ident):
    """Variable rows (one per series) of one data folder, from its Data Guide, Variables Audit and parquet schemas;
    `ident`: identifier column names (never registered)."""
    import pyarrow.parquet as pq
    political = kind == "political"
    rel = lambda p: posix(p.relative_to(batch))

    def newest(pattern):
        found = sorted(folder.glob(pattern), key=lambda p: (zidx.get(rel(p), ("", ""))[1], p.stat().st_mtime))
        return found[-1] if found else None

    guide, audit = newest("*Data Guide*.xlsx"), newest("*Variables Audit*.xlsx")
    if not guide:
        sys.exit(f"{folder}: no Data Guide xlsx (required)")
    others = [p.name for p in folder.glob("*Data Guide*.xlsx") if p != guide]
    log(f"  {folder.name}: guide {guide.name}" + (f" (newest of {others + [guide.name]})" if others else "")
        + f", audit {audit.name if audit else 'none'}")
    # columns per data file (schemas only)
    files = {}
    for p in sorted(folder.rglob("*.parquet")):
        top = p.relative_to(folder).parts[0].lower()
        m = RES_RE.search(p.name)
        if not m or not (top.startswith("1 hexagon data") or top.startswith("2 hexagon data by ac")):
            continue
        files[p] = (int(m[1]), "by_ac" if top.startswith("2") else "hex", set(pq.read_schema(p).names))
    present = {}
    for p, (res, _, cols) in files.items():
        for c in cols:
            present.setdefault(c, set()).add(p)
    g_rows = {str(r["Variable Name"]).strip(): r for r in sheet_rows(guide, r"Variables")}
    long_def = {}
    if political:
        for r in sheet_rows(guide, r"Variables long format"):
            long_def[split_unit(str(r["Variable Name"]).strip())[0]] = r.get("Variable Definition") or ""
    a_rows = {}
    if audit:
        for r in sheet_rows(audit, r"Variables( \(main files\))?"):
            a_rows[str(r["Variable Name"]).strip()] = r
    # every column of the data files, described by the guide
    series, warn = {}, []
    for col in sorted(present):
        g = g_rows.get(col) or {}
        method = method_of(g.get("Hexagon value is"))
        if method == "identifier" or col in ident:
            continue
        if not g:
            warn.append(f"{col}: not in the guide")
        a = a_rows.get(col) or {}
        if audit and not a:
            warn.append(f"{col}: not in the audit")
        clean, unit = split_unit(col)
        sid, year = series_of(clean, political)
        s = series.setdefault(sid, {"cols": [], "years": set(), "labels": set(), "units": set(), "themes": set(),
                                    "methods": set(), "verdicts": set(), "files": set(), "defs": []})
        s["cols"].append(col)
        s["units"].add(g.get("Unit") or unit or "")
        s["themes"].add(str(a.get("Theme") or "").strip())
        s["methods"].add(method)
        s["verdicts"].add(str(a.get("Verdict") or "").strip())
        s["files"] |= present[col]
        s["defs"].append((year, str(g.get("Variable Definition") or "").strip()))
        if year is not None:
            s["years"].add(year)
        else:
            y = str(g.get("Years in the data") or "").strip()
            if y and not y.lower().startswith("not stated"):
                s["labels"].add(y)
    for c in sorted(set(g_rows) - set(present)):
        if c not in ident and method_of((g_rows[c] or {}).get("Hexagon value is")) != "identifier":
            warn.append(f"{c}: in the guide, not in the data files")
    rows = []
    for sid, s in series.items():
        for k in ("units", "themes", "methods", "verdicts"):
            if len(s[k] - {""}) > 1:
                warn.append(f"{sid}: mixed {k} {sorted(s[k])}")
        measure = sid.split("_", 1)[1] if political and re.match(r"^(ae|ge)_", sid) else sid
        label = long_def.get(measure) or _series_label(s["defs"])
        res = sorted({files[p][0] for p in s["files"]})
        order = sorted(s["files"], key=lambda p: (files[p][1] != "by_ac", files[p][0]))   # by-AC files are primary
        rows.append({
            "variable_id": f"{env}:{sid}", "label": label,
            "unit": " / ".join(sorted(s["units"] - {""})), "theme": " / ".join(sorted(s["themes"] - {""})),
            "dataset_id": ds_id, "method": most_cautious(s["methods"], METHODS), "status": "pending",
            "audit_verdict": most_cautious(s["verdicts"], CAUTION),
            "source_files": [{"path": posix(p), "sha256": listed[rel(p)]["sha256"]} for p in order],
            "environments": [env], "years": sorted(s["years"]) or sorted(s["labels"]),
            "resolutions": [f"H{r}" for r in res], "first_built": "", "last_built": "", "build_version": "",
            "kpi": "", "derived_from": ""})
    for w in warn:
        log(f"    note: {w}")
    # dataset metadata from the guide (licences per source) and the audit (verdict counts)
    lic = [f"{s}: {l}" for s, _, l in sources_sheet(guide) if l]
    cnt = {}
    for r in a_rows.values():
        v = str(r.get("Verdict") or "").strip()
        cnt[v] = cnt.get(v, 0) + 1
    notes = (f"{len(series)} series from {sum(len(s['cols']) for s in series.values())} columns; guide {guide.name}"
             + (f"; audit {audit.name}: " + ", ".join(f"{n} {v}" for v, n in sorted(cnt.items())) if audit else "; no audit")
             + (f". {readme_legal(guide)}" if readme_legal(guide) else ""))
    return rows, {"licence": "; ".join(lic), "notes": notes, "warnings": warn}


def _series_label(defs):
    """The guide's definition of the series' latest column; for a year series the year is written <year>."""
    defs = sorted(defs, key=lambda d: (d[0] is None, d[0] or 0))
    year, text = defs[-1]
    if year is not None and len(defs) > 1:
        text = re.sub(rf"\b{year}\b", "<year>", text)
    return text


# ------------------------------------------------------------------------------------------------
# register-india: India Hex's series, official results and the borrowed layers
# ------------------------------------------------------------------------------------------------

def _discover_read_only():
    """catalog.discover over india_hex.yaml without rebuilding the bcexport cache (a stale cache stops here)."""
    sys.path.insert(0, str(ROOT))
    from pipeline import bcexport, catalog
    from pipeline.config import load_config
    orig = bcexport.log

    def guard(msg, *a, **k):
        if "converting" in msg or "folding" in msg:
            raise RuntimeError(f"bcexport cache is stale ({msg}); run the India build first")
        return orig(msg, *a, **k)
    bcexport.log = guard
    cfg = load_config()
    series = catalog.discover(cfg)
    els = {d.id: d.els for d in bcexport.datasets(cfg)}
    for el in bcexport.folded(cfg):
        for dsid in (el.fold.get("into"), el.fold.get("booths_into")):
            if dsid:
                els.setdefault(dsid, []).append(el)
    return cfg, series, els, bcexport


def _publish_history(git_dir):
    """{id: first config version holding it} over the published app config (gh-pages). Ids in the oldest
    commit map to None: the history before it was reset, so their first build is not recorded."""
    if not git_dir:
        return {}
    git = ["git", f"--git-dir={git_dir}"]
    try:
        commits = subprocess.run(git + ["log", "--reverse", "--format=%H", "origin/gh-pages", "--", "config.json"],
                                 capture_output=True, text=True, check=True).stdout.split()
        root = subprocess.run(git + ["rev-list", "--max-parents=0", "origin/gh-pages"],
                              capture_output=True, text=True, check=True).stdout.split()
    except (OSError, subprocess.CalledProcessError) as e:
        log(f"  publish history not read ({e}); first_built left empty")
        return {}
    first = {}
    for c in commits:
        cfg = json.loads(subprocess.run(git + ["show", f"{c}:config.json"], capture_output=True, check=True).stdout)
        ids = {v["id"] for v in cfg.get("variables", [])} | \
              {"r_" + e["key"] for e in (cfg.get("results") or {}).get("elections", [])}
        for i in ids:
            if i not in first:
                first[i] = None if c in root else version_time(cfg.get("version"))
        del cfg
    return first


def _india_files(s, cfg, els, root_cache):
    """Source files of one India series: [(path, recorded sha or None)], never a path inside this repo."""
    out = []

    def el_files(e, counts=False):
        if counts:
            fs = list(e.count_files().values())
        else:
            fs = list(e.hex_files.values()) + [e.results / "units.parquet", e.results / "candidates.parquet",
                                               e.seatmap_csv]
        return [(f, e.sha.get(posix(f.relative_to(e.dir))) if e.dir in f.parents else None) for f in fs]

    root = Path(s.root) if s.root else None
    if root and root_cache in root.parents or (root and root == root_cache):
        name = root.name
        if name.startswith("fold_"):            # a wide-layout dataset plus a folded election
            ds = cfg["variables"]["datasets"][name[5:]]
            for r in s.res_years:
                out.append((cfg.hex_file(ds["file"], r, ds.get("root")), None))
            ut = (ds.get("units_table") or {}).get("path")
            if ut:
                out += [(Path(ut.format(year=y)), None) for y in s.years if Path(ut.format(year=y)).exists()]
            for e in els.get(name[5:], []):
                if e.fold:
                    out += el_files(e, counts=name.endswith("_booths"))
        else:                                    # a bcexport dataset or one of its companions (its own years)
            base = re.sub(r"_(bloc|booths)$", "", name)
            for e in els.get(base, []):
                if e.year in s.years:
                    out += el_files(e, counts=name.endswith("_booths"))
    else:
        for r in s.res_years:
            out.append((cfg.hex_file(s.file, r, s.root), None))
        ut = (s.units_table or {}).get("path")
        if ut:
            out += [(Path(ut.format(year=y)), None) for y in s.years if Path(ut.format(year=y)).exists()]
    seen, res = set(), []
    for p, h in out:
        k = posix(p)
        if k not in seen and Path(p).exists():
            seen.add(k)
            res.append((Path(p), h))
    return res


def _hashed(files):
    return [{"path": posix(p), "sha256": h or sha256(p)} for p, h in files]


def india_unit(v):
    if v.get("unit"):
        return v["unit"]
    if v.get("type") == "categorical":
        return "category"
    return "share 0 to 1" if v.get("format") == "pct" else ""


def india_method(dsid, sid):
    """POC method words for India Hex series, from India Hex's own descriptions: election hexagons are modelled
    (config notes), booth counts are counted where the pin lies, economy layers are computed from the pixels or
    points inside each hexagon (source README); the locality price panel fits none of them."""
    if dsid.endswith("_booths"):
        return "direct"
    if dsid in INDIA_DATASETS:
        return "" if dsid == "property_quarterly" else "direct"
    return "estimated"


def register_india(publish_git, borrow_env):
    cfg, series, els, bcexport = _discover_read_only()
    root_cache = ROOT / ".cache" / "bcexport"
    conf = json.loads(INDIA_CONFIG.read_text(encoding="utf-8"))
    key_figures = set(conf.get("featured") or [])   # "key figures": shown first in pickers and in every unit
    version = conf.get("version")
    built = version_time(version) or ""
    first = _publish_history(publish_git)
    by_id = {s.id: s for s in series}
    variables, datasets = read_table("variables.csv"), read_table("datasets.csv")
    rows, ds_files, warn = [], {}, []
    log(f"register-india: config version {version}, {len(conf['variables'])} variables, "
        f"{len(conf.get('results', {}).get('elections', []))} results elections")
    for v in conf["variables"]:
        s = by_id.get(v["id"])
        dsid = f"india_{s.dataset}" if s else ""
        files = _hashed(_india_files(s, cfg, els, root_cache)) if s else []
        if not s:
            warn.append(f"{v['id']}: not found by catalog.discover (dataset unknown)")
        ds_files.setdefault(dsid, []).extend(files)
        rows.append({"variable_id": v["id"], "label": v.get("label", ""), "unit": india_unit(v),
                     "theme": v.get("group", ""), "dataset_id": dsid,
                     "method": india_method(s.dataset, v["id"]) if s else "", "status": "finalised",
                     "audit_verdict": "", "source_files": files, "environments": ["india"],
                     "years": v.get("years") or [], "resolutions": [f"H{r}" for r in sorted(v.get("res_years") or {})],
                     "first_built": first.get(v["id"]) or "", "last_built": built, "build_version": version,
                     "kpi": v["id"] in key_figures, "derived_from": ""})
    # official AC/PC results: one row per joined election
    store = Path(cfg["results"]["root"])
    sources = {e["key"]: e for e in json.loads((store / "elections.json").read_text(encoding="utf-8"))}
    house = {"VS": "Assembly", "LS": "Lok Sabha"}
    for e in conf.get("results", {}).get("elections", []):
        k, sm = e["key"], e["seat_map"]
        files = [store / k / "units.parquet", store / k / "candidates.parquet",
                 store / "seatmaps" / f"{sm}_ihex_keys.csv", store / "seatmaps" / f"{sm}_ac_pc.csv"]
        files = _hashed([(p, None) for p in files if p.exists()])
        ds_files.setdefault("india_results_store", []).extend(files)
        rows.append({"variable_id": f"r_{k}", "label": f"{e['state_name']} {e['label']}: official results (winner, margin, vote shares)",
                     "unit": "", "theme": f"Official results: {e['state_name']} {house.get(e['house'], e['house'])}",
                     "dataset_id": "india_results_store", "method": "direct", "status": "finalised", "audit_verdict": "",
                     "source_files": files, "environments": ["india"], "years": [e["year"]],
                     "resolutions": [lv.upper() for lv in ("ac", "pc") if lv in (e.get("files") or {})],
                     "first_built": first.get(f"r_{k}") or "", "last_built": built, "build_version": version,
                     "kpi": "", "derived_from": ""})
    india_ids = {r["variable_id"] for r in rows}
    variables = [v for v in variables if v["variable_id"] in india_ids or ":" in v["variable_id"]
                 or "india" not in v["environments"]]
    variables = upsert(variables, rows, "variable_id")

    # India datasets
    have = {d["dataset_id"]: d for d in datasets}
    for dsid, files in sorted(ds_files.items()):
        if not dsid:
            continue
        files = _merge_files(files, [])
        mt = max((Path(f["path"]).stat().st_mtime for f in files), default=None)
        machine = {"source_files": files, "environments": ["india"],
                   "last_updated": datetime.fromtimestamp(mt).strftime("%Y-%m-%d") if mt else ""}
        if dsid == "india_results_store":
            vj = store / "VERSION.json"
            if vj.exists():
                ver = json.loads(vj.read_text(encoding="utf-8"))
                machine["last_updated"] = str(ver.get("built", ""))[:10] or machine["last_updated"]
        key = dsid[len("india_"):]
        if key in INDIA_DATASETS:
            title, origin, licence, notes = INDIA_DATASETS[key]
            origin += f"; processed by India Hex into {posix(cfg.processed)}/h{{6,7,8}}"
        elif dsid == "india_results_store":
            title = "Official AC/PC election results (results store)"
            vj = store / "VERSION.json"
            ver = json.loads(vj.read_text(encoding="utf-8")) if vj.exists() else {}
            origin = (f"Booth-catchment project results store ({posix(store)}), content_sha256 "
                      f"{ver.get('content_sha256', '')[:12]}; each election's source is in its elections.json entry "
                      "(ECI statistical reports and result data)")
            licence, notes = "", "Joined to India Hex units through the store's seat-map key tables"
        else:
            yml = (cfg["variables"].get("datasets") or {}).get(key)
            mine = [s for s in series if s.dataset == key]
            group = mine[0].group if mine else key
            years = sorted({y for s in mine for y in s.years})
            folded = sorted({e.key for e in els.get(key, []) if e.fold})
            if yml:                              # wide layout, configured in india_hex.yaml
                where = f"{posix(yml.get('root', ''))}" + (f" (elections {', '.join(map(str, years))})" if years else "")
                if folded:
                    where += f"; {', '.join(folded)} folded in from the booth-catchment delivery layout"
            else:                                # booth-catchment delivery layout (bcexport)
                ks = sorted({e.key for e in els.get(re.sub(r"_(bloc|booths)$", "", key), []) if e.year in years})
                where = "D:/booth_catchment" + (f" (elections {', '.join(ks)})" if ks else "")
            title = f"{group}: " + ("booth counts" if key.endswith("_booths") else
                                    "leading alliance" if key.endswith("_bloc") else "hexagon election layers")
            origin = (f"Booth-catchment project outputs, {where}"
                      + ("; booths counted where their polling-station pin lies" if key.endswith("_booths") else
                         "; hexagons modelled from booth results over booth catchments (100 m population grid); "
                         "unit values from the official results"))
            licence, notes = "", ""
        old = have.get(dsid) or {}
        row = {"dataset_id": dsid, "title": title, "origin": origin, "status": old.get("status") or "finalised",
               "licence": old.get("licence") or licence, "access": "public", "notes": old.get("notes") or notes,
               **machine}
        datasets = upsert(datasets, [row], "dataset_id")
        have[dsid] = row

    # borrowed layers (a POC environment's copies of India Hex series)
    if borrow_env:
        spec = borrow_spec(borrow_env)
        log(f"  borrowed layers of {borrow_env} from {spec['from']}")
        brow = []
        by_india = {r["variable_id"]: r for r in rows}

        def borrowed(r, vid, years):
            return dict(r, variable_id=f"{borrow_env}:{vid}", status="pending", audit_verdict="India Hex",
                        environments=["india", borrow_env], derived_from=r["variable_id"], first_built="",
                        last_built="", build_version="", kpi="", years=years)
        for b in spec["layers"]:
            r = by_india.get(b["id"])
            if not r:
                warn.append(f"borrow {b['id']}: not an India Hex series")
                continue
            years = [y for y in (b.get("years") or r["years"]) if not r["years"] or y in r["years"]]
            brow.append(borrowed(r, b.get("into") or b.get("as") or b["id"], years))
        codes = {c.upper() for c in spec["results_states"]}
        for e in conf.get("results", {}).get("elections", []):
            if e["key"][:2].upper() in codes and f"r_{e['key']}" in by_india:
                r = by_india[f"r_{e['key']}"]
                brow.append(borrowed(r, r["variable_id"], r["years"]))
        # borrowed rows of this environment that the spec no longer lists go
        keep = {b["variable_id"] for b in brow}
        stale = [v["variable_id"] for v in variables if v["variable_id"].startswith(f"{borrow_env}:")
                 and v.get("derived_from") and v["dataset_id"].startswith("india_") and v["variable_id"] not in keep]
        variables = [v for v in variables if v["variable_id"] not in stale]
        if stale:
            log(f"  dropped borrowed rows no longer listed: {stale}")
        old = {v["variable_id"]: v for v in variables}
        for b in brow:
            o = old.get(b["variable_id"])
            if o and o["dataset_id"] != b["dataset_id"]:
                # the POC has its own column of this series (e.g. land cover 2024): one row, both sources
                o.update(derived_from=b["derived_from"],
                         environments=sorted(set(o["environments"]) | set(b["environments"]), key=_env_order),
                         years=sorted(set(o["years"]) | set(b["years"]), key=str),
                         source_files=_merge_files(o["source_files"], b["source_files"]))
                log(f"  {b['variable_id']}: borrowed India years merged into the team's own series")
            else:
                variables = upsert(variables, [b], "variable_id")
    write_table("variables.csv", VARIABLE_FIELDS, variables)
    write_table("datasets.csv", DATASET_FIELDS, datasets)
    changes = read_table("changes.csv")
    add_change(changes, {"date": today(), "what": f"Registered India Hex's {len(conf['variables'])} series and "
                         f"{len(conf.get('results', {}).get('elections', []))} official results elections from the site config",
                         "why": "Provenance of the India environment", "affects": ["india"], "version": version,
                         "environment": "india"})
    if borrow_env:
        add_change(changes, {"date": today(), "what": f"Registered the India Hex layers the {borrow_env} environment borrows",
                             "why": "BUILD_SPEC section 3: official AC/PC results and economy layers the POC lacks",
                             "affects": [borrow_env], "version": version, "environment": borrow_env})
    write_table("changes.csv", CHANGE_FIELDS, changes)
    for w in warn:
        log(f"  note: {w}")
    log(f"  variables {len(variables)}, datasets {len(datasets)}, changes {len(changes)}")


# ------------------------------------------------------------------------------------------------
# export
# ------------------------------------------------------------------------------------------------

def _poc_config(env):
    p = POC_BUILD / env / "config.json"
    if not p.exists():
        return None
    c = json.loads(p.read_text(encoding="utf-8"))
    when = version_time(c.get("version")) or datetime.fromtimestamp(p.stat().st_mtime).strftime("%Y-%m-%dT%H:%M:%S")
    return {"version": str(c.get("version") or ""), "when": when,
            "vars": {v["id"]: v for v in c.get("variables", [])},
            "results": {e["key"] for e in (c.get("results") or {}).get("elections", [])},
            "featured": set(c.get("featured") or [])}


def _norm(sid):
    """A series id with period tokens dropped, to match a build that groups columns differently."""
    s = re.sub(r"^(ae|ge)(?:19|20)\d{2}_", r"\1_", sid)
    s = re.sub(r"(?<=_)(?:19|20)\d{2}(?:_\d{2}|q[1-4])?(?=_|$)", "", s)
    return re.sub(r"_+", "_", s).strip("_")


def export():
    variables, datasets, changes = read_table("variables.csv"), read_table("datasets.csv"), read_table("changes.csv")
    if not variables:
        sys.exit(f"no registry at {REGISTRY}; run register-team / register-india first")
    conf = json.loads(INDIA_CONFIG.read_text(encoding="utf-8"))
    key_figures = set(conf.get("featured") or [])
    site_version, built = conf.get("version"), version_time(conf.get("version")) or ""
    prev = {}
    if OUT_JSON.exists():
        try:
            prev = {v["variable_id"]: v for v in json.loads(OUT_JSON.read_text(encoding="utf-8")).get("variables", [])}
        except ValueError:
            pass
    india = {v["id"]: v for v in conf["variables"]}
    results = {"r_" + e["key"]: e for e in (conf.get("results") or {}).get("elections", [])}
    out, notes = [], []

    # India rows: refreshed from the live config; rows no longer on the site are left out
    for v in variables:
        if ":" in v["variable_id"]:
            continue
        vid = v["variable_id"]
        if vid in india:
            c = india[vid]
            v.update(label=c.get("label", v["label"]), unit=india_unit(c) or v["unit"], theme=c.get("group", v["theme"]),
                     years=c.get("years") or [], resolutions=[f"H{r}" for r in sorted(c.get("res_years") or {})],
                     kpi=vid in key_figures)
        elif vid not in results:
            notes.append(f"{vid}: in the registry, not on the India site; left out")
            continue
        v.update(status="finalised", last_built=built, build_version=site_version)
        out.append(v)
    for vid, c in india.items():
        if not any(o["variable_id"] == vid for o in out):
            notes.append(f"{vid}: on the India site, not in the registry (run register-india)")
            out.append({"variable_id": vid, "label": c.get("label", ""), "unit": india_unit(c), "theme": c.get("group", ""),
                        "dataset_id": "", "method": "", "status": "finalised", "audit_verdict": "", "source_files": [],
                        "environments": ["india"], "years": c.get("years") or [],
                        "resolutions": [f"H{r}" for r in sorted(c.get("res_years") or {})],
                        "first_built": built, "last_built": built, "build_version": site_version,
                        "kpi": vid in key_figures, "derived_from": ""})

    # POC environments: pending until their build holds the variable
    for env in [e for e in env_ids() if e != "india"]:
        rows = [v for v in variables if v["variable_id"].startswith(f"{env}:")]
        poc = _poc_config(env)
        if poc is None:
            for v in rows:
                v.update(status="pending", first_built="", last_built="", build_version="")
            out += rows
            notes.append(f"{env}: no build at poc_build/{env}/config.json; {len(rows)} variables pending")
            continue
        matched, used = {}, set()
        for v in rows:                                      # exact ids
            sid = v["variable_id"].split(":", 1)[1]
            if sid in poc["vars"] or (sid.startswith("r_") and sid[2:] in poc["results"]):
                matched.setdefault(sid, []).append(v)
                used.add(v["variable_id"])
        norm = {}
        for v in rows:                                      # a build that groups period columns into one series
            if v["variable_id"] not in used and not v.get("derived_from"):
                norm.setdefault(_norm(v["variable_id"].split(":", 1)[1]), []).append(v)
        for pid in poc["vars"]:
            if pid not in matched and _norm(pid) in norm:
                matched[pid] = norm.pop(_norm(pid))
                used |= {v["variable_id"] for v in matched[pid]}
        for pid, vs in matched.items():
            c = poc["vars"].get(pid, {})
            v = dict(vs[0]) if len(vs) == 1 else _merged(vs, f"{env}:{pid}")
            verdict = v["audit_verdict"]
            if c.get("audit") and c["audit"] != verdict and not (len(vs) > 1):
                notes.append(f"{env}:{pid}: build audit '{c['audit']}' differs from the registry '{verdict}'")
            first = (prev.get(v["variable_id"]) or {}).get("first_built") or poc["when"]
            v.update(status=VERDICT_STATUS.get(verdict, "under_review"), first_built=first, last_built=poc["when"],
                     build_version=poc["version"])
            if c:
                v.update(label=c.get("label") or v["label"], years=c.get("years") or v["years"],
                         resolutions=[f"H{r}" for r in sorted(c.get("res_years") or {})] or v["resolutions"])
                v["kpi"] = pid in poc["featured"]
                if c.get("method") and not v.get("method"):
                    v["method"] = c["method"]
            out.append(v)
        for v in rows:
            if v["variable_id"] not in used:
                v.update(status="pending", first_built="", last_built="", build_version="")
                out.append(v)
        extra = [pid for pid in poc["vars"] if pid not in matched]
        for pid in extra:
            c = poc["vars"][pid]
            out.append({"variable_id": f"{env}:{pid}", "label": c.get("label", ""), "unit": c.get("unit", ""),
                        "theme": c.get("group", ""), "dataset_id": "", "method": c.get("method", ""),
                        "status": VERDICT_STATUS.get(c.get("audit", ""), "under_review"), "audit_verdict": c.get("audit", ""),
                        "source_files": [], "environments": [env], "years": c.get("years") or [],
                        "resolutions": [f"H{r}" for r in sorted(c.get("res_years") or {})],
                        "first_built": (prev.get(f"{env}:{pid}") or {}).get("first_built") or poc["when"],
                        "last_built": poc["when"], "build_version": poc["version"],
                        "kpi": pid in poc["featured"], "derived_from": ""})
        notes.append(f"{env}: build {poc['version']}: {len(used)} registry rows built, "
                     f"{len(rows) - len(used)} pending, {len(extra)} build variables not in the registry"
                     + (f" ({extra[:8]})" if extra else ""))

    # datasets: team datasets take their status from their variables
    by_ds = {}
    for v in out:
        if not v.get("derived_from") or v["dataset_id"].split("_")[0] != "india":
            by_ds.setdefault(v["dataset_id"], []).append(v["status"])
    for d in datasets:
        st = by_ds.get(d["dataset_id"])
        if d.get("access") == "team" and st:
            s = set(st)
            d["status"] = "pending" if s == {"pending"} else next(iter(s)) if len(s) == 1 else "provisional"
    for v in out:
        assert v["status"] in STATUSES, v
    payload = {"schema": SCHEMA, "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
               "site_version": site_version, "environments": ENVIRONMENTS,
               "variables": [{k: _json_val(k, v.get(k)) for k in VARIABLE_FIELDS} for v in out],
               "datasets": [{k: _json_val(k, d.get(k)) for k in DATASET_FIELDS} for d in datasets],
               "changes": [{k: _json_val(k, c.get(k)) for k in CHANGE_FIELDS} for c in changes]}
    _guard(payload)
    tmp = OUT_JSON.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(OUT_JSON)
    tmp = OUT_CSV.with_suffix(".csv.tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=VARIABLE_FIELDS)
        w.writeheader()
        for v in payload["variables"]:
            w.writerow({k: _cell(k, v[k]) if k in LIST_FIELDS or isinstance(v[k], bool) else ("" if v[k] is None else v[k])
                        for k in VARIABLE_FIELDS})
    tmp.replace(OUT_CSV)
    for n in notes:
        log(f"  {n}")
    st = {}
    for v in payload["variables"]:
        st[v["status"]] = st.get(v["status"], 0) + 1
    log(f"wrote {OUT_JSON.name} and {OUT_CSV.name}: {len(payload['variables'])} variables {st}, "
        f"{len(payload['datasets'])} datasets, {len(payload['changes'])} changes")


def _merged(vs, vid):
    """One export row for several registry rows the build joined into one series."""
    v = dict(vs[0], variable_id=vid)
    v["audit_verdict"] = most_cautious([x["audit_verdict"] for x in vs], CAUTION)
    v["method"] = most_cautious([x["method"] for x in vs], METHODS)
    v["source_files"] = _merge_files([f for x in vs for f in x["source_files"]], [])
    v["years"] = sorted({y for x in vs for y in x["years"]}, key=str)
    return v


def _json_val(k, v):
    if k == "kpi":
        return v if isinstance(v, bool) else (True if v == "true" else False if v == "false" else None)
    if k == "years":    # a guide's "2011" is the year 2011; other period labels ("October 2026") stay text
        return [int(y) if isinstance(y, str) and re.fullmatch(r"(?:19|20)\d{2}", y) else y for y in v or []]
    if k in LIST_FIELDS:
        return v or []
    return "" if v is None else v


def _guard(payload):
    """No key material, no personal paths: refuse to write if any field name or value looks like either."""
    home = posix(Path.home()).lower()
    text = json.dumps(payload, ensure_ascii=False)
    for section in ("variables", "datasets", "changes"):
        for row in payload[section]:
            for k in row:
                if FORBIDDEN_KEYS.search(k):
                    raise SystemExit(f"refusing to export field {k}")
    if home in text.lower().replace("\\\\", "/").replace("\\", "/") or "secrets/" in text.lower():
        raise SystemExit("refusing to export: a path inside the user profile or secrets/ is in the payload")


# ------------------------------------------------------------------------------------------------

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("export", help="write PROVENANCE.json and PROVENANCE.csv (default)")
    t = sub.add_parser("register-team", help="register a team-format delivery in the master store")
    t.add_argument("batch")
    t.add_argument("--env", required=True)
    t.add_argument("--zip", action="append", default=[], help="original delivery ZIP (sha256 and size become the origin)")
    t.add_argument("--assign", action="append", default=[], help="GLOB=DATASET for files outside the team template")
    t.add_argument("--no-verify", action="store_true", help="trust the checksum list (skip re-hashing the files)")
    t.add_argument("--default-verdict", default="", choices=["", *VERDICT_STATUS],
                   help="verdict for variables the delivery's audit does not grade (e.g. 'India Hex' for India Hex's own exports)")
    k = sub.add_parser("checksums", help="write <batch>.sha256.csv for a batch folder just copied into the master store")
    k.add_argument("batch")
    i = sub.add_parser("register-india", help="register India Hex's series, results and borrowed layers")
    i.add_argument("--publish-git", help="the app's publish repository (first_built from its gh-pages history)")
    i.add_argument("--borrow-env", default="kapoc", help="POC environment whose borrowed layers to register ('' for none)")
    a = ap.parse_args(argv)
    if a.cmd == "register-team":
        register_team(a.batch, a.env, a.zip, a.assign, verify=not a.no_verify, default_verdict=a.default_verdict)
    elif a.cmd == "checksums":
        checksums(a.batch)
    elif a.cmd == "register-india":
        register_india(a.publish_git, a.borrow_env)
    else:
        export()


if __name__ == "__main__":
    main()
