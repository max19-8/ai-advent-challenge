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
  tool_calls:z.array(toolCall).max(1).nullish()
})})).nonempty()})

type AgentOptions={
  key:string,model:string,api:MetricsReader,
  reserve:()=>boolean,call:typeof fetch,usedTool:(name:string)=>void,failCall:(reason:'schema'|'tool')=>void
}
const down=(up:boolean|null)=>'API мониторинга недоступен. '+(up===null?'Нет данных Prometheus.':
  up?'Prometheus видит сервис. Проверьте доступ к API.':'Prometheus не получает ответ от сервиса.')

export async function status(api:MetricsReader,period:Period,now:number){
  try{return formatReport(await api.read(period,now))}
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
  async function request(first:boolean) {
    if(!key || !opts.reserve()) throw Error('Observer limit')
    const response=await opts.call('https://polza.ai/api/v1/chat/completions',{
      method:'POST',signal:AbortSignal.timeout(20000),redirect:'error',
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,messages,max_tokens:800,...(first?{tools,tool_choice:'auto'}:{})})
    })
    if(!response.ok) throw Error('Polza HTTP failure')
    try{return completion.parse(await response.json()).choices[0].message}
    catch{opts.failCall('schema');throw Error('Invalid completion')}
  }
  let first
  try{first=await request(true)}
  catch{return 'ИИ недоступен или исчерпан лимит. Сводка за 5 минут:\n'+await status(api,'5m',now)}
  const action=first.tool_calls?.[0]
  const operation=operations.find(item=>item.name===action?.function.name)
  let args
  try{
    if(!operation||!action) throw Error()
    args=range.parse(JSON.parse(action.function.arguments))
  }catch{
    opts.failCall('schema')
    return 'Не удалось выбрать операцию. Сводка за 5 минут:\n'+await status(api,'5m',now)
  }
  opts.usedTool(operation.name)
  let report
  try{report=await api.read(args.period,now)}
  catch{opts.failCall('tool');return down(await api.probe())}
  const facts=formatReport(report,operation.focus)
  if(!report.calls) return facts
  messages.push({role:'assistant',...first},{role:'tool',tool_call_id:action.id,content:facts})
  try{
    const answer=await request(false)
    if(answer.content?.trim() && !answer.tool_calls?.length) return answer.content.trim().slice(0,800)+'\n\n'+facts
    opts.failCall('schema')
  }catch{/* The factual report remains available without a model. */}
  return facts
}
