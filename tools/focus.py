"""Which elections a check run verifies fully (owner, 30 Nov 2026: check what changed, sample the rest).

INDIAHEX_FOCUS, set by the round runner from the files that differ from the live site:
  unset or "all"  every election, as before (also whenever code changed)
  "none" or keys  the listed election keys (e.g. mh_ge2009,tn_ae2016) in full, plus about one in five of the others,
                  rotating daily, so every election is still re-checked every few days.
"""
import datetime
import hashlib
import os

_raw = os.environ.get("INDIAHEX_FOCUS", "all").strip()
ALL = _raw in ("", "all")
KEYS = set() if ALL or _raw == "none" else {k.strip() for k in _raw.split(",") if k.strip()}
_DAY = datetime.date.today().isoformat()


def sampled(key):
    return int(hashlib.md5(f"{_DAY}:{key}".encode()).hexdigest(), 16) % 5 == 0


def want(key):
    """True when this run checks the election `key` (e.g. mh_ae2019)."""
    return ALL or key in KEYS or sampled(key)


def want_year(prefix, year):
    """The same for a dataset prefix (mh_ae or mh_ae_) and a year."""
    return want(prefix.rstrip("_") + str(year))


def pick(items, key=lambda x: x.key):
    return [x for x in items if want(key(x))]


def note():
    return "checks: every election" if ALL else f"checks: {len(KEYS)} changed elections in full + a daily sample of the rest"
