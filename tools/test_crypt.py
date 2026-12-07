"""Tests for the ihx-enc-1 encryption layer: pipeline/crypt.py (Python) and site/js/data/crypt.js (headless Chrome).

Python: round trip, layout, determinism (same bytes twice; one changed file changes only its own file and the
index it affects), tamper detection, wrong passphrase, rekey, refusals, byte ranges at random unaligned
offsets, the CLI, and that no passphrase or key bytes reach the output.
Browser: a small range-capable server on 127.0.0.1 serves the app's site/ and the encrypted sample tree (as
../data-kapoc/ beside the app, with and without Range support, and a tampered copy); the page imports
crypt.js and unlocks, rejects a wrong passphrase, restores from sessionStorage / localStorage, reads whole
files and ~50 random unaligned .bin ranges (checked against the Python plaintext), and times the unlock.

usage: python tools/test_crypt.py [--dir <scratch folder>] [--no-browser]
       (the sample trees go in <dir>/work, recreated each run; default: a new temporary folder)
Needs: cryptography, playwright (uses the installed Chrome via channel="chrome", no browser download).
"""
import argparse
import base64
import hashlib
import http.server
import json
import os
import random
import re
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from pipeline import crypt  # noqa: E402

PW = "test-only Kâveri é horse 7 staple"  # throwaway; NFC "é" so that the NFD form tests normalisation
PW2 = "test-only second passphrase 42"
WRONG = "test-only wrong horse 7 staple"
ENV = "kapoc"

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(f"  {'PASS' if ok else 'FAIL'} {name}{f'  ({detail})' if detail else ''}", flush=True)
    return bool(ok)


def raises(fn, exc):
    try:
        fn()
    except exc:
        return True
    except Exception as e:  # noqa: BLE001
        print(f"       unexpected {type(e).__name__}: {e}")
        return False
    return False


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def snapshot(d: Path) -> dict:
    """relative path -> (sha256, mtime_ns) for every file under d."""
    return {p.relative_to(d).as_posix(): (sha(p.read_bytes()), p.stat().st_mtime_ns) for p in sorted(d.rglob("*")) if p.is_file()}


def changed(a: dict, b: dict) -> set:
    return {k for k in a.keys() | b.keys() if a.get(k, (None,))[0] != b.get(k, (None,))[0]}


# ---- sample tree -----------------------------------------------------------------------------------------
def make_src(src: Path) -> dict:
    """A small env tree laid out like site/ (JSON of several sizes, .bin of awkward lengths); logical -> bytes."""
    rnd = random.Random(20261207)
    out = {}

    def put(rel, data):
        p = src / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        out[rel] = data

    js = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":")).encode("utf-8")  # noqa: E731
    put("config.json", js({"version": "t1", "scope_name": "Karnataka", "env": ENV, "bbox": [74.05, 11.59, 78.59, 18.45],
                           "variables": [{"id": f"ae_v{i}", "label": f"Variable {i}", "years": [2018, 2023]} for i in range(30)]}))
    put("data/units.json", js({"ac": [{"i": i, "key": f"KARNATAKA|{i}|AC {i}", "name": f"Assembly {i}"} for i in range(224)],
                               "pc": [{"i": i, "name": f"PC {i}"} for i in range(28)]}))
    feats = [{"type": "Feature", "properties": {"i": i}, "geometry": {"type": "Polygon", "coordinates": [[
        [round(74 + rnd.random() * 4.5, 6), round(11.5 + rnd.random() * 7, 6)] for _ in range(180)]]}} for i in range(224)]
    put("data/boundaries/ac.json", js({"type": "FeatureCollection", "features": feats}))
    put("data/detail/ac/12.json", js({"id": 12, "name": "Assembly 12", "votes": [1234, 5678, 91011]}))
    put("data/detail/ac/ಕನ್ನಡ.json", js({"name": "ಕನ್ನಡ", "note": "non-ASCII path"}))
    put("data/hex/h6/manifest.json", js({"res": 6, "chunk_res": 3, "parents": [f"83{i:05x}fffffff" for i in range(40)],
                                         "start": list(range(0, 4100, 100))}))
    put("data/hex/h6/index.bin", rnd.randbytes(123_457))
    put("data/hex/h8/v/ae_votes_2023.bin", rnd.randbytes(2_000_003))
    put("data/hex/h8/v/tiny.bin", rnd.randbytes(5))
    put("data/hex/h8/v/empty.bin", b"")
    put("data/units/v/ae_x/ac.json", js({"y": [2018, 2023], "v": [[rnd.randint(0, 99999) for _ in range(224)] for _ in range(2)]}))
    put("data/results/ac_2023/ac.json", js({"winner": ["BJP", "INC", "JD(S)"] * 74 + ["IND", "BJP"]}))
    put("data/empty.json", b"")
    return out


def phys(keys, logical):
    return f"x/{crypt.physical_name(keys, logical)}"


