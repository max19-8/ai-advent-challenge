#!/usr/bin/env bash
# Exercise the forced SSH protocol in isolation. No Docker, network or production key.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed 's|^cd /opt/travel-explorer$|cd "$TEST_DIR"|' ops/vps/deploy.sh > "$tmp/deploy"
grep -Fqx 'cd "$TEST_DIR"' "$tmp/deploy"
export TEST_DIR="$tmp" PATH="$tmp:$PATH"
printf '#!/bin/bash\nexit 0\n' > "$tmp/flock"
cat > "$tmp/docker" <<'MOCK'
#!/bin/bash
set -eu
if [[ $1 == image ]]; then
  if [[ $* == *travel.monitoring* ]]; then echo "${STACK:-33}"; else echo "$REV"; fi
fi
if [[ $1 == compose && $4 == --profile ]]; then
  echo "$3" >> stops
fi
if [[ $1 == compose && $4 == exec ]]; then
  echo "$3" >> scrapes
  if [[ $3 == .candidate && ${FAULT:-} == scraping ]]; then exit 1; fi
fi
if [[ $1 == compose && $2 == up && ${FAULT:-} == telegram ]]; then exit 1; fi
if [[ $1 == compose && $4 == up ]]; then
  echo "$3" >> activations
  sed -n 's/^REVISION=//p' "$3" > current
  if [[ $3 == .candidate ]]; then
    case "${FAULT:-}" in
      failed) exit 1 ;;
      interrupted) kill -TERM "$PPID" ;;
    esac
  fi
fi
MOCK
cat > "$tmp/curl" <<'MOCK'
#!/bin/bash
printf '{"version":"%s"}\n' "$(cat current)"
MOCK
chmod +x "$tmp/docker" "$tmp/flock" "$tmp/curl"
[[ $(SSH_ORIGINAL_COMMAND=probe bash "$tmp/deploy") == 'travel-deploy ready' ]]
if SSH_ORIGINAL_COMMAND=id bash "$tmp/deploy"; then exit 1; fi
export SSH_ORIGINAL_COMMAND=deploy
if printf 'bad\ninvalid\nuser\ntoken\n' | bash "$tmp/deploy"; then exit 1; fi
[[ ! -f "$tmp/activations" ]]
release(){
  export REV=$(printf '%040d' "$1")
  printf 'sha256:%064d\n%s\ntest\nfake-token\n' "$1" "$REV" | bash "$tmp/deploy"
}
STACK=32 release 1
[[ ! -e "$tmp/scrapes" ]]
printf '#!/bin/bash\nexit 0\n' > "$tmp/sleep"
chmod +x "$tmp/sleep"
for fault in failed interrupted scraping; do
  if FAULT="$fault" release 2; then exit 1; fi
  [[ $(cat "$tmp/current") == "$(printf '%040d' 1)" && ! -e "$tmp/.candidate" ]]
  [[ $(tail -1 "$tmp/activations") == .env ]]
done
[[ $(tail -1 "$tmp/stops") == .env ]]
release 3
grep -qx 'COMPOSE_PROFILES=monitoring' "$tmp/.env"
[[ $(tail -1 "$tmp/scrapes") == .candidate ]]
[[ $(cat "$tmp/current") == "$(printf '%040d' 3)" ]]
grep -Fxq "REVISION=$(printf '%040d' 1)" "$tmp/.previous"
if FAULT=failed release 4; then exit 1; fi
[[ $(tail -1 "$tmp/scrapes") == .env ]]

# Bootstrap preserves the active revision and credentials. Simulate admin scripts
# inside a disposable directory, never opening a real SSH connection.
mkdir "$tmp/secrets" "$tmp/stage"
echo POLZA_API_KEY=mock > "$tmp/secrets/app.env"
stage(){
  cp ops/vps/* "$tmp/stage/"
  sed -e 's|^target=/opt/travel-explorer$|target="$TEST_DIR"|' \
      -e 's|^secrets=/etc/travel-explorer$|secrets="$TEST_DIR/secrets"|' \
      ops/vps/configure.sh > "$tmp/stage/configure.sh"
  grep -Fqx 'target="$TEST_DIR"' "$tmp/stage/configure.sh"
  grep -Fqx 'secrets="$TEST_DIR/secrets"' "$tmp/stage/configure.sh"
  (cd "$tmp/stage" && bash configure.sh)
}
stage > "$tmp/first"
grep -Eq '^[0-9a-f]{64}$' "$tmp/first"
grep -Eq '^OBSERVER_TOKEN=[0-9a-f]{64}$' "$tmp/secrets/monitoring.env"
cp "$tmp/secrets/monitoring.env" "$tmp/first-agent"
stage > "$tmp/second"
cmp "$tmp/first" "$tmp/second"
cmp "$tmp/first-agent" "$tmp/secrets/monitoring.env"
grep -Fxq POLZA_API_KEY=mock "$tmp/secrets/app.env"
grep -Fxq "REVISION=$(printf '%040d' 3)" "$tmp/.env"
sed -e 's|^cd /opt/travel-explorer$|cd "$TEST_DIR"|' \
    -e 's|^secrets=/etc/travel-explorer$|secrets="$TEST_DIR/secrets"|' \
    ops/vps/telegram.sh > "$tmp/telegram"
grep -Fqx 'cd "$TEST_DIR"' "$tmp/telegram"
grep -Fqx 'secrets="$TEST_DIR/secrets"' "$tmp/telegram"
if printf 'bad\n1\n' | bash "$tmp/telegram"; then exit 1; fi
printf '123:abcdefghijklmnopqrstuvwxyz\n42\n' | bash "$tmp/telegram"
grep -Fxq TELEGRAM_OWNER_ID=42 "$tmp/secrets/telegram.env"
if printf '123:abcdefghijklmnopqrstuvwxyz\n73\n' | FAULT=telegram bash "$tmp/telegram"; then exit 1; fi
grep -Fxq TELEGRAM_OWNER_ID=42 "$tmp/secrets/telegram.env"
echo 'Deploy checks passed'
