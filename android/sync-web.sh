#!/bin/sh
# 把網頁檔複製進 APK assets（來源：xixi-test 的 目前的網頁版本）
set -e
SRC="${1:-$(dirname "$0")/..}"; DST="$(dirname "$0")/app/src/main/assets/www"
rm -rf "$DST"; mkdir -p "$DST"
for f in app.js core.js stocks.js demo.js transfer.js cloud-backup.js native-drive.js android-shim.js sw.js manifest.webmanifest icon.svg icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png favicon.png privacy.html; do cp "$SRC/$f" "$DST/"; done
# Android assets omit the legal copy specific to the web test site.
sed '/^<template id="testSiteCloudDisclosure">/d' "$SRC/index.html" > "$DST/index.html"
