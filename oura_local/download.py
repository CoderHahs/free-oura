"""Fetch the Membership Hub data export with the saved browser profile.

Oura builds exports asynchronously (it says up to 10 days), so one run:
downloads any completed export not yet saved, then requests a new one
when the Hub allows it. A run never signs in.
"""
import datetime as dt
import json
import logging
import time
import zipfile
from pathlib import Path

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

from . import paths

EXPORT_URL = "https://membership.ouraring.com/data-export"
LOGIN_HOSTS = ("moi.ouraring.com",)
log = logging.getLogger("oura.download")


class SignInNeeded(Exception):
    pass


class Offline(Exception):
    pass


def _goto(page, url: str, tries: int = 4, wait_s: int = 30) -> None:
    """Retry network errors, which happen when the Mac wakes before Wi-Fi is back."""
    for attempt in range(1, tries + 1):
        try:
            page.goto(url)
            return
        except PlaywrightError as e:
            if "net::" not in str(e):
                raise
            log.warning("network error (try %d/%d): %s", attempt, tries, str(e).splitlines()[0])
            if attempt == tries:
                raise Offline(str(e).splitlines()[0]) from e
            time.sleep(wait_s)


def _load_state() -> dict:
    if paths.STATE.exists():
        return json.loads(paths.STATE.read_text())
    return {"downloaded": {}}


def _save_state(state: dict) -> None:
    paths.STATE.write_text(json.dumps(state, indent=2))


def _signed_out(url: str) -> bool:
    return any(h in url for h in LOGIN_HOSTS) or "/login" in url


def _read_exports(page) -> dict:
    found = []

    def on_response(r):
        if "graphql" in r.url and "GetMemberDataExports" in (r.request.post_data or ""):
            try:
                found.append(r.json()["data"]["memberDataExports"])
            except Exception:  # noqa: BLE001 - a failed parse just means "not found yet"
                pass

    page.on("response", on_response)
    _goto(page, EXPORT_URL)
    page.wait_for_load_state("networkidle")
    deadline = time.time() + 30
    while not found and time.time() < deadline:
        page.wait_for_timeout(500)
    page.remove_listener("response", on_response)
    if _signed_out(page.url):
        raise SignInNeeded(page.url)
    if not found:
        raise RuntimeError("export list did not load")
    return found[-1]


def extract_zip(zip_path: Path, dest: Path) -> list[Path]:
    out = []
    root = dest.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            target = (dest / name).resolve()
            if root not in target.parents and target != root:
                raise ValueError(f"unsafe path in zip: {name}")
            if name.endswith("/"):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(name))
            out.append(target)
    return out


def _download(page, export: dict) -> Path:
    day_dir = paths.RAW / dt.date.today().isoformat()
    day_dir.mkdir(parents=True, exist_ok=True)
    row = page.locator(f'li:has([id="export-{export["id"]}-label"])')
    control = row.locator("a, button").first
    with page.expect_download(timeout=120_000) as info:
        control.click()
    dl = info.value
    saved = day_dir / (dl.suggested_filename or f"oura-export-{export['id']}.zip")
    dl.save_as(saved)
    if zipfile.is_zipfile(saved):
        extract_zip(saved, day_dir)
    return saved


def _not_expired(export: dict) -> bool:
    exp = export.get("downloadUrlExpiresAt")
    if not exp:
        return True
    return dt.datetime.fromisoformat(exp.replace("Z", "+00:00")) > dt.datetime.now(dt.timezone.utc)


def run() -> list[Path]:
    """Return paths saved this run. Raise SignInNeeded if the session expired."""
    paths.ensure()
    state = _load_state()
    saved: list[Path] = []
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(paths.BROWSER), headless=True, channel="chromium", accept_downloads=True
        )
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            data = _read_exports(page)
            exports = data.get("exports") or []
            log.info("exports: %s", [(e["id"][:8], e["status"]) for e in exports])

            for e in sorted(exports, key=lambda e: e.get("createdAt", "")):
                if e["status"] != "completed" or e["id"] in state["downloaded"]:
                    continue
                if not _not_expired(e):
                    log.warning("export %s link expired, skipping", e["id"])
                    continue
                path = _download(page, e)
                state["downloaded"][e["id"]] = str(path)
                _save_state(state)
                saved.append(path)
                log.info("saved %s", path)

            busy = any(e["status"] in ("scheduled", "processing") for e in exports)
            if data.get("canInitiateNewExport") and not busy:
                _goto(page, EXPORT_URL)
                page.get_by_role("button", name="Request your data").click()
                page.wait_for_timeout(3000)
                log.info("requested a new export")
            elif busy:
                log.info("an export is still pending; nothing to request")
        finally:
            ctx.close()
    return saved


def login(timeout_s: int = 600) -> bool:
    """Open a visible browser so the user signs in. Never types anything."""
    paths.ensure()
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(str(paths.BROWSER), headless=False)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(EXPORT_URL)
            deadline = time.time() + timeout_s
            while time.time() < deadline:
                if "membership.ouraring.com" in page.url and not _signed_out(page.url):
                    page.wait_for_timeout(2000)
                    return True
                page.wait_for_timeout(1000)
            return False
        finally:
            ctx.close()
