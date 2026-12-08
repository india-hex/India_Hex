"""Encryption at rest for a team-only data environment (format ihx-enc-1; reader: site/js/data/crypt.js).

A plaintext env tree (laid out like site/: config.json, data/...) becomes a static folder that GitHub Pages
serves as is and the browser decrypts with the team passphrase:

  key.json        the only plaintext file: format, KDF, iterations, salt, and a check value for the passphrase
  x/<name><ext>   every file, encrypted; name = hex(HMAC(K_mac, "name\\0" + logical path))[:24], ext .json/.bin
  .nojekyll, README.md ("Static data files.")

Keys: PBKDF2-HMAC-SHA256 (600,000 iterations, 16-byte salt) gives a 32-byte master key, and HKDF-SHA256
(no salt, info "ihx-enc-1 keys") expands it to 96 bytes: K_gcm (0-31), K_ctr (32-63), K_mac (64-95).
  (PBKDF2 asked directly for 96 bytes would run its 600,000 iterations three times, once per 32-byte block,
  while a guesser needs only the first block, K_gcm, to test a passphrase against `check`: three times the
  unlock time for no extra strength.)
check = IV || AES-256-GCM(K_gcm, IV, "ihx-check", aad="key.json"), IV = HMAC(K_mac, "check\\0")[:12].

Files read whole (everything except .bin; the plaintext gzip-compressed first when that is smaller, see _pack):
  IV(12) || AES-256-GCM(K_gcm, IV, plaintext, aad=UTF-8 logical path)
  IV = HMAC(K_mac, "gcm\\0" + path + "\\0" + sha256(plaintext))[:12]
Range-read files (.bin): AES-256-CTR(K_ctr), same length as the plaintext;
  counter block = nonce8 || uint64_be(byte offset // 16)
  nonce8 = HMAC(K_mac, "ctr\\0" + path + "\\0" + sha256(plaintext))[:8]
ivs.json (path -> b64 nonce8, every .bin) and files.json (path -> plaintext size, every file) are logical
files at the root, stored as GCM files like the rest.

Every IV and nonce is a keyed hash of the path and the content, so an unchanged file encrypts to the same
bytes (the salt is kept across rebuilds) and a rebuild rewrites only what changed. Because nonce8 commits to
the whole plaintext, a whole-file read of a .bin is checked too; a byte range of a .bin is not authenticated.
The passphrase and the keys are never written anywhere.

  python -m pipeline.crypt encrypt <src> <dst> --pass-file <file> [--rekey]
  python -m pipeline.crypt verify <dst> --pass-file <file>
  (or python -I pipeline/crypt.py ...: the module needs only the standard library and `cryptography`)
"""
import argparse
import base64
import hashlib
import hmac
import gzip
import json
import os
import sys
import unicodedata
from pathlib import Path, PurePosixPath
from typing import NamedTuple

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

FORMAT = "ihx-enc-1"
KDF = "PBKDF2-SHA256+HKDF-SHA256"
ITERATIONS = 600_000
SALT_BYTES = 16
HKDF_INFO = b"ihx-enc-1 keys"
CHECK = b"ihx-check"
KEY_FILE, IVS, FILES = "key.json", "ivs.json", "files.json"
README = b"Static data files.\n"
EXTS = (".json", ".bin")
GCM_OVERHEAD = 28  # IV 12 + tag 16


class BadPassphrase(ValueError):
    """The passphrase does not open this tree (or key.json was altered)."""


class Tampered(ValueError):
    """An encrypted file does not decrypt to what was written: altered, truncated, swapped or stale."""


class Keys(NamedTuple):
    k_gcm: bytes
    k_ctr: bytes
    k_mac: bytes

    def __repr__(self):  # keep key bytes out of logs and tracebacks
        return "Keys(<hidden>)"


# ---- primitives ------------------------------------------------------------------------------------------
def b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def unb64(s: str) -> bytes:
    return base64.b64decode(s, validate=True)


def normalise(passphrase: str) -> str:
    """NFC, without surrounding spaces, tabs or line breaks (crypt.js does the same)."""
    p = unicodedata.normalize("NFC", passphrase).strip(" \t\r\n")
    if not p:
        raise ValueError("empty passphrase")
    return p


def derive(passphrase: str, salt: bytes, iters: int = ITERATIONS) -> Keys:
    """(k_gcm, k_ctr, k_mac) from the passphrase: PBKDF2-HMAC-SHA256 to 32 bytes, HKDF-SHA256 to 96."""
    master = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iters).derive(
        normalise(passphrase).encode("utf-8"))
    okm = HKDF(algorithm=hashes.SHA256(), length=96, salt=None, info=HKDF_INFO).derive(master)
    return Keys(okm[:32], okm[32:64], okm[64:])


