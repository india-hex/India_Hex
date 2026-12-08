"""India Hex: build, preview and publish.

  python server.py                 rebuild what india_hex.yaml / the source data changed, then serve
                                   http://localhost:8000 (re-reads india_hex.yaml whenever it is saved)
  python server.py --no-build      serve only
  python server.py --build-only    rebuild, don't serve
  python server.py --force         rebuild everything from scratch
  python server.py --list          list every variable found in the source data
  python server.py --publish       rebuild, then push site/ to GitHub Pages (india_hex.yaml: publish.repo)
  python server.py --deploy        rebuild, commit + push the code, then publish the site: the one
                                   command after any change to code, india_hex.yaml or the data
  python server.py --deploy -m "what changed"   (optional commit message)
  python server.py --port 8080
  python server.py --config india_hex_elections.yaml ...   another site from the same code: its own
                                   settings file, build folder (`output`) and GitHub Pages repository

Needs: duckdb geopandas shapely>=2.1 h3>=4 pandas numpy pyyaml
"""
import argparse
import gzip
import http.server
import os
import re
import socket
import socketserver
import subprocess
import sys
import threading
import time
import urllib.parse
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
for _stream in (sys.stdout, sys.stderr):  # Windows consoles default to cp1252
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass

# --config picks the settings file before the pipeline reads it (pipeline.config resolves the paths)
for _i, _a in enumerate(sys.argv):
    _cfg = sys.argv[_i + 1] if _a == "--config" and _i + 1 < len(sys.argv) else _a[9:] if _a.startswith("--config=") else None
    if _cfg:
        os.environ["INDIA_HEX_CONFIG"] = str(Path(_cfg).resolve())

from pipeline.build import build, shard_names  # noqa: E402
from pipeline.catalog import discover  # noqa: E402
from pipeline.config import CONFIG_PATH, SHARDS, SITE, load_config  # noqa: E402
from pipeline.util import dir_size  # noqa: E402

PAGES_LIMIT_MB = 1000   # GitHub Pages refuses larger sites

COMPRESSIBLE = {".json", ".geojson", ".js", ".css", ".html", ".svg"}
TYPES = {".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml",
         ".json": "application/json", ".geojson": "application/geo+json", ".bin": "application/octet-stream",
         ".png": "image/png", ".webmanifest": "application/manifest+json", ".gz": "application/gzip"}


class Handler(http.server.SimpleHTTPRequestHandler):
    """Static files with gzip for text and HTTP Range for everything (like GitHub Pages)."""

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(SITE), **kw)

    def log_message(self, fmt, *args):
        pass

    def translate_path(self, path):
        """/<shard>/… (a data repository, served on GitHub Pages beside the app) → shards/<shard>/…"""
        p = urllib.parse.unquote(path.split("?", 1)[0].split("#", 1)[0]).lstrip("/")
        head, _, rest = p.partition("/")
        if head.startswith("data-") and not (SHARDS / head).is_dir() and head in moved_names():
            return super().translate_path("/" + rest)   # a data site published from the app's own build (hex.res_base)
        if head.startswith("data-") and (SHARDS / head).is_dir():
            base = (SHARDS / head).resolve()
            out = (base / rest).resolve()
            return str(out) if out == base or base in out.parents else str(base / "__outside__")
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def send_head(self):
        path = Path(self.translate_path(self.path))
        if path.is_dir():
            path = path / "index.html"
        if not path.is_file():
            return super().send_head()
        ctype = TYPES.get(path.suffix, "application/octet-stream")
        size = path.stat().st_size
        rng = self.headers.get("Range")
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                a = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2)))
                b = int(m.group(2)) if m.group(1) and m.group(2) else size - 1
                b = min(b, size - 1)
                with open(path, "rb") as f:
                    f.seek(a)
                    body = f.read(b - a + 1)
                self.send_response(206)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Range", f"bytes {a}-{b}/{size}")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                return BytesIO(body)
        if path.suffix in COMPRESSIBLE and "gzip" in self.headers.get("Accept-Encoding", ""):
            body = gzip.compress(path.read_bytes(), compresslevel=5)
            self.send_response(200)
            self.send_header("Content-Type", f"{ctype}; charset=utf-8")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return BytesIO(body)
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        return BytesIO(body)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = False  # on Windows, True would silently share a port another server is using
    request_queue_size = 512


