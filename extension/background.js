// free-oura background worker. Once a day (and on "Check now") it opens the
// Membership Hub export page in a background tab using your own Oura sign-in,
// downloads any finished export into this browser's storage, and requests a new
// export when Oura allows one. Mirrors oura_local/download.py.

import { importFiles, sortedDays } from "./importer.mjs";
import { loadSaved, save } from "./store.mjs";

const EXPORT_URL = "https://membership.ouraring.com/data-export";
const ALARM = "daily-check";
const PAGE_TIMEOUT_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

// ---------- state ----------

async function getState() {
  const { state } = await chrome.storage.local.get("state");
  return { downloaded: {}, status: "idle", message: "", lastCheck: null, ...state };
}

async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state });
  const badge = { signin: "!", error: "!", pending: "…" }[state.status] || "";
  await chrome.action.setBadgeText({ text: badge });
  await chrome.action.setBadgeBackgroundColor({ color: state.status === "pending" ? "#6f8ff0" : "#e5484d" });
  return state;
}

function notify(title, message) {
  chrome.notifications.create({ type: "basic", iconUrl: "icon-128.png", title, message });
}

// ---------- talking to the Hub tab ----------

const waiters = new Map(); // tabId -> resolve(exports)

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "exports" && sender.tab && waiters.has(sender.tab.id)) {
    waiters.get(sender.tab.id)({ exports: msg.data, url: msg.url });
  } else if (msg.type === "exports") {
    // The person just reached the export page in their own tab, so they're signed in:
    // carry on straight away instead of waiting for the next scheduled check.
    getState().then((st) => { if (st.status === "signin" || !st.lastCheck) check("signed-in"); });
  }
  if (msg.type === "check-now") check("manual");
});

const signedOut = (url = "") => {
  try {
    const u = new URL(url);
    return u.hostname === "moi.ouraring.com" || u.pathname.includes("/login");
  } catch { return false; }
};

/** Open the export page and wait for its export list, or detect a sign-in page. */
function openHub() {
  return new Promise((resolve, reject) => {
    chrome.tabs.create({ url: EXPORT_URL, active: false }, (tab) => {
      const timer = setTimeout(() => done(null, new Error("The Oura export page did not load its export list.")), PAGE_TIMEOUT_MS);
      const onUpdated = (id, info, t) => {
        if (id === tab.id && info.url && signedOut(info.url)) done(null, Object.assign(new Error("signin"), { signin: true }));
        if (id === tab.id && info.status === "complete" && signedOut(t.url)) done(null, Object.assign(new Error("signin"), { signin: true }));
      };
      function done(value, err) {
        clearTimeout(timer);
        waiters.delete(tab.id);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        if (err) { chrome.tabs.remove(tab.id).catch(() => {}); reject(err); } else resolve({ tab, ...value });
      }
      chrome.tabs.onUpdated.addListener(onUpdated);
      waiters.set(tab.id, (value) => done(value));
    });
  });
}

const send = (tabId, msg) => chrome.tabs.sendMessage(tabId, msg);

/** Ask the page for an export's link; if it is a button, catch the download it starts. */
async function exportUrl(tabId, id) {
  let created;
  const caught = new Promise((resolve) => {
    created = (item) => resolve(item);
    chrome.downloads.onCreated.addListener(created);
  });
  try {
    const r = await send(tabId, { cmd: "link", id });
    if (!r?.ok) throw new Error("Could not find the download button for a finished export.");
    if (r.href) return { url: r.href };
    const item = await Promise.race([caught, new Promise((_, rej) => setTimeout(() => rej(new Error("The export download did not start.")), DOWNLOAD_TIMEOUT_MS))]);
    return { url: item.finalUrl || item.url, downloadId: item.id };
  } finally {
    chrome.downloads.onCreated.removeListener(created);
  }
}

// ---------- import ----------

