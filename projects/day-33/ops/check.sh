#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm install --frozen-lockfile
pnpm run check
pnpm run test
bash tests/deploy.sh
pnpm run build
pnpm exec playwright install chromium
pnpm run e2e
pnpm --filter @travel/mobile bundle
pnpm run apk
node ops/init-local-env.mjs
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8080/api/v1/health
curl -fsS http://127.0.0.1:8080/api/v1/destinations | node -e "if(JSON.parse(require('node:fs').readFileSync(0,'utf8')).length!==12)process.exit(1)"
