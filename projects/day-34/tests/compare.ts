import {assess as previous,quota} from '../../day-33/apps/api/src/core.ts'
import {MetricsStore as OldMetrics,track as oldTrack} from '../../day-33/apps/api/src/metrics.ts'
import {MetricsStore,track,usageFields} from '../apps/api/src/metrics.ts'
import {assessments} from '../apps/api/src/assessments.ts'
import {Ledger,Queue,gateway,counters,ceiling} from '../apps/api/src/limits.ts'
import {assess,assessmentModel} from '../apps/api/src/core.ts'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'

import {shortlist,alternatives,qualityWarning} from './model-selection.ts'

const compareCandidates=process.argv[2]==='--alternatives'
const select=process.argv[2]==='--select'
const probe=process.argv[2]==='--probe'
const only34=process.argv[2]==='--day34'
// Recorded Polza run, 2026-12-20. Same five preferences, two passes.
const baseline={RUB:0.049709,attempts:10,success:10}
const fresh=process.argv[2]==='--fresh'
const fixtures=fresh?[
  {destinationId:'rome',month:5,preferences:'Культура'},
  {destinationId:'batumi',month:8,preferences:'Пляж'},
  {destinationId:'tokyo',month:4,preferences:'Нужен отель с бесплатной парковкой'},
  {destinationId:'sochi',month:7,preferences:'Ищу только песчаное побережье'},
  {destinationId:'male',month:2,preferences:'Смогу добраться из аэропорта на остров пешком?'}
]:['Песчаный пляж','Отдых с детьми','Тихий пляж','Снорклинг','Пляж без кораллов']
  .map(preferences=>({destinationId:'hurghada',month:11,preferences}))