def watch_config():
    """Re-read india_hex.yaml on save; rebuild incrementally (display-only edits take a second)."""
    last = CONFIG_PATH.stat().st_mtime
    while True:
        time.sleep(1.5)
        try:
            m = CONFIG_PATH.stat().st_mtime
        except OSError:
            continue
        if m != last:
            last = m
            print("\nindia_hex.yaml changed: rebuilding…")
            try:
                build(load_config())
                print("Done. Reload the page to see the changes.")
            except Exception as e:  # keep serving on a bad edit
                print(f"Build failed: {e}")


def list_variables():
    cfg = load_config()
    series = discover(cfg, verbose=True)
    group = None
    for s in series:
        if s.group != group:
            group = s.group
            print(f"\n{group}")
        yrs = f"{s.years[0]}–{s.years[-1]} ({len(s.years)})" if s.years else "single"
        res = ",".join(f"H{r}" for r in sorted(s.res_years))
        print(f"  {s.id:48s} {yrs:16s} {res:10s} {s.dtype:3s} {s.agg:6s} {s.ramp:8s} {s.label}")
    print(f"\n{len(series)} variables. Change labels, years, H8 publishing etc. in india_hex.yaml → variables.")


def _noreply_email():
    """<id>+<login>@users.noreply.github.com of the signed-in gh account (keeps the real email private)."""
    try:
        out = subprocess.run(["gh", "api", "user", "--jq", '(.id|tostring) + "+" + .login'], capture_output=True, text=True, check=True).stdout.strip()
        return f"{out}@users.noreply.github.com" if "+" in out else ""
    except (OSError, subprocess.CalledProcessError):
        return ""


def push_source(message):
    """Commit everything tracked/untracked (per .gitignore) and push main, after syncing with GitHub."""
    git = lambda *a, **kw: subprocess.run(["git", *a], cwd=ROOT, text=True, **kw)
    if git("rev-parse", "--is-inside-work-tree", capture_output=True).returncode != 0:
        print("Not a git repository; skipping the code push.")
        return
    git("add", "-A", check=True)
    if git("diff", "--cached", "--quiet").returncode != 0:
        git("commit", "-q", "-m", message, check=True)
        print(f"Committed: {message}")
    else:
        print("No code changes to commit.")
    if git("pull", "-q", "--rebase").returncode != 0:
        sys.exit("Couldn't sync with GitHub (someone changed the same lines?). Resolve it, then run --deploy again.")
    git("push", "-q", check=True)
    print("Code pushed to GitHub.")


def size_gate(cfg, tree=SITE, include=None, exclude=None):
    """Refuse to publish a tree over GitHub's 1 GB; warn above the budget (variables.budget_mb). include/exclude:
    the paths under the tree that the repository publishes (None = all)."""
    mb = (sum(dir_size(tree / p) for p in include if (tree / p).exists()) if include else dir_size(tree)) / 1e6
    mb -= sum(dir_size(tree / p) for p in exclude or [] if (tree / p).exists()) / 1e6
    budget = cfg["variables"].get("budget_mb", 950)
    name = tree.relative_to(ROOT).as_posix() if ROOT in tree.parents else str(tree)
    if mb > PAGES_LIMIT_MB:
        sys.exit(f"{name}/ is {mb:.0f} MB, over GitHub Pages' {PAGES_LIMIT_MB} MB limit: not publishing. Cut variables or move files out first.")
    if mb > budget:
        print(f"⚠ {name}/ is {mb:.0f} MB, over the {budget} MB budget (limit {PAGES_LIMIT_MB} MB). Publishing anyway.")
    return mb


