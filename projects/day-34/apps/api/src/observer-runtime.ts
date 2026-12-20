import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {z} from 'zod'
import {midnight} from './metrics.ts'
import {failures,formatReport,localDay,type MetricsReader} from './observer-report.ts'
import {status} from './observer-agent.ts'
import type {telegram} from './observer-telegram.ts'

const stateSchema=z.object({
  offset:z.number().int().nonnegative().default(0),
  modelDay:z.string().default(''),used:z.number().int().nonnegative().default(0),
  daily:z.string().default(''),budget:z.string().default(''),
  spike:z.boolean().default(false),down:z.boolean().default(false)
})
// Single observer process. One atomic snapshot shared by polling and scheduling.
export function observerState(dir:string){
  mkdirSync(dir,{recursive:true})
  const path=join(dir,'observer.json')
  const data=stateSchema.parse(existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{})
  function save(changes:Partial<typeof data>){
    const next={...data,...changes}
    writeFileSync(path+'.tmp',JSON.stringify(next),{mode:0o600,flush:true})
    renameSync(path+'.tmp',path)
    Object.assign(data,next)
  }
  return {data,save,reserve(now:number){
    const modelDay=localDay(now)
    const used=data.modelDay===modelDay?data.used:0
    if(used>=20) return false
    save({modelDay,used:used+1})
    return true
  }}
}

type Options={
  api:MetricsReader,bot:ReturnType<typeof telegram>,state:ReturnType<typeof observerState>,
  question:(text:string,now:number)=>Promise<string>
}
export function observer({api,bot,state,question}:Options){
  const {data,save}=state
  let missed=0
  async function tick(now:number){
    const today=localDay(now)
    let recent
    try{recent=await api.read('5m',now)}
    catch{
      if(++missed>=2 && !data.down){
        const up=await api.probe()
        await bot.notify('Нет ответа от API мониторинга две проверки подряд. '+
          (up===null?'Данные Prometheus недоступны.':up?'Prometheus видит сервис.':'Prometheus не получает ответ от сервиса.'))
        save({down:true})
      }
      return
    }
    missed=0
    if(data.down) save({down:false})
    const spike=recent.failures>=3 && recent.failures/recent.calls>=0.3
    if(spike!==data.spike){
      if(spike) await bot.notify('Всплеск ошибок за 5 минут: '+failures(recent))
      save({spike})
    }
    if(data.budget!==today && recent.budgetRub>0 && recent.todayRub>=recent.budgetRub){
      await bot.notify('Достигнут дневной бюджет. Учтено '+recent.todayRub+' ₽ из '+recent.budgetRub+
        ' ₽, включая наблюдателя. Без цены: '+recent.todayUnknownCosts+'.')
      save({budget:today})
    }
    // Catch up once if the VPS was rebooted after 09:00 Ulyanovsk time.
    if(data.daily!==today && now>=midnight(now)+9*3600000){
      const report=await api.read('yesterday',now)
      await bot.notify('Отчёт за вчера\n'+formatReport(report,'yesterday'))
      save({daily:today})
    }
  }
  async function poll(){
    for(const event of await bot.poll(data.offset)){
      if(event.next<=data.offset) continue
      if(event.text){
        const now=Date.now()
        const command=event.text.split(/[\s@]/)[0]
        let reply
        if(command==='/status') reply=await status(api,'5m',now)
        else if(command==='/report') reply=await status(api,'yesterday',now)
        else if(command==='/today') reply=await status(api,'today',now)
        else if(command.startsWith('/')) reply='Задайте вопрос о сервисе или выберите /status (5 минут), /today (сегодня), /report (вчера).'
        else if(event.text.length>1000) reply='Сократите вопрос до 1000 символов.'
        else reply=await question(event.text,now)
        await bot.notify(reply)
      }
      save({offset:event.next})
    }
  }
  return {tick,poll}
}
