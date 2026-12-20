#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export PORT=3510 METRICS_PORT=0 HOST=127.0.0.1
if [[ ! -d node_modules ]]; then pnpm install --frozen-lockfile; fi
pnpm run lens:setup
node ops/init-local-env.mjs
pnpm run build
echo 'Travel Lens · http://127.0.0.1:3510/'
cd apps/api
exec node dist/main.js
