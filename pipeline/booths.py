"""Booth pins and catchments: copy the booth-catchment project's per-election files into site/data/booths/.

india_hex.yaml `booths.sources` lists folders holding, per election `<st>_<tag>` (e.g. ka_ge2019):
  <st>_<tag>_booth_layers.json   field dictionary, lead categories, counts, bbox (read here, not published)
  <st>_<tag>_booths.pmtiles      layer `booths`: one point per booth with coordinates (z10 only)
  <st>_<tag>_catchments.pmtiles  layer `catchments`: polling-location areas, uid = 2*loc + pop (z10 only)
  <st>_<tag>_details/ac_NNN.json per-AC booth and location rows, loaded when a booth is clicked
  <st>_<tag>_catchments.parquet  read for each location's populated / empty area (added to the details)

Published as data/booths/<st>_<tag>/{booths.pmtiles, catchments.pmtiles, ac_NNN.json}. With
`booths.split: true` (elections site) also split/<st>_<tag>/ac_NNN.{cells,split}.bin.gz and index.json:
each 100 m cell's electors and their split between polling locations (served as-is, gzip). Files are copied
(never linked: the drives differ and git would store links) when their sources' signature changes, and
anything else under data/booths/ is removed. config.json "booths" describes each election for the browser.

Catchment outlines (owner, 12 Dec 2026: no longer published): `booths.catchments: false` turns them off for every
election, and an election whose booth_layers.json says `catchments_published: false` (bcexport schema 2.x) has none.
Such an election publishes pins and AC details only: no catchments.pmtiles, no areas, no split files, and config.json
marks it `catchments: false` (the browser then shows pins only, as in the team environments).

A source with `layout: bcexport` is one election folder of the booth-catchment delivery layout (LAYOUT.md
sections 4-7): booths/<key>_*.pmtiles|parquet|_booth_layers.json, details/ac_NNN.json, split/. Such sources are
added by pipeline/bcexport.py once an election's manifest says its booth layers are present.
"""
import json
import os
import shutil
import stat
from pathlib import Path

import duckdb

from .config import data_dir, own_shards
from .util import file_sig, log, obj_sig
HOUSE = {"AE": "Assembly", "GE": "Lok Sabha"}
# share columns of the detail rows, in display order: label and colour (election palette, D4)
PARTIES = {
    "bjp": ("BJP", "#E69F00"), "inc": ("INC", "#0072B2"), "jds": ("JD(S)", "#009E73"),
    "oth": ("Others incl. NOTA", "#999999"),
    "nda": ("NDA", "#E69F00"), "mgb": ("Mahagathbandhan", "#0072B2"), "jsp": ("Jan Suraaj", "#CC79A7"),
    "others": ("Others", "#999999"), "nota": ("NOTA", "#5f5f5f"),
}


def source_list(cfg):
    """booths.sources as [{path, shard, layout?}]: a plain path, or {path, shard: <data repository>}; plus the
    booth-catchment elections whose booth layers have landed (layout bcexport)."""
    from . import bcexport
    out = [s if isinstance(s, dict) else {"path": s} for s in (cfg.get("booths") or {}).get("sources") or []]
    return out + bcexport.booth_sources(cfg)


_BCEXPORT = {}   # election id -> its election folder (layout bcexport)


def details_dir(el, src):
    """Per-AC detail files: <src>/<el>_details (legacy) or <election>/details (bcexport)."""
    return _BCEXPORT[el] / "details" if el in _BCEXPORT else src / f"{el}_details"


def split_dir(el, src):
    return _BCEXPORT[el] / "split" if el in _BCEXPORT else src / "split" / el


def elections(cfg):
    """[(id, source folder, booth_layers.json content, shard)] for every election under booths.sources.
    For a bcexport election the source folder is <election>/booths (same file names as the legacy layout).
    booths.exclude (owner, 13 Dec 2026): elections whose booth pins and cards are withheld while their booth data is
    wrong in some seats; their hexagons stay (the producer greys those seats). See tools/seatshare_check.py. A bcexport
    election in it never reaches here (bcexport.booths_complete closes its gate, which withholds its counts too)."""
    out, excl = [], set((cfg.get("booths") or {}).get("exclude") or [])
    for src in source_list(cfg):
        if src.get("layout") == "bcexport":
            d = Path(src["path"])
            _BCEXPORT[src["key"]] = d
            meta = d / "booths" / f"{src['key']}_booth_layers.json"
            out.append((src["key"], d / "booths", json.loads(meta.read_text(encoding="utf-8")), src.get("shard")))
            continue
        for meta in sorted(Path(src["path"]).glob("*_booth_layers.json")):
            el = meta.name[: -len("_booth_layers.json")]
            if el in excl:
                continue
            out.append((el, Path(src["path"]), json.loads(meta.read_text(encoding="utf-8")), src.get("shard")))
    return out


def has_catchments(cfg, meta):
    """Publish this election's catchment outlines? Not when india_hex.yaml `booths.catchments` is false, nor when its
    booth layers are pins only (`catchments_published: false`)."""
    return (cfg.get("booths") or {}).get("catchments", True) is not False and meta.get("catchments_published", True) is not False


