import { importFiles, sortedDays } from "./importer.mjs";
import { loadSaved, save, forget } from "./store.mjs";

const NS = "http://www.w3.org/2000/svg";
const COLORS = {
  readiness: "var(--readiness)", sleep: "var(--sleep)", activity: "var(--activity)",
  deep: "var(--deep)", light: "var(--light)", rem: "var(--rem)", awake: "var(--awake)",
};
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}
function svg(w, h) { return el("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "none" }); }
function html(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

const fmtDay = (iso, opts = { month: "short", day: "numeric" }) =>
  new Date(iso + "T12:00:00").toLocaleDateString(undefined, opts);
const hm = (s) => (s == null ? "–" : `${Math.floor(s / 3600)}h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")}m`);
// Show the wall-clock time the ring recorded, not the browser's time zone.
const clock = (iso) => {
  const m = /T(\d{2}):(\d{2})/.exec(iso || "");
  if (!m) return "";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
};
const addDays = (iso, n) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
function calendar(days) {
  if (!days.length) return [];
  const byDay = new Map(days.map((d) => [d.day, d]));
  const out = [];
  for (let d = days[0].day; d <= days[days.length - 1].day; d = addDays(d, 1)) out.push(byDay.get(d) || { day: d });
  return out;
}
const verdict = (s) => (s == null ? "No data" : s >= 85 ? "Optimal" : s >= 70 ? "Good" : "Pay attention");
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

function ring(label, score, color) {
  const box = html("div", "ring");
  const s = svg(200, 200);
  s.removeAttribute("preserveAspectRatio");
  const r = 84, c = 2 * Math.PI * r;
  el("circle", { cx: 100, cy: 100, r, fill: "none", stroke: "rgba(255,255,255,.08)", "stroke-width": 12 }, s);
  el("circle", {
    cx: 100, cy: 100, r, fill: "none", stroke: color, "stroke-width": 12, "stroke-linecap": "round",
    "stroke-dasharray": `${(c * (score || 0)) / 100} ${c}`, transform: "rotate(-90 100 100)",
  }, s);
  const t = el("text", { x: 100, y: 116, "text-anchor": "middle", class: "score" }, s);
  t.textContent = score ?? "–";
  box.append(s, html("div", "label", label), html("div", "note", verdict(score)));
  return box;
}

// Split [x, value] points into runs with no missing days, so lines never bridge a gap.
function runs(points) {
  const out = [];
  let cur = [];
  for (const p of points) {
    if (p[1] == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

function drawRuns(s, points, y, color, width, dots) {
  for (const run of runs(points)) {
    if (run.length === 1 || dots) run.forEach(([px, v]) => el("circle", { cx: px, cy: y(v), r: 2.6, fill: color }, s));
    if (run.length > 1) {
      el("polyline", { points: run.map(([px, v]) => `${px},${y(v)}`).join(" "), fill: "none", stroke: color,
        "stroke-width": width, "stroke-linejoin": "round", "stroke-linecap": "round" }, s);
    }
  }
}

function sparkline(values, color) {
  const s = svg(200, 44);
  const ys = values.filter((v) => v != null);
  if (!ys.length) return s;
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const x = (i) => (i / Math.max(values.length - 1, 1)) * 196 + 2;
  const y = (v) => 40 - ((v - lo) / (hi - lo || 1)) * 36;
  drawRuns(s, values.map((v, i) => [x(i), v]), y, color, 2, false);
  return s;
}

function metricCard(node, label, value, unit, delta, series, color) {
  node.replaceChildren();
  node.append(html("div", "k", label));
  const v = html("div", "v", value ?? "–");
  if (unit && value != null) v.append(html("small", null, unit));
  node.append(v, html("div", "d", delta || ""), sparkline(series, color));
}

function deltaText(today, base, unit, digits = 0) {
  if (today == null || base == null) return "";
  const d = today - base;
  const sign = d > 0 ? "+" : d < 0 ? "−" : "±";
  return `${sign}${Math.abs(d).toFixed(digits)}${unit} vs 30-day avg`;
}

function hypnogram(node, phases, start, end) {
  node.replaceChildren();
  if (!phases) { node.append(html("p", "muted", "No stage timeline in this export.")); return; }
  const levels = { "4": 0, "3": 1, "2": 2, "1": 3 };
  const fill = { "4": COLORS.awake, "3": COLORS.rem, "2": COLORS.light, "1": COLORS.deep };
  const W = 1000, H = 120, n = phases.length, bw = W / n, lh = H / 4;
  const s = svg(W, H);
  for (let i = 0; i < n; i++) {
    const p = phases[i];
    if (!(p in levels)) continue;
    el("rect", { x: i * bw, y: levels[p] * lh + 4, width: bw + 0.5, height: lh - 8, rx: 2, fill: fill[p] }, s);
  }
  node.append(s);
  const span = html("div", "muted");
  span.style.display = "flex";
  span.style.justifyContent = "space-between";
  span.append(html("span", null, clock(start)), html("span", null, clock(end)));
  node.append(span);
}

function stageBlock(day) {
  const parts = [["Awake", day.awake_s, COLORS.awake], ["REM", day.rem_s, COLORS.rem],
    ["Light", day.light_s, COLORS.light], ["Deep", day.deep_s, COLORS.deep]];
  const total = parts.reduce((a, [, v]) => a + (v || 0), 0) || 1;
  $("stageBar").replaceChildren(...parts.map(([, v, c]) => {
    const seg = html("div"); seg.style.width = `${((v || 0) / total) * 100}%`; seg.style.background = c; return seg;
  }));
  $("stageLegend").replaceChildren(...parts.map(([k, v, c]) => {
    const li = html("li"); const dot = html("span", "dot"); dot.style.background = c;
    li.append(dot, k, html("b", null, hm(v))); return li;
  }));
  $("sleepWindow").textContent = day.total_sleep_s
    ? `${hm(day.total_sleep_s)} asleep · ${day.efficiency ?? "–"}% efficiency` : "";
  hypnogram($("hypno"), day.hypnogram, day.bedtime_start, day.bedtime_end);
}

function chart(rows, series, opts = {}) {
  const W = 600, H = 170, L = 34, R = 8, T = 10, B = 22;
  const s = svg(W, H);
  s.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const vals = rows.flatMap((r) => series.map((sr) => r[sr.key])).filter((v) => v != null);
  if (!vals.length) return s;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (opts.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (opts.floor != null) lo = Math.min(lo, opts.floor);
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08; lo -= opts.zero || opts.bars ? 0 : pad; hi += pad;
  if (opts.bars && !opts.zero) lo = 0;
  const n = rows.length, iw = W - L - R, ih = H - T - B;
  const x = (i) => L + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v) => T + ih - ((v - lo) / (hi - lo)) * ih;
  const digits = hi - lo < 5 ? 1 : 0;
  for (const v of [lo, (lo + hi) / 2, hi]) {
    el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "gridline" }, s);
    const t = el("text", { x: L - 6, y: y(v) + 3, "text-anchor": "end", class: "axis" }, s);
    t.textContent = opts.fmt ? opts.fmt(v) : v.toFixed(digits);
  }
  const ticks = Math.min(n, 6);
  for (let k = 0; k < ticks; k++) {
    const i = Math.round((k / Math.max(ticks - 1, 1)) * (n - 1));
    const anchor = k === 0 && ticks > 1 ? "start" : k === ticks - 1 && ticks > 1 ? "end" : "middle";
    const t = el("text", { x: x(i), y: H - 6, "text-anchor": anchor, class: "axis" }, s);
    t.textContent = fmtDay(rows[i].day);
  }
  if (opts.bars) {
    const bw = Math.max(2, (iw / n) * 0.62), base = y(opts.zero ? 0 : lo);
    rows.forEach((r, i) => {
      const v = r[series[0].key]; if (v == null) return;
      const color = opts.zero ? (v >= 0 ? "var(--warm)" : "var(--cool)") : series[0].color;
      el("rect", { x: x(i) - bw / 2, y: Math.min(y(v), base), width: bw, height: Math.max(1, Math.abs(base - y(v))),
        rx: Math.min(3, bw / 2), fill: color, opacity: 0.9 }, s);
    });
    return s;
  }
  for (const sr of series) {
    drawRuns(s, rows.map((r, i) => [x(i), r[sr.key]]), y, sr.color, 2.2, n <= 31);
  }
  return s;
}

function trendCard(title, sub, svgNode, legend) {
  const card = html("article", "card trend");
  const head = html("div", "card-head");
  head.append(html("h2", null, title), html("span", "sub", sub));
  card.append(head, svgNode);
  if (legend) {
    const ul = html("ul", "stage-legend");
    for (const [name, color] of legend) {
      const li = html("li"); const d = html("span", "dot"); d.style.background = color; li.append(d, name); ul.append(li);
    }
    card.append(ul);
  }
  return card;
}

function renderTrends(rows) {
  const a = (k, d = 0) => { const v = avg(rows.map((r) => r[k])); return v == null ? "–" : v.toFixed(d); };
  const hours = rows.map((r) => ({ ...r, sleep_h: r.total_sleep_s == null ? null : r.total_sleep_s / 3600 }));
  $("trendGrid").replaceChildren(
    trendCard("Scores", `avg ${a("readiness_score")} · ${a("sleep_score")} · ${a("activity_score")}`,
      chart(rows, [{ key: "readiness_score", color: COLORS.readiness }, { key: "sleep_score", color: COLORS.sleep },
        { key: "activity_score", color: COLORS.activity }]),
      [["Readiness", COLORS.readiness], ["Sleep", COLORS.sleep], ["Activity", COLORS.activity]]),
    trendCard("Total sleep", `avg ${hm(avg(rows.map((r) => r.total_sleep_s)))}`,
      chart(hours, [{ key: "sleep_h", color: COLORS.sleep }], { bars: true, fmt: (v) => `${v.toFixed(0)}h` })),
    trendCard("Resting heart rate", `avg ${a("resting_hr")} bpm`, chart(rows, [{ key: "resting_hr", color: "#ff8fa3" }])),
    trendCard("Heart rate variability", `avg ${a("hrv")} ms`, chart(rows, [{ key: "hrv", color: COLORS.readiness }])),
    trendCard("Temperature", "deviation from baseline, °C",
      chart(rows, [{ key: "temp_dev" }], { bars: true, zero: true, fmt: (v) => v.toFixed(1) })),
    trendCard("Steps", `avg ${a("steps")} a day`,
      chart(rows, [{ key: "steps", color: COLORS.activity }], { bars: true, fmt: (v) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : Math.round(v)) })),
  );
}

const hasData = (d) => ["readiness_score", "sleep_score", "activity_score", "total_sleep_s", "steps"]
  .some((k) => d[k] != null);
const view = { days: [], idx: 0, range: 30, lastWithData: 0 };

function renderDay() {
  const { days, idx } = view;
  const today = days[idx];
  const isToday = today.day === new Date().toLocaleDateString("en-CA");
  $("dayLabel").textContent = isToday ? "Today"
    : idx === view.lastWithData ? "Latest day in your export"
    : hasData(today) ? `Day ${idx + 1} of ${days.length}` : "No data this day";
  $("greeting").textContent = fmtDay(today.day, { weekday: "long", month: "long", day: "numeric" });
  $("dayPick").value = today.day;
  $("prevDay").disabled = !days.slice(0, idx).some(hasData);
  $("nextDay").disabled = !days.slice(idx + 1).some(hasData);

  $("rings").replaceChildren(ring("Readiness", today.readiness_score, COLORS.readiness),
    ring("Sleep", today.sleep_score, COLORS.sleep), ring("Activity", today.activity_score, COLORS.activity));
  stageBlock(today);

  const upTo = days.slice(0, idx + 1);
  const last30 = days.slice(Math.max(0, idx - 30), idx);
  const s14 = (k) => upTo.slice(-14).map((d) => d[k]);
  metricCard($("rhrCard"), "Resting heart rate", today.resting_hr, "bpm",
    deltaText(today.resting_hr, avg(last30.map((d) => d.resting_hr)), " bpm"), s14("resting_hr"), "#ff8fa3");
  metricCard($("hrvCard"), "Average HRV", today.hrv, "ms",
    deltaText(today.hrv, avg(last30.map((d) => d.hrv)), " ms"), s14("hrv"), COLORS.readiness);
  const t = today.temp_dev;
  metricCard($("tempCard"), "Temperature", t == null ? null : `${t > 0 ? "+" : ""}${t.toFixed(1)}`, "°C",
    "deviation from baseline", s14("temp_dev"), "var(--warm)");
  metricCard($("stepsCard"), "Steps", today.steps == null ? null : today.steps.toLocaleString(), "",
    deltaText(today.steps, avg(last30.map((d) => d.steps)), ""), s14("steps"), COLORS.activity);

  renderRange();
}

function renderRange() {
  const { days, idx, range } = view;
  $("range").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.days === String(range)));
  const rows = range === "all" ? days : days.slice(Math.max(0, idx + 1 - range), idx + 1);
  const end = range === "all" ? "" : ` to ${fmtDay(days[idx].day)}`;
  $("rangeNote").textContent = range === "all"
    ? `${fmtDay(days[0].day, { month: "short", day: "numeric", year: "numeric" })} – ${fmtDay(days[days.length - 1].day, { month: "short", day: "numeric", year: "numeric" })}`
    : `${range} days${end}`;
  renderTrends(rows);
}

function goTo(i) {
  view.idx = Math.min(Math.max(i, 0), view.days.length - 1);
  renderDay();
}

function step(dir) {
  for (let i = view.idx + dir; i >= 0 && i < view.days.length; i += dir) {
    if (hasData(view.days[i])) return goTo(i);
  }
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  $("prevDay").onclick = () => step(-1);
  $("nextDay").onclick = () => step(1);
  $("latestDay").onclick = () => goTo(view.lastWithData);
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || !view.days.length) return;
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
  });
  $("range").onclick = (e) => {
    const v = e.target.dataset?.days;
    if (!v) return;
    view.range = v === "all" ? "all" : Number(v);
    renderRange();
  };
}

