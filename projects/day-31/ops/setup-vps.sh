#!/usr/bin/env bash
# Run on the Mac using the existing administrator key.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  --restore)
    gh auth status --hostname github.com
    [[ -r "$HOME/.ssh/travel-github-actions.pub" ]]
    ;;
  "") ;;
  *) echo "Usage: $0 [--restore]" >&2; exit 2 ;;
esac
host=root@62.113.107.210
opts=(-o HostKeyAlias=travel-vps -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$PWD/ops/known_hosts" -o IdentitiesOnly=yes -o ConnectTimeout=15)
admin=(ssh "${opts[@]}" -i "$HOME/.ssh/travel-explorer" "$host")
test -s .env || { echo 'Нет локального .env' >&2; exit 1; }
if [[ "${1:-}" == --restore ]]; then
  "${admin[@]}" 'bash -se' < ops/bootstrap-ubuntu.sh
fi
COPYFILE_DISABLE=1 tar -C ops/vps -cf - compose.yaml Caddyfile deploy.sh | "${admin[@]}" '
  set -eu
  umask 077
  install -d -m 700 /opt/travel-explorer /etc/travel-explorer
  cd /opt/travel-explorer
  tar -xf - --no-same-owner
  chmod 700 deploy.sh
  docker compose version
  command -v flock >/dev/null
'
node --input-type=module <<'JS' | "${admin[@]}" '
  set -eu
  umask 077
  cd /etc/travel-explorer
  if [ -s app.env ]; then
    cat >/dev/null
    echo "Existing app.env preserved"
  else
    tmp=$(mktemp)
    trap "rm -f -- $tmp" EXIT
    cat > "$tmp"
    grep -q "^POLZA_API_KEY=." "$tmp"
    install -m 600 "$tmp" app.env
  fi
  cd /opt/travel-explorer
  DIGEST=sha256:$(printf "%064d" 0) REVISION=setup docker compose config --quiet
'
import {parseEnv} from 'node:util'
import {readFileSync} from 'node:fs'
const key=parseEnv(readFileSync('.env','utf8')).POLZA_API_KEY
if(!key || !/^[a-zA-Z0-9._=-]+$/.test(key)) throw Error('Проверьте формат POLZA_API_KEY')
console.log('POLZA_API_KEY='+key)
JS
if [[ "${1:-}" == --restore ]]; then
  # Only the public deployment key goes to the server. Skip an existing authorized entry.
  ssh-keygen -lf "$HOME/.ssh/travel-github-actions.pub" >/dev/null
  "${admin[@]}" '
    set -eu
    read -r type blob comment
    [ "$type" = ssh-ed25519 ] && [ -n "$blob" ] || exit 1
    install -d -m 700 /root/.ssh
    file=/root/.ssh/authorized_keys
    touch "$file"
    chmod 600 "$file"
    if ! grep -Fq -- "$blob" "$file"; then
      printf "\nrestrict,command=\"/opt/travel-explorer/deploy.sh\" %s %s github-actions\n" "$type" "$blob" >> "$file"
    fi
  ' < "$HOME/.ssh/travel-github-actions.pub"
fi
ssh "${opts[@]}" -o BatchMode=yes -i "$HOME/.ssh/travel-github-actions" "$host" probe
if [[ "${1:-}" == --restore ]]; then
  gh workflow run day-31.yml --ref main --repo max19-8/ai-advent-challenge
fi
