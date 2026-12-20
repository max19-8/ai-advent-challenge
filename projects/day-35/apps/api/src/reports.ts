import {counters} from './limits.ts'
import {timingSafeEqual} from 'node:crypto'
import {createServer} from 'node:http'
import type {Call,Report,Totals} from '@travel/shared'
import {day,midnight,droppedWrites,type MetricsStore} from './metrics.ts'

function totals(rows:Call[]):Totals{
  const sorted=rows.map(r=>r.ms).sort((a,b)=>a-b)
  return {
    calls:rows.length,failures:rows.filter(r=>r.error!==null).length,
    retries:rows.filter(r=>r.attempt>1).length,
    knownRub:Number(rows.reduce((n,r)=>n+(r.rub??0),0).toFixed(10)),
    unknownCosts:rows.filter(r=>r.rub===null).length,
    estimatedCosts:rows.filter(r=>r.estimated).length,
    input:rows.reduce((n,r)=>n+(r.input??0),0),output:rows.reduce((n,r)=>n+(r.output??0),0),
    unknownTokens:rows.filter(r=>r.input===null||r.output===null).length,
    avgMs:Math.round(sorted.reduce((a,b)=>a+b,0)/(rows.length||1)),
    p95Ms:sorted[Math.ceil(sorted.length*0.95)-1]??0
  }
}
function counts(names:string[]){
  const map:Record<string,number>=Object.create(null)
  for(const name of names)map[name]=(map[name]??0)+1
  return map
}
export function period(from:string,to:string,now=Date.now()){
  if(typeof from!=='string'||typeof to!=='string'||!/^\d+$/.test(from)||!/^\d+$/.test(to))return null
  const a=Number(from),b=Number(to)
  if(b<=a || b>now+60000 || b-a>30*day || a<now-30*day-60000)return null
  return {from:a,to:b}
}
export function authorized(header:string|undefined,...tokens:(string|undefined)[]){
  if(!header?.startsWith('Bearer '))return false
  const secret=Buffer.from(header.slice(7))
  return tokens.some(token=>!!token && token.length>=16 && Buffer.byteLength(token)===secret.length &&
    timingSafeEqual(secret,Buffer.from(token)))
}
export function report(db:MetricsStore,from:number,to:number,prometheusUp:boolean|null,now=Date.now()):Report{
  const rows=db.range(from,to)
  const today=totals(db.range(midnight(now),now+1))
  const budget=Number(process.env.DAILY_BUDGET_RUB)
  const buckets=to-from<=3600000?60:to-from<=day?24:to-from<=7*day?42:30
  const width=Math.max(1,Math.ceil((to-from)/buckets))
  const parts=Array.from({length:Math.ceil((to-from)/width)},():Call[]=>[])
  for(const r of rows) parts[Math.floor((r.at-from)/width)].push(r)
  return {
    ...totals(rows),from,to,prometheusUp,
    todayRub:today.knownRub,todayUnknownCosts:today.unknownCosts,
    budgetRub:Number.isFinite(budget)&&budget>=0?budget:50,
    byOrigin:{
      chat:totals(rows.filter(r=>r.origin==='chat')),
      assessment:totals(rows.filter(r=>r.origin==='assessment')),
      lens:totals(rows.filter(r=>r.origin==='lens')),
      observer:totals(rows.filter(r=>r.origin==='observer'))
    },
    errors:counts(rows.flatMap(r=>r.error?[r.error]:[])),tools:counts(rows.flatMap(r=>r.tools)),
    expensive:rows.filter(r=>r.rub!==null).sort((a,b)=>b.rub!-a.rub!).slice(0,5),
    slow:rows.sort((a,b)=>b.ms-a.ms).slice(0,5),
    series:parts.map((part,i)=>({at:from+i*width,...totals(part)}))
  }
}

export async function scrapeStatus(base=process.env.PROMETHEUS_URL,send=fetch){
  if(!base)return null
  try{
    const url=new URL('/api/v1/query',base)
    url.searchParams.set('query','up{job="travel"}')
    const res=await send(url.toString(),{signal:AbortSignal.timeout(1500),redirect:'error'})
    if(!res.ok)return null
    const value=(await res.json())?.data?.result?.[0]?.value?.[1]
    return value==='1'?true:value==='0'?false:null
  }catch{return null}
}

// Sliding-window gauges. No user, request ID, URL or model output in labels.
export function exposition(db:MetricsStore,now=Date.now()){
  const rows=db.range(now-day,now+1)
  const result=['# TYPE travel_monitor_dropped_writes_total counter','travel_monitor_dropped_writes_total '+droppedWrites]
  const groups=(['chat','assessment','lens','observer'] as const).map(origin=>({
    origin,values:totals(rows.filter(row=>row.origin===origin))
  }))
  for(const [name,key] of Object.entries({calls:'calls',errors:'failures',retries:'retries',cost_rub:'knownRub',
    cost_unknown:'unknownCosts',tokens_input:'input',tokens_output:'output',latency_p95_ms:'p95Ms'})){
    const metric='travel_model_'+name+'_24h'
    result.push('# TYPE '+metric+' gauge')
    for(const {origin,values} of groups)result.push(metric+'{origin="'+origin+'"} '+values[key as keyof Totals])
  }
  result.push('# TYPE travel_tool_calls_24h gauge')
  for(const [name,n] of Object.entries(counts(rows.flatMap(row=>row.tools)))){
    result.push('travel_tool_calls_24h{tool="'+name+'"} '+n)
  }
  for(const [name,value] of Object.entries(counters)){
    const metric='travel_api_'+name+(['active','waiting'].includes(name)?'':'_total')
    result.push('# TYPE '+metric+' '+(['active','waiting'].includes(name)?'gauge':'counter'),metric+' '+value)
  }
  return result.join('\n')+'\n'
}
export function startMetricsServer(db:MetricsStore){
  const port=Number(process.env.METRICS_PORT??9100)
  if(!port)return
  return createServer((req,res)=>{
    if(req.method!=='GET'||req.url!=='/metrics'){res.writeHead(404).end();return}
    try{
      const text=exposition(db)
      res.writeHead(200,{'Content-Type':'text/plain; version=0.0.4; charset=utf-8'}).end(text)
    }catch{res.writeHead(503).end()}
  }).listen(port,process.env.HOST||'127.0.0.1')
}
