#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools:$HOME/.local/bin:$PATH"
apk=artifacts/travel-local.apk
if [[ ! -f "$apk" || "$apk" -ot packages/shared/assets/destinations.png ]]; then
  echo 'Дождитесь окончания сборки обновлённого APK.'
  exit 1
fi
curl -fsS http://127.0.0.1:8080/api/v1/health
echo
adb devices -l
adb -d reverse tcp:3100 tcp:8080
adb -d install -r "$apk"
adb -d shell am start -n dev.aiadvent.travelexplorer/.MainActivity
