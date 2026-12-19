#!/usr/bin/env bash
# Used only by setup-vps.sh --restore on a provisioned Ubuntu 24.04 VPS.
set -euo pipefail
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $(uname -m) == x86_64 ]]
export DEBIAN_FRONTEND=noninteractive
if ! docker compose version >/dev/null 2>&1 || ! command -v curl >/dev/null || ! command -v flock >/dev/null; then
  apt-get update
  apt-get install -y docker.io docker-compose-v2 curl ca-certificates util-linux
fi
systemctl enable --now docker
docker info >/dev/null