function render(data) {
  const days = calendar(data.days || []);
  $("landing").hidden = true;
  $("daynav").hidden = !days.length;
  $("dash").hidden = false;
  $("samplePill").hidden = data.meta?.sample !== "1";
  if (!days.length) { $("empty").hidden = false; $("cards").hidden = true; $("freshness").textContent = "Waiting for export"; return; }
  $("empty").hidden = true;
  $("cards").hidden = false;
  const latestImport = data.imports?.[0]?.imported_at;
  $("freshness").textContent = latestImport ? `Imported ${new Date(latestImport).toLocaleDateString()}` : "";

  view.days = days;
  view.lastWithData = days.map(hasData).lastIndexOf(true);
  if (view.lastWithData < 0) view.lastWithData = days.length - 1;

  const pickEl = $("dayPick");
  pickEl.min = days[0].day;
  pickEl.max = days[days.length - 1].day;
  pickEl.onchange = () => {
    const i = days.findIndex((d) => d.day === pickEl.value);
    if (i >= 0) goTo(i);
  };
  wire();
  goTo(view.lastWithData);
}

// --- Browser mode: the export is read and kept in this browser only. ---

function showLanding(message = "") {
  $("landing").hidden = false;
  $("daynav").hidden = true;
  $("dash").hidden = true;
  $("addExport").hidden = true;
  $("forget").hidden = true;
  $("dayLabel").textContent = "free-oura";
  $("greeting").textContent = "Your Oura data, on your device";
  $("freshness").textContent = "";
  $("status").textContent = message;
}

