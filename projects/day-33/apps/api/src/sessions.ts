import {randomUUID} from 'node:crypto'
import {ChatInput,ChatResult,DecisionInput,type ChatResponse} from '@travel/shared'
import {catalog,Failure} from './core.ts'

type Turn={role:'user'|'assistant',content:string}
type Answer=Omit<ChatResponse,'favorites'|'proposal'> & {
  proposal?:Omit<NonNullable<ChatResponse['proposal']>,'id'>
}
type Session={
  history:Turn[],favorites:Set<string>,expires:number,busy:boolean,
  pending?:NonNullable<ChatResponse['proposal']> & {until:number}
}
const hour=3600000
function remember(state:Session,...turns:Turn[]){
  state.history=[...state.history,...turns].slice(-12)
}

export function sessions(now=Date.now){
  const active=new Map<string,Session>()
  function get(id:string){
    const state=active.get(id)
    if(!state || state.expires<=now()) throw new Failure(410)
    if(state.busy) throw new Failure(409)
    return state
  }
  async function chat(raw:unknown,run:(input:{history:Turn[],message:string,favorites:string[]})=>Promise<Answer>){
    const parsed=ChatInput.safeParse(raw)
    if(!parsed.success) throw new Failure(400)
    const {session,message}=parsed.data
    for(const [key,value] of active) if(!value.busy && value.expires<=now()) active.delete(key)
    if(!session && active.size>=500) throw new Failure(429)
    const token=session??randomUUID()
    const state:Session=session?get(session):{history:[],favorites:new Set(),expires:now()+hour,busy:false}
    active.set(token,state)
    state.busy=true
    state.pending=undefined
    try{
      const favorites=[...state.favorites]
      const answer=await run({message,history:state.history.slice(),favorites})
      if(answer.proposal && !catalog.some(d=>d.id===answer.proposal!.destinationId)) throw new Failure(502)
      const proposal=answer.proposal?{...answer.proposal,id:randomUUID()}:undefined
      const result=ChatResult.parse({...answer,proposal,session:token,favorites})
      if(proposal) state.pending={...proposal,until:now()+300000}
      remember(state,{role:'user',content:message},{role:'assistant',content:answer.reply})
      state.expires=now()+hour
      return result
    }catch(error){
      if(!session) active.delete(token)
      throw error
    }finally{state.busy=false}
  }
  function decide(raw:unknown){
    const parsed=DecisionInput.safeParse(raw)
    if(!parsed.success) throw new Failure(400)
    const {session,id,confirm}=parsed.data
    const state=get(session)
    const pending=state.pending
    if(!pending || pending.id!==id || pending.until<=now()) throw new Failure(409)
    state.pending=undefined
    const {action,destinationId}=pending
    const name=catalog.find(d=>d.id===destinationId)!.name
    if(confirm){
      if(action==='add') state.favorites.add(destinationId)
      else state.favorites.delete(destinationId)
    }
    const reply=!confirm?'Отменено. Избранное осталось без изменений.':
      action==='add'?('В избранном — '+name+'.'):('Убрали из избранного — '+name+'.')
    remember(state,{role:'user',content:confirm?'Подтверждаю':'Отмена'},{role:'assistant',content:reply})
    state.expires=now()+hour
    return ChatResult.parse({session,reply,tools:[],sources:[],favorites:[...state.favorites]})
  }
  return {chat,decide}
}