# ---- Python tests ----------------------------------------------------------------------------------------
def python_tests(work: Path, src: Path, dst: Path, plain: dict):
    n = len(plain)
    print("\nPython: encrypt, layout, round trip")
    t0 = time.perf_counter()
    s = crypt.encrypt_tree(src, dst, PW)
    t_enc = time.perf_counter() - t0
    check("fresh tree: every file written once", s["written"] == n + 5 and s["unchanged"] == 0 and s["removed"] == 0 and s["new"],
          f"{s['written']} written in {t_enc:.2f} s")
    xs = sorted(p.name for p in (dst / "x").iterdir())
    check("x/ holds one file per logical file + ivs.json + files.json", len(xs) == n + 2, f"{len(xs)}")
    check("physical names are 24 hex + .json/.bin", all(re.fullmatch(r"[0-9a-f]{24}\.(json|bin)", x) for x in xs))
    kj = json.loads((dst / "key.json").read_text("utf-8"))
    check("key.json fields", set(kj) == {"format", "kdf", "iter", "salt", "check"} and kj["format"] == crypt.FORMAT
          and kj["kdf"] == crypt.KDF and kj["iter"] == 600_000 and len(base64.b64decode(kj["salt"])) == 16
          and len(base64.b64decode(kj["check"])) == 12 + 9 + 16, json.dumps(kj)[:80])
    check("root: key.json, .nojekyll, README.md, x/ only",
          sorted(p.name for p in dst.iterdir()) == [".nojekyll", "README.md", "key.json", "x"]
          and (dst / "README.md").read_bytes() == b"Static data files.\n" and (dst / ".nojekyll").stat().st_size == 0)
    t0 = time.perf_counter()
    keys = crypt.unlock(dst, PW)
    t_unlock = time.perf_counter() - t0
    sizes_ok = all((dst / phys(keys, p)).stat().st_size == len(b) + (0 if p.endswith(".bin") else 28) for p, b in plain.items())
    check(".bin keeps its length; others grow by 28 bytes (IV + tag)", sizes_ok)
    tree = crypt.Tree(dst, keys)
    rt = sum(tree.read(p) == b for p, b in plain.items())
    check("round trip: every file decrypts to its plaintext", rt == n, f"{rt}/{n}")
    check("decrypt_file with the passphrase", crypt.decrypt_file(dst, "data/units.json", PW) == plain["data/units.json"])
    check("logical path cleaning (/x, ./x, ?v=, #frag)", tree.read("/config.json?v=3") == plain["config.json"]
          and tree.read("./data/hex/h8/v/tiny.bin?v=9#a") == plain["data/hex/h8/v/tiny.bin"])
    check("files.json lists every file with its size", tree.files == {p: len(b) for p, b in plain.items()})
    check("ivs.json has an 8-byte nonce for every .bin, nothing else",
          set(tree.ivs) == {p for p in plain if p.endswith(".bin")} and all(len(base64.b64decode(v)) == 8 for v in tree.ivs.values()))
    r = crypt.check_tree(dst, PW)
    check("check_tree: OK", r["ok"] and r["files"] == n, f"{r['files']} files, {r['bytes']} bytes")
    blob = b"".join(p.read_bytes() for p in dst.rglob("*") if p.is_file())
    secrets = [PW.encode(), unicodedata.normalize("NFC", PW).encode(), PW.encode("utf-16-le"), *keys]
    check("no passphrase or key bytes anywhere in the output", not any(x in blob for x in secrets)
          and PW not in repr(s) and "k_gcm=" not in repr(keys))

    print("\nPython: determinism")
    snap = snapshot(dst)
    s = crypt.encrypt_tree(src, dst, PW)
    check("second run: nothing written, nothing removed", s["written"] == 0 and s["removed"] == 0 and s["unchanged"] == n + 5,
          f"written {s['written']}, unchanged {s['unchanged']}")
    check("second run: bytes and mtimes identical", snapshot(dst) == snap)
    twin = work / "twin"
    twin.mkdir()
    shutil.copy2(dst / "key.json", twin / "key.json")
    crypt.encrypt_tree(src, twin, PW)
    check("another folder with the same key.json: byte-identical tree",
          {k: v[0] for k, v in snapshot(twin).items()} == {k: v[0] for k, v in snap.items()})
    fresh = work / "fresh"
    crypt.encrypt_tree(src, fresh, PW)
    check("a new tree gets a new salt (different names and bytes)",
          not ({p.name for p in (fresh / "x").iterdir()} & {p.name for p in (dst / "x").iterdir()}))

    def edit(rel, data, expect_changed, expect_removed=0):
        before = snapshot(dst)
        if data is None:
            (src / rel).unlink()
            plain.pop(rel)
        else:
            (src / rel).parent.mkdir(parents=True, exist_ok=True)
            (src / rel).write_bytes(data)
            plain[rel] = data
        s = crypt.encrypt_tree(src, dst, PW)
        after = snapshot(dst)
        want = {phys(keys, p) for p in expect_changed}
        got = changed(before, after)
        ok = got == want and sorted(s["changed"]) == sorted(p for p in expect_changed if data is not None or p != rel) \
            and s["removed"] == expect_removed
        untouched = all(after[k][1] == before[k][1] for k in after.keys() & before.keys() if k not in want)
        return ok and untouched, f"changed {sorted(s['changed'])}, removed {s['removed']}"

    d12 = plain["data/detail/ac/12.json"]
    check("one .json edited (same size): only its file changes",
          *edit("data/detail/ac/12.json", d12.replace(b"1234", b"4321"), ["data/detail/ac/12.json"]))
    check("one .json edited (new size): its file + files.json",
          *edit("data/detail/ac/12.json", d12.replace(b"1234", b"123456"), ["data/detail/ac/12.json", "files.json"]))
    b = bytearray(plain["data/hex/h6/index.bin"])
    b[777] ^= 0x55
    check("one .bin edited (same size): its file + ivs.json",
          *edit("data/hex/h6/index.bin", bytes(b), ["data/hex/h6/index.bin", "ivs.json"]))
    check("a file removed: its x/ file deleted, files.json rewritten",
          *edit("data/results/ac_2023/ac.json", None, ["data/results/ac_2023/ac.json", "files.json"], expect_removed=1))
    check("a file added: its x/ file + files.json",
          *edit("data/results/ac_2023/ac.json", json.dumps({"winner": ["INC"] * 224}).encode(), ["data/results/ac_2023/ac.json", "files.json"]))
    check("check_tree after the edits: OK", crypt.check_tree(dst, keys)["ok"])

    print("\nPython: tamper detection")
    t2 = work / "tamper_py"
    shutil.copytree(dst, t2)
    tt = crypt.Tree(t2, keys)

    def flip(rel, at):
        p = t2 / rel
        bb = bytearray(p.read_bytes())
        bb[at] ^= 0x01
        p.write_bytes(bytes(bb))

    flip(phys(keys, "config.json"), 40)
    check("flipped byte in a GCM file: Tampered", raises(lambda: tt.read("config.json"), crypt.Tampered))
    flip(phys(keys, "data/hex/h8/v/ae_votes_2023.bin"), 1000)
    check("flipped byte in a .bin: whole read Tampered (nonce check)",
          raises(lambda: tt.read("data/hex/h8/v/ae_votes_2023.bin"), crypt.Tampered))
    got = tt.read_range("data/hex/h8/v/ae_votes_2023.bin", 990, 1010)
    exp = plain["data/hex/h8/v/ae_votes_2023.bin"][990:1010]
    check("a .bin byte range is not authenticated (CTR): exactly the flipped byte differs",
          [i for i in range(20) if got[i] != exp[i]] == [10])
    p = t2 / phys(keys, "data/units.json")
    p.write_bytes(p.read_bytes()[:-1])
    check("truncated GCM file: Tampered", raises(lambda: tt.read("data/units.json"), crypt.Tampered))
    a, c = t2 / phys(keys, "data/detail/ac/12.json"), t2 / phys(keys, "data/units/v/ae_x/ac.json")
    ab, cb = a.read_bytes(), c.read_bytes()
    a.write_bytes(cb)
    c.write_bytes(ab)
    check("two GCM files swapped: both Tampered (path bound as AAD)",
          raises(lambda: tt.read("data/detail/ac/12.json"), crypt.Tampered) and raises(lambda: tt.read("data/units/v/ae_x/ac.json"), crypt.Tampered))
    (t2 / "x" / "deadbeefdeadbeefdeadbeef.json").write_bytes(b"x" * 40)
    r = crypt.check_tree(t2, keys)
    check("check_tree reports each problem", not r["ok"] and len(r["problems"]) == 6, f"{len(r['problems'])}: {r['problems']}")
    (t2 / "keep.txt").write_text("not ours")
    (t2 / ".git").mkdir()
    (t2 / ".git" / "HEAD").write_text("ref")
    s = crypt.encrypt_tree(src, t2, PW)
    check("re-encrypting repairs it: tampered files rewritten, the stray x/ file removed",
          crypt.check_tree(t2, keys)["ok"] and s["removed"] == 1 and s["written"] == 5, f"written {s['written']}, removed {s['removed']}")
    check("files outside x/ are never touched", (t2 / "keep.txt").read_text() == "not ours" and (t2 / ".git" / "HEAD").is_file())
    kp = t2 / "key.json"
    k2 = json.loads(kp.read_text())
    cb = bytearray(base64.b64decode(k2["check"]))
    cb[-1] ^= 1
    k2["check"] = base64.b64encode(bytes(cb)).decode()
    kp.write_text(json.dumps(k2))
    check("altered key.json check: BadPassphrase", raises(lambda: crypt.unlock(t2, PW), crypt.BadPassphrase))

    print("\nPython: wrong passphrase, normalisation, rekey, refusals")
    check("wrong passphrase: Tree raises BadPassphrase", raises(lambda: crypt.Tree(dst, WRONG), crypt.BadPassphrase))
    check("wrong passphrase: decrypt_file raises", raises(lambda: crypt.decrypt_file(dst, "config.json", WRONG), crypt.BadPassphrase))
    check("wrong passphrase: check_tree raises", raises(lambda: crypt.check_tree(dst, WRONG), crypt.BadPassphrase))
    before = snapshot(dst)
    check("wrong passphrase: encrypt_tree refuses and writes nothing",
          raises(lambda: crypt.encrypt_tree(src, dst, WRONG), crypt.BadPassphrase) and snapshot(dst) == before)
    check("passphrase with surrounding spaces / CRLF opens the tree", crypt.Tree(dst, f"  {PW}\r\n").read("config.json") == plain["config.json"])
    check("passphrase in NFD form opens the tree", crypt.Tree(dst, unicodedata.normalize("NFD", PW)).read("config.json") == plain["config.json"])
    check("empty passphrase refused", raises(lambda: crypt.derive("  \n", b"0" * 16, 1000), ValueError))
    check("different iterations without rekey refused", raises(lambda: crypt.encrypt_tree(src, dst, PW, iters=100_000), ValueError))
    rk = work / "rekey"
    shutil.copytree(dst, rk)
    s = crypt.encrypt_tree(src, rk, PW2, rekey=True)
    check("rekey: new salt, every x/ file rewritten, the old ones removed",
          json.loads((rk / "key.json").read_text())["salt"] != kj["salt"] and s["removed"] == len(plain) + 2 and s["rekeyed"],
          f"written {s['written']}, removed {s['removed']}")
    check("rekey: the new passphrase opens it, the old one does not",
          crypt.check_tree(rk, PW2)["ok"] and raises(lambda: crypt.Tree(rk, PW), crypt.BadPassphrase))
    bad = work / "bad_src"
    (bad / "data").mkdir(parents=True)
    (bad / "data" / "a.json").write_text("{}")
    (bad / "notes.txt").write_text("x")
    check("unsupported file type in the source refused", raises(lambda: crypt.encrypt_tree(bad, work / "bad_dst", PW), ValueError))
    (bad / "notes.txt").unlink()
    (bad / "ivs.json").write_text("{}")
    check("reserved name (ivs.json) in the source refused", raises(lambda: crypt.encrypt_tree(bad, work / "bad_dst", PW), ValueError))
    other = work / "other"
    other.mkdir()
    (other / "README.md").write_text("someone else's")
    (other / "index.html").write_text("<html>")
    check("non-empty folder without key.json refused, untouched",
          raises(lambda: crypt.encrypt_tree(src, other, PW), ValueError) and sorted(p.name for p in other.iterdir()) == ["README.md", "index.html"]
          and (other / "README.md").read_text() == "someone else's")
    check("destination inside the source refused", raises(lambda: crypt.encrypt_tree(src, src / "enc", PW), ValueError))
    check("no partial output after refusals", not (work / "bad_dst").exists() and not (src / "enc").exists())

    print("\nPython: byte ranges at random unaligned offsets")
    tree = crypt.Tree(dst, keys)  # a fresh reader: the first one cached ivs.json from before the edits
    rnd = random.Random(7)
    total = good = 0
    for rel in [p for p in plain if p.endswith(".bin")]:
        b = plain[rel]
        T = len(b)
        cases = [(0, 0), (0, T), (T, T + 10), (max(0, T - 1), T), (15, 17), (16, 32), (0, 1)]
        if T > 64:
            for _ in range(150):
                st = rnd.randrange(T)
                ln = rnd.choice([1, 2, 3, 15, 16, 17, 31, 33, rnd.randrange(1, 70_000)])
                cases.append((st, st + ln))
        for a_, b_ in cases:
            total += 1
            good += tree.read_range(rel, a_, b_) == b[max(0, a_):max(0, b_)]
    check("Tree.read_range == plaintext slice", good == total, f"{good}/{total}")
    check("decrypt_range (module function)", crypt.decrypt_range(dst, "data/hex/h6/index.bin", 1001, 2002, keys) == plain["data/hex/h6/index.bin"][1001:2002])

    print("\nPython: command line")
    pf = work / "pass.txt"
    pf.write_text(PW + "\n", encoding="utf-8-sig")  # BOM and line break, as an editor might save it
    wf = work / "wrong.txt"
    wf.write_text(WRONG, encoding="utf-8")
    cli = work / "cli"

    def run(*args):
        return subprocess.run([sys.executable, "-m", "pipeline.crypt", *map(str, args)], cwd=ROOT, capture_output=True, text=True,
                              encoding="utf-8", errors="replace")

    r1 = run("encrypt", src, cli, "--pass-file", pf)
    r2 = run("encrypt", src, cli, "--pass-file", pf)
    check("CLI encrypt: exit 0, counts printed", r1.returncode == 0 and f"written {len(plain) + 5}" in r1.stdout, r1.stdout.splitlines()[1].strip() if r1.stdout else r1.stderr)
    check("CLI encrypt again: nothing written", r2.returncode == 0 and "written 0" in r2.stdout)
    r3 = run("verify", cli, "--pass-file", pf)
    check("CLI verify: OK", r3.returncode == 0 and r3.stdout.rstrip().endswith("OK"), r3.stdout.strip())
    r4 = run("verify", cli, "--pass-file", wf)
    check("CLI verify, wrong passphrase: exit 2", r4.returncode == 2 and "does not open" in r4.stderr)
    r5 = run("encrypt", src, cli, "--pass-file", wf)
    check("CLI encrypt, wrong passphrase: exit 2, nothing written", r5.returncode == 2 and "nothing was written" in r5.stderr)
    ck = crypt.unlock(cli, PW)
    p = cli / phys(ck, "data/units.json")
    p.write_bytes(p.read_bytes()[:-3] + b"abc")
    r6 = run("verify", cli, "--pass-file", pf)
    check("CLI verify, tampered file: exit 1", r6.returncode == 1 and "data/units.json" in r6.stdout)
    check("CLI output never shows the passphrase", all(PW not in (r.stdout + r.stderr) for r in (r1, r2, r3, r4, r5, r6)))
    r7 = subprocess.run([sys.executable, "-I", str(ROOT / "pipeline" / "crypt.py"), "verify", str(dst), "--pass-file", str(pf)],
                        cwd=work, capture_output=True, text=True, encoding="utf-8", errors="replace")
    check("CLI in isolated mode (python -I pipeline/crypt.py verify)", r7.returncode == 0 and r7.stdout.rstrip().endswith("OK"), r7.stderr.strip()[-200:])
    return keys, t_unlock