async function addFiles(files) {
  if (!files.length) return;
  const status = $("status");
  status.textContent = "Reading your export…";
  try {
    const saved = await loadSaved();
    const days = new Map((saved?.days || []).map((d) => [d.day, d]));
    const { reports } = await importFiles(files, days);
    const used = reports.filter((r) => r.days);
    if (!used.length) throw new Error("No Oura daily files (dailyreadiness, dailysleep, dailyactivity, sleepmodel) were found in it.");
    const now = new Date().toISOString();
    const imports = [...used.map((r) => ({ file: r.file, kind: r.kind, rows: r.rows, imported_at: now })),
      ...(saved?.imports || [])].slice(0, 20);
    const data = { days: sortedDays(days), imports, meta: {} };
    await save(data);
    status.textContent = "";
    showBrowserData(data);
  } catch (e) {
    const msg = `Could not read that file: ${e.message || e}`;
    if (!$("landing").hidden) status.textContent = msg;
    else $("freshness").textContent = msg;
  }
}

function showBrowserData(data) {
  render(data);
  $("addExport").hidden = false;
  $("forget").hidden = false;
}

function wireBrowserMode() {
  const drop = $("drop");
  $("fileInput").onchange = (e) => addFiles([...e.target.files]);
  $("addInput").onchange = (e) => addFiles([...e.target.files]);
  for (const ev of ["dragenter", "dragover"]) {
    window.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  }
  window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) drop.classList.remove("over"); });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    addFiles([...(e.dataTransfer?.files || [])]);
  });
  $("forget").onclick = async () => {
    await forget();
    view.days = [];
    showLanding("Your data was removed from this browser.");
  };
}