def _mac(keys: Keys, *parts: bytes) -> bytes:
    return hmac.new(keys.k_mac, b"".join(parts), hashlib.sha256).digest()


def clean_path(logical: str) -> str:
    """Logical path as the crypto sees it: forward slashes, no leading ./ or /, no ?query or #fragment."""
    p = logical.replace("\\", "/").split("?", 1)[0].split("#", 1)[0]
    while p.startswith("./") or p.startswith("/"):
        p = p[2:] if p.startswith("./") else p[1:]
    if not p or "\0" in p:
        raise ValueError(f"bad logical path {logical!r}")
    return p


def physical_name(keys: Keys, logical: str) -> str:
    """x/ file name of a logical path: 24 hex characters plus its extension."""
    logical = clean_path(logical)
    return _mac(keys, b"name\0", logical.encode("utf-8")).hex()[:24] + PurePosixPath(logical).suffix


def _gcm_seal(keys: Keys, logical: str, pt: bytes) -> bytes:
    path = logical.encode("utf-8")
    iv = _mac(keys, b"gcm\0", path, b"\0", hashlib.sha256(pt).digest())[:12]
    return iv + AESGCM(keys.k_gcm).encrypt(iv, pt, path)


def _pack(pt: bytes) -> bytes:
    """gzip a whole-file plaintext when that saves space (ciphertext cannot be compressed on the way, so a 1.8 MB
    boundary file would travel whole). mtime=0 keeps the bytes, and so the file, the same for the same input.
    crypt.js inflate() and Tree.read unpack it: JSON never starts with the gzip magic 1f 8b."""
    z = gzip.compress(pt, compresslevel=9, mtime=0)
    return z if len(z) < len(pt) else pt


def _unpack(pt: bytes) -> bytes:
    return gzip.decompress(pt) if pt[:2] == b"\x1f\x8b" else pt


def _gcm_open(keys: Keys, logical: str, blob: bytes) -> bytes:
    if len(blob) < GCM_OVERHEAD:
        raise Tampered(f"{logical}: too short")
    try:
        return AESGCM(keys.k_gcm).decrypt(blob[:12], blob[12:], logical.encode("utf-8"))
    except InvalidTag:
        raise Tampered(f"{logical}: authentication failed") from None


def _nonce(keys: Keys, logical: str, pt: bytes) -> bytes:
    return _mac(keys, b"ctr\0", logical.encode("utf-8"), b"\0", hashlib.sha256(pt).digest())[:8]


def _ctr(keys: Keys, nonce8: bytes, block: int, data: bytes) -> bytes:
    """AES-256-CTR from counter block nonce8 || uint64_be(block) (encrypt and decrypt are the same)."""
    c = Cipher(algorithms.AES(keys.k_ctr), modes.CTR(nonce8 + block.to_bytes(8, "big"))).encryptor()
    return c.update(data) + c.finalize()


def _check_value(keys: Keys) -> bytes:
    iv = _mac(keys, b"check\0")[:12]
    return iv + AESGCM(keys.k_gcm).encrypt(iv, CHECK, KEY_FILE.encode())


def _check_ok(keys: Keys, check: bytes) -> bool:
    try:
        return AESGCM(keys.k_gcm).decrypt(check[:12], check[12:], KEY_FILE.encode()) == CHECK
    except (InvalidTag, ValueError):
        return False


