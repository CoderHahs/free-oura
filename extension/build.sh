#!/bin/sh
# Build the unpacked extension in dist/extension and a zip for the Chrome Web Store.
# The dashboard files come from oura_local/static, so the web app, the local server
# and the extension all share one front end.
set -eu
cd "$(dirname "$0")/.."
OUT=dist/extension
rm -rf "$OUT" && mkdir -p "$OUT"
cp extension/manifest.json extension/background.js extension/hub.js extension/hub-main.js extension/icon-*.png "$OUT"/
cp oura_local/static/index.html oura_local/static/app.js oura_local/static/style.css \
   oura_local/static/importer.mjs oura_local/static/zip.mjs oura_local/static/store.mjs "$OUT"/
(cd "$OUT" && rm -f ../free-oura-extension.zip && zip -qr ../free-oura-extension.zip .)
echo "Built $OUT and dist/free-oura-extension.zip"
