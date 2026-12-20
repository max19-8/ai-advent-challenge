import {test,expect,afterEach,vi} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {Ledger,Queue,gateway} from '../apps/api/src/limits.ts'
import {assessments} from '../apps/api/src/assessments.ts'
import {MetricsStore,track,midnight,day} from '../apps/api/src/metrics.ts'
import {client} from '../packages/shared/src/index.ts'
import {provider} from './provider.mjs'

const clean:Array<()=>void>=[]
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();while(clean.length)clean.pop()!()})
function setup(budget=50){
  const dir=mkdtempSync(join(tmpdir(),'limits-'))
  const db=new MetricsStore(':memory:')
  const ledger=new Ledger(dir,budget)
  clean.push(()=>{db.close();ledger.db.close();rmSync(dir,{recursive:true,force:true})})
  return {db,ledger,dir}
}
const input={destinationId:'hurghada',month:11,preferences:'Песчаный пляж'}
test('shared ledger retains unknown charges and respects UTC+4 across restarts',()=>{
  const {ledger,dir}=setup(1)
  const now=Date.now()
  const settle=ledger.reserve(.9,now)
  const observer=new Ledger(dir,1)
  try{
    expect(()=>observer.reserve(.2,now)).toThrow()
    settle(.1)
    observer.reserve(.9,now)(null)
    expect(()=>ledger.reserve(.001,now)).toThrow()
    ledger.reserve(1,midnight(now)+day)
  }finally{observer.db.close()}
})
test('rate limit separates installations behind NAT and survives restart',()=>{
  const {ledger,dir}=setup()
  for(let i=0;i<5;i++)ledger.limit('a','ip',0)
  const second=new Ledger(dir)
  try{
    expect(()=>second.limit('a','other-ip',1)).toThrow()
    second.limit('b','ip',1)
    for(let n=0;n<24;n++)second.limit(String(n),'ip',1)
    expect(()=>ledger.limit('fresh','ip',2)).toThrow()
    second.limit('a','ip',60001)
  }finally{second.db.close()}
})
test('cache coalesces only identical requests from one installation, expires and follows model',async()=>{
  const {ledger}=setup()
  const send=vi.fn(provider)
  const evaluate=assessments(ledger,gateway(ledger),send)
  await Promise.all(Array.from({length:8},()=>evaluate(input,'a','test',0)))
  await evaluate({...input,preferences:' Песчаный пляж '},'a',undefined,10)
  expect(send).toHaveBeenCalledTimes(1)
  await evaluate(input,'b','test',10)
  await evaluate(input,'a','test',day)
  vi.stubEnv('POLZA_MODEL','changed')
  await evaluate(input,'a','test',day)
  expect(send).toHaveBeenCalledTimes(4)
})
test('cache stays available after budget is exhausted, invalid output is never cached',async()=>{
  const {ledger}=setup()
  const send=vi.fn(provider).mockResolvedValueOnce(Response.json({}))
  const evaluate=assessments(ledger,gateway(ledger),send)
  await expect(evaluate(input,'client','k')).rejects.toMatchObject({status:502})
  await evaluate(input,'client','k')
  ledger.db.exec('UPDATE spend SET amount=50000000000')
  await evaluate(input,'client','k')
  await expect(evaluate(input,'other','k')).rejects.toMatchObject({status:402})
  expect(send).toHaveBeenCalledTimes(2)
})
test('queue rejects overflow, cancels wait and releases FIFO after errors',async()=>{
  const q=new Queue(1,2,1000)
  const order:number[]=[]
  const stop=new AbortController()
  const tasks=[q.run(async()=>{await sleep(10);throw Error()}),
    q.run(async()=>order.push(1),stop.signal),q.run(async()=>order.push(2))]
  const done=Promise.allSettled(tasks)
  await expect(q.run(async()=>null)).rejects.toMatchObject({status:503,retryAfter:5})
  stop.abort()
  await q.run(async()=>order.push(3))
  expect((await done).map(t=>t.status)).toEqual(['rejected','rejected','fulfilled'])
  expect(order).toEqual([2,3])
})
test('one retry after a hung model, two attempts on one step',async()=>{
  const {ledger,db}=setup()
  const send=vi.fn(provider).mockImplementationOnce(async(_,opts)=>new Promise((_,reject)=>{
    opts.signal.addEventListener('abort',()=>reject(opts.signal.reason))
  }))
  await track('assessment',()=>assessments(ledger,gateway(ledger,new Queue(),20),send)(input,'client','test'),db)
  const calls=db.range(0,Date.now()+1)
  expect(calls.map(c=>[c.step,c.attempt,c.error])).toEqual([[1,1,'timeout'],[1,2,null]])
})
test('permanent errors, long Retry-After and lack of funds do not trigger a second paid attempt',async()=>{
  for(const status of [401,429,503]){
    const {ledger}=setup(status===503 ? 0.15 : 50)
    const send=vi.fn(async()=>new Response(null,{status,headers:status===429?{'Retry-After':'60'}:{}}))
    await expect(assessments(ledger,gateway(ledger),send)(input,'client','test')).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  }
})
test('provider outage yields an actionable message on web and Android',async()=>{
  for(const [status,pattern] of [[402,/бюджет/],[502,/Модель/],[503,/заняты/],[429,/через 5/]] as const){
    vi.stubGlobal('fetch',async()=>new Response(null,{status,headers:{'retry-after':'5'}}))
    await expect(client('').assess(input)).rejects.toThrow(pattern)
  }
})

