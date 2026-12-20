// Public deployment smoke test. Only the bundled catalog image goes to CLIP.
import assert from 'node:assert/strict'
import Jimp from 'jimp-compact'
import {packPhoto,LensResult} from '../packages/shared/src/lens.ts'
const origin='https://travel.62-113-107-210.sslip.io'
async function request(path,options={}){
  const res=await fetch(origin+path,{...options,redirect:'error',signal:AbortSignal.timeout(30000)})
  assert.equal(res.status,200,path+' HTTP '+res.status)
  return res
}
const health=await (await request('/api/v1/health')).json()
if(process.env.GITHUB_SHA)assert.equal(health.version,process.env.GITHUB_SHA)
assert.match(await (await request('/')).text(),/Travel Explorer/)
const catalog=await request('/api/v1/destinations')
const id=catalog.headers.get('x-travel-client')
assert.ok(id)
const atlas=await Jimp.read('packages/shared/assets/destinations.png')
const {width,height,data}=atlas.crop(845,322,400,296).cover(320,240).bitmap
const response=await request('/api/v1/lens/search',{
  method:'POST',headers:{'Content-Type':'application/octet-stream','X-Travel-Client':id},
  body:packPhoto(width,height,data)
})
const {matches}=LensResult.parse(await response.json())
assert.equal(matches.length,3)
assert.equal(matches[0].id,'male')
console.log('Travel Lens HTTPS OK',health.version,matches.map(x=>x.id))
