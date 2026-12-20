import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {day,midnight,modelCall,usageFields} from './metrics.ts'
import {Failure} from './failure.ts'

export const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const counters={success:0,failed:0,hit:0,miss:0,joined:0,limited:0,overload:0,budget:0,waiting:0,active:0,wait_ms:0}

export class Queue {
  private active=0
  private waiting=new Set<()=>void>()
  constructor(private parallel=3,private capacity=12,private waitMs=5000){}
  async run<T>(task:()=>Promise<T>,signal?:AbortSignal|null){
    const start=Date.now()
    if(this.active>=this.parallel){
      if(this.waiting.size>=this.capacity){counters.overload++;throw new Failure(503,5)}
      await new Promise<void>((resolve,reject)=>{
        const cleanup=()=>{
          clearTimeout(timer)
          signal?.removeEventListener('abort',stop)
          this.waiting.delete(admit)
          counters.waiting--
        }
        const admit=()=>{cleanup();resolve()}
        const stop=()=>{cleanup();counters.overload++;reject(new Failure(503,5))}
        const timer=setTimeout(stop,this.waitMs)
        this.waiting.add(admit)
        counters.waiting++
        signal?.addEventListener('abort',stop,{once:true})
        if(signal?.aborted)stop()
      })
    }else this.active++
    counters.active++
    counters.wait_ms+=Date.now()-start
    try{
      if(signal?.aborted)throw new Failure(504)
      return await task()
    }finally{
      counters.active--
      const next=this.waiting.values().next().value
      if(next)next()
      else this.active--
    }
  }
}

const scale=1e9
export class Ledger{
  db:DatabaseSync
  constructor(dir:string,readonly budget=Number(process.env.DAILY_BUDGET_RUB??50)){
    if(!Number.isFinite(budget)||budget<0)throw Error('Invalid daily budget')
    mkdirSync(dir,{recursive:true})
    this.db=new DatabaseSync(join(dir,'limits.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS spend(id TEXT PRIMARY KEY,starts INTEGER,amount INTEGER);
      CREATE INDEX IF NOT EXISTS spend_day ON spend(starts);
      CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY,expires INTEGER,answer TEXT);
      CREATE TABLE IF NOT EXISTS traffic(client TEXT,at INTEGER);
      CREATE INDEX IF NOT EXISTS traffic_at ON traffic(at);`)
  }
  private atomic<T>(work:()=>T){
    this.db.exec('BEGIN IMMEDIATE')
    try{const result=work();this.db.exec('COMMIT');return result}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  limit(client:string,ip:string,now=Date.now()){
    this.atomic(()=>{
      this.db.prepare('DELETE FROM traffic WHERE at<=?').run(now-60000)
      for(const [key,max] of [[digest(['client',client]),5],[digest(['ip',ip]),30]] as const){
        const row=this.db.prepare('SELECT count(*) n,min(at) first FROM traffic WHERE client=?').get(key)!
        if(Number(row.n)>=max){
          counters.limited++
          throw new Failure(429,Math.max(1,Math.ceil((Number(row.first)+60000-now)/1000)))
        }
        this.db.prepare('INSERT INTO traffic VALUES(?,?)').run(key,now)
      }
    })
  }
  committed(now=Date.now()){
    return Number(this.db.prepare('SELECT coalesce(sum(amount),0) total FROM spend WHERE starts=?').get(midnight(now))!.total)/scale
  }
  reserve(rub:number,now=Date.now()){
    const amount=Math.ceil(rub*scale)
    if(!Number.isSafeInteger(amount)||amount<=0)throw new Failure(503)
    const id=randomUUID(),start=midnight(now)
    this.atomic(()=>{
      this.db.prepare('DELETE FROM spend WHERE starts<?').run(start-day)
      const current=this.db.prepare('SELECT coalesce(sum(amount),0) total FROM spend WHERE starts=?').get(start)!
      if(Number(current.total)+amount>Math.floor(this.budget*scale)){
        counters.budget++
        throw new Failure(402,Math.ceil((start+day-now)/1000))
      }
      this.db.prepare('INSERT INTO spend VALUES(?,?,?)').run(id,start,amount)
    })
    // Unknown charges (including timeouts) keep the reservation until midnight.
    return (actual:number|null)=>{
      if(actual!==null)this.db.prepare('UPDATE spend SET amount=? WHERE id=?').run(Math.ceil(actual*scale),id)
    }
  }
}

// Conservative tariff ceilings in RUB per million tokens. Charge actual usage when known.
export function ceiling(body:string){
  const {max_tokens}=JSON.parse(body)
  const input=Number(process.env.INPUT_CEILING_RUB??25)
  const output=Number(process.env.OUTPUT_CEILING_RUB??100)
  if(!(input>0&&output>0&&max_tokens>0))throw new Failure(503)
  return ((Buffer.byteLength(body)+512)*input+max_tokens*output)/1e6
}
function retryDelay(response?:Response){
  const value=response?.headers.get('retry-after')
  if(!value)return 150+Math.floor(Math.random()*100)
  return /^\d+$/.test(value)?Number(value)*1000:Math.max(0,Date.parse(value)-Date.now())
}

export function gateway(ledger:Ledger,queue=new Queue(),timeout=12000,chargeAttempt=()=>true){
  return async(send:typeof fetch,url:string,options:RequestInit)=>{
    const outer=options.signal
    for(let attempt=1;;attempt++){
      let result:Response|undefined
      try{
        result=await queue.run(async()=>{
          const settle=ledger.reserve(ceiling(String(options.body)))
          try{if(!chargeAttempt())throw new Failure(429)}
          catch(e){settle(0);throw e}
          const timer=AbortSignal.timeout(timeout)
          const signal=outer?AbortSignal.any([outer,timer]):timer
          const response=await modelCall(send,url,{...options,signal},attempt)
          const payload=await response.clone().json().catch(()=>null)
          settle(usageFields(payload?.usage).rub)
          if(signal.aborted)throw new DOMException('Timeout','TimeoutError')
          return response
        },outer)
        if(![429,500,502,503,504].includes(result.status)||attempt===2)return result
      }catch(error){
        if(error instanceof Failure)throw error
        const timed=error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)
        if(outer?.aborted||attempt===2||(!timed&&!(error instanceof TypeError)))
          throw new Failure(timed||outer?.aborted?504:502)
      }
      const delay=retryDelay(result)
      if(!(delay<=2000)){
        if(result)return result
        throw new Failure(503,5)
      }
      try{await sleep(delay,undefined,{signal:outer??undefined})}catch{throw new Failure(504)}
    }
  }
}
