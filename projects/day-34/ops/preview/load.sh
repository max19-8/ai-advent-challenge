#!/usr/bin/env bash
set -euo pipefail
umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
tar -xzf - -C "$dir" --no-same-owner main.js client.mjs load.mjs
chmod 644 "$dir"/{main.js,client.mjs,load.mjs}
chmod 755 "$dir"
digest=$(sed -n 's/^DIGEST=//p' /opt/travel-explorer/.env)
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
image=ghcr.io/max19-8/ai-advent-challenge/travel@$digest
docker run --rm --pull never --network none --no-healthcheck --read-only \
  --tmpfs /tmp:rw,nosuid,size=24m,mode=1777 --memory 160m --cpus 0.5 \
  --mount "type=bind,src=$dir,dst=/srv/dist,readonly" "$image" node --max-old-space-size=96 dist/load.mjs