test('a queue of 12 waits behind 3 calls and rejects the sixteenth',async()=>{
  const q=new Queue()
  let release!:()=>void
  const latch=new Promise<void>(r=>{release=r})
  let executing=0,peak=0
  const work=async()=>{
    peak=Math.max(peak,++executing)
    await latch
    executing--
  }
  const tasks=Array.from({length:15},()=>q.run(work))
  await expect(q.run(work)).rejects.toMatchObject({status:503})
  release()
  await Promise.all(tasks)
  expect(peak).toBe(3)
})
test('an expired queue entry never executes later',async()=>{
  const q=new Queue(1,1,5)
  const first=q.run(()=>sleep(25))
  const stale=vi.fn(async()=>true)
  await expect(q.run(stale)).rejects.toMatchObject({status:503})
  await first
  expect(stale).not.toHaveBeenCalled()
})
test('a hard zero budget blocks paid calls, including the observer',async()=>{
  const {ledger}=setup(0)
  const send=vi.fn(provider)
  const call=gateway(ledger)
  await expect(call(send,'model',{body:'{"model":"test","max_tokens":800}'})).rejects.toMatchObject({status:402})
  expect(send).not.toHaveBeenCalled()
})
test('a second failed timeout produces a user-visible timeout, not an infinite loop',async()=>{
  const {ledger}=setup()
  const send=vi.fn(async()=>{throw new DOMException('test','TimeoutError')})
  await expect(assessments(ledger,gateway(ledger),send)(input,'user','test')).rejects.toMatchObject({status:504})
  expect(send).toHaveBeenCalledTimes(2)
})
test('charged transient failure and retry both count, the next prompt is blocked',async()=>{
  const {ledger,db}=setup(.28)
  const send=vi.fn(async()=>Response.json({usage:{cost_rub:.1}},{status:503,headers:{'Retry-After':'0'}}))
  const evaluate=assessments(ledger,gateway(ledger),send)
  await expect(track('assessment',()=>evaluate(input,'user','key'),db)).rejects.toMatchObject({status:502})
  expect(ledger.committed()).toBeCloseTo(.2)
  await expect(evaluate(input,'user','key')).rejects.toMatchObject({status:402})
  expect(send).toHaveBeenCalledTimes(2)
})

test('only simple, in-season, catalog-backed requests use the economy model',async()=>{
  vi.stubEnv('ASSESSMENT_MODEL','economy')
  vi.stubEnv('POLZA_MODEL','main')
  const {ledger,db}=setup()
  const send=vi.fn(async(_url:unknown,opts?:RequestInit)=>Response.json({choices:[{message:{content:JSON.stringify({
    verdict:'suitable',summary:'Подходит.'
  })}}]}))
  const evaluate=assessments(ledger,gateway(ledger),send)
  for(const change of [{preferences:'Пляж'},{month:1,preferences:'Пляж'},{preferences:'Тихий пляж'},{preferences:'Пляж без кораллов'},
    {preferences:'Природа'},{}]){
    await track('assessment',()=>evaluate({...input,...change},'user','k'),db)
  }
  expect(send.mock.calls.map(([,opts])=>JSON.parse(String(opts?.body)).model)).toEqual(['economy','main','main','main','economy','main'])
  vi.stubEnv('POLZA_MODEL','other')
  await evaluate(input,'user','k')
  await evaluate({...input,preferences:'Пляж'},'user','k')
  expect(send).toHaveBeenCalledTimes(7)
})
test('provider extras never reach the client, cache or metrics and cost only one call',async()=>{
  const {ledger,db}=setup()
  const content=JSON.stringify({verdict:'suitable',summary:'Есть песчаные пляжи.',extra:'private-value'})
  const send=vi.fn(async()=>Response.json({choices:[{message:{content}}],usage:{cost_rub:0.00244922}}))
  const evaluate=assessments(ledger,gateway(ledger),send)
  const expected={verdict:'suitable',summary:'Есть песчаные пляжи.',advantages:[],limitations:[],unknowns:[]}
  for(let i=0;i<2;i++){
    expect(await track('assessment',()=>evaluate(input,'user','key'),db)).toEqual(expected)
  }
  expect(send).toHaveBeenCalledTimes(1)
  const calls=db.range(0,Date.now()+1)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({rub:0.00244922,error:null})
  expect(JSON.stringify([calls,ledger.db.prepare('SELECT answer FROM cache').all()])).not.toContain('private-value')
})
test.each([
  ['Тихий пляж','conditional'],['Отдых с детьми','unsuitable'],['Снорклинг','suitable'],
  ['Пляж без кораллов','suitable'],['Песчаный пляж','suitable'],['Пляж','unknown']
])('validated model assessment survives first response and cache for %s',async(preferences,verdict)=>{
  const {ledger}=setup()
  // Deliberately ungrounded output catches hidden rewriting, including weather rules.
  const answer={verdict,summary:preferences==='Песчаный пляж'?'Ожидается ветрено.':'Исходная оценка модели.',advantages:['А'],limitations:['Б'],unknowns:['В']}
  const send=vi.fn(async()=>Response.json({choices:[{message:{content:JSON.stringify(answer)}}]}))
  const evaluate=assessments(ledger,gateway(ledger),send)
  for(let i=0;i<2;i++)expect(await evaluate({...input,preferences},'user','k')).toEqual(answer)
  expect(send).toHaveBeenCalledTimes(1)
})
