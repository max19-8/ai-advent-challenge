import {test,expect} from 'vitest'
import {sessions} from '../apps/api/src/sessions.ts'
import {client,SessionExpired} from '../packages/shared/src/index.ts'

const request={message:'Хочу в отпуск'}
const answer={reply:'Когда?',tools:[],sources:[]}
const add=async()=>({...answer,proposal:{destinationId:'hurghada',action:'add' as const}})
test('server binds confirmation to one session, one destination and one use',async()=>{
  const api=sessions()
  const a=await api.chat(request,add)
  const b=await api.chat(request,add)
  expect(a.favorites).toEqual([])
  const decision={session:a.session,id:a.proposal!.id,confirm:true}
  expect(()=>api.decide({...decision,session:b.session})).toThrowError(expect.objectContaining({status:409}))
  expect(()=>api.decide({...decision,destinationId:'dubai'})).toThrowError(expect.objectContaining({status:400}))
  expect(api.decide(decision).favorites).toEqual(['hurghada'])
  expect(()=>api.decide(decision)).toThrow()
  const removal=await api.chat({...request,session:a.session},async()=>({...answer,proposal:{destinationId:'hurghada',action:'remove'}}))
  expect(removal.favorites).toEqual(['hurghada'])
  expect(api.decide({...decision,id:removal.proposal!.id}).favorites).toEqual([])
})
test('cancel, expiry and new message invalidate proposals',async()=>{
  let time=1
  const api=sessions(()=>time)
  const a=await api.chat(request,add)
  const session=a.session
  const cancel={session,id:a.proposal!.id,confirm:false}
  expect(api.decide(cancel).favorites).toEqual([])
  expect(()=>api.decide({...cancel,confirm:true})).toThrow()
  const b=await api.chat({...request,session},add)
  time+=300001
  expect(()=>api.decide({session,id:b.proposal!.id,confirm:true})).toThrow()
  const c=await api.chat({...request,session},add)
  await api.chat({...request,session},async()=>answer)
  expect(()=>api.decide({session,id:c.proposal!.id,confirm:true})).toThrow()
  time+=3600001
  await expect(api.chat({...request,session},add)).rejects.toMatchObject({status:410})
})
test('overlapping requests rejected and previous turns available for clarification',async()=>{
  const api=sessions()
  const {session}=await api.chat(request,async()=>answer)
  const next=api.chat({session,message:'В ноябре'},async({history})=>{
    expect(history.map(m=>m.content)).toEqual([request.message,answer.reply])
    return answer
  })
  await expect(api.chat({...request,session},add)).rejects.toMatchObject({status:409})
  await next
})
test('both clients use the same protocol and recover from session expiry',async()=>{
  const original=globalThis.fetch
  let time=1
  const api=sessions(()=>time)
  globalThis.fetch=async(url,init)=>{
    const data=JSON.parse(String(init?.body))
    try{return Response.json(String(url).endsWith('/decision')?api.decide(data):await api.chat(data,add))}
    catch{return new Response(null,{status:410})}
  }
  try{
    for(const base of ['', 'https://travel.example.org']){
      const app=client(base)
      const a=await app.chat(request.message)
      expect(a).not.toHaveProperty('session')
      expect((await app.decide(a.proposal!.id,true)).favorites).toEqual(['hurghada'])
      time+=3600001
      await expect(app.chat('Ноябрь')).rejects.toBeInstanceOf(SessionExpired)
      expect((await app.chat('Новая поездка')).favorites).toEqual([])
    }
  }finally{globalThis.fetch=original}
})

test('a multi-step turn counts once per IP and every step consumes daily quota',async()=>{
  const {quota}=await import('../apps/api/src/core.ts')
  const {mkdtempSync,readFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const dir=mkdtempSync(tmpdir()+'/travel-rate-')
  try{
    const reserve=quota(dir)
    for(let i=0;i<5;i++){
      reserve('client',0)
      reserve('client',0,false)
    }
    expect(()=>reserve('client',0)).toThrow()
    expect(JSON.parse(readFileSync(dir+'/usage.json','utf8')).count).toBe(10)
  }finally{rmSync(dir,{recursive:true,force:true})}
})
