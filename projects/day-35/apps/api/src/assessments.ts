import {RequestSchema,AssessmentSchema,type Assessment} from '@travel/shared'
import {assess,modelFor,catalog,Failure,instruction} from './core.ts'
import {counters,digest,gateway,Ledger} from './limits.ts'
import {day} from './metrics.ts'

export function assessments(ledger:Ledger,call=gateway(ledger),send=fetch){
  const pending=new Map<string,Promise<Assessment>>()
  const db=ledger.db
  return async(raw:unknown,client:string|null,key:string|undefined,now=Date.now())=>{
    const parsed=RequestSchema.safeParse(raw)
    if(!parsed.success)throw new Failure(400)
    const data=parsed.data
    const run=()=>assess(data,()=>{},key,send,call)
    // Legacy clients without an installation ID must never share private answers.
    if(!client)return run()
    const hash=digest(['model-output-v1',client,modelFor(data),instruction,catalog,data])
    db.prepare('DELETE FROM cache WHERE expires<=?').run(now)
    const cached=db.prepare('SELECT answer FROM cache WHERE key=?').get(hash)
    if(cached){
      counters.hit++
      return AssessmentSchema.parse(JSON.parse(String(cached.answer)))
    }
    const existing=pending.get(hash)
    if(existing){counters.joined++;return existing}
    counters.miss++
    const work=run().then(answer=>{
      db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(hash,now+day,JSON.stringify(answer))
      return answer
    }).finally(()=>pending.delete(hash))
    pending.set(hash,work)
    return work
  }
}