// --- Extension mode: the background worker requests and downloads the export. ---

const EXPORT_URL = "https://membership.ouraring.com/data-export";

function extStatusText(st) {
  const when = st.lastCheck ? ` Last checked ${new Date(st.lastCheck).toLocaleString()}.` : "";
  if (st.status === "checking") return "Checking Oura…";
  if (!st.lastCheck) return "Getting started…";
  return `${st.message}${when}`;
}

function wireExtension() {
  $("extBar").hidden = false;
  $("webCta").hidden = true;
  $("steps").hidden = false;
  const show = (st) => {
    st = { status: "idle", message: "", ...st };
    $("extStatus").textContent = extStatusText(st);
    $("extBar").dataset.status = st.status;
    $("signIn").hidden = st.status !== "signin";
    $("signInBig").hidden = st.status !== "signin";
    $("checkNow").disabled = st.status === "checking";
    // Onboarding steps: which one is current.
    const current = st.status === "signin" ? "signin" : st.status === "checking" ? "request" : !st.lastCheck ? "signin" : "wait";
    const order = ["signin", "request", "wait"];
    for (const li of $("steps").children) {
      const i = order.indexOf(li.dataset.step), c = order.indexOf(current);
      li.className = i < c ? "done" : i === c ? "now" : "";
    }
    // In the extension, the zip drop only appears if an automatic download failed.
    $("manual").hidden = !st.fallback;
    $("manual").open = !!st.fallback;
  };
  chrome.storage.local.get("state").then(({ state }) => show(state || {}));
  chrome.storage.onChanged.addListener(async (changes) => {
    if (!changes.state) return;
    const st = changes.state.newValue || {};
    show(st);
    const before = Object.keys(changes.state.oldValue?.downloaded || {}).length;
    if (Object.keys(st.downloaded || {}).length > before) {
      const saved = await loadSaved();
      if (saved?.days?.length) showBrowserData(saved);
    }
  });
  const signIn = () => chrome.tabs.create({ url: EXPORT_URL });
  $("checkNow").onclick = () => chrome.runtime.sendMessage({ type: "check-now" });
  $("signIn").onclick = signIn;
  $("signInBig").onclick = signIn;
}

async function start() {
  if (globalThis.chrome?.runtime?.id && location.protocol.endsWith("-extension:")) wireExtension();
  // The local Python server answers /api/data; a static host (the web version) does not.
  const local = ["127.0.0.1", "localhost"].includes(location.hostname);
  try {
    const r = local ? await fetch("/api/data") : null;
    if (r?.ok && (r.headers.get("content-type") || "").includes("application/json")) {
      const data = await r.json();
      $("foot").textContent = "Private. Served from 127.0.0.1. No data leaves this computer.";
      return render(data);
    }
  } catch { /* no local server: use browser mode */ }
  wireBrowserMode();
  const saved = await loadSaved().catch(() => null);
  if (saved?.days?.length) showBrowserData(saved);
  else showLanding();
}

start();
