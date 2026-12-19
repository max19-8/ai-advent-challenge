#!/bin/bash
# Executed only inside /opt/travel-preview-33. Use the installed runtime, never replace production.
set -euo pipefail
umask 077
[[ $PWD == /opt/travel-preview-33 ]]
digest=$(sed -n 's/^DIGEST=//p' /opt/travel-explorer/.env)
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
image=ghcr.io/max19-8/ai-advent-challenge/travel@$digest
docker image inspect "$image" >/dev/null
printf 'IMAGE=%s\n' "$image" > .env
touch telegram.env
chmod 600 telegram.env .env
chmod 644 prometheus.yml
chmod -R a+rX dist web
docker compose config --quiet
docker compose up -d --force-recreate --wait --wait-timeout 120
docker compose ps
curl -fsS http://127.0.0.1:3310/api/v1/health | grep -q 'preview-day-33'
curl -fsS http://127.0.0.1:3310/monitor >/dev/null
docker compose exec -T app node --input-type=module <<'JS'
import {setTimeout as wait} from 'node:timers/promises'
const now=Date.now()
for(let i=0;i<25;i++){
  const res=await fetch('http://127.0.0.1:3100/api/v1/monitor?from='+(now-300000)+'&to='+now,{
    headers:{Authorization:'Bearer '+process.env.MONITOR_TOKEN},signal:AbortSignal.timeout(4000)
  })
  if(!res.ok)throw Error('Monitor API: '+res.status)
  if((await res.json()).prometheusUp===true){
    console.log('preview ready: dashboard + API + Prometheus')
    process.exit(0)
  }
  await wait(1000)
}
throw Error('Prometheus did not find the app')
JS
