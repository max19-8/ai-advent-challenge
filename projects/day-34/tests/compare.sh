#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .data
# Resolve day 33's unchanged dependencies from this workspace in a clean checkout.
NODE_PATH="$PWD/node_modules" pnpm --filter @travel/api exec esbuild ../../tests/compare.ts --bundle --platform=node --alias:@travel/shared=../../packages/shared/src/index.ts --outfile=../../.data/compare.cjs
if [[ ${1:-} == --live || ${1:-} == --fresh || ${1:-} == --probe || ${1:-} == --select || ${1:-} == --day34 || ${1:-} == --alternatives ]]; then
  # Only the explicit live mode reads a key. Never print the value.
  if [[ -z ${POLZA_API_KEY:-} ]]; then
    for config in .env "$HOME/Projects/ai-advent-challenge/.env"; do
      [[ -r "$config" ]] || continue
      POLZA_API_KEY=$(node -e "process.stdout.write(require('node:util').parseEnv(require('node:fs').readFileSync(process.argv[1],'utf8')).POLZA_API_KEY||'')" "$config")
      [[ -n $POLZA_API_KEY ]] && break
    done
  fi
  if [[ -z ${POLZA_API_KEY:-} ]]; then
    read -rs -p 'Ключ Polza (скрытый ввод): ' POLZA_API_KEY
    echo
  fi
  export POLZA_API_KEY
fi
node .data/compare.cjs "$@"