def _dumps(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


# ---- key.json --------------------------------------------------------------------------------------------
def read_key_json(dst_dir) -> dict:
    kj = json.loads((Path(dst_dir) / KEY_FILE).read_text(encoding="utf-8"))
    if kj.get("format") != FORMAT or kj.get("kdf") != KDF:
        raise ValueError(f"{Path(dst_dir) / KEY_FILE}: format {kj.get('format')!r} / kdf {kj.get('kdf')!r}, "
                         f"expected {FORMAT!r} / {KDF!r}")
    return kj


def unlock(dst_dir, passphrase: str) -> Keys:
    """The tree's keys, after checking the passphrase against key.json; BadPassphrase if it does not match."""
    kj = read_key_json(dst_dir)
    keys = derive(passphrase, unb64(kj["salt"]), int(kj["iter"]))
    if not _check_ok(keys, unb64(kj["check"])):
        raise BadPassphrase(f"the passphrase does not open {Path(dst_dir)}")
    return keys


def _key_json_bytes(salt: bytes, iters: int, keys: Keys) -> bytes:
    return (json.dumps({"format": FORMAT, "kdf": KDF, "iter": iters, "salt": b64(salt),
                        "check": b64(_check_value(keys))}, separators=(",", ":")) + "\n").encode("ascii")


# ---- writing ---------------------------------------------------------------------------------------------
def _sources(src: Path) -> dict:
    """logical path -> file, sorted; every file must be .json or .bin, and none may take a reserved name."""
    out, bad = {}, []
    for p in sorted(src.rglob("*")):
        if p.is_file():
            rel = p.relative_to(src).as_posix()
            if p.suffix in EXTS:
                out[rel] = p
            else:
                bad.append(rel)
    if bad:
        raise ValueError(f"only {' and '.join(EXTS)} files can be encrypted; found {', '.join(bad[:10])}"
                         + (f" and {len(bad) - 10} more" if len(bad) > 10 else ""))
    reserved = sorted({KEY_FILE, IVS, FILES} & out.keys())
    if reserved:
        raise ValueError(f"{src}: {', '.join(reserved)} at the root is reserved by {FORMAT}")
    if not out:
        raise ValueError(f"{src}: no files to encrypt")
    return out


class _Writer:
    """Writes files only when their bytes change (atomically, via a temporary file in x/), and counts."""

    def __init__(self, dst: Path):
        self.dst, self.xdir = dst, dst / "x"
        self.s = {"written": 0, "unchanged": 0, "removed": 0,
                  "bytes_written": 0, "bytes_unchanged": 0, "bytes_removed": 0, "changed": []}

    def put(self, rel: str, data: bytes, label: str):
        path = self.dst / rel
        if path.is_file() and path.stat().st_size == len(data) and path.read_bytes() == data:
            self.s["unchanged"] += 1
            self.s["bytes_unchanged"] += len(data)
            return
        self.xdir.mkdir(parents=True, exist_ok=True)
        tmp = self.xdir / f".{path.name}.tmp"  # under x/, so a crash leaves nothing a rebuild won't remove
        tmp.write_bytes(data)
        os.replace(tmp, path)
        self.s["written"] += 1
        self.s["bytes_written"] += len(data)
        self.s["changed"].append(label)

    def prune(self, keep: set):
        """Delete every file under x/ that is not in `keep` (x/-relative names), then empty folders there."""
        if not self.xdir.is_dir():
            return
        for p in sorted(self.xdir.rglob("*"), key=lambda q: len(q.parts), reverse=True):
            if p.is_file() and p.relative_to(self.xdir).as_posix() not in keep:
                self.s["removed"] += 1
                self.s["bytes_removed"] += p.stat().st_size
                p.unlink()
            elif p.is_dir() and not any(p.iterdir()):
                p.rmdir()


def _open_or_new_keys(dst: Path, passphrase: str, iters: int, rekey: bool):
    """(salt, keys, new): the salt and keys of the existing tree in dst, or fresh ones for a new tree."""
    if (dst / KEY_FILE).is_file() and not rekey:
        kj = read_key_json(dst)
        if int(kj["iter"]) != iters:
            raise ValueError(f"{dst / KEY_FILE} uses {kj['iter']} iterations, not {iters}; pass rekey=True "
                             "(--rekey) to re-encrypt the whole tree with a new salt")
        keys = derive(passphrase, unb64(kj["salt"]), iters)
        if not _check_ok(keys, unb64(kj["check"])):
            raise BadPassphrase(f"the passphrase does not open the existing tree in {dst}; nothing was written. "
                                "Pass rekey=True (--rekey) only to change the passphrase on purpose")
        return unb64(kj["salt"]), keys, False
    if not (dst / KEY_FILE).is_file() and dst.is_dir():
        foreign = sorted(p.name for p in dst.iterdir() if p.name not in {".git", ".nojekyll", "README.md", "x"})
        if foreign:
            raise ValueError(f"{dst} holds other files ({', '.join(foreign[:5])}) and no {KEY_FILE}: "
                             "refusing to write an encrypted tree there")
    salt = os.urandom(SALT_BYTES)
    return salt, derive(passphrase, salt, iters), True


def encrypt_tree(src_dir, dst_dir, passphrase: str, iters: int = ITERATIONS, rekey: bool = False) -> dict:
    """
    Encrypt every file of src_dir into dst_dir (format ihx-enc-1), which this function owns: it writes key.json,
    .nojekyll, README.md and x/*, rewrites only files whose bytes change, and deletes stale files under x/ (and
    nothing outside x/). The salt of an existing dst/key.json is kept, so unchanged files keep their bytes; a
    passphrase that does not open the existing tree raises BadPassphrase unless rekey=True (new salt, new keys,
    every file rewritten). Returns counts and bytes: files, bytes_plain, written / unchanged / removed (with
    bytes_*), changed (what was rewritten), new, rekeyed.
    """
    src, dst = Path(src_dir).resolve(), Path(dst_dir).resolve()
    if src == dst or src in dst.parents or dst in src.parents:
        raise ValueError(f"source {src} and destination {dst} must not contain each other")
    files = _sources(src)
    salt, keys, new = _open_or_new_keys(dst, passphrase, iters, rekey)

    dst.mkdir(parents=True, exist_ok=True)
    w = _Writer(dst)
    keep, ivs, sizes, total = set(), {}, {}, 0
    names = {}
    for logical, path in files.items():
        pt = path.read_bytes()
        sizes[logical] = len(pt)
        total += len(pt)
        if logical.endswith(".bin"):
            nonce = _nonce(keys, logical, pt)
            ivs[logical] = b64(nonce)
            blob = _ctr(keys, nonce, 0, pt)
        else:
            blob = _gcm_seal(keys, logical, _pack(pt))
        name = physical_name(keys, logical)
        if name in names:  # 96-bit names: never in practice, but a clash would overwrite a file silently
            raise RuntimeError(f"physical name clash: {logical} and {names[name]}")
        names[name] = logical
        keep.add(name)
        w.put(f"x/{name}", blob, logical)
    for logical, obj in ((IVS, ivs), (FILES, sizes)):
        name = physical_name(keys, logical)
        keep.add(name)
        w.put(f"x/{name}", _gcm_seal(keys, logical, _dumps(obj)), logical)
    w.put(KEY_FILE, _key_json_bytes(salt, iters, keys), KEY_FILE)
    w.put(".nojekyll", b"", ".nojekyll")
    w.put("README.md", README, "README.md")
    w.prune(keep)
    return {"files": len(files), "bytes_plain": total, **w.s, "new": new, "rekeyed": bool(rekey)}


# ---- reading ---------------------------------------------------------------------------------------------
class Tree:
    """An encrypted tree opened with the passphrase (or its Keys): whole files and byte ranges, decrypted."""

    def __init__(self, dst_dir, passphrase):
        self.dst = Path(dst_dir)
        self.keys = passphrase if isinstance(passphrase, Keys) else unlock(self.dst, passphrase)
        self._ivs = self._files = None

    def path(self, logical: str) -> Path:
        return self.dst / "x" / physical_name(self.keys, logical)

    @property
    def ivs(self) -> dict:
        if self._ivs is None:
            self._ivs = json.loads(_gcm_open(self.keys, IVS, self.path(IVS).read_bytes()))
        return self._ivs

    @property
    def files(self) -> dict:
        """logical path -> plaintext size."""
        if self._files is None:
            self._files = json.loads(_gcm_open(self.keys, FILES, self.path(FILES).read_bytes()))
        return self._files

    def _nonce_of(self, logical: str) -> bytes:
        if logical not in self.ivs:
            raise FileNotFoundError(f"{logical}: not in {IVS}")
        return unb64(self.ivs[logical])

    def read(self, logical: str) -> bytes:
        """The whole plaintext; Tampered if it is not what was encrypted (GCM tag, or the .bin nonce check)."""
        logical = clean_path(logical)
        if not logical.endswith(".bin"):
            return _unpack(_gcm_open(self.keys, logical, self.path(logical).read_bytes()))
        nonce = self._nonce_of(logical)
        pt = _ctr(self.keys, nonce, 0, self.path(logical).read_bytes())
        if not hmac.compare_digest(_nonce(self.keys, logical, pt), nonce):
            raise Tampered(f"{logical}: content does not match its nonce")
        return pt

    def read_range(self, logical: str, start: int, stop: int) -> bytes:
        """
        Plaintext bytes [start, stop) (clamped to the file), reading and decrypting from the 16-byte block that
        holds `start`, as crypt.js does for Range requests. Not authenticated for .bin files.
        """
        logical = clean_path(logical)
        if not logical.endswith(".bin"):
            return self.read(logical)[max(0, start):max(0, stop)]
        nonce, p = self._nonce_of(logical), self.path(logical)
        start, stop = max(0, start), min(stop, p.stat().st_size)
        if start >= stop:
            return b""
        a = start - start % 16
        with open(p, "rb") as f:
            f.seek(a)
            ct = f.read(stop - a)
        return _ctr(self.keys, nonce, a // 16, ct)[start - a:]


def decrypt_file(dst_dir, logical_path: str, passphrase) -> bytes:
    """One file's plaintext. `passphrase` may also be the Keys from unlock(), to skip the key derivation."""
    return Tree(dst_dir, passphrase).read(logical_path)


def decrypt_range(dst_dir, logical_path: str, start: int, stop: int, passphrase) -> bytes:
    """Plaintext bytes [start, stop) of one file (see Tree.read_range)."""
    return Tree(dst_dir, passphrase).read_range(logical_path, start, stop)


def check_tree(dst_dir, passphrase) -> dict:
    """
    Decrypt and check every file of the tree: each listed file is present, authentic and of its listed size;
    every .bin has a nonce; nothing stray sits in x/; .nojekyll and README.md exist. BadPassphrase if the
    passphrase does not open it. Returns {ok, files, bytes, problems}.
    """
    t, dst = Tree(dst_dir, passphrase), Path(dst_dir)
    problems, total = [], 0
    try:
        files, ivs = t.files, t.ivs
    except (OSError, Tampered, ValueError) as e:
        return {"ok": False, "files": 0, "bytes": 0, "problems": [f"index: {e}"]}
    keep = {physical_name(t.keys, IVS), physical_name(t.keys, FILES)}
    for logical, size in sorted(files.items()):
        keep.add(physical_name(t.keys, logical))
        try:
            n = len(t.read(logical))
            total += n
            if n != size:
                problems.append(f"{logical}: {n} bytes, listed as {size}")
        except FileNotFoundError as e:
            problems.append(f"{logical}: missing ({e})")
        except Tampered as e:
            problems.append(str(e))
    problems += [f"{p}: in {IVS} but not in {FILES}" for p in sorted(set(ivs) - set(files))]
    xdir = dst / "x"
    if xdir.is_dir():
        problems += [f"x/{p.relative_to(xdir).as_posix()}: stray file" for p in sorted(xdir.rglob("*"))
                     if p.is_file() and p.relative_to(xdir).as_posix() not in keep]
    problems += [f"{n}: missing" for n in (".nojekyll", "README.md") if not (dst / n).is_file()]
    return {"ok": not problems, "files": len(files), "bytes": total, "problems": problems}


# ---- command line ----------------------------------------------------------------------------------------
def read_pass_file(path) -> str:
    return normalise(Path(path).read_text(encoding="utf-8-sig"))


def _mb(n: int) -> str:
    return f"{n / 1e6:.2f} MB"


def main(argv=None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except AttributeError:
            pass
    ap = argparse.ArgumentParser(prog="python -m pipeline.crypt", description=f"Encrypted data trees ({FORMAT}).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("encrypt", help="encrypt a plaintext env tree into a deploy folder")
    e.add_argument("src")
    e.add_argument("dst")
    e.add_argument("--pass-file", required=True, help="file holding the passphrase (first and last spaces dropped)")
    e.add_argument("--iter", type=int, default=ITERATIONS, help=f"PBKDF2 iterations for a new tree ({ITERATIONS})")
    e.add_argument("--rekey", action="store_true", help="new salt and keys (to change the passphrase)")
    v = sub.add_parser("verify", help="decrypt and check every file of a deploy folder")
    v.add_argument("dst")
    v.add_argument("--pass-file", required=True)
    a = ap.parse_args(argv)
    try:
        passphrase = read_pass_file(a.pass_file)
        if a.cmd == "encrypt":
            s = encrypt_tree(a.src, a.dst, passphrase, iters=a.iter, rekey=a.rekey)
            print(f"{FORMAT}: {s['files']} files ({_mb(s['bytes_plain'])}) -> {a.dst}"
                  f"{' (new tree)' if s['new'] else ''}{' (rekeyed)' if s['rekeyed'] else ''}")
            print(f"  written {s['written']} ({_mb(s['bytes_written'])}), unchanged {s['unchanged']} "
                  f"({_mb(s['bytes_unchanged'])}), removed {s['removed']} ({_mb(s['bytes_removed'])})")
            for c in s["changed"][:40]:
                print(f"  ~ {c}")
            if len(s["changed"]) > 40:
                print(f"  ~ ... and {len(s['changed']) - 40} more")
            return 0
        r = check_tree(a.dst, passphrase)
        verdict = "OK" if r["ok"] else f"{len(r['problems'])} problems"
        print(f"{FORMAT}: {r['files']} files ({_mb(r['bytes'])}) in {a.dst}: {verdict}")
        for p in r["problems"]:
            print(f"  ! {p}")
        return 0 if r["ok"] else 1
    except (BadPassphrase, ValueError, OSError) as x:
        print(f"error: {x}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
