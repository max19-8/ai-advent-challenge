#!/usr/bin/env bash
# Apply only the request size rule. Keep the existing container, TLS and env.
set -euo pipefail
cd "$(dirname "$0")/../.."
expected=$(shasum -a 256 ../day-34/ops/vps/Caddyfile | cut -d' ' -f1)
[[ $expected =~ ^[a-f0-9]{64}$ ]]
ssh -o HostKeyAlias=travel-vps -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$PWD/ops/known_hosts" -o IdentitiesOnly=yes -o ConnectTimeout=15 \
  -i "$HOME/.ssh/travel-explorer" root@62.113.107.210 "EXPECTED=$expected bash -se" <<REMOTE
set -euo pipefail
cd /opt/travel-explorer
exec 9>.deploy.lock
flock -w 120 9
tmp=\$(mktemp -d)
trap 'rm -rf "\$tmp"' EXIT
cat > "\$tmp/new" <<'CONF'
$(cat ops/vps/Caddyfile)
CONF
if ! cmp -s Caddyfile "\$tmp/new"; then
  echo "\$EXPECTED  Caddyfile" | sha256sum -c -
fi
docker compose exec -T caddy caddy validate --adapter caddyfile --config - < "\$tmp/new"
cp -p Caddyfile "\$tmp/old"
reload() { docker compose exec -T caddy caddy reload --adapter caddyfile --config - < "\$1"; }
if ! cat "\$tmp/new" > Caddyfile || ! reload "\$tmp/new"; then
  cat "\$tmp/old" > Caddyfile
  reload "\$tmp/old"
  exit 1
fi
echo 'Travel Lens · Caddy OK'
REMOTE
