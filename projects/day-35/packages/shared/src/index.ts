import {LensResult,PlaceResult} from './lens.ts'
export * from './lens.ts'
import { z } from 'zod'

export const months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь']
export const kinds = ['Пляж','Природа','Город','Культура'] as const
export const prices = ['Ниже среднего','Средний','Высокий'] as const
const month = z.number().int().min(1).max(12)
const id = z.string().regex(/^[a-z-]+$/)
export const DestinationSchema = z.object({
  id, name:z.string(), country:z.string(), source:z.url(),
  description:z.string(), season:z.string(), months:z.array(month).nonempty(),
  kinds:z.array(z.enum(kinds)).nonempty(), price:z.enum(prices)
})
export const CatalogSchema = z.array(DestinationSchema).nonempty()
export type Destination = z.infer<typeof DestinationSchema>
export type Filters = {month?:number, kind?:typeof kinds[number], price?:typeof prices[number]}
export function matches(d:Destination,f:Filters) {
  return (!f.month || d.months.includes(f.month)) && (!f.kind || d.kinds.includes(f.kind)) &&
    (!f.price || d.price===f.price)
}
export const RequestSchema = z.object({
  destinationId:id, month, preferences:z.string().trim().min(1).max(1000)
}).strict()
export type AssessmentRequest = z.infer<typeof RequestSchema>
export const verdicts = {
  suitable:'Подходит', conditional:'Есть нюансы', unsuitable:'Вряд ли подойдёт', unknown:'Мало данных'
}
const points = z.array(z.string().trim().min(1).max(400)).max(4)
export const AssessmentSchema = z.object({
  verdict:z.enum(['suitable','conditional','unsuitable','unknown']),
  summary:z.string().trim().min(1).max(600), advantages:points, limitations:points, unknowns:points
}).strict()
export type Assessment = z.infer<typeof AssessmentSchema>
export function sections(a:Assessment):[string,string[]][] {
  return [['В вашу пользу',a.advantages],['Ограничения',a.limitations],['Что проверить',a.unknowns]]
}
const session=z.uuid()
export const ChatInput=z.object({
  session:session.optional(),message:z.string().trim().min(1).max(1000)
}).strict()
export const DecisionInput=z.object({session,id:z.uuid(),confirm:z.boolean()}).strict()
export const ChatResult=z.object({
  session,reply:z.string().min(1),tools:z.array(z.string()),
  sources:z.array(z.object({title:z.string(),url:z.url().startsWith('https://')})),
  favorites:z.array(id),
  proposal:z.object({id:z.uuid(),action:z.enum(['add','remove']),destinationId:id}).optional()
}).strict()
export type ChatResponse=Omit<z.infer<typeof ChatResult>,'session'>
export class SessionExpired extends Error {}

export function client(origin:string,storage?:{read():string|null,save(id:string):void}) {
  let installation:string|null=null
  try{installation=storage?.read()??null}catch{/* private browsing */}
  // The opaque session token never enters the rendered message history.
  let token:string|undefined
  async function conversation(path:string,body:unknown):Promise<ChatResponse>{
    const {session,...turn}=await call(path,ChatResult,body)
    token=session
    return turn
  }
  async function call<T>(path:string,schema:z.ZodType<T>,body?:unknown) {
    const photo=body instanceof Uint8Array ? body : undefined
    const timer = new AbortController()
    const timeout = setTimeout(()=>timer.abort(),path==="chat"?65000:35000)
    try {
      const response = await fetch(origin + '/api/v1/' + path,{
        signal:timer.signal,headers:{...(installation?{'X-Travel-Client':installation}:{}),...(body?{'Content-Type':photo?'application/octet-stream':'application/json'}:{})},
        ...(body?{method:'POST',body:photo?new Uint8Array(photo).buffer:JSON.stringify(body)}:{})
      }).catch(()=>{throw new Error('Нет связи с сервером. Проверьте подключение.')})
      const issued=response.headers.get('x-travel-client')
      if(issued){
        installation=issued
        try{storage?.save(issued)}catch{/* keep in memory */}
      }
      if (!response.ok) {
        if(photo&&[400,413,415].includes(response.status))throw Error('Не удалось прочитать снимок. Выберите другое фото.')
        if(photo&&response.status===402)throw Error('Бюджет распознавания исчерпан. Поиск по фото доступен.')
        if(photo&&response.status>=500&&!response.headers.has('retry-after'))
          throw Error(path==='lens/identify'?'Распознавание места недоступно. Похожие направления остаются на экране.':'Поиск по фото пока недоступен. Попробуйте позже.')
        if(response.status===410){
          token=undefined
          throw new SessionExpired('Сессия завершена. Начните новый диалог.')
        }
        const messages:Record<number,string> = {
          409:'Предложение уже недействительно. Повторите просьбу.',
          400:'Проверьте введённые данные.',404:'Направление не найдено.',
          402:'Дневной бюджет ИИ исчерпан. Каталог и сохранённые оценки доступны. Новые запросы с 00:00 (UTC+4).',
          502:'Модель не смогла ответить. Каталог доступен, повторите запрос позже.',
          503:response.headers.has('retry-after')?'Все места заняты. Повторите через 5 секунд.':'Сервис временно недоступен. Попробуйте позже.',
          429:response.headers.has('retry-after')?'Лимит запросов. Повторите через '+response.headers.get('retry-after')+' с.':'Лимит запросов исчерпан. Попробуйте позже.',504:'Модель не успела ответить. Повторите запрос.'
        }
        throw new Error(messages[response.status] ?? 'Сервис временно недоступен. Попробуйте позже.')
      }
      try {
        return schema.parse(await response.json())
      } catch {
        throw new Error('Не удалось распознать формат ответа сервера. Обновите приложение или повторите позже.')
      }
    } catch(error) {
      if(timer.signal.aborted) throw new Error('Сервер не успел ответить. Повторите запрос.')
      throw error
    } finally { clearTimeout(timeout) }
  }
  return {
    chat:(message:string)=>conversation('chat',ChatInput.parse({session:token,message})),
    decide:(id:string,confirm:boolean)=>conversation('chat/decision',DecisionInput.parse({session:token,id,confirm})),
    lens:(photo:Uint8Array)=>call('lens/search',LensResult,photo),
    identify:(photo:Uint8Array)=>call('lens/identify',PlaceResult,photo),
    catalog:async()=>call('destinations',CatalogSchema),
    assess:async(input:AssessmentRequest)=>call('assessments',AssessmentSchema,RequestSchema.parse(input))
  }
}

// Three columns and four rows in assets/destinations.png. Keep filters independent of tile order.
export const covers = [
  'hurghada','antalya','phuket',
  'dubai','bali','male',
  'nha-trang','sochi','batumi',
  'barcelona','tokyo','rome'
]
export function coverFrame(id:string, ratio:number) {
  const index=covers.indexOf(id)
  if(index<0) return null
  const width=303 // slight overscan hides the seams
  const height=width*ratio
  const left=50-(index%3+0.5)*width/3
  const top=50-(Math.floor(index/3)+0.5)*height/4
  return {width:percent(width),height:percent(height),left:percent(left),top:percent(top)}
}
function percent(value:number): `${number}%` {return `${value}%`}
export type {Call,Origin,Totals,Report} from './monitor.ts'
