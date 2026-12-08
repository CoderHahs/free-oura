"""Load Oura export CSVs into SQLite. Every write is an upsert, so re-runs are safe.

Every CSV row lands in raw_rows. Files that map to a known Oura data type also
fill the per-day `daily` table the dashboard reads.
"""
import csv
import hashlib
import io
import json
import logging
import re
import sqlite3
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from . import paths
from .download import extract_zip

log = logging.getLogger("oura.import")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")
RAW_ROW_LIMIT = 50_000

SCHEMA = """
CREATE TABLE IF NOT EXISTS raw_rows (
  source TEXT NOT NULL, key TEXT NOT NULL, day TEXT, data TEXT NOT NULL,
  PRIMARY KEY (source, key)
);
CREATE TABLE IF NOT EXISTS daily (
  day TEXT PRIMARY KEY,
  readiness_score INTEGER, sleep_score INTEGER, activity_score INTEGER,
  steps INTEGER, active_calories INTEGER, total_calories INTEGER,
  resting_hr REAL, hrv REAL, avg_hr REAL,
  temp_dev REAL, temp_trend_dev REAL,
  total_sleep_s INTEGER, deep_s INTEGER, light_s INTEGER, rem_s INTEGER, awake_s INTEGER,
  efficiency INTEGER, latency_s INTEGER, bedtime_start TEXT, bedtime_end TEXT, hypnogram TEXT,
  readiness_contrib TEXT, sleep_contrib TEXT, activity_contrib TEXT
);
CREATE TABLE IF NOT EXISTS imports (
  file TEXT PRIMARY KEY, sha256 TEXT, kind TEXT, rows INTEGER, imported_at TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"""

DAILY_COLS = [
    "readiness_score", "sleep_score", "activity_score", "steps", "active_calories",
    "total_calories", "resting_hr", "hrv", "avg_hr", "temp_dev", "temp_trend_dev",
    "total_sleep_s", "deep_s", "light_s", "rem_s", "awake_s", "efficiency", "latency_s",
    "bedtime_start", "bedtime_end", "hypnogram", "readiness_contrib", "sleep_contrib",
    "activity_contrib",
]


def connect(db: Path = None) -> sqlite3.Connection:
    con = sqlite3.connect(db or paths.DB)
    con.executescript(SCHEMA)
    return con


KINDS = {
    "dailyreadiness": "readiness",
    "dailysleep": "daily_sleep",
    "dailyactivity": "activity",
    "sleepmodel": "sleep_period",
}
SKIP_DIRS = {"Subscriptions", "Partner Event Store"}


def classify(name: str) -> str:
    n = re.sub(r"[^a-z]", "", Path(name).stem.lower())
    if n in KINDS:
        return KINDS[n]
    if "heartrate" in n:
        return "heartrate"
    return "other"


def _norm(k: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (k or "").strip().lower()).strip("_")


def _num(v):
    if v is None:
        return None
    s = str(v).strip()
    if s == "" or s.lower() in ("null", "none", "nan"):
        return None
    try:
        f = float(s)
    except ValueError:
        return None
    return int(f) if f.is_integer() else f


def _int(v):
    n = _num(v)
    return None if n is None else int(round(n))


def _jsonish(v):
    if v is None or str(v).strip() in ("", "null"):
        return None
    s = str(v).strip()
    for cand in (s, s.replace("'", '"').replace("None", "null")):
        try:
            return json.loads(cand)
        except ValueError:
            continue
    return None


def _day(row: dict):
    for k in ("day", "date", "summary_date"):
        v = row.get(k)
        if v and DAY_RE.match(v):
            return v[:10]
    for k in ("bedtime_end", "timestamp"):
        v = row.get(k)
        if v and DAY_RE.match(v):
            return v[:10]
    return None


def read_csv(path: Path) -> list[dict]:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    first = text.splitlines()[0] if text else ""
    delim = max([",", ";", "\t"], key=first.count)
    reader = csv.DictReader(io.StringIO(text), delimiter=delim)
    return [{_norm(k): v for k, v in r.items() if k is not None} for r in reader]


def _contrib(v):
    j = _jsonish(v)
    return json.dumps(j) if isinstance(j, dict) else None


def _from_readiness(r):
    return {
        "readiness_score": _int(r.get("score")),
        "temp_dev": _num(r.get("temperature_deviation")),
        "temp_trend_dev": _num(r.get("temperature_trend_deviation")),
        "readiness_contrib": _contrib(r.get("contributors")),
    }


def _from_daily_sleep(r):
    return {"sleep_score": _int(r.get("score")), "sleep_contrib": _contrib(r.get("contributors"))}


