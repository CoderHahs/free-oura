"""Local dashboard server. Binds to 127.0.0.1 only and serves bundled files."""
import json
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import resources
from pathlib import Path

from . import paths

HOST = "127.0.0.1"
STATIC = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css"), "/importer.mjs": ("importer.mjs", "text/javascript"),
          "/zip.mjs": ("zip.mjs", "text/javascript"), "/store.mjs": ("store.mjs", "text/javascript")}
HEADERS = {
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; "
                               "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
                               "base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}


def load_data(db: Path) -> dict:
    if not db.exists():
        return {"days": [], "meta": {}, "imports": []}
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        days = [dict(r) for r in con.execute("SELECT * FROM daily ORDER BY day")]
        meta = {r["key"]: r["value"] for r in con.execute("SELECT key, value FROM meta")}
        imports = [dict(r) for r in con.execute(
            "SELECT file, kind, rows, imported_at FROM imports ORDER BY imported_at DESC LIMIT 20")]
    finally:
        con.close()
    for d in days:
        for k in ("readiness_contrib", "sleep_contrib", "activity_contrib"):
            d[k] = json.loads(d[k]) if d.get(k) else None
    return {"days": days, "meta": meta, "imports": imports}


def make_handler(db: Path, port: int):
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    static_root = resources.files("oura_local") / "static"

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", f"{ctype}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            for k, v in HEADERS.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.headers.get("Host") not in allowed_hosts:
                return self._send(421, b"wrong host", "text/plain")
            path = self.path.split("?", 1)[0]
            if path == "/api/data":
                body = json.dumps(load_data(db)).encode()
                return self._send(200, body, "application/json")
            if path in STATIC:
                name, ctype = STATIC[path]
                return self._send(200, (static_root / name).read_bytes(), ctype)
            return self._send(404, b"not found", "text/plain")

        def log_message(self, fmt, *args):
            pass

    return Handler


def serve(port: int = 8780, db: Path = None) -> None:
    db = Path(db) if db else paths.DB
    httpd = ThreadingHTTPServer((HOST, port), make_handler(db, port))
    print(f"Oura dashboard on http://{HOST}:{port}  (db: {db})", flush=True)
    httpd.serve_forever()