def moved_trees(cfg):
    """{data site name: [paths under site/]} for resolutions read from a data site of their own (india_hex.yaml
    hex.res_base, e.g. {8: ../data-in/}): built into site/data like the rest, published as their own repository."""
    out = {}
    for res, url in ((cfg.get("hex") or {}).get("res_base") or {}).items():
        out.setdefault(url.rstrip("/").split("/")[-1], []).append(f"data/hex/h{res}")
    return out


_MOVED = []


def moved_names():
    """Names of the data sites in moved_trees (the preview server serves them from site/)."""
    if not _MOVED:
        _MOVED.append(set(moved_trees(load_config())))
    return _MOVED[0]


def targets(cfg):
    """(tree, repo, gitdir, include, exclude) for every repository a deploy publishes: the data repositories first,
    so the data is live before the app that reads it, then the app. include/exclude: paths under the tree (None =
    all). A moved resolution stays in the app too until publish.drop_moved, so pages open during a deploy keep
    working."""
    pub = cfg.get("publish") or {}
    out = []
    tmpl = (cfg.get("shards") or {}).get("repo")
    for name in shard_names(cfg, discover(cfg)) if tmpl and not cfg.get("redirect") else []:
        out.append((SHARDS / name, tmpl.format(name=name), ROOT / f".publish_{name}.git", None, None))
    moved = moved_trees(cfg) if tmpl and not cfg.get("redirect") else {}
    for name, paths in moved.items():
        out.append((SITE, tmpl.format(name=name), ROOT / f".publish_{name}.git", paths, None))
    # team environments' data sites (pipeline/envsite.py wrote them encrypted, key.json first): published as built
    for env in (cfg.get("environments") or []) if tmpl and not cfg.get("redirect") else []:
        name = (env.get("base") or "").rstrip("/").split("/")[-1]
        if name and (SHARDS / name / "key.json").is_file():
            out.append((SHARDS / name, tmpl.format(name=name), ROOT / f".publish_{name}.git", None, None))
    drop = [p for ps in moved.values() for p in ps] if pub.get("drop_moved") else None
    out.append((SITE, pub.get("repo"), ROOT / (pub.get("gitdir") or ".publish.git"), None, drop))
    return out


def publish(cfg):
    """Publish the data repositories, then the app (see targets)."""
    ts = targets(cfg)
    for tree, _, _, include, exclude in ts:
        size_gate(cfg, tree, include, exclude)
    for tree, repo, gitdir, include, exclude in ts:
        publish_tree(cfg, tree, repo, gitdir, include, exclude)


