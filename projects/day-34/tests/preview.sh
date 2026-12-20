#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp ops/preview/compose.yaml ops/vps/{monitoring.yaml,prometheus.yml} "$tmp/"
sed "s|/etc/travel-explorer/|$tmp/|g" ops/preview/compose.yaml > "$tmp/compose.yaml"
touch "$tmp"/{app,monitoring,dashboard,telegram}.env
IMAGE=travel:test docker compose -f "$tmp/compose.yaml" config --format json | node -e '
const {strict:assert}=require("node:assert")
const {name,services:s,volumes:v}=JSON.parse(require("fs").readFileSync(0,"utf8"))
assert.equal(name,"travel-preview-34")
assert.equal(s.app.ports[0].host_ip,"127.0.0.1")
assert.equal(s.app.ports[0].published,"3410")
assert.equal(s.observer.ports,undefined)
assert.equal(s.prometheus.ports,undefined)
assert.equal(v.usage.name,"travel-preview-34_usage")
for(const a of [s.app,s.observer]){
  assert.ok(a.volumes.some(x=>x.target==="/srv/data"&&x.source==="usage"))
  assert.ok(a.volumes.some(x=>x.target==="/srv/dist"&&x.read_only))
}
console.log("Preview config OK")
'
for file in ops/preview.sh ops/preview/*.sh; do bash -n "$file"; done
for file in ops/preview/*.mjs; do node --check "$file"; done
# Invalid input must be rejected locally before any SSH operation.
export tmp
ssh(){ touch "$tmp/ssh-called"; return 1; }
export -f ssh
dummy=123456789:abcdefghijklmnopqrstu
if printf 'invalid\n12345\n' | bash ops/preview.sh telegram >"$tmp/result" 2>&1; then exit 1; fi
grep -q 'формат токена' "$tmp/result"
if printf '%s\n@name\n' "$dummy" | bash ops/preview.sh telegram >"$tmp/result" 2>&1; then exit 1; fi
grep -q 'формат Telegram ID' "$tmp/result"
test ! -e "$tmp/ssh-called"
ssh(){ cat > "$tmp/input"; }
export -f ssh
printf '%s\r\n\n12345\r\n' "$dummy" | bash ops/preview.sh telegram >"$tmp/result" 2>&1
printf '%s\n12345\n' "$dummy" | cmp - "$tmp/input"
! grep -Fq "$dummy" "$tmp/result"
# Run the same preflight with simulated responses. Never forward raw errors.
sed -n '/^import {readFileSync}/,/^console.log("Telegram @/p' ops/preview/telegram.sh > "$tmp/preflight.mjs"
cat > "$tmp/mock.mjs" <<'JS'
globalThis.fetch=async url=>{
  const mode=process.env.MODE
  if(mode==="timeout")throw new DOMException(url,"TimeoutError")
  if(mode==="dns")throw new Error(url,{cause:{code:"EAI_AGAIN"}})
  if(mode==="html")return new Response(url,{status:403})
  if(mode==="token")return Response.json({ok:false,description:url},{status:401})
  if(mode==="chat"&&url.endsWith("/getChat"))return Response.json({ok:false},{status:400})
  return Response.json({ok:true,result:{id:12345,type:"private",username:"test"}})
}
JS
preflight(){
  printf '%s\n12345\n' "$dummy" | APP_VERSION=preview-day-34 MODE="$1" node --import "$tmp/mock.mjs" "$tmp/preflight.mjs" >"$tmp/result" 2>&1
}
for pair in timeout:TIMEOUT dns:EAI_AGAIN html:INVALID_JSON token:401 chat:400; do
  if preflight "${pair%:*}"; then exit 1; fi
  grep -q "${pair#*:}" "$tmp/result"
  if grep -Fq "$dummy" "$tmp/result"; then exit 1; fi
done
preflight ok
grep -q '@test' "$tmp/result"
echo 'Telegram preflight OK'
ssh(){
  bash -n -c "${!#}" && node --require ./tests/notifications.cjs --input-type=commonjs -
}
export -f ssh
bash ops/preview.sh notifications
