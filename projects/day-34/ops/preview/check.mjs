// Run from the Mac with the SSH tunnel open. Never print bearer credentials or prompts.
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
const token=readFileSync(join(homedir(),'.local/share/travel-explorer/monitor-token'),'utf8').trim()
const base='http://127.0.0.1:3410/api/v1/'
const get=async(path,opts={})=>{
  const response=await fetch(base+path,{...opts,redirect:'error',signal:AbortSignal.timeout(65000)})
  if(!response.ok)throw Error(path.split('?')[0]+' HTTP '+response.status)
  return response.json()
}
assert.equal((await get('health')).version,'preview-day-34')
const read=()=>get('monitor?from='+(Date.now()-3600000)+'&to='+Date.now(),{headers:{Authorization:'Bearer '+token}})
const before=await read()
assert.equal(before.prometheusUp,true)
console.log('API + Prometheus OK')
const post=(path,data)=>get(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
const result=await post('chat',{message:'В ноябре хочу на пляж. Найди и сравни два курорта с бюджетом до среднего.'})
console.log('Инструменты чата:',result.tools.join(' → '))
await post('assessments',{destinationId:'hurghada',month:11,preferences:'Песчаный пляж'})
await sleep(1500)
const after=await read()
for(const origin of ['chat','assessment']){
  const a=after.byOrigin[origin],b=before.byOrigin[origin]
  const n=a.calls-b.calls
  console.log(origin,{calls:n,errors:a.failures-b.failures,input:a.input-b.input,output:a.output-b.output,
    rub:Number((a.knownRub-b.knownRub).toFixed(8)),missingPrice:a.unknownCosts-b.unknownCosts,missingTokens:a.unknownTokens-b.unknownTokens})
  assert.ok(n>0,'No calls recorded for '+origin)
}
for(const tool of ['search','compare'])assert.ok((after.tools[tool]??0)>(before.tools[tool]??0),'Missing tool '+tool)
assert.equal(after.unknownTokens,before.unknownTokens,'Polza did not provide all tokens')
assert.equal(after.unknownCosts,before.unknownCosts,'Polza did not provide all costs')
console.log('Live model metrics OK')
