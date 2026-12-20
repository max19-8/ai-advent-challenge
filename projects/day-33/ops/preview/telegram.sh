#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/travel-preview-33
exec 9>.bot.lock
flock -w 30 9
tmp=$(mktemp -d .bot.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
IFS= read -r token
IFS= read -r owner
[[ $token =~ ^[0-9]+:[A-Za-z0-9_-]{20,}$ && $owner =~ ^[1-9][0-9]{0,15}$ ]] || exit 2
printf '%s\n%s\n' "$token" "$owner" | docker compose exec -T app node --input-type=module -e '
import {readFileSync} from "node:fs"
if(process.env.APP_VERSION!=="preview-day-33")process.exit(1)
const [token,id]=readFileSync(0,"utf8").split("\n")
async function call(method,body={}){
  let r
  try{
    r=await fetch("https://api.telegram.org/bot"+token+"/"+method,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
      redirect:"error",signal:AbortSignal.timeout(12000)})
    const data=await r.json()
    if(r.ok&&data.ok)return data.result
    const reason=method==="getChat"&&r.status===400?"Проверьте личный ID и отправьте /start боту.":
      [401,404].includes(r.status)?"Проверьте действующий токен в BotFather.":
      r.status===429?"Слишком много запросов. Повторите позже.":"Ошибка ответа API."
    console.error("Telegram "+method+" HTTP "+r.status+". "+reason)
  }catch(e){
    // Never log the raw error, URL or response body. The URL contains the bot token.
    const codes=["ENOTFOUND","EAI_AGAIN","ECONNRESET","ETIMEDOUT","ECONNREFUSED","ENETUNREACH",
      "EHOSTUNREACH","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","CERT_HAS_EXPIRED","UNABLE_TO_VERIFY_LEAF_SIGNATURE"]
    const code=e.name==="TimeoutError"?"TIMEOUT":codes.includes(e.cause?.code)?e.cause.code:
      e.name==="SyntaxError"?"INVALID_JSON":"NETWORK_ERROR"
    console.error("Telegram "+method+" с VPS: "+code+(r?" HTTP "+r.status:"")+". Проверить токен не удалось.")
  }
  process.exit(1)
}
const bot=await call("getMe")
if((await call("getWebhookInfo")).url){console.error("У бота уже есть webhook");process.exit(1)}
const chat=await call("getChat",{chat_id:id})
if(chat.type!=="private"||String(chat.id)!==id)process.exit(1)
console.log("Telegram @"+bot.username+" доступен, личный чат найден")
'
printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_OWNER_ID=%s\n' "$token" "$owner" > "$tmp/new"
unset token owner
cp telegram.env "$tmp/old"
mv "$tmp/new" telegram.env
restart_bot(){ docker compose up -d --no-deps --force-recreate --wait --wait-timeout 100 observer; }
if ! restart_bot; then
  mv "$tmp/old" telegram.env
  restart_bot
  exit 1
fi
echo 'Проверьте /status в личном чате с ботом.'
