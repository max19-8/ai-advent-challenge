#!/usr/bin/env bash
# Forced SSH command. Never execute caller-provided shell text.
set -euo pipefail
umask 077
cd /opt/travel-explorer
case "${SSH_ORIGINAL_COMMAND:-}" in
  probe) echo 'travel-deploy ready'; exit 0 ;;
  deploy) ;;
  *) echo 'Expected probe or deploy' >&2; exit 2 ;;
esac
IFS= read -rt 15 digest
IFS= read -rt 15 revision
IFS= read -rt 15 actor
[[ $digest =~ ^sha256:[0-9a-f]{64}$ && $revision =~ ^[0-9a-f]{40}$ && $actor =~ ^[a-zA-Z0-9_-]+(\[bot\])?$ ]] || exit 2
IFS= read -rt 15 token
[[ -n $token ]] || exit 2
exec 9>.deploy.lock
flock -w 90 9
auth=$(mktemp -d)
trap 'rm -rf "$auth"; rm -f .candidate' EXIT
image=ghcr.io/max19-8/ai-advent-challenge/travel
printf '%s\n' "$token" | docker --config "$auth" login ghcr.io -u "$actor" --password-stdin
unset token
docker --config "$auth" pull "$image@$digest"
rm -rf "$auth"
[[ $(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image@$digest") == "$revision" ]]
printf 'DIGEST=%s\nREVISION=%s\n' "$digest" "$revision" > .candidate
# Older images have no observer entrypoint. The profile follows the release
# and is recovered with its digest on rollback, including day 32.
stack=$(docker image inspect --format '{{index .Config.Labels "travel.monitoring"}}' "$image@$digest")
if [[ $stack == 33 ]]; then
  printf 'COMPOSE_PROFILES=monitoring\n' >> .candidate
fi
origin=https://travel.62-113-107-210.sslip.io
scraping() {
  docker compose --env-file "$1" exec -T app node -e '
    fetch("http://prometheus:9090/api/v1/targets?state=active",{signal:AbortSignal.timeout(4000)})
      .then(r=>r.json())
      .then(r=>process.exit(r.data.activeTargets.some(t=>t.labels.job==="travel" && t.health==="up")?0:1))
      .catch(()=>process.exit(1))'
}
activate() {
  local cfg=$1 rev
  rev=$(sed -n 's/^REVISION=//p' "$cfg") || return 1
  local monitoring=no
  if grep -qx 'COMPOSE_PROFILES=monitoring' "$cfg"; then
    monitoring=yes
  else
    docker compose --env-file "$cfg" --profile monitoring stop prometheus observer || return 1
  fi
  docker compose --env-file "$cfg" up -d --wait --wait-timeout 100 || return 1
  for i in {1..24}; do
    if { [[ $monitoring == no ]] || scraping "$cfg"; } &&
       curl -fsS --max-time 5 "$origin/api/v1/health" | grep -Fq "\"version\":\"$rev\"" &&
       curl -fsS --max-time 5 "$origin/" >/dev/null &&
       curl -fsS --max-time 5 "$origin/api/v1/destinations" >/dev/null; then
      return 0
    fi
    sleep 5
  done
  return 1
}
# After a successful atomic rename there is no candidate left to roll back.
finish() {
  local result=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -f .candidate ]]; then
    echo 'Deployment failed or interrupted' >&2
    if [[ -f .env ]]; then
      echo 'Restoring previous release' >&2
      activate .env || echo 'Rollback failed' >&2
    else
      docker compose --env-file .candidate stop || echo 'Could not stop initial release' >&2
    fi
    rm -f .candidate
  fi
  exit "$result"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
activate .candidate
if [[ -f .env ]]; then cp .env .previous; fi
mv .candidate .env
echo "Healthy: $revision"
