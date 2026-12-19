#!/usr/bin/env bash
# CI only. Re-sign the aligned Expo release with the stable cloud key.
set -euo pipefail
umask 077
: "${ANDROID_KEYSTORE_BASE64:?Missing Android keystore}" "${ANDROID_KEYSTORE_PASSWORD:?Missing signing password}"
tools="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}"
input=artifacts/travel-cloud.apk
output=artifacts/travel-signed.apk
"$tools/aapt" dump badging "$input" | grep "^package: name='dev.aiadvent.travelexplorer.cloud'" >/dev/null
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$tmp/key.p12"
unset ANDROID_KEYSTORE_BASE64
"$tools/apksigner" sign --ks "$tmp/key.p12" --ks-key-alias travel \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEYSTORE_PASSWORD \
  --out "$tmp/signed.apk" "$input"
"$tools/apksigner" verify --print-certs "$tmp/signed.apk"
mv "$tmp/signed.apk" "$output"
