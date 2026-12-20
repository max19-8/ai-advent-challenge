#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$HOME/.local/bin:$ANDROID_HOME/platform-tools:/opt/homebrew/bin:$PATH"
if ! command -v node >/dev/null && [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  set +u
  source "$HOME/.nvm/nvm.sh"
  set -u
fi
node -e "if(Number(process.versions.node.split('.')[0])<24)throw Error('Node.js 24+ required')"
node --version
pnpm --version
adb version
java -version
if [[ "${1:-}" == --local-only ]]; then
  pnpm -r list --depth -1
  exit 0
fi
curl --fail --silent --show-error --max-time 15 https://registry.npmjs.org/esbuild/latest -o /dev/null
pnpm install --frozen-lockfile
if [[ "${1:-}" == --with-docker ]]; then
  if ! command -v docker >/dev/null; then
    brew install --formula colima docker docker-compose
    plugins="${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins"
    mkdir -p "$plugins"
    if [[ ! -e "$plugins/docker-compose" ]]; then
      ln -s "$(brew --prefix docker-compose)/bin/docker-compose" "$plugins/docker-compose"
    fi
    colima start --cpu 2 --memory 4
  fi
  docker compose version
  docker info >/dev/null
  node ops/init-local-env.mjs
  docker compose config --quiet
fi
pnpm run check
pnpm run test
pnpm run build
