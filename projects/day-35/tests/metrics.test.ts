import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,expect} from 'vitest'
import {assess} from '../apps/api/src/core.ts'
import {runAgent} from '../apps/api/src/agent.ts'
import {provider} from './provider.mjs'
import {MetricsStore,modelCall,track,day,midnight,usageFields,usedTool,failCall} from '../apps/api/src/metrics.ts'
import {authorized,exposition,report,period,scrapeStatus} from '../apps/api/src/reports.ts'
import {monitoringApi} from '../apps/api/src/observer-report.ts'
import {ask} from '../apps/api/src/observer-agent.ts'
import {observer,observerState} from '../apps/api/src/observer-runtime.ts'

const input={destinationId:'hurghada',month:11,preferences:'Песчаный пляж'}
const query={message:'В ноябре хочу на пляж. Найди и сравни два курорта с бюджетом до среднего',history:[],favorites:[],key:'sensitive',reserve:()=>{}}
const sample=(origin:'chat'|'observer',db:MetricsStore)=>track(origin,async()=>{
  const send=async()=>Response.json({usage:{prompt_tokens:1,completion_tokens:2,cost_rub:'0.05'}})
  for(const attempt of [1,2]){
    await modelCall(send,'provider',{body:'{"model":"test"}'},attempt)
    usedTool('knowledge')
  }
},db)

