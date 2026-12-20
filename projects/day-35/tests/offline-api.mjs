// Exercise the built Nest app over Node's HTTP parser without binding a TCP port.
import {Server} from 'node:http'
import {Duplex} from 'node:stream'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {provider} from './provider.mjs'
const dir=mkdtempSync(join(tmpdir(),'offline-api-'))
process.on('exit',()=>rmSync(dir,{force:true,recursive:true}))
Object.assign(process.env,{NODE_ENV:'production',LENS_DIR:resolve('.data/lens'),DATA_DIR:dir,METRICS_PORT:'0',POLZA_API_KEY:'stub',MONITOR_TOKEN:'test-monitor-token-1234567890123456789',DAILY_BUDGET_RUB:'50'})
let calls=0,offline=false
globalThis.fetch=async(...args)=>{
  calls++
  if(JSON.parse(args[1].body).messages[1]?.content?.[0]?.type==='image_url'){
    const content=JSON.parse(args[1].body).messages[1].content
    assert.ok(content[0].image_url.url.startsWith('data:image/jpeg;base64,/9j/'))
    return Response.json({choices:[{message:{content:JSON.stringify({place:'Лиссабон',evidence:'Тест Vision'})}}],usage:{cost_rub:0.01}})
  }
  if(offline)return new Response(null,{status:503,headers:{'Retry-After':'0'}})
  return provider(...args)
}
let ready
const started=new Promise(r=>{ready=r})
Server.prototype.listen=function(...args){
  this.address=()=>({address:'127.0.0.1',port:3100,family:'IPv4'})
  ready(this)
  args.at(-1)()
  return this
}
await import('../apps/api/dist/main.js')
const server=await started
async function send(path,client='',data){
  const output=[]
  const socket=new Duplex({read(){},write(chunk,_,cb){output.push(chunk);cb()}})
  socket.remoteAddress='127.0.0.1'
  socket.setTimeout=socket.setNoDelay=socket.setKeepAlive=()=>socket
  const finish=once(socket,'finish')
  server.emit('connection',socket)
  const binary=Buffer.isBuffer(data)
  const body=binary?data:data?JSON.stringify(data):''
  socket.push([`${data?'POST':'GET'} /api/v1/${path} HTTP/1.1`,'Host: localhost','Connection: close',
    'X-Travel-Client: '+client,'Authorization: Bearer '+process.env.MONITOR_TOKEN,'Content-Type: '+(binary?'application/octet-stream':'application/json'),'Content-Length: '+Buffer.byteLength(body),'',''].join('\r\n'))
  if(body.length)socket.push(body)
  await finish
  const raw=Buffer.concat(output).toString()
  const [head,json]=raw.split('\r\n\r\n')
  return {status:Number(head.split(' ')[1]),id:head.match(/x-travel-client: (.+)/i)?.[1],head,json}
}
const a=(await send('destinations')).id
const b=(await send('destinations')).id
assert.ok(a&&b&&a!==b)
const input={destinationId:'hurghada',month:11,preferences:'Песчаный пляж'}
const evaluate=id=>send('assessments',id,input)
const group=await Promise.all(Array.from({length:5},()=>evaluate(a)))
assert.ok(group.every(r=>r.status===200&&r.json.includes('conditional')))
assert.equal(calls,1)
const blocked=await evaluate(a)
assert.equal(blocked.status,429)
assert.match(blocked.head,/retry-after:/i)
assert.equal((await evaluate(b)).status,200)
assert.equal(calls,2)
offline=true
assert.equal((await evaluate(b)).status,200)
assert.equal(calls,2)
const c=(await send('destinations')).id
assert.equal((await evaluate(c)).status,502)
assert.equal(calls,4)
assert.equal((await send('chat',c,{message:'В ноябре на пляж'})).status,502)
assert.equal(calls,6)
const monitor=await send('monitor?from='+(Date.now()-60000)+'&to='+(Date.now()+1))
assert.equal(monitor.status,200)
const report=JSON.parse(monitor.json)
assert.equal(report.retries,2)
assert.equal(report.runtime.success,7)
assert.equal(report.runtime.failed,3)
assert.equal(report.runtime.hit+report.runtime.joined,5)
assert.equal(report.runtime.limited,1)
assert.ok(report.runtime.committed>0)
console.log('Nest HTTP OK: identities, cache, 429, Retry-After, model outage, retries')

if(process.argv.includes('--lens')){
  const {default:Jimp}=await import('jimp-compact')
  const {packPhoto}=await import('../packages/shared/src/lens.ts')
  const atlas=await Jimp.read('packages/shared/assets/destinations.png')
  const pixel=atlas.crop(845,322,400,296).cover(320,240).bitmap
  const input=Buffer.from(packPhoto(pixel.width,pixel.height,pixel.data))
  const user=(await send('destinations')).id
  assert.equal((await send('lens/search',user,Buffer.from([0,1,0,1]))).status,400)
  const response=await send('lens/search',user,input)
  assert.equal(response.status,200)
  const ranked=JSON.parse(response.json).matches
  assert.equal(ranked.length,3)
  assert.equal(ranked[0].id,'male')
  assert.equal(calls,6)
  const place=await send('lens/identify',user,input)
  assert.equal(place.status,200)
  assert.equal(JSON.parse(place.json).place,'Лиссабон')
  assert.equal(calls,7)
  const snapshot=await send('monitor?from='+(Date.now()-60000)+'&to='+(Date.now()+1))
  assert.equal(JSON.parse(snapshot.json).byOrigin.lens.calls,1)
  assert(!snapshot.json.includes('base64'))
  console.log('Lens HTTP OK: real CLIP, malformed photo, mock Vision outside catalog, metrics')
}
