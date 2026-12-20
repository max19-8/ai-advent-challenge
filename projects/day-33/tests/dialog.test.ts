import {test,expect,vi} from 'vitest'
import {sessions} from '../apps/api/src/sessions.ts'
import {runAgent} from '../apps/api/src/agent.ts'
import * as guides from '../apps/api/src/knowledge.ts'
import {client} from '../packages/shared/src/index.ts'
import {provider} from './provider.mjs'

const query='В ноябре хочу на пляж. Найди и сравни два курорта с бюджетом до среднего'
test.each(['','https://travel.example.org'])('общий клиент %s → сессия → агент → RAG и избранное',async origin=>{
  const api=sessions()
  const transport=globalThis.fetch
  const reserve=vi.fn()
  globalThis.fetch=async(url,init)=>{
    const data=JSON.parse(String(init?.body))
    if(url===origin+'/api/v1/chat/decision') return Response.json(api.decide(data))
    expect(url).toBe(origin+'/api/v1/chat')
    return Response.json(await api.chat(data,input=>runAgent({...input,key:'test',reserve},provider)))
  }
  try{
    const app=client(origin)
    expect((await app.chat('Хочу в отпуск')).reply).toMatch(/Когда.*\?/)
    const match=await app.chat(query)
    expect(match.tools).toEqual(['search','compare'])
    expect(match.sources.length).toBeGreaterThan(0)
    expect(match.reply).toBe('Хургада дешевле Пхукета.')
    const ask=await app.chat('Добавь Хургаду в избранное')
    expect(ask.favorites).toEqual([])
    expect((await app.decide(ask.proposal!.id,true)).favorites).toEqual(['hurghada'])
    expect(reserve).toHaveBeenCalledTimes(5)
    const unavailable=vi.spyOn(guides,'retrieve').mockImplementationOnce(()=>{throw Error('offline')})
    const failed=await app.chat(query)
    expect(unavailable).toHaveBeenCalledOnce()
    expect(failed.reply).toMatch(/^Не удалось/)
    expect(failed.favorites).toEqual(['hurghada'])
    expect(reserve).toHaveBeenCalledTimes(7)
  }finally{globalThis.fetch=transport;vi.restoreAllMocks()}
})
