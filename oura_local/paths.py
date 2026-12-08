import os
from pathlib import Path

HOME = Path(os.environ.get("OURA_LOCAL_HOME", "~/.oura-local")).expanduser()
BROWSER = HOME / "browser"
RAW = HOME / "raw"
LOGS = HOME / "logs"
DB = HOME / "oura.db"
STATE = HOME / "state.json"


def ensure() -> None:
    os.umask(0o077)
    for d in (HOME, BROWSER, RAW, LOGS):
        d.mkdir(parents=True, exist_ok=True)
    os.chmod(HOME, 0o700)