async function importBlob(blob) {
  const saved = await loadSaved();
  const days = new Map((saved?.days || []).map((d) => [d.day, d]));
  const file = new File([blob], "oura-export.zip", { type: "application/zip" });
  const { reports } = await importFiles([file], days);
  const used = reports.filter((r) => r.days);
  if (!used.length) throw new Error("The export had no daily files the dashboard can read.");
  const now = new Date().toISOString();
  const imports = [...used.map((r) => ({ file: r.file, kind: r.kind, rows: r.rows, imported_at: now })),
    ...(saved?.imports || [])].slice(0, 20);
  await save({ days: sortedDays(days), imports, meta: {} });
  return used;
}

async function downloadAndImport(tabId, exp) {
  const { url, downloadId } = await exportUrl(tabId, exp.id);
  let res;
  try {
    res = await fetch(url, { credentials: "include" });
  } catch {
    res = null;
  }
  if (!res?.ok) {
    // The browser download (if one started) is left in place so the user can drop it in.
    throw Object.assign(new Error("Your export is ready but could not be read automatically. It was saved to your Downloads folder: drop it on the dashboard."), { fallback: true });
  }
  if (downloadId != null) {
    // We read it ourselves, so don't leave a copy of health data in Downloads.
    await chrome.downloads.cancel(downloadId).catch(() => {});
    await chrome.downloads.erase({ id: downloadId }).catch(() => {});
  }
  await importBlob(await res.blob());
}

const notExpired = (e) => !e.downloadUrlExpiresAt || new Date(e.downloadUrlExpiresAt) > new Date();

// ---------- the check ----------

let running = false;

async function check(reason) {
  if (running) return;
  running = true;
  await setState({ status: "checking", message: "Checking Oura…", fallback: false });
  let tab;
  try {
    const hub = await openHub();
    tab = hub.tab;
    const data = hub.exports || {};
    const exports = (data.exports || []).slice().sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    const state = await getState();
    let loaded = 0;
    for (const e of exports) {
      if (e.status !== "completed" || state.downloaded[e.id] || !notExpired(e)) continue;
      await downloadAndImport(tab.id, e);
      state.downloaded[e.id] = new Date().toISOString();
      await setState({ downloaded: state.downloaded });
      loaded++;
    }
    const busy = exports.some((e) => e.status === "scheduled" || e.status === "processing");
    let requested = false;
    if (data.canInitiateNewExport && !busy) {
      requested = (await send(tab.id, { cmd: "request" }))?.ok;
      await new Promise((r) => setTimeout(r, 3000));
    }
    const pending = busy || requested;
    const message = [
      loaded ? "New data loaded." : "",
      pending ? "Oura is preparing your next export. It usually takes a few days." : "",
    ].filter(Boolean).join(" ") || "Up to date.";
    await setState({ status: pending ? "pending" : "idle", message, lastCheck: new Date().toISOString() });
    if (loaded) notify("free-oura", "New Oura data loaded. Click the free-oura icon to see it.");
  } catch (err) {
    if (err.signin) {
      await setState({ status: "signin", message: "Sign in to Oura so free-oura can check for your export.", lastCheck: new Date().toISOString() });
      if (reason !== "install") notify("Oura sign-in needed", "Open free-oura and press Sign in to Oura.");
    } else {
      await setState({ status: "error", message: err.message, fallback: !!err.fallback, lastCheck: new Date().toISOString() });
      if (err.fallback) notify("Your Oura export is ready", err.message);
    }
  } finally {
    if (tab) chrome.tabs.remove(tab.id).catch(() => {});
    running = false;
  }
}

// ---------- schedule and entry points ----------

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await chrome.alarms.create(ALARM, { periodInMinutes: 12 * 60 });
  if (reason === "install") {
    chrome.tabs.create({ url: "index.html" });
    check("install");
  }
});
chrome.runtime.onStartup.addListener(async () => {
  if (!(await chrome.alarms.get(ALARM))) chrome.alarms.create(ALARM, { periodInMinutes: 12 * 60, delayInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) check("alarm"); });
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: "index.html" }));
