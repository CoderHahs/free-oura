// Turn Oura export CSVs into the per-day rows the dashboard reads.
// A JavaScript port of oura_local/importer.py's `daily` table logic; tests check
// both produce the same rows from the same export.

import { listZip, readEntry } from "./zip.mjs";

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
const KINDS = { dailyreadiness: "readiness", dailysleep: "daily_sleep", dailyactivity: "activity", sleepmodel: "sleep_period" };
const SKIP_DIRS = new Set(["Subscriptions", "Partner Event Store"]);
export const DAILY_COLS = [
  "readiness_score", "sleep_score", "activity_score", "steps", "active_calories",
  "total_calories", "resting_hr", "hrv", "avg_hr", "temp_dev", "temp_trend_dev",
  "total_sleep_s", "deep_s", "light_s", "rem_s", "awake_s", "efficiency", "latency_s",
  "bedtime_start", "bedtime_end", "hypnogram", "readiness_contrib", "sleep_contrib",
  "activity_contrib",
];

const stem = (path) => path.split("/").pop().replace(/\.[^.]*$/, "");

export function classify(path) {
  const n = stem(path).toLowerCase().replace(/[^a-z]/g, "");
  if (n in KINDS) return KINDS[n];
  if (n.includes("heartrate")) return "heartrate";
  return "other";
}

/** True for the CSVs the dashboard needs; everything else in the zip is left unread. */
export function wanted(path) {
  if (!/\.csv$/i.test(path)) return false;
  if (path.split("/").some((p) => SKIP_DIRS.has(p))) return false;
  return Object.values(KINDS).includes(classify(path));
}

const norm = (k) => (k || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function num(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === "" || ["null", "none", "nan"].includes(s.toLowerCase())) return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  return Number(s);
}

// Python's round() rounds halves to even; match it so both importers agree.
function roundHalfEven(n) {
  const f = Math.floor(n), d = n - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function int(v) {
  const n = num(v);
  return n == null ? null : roundHalfEven(n);
}

function jsonish(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === "" || s === "null") return null;
  for (const cand of [s, s.replaceAll("'", '"').replaceAll("None", "null")]) {
    try { return JSON.parse(cand); } catch { /* try the next form */ }
  }
  return null;
}

const contrib = (v) => {
  const j = jsonish(v);
  return j && typeof j === "object" && !Array.isArray(j) ? j : null;
};

function day(row) {
  for (const k of ["day", "date", "summary_date", "bedtime_end", "timestamp"]) {
    const v = row[k];
    if (v && DAY_RE.test(v)) return v.slice(0, 10);
  }
  return null;
}

/** Parse CSV text (comma, semicolon or tab, picked from the header) into objects with normalised keys. */
export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const delim = [",", ";", "\t"].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best));
  const rows = [];
  let row = [], field = "", quoted = false, i = 0;
  const endField = () => { row.push(field); field = ""; };
  const endRow = () => { endField(); rows.push(row); row = []; };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delim) endField();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += c;
    i++;
  }
  if (field !== "" || row.length) endRow();
  const header = (rows.shift() || []).map(norm);
  return rows.filter((r) => !(r.length === 1 && r[0] === "")).map((r) => {
    const o = {};
    header.forEach((h, j) => { o[h] = j < r.length ? r[j] : null; });
    return o;
  });
}

const MAPPERS = {
  readiness: (r) => ({
    readiness_score: int(r.score), temp_dev: num(r.temperature_deviation),
    temp_trend_dev: num(r.temperature_trend_deviation), readiness_contrib: contrib(r.contributors),
  }),
  daily_sleep: (r) => ({ sleep_score: int(r.score), sleep_contrib: contrib(r.contributors) }),
  activity: (r) => ({
    activity_score: int(r.score), steps: int(r.steps), active_calories: int(r.active_calories),
    total_calories: int(r.total_calories), activity_contrib: contrib(r.contributors),
  }),
  sleep_period: (r) => ({
    resting_hr: num(r.lowest_heart_rate), hrv: num(r.average_hrv), avg_hr: num(r.average_heart_rate),
    total_sleep_s: int(r.total_sleep_duration), deep_s: int(r.deep_sleep_duration),
    light_s: int(r.light_sleep_duration), rem_s: int(r.rem_sleep_duration), awake_s: int(r.awake_time),
    efficiency: int(r.efficiency), latency_s: int(r.latency),
    bedtime_start: r.bedtime_start || null, bedtime_end: r.bedtime_end || null,
    hypnogram: (r.sleep_phase_5_min || "").trim() || null,
  }),
};

// The night's main sleep: a long_sleep first, then the longest. Ties keep the first row.
function mainSleep(rows) {
  const rank = (r) => [r.type === "long_sleep" ? 1 : 0, num(r.total_sleep_duration) || 0];
  return rows.reduce((best, r) => {
    const [a, b] = rank(r), [c, d] = rank(best);
    return a > c || (a === c && b > d) ? r : best;
  });
}

/** Merge values into days (a Map of day -> row). A null never overwrites a value. */
export function upsert(days, d, values) {
  const cur = days.get(d) || { day: d };
  for (const k of DAILY_COLS) if (k in values && values[k] != null) cur[k] = values[k];
  if (!days.has(d)) {
    for (const k of DAILY_COLS) if (!(k in cur)) cur[k] = null;
    days.set(d, cur);
  }
}

/** Import one CSV's text into days. Returns { file, kind, rows, days }. */
export function importCsv(days, path, text) {
  const kind = classify(path);
  const rows = parseCsv(text);
  const report = { file: path.split("/").pop(), kind, rows: rows.length };
  const mapper = MAPPERS[kind];
  if (!mapper) return report;
  const byDay = new Map();
  for (const r of rows) {
    const d = day(r);
    if (d) (byDay.get(d) || byDay.set(d, []).get(d)).push(r);
  }
  for (const [d, list] of byDay) upsert(days, d, mapper(kind === "sleep_period" ? mainSleep(list) : list[list.length - 1]));
  report.days = byDay.size;
  return report;
}

const decoder = new TextDecoder("utf-8");

/**
 * Import a list of File/Blob objects (export zips and/or loose CSVs) into days.
 * Files are processed in path order so results match the Python importer.
 */
export async function importFiles(files, days = new Map()) {
  const sources = [];
  for (const f of files) {
    const name = f.webkitRelativePath || f.name;
    if (/\.zip$/i.test(name) || f.type === "application/zip") {
      for (const entry of await listZip(f)) {
        if (wanted(entry.name)) sources.push({ path: `${name}/${entry.name}`, read: () => readEntry(f, entry) });
      }
    } else if (wanted(name)) {
      sources.push({ path: name, read: async () => new Uint8Array(await f.arrayBuffer()) });
    }
  }
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const reports = [];
  for (const s of sources) reports.push(importCsv(days, s.path, decoder.decode(await s.read())));
  return { days, reports };
}

export const sortedDays = (days) => [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
