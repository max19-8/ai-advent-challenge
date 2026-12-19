#!/usr/bin/env bash
# Isolated preview over SSH. Only built bundles and public configuration go into the archive.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
dest=root@62.113.107.210
remote=/opt/travel-preview-33
ssh_admin=(ssh -T -o HostKeyAlias=travel-vps -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$PWD/ops/known_hosts" -o IdentitiesOnly=yes -o ConnectTimeout=15 -i "$HOME/.ssh/travel-explorer")
case "${1:-up}" in
  up)
    cmp -s ../day-32/pnpm-lock.yaml pnpm-lock.yaml || { echo 'Runtime dependencies differ'; exit 1; }
    pnpm run build
    folder=$(mktemp -d)
    trap 'rm -rf "$folder"' EXIT
    cp -R apps/api/dist "$folder/dist"
    cp -R apps/web/dist "$folder/web"
    cp ops/preview/{compose.yaml,activate.sh} ops/vps/{monitoring.yaml,prometheus.yml} "$folder/"
    COPYFILE_DISABLE=1 tar -C "$folder" -czf - dist web compose.yaml activate.sh prometheus.yml monitoring.yaml |
      "${ssh_admin[@]}" "$dest" "set -eu; umask 077; install -d -m 700 $remote; cd $remote; tar -xzf - --no-same-owner; bash activate.sh"
    ;;
  open) ;;
  check)
    node ops/preview/check.mjs
    exit 0 ;;
  incident)
    "${ssh_admin[@]}" "$dest" "cd $remote && docker compose exec -T app node --input-type=module" < ops/preview/incident.mjs
    exit 0 ;;
  telegram)
    read -rs -p 'Токен отдельного бота из BotFather: ' bot
    echo
    read -rs -p 'Ваш числовой Telegram ID: ' owner
    echo
    [[ $bot =~ ^[0-9]+:[A-Za-z0-9_-]{20,}$ && $owner =~ ^[1-9][0-9]{0,15}$ ]] || { echo 'Проверьте формат токена и ID'; exit 2; }
    script=$(base64 < ops/preview/telegram.sh | tr -d '\n')
    printf '%s\n%s\n' "$bot" "$owner" |
      "${ssh_admin[@]}" "$dest" "bash -c \"\$(echo $script | base64 -d)\""
    exit 0 ;;
  down)
    "${ssh_admin[@]}" "$dest" "cd $remote && docker compose down && : > telegram.env"
    exit 0 ;;
  *) echo 'Usage: bash ops/preview.sh [up|open|check|telegram|incident|down]' >&2; exit 2 ;;
esac
if [[ -s "$HOME/.local/share/travel-explorer/monitor-token" ]]; then
  tr -d '\n' < "$HOME/.local/share/travel-explorer/monitor-token" | pbcopy
  echo 'Пароль панели скопирован. Вставьте его только в поле пароля панели.'
fi
echo 'Оставьте терминал открытым. Для закрытия туннеля нажмите Ctrl+C.'
echo 'Сайт http://127.0.0.1:3310/ · панель http://127.0.0.1:3310/monitor'
exec "${ssh_admin[@]}" -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -N -L 127.0.0.1:3310:127.0.0.1:3310 "$dest"
