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
assert.equal(name,"travel-preview-33")
assert.equal(s.app.ports[0].host_ip,"127.0.0.1")
assert.equal(s.app.ports[0].published,"3310")
assert.equal(s.observer.ports,undefined)
assert.equal(s.prometheus.ports,undefined)
assert.equal(v.usage.name,"travel-preview-33_usage")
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