const live=fresh||compareCandidates||only34||select||probe||process.argv[2]==='--live'
const key=live?process.env.POLZA_API_KEY:'test-only'
if(!key)throw Error('Set POLZA_API_KEY for the paid comparison')
let spent=0,budgetStop=false
const rows=[]
// Never print raw provider bodies, headers, credentials or user input on failure.
async function diagnostic(response:Response){
  const data=await response.clone().json().catch(()=>null)
  const message=String(data?.error?.message??data?.message??data?.error??'')
  const kind=[
    [/no (available )?(endpoint|provider)|model.*(not found|unavailable)|нет доступных/i,'нет доступного маршрута модели'],
    [/system (role|message)|developer role/i,'не поддерживается системное сообщение'],
    [/rate.limit|too many requests/i,'ограничение частоты'],
    [/insufficient|balance|credit|баланс/i,'ограничение баланса'],
    [/unsupported|not supported/i,'неподдерживаемый параметр']
  ] as const
  const reason=kind.find(([pattern])=>pattern.test(message))?.[1]
  const code=data?.error?.code??data?.code
  const safeCode=typeof code==='number'||['model_not_found','provider_error','invalid_request_error','rate_limit_exceeded','server_error'].includes(code)
  const details=[reason,safeCode?'code='+code:null,data?.choices?.[0]?.finish_reason==='length'?'лимит ответа':null]
  console.log(['Polza HTTP '+response.status,...details].filter(Boolean).join(' · '))
  return data
}
async function checkModel(){
  console.log('Один запрос без повтора:',assessmentModel())
  let price:number|null=null
  const send:typeof fetch=async(url,opts)=>{
    const hold=ceiling(String(opts?.body))
    if(!(spent+hold<=(select ? 0.5 : 2)))throw Error('Test budget')
    spent+=hold
    const response=await fetch(url,{...opts,redirect:'error'})
    const data=await diagnostic(response)
    if(response.ok){
      price=usageFields(data?.usage).rub
      if(price!==null)spent+=price-hold
      console.log('Стоимость, ₽:',price??'неизвестна')
    }
    return response
  }
  const db=new MetricsStore(':memory:')
  try{
    const answer=await track('assessment',()=>assess({destinationId:'hurghada',month:11,preferences:'Пляж'},()=>{},key,send),db)
    console.log('Формат оценки корректен:',answer.verdict,answer.summary)
    return price as number|null
  }catch{
    const row=db.range(0,Date.now()+1)[0]
    throw Error('Проверка остановлена: '+(row?.error??'ответ не получен'),{cause:row?.status})
  }finally{db.close()}
}
async function selectModel(){
  const response=await fetch('https://polza.ai/api/v1/models',{
    headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(15000),redirect:'error'})
  if(!response.ok)throw Error('Каталог Polza HTTP '+response.status)
  const data=(await response.json()).data
  if(!Array.isArray(data))throw Error('Неизвестный формат каталога Polza')
  const baseModel='deepseek/deepseek-v4-flash'
  const options=compareCandidates?alternatives(data,baseModel):shortlist(data,process.env.POLZA_MODEL||baseModel)
  console.log('Кандидаты из каталога:',options.map(o=>o.id).join(', ')||'нет')
  if(compareCandidates){
    for(const id of [baseModel,...options.map(o=>o.id)]){
      process.env.POLZA_MODEL=process.env.ASSESSMENT_MODEL=id
      console.log('Проверка:',id)
      await scenario(34,1)
      const row=rows.at(-1)!
      if(spent>=0.5||budgetStop)break
      if(id!==baseModel&&row.success===10&&row.hits===5&&!row.unknown&&!row.warnings&&row.RUB>0&&row.RUB/row.attempts<baseline.RUB/baseline.attempts)break
    }
    console.table(rows.map(r=>({model:r.model,success:r.success,calls:r.attempts,hits:r.hits,warnings:r.warnings,
      RUB:r.RUB,perCall:r.attempts&&r.RUB!==null?+(r.RUB/r.attempts).toFixed(7):null,perAnswer:r.perSuccess})))
    console.log('День 33: 0,0049709 ₽ за вызов. Сравнивайте только полные серии без предупреждений.')
    return
  }
  for(const option of options){
    process.env.POLZA_MODEL=process.env.ASSESSMENT_MODEL=option.id
    try{
      const price=await checkModel()
      // Observed Day 33 mean for this exercise. Only a preliminary filter.
      if(price!==null&&price>0&&price<baseline.RUB/baseline.attempts){
        console.log('Кандидат для полного сравнения:',option.id)
        return
      }
    }catch(e){
      if(!(e instanceof Error)||![200,400,404,422,500,502,503,504].includes(Number(e.cause)))throw e
      console.log(e.message)
    }
  }
  throw Error('Подходящая замена пока не подтверждена.')
}
async function scenario(version:number,parallel:number,warm=false){
  const dir=mkdtempSync(join(tmpdir(),'travel-benchmark-'))
  const db=version===33?new OldMetrics(':memory:'):new MetricsStore(':memory:')
  const ledger=new Ledger(dir,50)
  const reserve=quota(dir)
  let active=0,peak=0,bytes=0,attempts=0,warnings=0
  const seen=new Set<string>()
  const send:typeof fetch=async(url,options)=>{
    const body=String(options!.body)
    const payload=JSON.parse(body)
    bytes+=Buffer.byteLength(JSON.stringify(payload.messages))
    if(live){
      const hold=ceiling(body)
      if(!(spent+hold<=(compareCandidates?0.5:2))){budgetStop=true;console.error('Расчётный лимит, запрос не отправлен');throw Error('Test budget')}
      attempts++
      spent+=hold
      const response=await fetch(url,{...options,redirect:'error'})
      const envelope=response.ok?await response.clone().json().catch(()=>null):await diagnostic(response)
      const usage=envelope?.usage
      const price=usageFields(usage).rub
      if(price!==null)spent+=price-hold
      return response
    }
    attempts++
    const value=JSON.parse(payload.messages[1].content).preferences
    const transient=!seen.has(value)&&Number(value.split(' ').at(-1))%10===0
    seen.add(value)
    active++
    peak=Math.max(peak,active)
    await sleep(15)
    active--
    if(transient)return new Response(null,{status:503,headers:{'Retry-After':'0'}})
    const content=JSON.stringify({verdict:'conditional',summary:'Уточните пляж отеля.',advantages:[],limitations:[],unknowns:[]})
    // Same reference price for both versions to isolate caching, not a tariff forecast.
    return Response.json({choices:[{message:{content}}],usage:{cost_rub:0.00618619}})
  }
  const evaluate=assessments(ledger,gateway(ledger,new Queue(),12000,()=>{reserve('',Date.now(),false);return true}),send)
  const tasks=live?fixtures.length:50
  const latencies:number[]=[]
  const failures:Record<string,number>={}
  const run=async(i:number)=>{
    const user='user-'+i
    const input=live?fixtures[i]:{destinationId:'hurghada',month:11,preferences:'Песчаный пляж '+i}
    const started=performance.now()
    try{
      const result=version===33?
        await oldTrack('assessment',()=>previous(input,()=>reserve(user),key,send),db as OldMetrics):
        await track('assessment',()=>{ledger.limit(user,user);return evaluate(input,user,key)},db as MetricsStore)
      latencies.push(performance.now()-started)
      if(live&&latencies.length<=tasks){
        if(fresh){
          console.log(version,input.destinationId,input.month,input.preferences,JSON.stringify(result))
        }else{
          console.log(version,input.preferences,result.verdict,result.summary)
          const warning=qualityWarning(input.preferences,result.verdict,[result.summary,...result.limitations,...result.unknowns].join(' '))
          if(warning){warnings++;console.log('Проверить:',warning)}
        }
      }
    }catch(e){
      const code=String((e as {status?:number}).status??'error')
      failures[code]=(failures[code]??0)+1
    }
  }
  try{
    if(warm){
      for(let i=0;i<tasks;i++)await run(i)
      assert.equal(latencies.length,tasks)
      latencies.length=0
      peak=bytes=attempts=0
      await sleep(2)
    }
    const start=Date.now(),hits=counters.hit
    passes: for(let pass=0;pass<2;pass++){
      for(let i=0;i<tasks;i+=parallel){
        await Promise.all(Array.from({length:Math.min(parallel,tasks-i)},(_,k)=>run(i+k)))
        if(live&&Object.keys(failures).length)break passes
      }
    }
    const calls=db.range(start,Date.now()+1)
    if(!live)assert.equal(calls.length,attempts)
    else if(Object.keys(failures).length)console.log("Метрики попыток:",calls.filter(c=>c.error).map(c=>c.error))
    const n=latencies.length
    if(live&&!compareCandidates&&version===34){
      console.table([...new Set(calls.map(c=>c.model))].map(model=>{
        const group=calls.filter(c=>c.model===model)
        return {model,calls:group.length,errors:group.filter(c=>c.error).length,
          RUB:group.some(c=>c.rub===null)?null:+group.reduce((sum,c)=>sum+(c.rub??0),0).toFixed(8)}
      }))
    }
    const cost=calls.reduce((v,c)=>v+(c.rub??0),0)
    const missing=calls.filter(c=>c.rub===null).length
    rows.push({...(compareCandidates?{model:assessmentModel()}:{}),...(live&&!fresh?{warnings}:{}),version,parallel,warm,success:n,attempts,retries:calls.filter(c=>c.attempt>1).length,
      hits:counters.hit-hits,...(live?{}:{peak}),p95:n?Math.ceil(latencies.sort((a,b)=>a-b)[Math.ceil(.95*n)-1]):null,
      RUB:live&&missing?null:+cost.toFixed(6),unknown:missing,perSuccess:n&&(!live||!missing)?+(cost/n).toFixed(7):null,
      input:calls.reduce((s,c)=>s+(c.input??0),0),output:calls.reduce((s,c)=>s+(c.output??0),0),
      bytesPerCall:attempts?Math.round(bytes/attempts):0,failures:JSON.stringify(failures)})
    if(!live){
      assert.equal(n,version===33?95:100)
      assert.equal(attempts,version===33?100:warm?0:55)
      if(version===34)assert.ok(peak<=3)
    }
  }finally{ledger.db.close();db.close();rmSync(dir,{recursive:true,force:true})}
}
async function main(){
  if(select||compareCandidates)return selectModel()
  if(probe)return checkModel()
  console.log(live?'Polza, лимит теста 2 ₽ по резервам':'Симуляция, одинаковая условная цена успешного вызова',process.env.POLZA_MODEL||'deepseek/deepseek-v4-flash',assessmentModel())
  if(live){
    await scenario(34,1)
    if(!only34&&rows[0].success===10&&!rows[0].unknown)await scenario(33,1)
    rows.reverse()
  }else for(const n of [1,3,5]){
    await scenario(33,n)
    await scenario(34,n)
    if(!live)await scenario(34,n,true)
  }
  if(live)console.table(rows)
  else console.table(rows.map(({input,output,...row})=>row))
  if(live){
    if(rows.length!==(only34?1:2)||rows.some(r=>r.success!==10||r.unknown||r.RUB===null))throw Error('Incomplete live comparison')
    const before=only34?baseline:rows[0]
    const after=rows.at(-1)!
    if(only34)console.log('День 33, сохранённый замер 20.12.2026: 10 ответов, 0,049709 ₽')
    const show=(name:string,oldPrice:number,newPrice:number)=>{
      const diff=oldPrice>0?((newPrice/oldPrice-1)*100).toFixed(1)+'%':'нет базы'
      console.log(name,oldPrice.toFixed(7),'→',newPrice.toFixed(7),'₽',diff)
    }
    show('За вызов модели:',before.RUB/before.attempts,after.RUB/after.attempts)
    show('За ответ с учётом кэша:',before.RUB/before.success,after.RUB/after.success)
    console.log('Из кэша:',after.hits,'из',after.success)
    if(after.RUB/after.attempts>=before.RUB/before.attempts)console.warn('Снижение цены отдельного вызова не подтверждено.')
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
