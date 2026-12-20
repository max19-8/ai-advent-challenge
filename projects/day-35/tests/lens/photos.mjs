// External diagnostic only. Look up lead photographs of named landmarks, never send a user picture.
import {sources} from './sources.mjs'
import {mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {homedir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../../',import.meta.url))
const output=root+'.data/lens-independent/'
const ff=homedir()+'/Projects/ai-advent-day-31/projects/day-31/artifacts/fftools/ffmpeg'
const cases=[
  ['rome','Colosseum'],['dubai','Burj_Khalifa'],['barcelona','Sagrada_Família'],
  ['tokyo','Tokyo_Tower'],['bali','Jatiluwih'],['male','Maldives'],
  ['rome','Trevi_Fountain'],['tokyo','Shibuya_Crossing']
]
const agent='TravelExplorerLens/1.0 (https://github.com/max19-8/ai-advent-challenge)'
async function get(url,limit){
  const r=await fetch(url,{headers:{'User-Agent':agent},redirect:'error',signal:AbortSignal.timeout(18000)})
  if(!r.ok)throw Error('HTTP '+r.status)
  const parts=[]
  let size=0
  for await(const b of r.body){
    size+=b.length
    if(size>limit)throw Error('слишком большой файл')
    parts.push(b)
  }
  return Buffer.concat(parts)
}
mkdirSync(output,{recursive:true})
const ready=[]
for(const [expected,page] of cases){
  const dest=output+page+'.jpg'
  const source='https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(page)
  try{
    if(!existsSync(dest)||!existsSync(dest+'.source')){
      await sleep(650)
      const meta=JSON.parse(await get(source,200000))
      let saved=false
      const errors=[]
      for(const link of sources(meta)){
        try{
          const data=await get(link,4000000)
          if(!['ffd8ff','89504e','524946'].includes(data.subarray(0,3).toString('hex')))throw Error('ответ не похож на фото')
          const jpeg=execFileSync(ff,['-v','error','-protocol_whitelist','pipe','-i','pipe:0','-frames:v','1',
            '-vf','scale=min(800\\,iw):-2','-q:v','2','-f','image2pipe','-vcodec','mjpeg','pipe:1'],{input:data,timeout:10000})
          if(jpeg.length<1000)throw Error('нет изображения')
          writeFileSync(dest,jpeg)
          writeFileSync(dest+'.source',link)
          console.log(page,'→',new URL(link).hostname,decodeURIComponent(new URL(link).pathname.split('/').pop()))
          saved=true
          break
        }catch(e){
          if(e.message==='HTTP 429')throw e
          errors.push(new URL(link).hostname+': '+(e.cause?.code??e.message.slice(0,80)))
        }
      }
      if(!saved)throw Error(errors.join('; '))
    }
    ready.push({expected,page,dest,source:readFileSync(dest+'.source','utf8')})
  }catch(e){
    console.log(page,'пропуск:',e.cause?.code??e.message.slice(0,300))
    if(e.message==='HTTP 429')break
  }
}
console.log('Загружено фото:',ready.length,'из',cases.length)
writeFileSync(output+'manifest.json',JSON.stringify(ready,null,2))
if(!ready.length)process.exitCode=1
