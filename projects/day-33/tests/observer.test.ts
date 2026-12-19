import {test,expect,vi,afterEach} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ask,status} from '../apps/api/src/observer-agent.ts'
import {monitoringApi,windowFor,type Period} from '../apps/api/src/observer-report.ts'
import {observer,observerState} from '../apps/api/src/observer-runtime.ts'
import {MetricsStore,track,modelCall,usedTool,failCall,day} from '../apps/api/src/metrics.ts'
import {report} from '../apps/api/src/reports.ts'

const now=Date.parse('2026-12-19T09:00:00+04:00')
const cleanups:(()=>void)[]=[]
afterEach(()=>{for(const clean of cleanups.splice(0))clean()})
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'observer-'))
  const db=new MetricsStore(':memory:')
  cleanups.push(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  function read(period:Period,time:number){
    const {from,to}=windowFor(period,time)
    return report(db,from,to,true,time)
  }
  const api={read:vi.fn(async(period:Period,time:number)=>read(period,time)),probe:vi.fn(async()=>false)}
  const bot={notify:vi.fn(async(_text:string)=>{}),poll:vi.fn(async(_offset:number)=>[{next:5,text:'/status'}])}
  const state=observerState(dir)
  const question=vi.fn(async()=>'answer')
  return {api,bot,state,question,dir,db,read}
}
test('09:00 Ulyanovsk, yesterday, daily report persists across restart',async()=>{
  const setup=fixture()
  const job=observer(setup)
  await job.tick(now-1)
  expect(setup.bot.notify).not.toHaveBeenCalled()
  await job.tick(now)
  await observer({...setup,state:observerState(setup.dir)}).tick(now+50000)
  expect(setup.bot.notify).toHaveBeenCalledTimes(1)
  expect(setup.bot.notify.mock.calls[0][0]).toContain('2026-12-18 00:00 — 2026-12-19 00:00')
  expect(setup.bot.notify.mock.calls[0][0]).not.toMatch(/Сегодня учтено|Prometheus/)
  expect(setup.bot.notify.mock.calls[0][0]).toContain('Расход за период: 0 ₽')
  expect(windowFor('30d',now)).toEqual({from:now-day*30,to:now})
})
test('spike and budget alerts fire once, retry failed send and rearm after recovery',async()=>{
  const setup=fixture()
  const job=observer(setup)
  const alarm={...setup.read('5m',now),failures:3,calls:10,errors:{'HTTP 503':3},todayRub:51,budgetRub:50}
  setup.api.read.mockResolvedValue(alarm)
  setup.bot.notify.mockRejectedValueOnce(Error('offline'))
  await expect(job.tick(now-100000)).rejects.toThrow()
  await job.tick(now-90000)
  const restarted=observer({...setup,state:observerState(setup.dir)})
  await restarted.tick(now-80000)
  expect(setup.bot.notify).toHaveBeenCalledTimes(3)
  expect(setup.bot.notify.mock.calls[1][0]).toMatch(/30.0%.*HTTP 503/)
  expect(setup.bot.notify.mock.calls[2][0]).toContain('51 ₽')
  setup.api.read.mockResolvedValueOnce({...alarm,failures:2})
  await restarted.tick(now-60000)
  await restarted.tick(now-30000)
  expect(setup.bot.notify).toHaveBeenCalledTimes(4)
})
test('owner commands work independently of model, offset and quota survive restart',async()=>{
  const setup=fixture()
  await observer(setup).poll()
  const state=observerState(setup.dir)
  await observer({...setup,state}).poll()
  expect(setup.question).not.toHaveBeenCalled()
  expect(setup.bot.poll).toHaveBeenLastCalledWith(5)
  expect(setup.bot.notify).toHaveBeenCalledTimes(1)
  for(let i=0;i<20;i++)expect(state.reserve(now)).toBe(true)
  expect(observerState(setup.dir).reserve(now)).toBe(false)
  expect(state.reserve(now+day)).toBe(true)
})
test('app outage uses independent Prometheus probe and de-duplicates alert',async()=>{
  const setup=fixture()
  const api=monitoringApi('http://app:3100','token','http://prometheus:9090',async url=>{
    if(String(url).startsWith('http://app:')) throw Error('network')
    return Response.json({data:{result:[{value:[0,'0']}]}})
  })
  const job=observer({...setup,api})
  for(let i=0;i<3;i++) await job.tick(now)
  expect(setup.bot.notify).toHaveBeenCalledTimes(1)
  expect(setup.bot.notify.mock.calls[0][0]).toContain('Prometheus не получает ответ')
})
const request=(name:string,period:string)=>Response.json({choices:[{message:{content:null,tool_calls:[{
  id:'id',type:'function',function:{name,arguments:JSON.stringify({period})}
}]}}],usage:{cost:1}})
test('question → Polza tool → authenticated monitoring API → facts → answer, both calls tracked',async()=>{
  const {db,read}=fixture()
  const fetchApi=vi.fn(async(_url:unknown,_options?:RequestInit)=>Response.json({...read('7d',now),calls:2,failures:1,errors:{'HTTP 503':1}}))
  const api=monitoringApi('http://app:3100','only-read','http://prometheus:9090',fetchApi)
  const send=vi.fn(async(_url:unknown,_options?:RequestInit)=>request('getErrors','7d'))
  send.mockResolvedValueOnce(request('getErrors','7d')).mockResolvedValueOnce(Response.json({
    choices:[{message:{content:'Одна ошибка.'}}],usage:{cost:2}
  }))
  const answer=await track('observer',()=>ask('Что случилось за неделю?',now,{
    key:'mock',model:'test',api,reserve:()=>true,usedTool,failCall,
    call:(url,options)=>modelCall(send,String(url),options||{})
  }),db)
  const [url,opts]=fetchApi.mock.calls[0]
  expect(url).toBe('http://app:3100/api/v1/monitor?from='+(now-7*day)+'&to='+now)
  expect(opts?.headers).toEqual({Authorization:'Bearer only-read'})
  const result=JSON.parse(String(send.mock.calls[1][1]?.body)).messages.at(-1)
  expect(result).toMatchObject({role:'tool',tool_call_id:'id'})
  expect(result.content).toContain('HTTP 503')
  expect(answer).toMatch(/Одна ошибка.*\n[\s\S]*HTTP 503/)
  const calls=db.range(0,Date.now()+1000)
  expect(calls.map(c=>c.rub)).toEqual([1,2])
  expect(calls[0].tools).toEqual(['getErrors'])
  expect(calls.every(c=>c.origin==='observer')).toBe(true)
})
test('unrecognized tool or range cannot trigger an arbitrary request',async()=>{
  const {api}=fixture()
  for(const [tool,period] of [['write','7d'],['getSummary','99d']]){
    const error=vi.fn()
    await ask('test',now,{api,key:'mock',model:'test',reserve:()=>true,call:async()=>request(tool,period),usedTool:vi.fn(),failCall:error})
    expect(error).toHaveBeenCalledWith(tool==='write'?'schema:unknown_tool':'schema:arguments')
  }
  expect(api.read.mock.calls).toEqual([['5m',now],['5m',now]])
})
test('Polza outage falls back to deterministic summary',async()=>{
  const {api}=fixture()
  const answer=await ask('test',now,{api,key:'mock',model:'test',reserve:()=>true,
    call:async()=>new Response(null,{status:503}),usedTool,failCall})
  expect(answer).toContain('ИИ недоступен')
  expect(api.read).toHaveBeenCalledWith('5m',now)
})

