// End-to-end test of the extension against a mock Membership Hub.
// Run: ./extension/build.sh && node tests/extension/e2e.cjs  (needs Playwright, openssl, python3)
// The mock serves membership.ouraring.com over local HTTPS via Chromium's host resolver rules.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const assert = require('assert/strict');
const ROOT = path.resolve(__dirname, '..', '..');
const EXT = path.join(ROOT, 'dist', 'extension');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'free-oura-e2e-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${TMP}/key.pem`, '-out', `${TMP}/cert.pem`,
  '-days', '1', '-subj', '/CN=membership.ouraring.com', '-addext', 'subjectAltName=DNS:membership.ouraring.com,DNS:moi.ouraring.com'], { stdio: 'ignore' });
execFileSync('python3', ['-c', `
import sys, zipfile; from datetime import date; from pathlib import Path
sys.path.insert(0, sys.argv[1]); from oura_local.sample import write_sample
t = Path(sys.argv[2]); write_sample(t / "x" / "App Data", days=120, end=date(2026, 12, 7))
with zipfile.ZipFile(t / "oura.zip", "w", zipfile.ZIP_DEFLATED) as z:
    [z.write(f, f.relative_to(t / "x")) for f in (t / "x").rglob("*.csv")]
`, ROOT, TMP]);
const zip = fs.readFileSync(`${TMP}/oura.zip`);
(async () => {
  const ctx = await chromium.launchPersistentContext('', { headless: true, channel: 'chromium', args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP membership.ouraring.com 127.0.0.1:8443, MAP moi.ouraring.com 127.0.0.1:8443', '--ignore-certificate-errors', '--no-proxy-server'] });
  let requested = 0, signedOut = true;
  const https = require('https');
  const srv = https.createServer({ key: fs.readFileSync(`${TMP}/key.pem`), cert: fs.readFileSync(`${TMP}/cert.pem`) }, (req, res) => {
    const u = new URL(req.url, 'https://' + req.headers.host);
    const route = { fulfill: ({ status = 200, contentType = 'text/plain', headers = {}, body = '' }) => { res.writeHead(status, { 'content-type': contentType, ...headers }); res.end(body); } };
    if (u.hostname === 'moi.ouraring.com') return route.fulfill({ contentType: 'text/html', body: '<h1>Sign in</h1>' });
    if (u.pathname === '/data-export') {
      if (signedOut) return route.fulfill({ status: 302, headers: { location: 'https://moi.ouraring.com/login' } });
      return route.fulfill({ contentType: 'text/html', body: `<ul id=l></ul><button onclick="fetch('/request',{method:'POST'})">Request your data</button>
<script>fetch('/graphql',{method:'POST',body:JSON.stringify({operationName:'GetMemberDataExports'})}).then(r=>r.json()).then(j=>{
for (const e of j.data.memberDataExports.exports) document.getElementById('l').insertAdjacentHTML('beforeend',
 '<li><span id="export-'+e.id+'-label">'+e.status+'</span><a href="/download/'+e.id+'.zip">Download</a></li>')})</script>` });
    }
    if (u.pathname === '/graphql') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { memberDataExports: {
      canInitiateNewExport: true, exports: [{ id: 'E1', status: 'completed', createdAt: '2026-12-01T00:00:00Z', downloadUrlExpiresAt: '2099-01-01T00:00:00Z' }] } } }) });
    if (u.pathname === '/request') { requested++; return route.fulfill({ body: 'ok' }); }
    if (u.pathname.startsWith('/download/')) return route.fulfill({ contentType: 'application/zip', body: zip });
    route.fulfill({ status: 404, body: '' });
  });
  await new Promise(r => srv.listen(8443, r));
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  await new Promise(r => setTimeout(r, 1000));
  const p = ctx.pages().find(x => x.url().includes(id)) || await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(`chrome-extension://${id}/index.html`);
  // 1. First run while signed out of Oura: onboarding asks the person to sign in.
  //    No zip drop is offered.
  await p.waitForSelector('#signInBig:not([hidden])', { timeout: 30000 });
  assert.ok(await p.isVisible('#steps'));
  assert.ok(!(await p.isVisible('#drop')));
  // 2. The person signs in and reaches the export page in their own tab. free-oura checks
  //    by itself, downloads the finished export, shows it, and requests a new one.
  signedOut = false;
  const own = await ctx.newPage();
  await own.goto('https://membership.ouraring.com/data-export');
  await p.waitForSelector('#dash:not([hidden])', { timeout: 60000 });
  await p.waitForFunction(() => document.getElementById('extStatus').textContent.startsWith('New data loaded'), null, { timeout: 15000 });
  await own.close();
  assert.equal(requested, 1);
  assert.equal(await p.textContent('#greeting'), 'Monday, December 7');
  // 3. The same export is not downloaded twice.
  await p.click('#checkNow');
  await p.waitForFunction(() => /^Oura is preparing/.test(document.getElementById('extStatus').textContent), null, { timeout: 15000 });
  // 4. If Oura signs the person out, the sign-in prompt comes back.
  signedOut = true;
  await p.click('#checkNow');
  await p.waitForSelector('#signIn:not([hidden])', { timeout: 30000 });
  // The background tab is always closed, and the dashboard had no errors.
  assert.ok(!ctx.pages().some((x) => x.url().includes('ouraring.com')), 'Hub tab left open');
  assert.deepEqual(errs, []);
  console.log('extension e2e: ok');
  await ctx.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); }).finally(() => fs.rmSync(TMP, { recursive: true, force: true }));