def _from_activity(r):
    return {
        "activity_score": _int(r.get("score")),
        "steps": _int(r.get("steps")),
        "active_calories": _int(r.get("active_calories")),
        "total_calories": _int(r.get("total_calories")),
        "activity_contrib": _contrib(r.get("contributors")),
    }


def _from_sleep_period(r):
    return {
        "resting_hr": _num(r.get("lowest_heart_rate")),
        "hrv": _num(r.get("average_hrv")),
        "avg_hr": _num(r.get("average_heart_rate")),
        "total_sleep_s": _int(r.get("total_sleep_duration")),
        "deep_s": _int(r.get("deep_sleep_duration")),
        "light_s": _int(r.get("light_sleep_duration")),
        "rem_s": _int(r.get("rem_sleep_duration")),
        "awake_s": _int(r.get("awake_time")),
        "efficiency": _int(r.get("efficiency")),
        "latency_s": _int(r.get("latency")),
        "bedtime_start": r.get("bedtime_start") or None,
        "bedtime_end": r.get("bedtime_end") or None,
        "hypnogram": (r.get("sleep_phase_5_min") or "").strip() or None,
    }


MAPPERS = {
    "readiness": _from_readiness,
    "daily_sleep": _from_daily_sleep,
    "activity": _from_activity,
    "sleep_period": _from_sleep_period,
}


def _main_sleep(rows: list[dict]) -> dict:
    """Pick the night's main sleep: a long_sleep first, then the longest."""
    def rank(r):
        return (r.get("type") == "long_sleep", _num(r.get("total_sleep_duration")) or 0)
    return max(rows, key=rank)


def upsert_daily(con, day: str, values: dict) -> None:
    cols = [c for c in DAILY_COLS if c in values]
    if not cols:
        return
    placeholders = ", ".join("?" for _ in cols)
    updates = ", ".join(f"{c}=COALESCE(excluded.{c}, daily.{c})" for c in cols)
    con.execute(
        f"INSERT INTO daily (day, {', '.join(cols)}) VALUES (?, {placeholders}) "
        f"ON CONFLICT(day) DO UPDATE SET {updates}",
        [day, *[values[c] for c in cols]],
    )


def import_file(con, path: Path, source: str = None) -> dict:
    kind = classify(path.name)
    rows = read_csv(path)
    source = source or path.name
    report = {"file": path.name, "kind": kind, "rows": len(rows),
              "columns": sorted(rows[0].keys()) if rows else []}

    if kind != "heartrate" and len(rows) <= RAW_ROW_LIMIT:
        for i, r in enumerate(rows):
            key = r.get("id") or r.get("day") or r.get("timestamp") or str(i)
            con.execute(
                "INSERT INTO raw_rows (source, key, day, data) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(source, key) DO UPDATE SET day=excluded.day, data=excluded.data",
                (source, key, _day(r), json.dumps(r)),
            )

    mapper = MAPPERS.get(kind)
    if mapper:
        by_day: dict[str, list[dict]] = {}
        for r in rows:
            d = _day(r)
            if d:
                by_day.setdefault(d, []).append(r)
        for d, day_rows in by_day.items():
            row = _main_sleep(day_rows) if kind == "sleep_period" else day_rows[-1]
            upsert_daily(con, d, mapper(row))
        report["days"] = len(by_day)
    return report


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(raw_dir: Path = None, db: Path = None, force: bool = False) -> list[dict]:
    raw_dir = raw_dir or paths.RAW
    con = connect(db)
    reports = []
    for z in sorted(raw_dir.rglob("*.zip")):
        if zipfile.is_zipfile(z) and not any(z.parent.rglob("*.csv")):
            extract_zip(z, z.parent)
    for csv_path in sorted(raw_dir.rglob("*.csv")):
        if SKIP_DIRS & set(csv_path.relative_to(raw_dir).parts):
            continue
        rel = str(csv_path.relative_to(raw_dir))
        sha = _sha(csv_path)
        seen = con.execute("SELECT sha256 FROM imports WHERE file=?", (rel,)).fetchone()
        if seen and seen[0] == sha and not force:
            continue
        rep = import_file(con, csv_path, source=csv_path.name)
        con.execute(
            "INSERT INTO imports (file, sha256, kind, rows, imported_at) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(file) DO UPDATE SET sha256=excluded.sha256, kind=excluded.kind, "
            "rows=excluded.rows, imported_at=excluded.imported_at",
            (rel, sha, rep["kind"], rep["rows"], datetime.now(timezone.utc).isoformat()),
        )
        con.commit()
        log.info("imported %s as %s: %s rows", rel, rep["kind"], rep["rows"])
        reports.append(rep)
    con.close()
    return reports
