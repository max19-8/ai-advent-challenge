import {z} from 'zod'
import type {Focus,MetricsReader,Period} from './observer-report.ts'
import {formatReport,range} from './observer-report.ts'

type Tool={name:string,description:string,focus:Focus}
const operations:Tool[]=[
  {name:'getSummary',description:'Состояние, расход и общая статистика',focus:'summary'},
  {name:'getCosts',description:'Стоимость, токены и структура расходов',focus:'cost'},
  {name:'getSlowRequests',description:'Длительность и самые медленные вызовы',focus:'latency'},
  {name:'getExpensiveRequests',description:'Самые дорогие обращения к модели',focus:'cost'},
  {name:'getErrors',description:'Доля и типы ошибок, сбои, повторные попытки',focus:'errors'},
  {name:'getToolsUsage',description:'Использование инструментов',focus:'tools'}
]
const {$schema,...parameters}=z.toJSONSchema(range)
const tools=operations.map(({name,description})=>({type:'function',function:{name,description,parameters}}))
const toolCall=z.object({
  id:z.string().min(1),type:z.literal('function'),function:z.object({name:z.string(),arguments:z.string().max(300)})
})
const completion=z.object({choices:z.array(z.object({message:z.object({
  content:z.string().nullish(),reasoning_content:z.string().nullish(),
  tool_calls:z.array(toolCall).max(operations.length).nullish()
})})).nonempty()})

type AgentOptions={
  key:string,model:string,api:MetricsReader,
  reserve:()=>boolean,call:typeof fetch,usedTool:(name:string)=>void,failCall:(reason:'schema'|'tool')=>void
}
const down=(up:boolean|null)=>'API мониторинга недоступен. '+(up===null?'Нет данных Prometheus.':
  up?'Prometheus видит сервис. Проверьте доступ к API.':'Prometheus не получает ответ от сервиса.')

export async function status(api:MetricsReader,period:Period,now:number){
  try{return formatReport(await api.read(period,now),period)}
  catch{return down(await api.probe())}
}

export async function ask(question:string,now:number,opts:AgentOptions){
  const {key,model,api}=opts
  const messages:unknown[]=[{role:'system',content:
    'Ты наблюдатель Travel Explorer. Сначала обязательно вызови ровно один инструмент и укажи период. '+
    'Сегодня и вчера по времени Ульяновска. По умолчанию состояние за 5m, расход за today. '+
    'Для нескольких показателей используй getSummary. Получив результат, дай вывод по-русски до 3 предложений. '+
    'Используй только факты из ответа инструмента. Не придумывай причины. У тебя нет прав менять сервис.'},
    {role:'user',content:question}]
  const fallback:Period=/сегодня|за день/iu.test(question)?'today':/вчера/iu.test(question)?'yesterday':'5m'
  const summary=async(reason:string)=>reason+' Сводка '+({today:'за сегодня',yesterday:'за вчера','5m':'за 5 минут'} as const)[fallback]+':\n'+await status(api,fallback,now)
  let reason='Нет ответа от модели наблюдателя.'
  async function request(first:boolean) {
    if(!key){reason='У наблюдателя не настроен ключ модели.';throw Error(reason)}
    if(!opts.reserve()){reason='Исчерпан дневной лимит вызовов наблюдателя.';throw Error(reason)}
    const response=await opts.call('https://polza.ai/api/v1/chat/completions',{
      method:'POST',signal:AbortSignal.timeout(20000),redirect:'error',
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,messages,max_tokens:800,...(first?{tools,tool_choice:'auto'}:{})})
    })
    if(!response.ok){reason='ИИ недоступен. Polza HTTP '+response.status+'.';throw Error(reason)}
    try{return completion.parse(await response.json()).choices[0].message}
    catch{opts.failCall('schema');reason='Не удалось разобрать ответ модели.';throw Error(reason)}
  }
  let first
  try{first=await request(true)}
  catch{return summary(reason)}
  // Validate the entire batch before reading metrics. All tools share one snapshot.
  const actions=first.tool_calls??[]
  let batch
  try{
    if(!actions.length || new Set(actions.map(a=>a.id)).size!==actions.length)throw Error()
    batch=actions.map(action=>{
      const operation=operations.find(item=>item.name===action.function.name)
      if(!operation)throw Error()
      const {period}=range.parse(JSON.parse(action.function.arguments))
      return {action,operation,period}
    })
    if(new Set(batch.map(b=>b.period)).size!==1)throw Error()
  }catch{
    opts.failCall('schema')
    return summary('Не удалось выбрать операции за один период.')
  }
  let report
  try{report=await api.read(batch[0].period,now)}
  catch{opts.failCall('tool');return down(await api.probe())}
  messages.push({role:'assistant',...first})
  for(const {operation,action} of batch){
    opts.usedTool(operation.name)
    messages.push({role:'tool',tool_call_id:action.id,content:formatReport(report,batch[0].period,operation.focus)})
  }
  const facts=formatReport(report,batch[0].period,batch.length===1?batch[0].operation.focus:'summary')
  if(!report.calls) return facts
  try{
    const answer=await request(false)
    if(answer.content?.trim() && !answer.tool_calls?.length) return answer.content.trim().slice(0,800)+'\n\n'+facts
    opts.failCall('schema')
  }catch{/* The factual report remains available without a model. */}
  return facts
}
