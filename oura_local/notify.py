import subprocess

_SCRIPT = [
    "-e", "on run argv",
    "-e", "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e", "end run",
]


def notify(title: str, message: str) -> None:
    subprocess.run(["/usr/bin/osascript", *_SCRIPT, title, message], check=False, timeout=15)
