import argparse
import json
import logging
import sys
import tempfile
from datetime import date
from pathlib import Path

from . import download, importer, paths, server
from .notify import notify

SIGN_IN_EXIT = 2


def _setup_logging() -> None:
    paths.ensure()
    logfile = paths.LOGS / f"{date.today().isoformat()}.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(levelname)s %(message)s",
        handlers=[logging.FileHandler(logfile), logging.StreamHandler(sys.stdout)],
    )


def cmd_download(_args) -> int:
    try:
        download.run()
    except download.SignInNeeded:
        logging.getLogger("oura").error("session expired; run `oura-local login`")
        notify("Oura sign-in needed", "Run: oura-local login")
        return SIGN_IN_EXIT
    except download.Offline as e:
        logging.getLogger("oura").error("no network, skipping today: %s", e)
        return 1
    return 0


def cmd_import(args) -> int:
    for rep in importer.run(force=args.force):
        print(json.dumps({k: rep[k] for k in ("file", "kind", "rows")} | {"days": rep.get("days")}))
    return 0


def cmd_nightly(args) -> int:
    log = logging.getLogger("oura.nightly")
    code = cmd_download(args)
    if code == SIGN_IN_EXIT:
        return code
    importer.run()
    log.info("nightly done")
    return code


def cmd_login(_args) -> int:
    print("A browser window is opening. Sign in there; this tool never types your password.")
    ok = download.login()
    print("Signed in." if ok else "Timed out before sign-in finished.")
    return 0 if ok else 1


def cmd_serve(args) -> int:
    server.serve(port=args.port, db=args.db)
    return 0


def cmd_demo(args) -> int:
    db = Path(args.db).expanduser()
    if db.resolve() == paths.DB.resolve():
        print("refusing to write sample data into the real database", file=sys.stderr)
        return 1
    from .sample import write_sample
    with tempfile.TemporaryDirectory() as tmp:
        write_sample(Path(tmp))
        importer.run(raw_dir=Path(tmp), db=db, force=True)
    con = importer.connect(db)
    con.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('sample', '1')")
    con.commit()
    con.close()
    print(f"sample database written to {db}")
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="oura-local")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("login", help="sign in once in a visible browser").set_defaults(fn=cmd_login)
    sub.add_parser("download", help="fetch a ready export, request a new one").set_defaults(fn=cmd_download)
    imp = sub.add_parser("import", help="load CSVs into SQLite")
    imp.add_argument("--force", action="store_true", help="re-import unchanged files")
    imp.set_defaults(fn=cmd_import)
    nightly = sub.add_parser("nightly", help="download then import (used by launchd)")
    nightly.set_defaults(fn=cmd_nightly)
    srv = sub.add_parser("serve", help="run the dashboard on 127.0.0.1")
    srv.add_argument("--port", type=int, default=8780)
    srv.add_argument("--db", type=Path, default=None)
    srv.set_defaults(fn=cmd_serve)
    demo = sub.add_parser("demo", help="build a sample database (never the real one)")
    demo.add_argument("--db", required=True)
    demo.set_defaults(fn=cmd_demo)
    args = p.parse_args(argv)
    _setup_logging()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
