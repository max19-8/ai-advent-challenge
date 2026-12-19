import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {mkdtempSync,rmSync} from 'node:fs'
assert.equal(process.env.APP_VERSION,'preview-day-33')
const original=globalThis.fetch
const monitor='http://127.0.0.1:3100/api/v1/monitor'
async function recent(){
  const now=Date.now()
  const res=await original(monitor+'?from='+(now-300000)+'&to='+now,{headers:{Authorization:'Bearer '+process.env.MONITOR_TOKEN}})
  assert.equal(res.status,200)
  return res.json()
}
const before=await recent()
if(process.env.DRILL_CI!=='1' && (before.calls>7 || before.failures>=3)){
  console.error('Подождите 5 минут без запросов перед повторной проверкой порога.')
  process.exit(1)
}
// No forwarding or provider fallback. Only the local test instance sees failures.
globalThis.fetch=async()=>new Response(null,{status:503})
process.env.HOST='127.0.0.1'
process.env.PORT='3311'
process.env.METRICS_PORT='0'
process.env.POLZA_API_KEY='test'
const dir=mkdtempSync('/tmp/preview-drill-')
process.env.DATA_DIR=dir
process.env.MONITOR_DB_DIR='/srv/data'
try{
  await import('/srv/dist/main.js')
  await sleep(1000)
  for(let n=0;n<3;n++){
    const res=await original('http://127.0.0.1:3311/api/v1/assessments',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({destinationId:'hurghada',month:11,preferences:'Пляж'})
    })
    assert.equal(res.status,502)
  }
  await sleep(50)
  const after=await recent()
  assert.equal(after.errors['HTTP 503']-(before.errors['HTTP 503']??0),3)
  console.log('Preview: HTTP 503 × '+after.errors['HTTP 503']+', всего вызовов за 5 мин: '+after.calls)
}finally{rmSync(dir,{recursive:true,force:true})}
process.exit(0)
