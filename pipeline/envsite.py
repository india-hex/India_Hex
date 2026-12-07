"""Publish a team environment's data site: stamp the version, then encrypt the plaintext build (pipeline/crypt.py).

  python -I pipeline/envsite.py kapoc [--src poc_build/kapoc] [--dst shards/data-kapoc]
                                      [--pass-file ../secrets/kapoc_passphrase.txt] [--rekey]

1. config.json "version" becomes a digest of the whole plaintext tree (config itself without its version). A
   rebuild that changes any file changes the version, so a browser never decrypts a cached file of the last
   build under the new keys and nonces (same ?v=, new nonce = wrong values, no error); an unchanged rebuild
   keeps it, so nothing is re-uploaded.
2. Only what the app reads is published: config.json and data/**. Build reports and anything else in the
   build folder stay local (the staging folder holds hard links, no copies).
3. crypt.encrypt_tree writes the encrypted site into the deploy folder (key.json, x/*, .nojekyll, README.md);
   that folder's key.json also keeps every India build away from it (config.own_shards).
4. Size gate: GitHub Pages serves at most 1 GB per site; every file stays under 100 MB.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))   # `python -I pipeline/envsite.py` drops the folder from the import path
from pipeline import crypt  # noqa: E402

PAGES_LIMIT_MB = 1000
FILE_LIMIT_MB = 100


def app_files(src: Path):
    """The files the app reads, as paths relative to src: config.json and everything under data/."""
    out = ["config.json"] if (src / "config.json").is_file() else []
    out += sorted(p.relative_to(src).as_posix() for p in (src / "data").rglob("*") if p.is_file())
    return out


def stamp_version(src: Path, files) -> str:
    """Set config.json "version" to a digest of the tree (config without its version, then every data file)."""
    cfg_path = src / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    h = hashlib.sha256()
    h.update(json.dumps({k: v for k, v in cfg.items() if k != "version"}, sort_keys=True, ensure_ascii=False).encode())
    for rel in files:
        if rel == "config.json":
            continue
        h.update(rel.encode() + b"\0")
        with open(src / rel, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 22), b""):
                h.update(chunk)
    version = h.hexdigest()[:16]
    if cfg.get("version") != version:
        cfg["version"] = version
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return version


def stage(src: Path, files, into: Path):
    """Hard links (copies where linking fails) of `files` under `into`, so encrypt_tree sees only them."""
    for rel in files:
        out = into / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(src / rel, out)
        except OSError:
            shutil.copyfile(src / rel, out)


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")   # Windows consoles default to cp1252
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("env", help="environment id, e.g. kapoc")
    ap.add_argument("--src", help="plaintext build (default poc_build/<env>)")
    ap.add_argument("--dst", help="deploy folder (default shards/data-<env>)")
    ap.add_argument("--pass-file", help="team passphrase file (default ../secrets/<env>_passphrase.txt)")
    ap.add_argument("--rekey", action="store_true", help="new salt and keys (a new passphrase)")
    a = ap.parse_args()
    src = (ROOT / (a.src or f"poc_build/{a.env}")).resolve()
    dst = (ROOT / (a.dst or f"shards/data-{a.env}")).resolve()
    pass_file = Path(a.pass_file) if a.pass_file else ROOT.parent / "secrets" / f"{a.env}_passphrase.txt"
    if not (src / "config.json").is_file():
        sys.exit(f"{src} has no config.json: build the environment first")
    files = app_files(src)
    big = [(r, (src / r).stat().st_size / 1e6) for r in files if (src / r).stat().st_size > FILE_LIMIT_MB * 1e6]
    if big:
        sys.exit(f"files over {FILE_LIMIT_MB} MB, which GitHub refuses: {big[:5]}")
    total = sum((src / r).stat().st_size for r in files) / 1e6
    if total > PAGES_LIMIT_MB:
        sys.exit(f"{total:.0f} MB is over GitHub Pages' {PAGES_LIMIT_MB} MB per site: split the environment first")
    version = stamp_version(src, files)
    passphrase = crypt.read_pass_file(pass_file)
    with tempfile.TemporaryDirectory(prefix=f"_stage_{a.env}_", dir=src.parent) as tmp:   # same volume (hard links), gitignored
        stage(src, files, Path(tmp))
        summary = crypt.encrypt_tree(tmp, dst, passphrase, rekey=a.rekey)
    print(f"{a.env}: version {version} · {len(files)} files, {total:.0f} MB → {dst.relative_to(ROOT).as_posix()}/")
    print("  " + json.dumps({k: v for k, v in summary.items() if k not in ("changed", "new")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
