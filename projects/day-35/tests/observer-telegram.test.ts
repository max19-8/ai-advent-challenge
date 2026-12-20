import {expect,test,vi} from 'vitest'
import {telegram} from '../apps/api/src/observer-telegram.ts'

test('Telegram ignores other users, chat types, bot senders and non-text events',async()=>{
  const msg={chat:{type:'private',id:42},from:{id:42,is_bot:false},text:' /status '}
  const result=[msg,{...msg,chat:{type:'group',id:42}},{...msg,chat:{type:'private',id:9}},
    {...msg,from:{id:10,is_bot:false}},{...msg,from:{id:42,is_bot:true}},undefined,
    {...msg,text:undefined}].map((message,i)=>({message,update_id:i+9}))
  const send=vi.fn(async(_:unknown,opts?:RequestInit)=>Response.json({ok:true,result}))
  const bot=telegram('token','42',send)
  const batch=await bot.poll(9)
  expect(batch.filter(event=>event.text)).toEqual([{next:10,text:'/status'}])
  expect(batch.at(-1)?.next).toBe(16)
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({offset:9,timeout:25})
  await bot.notify('Честный отчёт')
  expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toMatchObject({chat_id:'42',text:'Честный отчёт'})
})
test('Telegram errors hide sensitive URLs and reject unsuccessful responses',async()=>{
  const bot=telegram('secret','42',async url=>{throw Error(String(url))})
  await expect(bot.poll(0)).rejects.toThrow(/^Telegram unavailable$/)
  await expect(telegram('secret','42',async()=>Response.json({ok:false})).notify('Hello')).rejects.toThrow()
  expect(()=>telegram('secret','')).toThrow()
})
