import type {Call,Report,Totals} from '@travel/shared'
import {z} from 'zod'
import {scrapeStatus} from './reports.ts'
import {midnight,day} from './metrics.ts'

const minute=60_000
export const localDay=(at:number)=>new Date(at+4*60*minute).toISOString().slice(0,10)
const stamp=(at:number)=>localDay(at)+' '+new Date(at+4*60*minute).toISOString().slice(11,16)
const periods=['5m','15m','1h','6h','24h','today','yesterday','7d','30d'] as const
export type Period=typeof periods[number]
export function windowFor(period:Period,now:number){
  const start=midnight(now)
  if(period==='yesterday') return {from:start-day,to:start}
  const from=period==='today'?start:now-({'5m':5,'15m':15,'1h':60,'6h':360,'24h':1440,'7d':10080,'30d':43200}[period])*minute
  return {from,to:Math.max(from+1,now)}
}

const count=z.number().int().nonnegative()
const totals=z.object({
  calls:count,failures:count,retries:count,knownRub:z.number().nonnegative(),unknownCosts:count,
  estimatedCosts:count,input:count,output:count,unknownTokens:count,avgMs:z.number(),p95Ms:z.number()
})
const call=z.object({
  id:z.string(),turnId:z.string(),origin:z.enum(['chat','assessment','lens','observer']),model:z.string(),at:z.number(),
  step:count,attempt:count,ms:z.number(),tools:z.array(z.string()),status:count.nullable(),
  error:z.string().nullable(),input:count.nullable(),output:count.nullable(),rub:z.number().nullable(),estimated:z.boolean()
})
const reportSchema=totals.extend({
  todayRub:z.number().nonnegative(),todayUnknownCosts:count,from:z.number(),to:z.number(),budgetRub:z.number().nonnegative(),prometheusUp:z.boolean().nullable(),
  errors:z.record(z.string(),count),tools:z.record(z.string(),count),
  byOrigin:z.object({chat:totals,assessment:totals,lens:totals,observer:totals}),
  expensive:z.array(call),slow:z.array(call),series:z.array(totals.extend({at:z.number()}))
})

export function monitoringApi(base:string,token:string,prometheus:string,send=fetch){
  return {
    async read(period:Period,now:number):Promise<Report>{
      if(!token) throw Error('Monitor token missing')
      const {from,to}=windowFor(period,now)
      const url=new URL('/api/v1/monitor',base)
      url.searchParams.set('from',String(from))
      url.searchParams.set('to',String(to))
      const res=await send(url.toString(),{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)})
      if(!res.ok) throw Error('Monitoring API unavailable')
      const report=reportSchema.parse(await res.json())
      if(report.from!==from || report.to!==to) throw Error('Unexpected report period')
      return report
    },
    probe:()=>scrapeStatus(prometheus,send)
  }
}
export type MetricsReader=ReturnType<typeof monitoringApi>
export const range=z.strictObject({period:z.enum(periods)})
export type Focus='summary'|'errors'|'tools'|'cost'|'latency'
const rub=(amount:number)=>Number(amount.toFixed(6)).toLocaleString('ru-RU',{maximumFractionDigits:6})+' ₽'
export function costs(s:Totals){
  if(s.calls && s.calls===s.unknownCosts) return 'нет цен ('+s.calls+')'
  return rub(s.knownRub)+(s.estimatedCosts?' (есть оценки)':'')+(s.unknownCosts?' + без цены: '+s.unknownCosts:'')
}
const sorted=(stats:Record<string,number>)=>Object.entries(stats).sort((a,b)=>b[1]-a[1]).slice(0,8)
  .map(([key,n])=>key+' × '+n).join(', ')||'нет'
export function failures(s:Report){
  return (s.calls?s.failures+' из '+s.calls+' ('+(100*s.failures/s.calls).toFixed(1)+'%)':'нет вызовов')+
    (s.failures?' · '+sorted(s.errors):'')
}
function top(rows:Call[],cost:boolean){
  return rows.slice(0,3).map(c=>[c.id.slice(0,8),stamp(c.at),c.origin,c.model,
    cost?(c.rub===null?'цена неизвестна':(c.estimated?'≈':'')+rub(c.rub)):c.ms+' мс'].join(' · ')).join('\n')||'нет данных'
}
export function formatReport(r:Report,period:Period,focus:Focus='summary'){
  const lines=['Travel Explorer · '+stamp(r.from)+' — '+stamp(r.to)+' (UTC+4)']
  if(period!=='yesterday') lines.push('Доступность по последней проверке Prometheus: '+(r.prometheusUp===null?'нет данных':r.prometheusUp?'доступен':'нет ответа'))
  lines.push('Вызовов: '+r.calls+' · повторов: '+r.retries,
    'Ошибки: '+failures(r))
  if(focus==='cost'||focus==='summary') lines.push('Расход за период: '+costs(r))
  if(period!=='yesterday' && (focus==='cost'||focus==='summary')) lines.push('Сегодня учтено '+rub(r.todayRub)+' из '+rub(r.budgetRub)+
    (r.todayUnknownCosts?' · без цены: '+r.todayUnknownCosts:''))
  if(!r.calls) return lines.join('\n')
  if(focus==='summary'||focus==='cost'){
    lines.push('Чат: '+costs(r.byOrigin.chat)+' · оценка: '+costs(r.byOrigin.assessment)+' · фото: '+costs(r.byOrigin.lens)+' · наблюдатель: '+costs(r.byOrigin.observer),
      'Токены вход / выход: '+r.input+' / '+r.output+(r.unknownTokens?' · без данных: '+r.unknownTokens:''),
      'Самые дорогие вызовы:\n'+top(r.expensive,true))
  }
  if(focus==='summary'||focus==='latency') lines.push('Среднее: '+Math.round(r.avgMs)+' мс · p95: '+Math.round(r.p95Ms)+' мс',
    'Самые медленные вызовы:\n'+top(r.slow,false))
  if(focus==='summary'||focus==='tools') lines.push('Инструменты: '+sorted(r.tools))
  return lines.join('\n')
}