def publish_tree(cfg, tree, repo, gitdir, include=None, exclude=None):
    """Push one tree as a single orphan commit to the gh-pages branch (no data history piles up)."""
    branch = (cfg.get("publish") or {}).get("branch", "gh-pages")
    if not repo:
        sys.exit("Set publish.repo in india_hex.yaml (e.g. https://github.com/<user>/India_Hex.git)")
    m = re.match(r"https://github\.com/([^/]+)/([^/.]+)", repo)
    if m and subprocess.run(["gh", "repo", "view", f"{m.group(1)}/{m.group(2)}", "--json", "name"], capture_output=True).returncode != 0:
        sys.exit(f"Repository {m.group(1)}/{m.group(2)} does not exist (or gh is not signed in). Create it first "
                 f"(public, no README), then deploy again.")
    env = {**os.environ, "GIT_DIR": str(gitdir), "GIT_WORK_TREE": str(tree)}
    run = lambda *a: subprocess.run(["git", *a], env=env, check=True, capture_output=True, text=True).stdout.strip()
    if not gitdir.exists():
        subprocess.run(["git", "init", "--bare", str(gitdir)], check=True, capture_output=True)
        run("remote", "add", "origin", repo)
    else:
        run("remote", "set-url", "origin", repo)
    pub = cfg.get("publish") or {}
    email = pub.get("git_email") or _noreply_email()
    if pub.get("git_name"):
        run("config", "user.name", pub["git_name"])
    if email:
        run("config", "user.email", email)
    (tree / ".nojekyll").write_text("")
    print(f"Staging {tree.name}/{' (' + ', '.join(include) + ')' if include else ''} for {repo} …")
    if exclude:   # paths published by another data site now: out of this repository
        run("rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", *exclude)
    run("add", "-A", "--", *([*include, ".nojekyll"] if include else ["."]), *[f":(exclude){p}" for p in exclude or []])
    # an encrypted team site (key.json) can be squashed to one parentless commit (publish.squash_team_sites: true) so
    # old ciphertext does not pile up; that resends the whole tree (about 500 MB, 11 min on 8 Dec), so by default a
    # release builds on the live commit and uploads only the files that changed
    orphan = (tree / "key.json").exists() and bool((cfg.get("publish") or {}).get("squash_team_sites"))
    tree = run("write-tree")
    # child of the live commit when there is one: git then uploads only what changed (an orphan commit makes
    # git resend the whole tree, ~260 MB for the app, which an unstable connection drops)
    live = subprocess.run(["git", "ls-remote", "origin", f"refs/heads/{branch}"], env=env, capture_output=True, text=True).stdout.split()
    parent = live[0] if live and subprocess.run(["git", "cat-file", "-e", live[0]], env=env).returncode == 0 else None
    if live and not parent:   # the live commit is not known locally yet: fetch it, then build on it
        if subprocess.run(["git", "fetch", "-q", "origin", branch], env=env).returncode == 0:
            parent = live[0]
    commit = run("commit-tree", tree, *(["-p", parent] if parent and not orphan else []), "-m", f"Publish {time.strftime('%Y-%m-%d %H:%M')}")
    print(f"Pushing to {repo} ({branch}); the first push uploads everything and can take a while…")
    subprocess.run(["git", "push", "--force", "origin", f"{commit}:refs/heads/{branch}"], env=env, check=True)
    m = re.match(r"https://github\.com/([^/]+)/([^/.]+)", repo)
    if m:
        print(f"\nPublished. Site: https://{m.group(1).lower()}.github.io/{m.group(2)}/")
        print(f"(First time only: GitHub → {m.group(1)}/{m.group(2)} → Settings → Pages → Branch: {branch} / root.)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", help="settings file (default india_hex.yaml)")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--no-build", action="store_true")
    ap.add_argument("--build-only", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--publish", action="store_true")
    ap.add_argument("--deploy", action="store_true")
    ap.add_argument("-m", "--message", default="Update India Hex")
    a = ap.parse_args()

    if a.list:
        return list_variables()
    cfg = load_config()
    if not a.no_build:
        build(cfg, force=a.force)
    if a.deploy:
        for tree, _, _, include, exclude in targets(cfg):
            size_gate(cfg, tree, include, exclude)   # before anything is pushed
        push_source(a.message)
        return publish(cfg)
    if a.publish:
        return publish(cfg)
    if a.build_only:
        return
    if not a.no_build:   # serve only: a long-running preview must never rebuild with the code it started with
        threading.Thread(target=watch_config, daemon=True).start()
    for port in range(a.port, a.port + 20):  # skip ports already in use (Windows lets two servers share one)
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.3).close()
            continue  # something already answers here
        except OSError:
            pass
        try:
            httpd = Server(("0.0.0.0", port), Handler)
            break
        except OSError:
            continue
    else:
        sys.exit(f"No free port between {a.port} and {a.port + 19}")
    with httpd:
        print(f"\nIndia Hex → http://localhost:{port}   (phone on the same Wi-Fi: http://<this PC's IP>:{port})")
        print("Ctrl+C to stop." if a.no_build else "Watching india_hex.yaml for changes. Ctrl+C to stop.", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
