# free-oura

A private Oura dashboard fed by the CSV export from the Oura Membership Hub. It needs no
Oura API and no Oura membership. There are two ways to use it:

- **In your browser (anyone):** open the web app, drop your export zip on it, and see your
  dashboard. The zip is read inside your browser and kept in its IndexedDB. Nothing is
  uploaded; the page has no server and its CSP blocks outside requests. Drop a newer
  export later and it merges in. "Forget my data" deletes it from that browser.
- **Browser extension, automated (anyone on Chrome or Edge):** requests your export from
  Oura using the sign-in already in your browser, checks twice a day, and downloads and
  loads the export when it's ready. Same dashboard, same privacy. See below.
- **On your Mac, automated (`oura-local` CLI):** requests the export for you, downloads it
  when it's ready, and serves the same dashboard on `127.0.0.1`. See below.

## Browser app

The app is the static folder `oura_local/static/`. To run it yourself, serve that folder
with any static host, for example `python3 -m http.server -d oura_local/static 8000`.
`vercel.json` deploys it to Vercel as-is (no build step) with the same security headers
the local server sends.

The export zip is read with a small built-in zip reader (`zip.mjs`) that only unpacks the
four daily CSVs, so large exports with heart-rate files still load quickly.
`importer.mjs` is a JavaScript port of the Python importer, and a test checks that both
produce identical rows from the same export.

## Browser extension

```sh
./extension/build.sh   # writes dist/extension/ and dist/free-oura-extension.zip
```

Load `dist/extension` with **chrome://extensions → Developer mode → Load unpacked**.
Clicking the toolbar icon opens the dashboard.

How it works (mirrors `oura_local/download.py`):

1. Twice a day, or on **Check now**, the background worker opens
   `membership.ouraring.com/data-export` in a background tab.
2. `hub-main.js` watches that page's own `GetMemberDataExports` reply and `hub.js` passes
   the export list to the worker. The extension never sees or types your password.
3. Each finished export not yet loaded is fetched and imported into the extension's
   IndexedDB with the same `importer.mjs` the web app uses. If the download can't be
   read automatically, it's left in your Downloads folder so you can drop it in.
4. If Oura allows a new export and none is pending, it presses **Request your data**.
5. If Oura sends the tab to its sign-in page, the icon shows **!** and the dashboard
   shows **Sign in to Oura**.

Permissions: `membership.ouraring.com` and `moi.ouraring.com` only (the Hub and its
sign-in page), plus alarms, storage, notifications and downloads.

Test against a mock Hub: `./extension/build.sh && node tests/extension/e2e.cjs`.

## CLI (Mac)

All CLI data lives in `~/.oura-local` (mode 700). Nothing in this repo holds health data.

## How Oura's export works (as of December 2026)

1. `https://membership.ouraring.com/` → **Security & Privacy → Export data**
   (`/data-export`).
2. Press **Request your data**. The page shows "Request sent" and lists the request
   as **Pending**.
3. Oura builds the export later and emails you. The page says "up to 10 days"; in
   practice it took about six days.
4. Only one export can be in flight (`canInitiateNewExport` is false while one is pending).
5. A finished export is a zip with an `App Data/` folder of CSVs (semicolon-separated).
   The dashboard reads `dailyreadiness`, `dailysleep`, `dailyactivity` and `sleepmodel`.
   The zip also has `Subscriptions/` (billing and address), which the importer skips.

The page reads its list from the `GetMemberDataExports` GraphQL query on
`moi.ouraring.com`. Each export has `id`, `status` (`scheduled`, `processing`,
`completed`, `failed`, `cancelled`), `createdAt`, and for completed ones `completedAt`
and `downloadUrlExpiresAt`.

Other `App Data` CSVs under 50,000 rows are kept in the `raw_rows` table for later use.

## Commands

| Command | What it does |
| --- | --- |
| `oura-local login` | Opens a visible browser. You sign in. It never types anything. |
| `oura-local download` | Saves any completed export to `~/.oura-local/raw/YYYY-MM-DD/`, then requests a new one if allowed. Exits 2 and shows "Oura sign-in needed" if the session expired. |
| `oura-local import [--force]` | Upserts the CSVs into `~/.oura-local/oura.db`, keyed by day. |
| `oura-local nightly` | `download` then `import`. launchd runs this at 10:00. |
| `oura-local serve [--port 8780]` | Dashboard at `http://127.0.0.1:8780`. |
| `oura-local demo --db PATH` | Builds a sample database for testing. Refuses the real one. |

## Install

Run in your own Terminal:

```sh
./install.sh
```

It installs the package into `~/.oura-local/venv`, then loads
`~/Library/LaunchAgents/local.free-oura.nightly.plist`, which runs `oura-local nightly`
at 10:00. Logs go to `~/.oura-local/logs/`. Undo: `launchctl bootout gui/$(id -u)/local.free-oura.nightly`
and delete the plist.

## Privacy

- The server binds `127.0.0.1`, rejects other `Host` headers, and sends a CSP of
  `default-src 'self'`. All JS and CSS are bundled; there are no outside requests.
- Data, browser profile and logs stay in `~/.oura-local`. `.gitignore` blocks
  `*.csv`, `*.zip`, `*.db` and `browser/`.

## Tests

```sh
PYTHONPATH=. python3 -m unittest discover -s tests -v   # Python (no Playwright needed)
node --test tests/js/*.test.mjs                           # browser importer, Node 20+
```
