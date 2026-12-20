import {z} from 'zod'

const updates=z.array(z.object({
  update_id:z.number().int().nonnegative(),
  message:z.unknown().optional()
}))
const message=z.object({
  chat:z.object({type:z.literal('private'),id:z.number().int()}),
  from:z.object({id:z.number().int(),is_bot:z.literal(false)}),
  text:z.string().trim().min(1)
})

export function telegram(token:string,owner:string,send=fetch){
  if(!token.trim() || !/^[1-9]\d*$/.test(owner)) throw Error('Missing Telegram settings')
  async function request(method:'getUpdates'|'sendMessage',body:unknown){
    // Never propagate fetch errors containing the bot URL (which includes a token).
    try {
      const result=await send('https://api.telegram.org/bot'+token+'/'+method,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
        redirect:'error',signal:AbortSignal.timeout(method==='getUpdates'?35000:10000)
      })
      if(result.ok) return z.object({ok:z.literal(true),result:z.unknown()}).parse(await result.json()).result
    }catch{/* replaced below */}
    throw Error('Telegram unavailable')
  }
  return {
    async notify(text:string){
      await request('sendMessage',{
        chat_id:owner,text:Array.from(text).slice(0,3900).join(''),link_preview_options:{is_disabled:true}
      })
    },
    async poll(offset:number){
      const result=await request('getUpdates',{offset,timeout:25,allowed_updates:['message'],limit:10})
      return updates.parse(result).map(update=>{
        const parsed=message.safeParse(update.message)
        const approved=parsed.success && String(parsed.data.chat.id)===owner && String(parsed.data.from.id)===owner
        return {next:update.update_id+1,text:approved?parsed.data.text:undefined}
      })
    }
  }
}
