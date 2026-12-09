#!/bin/sh
# 依建置類型產出 Android WebView 資源。
set -e
SRC="${1:-$(dirname "$0")/..}"
OUTPUT="${2:-$(dirname "$0")/app/build/generated/xixiWeb/release}"
VARIANT="${3:-release}"
DST="$OUTPUT/www"
case "$VARIANT" in debug|release) ;; *) exit 2 ;; esac
rm -rf "$DST"; mkdir -p "$DST"
for f in app.js core.js stocks.js transfer.js cloud-backup.js native-drive.js icon.svg icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png favicon.png privacy.html; do
    cp "$SRC/$f" "$DST/"
done
if [ "$VARIANT" = debug ]; then
    cp "$SRC/demo.js" "$DST/"
    cp "$SRC/index.html" "$DST/"
    cp "$SRC/manifest.webmanifest" "$DST/"
else
    sed -E '/id="demoBanner"/d; s/（內測版）//g; s/ 內測版//g; s@<script src="demo\.js\?v=[0-9]+"></script>@@' "$SRC/index.html" > "$DST/index.html"
    sed 's/（內測版）//g' "$SRC/manifest.webmanifest" > "$DST/manifest.webmanifest"
fi
