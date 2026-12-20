#!/usr/bin/env bash
# No production volumes, credentials, Telegram traffic or billable model calls.
set -euo pipefail
cd "$(dirname "$0")/.."
export MONITOR_TOKEN="$(openssl rand -hex 24)"
export OBSERVER_TOKEN="$(openssl rand -hex 24)"
export POLZA_API_KEY=unused TELEGRAM_BOT_TOKEN='' TELEGRAM_OWNER_ID=''
stack=(docker compose --env-file /dev/null -p "travel-drill-$$" -f compose.yaml -f tests/drill.yaml)
cleanup(){ "${stack[@]}" down -v --remove-orphans; }
trap cleanup EXIT
"${stack[@]}" build app
"${stack[@]}" up -d --no-build --wait --wait-timeout 120
pnpm --filter @travel/api exec tsx ../../tests/drill.ts

# Repeat through the same temporary API used for the pre-merge Telegram drill.
"${stack[@]}" exec -T -e APP_VERSION=preview-day-34 -e DRILL_CI=1 app node --input-type=module < ops/preview/incident.mjs
