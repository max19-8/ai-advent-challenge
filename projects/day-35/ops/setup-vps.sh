#!/usr/bin/env bash
# Run on the Mac using the existing administrator key.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
case "${1:-}" in
  --restore)
    gh auth status --hostname github.com
    [[ -r "$HOME/.ssh/travel-github-actions.pub" ]]
    ;;
  ""|--telegram) ;;
  *) echo "Usage: $0 [--restore|--telegram]" >&2; exit 2 ;;
esac
host=root@62.113.107.210
opts=(-o HostKeyAlias=travel-vps -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$PWD/ops/known_hosts" -o IdentitiesOnly=yes -o ConnectTimeout=15)
admin=(ssh "${opts[@]}" -i "$HOME/.ssh/travel-explorer" "$host")
if [[ "${1:-}" == --telegram ]]; then
  read -rsp 'Токен Telegram из BotFather: ' bot
  echo
  read -rp 'Ваш личный числовой Telegram ID: ' owner
  [[ $bot =~ ^[0-9]+:[A-Za-z0-9_-]{20,}$ && $owner =~ ^[1-9][0-9]{0,18}$ ]] || {
    echo 'Неверный формат токена или ID.' >&2; exit 1
  }
  printf '%s\n%s\n' "$bot" "$owner" | "${admin[@]}" 'bash /opt/travel-explorer/telegram.sh'
  unset bot owner
  exit 0
fi
if [[ "${1:-}" == --restore ]]; then
  "${admin[@]}" 'bash -se' < ops/bootstrap-ubuntu.sh
fi
node --input-type=module <<'JS' | "${admin[@]}" '
  set -eu
  umask 077
  install -d -m 700 /opt/travel-explorer /etc/travel-explorer
  cd /etc/travel-explorer
  if [ -s app.env ]; then
    cat >/dev/null
  else
    tmp=$(mktemp)
    trap "rm -f -- $tmp" EXIT
    cat > "$tmp"
    grep -q "^POLZA_API_KEY=." "$tmp" || { echo "Нет ключа Polza" >&2; exit 1; }
    install -m 600 "$tmp" app.env
  fi
'
import {parseEnv} from 'node:util'
import {existsSync,readFileSync} from 'node:fs'
const key=process.env.POLZA_API_KEY || (existsSync('.env') && parseEnv(readFileSync('.env','utf8')).POLZA_API_KEY)
if(key && /^[a-zA-Z0-9._=-]+$/.test(key)) console.log('POLZA_API_KEY='+key)
JS
localdir="$HOME/.local/share/travel-explorer"
mkdir -p "$localdir"
tmp=$(mktemp "$localdir/.dashboard.XXXXXX")
trap 'rm -f "$tmp"' EXIT
COPYFILE_DISABLE=1 tar -C ops/vps -cf - configure.sh telegram.sh compose.yaml Caddyfile deploy.sh monitoring.yaml prometheus.yml | "${admin[@]}" '
  set -eu
  umask 077
  cd /opt/travel-explorer
  staging=$(mktemp -d "$PWD/.setup.XXXXXX")
  trap "rm -rf -- $staging" EXIT
  cd "$staging"
  tar -xf - --no-same-owner
  bash configure.sh
' > "$tmp"
[[ $(wc -l < "$tmp") -eq 1 ]] && grep -Eq '^[a-f0-9]{64}$' "$tmp" || exit 1
mv -f "$tmp" "$localdir/monitor-token"
echo "Ключ для панели сохранён в $localdir/monitor-token"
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