def _source_sig(el, src, catch=True):
    files = [src / f"{el}_booths.pmtiles"] + ([src / f"{el}_catchments.pmtiles", src / f"{el}_catchments.parquet"] if catch else []) \
        + [src / f"{el}_booth_layers.json"]
    det = details_dir(el, src)
    return obj_sig([file_sig(f) for f in files], sorted((p.name, file_sig(p)) for p in det.glob("ac_*.json")))


def _areas(src, el):
    """{ac_no: [[loc, populated ha, empty ha], ...]} from the catchments parquet."""
    rows = duckdb.sql(f"""
        SELECT ac_no, loc_id, round(sum(CASE WHEN pop = 1 THEN area_ha ELSE 0 END), 1) AS a1,
               round(sum(CASE WHEN pop = 0 THEN area_ha ELSE 0 END), 1) AS a0
        FROM '{src / f"{el}_catchments.parquet"}' GROUP BY ac_no, loc_id ORDER BY ac_no, loc_id""").fetchall()
    out = {}
    for ac, loc, a1, a0 in rows:
        out.setdefault(int(ac), []).append([int(loc), float(a1), float(a0)])
    return out


def sync(cfg, st):
    """Copy changed elections into data/booths/<id>/ and remove anything stale. Returns the expected files."""
    st.setdefault("booths", {})
    expected = set()   # "<shard>|<election>/<file>"
    split = bool((cfg.get("booths") or {}).get("split"))
    st.setdefault("booth_split", {})
    for el, src, meta, shard in elections(cfg):
        d = data_dir(shard) / "booths" / el
        tag = f"{shard or ''}|"
        catch = has_catchments(cfg, meta)
        if split and catch:   # the actual (fractional) catchments: copied as they are, by signature
            sd = split_dir(el, src)
            sfiles = sorted(sd.glob("ac_*.bin.gz")) + ([sd / "index.json"] if (sd / "index.json").exists() else [])
            snames = [f"split/{f.name}" for f in sfiles]
            expected |= {f"{tag}{el}/{n}" for n in snames}
            ssig = obj_sig(sorted((f.name, file_sig(f)) for f in sfiles))
            if st["booth_split"].get(el) != ssig or not all((d / n).exists() for n in snames):
                log(f"booths: {el}: copying {len(sfiles) - 1} split files")
                (d / "split").mkdir(parents=True, exist_ok=True)
                for f, n in zip(sfiles, snames):
                    shutil.copyfile(f, d / n)
                st["booth_split"][el] = ssig
        sig = _source_sig(el, src, catch) if catch else obj_sig(_source_sig(el, src, catch), "pins only, no areas")
        tiles = ["booths.pmtiles"] + (["catchments.pmtiles"] if catch else [])
        names = tiles + [p.name for p in sorted(details_dir(el, src).glob("ac_*.json"))]
        expected |= {f"{tag}{el}/{n}" for n in names}
        if st["booths"].get(el) == sig and all((d / n).exists() for n in names):
            continue
        log(f"booths: {el}: copying {'tiles' if catch else 'pins (no catchments)'} and {len(names) - len(tiles)} AC detail files")
        d.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src / f"{el}_booths.pmtiles", d / "booths.pmtiles")
        if catch:
            shutil.copyfile(src / f"{el}_catchments.pmtiles", d / "catchments.pmtiles")
        areas = _areas(src, el) if catch else {}
        for p in sorted(details_dir(el, src).glob("ac_*.json")):
            j = json.loads(p.read_text(encoding="utf-8"))
            if catch:   # each location's populated and empty area (catchment card: share of empty land)
                j["area_fields"] = ["loc", "populated_ha", "empty_ha"]
                j["areas"] = areas.get(int(j["ac_no"]), [])
            (d / p.name).write_text(json.dumps(j, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        st["booths"][el] = sig
    removed = 0
    roots = [(None, data_dir())] + [(p.name, p / "data") for p in own_shards()]
    for shard, droot in roots:
        out = droot / "booths"
        if not out.exists():
            continue
        for f in out.rglob("*"):
            if f.is_file() and f"{shard or ''}|{f.relative_to(out).as_posix()}" not in expected:
                os.chmod(f, stat.S_IWRITE)
                f.unlink()
                removed += 1
        for dd in sorted((p for p in out.rglob("*") if p.is_dir()), reverse=True):
            if not any(dd.iterdir()):
                os.chmod(dd, stat.S_IWRITE)   # OneDrive folders are read-only, which blocks rmdir
                dd.rmdir()
    st["booths"] = {k: v for k, v in st["booths"].items() if any(e.split("|", 1)[1].startswith(f"{k}/") for e in expected)}
    st["booth_split"] = {k: v for k, v in st["booth_split"].items() if split and k in st["booths"]
                         and any(e.split("|", 1)[1].startswith(f"{k}/split/") for e in expected)}
    if not st["booth_split"]:
        st.pop("booth_split")
    if removed:
        log(f"booths: removed {removed} stale files")
    return expected


def client_config(cfg, st, series):
    """config.json "booths": one entry per election, coupled to its election series by prefix and year. `seat_map`:
    the seat map of its AC numbers; `keyed: false` when those are not the website's ACs (pipeline/bcexport.py
    NO_IHEX_KEY)."""
    from . import bcexport
    bcfg = cfg.get("booths") or {}
    split = bool(bcfg.get("split"))
    datasets = cfg["variables"]["datasets"]
    out = []
    credits = []
    for el, src, meta, shard in elections(cfg):
        state = meta["state_name"].upper()
        house = HOUSE[meta["type"]]
        menu = ["Elections", meta["state_name"], house]
        prefix = next((ds.get("prefix") for ds in datasets.values() if ds.get("menu") == menu and ds.get("lead")), None)             or next((s.prefix for s in series if s.menu == menu and s.type == "categorical"), None)
        lay = meta["layers"]
        catch = has_catchments(cfg, meta)
        fields = {k: [f["name"] for f in lay[k]["tile_fields"]] if k in lay and (k == "booths" or catch) else []
                  for k in ("booths", "catchments")}
        det = meta["details"]
        # parties of the detail rows: the field dictionary's own list (bcexport), else the KA/BR palette
        plist = [{"id": p["name"], "label": p["label"], "color": p["colour"]} for p in meta.get("parties") or []]
        parties = [p for p in plist if p["id"] in det["booth_fields"]] if plist else             [{"id": p, "label": PARTIES[p][0], "color": PARTIES[p][1]} for p in det["booth_fields"] if p in PARTIES]
        out.append({
            "id": el, "state": state, "state_name": meta["state_name"], "house": house, "type": meta["type"],
            "year": int(meta["year"]), "label": f"{house} {meta['year']}", "prefix": prefix,
            "v": (st.get("booths") or {}).get(el, ""), "bbox": meta["bbox"],
            "lead": [{"code": c["code"], "id": c["value"], "label": c["label"], "color": c["colour"]} for c in meta["lead"]["categories"]],
            "fields": fields,
            "parties": parties,
            "margin": meta["margin"]["definition"],
            "electors": "electors" in det["booth_fields"],   # Bihar: roll electors and turnout
            "flag_bits": det.get("flag_bits", {}),
            # schema 2.x booth layers name the located pins `pins`
            "counts": {k: meta["counts"].get(k, meta["counts"].get("pins") if k == "booths_located_pins" else None)
                       for k in ("booths", "booths_located_pins", "booths_unlocated", "locations_with_catchment")},
            "no_catchments": meta["counts"].get("acs_without_catchments", []) if catch else [],
        })
        if not catch:
            out[-1]["catchments"] = False   # pins only: no catchment layer, no footprints
        if meta.get("seat_map"):   # the seats its AC numbers belong to (bcexport layers; KA/BR wide-layout ones have none)
            out[-1]["seat_map"] = meta["seat_map"]
            if meta["seat_map"] in bcexport.NO_IHEX_KEY:
                # its AC numbers are not the website's ACs (Assam's 2023 seats): the browser names the AC from the
                # detail file, links no seat and draws no AC outlines under its pins
                out[-1]["keyed"] = False
        if (meta.get("bloc_lead") or {}).get("categories") and "bloc_lead_code" in fields["booths"]:
            # tile alliance codes -> the hexagon series' category ids (bloc_udf -> udf); pins follow its colours
            out[-1]["bloc_lead"] = [{"code": c["code"], "id": c["value"][5:] if c["value"].startswith("bloc_") else c["value"],
                                     "label": c["label"], "color": c["colour"]} for c in meta["bloc_lead"]["categories"]]
        if "src" in fields["booths"]:
            # new-layout layers: each party in its colour on this election's hexagon map (owner, 30 Nov: the same
            # source as the hexagons; the layer files carry the builder's own palette, e.g. AITC pink, not green).
            # The older KA/BR layers keep theirs (owner, 30 Nov).
            hexcol = {c["id"]: c["color"] for s in series if s.id == f"{prefix}lead" for c in (s.categories or [])}
            loose = {k.replace("_", ""): v for k, v in hexcol.items()}   # jd_s in a folded layer = jds on the map
            for item in out[-1]["lead"] + out[-1]["parties"]:
                c = hexcol.get(item["id"]) or loose.get(item["id"].replace("_", ""))
                if item["id"] != "tie" and c:
                    item["color"] = c
        if shard:
            out[-1]["shard"] = shard   # files under the data repository's data/booths/<id>/
        if split and catch:   # split files: their own signature joins the version, and the browser knows they exist
            out[-1]["v"] = obj_sig(out[-1]["v"], (st.get("booth_split") or {}).get(el, ""))
            out[-1]["split"] = True
        for a in meta.get("attribution") or []:   # the credits the map must show when this layer's pins are on
            a = a if isinstance(a, str) else (a.get("text") or a.get("credit") or a.get("label") or "")
            a = a.split("; ")[0].strip()   # the credit, not the method note after it (UDISE+: "...; placed at its school")
            if a and a not in credits:
                credits.append(a)
    return {"minzoom": bcfg.get("minzoom", 10), "elections": out, "credits": credits} if out else None
