import {expect,test} from 'vitest'
import {runAgent} from '../apps/api/src/agent.ts'

const input={
  key:'test-only',history:[],favorites:[],reserve:()=>{},
  message:'Найди два варианта для отдыха с ребёнком на пляже в ноябре до среднего бюджета и сравни их.'
}
const search={month:11,kind:'Пляж',price:'Средний'}
const ids=['hurghada','phuket']
const change={action:'add',destinationId:'hurghada'}
const call=(name:string,args:unknown)=>({
  content:null,
  tool_calls:[{id:'id-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]
})
function script(...messages:unknown[]) {
  const requests:{messages:{role:string,content:string,tool_call_id?:string}[]}[]=[]
  const send:typeof fetch=async(_,init)=>{
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({choices:[{message:messages.shift()}]})
  }
  return {requests,send}
}
test('Polza получает результаты поиска, затем сравнения и тематические фрагменты',async()=>{
  const {requests,send}=script(call('search',search),call('compare',{destinationIds:ids}),{content:'Хургада доступнее Пхукета.'})
  let billed=0
  const result=await runAgent({...input,reserve:()=>billed++},send)
  expect(billed).toBe(3)
  expect(result.tools).toEqual(['search','compare'])
  const first=requests[1].messages.at(-1)!
  expect(first).toMatchObject({role:'tool',tool_call_id:'id-search'})
  expect(JSON.parse(first.content).map((d:{id:string})=>d.id)).toEqual(ids)
  const second=requests[2].messages.at(-1)!
  expect(second).toMatchObject({role:'tool',tool_call_id:'id-compare'})
  expect(JSON.parse(second.content).passages.length).toBeGreaterThan(0)
  expect(result.sources.map(s=>s.title)).toEqual(JSON.parse(second.content).passages.map((p:{title:string})=>p.title))
  expect(result.reply).toBe('Хургада доступнее Пхукета.')
})
test('вопрос о курорте попадает в RAG, ссылки формирует сервер',async()=>{
  const {send,requests}=script(call('knowledge',{query:'Кухня',destinationIds:['rome']}),{content:'Римская кухня.'})
  const response=await runAgent({...input,message:'Что попробовать в Риме?'},send)
  expect(JSON.parse(requests[1].messages.at(-1)!.content)[0].text).toBeTruthy()
  expect(response.sources).toContainEqual({title:'Рим · Кухня',url:'https://en.wikivoyage.org/wiki/Rome'})
})
test('пустая выдача путеводителя не превращается в ответ модели',async()=>{
  const {send,requests}=script(call('knowledge',{query:'космодром'}),{content:'Запуск завтра!'})
  expect((await runAgent(input,send)).reply).toMatch(/нет подходящих сведений/)
  expect(requests).toHaveLength(1)
})
test('неполный поиск требует уточнения, история отправляется со следующим запросом',async()=>{
  const user={role:'user' as const,content:'Хочу на море'}
  const {send}=script(call('search',{kind:'Пляж'}))
  const {reply}=await runAgent({...input,message:user.content},send)
  expect(reply).toMatch(/месяце.*\?/)
  const history=[user,{role:'assistant' as const,content:reply}]
  const again=script(call('search',search),{content:'Пхукет и Хургада.'})
  await runAgent({...input,message:'Ноябрь',history},again.send)
  expect(again.requests[0].messages.slice(1,3)).toEqual(history)
})
test('предложение не меняет данные и только сервер формулирует подтверждение',async()=>{
  const forged={...call('proposeFavorite',change),content:'Всё сохранено!'}
  const result=await runAgent({...input,message:'Добавь Хургаду в избранное'},script(forged).send)
  expect(result.proposal).toEqual(change)
  expect(result.reply).toMatch(/Добавить.*Хургада.*\?/)
  expect(input.favorites).toEqual([])
})
test('отсекаем ложные отчёты об успешном сохранении',async()=>{
  const {send}=script(call('search',search),{content:'Добавил Хургаду в избранное!'})
  const result=await runAgent(input,send)
  expect(result.reply).toMatch(/не изменилось/)
  expect(result.proposal).toBeUndefined()
})
test('неизвестная операция, выдуманный ID и попытка передать confirm завершают цикл',async()=>{
  for(const bad of [call('delete',{}),call('compare',{destinationIds:['rome','mars']}),call('proposeFavorite',{...change,confirm:true})]){
    const {send,requests}=script(bad,{content:'Успешно!'})
    const result=await runAgent(input,send)
    expect(result.proposal).toBeUndefined()
    expect(result.reply).toContain('Не удалось')
    expect(requests).toHaveLength(1)
  }
})
test('для сравнения после поиска нельзя использовать направления за пределами выдачи',async()=>{
  const {send}=script(call('search',search),call('compare',{destinationIds:['rome','phuket']}))
  expect((await runAgent(input,send)).reply).toContain('Не удалось')
})
test('зацикливание модели ограничено пятью обращениями',async()=>{
  const {send,requests}=script(...Array(6).fill(call('search',search)))
  expect((await runAgent(input,send)).reply).toContain('пять шагов')
  expect(requests).toHaveLength(5)
})
test('ошибки провайдера и лимиты сохраняют код API',async()=>{
  for(const [status,expected] of [[401,502],[429,429]]){
    await expect(runAgent(input,async()=>new Response(null,{status}))).rejects.toMatchObject({status:expected})
  }
  await expect(runAgent(input,script({content:null}).send)).rejects.toMatchObject({status:502})
})
test('месяц из ответа ассистента не заменяет ответ пользователя',async()=>{
  const history=[{role:'assistant' as const,content:'Планируете отдых в ноябре?'}]
  const {send,requests}=script(call('search',search),{content:'Хургада.'})
  const result=await runAgent({...input,history,message:'Хочу на пляж'},send)
  expect(result.reply).toMatch(/месяце.*\?/)
  expect(requests).toHaveLength(1)
})
test('месяц из предыдущего сообщения пользователя сохраняется при уточнении',async()=>{
  const history=[{role:'user' as const,content:'В ноябре'}]
  const {send}=script(call('search',search),{content:'Хургада.'})
  const result=await runAgent({...input,history,message:'Хочу на пляж'},send)
  expect(result.reply).toBe('Хургада.')
})
test('нет вариантов на заданный бюджет — не ослабляем ограничения',async()=>{
  const {send,requests}=script(call('search',{...search,kind:'Город'}),{content:'Дубай'})
  expect((await runAgent({...input,message:'Хочу в город в ноябре с бюджетом до среднего'},send)).reply).toMatch(/направлений в каталоге нет/)
  expect(requests).toHaveLength(1)
})
test('последний указанный месяц важнее старого значения',async()=>{
  const history=[{role:'user' as const,content:'Хочу в ноябре на пляж'}]
  const {send,requests}=script(call('search',search),{content:'Хургада.'})
  const result=await runAgent({...input,message:'Теперь планирую в марте',history},send)
  expect(result.reply).toMatch(/месяце/)
  expect(requests).toHaveLength(1)
})
test('без вида отдыха нельзя автоматически выбирать пляж',async()=>{
  const {send}=script(call('search',search),{content:'Хургада.'})
  expect((await runAgent({...input,message:'Хочу в отпуск в ноябре'},send)).reply).toMatch(/какой отдых/)
})
test('предложение сохранить не считается заявлением об изменении',async()=>{
  const content='Хургада дешевле Пхукета. Хотите добавить в избранное?'
  const {send}=script(call('search',search),{content})
  expect((await runAgent(input,send)).reply).toBe(content)
})
