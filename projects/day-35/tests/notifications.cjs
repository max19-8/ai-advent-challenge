// Run the bundled drill offline, with in-memory SQLite and mock API responses.
const assert = require('node:assert/strict')
const sqlite = require('node:sqlite')
const Database = sqlite.DatabaseSync
sqlite.DatabaseSync = class extends Database {
  constructor(path,options) {
    assert.equal(path,'/srv/data/monitor.sqlite')
    assert.equal(options.readOnly,true)
    super(':memory:')
    this.exec('CREATE TABLE calls(at INTEGER,data TEXT)')
  }
}
Object.assign(process.env,{OBSERVER_TOKEN:'test',TELEGRAM_BOT_TOKEN:'test',TELEGRAM_OWNER_ID:'123'})
const sent=[]
global.fetch=async (url,options)=>{
  if(String(url)==='https://api.telegram.org/bottest/sendMessage'){
    sent.push(JSON.parse(options.body).text)
    return Response.json({ok:true,result:{}})
  }
  const u=new URL(url)
  assert.equal(u.origin,'http://app:3100')
  const totals={calls:0,failures:0,retries:0,knownRub:0,unknownCosts:0,estimatedCosts:0,input:0,output:0,unknownTokens:0,avgMs:0,p95Ms:0}
  return Response.json({...totals,from:Number(u.searchParams.get('from')),to:Number(u.searchParams.get('to')),
    budgetRub:50,todayRub:0,todayUnknownCosts:0,tools:{},errors:{},prometheusUp:true,series:[],expensive:[],slow:[],
    byOrigin:{chat:totals,assessment:totals,lens:totals,observer:totals}})
}
process.on('beforeExit',()=>{
  assert.equal(sent.length,2)
  assert.ok(sent.every(text=>text.startsWith('[Тест')))
})