test('multi-part question uses one daily snapshot and returns every tool result',async()=>{
  const {api,read}=fixture()
  api.read.mockResolvedValue({...read('today',now),calls:4,tools:{compare:1}})
  const names=['getCosts','getExpensiveRequests','getSlowRequests','getToolsUsage']
  const actions=names.map(name=>({id:name,type:'function',function:{name,arguments:'{"period":"today"}'}}))
  const call=vi.fn(async(_url:unknown,_options?:RequestInit)=>Response.json({choices:[{message:{content:'Итог'}}]}))
  call.mockResolvedValueOnce(Response.json({choices:[{message:{tool_calls:actions}}]}))
  const record=vi.fn()
  const answer=await ask('Сколько потратили сегодня?',now,{api,key:'mock',model:'test',reserve:()=>true,call,usedTool:record,failCall:vi.fn()})
  expect(api.read.mock.calls).toEqual([['today',now]])
  expect(record.mock.calls.flat()).toEqual(names)
  const messages=JSON.parse(String(call.mock.calls[1][1]?.body)).messages
  expect(messages.slice(3).map((m:{tool_call_id:string})=>m.tool_call_id)).toEqual(names)
  expect(answer).toContain('compare × 1')
  expect(answer).toContain('Итог')
})
test('daily fallback distinguishes quota from provider errors',async()=>{
  const {api}=fixture()
  const opts={api,key:'mock',model:'test',reserve:()=>false,call:async()=>new Response(null,{status:401}),usedTool,failCall}
  expect(await ask('Сегодня?',now,opts)).toContain('дневной лимит')
  expect(await ask('Сегодня?',now,{...opts,reserve:()=>true})).toContain('HTTP 401')
  expect(api.read.mock.calls).toEqual([['today',now],['today',now]])
})

test('yesterday excludes current budget and live availability even when today has spending',async()=>{
  const {api,read}=fixture()
  api.read.mockResolvedValue({...read('yesterday',now),todayRub:12,todayUnknownCosts:3})
  const yesterday=await status(api,'yesterday',now)
  expect(yesterday).not.toMatch(/Сегодня|12 ₽|без цены|Prometheus/)
  expect(yesterday).toContain('Расход за период: 0 ₽')
  expect(await status(api,'5m',now)).toContain('Сегодня учтено 12 ₽')
})

test('schema diagnostics keep only the failure category even for HTTP 200',async()=>{
  const {api,db}=fixture()
  for(const choice of [{message:{content:'private'}},{message:{},finish_reason:'length'},{invalid:'private'}]){
    const send=async()=>Response.json({choices:[choice]})
    await track('observer',()=>ask('private',now,{api,key:'mock',model:'test',reserve:()=>true,
      call:(url,opts)=>modelCall(send,String(url),opts||{}),usedTool,failCall}),db)
  }
  const rows=db.range(0,Date.now()+1000)
  expect(rows.map(r=>r.error).sort()).toEqual(['schema:no_tool','schema:response','schema:truncated'])
  expect(JSON.stringify(rows)).not.toContain('private')
})