test('Polza cost_rub has priority; foreign or unknown currency is not zero',()=>{
  expect(usageFields({cost_rub:'0.21',cost:2}).rub).toBe(0.21)
  expect(usageFields({cost:'0.0025'}).rub).toBe(0.0025)
  expect(usageFields({cost:1,currency:'USD'}).rub).toBeNull()
  for(const cost of [undefined,null,'',-1,'None',false])expect(usageFields({cost}).rub).toBeNull()
  expect(usageFields({cost:0}).rub).toBe(0)
})
test('three model steps, two tools, no retries and no private data',async()=>{
  const db=new MetricsStore(':memory:')
  await track('chat',()=>runAgent(query,provider),db)
  const calls=db.range(0,Date.now()+2)
  expect(calls).toHaveLength(3)
  expect(new Set(calls.map(c=>c.turnId)).size).toBe(1)
  expect(calls.map(c=>c.step).sort()).toEqual([1,2,3])
  expect(JSON.stringify(calls)).not.toMatch(/sensitive|ноябре|Пхукет/)
  const r=report(db,Date.now()-day,Date.now()+1,true)
  expect(r).toMatchObject({calls:3,retries:0,unknownCosts:3,tools:{search:1,compare:1},expensive:[]})
  expect(r.series.reduce((n,b)=>n+b.calls,0)).toBe(3)
  db.close()
})
test('independent concurrent turns and retained stats after restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'monitor-db-'))
  try{
    const path=join(dir,'metrics.sqlite')
    const db=new MetricsStore(path)
    await Promise.all([sample('chat',db),sample('observer',db)])
    db.close()
    const second=new MetricsStore(path)
    const end=Date.now()+5
    const r=report(second,end-day,end,true)
    expect(r).toMatchObject({calls:4,knownRub:0.2,input:4,output:8,retries:2,tools:{knowledge:4}})
    expect(r.byOrigin.observer.knownRub).toBe(0.1)
    expect(new Set(r.slow.map(c=>c.turnId)).size).toBe(2)
    expect(second.range(end,end+day)).toEqual([])
    expect(exposition(second,end)).toContain('travel_tool_calls_24h{tool="knowledge"} 4')
    expect(exposition(second,end)).not.toContain(r.slow[0].id)
    second.close()
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('network, timeout, validation failures and rejected quota have distinct handling',async()=>{
  const db=new MetricsStore(':memory:')
  const bad:typeof fetch=async()=>Response.json({usage:{cost_rub:'0.15'}})
  for(const send of [bad,async()=>{throw Error()},async()=>{throw new DOMException('slow','TimeoutError')}]){
    await expect(track('assessment',()=>assess(input,()=>{},'secret',send),db)).rejects.toThrow()
  }
  await expect(track('assessment',()=>assess(input,()=>{throw Error()},'secret',bad),db)).rejects.toThrow()
  const r=report(db,Date.now()-day,Date.now()+10,null)
  expect(r).toMatchObject({calls:3,failures:3,errors:{timeout:1,network:1,'schema:response':1},knownRub:0.15})
  db.close()
})
test('monitor API requires an explicit credential and bounds date ranges',async()=>{
  const key='private-key-for-tests'
  expect(authorized('Bearer '+key,key)).toBe(true)
  expect(authorized('Bearer '+key,undefined)).toBe(false)
  expect(authorized('Bearer wrong',key)).toBe(false)
  expect(authorized(undefined,key)).toBe(false)
  const t=Date.now()
  expect(period(String(t-day),String(t),t)).toEqual({from:t-day,to:t})
  expect(period(String(t-day*31),String(t),t)).toBeNull()
  expect(period('NaN','0')).toBeNull()
  expect(midnight(Date.parse('2026-12-18T20:01Z'))).toBe(Date.parse('2026-12-18T20:00Z'))
  for(const value of ['0','1'])expect(await scrapeStatus('http://test',async()=>Response.json({data:{result:[{value:[1,value]}]}}))).toBe(value==='1')
})

test('incident: HTTP 503 → SQLite → monitoring API → observer → owner',async()=>{
  const db=new MetricsStore(':memory:')
  const dir=mkdtempSync(join(tmpdir(),'monitor-fault-'))
  try{
    for(let i=0;i<3;i++){
      const unavailable=async()=>new Response('private upstream failure',{status:503})
      await expect(track('assessment',()=>assess(input,()=>{},'key',unavailable),db)).rejects.toMatchObject({status:502})
    }
    const now=Date.now()+10
    const token='test-observer-token'
    const api=monitoringApi('http://app:3100',token,'http://prometheus:9090',async(url,opts)=>{
      const parsed=new URL(String(url))
      expect(parsed.pathname).toBe('/api/v1/monitor')
      expect(authorized(new Headers(opts?.headers).get('Authorization')!,token)).toBe(true)
      const window=period(parsed.searchParams.get('from')!,parsed.searchParams.get('to')!,now)!
      return Response.json(report(db,window.from,window.to,true,now))
    })
    const notifications:string[]=[]
    const worker=observer({api,bot:{notify:async text=>{notifications.push(text)},poll:async()=>[]},
      state:observerState(dir),question:async()=>''})
    await worker.tick(now)
    await worker.tick(now+10)
    const alerts=notifications.filter(text=>text.includes('Всплеск'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toContain('HTTP 503')
    const replies=[{tool_calls:[{id:'1',type:'function',function:{name:'getErrors',arguments:'{"period":"5m"}'}}]},
      {content:'Проверка завершена.'}]
    const call:typeof fetch=async(_,opts)=>{
      if(replies.length===1)expect(JSON.parse(String(opts?.body)).messages.at(-1).content).toContain('HTTP 503')
      return Response.json({choices:[{message:replies.shift()}]})
    }
    const reply=await ask('Что происходит?',now,{api,key:'test',model:'test',reserve:()=>true,call,usedTool,failCall})
    expect(reply).toMatch(/3 из 3.*100.*HTTP 503/)
    expect(reply).not.toContain('private upstream failure')
    if(process.env.SHOW_DRILL==='1')console.log(alerts[0]+'\n'+reply)
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('assessment rejects invalid output with only safe field names in metrics',async()=>{
  const examples=[
    ['length','{"summary":','truncated'],
    ['stop','invalid-json','json'],
    ['stop','{"verdict":"подходит","summary":"secret"}','verdict'],
    ['stop','{"verdict":"suitable","summary":"secret","advantages":123}','advantages'],
    ['stop','[{"verdict":"conditional","summary":"secret"}]','fields'],
    ['stop','null','fields'],
    ['stop','{"summary":"secret","private-key":123}','verdict']
  ]
  for(const [finish_reason,content,code] of examples){
    const db=new MetricsStore(':memory:')
    const send=async()=>Response.json({choices:[{finish_reason,message:{content}}],usage:{cost_rub:0.008408}})
    await expect(track('assessment',()=>assess(input,()=>{},'private',send),db)).rejects.toMatchObject({status:502})
    const rows=db.range(0,Date.now()+1)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({error:'schema:'+code,rub:0.008408,status:200})
    expect(JSON.stringify(rows)).not.toMatch(/private|secret/)
    db.close()
  }
})
test('JSON mode with one fact and omitted lists still returns a strict client assessment',async()=>{
  const send=async(_:unknown,opts?:RequestInit)=>{
    expect(JSON.parse(String(opts?.body)).response_format).toEqual({type:'json_object'})
    const content=JSON.stringify({verdict:'conditional',summary:'Уточните заход в воду.',limitations:'Встречаются рифы.'})
    return Response.json({choices:[{message:{content}}]})
  }
  expect(await assess(input,()=>{},'test',send)).toEqual({verdict:'conditional',summary:'Уточните заход в воду.',advantages:[],limitations:['Встречаются рифы.'],unknowns:[]})
})

test('optional facts may be empty but unexpected types remain errors',async()=>{
  for(const unknowns of [null,'   ',[],['  '],[' Рифы ', ''],{},42]){
    const content=JSON.stringify({verdict:'conditional',summary:'Уточните пляж.',unknowns})
    const work=assess(input,()=>{},'test',async()=>Response.json({choices:[{message:{content}}]}))
    if(unknowns===42||unknowns!==null&&typeof unknowns==='object'&&!Array.isArray(unknowns)){
      await expect(work).rejects.toMatchObject({status:502})
    }else expect((await work).unknowns).toEqual(Array.isArray(unknowns)&&unknowns.length===2?['Рифы']:[])
  }
})
test('the provider receives the actual request and a general instruction for missing facts',async()=>{
  const preferences='Нужен прокат велосипеда'
  await assess({...input,preferences},()=>{},'test',async(_,options)=>{
    const {messages}=JSON.parse(String(options?.body))
    expect(messages[0].content).toContain('unknown')
    expect(JSON.parse(messages[1].content)).toMatchObject({preferences,month:11,destination:{id:'hurghada'}})
    return Response.json({choices:[{message:{content:JSON.stringify({verdict:'unknown',summary:'Прокат не указан.'})}}]})
  })
})
