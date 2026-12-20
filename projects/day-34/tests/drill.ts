import assert from 'node:assert/strict'
import {monitoringApi} from '../apps/api/src/observer-report.ts'
import {ask} from '../apps/api/src/observer-agent.ts'
import {failCall,usedTool} from '../apps/api/src/metrics.ts'
import {setTimeout as sleep} from 'node:timers/promises'

async function verify(){
  const base='http://127.0.0.1:8080'
  const api=monitoringApi(base,process.env.OBSERVER_TOKEN!,'')
  assert.equal((await fetch(base+'/api/v1/monitor')).status,401)
  assert.equal((await fetch(base+'/metrics')).status,404)
  const page=await fetch(base+'/monitor')
  assert.ok(page.ok && (await page.text()).includes('id="root"'))
  for(let n=0;n<3;n++){
    const res=await fetch(base+'/api/v1/assessments',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({destinationId:'hurghada',month:11,preferences:'Песчаный пляж'})})
    assert.equal(res.status,502)
  }
  for(let i=0;i<30;i++){
    if((await api.read('5m',Date.now())).prometheusUp)break
    await sleep(1000)
  }
  const snapshot=await api.read('5m',Date.now())
  assert.equal(snapshot.prometheusUp,true)
  assert.equal(snapshot.errors['HTTP 503'],6)
  assert.equal(snapshot.retries,3)
  // Simulate a tool selection and failed synthesis. The observer must still give exact facts.
  const call:typeof fetch=async(_,opts)=>{
    const last=JSON.parse(String(opts?.body)).messages.at(-1)
    if(last.role==='tool'){
      assert.match(last.content,/HTTP 503/)
      return new Response(null,{status:503})
    }
    const action={id:'1',type:'function',function:{name:'getErrors',arguments:'{"period":"5m"}'}}
    return Response.json({choices:[{message:{tool_calls:[action]}}]})
  }
  const reply=await ask('Что сейчас происходит?',Date.now(),{api,key:'stub',model:'test',call,usedTool,failCall,reserve:()=>true})
  assert.match(reply,/6 из 6.*100.*HTTP 503/)
  console.log(reply)
}
verify().catch(error=>{console.error(error);process.exitCode=1})
