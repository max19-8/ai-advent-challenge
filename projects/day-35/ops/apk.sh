#!/usr/bin/env bash
# Expo bundles JS and applies the test signature. The main workflow re-signs the cloud APK.
set -euo pipefail
cd "$(dirname "$0")/../apps/mobile"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export EXPO_PUBLIC_API_URL="${EXPO_PUBLIC_API_URL:-http://127.0.0.1:3100}"
export NODE_ENV=production
case "$EXPO_PUBLIC_API_URL" in
  http://127.0.0.1:3100) variant=local ;;
  https://*)
    variant=cloud
    if [[ "${GITHUB_EVENT_NAME:-}" == pull_request ]]; then variant=preview; fi
    ;;
  *) echo "Use the local adb endpoint or HTTPS" >&2; exit 1 ;;
esac
pnpm exec expo prebuild --no-install --platform android
(cd android && ./gradlew :app:assembleRelease)
mkdir -p ../../artifacts
cp android/app/build/outputs/apk/release/app-release.apk ../../artifacts/travel-$variant.apk
echo "Built APK: artifacts/travel-$variant.apk"