# ---- range-capable static server -------------------------------------------------------------------------
TYPES = {".js": "text/javascript", ".json": "application/json", ".bin": "application/octet-stream", ".html": "text/html",
         ".css": "text/css"}
PAGE = b"<!doctype html><meta charset='utf-8'><title>crypt test</title><body>crypt test</body>"


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def handler(mounts: dict, log: list):
    """mounts: URL prefix -> (folder, honour Range). Range as GitHub Pages: bytes=a-b, a-, -n; 416 past the end."""

    class H(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def reply(self, status, body=b"", headers=None):
            self.send_response(status)
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(u.path)
            rng = self.headers.get("Range")
            if path == "/app/crypt_test.html":
                log.append((path, u.query, rng, 200))
                return self.reply(200, PAGE, {"Content-Type": "text/html; charset=utf-8"})
            for prefix, (root, ranges) in mounts.items():
                if not path.startswith(prefix):
                    continue
                f = (root / path[len(prefix):]).resolve()
                if root not in f.parents or not f.is_file():
                    log.append((path, u.query, rng, 404))
                    return self.reply(404, b"not found", {"Content-Type": "text/plain"})
                data = f.read_bytes()
                ctype = TYPES.get(f.suffix, "application/octet-stream")
                m = re.fullmatch(r"bytes=(\d*)-(\d*)", rng.strip()) if (ranges and rng) else None
                if m and (m.group(1) or m.group(2)):
                    size = len(data)
                    if m.group(1):
                        a, b = int(m.group(1)), min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
                    else:
                        a, b = max(0, size - int(m.group(2))), size - 1
                    if a >= size or b < a:
                        log.append((path, u.query, rng, 416))
                        return self.reply(416, b"", {"Content-Range": f"bytes */{size}"})
                    log.append((path, u.query, rng, 206))
                    return self.reply(206, data[a:b + 1], {"Content-Type": ctype, "Content-Range": f"bytes {a}-{b}/{size}",
                                                           "Accept-Ranges": "bytes"})
                log.append((path, u.query, rng, 200))
                return self.reply(200, data, {"Content-Type": ctype})
            log.append((path, u.query, rng, 404))
            return self.reply(404, b"not found", {"Content-Type": "text/plain"})

    return H


# ---- browser tests ---------------------------------------------------------------------------------------
LOAD = "async () => { window.C = await import(new URL('js/data/crypt.js', location.href).href); return Object.keys(window.C).sort(); }"


def expect_range(b: bytes, spec: str):
    """(status, Content-Range, bytes) a correct server + crypt.js give for one Range header on plaintext b."""
    T = len(b)
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", spec)
    if m.group(1):
        s, e = int(m.group(1)), min(int(m.group(2)) if m.group(2) else T - 1, T - 1)
    else:
        s, e = max(0, T - int(m.group(2))), T - 1
    if s >= T:
        return 416, None, b""
    return 206, f"bytes {s}-{e}/{T}", b[s:e + 1]


def browser_tests(work: Path, dst: Path, plain: dict, keys):
    from playwright.sync_api import sync_playwright

    tam = work / "tamper_js"
    shutil.copytree(dst, tam)
    for rel, at in (("config.json", 30), ("data/hex/h8/v/ae_votes_2023.bin", 5000)):
        p = tam / phys(keys, rel)
        bb = bytearray(p.read_bytes())
        bb[at] ^= 0x80
        p.write_bytes(bytes(bb))
    log = []
    mounts = {"/app/": (ROOT / "site", False), "/data-kapoc/": (dst, True), "/norange/": (dst, False), "/tampered/": (tam, True)}
    mounts = {k: (d.resolve(), rng) for k, (d, rng) in mounts.items()}
    srv = Server(("127.0.0.1", 0), handler(mounts, log))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    page_url = f"http://127.0.0.1:{srv.server_address[1]}/app/crypt_test.html"
    BIG, IDX = "data/hex/h8/v/ae_votes_2023.bin", "data/hex/h6/index.bin"
    timings = {}

    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True,
                              args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        ctx = b.new_context()
        pg = ctx.new_page()
        errors = []
        pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        pg.on("console", lambda m: errors.append(f"console: {m.text}") if m.type == "error" and "Failed to load resource" not in m.text else None)
        pg.goto(page_url)
        print(f"\nBrowser: {b.version}, {page_url}")
        api = pg.evaluate(LOAD)
        check("crypt.js exports forget, restore, unlock", api == ["forget", "restore", "unlock"], str(api))

        r = pg.evaluate("""async ([wrong, env]) => {
            const t = performance.now();
            try { await C.unlock('../data-kapoc/', env, wrong); return { msg: 'opened', ms: performance.now() - t }; }
            catch (e) { return { msg: e.message, ms: performance.now() - t, stored: sessionStorage.length + localStorage.length }; }
        }""", [WRONG, ENV])
        check("wrong passphrase: Error('bad-passphrase'), nothing stored", r["msg"] == "bad-passphrase" and r["stored"] == 0, f"{r['ms']:.0f} ms")
        r = pg.evaluate("async ([env]) => { try { await C.unlock('../data-kapoc/', env, ' \\n'); return 'opened'; } catch (e) { return e.message; } }", [ENV])
        check("empty passphrase: Error('bad-passphrase')", r == "bad-passphrase")

        r = pg.evaluate("""async ([pw, env]) => {
            const ms = [];
            let s;
            for (let i = 0; i < 3; i++) { const t = performance.now(); s = await C.unlock('../data-kapoc/', env, pw); ms.push(performance.now() - t); }
            window.S = s;
            const vals = [...Object.keys(sessionStorage).map((k) => sessionStorage.getItem(k)), ...Object.keys(localStorage).map((k) => localStorage.getItem(k))];
            return { ms, keys: Object.keys(s).sort(), frozen: Object.isFrozen(s), sk: Object.keys(sessionStorage), lk: Object.keys(localStorage),
                     len: atob(sessionStorage.getItem('ihx.k.' + env) || '').length, leak: vals.some((v) => v.includes(pw)) };
        }""", [PW, ENV])
        timings["unlock_ms"] = r["ms"]
        check("unlock with the right passphrase", r["keys"] == ["base", "env", "json", "physical", "response"] and r["frozen"],
              "unlock " + ", ".join(f"{x:.0f}" for x in r["ms"]) + " ms")
        check("96 derived bytes in sessionStorage['ihx.k.kapoc'], nothing in localStorage, no passphrase stored",
              r["sk"] == [f"ihx.k.{ENV}"] and r["lk"] == [] and r["len"] == 96 and not r["leak"])
        r = pg.evaluate("""async ([pw, env]) => { try { const s = await C.unlock('../data-kapoc/', env, '  ' + pw.normalize('NFD') + '\\r\\n');
                                                   return (await s.json('config.json')).env; } catch (e) { return e.message; } }""", [PW, ENV])
        check("passphrase in NFD form with spaces / CRLF opens it (same normalisation as Python)", r == ENV, str(r))
        stored = pg.evaluate("(env) => sessionStorage.getItem('ihx.k.' + env)", ENV)
        check("stored bytes = Python derive() (k_gcm||k_ctr||k_mac)", stored == base64.b64encode(b"".join(keys)).decode())

        # whole files
        n0 = len(log)
        r = pg.evaluate("""async (paths) => {
            const out = {};
            for (const p of paths) {
                const r = await S.response(p);
                const b = new Uint8Array(await r.arrayBuffer());
                const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
                out[p] = { status: r.status, type: r.headers.get('Content-Type'), len: b.length, sha: h, isResponse: r instanceof Response };
            }
            return out;
        }""", sorted(plain))
        good = sum(v["status"] == 200 and v["isResponse"] and v["sha"] == sha(plain[k]) and v["len"] == len(plain[k])
                   and v["type"] == ("application/json" if k.endswith(".json") else "application/octet-stream") for k, v in r.items())
        check("whole-file response(): 200, Content-Type, bytes == Python plaintext", good == len(plain), f"{good}/{len(plain)}")
        js_paths = ["config.json", "data/units.json", "data/detail/ac/12.json", "data/detail/ac/ಕನ್ನಡ.json", "data/units/v/ae_x/ac.json",
                    "data/hex/h6/manifest.json", "data/results/ac_2023/ac.json"]
        r = pg.evaluate("async (paths) => Promise.all(paths.map((p) => S.json(p)))", js_paths)
        check("json(): parsed objects == Python's", r == [json.loads(plain[p]) for p in js_paths], f"{len(js_paths)} files")
        r = pg.evaluate("async () => { const t = performance.now(); const j = await S.json('data/boundaries/ac.json?v=t1'); return [performance.now() - t, j.features.length]; }")
        check("json() of the 1 MB boundaries file", r[1] == 224, f"{r[0]:.0f} ms in page")

        # ?v= handling
        n1 = len(log)
        r = pg.evaluate("""async () => [await S.json('config.json?v=abc123'), await S.physical('data/hex/h8/v/ae_votes_2023.bin?v=7'),
                                       await S.physical('./config.json'), (await S.response('/data/hex/h8/v/tiny.bin?v=x#frag')).status]""")
        hit = [e for e in log[n1:] if e[0] == f"/data-kapoc/{phys(keys, 'config.json')}"]
        check("?v= dropped for the crypto, kept on the physical URL", r[0] == json.loads(plain["config.json"]) and hit and hit[0][1] == "v=abc123",
              f"GET {hit[0][0]}?{hit[0][1]}" if hit else "no request")
        check("physical() == Python's names (query kept)", r[1] == f"../data-kapoc/{phys(keys, BIG)}?v=7" and r[2] == f"../data-kapoc/{phys(keys, 'config.json')}"
              and r[3] == 200, r[1])

        # random unaligned ranges, concurrently (as hexstore fetches chunks)
        rnd = random.Random(11)
        cases = []
        for _ in range(50):
            rel = BIG if rnd.random() < 0.7 else IDX
            T = len(plain[rel])
            s = rnd.randrange(T - 1)
            if s % 16 == 0:
                s += rnd.randrange(1, 16)
            s = min(s, T - 1)
            ln = rnd.choice([1, 7, 15, 16, 17, 33, rnd.randrange(1, 4000), rnd.randrange(1, 40_000)])
            cases.append([rel + "?v=t1", f"bytes={s}-{s + ln - 1}"])
        n2 = len(log)
        RANGE_JS = """async (cases) => Promise.all(cases.map(async ([p, rng, asHeaders]) => {
            const init = { headers: asHeaders ? new Headers({ Range: rng }) : { Range: rng } };
            const r = await S.response(p, init);
            const b = new Uint8Array(await r.arrayBuffer());
            const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
            return { status: r.status, cr: r.headers.get('Content-Range'), len: b.length, sha: h };
        }))"""
        t0 = time.perf_counter()
        r = pg.evaluate(RANGE_JS, cases)
        dt = time.perf_counter() - t0

        def compare(cases, got):
            bad = []
            for (pth, rng, *_), g in zip(cases, got):
                st, cr, body = expect_range(plain[pth.split("?")[0]], rng)
                if g["status"] != st or (st == 206 and (g["cr"] != cr or g["sha"] != sha(body) or g["len"] != len(body))):
                    bad.append((pth, rng, g, st, cr))
            return bad

        bad = compare(cases, r)
        check("50 random unaligned .bin ranges: 206, Content-Range, bytes == Python", not bad and len(cases) == 50,
              f"{len(cases) - len(bad)}/{len(cases)} in {dt * 1000:.0f} ms" + (f"; first bad {bad[0]}" if bad else ""))
        sent = [e for e in log[n2:] if e[0].startswith("/data-kapoc/x/")]
        check("server saw only 16-byte-aligned range starts, all answered 206",
              len(sent) == 50 and all(e[3] == 206 and int(re.match(r"bytes=(\d+)-", e[2]).group(1)) % 16 == 0 for e in sent))

        T = len(plain[BIG])
        edges = [[BIG, "bytes=0-0"], [BIG, "bytes=15-16"], [BIG, "bytes=16-31"], [BIG, f"bytes={T - 1}-{T - 1}"],
                 [BIG, f"bytes={T - 3}-{T + 100}"], [BIG, f"bytes={T - 10}-"], [BIG, "bytes=-7"], [BIG, f"bytes=-{T + 50}"],
                 [BIG, f"bytes={T}-{T + 5}"], [BIG, f"bytes={T + 5}-{T + 9}"], [BIG, "bytes=100-199", True],
                 ["data/hex/h8/v/tiny.bin", "bytes=1-3"], ["data/hex/h8/v/tiny.bin", "bytes=2-"], ["data/hex/h8/v/tiny.bin", "bytes=-2"],
                 ["data/hex/h8/v/tiny.bin", "bytes=5-6"], ["data/hex/h8/v/empty.bin", "bytes=0-1"],
                 ["config.json", "bytes=3-10"], ["config.json", "bytes=-5"], ["config.json", f"bytes={len(plain['config.json'])}-"],
                 ["data/units.json?v=2", "bytes=1000-", True]]
        r = pg.evaluate(RANGE_JS, edges)
        bad = compare(edges, r)
        check("edge ranges (first/last byte, past the end, open, suffix, 416, tiny, empty, Range on .json, Headers object)",
              not bad, f"{len(edges) - len(bad)}/{len(edges)}" + (f"; bad {bad}" if bad else ""))

        # server without Range support: whole file, 200 (hexstore keeps it)
        r = pg.evaluate("""async ([env, p]) => {
            const s = await C.restore('../norange/', env);
            const r = await s.response(p, { headers: { Range: 'bytes=1001-2000' } });
            const b = new Uint8Array(await r.arrayBuffer());
            return { status: r.status, len: b.length, sha: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('') };
        }""", [ENV, BIG])
        check("server ignoring Range: 200 with the whole, checked file", r["status"] == 200 and r["sha"] == sha(plain[BIG]), f"{r['len']} bytes")

        # missing files
        n3 = len(log)
        r = pg.evaluate("""async () => {
            const a = await S.response('data/nope.json?v=1');
            const b = await S.response('data/hex/h8/v/nope.bin', { headers: { Range: 'bytes=0-9' } });
            let j; try { await S.json('data/nope.json'); j = 'resolved'; } catch (e) { j = e.message; }
            return [a.status, a.ok, b.status, j];
        }""")
        bin_req = [e for e in log[n3:] if e[0].endswith(".bin")]
        check("missing files: 404 Response (a .bin not in ivs.json without a request); json() rejects",
              r[:3] == [404, False, 404] and r[3].startswith("404") and not bin_req, str(r))

        # tampered copy
        r = pg.evaluate("""async ([env, big]) => {
            const s = await C.restore('../tampered/', env);
            const m = async (f) => { try { await f(); return 'resolved'; } catch (e) { return e.message; } };
            const rr = await s.response(big, { headers: { Range: 'bytes=4990-5009' } });
            return [await m(() => s.json('config.json')), await m(() => s.response(big)), rr.status, Array.from(new Uint8Array(await rr.arrayBuffer()))];
        }""", [ENV, BIG])
        exp = plain[BIG][4990:5010]
        check("tampered GCM file: json() rejects 'decrypt-failed: config.json'", r[0] == "decrypt-failed: config.json", r[0])
        check("tampered .bin, whole read: rejects (nonce check)", r[1] == f"decrypt-failed: {BIG}", r[1])
        check("tampered .bin, range read: 206, only the flipped byte differs (CTR ranges are not authenticated)",
              r[2] == 206 and [i for i in range(20) if r[3][i] != exp[i]] == [10])

        # reload: restore from sessionStorage
        pg.reload()
        pg.evaluate(LOAD)
        r = pg.evaluate("""async ([env]) => {
            const t = performance.now();
            const s = await C.restore('../data-kapoc/', env);
            const ms = performance.now() - t;
            return { ok: !!s, ms, cfg: s && (await s.json('config.json')).scope_name };
        }""", [ENV])
        timings["restore_ms"] = r["ms"]
        check("after a reload: restore() from sessionStorage, no passphrase", r["ok"] and r["cfg"] == "Karnataka", f"{r['ms']:.0f} ms")

        # stale or junk stored keys
        r = pg.evaluate("""async ([env]) => {
            const junk = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(96))));
            sessionStorage.setItem('ihx.k.' + env, junk);
            const a = await C.restore('../data-kapoc/', env);
            const left = sessionStorage.getItem('ihx.k.' + env);
            sessionStorage.setItem('ihx.k.' + env, 'not base64 !!');
            const b = await C.restore('../data-kapoc/', env);
            return [a, left, b, sessionStorage.getItem('ihx.k.' + env)];
        }""", [ENV])
        check("keys that no longer open the data: restore() null and forgotten", r == [None, None, None, None])

        # remember on this device: localStorage, shared with a new tab; forget()
        ctx2 = b.new_context()
        p1 = ctx2.new_page()
        p1.goto(page_url)
        p1.evaluate(LOAD)
        r = p1.evaluate("""async ([pw, env]) => {
            const none = await C.restore('../data-kapoc/', env);
            await C.unlock('../data-kapoc/', env, pw, { remember: true });
            return [none, Object.keys(sessionStorage), Object.keys(localStorage)];
        }""", [PW, ENV])
        check("fresh browser: restore() null; remember puts the keys in localStorage only", r == [None, [], [f"ihx.k.{ENV}"]], str(r))
        p2 = ctx2.new_page()
        p2.goto(page_url)
        p2.evaluate(LOAD)
        r = p2.evaluate("""async ([env]) => {
            const s = await C.restore('../data-kapoc/', env);
            const ok = !!s && (await s.json('data/detail/ac/12.json')).id === 12;
            C.forget(env);
            return [ok, Object.keys(sessionStorage), Object.keys(localStorage), await C.restore('../data-kapoc/', env)];
        }""", [ENV])
        check("a new tab restores from localStorage; forget() clears it", r == [True, [], [], None], str(r))
        pg.evaluate("async ([env, pw]) => { await C.unlock('../data-kapoc/', env, pw); return 1; }", [ENV, PW])
        r = pg.evaluate("async ([env]) => { C.forget(env); return [Object.keys(sessionStorage), await C.restore('../data-kapoc/', env)]; }", [ENV])
        check("forget() clears sessionStorage too", r == [[], None])
        ctx2.close()

        # what the KDF costs: PBKDF2 for 96 bytes (three 600k-iteration blocks) vs 32 bytes + HKDF (this format)
        r = pg.evaluate("""async () => {
            const pw = await crypto.subtle.importKey('raw', new TextEncoder().encode('benchmark'), 'PBKDF2', false, ['deriveBits']);
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const time = async (bits) => { const t = performance.now(); await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, pw, bits); return performance.now() - t; };
            const out = { b96: [], b32: [] };
            for (let i = 0; i < 2; i++) { out.b96.push(await time(768)); out.b32.push(await time(256)); }
            return out;
        }""")
        timings["pbkdf2_96_ms"], timings["pbkdf2_32_ms"] = r["b96"], r["b32"]
        check("KDF timing measured (PBKDF2 600k: 96 bytes vs 32 bytes)", True,
              f"96 B: {', '.join(f'{x:.0f}' for x in r['b96'])} ms; 32 B: {', '.join(f'{x:.0f}' for x in r['b32'])} ms")
        check("no page errors", not errors, "; ".join(errors[:3]))
        b.close()
    srv.shutdown()
    return timings


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", help="scratch folder (the test uses <dir>/work, recreated each run)")
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    base = Path(a.dir) if a.dir else Path(tempfile.mkdtemp(prefix="crypt_test_"))
    work = base / "work"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    src, dst = work / "src", work / "data-kapoc"
    plain = make_src(src)
    print(f"sample tree: {len(plain)} files, {sum(map(len, plain.values())):,} bytes in {src}")
    keys, t_unlock_py = python_tests(work, src, dst, plain)
    timings = {} if a.no_browser else browser_tests(work, dst, plain, keys)
    n_ok = sum(ok for _, ok in RESULTS)
    print(f"\n{n_ok}/{len(RESULTS)} checks passed" + ("" if n_ok == len(RESULTS) else f"; FAILED: {[n for n, ok in RESULTS if not ok]}"))
    print(f"Python unlock (PBKDF2 600k + HKDF + check): {t_unlock_py * 1000:.0f} ms")
    if timings:
        u = sorted(timings["unlock_ms"])
        print(f"Chrome unlock (key.json + KDF + check + ivs.json): {', '.join(f'{x:.0f}' for x in timings['unlock_ms'])} ms "
              f"(median {u[len(u) // 2]:.0f}); restore {timings['restore_ms']:.0f} ms")
    sys.exit(0 if n_ok == len(RESULTS) else 1)


if __name__ == "__main__":
    main()
