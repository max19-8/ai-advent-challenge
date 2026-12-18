#!/usr/bin/env bash
# Complete independent checks even if one component is unavailable.
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$HOME/.local/bin:$ANDROID_HOME/platform-tools:$PATH"
if ! command -v node >/dev/null && [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  set +u
  source "$HOME/.nvm/nvm.sh"
  set -u
fi
mkdir -p artifacts
status=0
step() {
  local name="$1"
  shift
  printf '\n--- %s ---\n' "$name"
  if (set -e; "$@") >"artifacts/$name.log" 2>&1; then
    echo "$name OK"
  else
    status=1
    echo "$name FAILED (artifacts/$name.log)"
    tail -12 "artifacts/$name.log"
  fi
}
containers() {
  if ! docker buildx version >/dev/null 2>&1; then
    brew install --formula docker-buildx || return 1
    local plugins="${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins"
    mkdir -p "$plugins" || return 1
    if [[ ! -e "$plugins/docker-buildx" ]]; then
      ln -s "$(brew --prefix docker-buildx)/bin/docker-buildx" "$plugins/docker-buildx" || return 1
    fi
    docker buildx version || return 1
  fi
  docker info >/dev/null 2>&1 || colima start --cpu 2 --memory 4 || return 1
  docker compose build || return 1
  node ops/init-local-env.mjs || return 1
  docker compose up -d --no-build --wait || return 1
  curl -fsS --retry 4 --retry-connrefused http://127.0.0.1:8080/api/v1/health || return 1
  curl -fsS http://127.0.0.1:8080/api/v1/destinations | node -e "if(JSON.parse(require('node:fs').readFileSync(0,'utf8')).length!==12)process.exit(1)"
}
step docker containers
if grep -q '"status":"ok"' artifacts/docker.log; then echo 'http://127.0.0.1:8080'; fi
step browser bash -ec 'pnpm exec playwright install chromium && pnpm run e2e'
step apk pnpm run apk
exit "$status"
