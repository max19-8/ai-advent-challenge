#!/usr/bin/env bash
# Isolated preview over SSH. Only built bundles and public configuration go into the archive.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
dest=root@62.113.107.210
remote=/opt/travel-preview-34
ssh_admin=(ssh -T -o HostKeyAlias=travel-vps -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$PWD/ops/known_hosts" -o IdentitiesOnly=yes -o ConnectTimeout=15 -i "$HOME/.ssh/travel-explorer")
case "${1:-up}" in
  budget)
    script=$(base64 < ops/preview/budget.sh | tr -d '\n')
    "${ssh_admin[@]}" "$dest" "bash -c \"\$(echo $script | base64 -d)\""
    exit 0 ;;
  load)
    cmp -s ../day-33/apps/api/package.json apps/api/package.json || { echo 'Runtime dependencies differ'; exit 1; }
    pnpm --filter @travel/api run build
    folder=$(mktemp -d)
    trap 'rm -rf "$folder"' EXIT
    cp apps/api/dist/main.js ops/preview/load.mjs "$folder/"
    pnpm --filter @travel/api exec esbuild ../../packages/shared/src/index.ts --platform=node --format=esm --bundle --outfile="$folder/client.mjs"
    script=$(base64 < ops/preview/load.sh | tr -d '\n')
    COPYFILE_DISABLE=1 tar -C "$folder" -czf - main.js client.mjs load.mjs |
      "${ssh_admin[@]}" "$dest" "bash -c \"\$(echo $script | base64 -d)\""
    exit 0 ;;
  up)
    cmp -s ../day-33/apps/api/package.json apps/api/package.json || { echo 'Runtime dependencies differ'; exit 1; }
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
  diagnostics)
    "${ssh_admin[@]}" "$dest" "cd $remote && docker compose exec -T observer node --input-type=module -" <<'JS'
import {DatabaseSync} from 'node:sqlite'
const db=new DatabaseSync('/srv/data/monitor.sqlite',{readOnly:true})
const rows=db.prepare("SELECT at,data FROM calls WHERE json_extract(data,'$.origin')='observer' ORDER BY at DESC LIMIT 20").all()
db.close()
for(const row of rows.reverse()){
  const c=JSON.parse(row.data)
  console.log(new Date(Number(row.at)+14400000).toISOString().slice(0,19),'шаг',c.step,'HTTP',c.status,c.error??'OK',c.tools)
}
JS
    exit 0 ;;
  notifications)
    folder=$(mktemp -d)
    trap 'rm -rf "$folder"' EXIT
    pnpm --filter @travel/api exec esbuild ../../ops/preview/notifications.ts --platform=node --bundle --packages=external --outfile="$folder/check.cjs"
    "${ssh_admin[@]}" "$dest" "cd $remote && curl -fsS http://127.0.0.1:3410/api/v1/health | grep -q preview-day-34 && docker compose exec -T observer node --input-type=commonjs -" < "$folder/check.cjs"
    exit 0 ;;
  observer)
    pnpm --filter @travel/api run build
    "${ssh_admin[@]}" "$dest" "cd $remote && bash -ec '
      umask 077
      exec 9>.bot.lock
      flock -w 30 9
      curl -fsS http://127.0.0.1:3410/api/v1/health | grep -q preview-day-34
      test -s telegram.env
      cat > dist/observer.next
      docker compose exec -T observer node --check - < dist/observer.next
      chmod 644 dist/observer.next
      mv dist/observer.next dist/observer.js
      docker compose restart observer
    '" < apps/api/dist/observer.js
    exit 0 ;;
  telegram)
    export LC_ALL=C
    read -rs -p 'Токен бота из BotFather целиком, включая цифры до двоеточия: ' bot
    echo
    bot=${bot%$'\r'}
    if ! [[ $bot =~ ^[0-9]+:[A-Za-z0-9_-]{20,}$ ]]; then
      echo 'Неверный формат токена. Скопируйте только строку вида 123456789:ABC… из BotFather.' >&2
      exit 2
    fi
    for attempt in 1 2 3; do
      read -rs -p 'Ваш личный Telegram ID (только цифры): ' owner || exit 2
      echo
      owner=${owner%$'\r'}
      if [[ $owner =~ ^[1-9][0-9]{0,15}$ ]]; then break; fi
      echo 'Неверный формат Telegram ID. Нужны только цифры без Id:, @ и пробелов.' >&2
      if [[ $attempt == 3 ]]; then exit 2; fi
    done
    script=$(base64 < ops/preview/telegram.sh | tr -d '\n')
    printf '%s\n%s\n' "$bot" "$owner" |
      "${ssh_admin[@]}" "$dest" "bash -c \"\$(echo $script | base64 -d)\""
    exit 0 ;;
  down)
    "${ssh_admin[@]}" "$dest" "cd $remote && docker compose down && : > telegram.env"
    exit 0 ;;
  *) echo 'Usage: bash ops/preview.sh [up|open|budget|load|check|diagnostics|notifications|observer|telegram|incident|down]' >&2; exit 2 ;;
esac
if [[ -s "$HOME/.local/share/travel-explorer/monitor-token" ]]; then
  tr -d '\n' < "$HOME/.local/share/travel-explorer/monitor-token" | pbcopy
  echo 'Пароль панели скопирован. Вставьте его только в поле пароля панели.'
fi
echo 'Оставьте терминал открытым. Для закрытия туннеля нажмите Ctrl+C.'
echo 'Сайт http://127.0.0.1:3410/ · панель http://127.0.0.1:3410/monitor'
exec "${ssh_admin[@]}" -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -N -L 127.0.0.1:3410:127.0.0.1:3410 "$dest"
