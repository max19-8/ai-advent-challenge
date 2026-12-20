import {AsyncLocalStorage} from 'node:async_hooks'
import {randomUUID} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import type {Call,Origin} from '@travel/shared'

export const day=86400000
export function midnight(now:number){
  // Europe/Ulyanovsk, UTC+4 without seasonal transitions.
  const offset=4*3600000
  return Math.floor((now+offset)/day)*day-offset
}

export class MetricsStore {
  private db:DatabaseSync
  private nextCleanup=0
  constructor(path:string){
    this.db=new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS calls_at ON calls(at)`)
    this.prune()
  }
  private prune(){
    const now=Date.now()
    if(now<this.nextCleanup) return
    this.db.prepare('DELETE FROM calls WHERE at < ?').run(now-30*day)
    this.nextCleanup=now+3600000
  }
  record(call:Call){
    this.prune()
    this.db.prepare('INSERT OR REPLACE INTO calls VALUES (?,?,?)').run(call.id,call.at,JSON.stringify(call))
  }
  range(from:number,to:number):Call[]{
    this.prune()
    const records=this.db.prepare('SELECT data FROM calls WHERE at>=? AND at<? ORDER BY at').all(from,to)
    return records.map(row=>JSON.parse(row.data as string))
  }
  close(){this.db.close()}
}

let store:MetricsStore|undefined
export function monitoring(){
  if(!store){
    const dir=process.env.MONITOR_DB_DIR||process.env.DATA_DIR||'.data'
    mkdirSync(dir,{recursive:true})
    store=new MetricsStore(join(dir,'monitor.sqlite'))
  }
  return store
}

type Turn={origin:Origin,turnId:string,store:MetricsStore,call?:Call}
const scope=new AsyncLocalStorage<Turn>()
export let droppedWrites=0
function flush(turn:Turn){
  if(!turn.call)return
  try{ turn.store.record(turn.call) }
  catch{ droppedWrites++; console.error('Cannot persist model metrics') }
}
export async function track<T>(origin:Origin,work:()=>Promise<T>,db=monitoring()):Promise<T>{
  const turn:Turn={origin,turnId:randomUUID(),store:db}
  return scope.run(turn,async()=>{
    try{return await work()}
    catch(error){
      // A local quota rejection before the next step is not a failed Polza call.
      if(turn.call && !turn.call.error && ![402,429,503,504].includes((error as {status?:number})?.status??0)){
        turn.call.error='schema'
      }
      throw error
    }finally{flush(turn)}
  })
}

export function usedTool(name:string){
  const call=scope.getStore()?.call
  if(call && /^[A-Za-z]{1,40}$/.test(name))call.tools.push(name)
}
export type SchemaIssue='json'|'fields'|'verdict'|'summary'|'advantages'|'limitations'|'unknowns'|'response'|'no_tool'|'duplicate_id'|'unknown_tool'|'arguments'|'periods'|'empty_answer'|'unexpected_tool'|'truncated'
export function failCall(error:'tool'|'schema'|`schema:${SchemaIssue}`){
  const call=scope.getStore()?.call
  if(call) call.error??=error
}

function number(value:unknown){
  if(typeof value==='string' && /^\d+(\.\d+)?$/.test(value))value=Number(value)
  return typeof value==='number' && Number.isFinite(value) && value>=0 ? value:null
}
function tokens(value:unknown){
  const n=number(value)
  return Number.isSafeInteger(n)?n:null
}

export function usageFields(raw:unknown){
  const u=(raw??{}) as Record<string,unknown>
  const currency=String(u.currency??'RUB').toUpperCase()
  const rub=number(u.cost_rub)??(currency==='RUB'?number(u.cost):null)
  return {input:tokens(u.prompt_tokens??u.input_tokens),output:tokens(u.completion_tokens??u.output_tokens),rub}
}

// Record only an allowlist of numeric fields. Never persist prompts, headers or raw payloads.
export async function modelCall(send:typeof fetch,url:string,options:RequestInit,attempt=1){
  const turn=scope.getStore()
  if(!turn)return send(url,options)
  const last=turn.call
  if(last)flush(turn)
  const step=(last?.step??0)+(attempt===1?1:0)
  const {model}=JSON.parse(String(options.body))
  const call:Call={id:randomUUID(),turnId:turn.turnId,origin:turn.origin,model,step,attempt,
    at:Date.now(),ms:0,status:null,error:null,tools:[],estimated:false,...usageFields(null)}
  turn.call=call
  const started=performance.now()
  try{
    const response=await send(url,options)
    call.status=response.status
    if(!response.ok)call.error='HTTP '+response.status
    try{
      const data=await response.clone().json() as {usage?:unknown}
      Object.assign(call,usageFields(data?.usage))
    }catch{call.error??=options.signal?.aborted?'timeout':'schema'}
    return response
  }catch(error){
    call.error=options.signal?.aborted || (error as Error)?.name==='TimeoutError'?'timeout':'network'
    throw error
  }finally{
    call.ms=Math.round(performance.now()-started)
  }
}
