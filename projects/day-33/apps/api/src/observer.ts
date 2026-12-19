import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {modelCall,track,failCall,usedTool,monitoring} from './metrics.ts'
import {telegram} from './observer-telegram.ts'
import {monitoringApi} from './observer-report.ts'
import {observer,observerState} from './observer-runtime.ts'
import {ask} from './observer-agent.ts'

const env=process.env
const dir=env.DATA_DIR||'.data'
mkdirSync(dir,{recursive:true})
function heartbeat(){writeFileSync(join(dir,'observer.heartbeat'),String(Date.now()))}
heartbeat()
setInterval(heartbeat,20000)

async function repeat(work:()=>Promise<void>,delay:number,job:string){
  while(true){
    try{await work();if(delay) await sleep(delay)}
    catch{
      console.error('Observer '+job+' failed')
      await sleep(delay||5000)
    }
  }
}

if(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_OWNER_ID && env.OBSERVER_TOKEN){
  monitoring()
  const state=observerState(dir)
  const api=monitoringApi(env.API_URL||'http://app:3100',env.OBSERVER_TOKEN,env.PROMETHEUS_URL||'http://prometheus:9090')
  const bot=telegram(env.TELEGRAM_BOT_TOKEN,env.TELEGRAM_OWNER_ID)
  const worker=observer({
    api,bot,state,
    question:(question,now)=>track('observer',()=>ask(question,now,{
      api,model:env.POLZA_MODEL||'deepseek/deepseek-v4-flash',key:env.POLZA_API_KEY||'',
      reserve:()=>state.reserve(Date.now()),usedTool,failCall,
      call:(url,options)=>modelCall(fetch,String(url),options||{})
    }))
  })
  void repeat(worker.poll,0,'poll')
  void repeat(()=>worker.tick(Date.now()),30000,'schedule')
}else console.log('Telegram observer disabled: missing credentials')
