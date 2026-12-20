// Run in a disposable container without a network or production volumes.
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {mkdtempSync,rmSync} from 'node:fs'
import {client} from './client.mjs'

const dir=mkdtempSync('/tmp/travel-load-')
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}))
Object.assign(process.env,{NODE_ENV:'production',APP_VERSION:'load-day-34',HOST:'127.0.0.1',PORT:'3411',
  DATA_DIR:dir,MONITOR_DB_DIR:dir,METRICS_PORT:'0',MONITOR_TOKEN:'test-only-monitor-load',POLZA_API_KEY:'stub',
  DAILY_BUDGET_RUB:'50',PROMETHEUS_URL:''})
const base='http://127.0.0.1:3411'
const http=globalThis.fetch
const gate=Promise.withResolvers()
let mode='burst',attempts=0,active=0,peak=0
globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith(base+'/'))return http(url,options)
  assert.equal(url,'https://polza.ai/api/v1/chat/completions')
  attempts++
  peak=Math.max(peak,++active)
  try{
    if(mode==='down')return new Response(null,{status:503,headers:{'Retry-After':'0'}})
    if(mode==='hang'){
      mode='recover'
      await sleep(20000,undefined,{signal:options.signal})
    }
    if(mode==='burst')await gate.promise
    await sleep(50)
    const content=JSON.stringify({verdict:'unknown',summary:'Тест нагрузки'})
    return Response.json({choices:[{message:{content}}],usage:{cost_rub:0.001}})
  }finally{active--}
}
async function metrics(){
  const now=Date.now()
  const res=await http(base+'/api/v1/monitor?from='+(now-60000)+'&to='+(now+1),{
    headers:{Authorization:'Bearer '+process.env.MONITOR_TOKEN}})
  assert.equal(res.status,200)
  return res.json()
}
async function run(){
  await import('./main.js')
  for(let i=0;i<50;i++){
    const res=await http(base+'/api/v1/health').catch(()=>null)
    if(res?.ok){assert.equal((await res.json()).version,'load-day-34');break}
    await sleep(100)
  }
  const users=Array.from({length:16},()=>client(base))
  await Promise.all(users.map(user=>user.catalog()))
  const input={destinationId:'rome',month:5,preferences:'Культура'}
  // Hold the first three calls until the 16th request encounters the full queue.
  const requests=users.map(user=>user.assess(input))
  const results=Promise.allSettled(requests)
  await assert.rejects(Promise.race(requests),/Все места заняты/)
  const {runtime}=await metrics()
  console.log('Нагрузка: 16 клиентов, активны',runtime.active,'в очереди',runtime.waiting,'перегрузка',runtime.overload)
  assert.deepEqual([runtime.active,runtime.waiting,runtime.overload],[3,12,1])
  gate.resolve()
  const settled=await results
  const ok=settled.flatMap((r,i)=>r.status==='fulfilled'?[users[i]]:[])
  assert.deepEqual([ok.length,attempts,peak],[15,15,3])
  console.log('15 успешных ответов, 1 ожидаемый отказ при заполненной очереди')
  mode='down'
  for(let n=0;n<4;n++)await ok[0].assess(input)
  assert.equal(attempts,15)
  await assert.rejects(ok[0].assess(input),/Лимит запросов/)
  await assert.rejects(ok[1].assess({...input,month:6}),e=>{
    console.log('Модель отключена, клиент показывает:',e.message)
    return e.message.includes('Модель не смогла ответить')
  })
  assert.equal(attempts,17)
  console.log('Кэш: 4 ответа без модели, шестой запрос клиента ограничен. Проверка таймаута 12 с…')
  mode='hang'
  await ok[2].assess({...input,month:6})
  const m=await metrics()
  console.log('Метрики API:',{calls:m.calls,retries:m.retries,errors:m.errors,hit:m.runtime.hit,limited:m.runtime.limited})
  assert.deepEqual([m.calls,m.retries,m.errors.timeout,m.errors['HTTP 503'],m.runtime.hit,m.runtime.limited],[19,2,1,2,4,1])
  assert.equal(m.runtime.active+m.runtime.waiting,0)
  console.log('LOAD OK · таймаут и успешный повтор, платных вызовов нет')
}
setTimeout(()=>{console.error('Load check exceeded 45s');process.exit(1)},45000)
run().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})
