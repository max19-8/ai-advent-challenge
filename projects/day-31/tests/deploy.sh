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
if [[ $1 == image ]]; then echo "$REV"; fi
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
release 1
for fault in failed interrupted; do
  if FAULT="$fault" release 2; then exit 1; fi
  [[ $(cat "$tmp/current") == "$(printf '%040d' 1)" && ! -e "$tmp/.candidate" ]]
  [[ $(tail -1 "$tmp/activations") == .env ]]
done
release 3
[[ $(cat "$tmp/current") == "$(printf '%040d' 3)" ]]
grep -Fxq "REVISION=$(printf '%040d' 1)" "$tmp/.previous"
echo 'Deploy checks passed'
