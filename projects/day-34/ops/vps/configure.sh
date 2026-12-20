#!/usr/bin/env bash
# Runs from a private staging directory via administrator SSH, never via deploy key.
set -euo pipefail
umask 077
target=/opt/travel-explorer
secrets=/etc/travel-explorer
exec 9>"$target/.deploy.lock"
flock -w 90 9
random_token(){ od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
if [[ ! -s $secrets/dashboard.env ]]; then
  printf 'MONITOR_TOKEN=%s\n' "$(random_token)" > "$secrets/dashboard.env"
fi
if [[ ! -s $secrets/monitoring.env ]]; then
  printf 'OBSERVER_TOKEN=%s\nDAILY_BUDGET_RUB=50\n' "$(random_token)" > "$secrets/monitoring.env"
fi
touch "$secrets/telegram.env"
chmod 600 "$secrets"/{app,dashboard,monitoring,telegram}.env
grep -Eq '^MONITOR_TOKEN=[0-9a-f]{64}$' "$secrets/dashboard.env"
grep -Eq '^OBSERVER_TOKEN=[0-9a-f]{64}$' "$secrets/monitoring.env"
grep -q '^POLZA_API_KEY=.' "$secrets/app.env"
DIGEST=sha256:$(printf '%064d' 0) REVISION=setup docker compose --profile monitoring config --quiet
# Files are staged on the same filesystem. No running container is restarted here.
chmod 644 prometheus.yml
chmod 700 deploy.sh telegram.sh
for file in monitoring.yaml prometheus.yml Caddyfile compose.yaml telegram.sh deploy.sh; do
  mv -f "$file" "$target/$file"
done
# Only stdout of this command goes to the protected file on the administrator's Mac.
sed -n 's/^MONITOR_TOKEN=//p' "$secrets/dashboard.env"
