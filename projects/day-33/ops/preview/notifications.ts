// Explicit preview drill. No polling, model calls or writes to the real observer state.
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {observer,observerState} from '../../apps/api/src/observer-runtime.ts'
import {monitoringApi} from '../../apps/api/src/observer-report.ts'
import {telegram} from '../../apps/api/src/observer-telegram.ts'
import {midnight} from '../../apps/api/src/metrics.ts'

async function run(){
  const env=process.env
  const api=monitoringApi('http://app:3100',env.OBSERVER_TOKEN!,'http://prometheus:9090')
  const bot=telegram(env.TELEGRAM_BOT_TOKEN!,env.TELEGRAM_OWNER_ID!)
  const now=Date.now()
  const start=midnight(now)
  const db=new DatabaseSync('/srv/data/monitor.sqlite',{readOnly:true})
  const rows=db.prepare("SELECT at, json_extract(data,'$.step') step, json_extract(data,'$.status') http, json_extract(data,'$.error') error, json_extract(data,'$.tools') tools FROM calls WHERE at>=? AND json_extract(data,'$.origin')='observer' ORDER BY at DESC LIMIT 10").all(start)
  db.close()
  for(const row of rows.reverse()){
    console.log(new Date(Number(row.at)+14400000).toISOString().slice(11,19),
      'шаг',row.step,'HTTP',row.http,row.error??'OK',row.tools)
  }
  const recent=await api.read('5m',now)
  const dir=mkdtempSync(join(tmpdir(),'observer-test-'))
  try{
    const state=observerState(dir)
    const sent:string[]=[]
    const worker=observer({
      state,question:async()=>{throw Error('Unexpected question')},
      bot:{...bot,notify:async text=>{
        await bot.notify('[Тест · отдельный стенд]\n'+text)
        sent.push(text)
      }},
      api:{...api,read:async(period,time)=>{
        if(period!=='5m')return api.read(period,time)
        // Only the budget comparison uses this fixture. Never trigger a duplicate spike.
        return {...recent,failures:0,todayRub:0.02,budgetRub:0.01,todayUnknownCosts:0}
      }}
    })
    const nine=start+9*3600000
    await worker.tick(nine-1)
    assert.equal(sent.length,1)
    assert.ok(sent[0].startsWith('Достигнут дневной бюджет'))
    await worker.tick(nine)
    await worker.tick(nine+30000)
    assert.equal(sent.length,2)
    assert.ok(sent[1].startsWith('Отчёт за вчера'))
    console.log('Telegram OK: тест бюджета и запуск отчёта в смоделированные 09:00, без дублей')
  }finally{rmSync(dir,{recursive:true,force:true})}
}
run().catch(()=>{console.error('Проверка уведомлений не завершена. Проверьте доступ к API и Telegram.');process.exitCode=1})
