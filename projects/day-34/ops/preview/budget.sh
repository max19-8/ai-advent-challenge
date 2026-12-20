#!/usr/bin/env bash
set -euo pipefail
cd /opt/travel-preview-34
exec 9>.budget.lock
flock -n 9 || { echo 'Проверка бюджета уже запущена'; exit 1; }
preview(){
  curl -fsS http://127.0.0.1:3410/api/v1/health | grep -q preview-day-34
}
preview
compose=(docker compose -p travel-preview-34 -f compose.yaml)
start=(up -d --no-deps --force-recreate --wait --wait-timeout 90 app)
id=$("${compose[@]}" ps -q app)
[[ -n "$id" && $(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$id") == travel-preview-34 ]]
override=$(mktemp ./budget.XXXXXX)
restore(){
  trap - EXIT INT HUP TERM
  rm -f "$override"
  "${compose[@]}" "${start[@]}" </dev/null
  preview
  echo 'Обычные настройки тестового сайта восстановлены.'
}
trap restore EXIT
trap 'exit 1' INT HUP TERM
printf 'services:\n  app:\n    environment:\n      DAILY_BUDGET_RUB: "0"\n' > "$override"
"${compose[@]}" -f "$override" "${start[@]}" </dev/null
preview
"${compose[@]}" exec -T app node -e 'if(process.env.DAILY_BUDGET_RUB!=="0")process.exit(1)' </dev/null
echo 'Бюджет тестового сайта 0 ₽. Нажмите Enter после проверки. Автовозврат через 5 минут.'
read -rt 300 _ || true
