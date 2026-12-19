#!/usr/bin/env bash
# Credentials arrive only on stdin through the admin SSH connection.
set -euo pipefail
umask 077
cd /opt/travel-explorer
exec 9>.deploy.lock
flock -w 90 9
grep -qx COMPOSE_PROFILES=monitoring .env || { echo 'Сначала разверните день 33.' >&2; exit 1; }
secrets=/etc/travel-explorer
tmp=$(mktemp -d "$secrets/.bot.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
IFS= read -r token
IFS= read -r owner
[[ $token =~ ^[0-9]+:[A-Za-z0-9_-]{20,}$ && $owner =~ ^[1-9][0-9]{0,18}$ ]] || exit 2
printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_OWNER_ID=%s\n' "$token" "$owner" > "$tmp/new"
unset token owner
cp "$secrets/telegram.env" "$tmp/old"
mv -f "$tmp/new" "$secrets/telegram.env"
restart_bot(){ docker compose up -d --no-deps --force-recreate --wait --wait-timeout 100 observer; }
if ! restart_bot; then
  mv -f "$tmp/old" "$secrets/telegram.env"
  restart_bot
  exit 1
fi
