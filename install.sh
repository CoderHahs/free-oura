#!/bin/zsh
# Install oura-local into ~/.oura-local/venv and load the 10:00 launchd job.
# Run from your own Terminal (launchctl bootstrap is refused from agent shells).
set -euo pipefail
cd "${0:A:h}"
umask 077

OL="$HOME/.oura-local"
mkdir -p "$OL"/{browser,raw,logs}
chmod 700 "$OL"

PY="${OURA_PYTHON:-python3}"
[[ -x "$OL/venv/bin/python" ]] || "$PY" -m venv "$OL/venv"
"$OL/venv/bin/pip" install -q --upgrade .
"$OL/venv/bin/playwright" install chromium

LABEL=local.free-oura.nightly
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
sed "s#__HOME__#$HOME#g" "launchd/$LABEL.plist" > "$PLIST"
plutil -lint "$PLIST"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl print "gui/$(id -u)/$LABEL" | grep -E '^\s*(state|program) =' || true
echo "Installed. Runs daily at 10:00. Logs: $OL/logs/"
