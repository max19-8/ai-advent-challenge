import Jimp from 'jimp-compact'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {covers} from '@travel/shared'
import {encoder,lensDir,modelHash} from './clip.ts'

const folder=lensDir()
if(createHash('sha256').update(readFileSync(resolve(folder,'clip.onnx'))).digest('hex')!==modelHash)
  throw Error('Unexpected CLIP file')
const image=await Jimp.read('../../packages/shared/assets/destinations.png')
const encode=await encoder()
const vectors:Record<string,number[]>={}
const {width,height}=image.bitmap
const w=width/3,h=height/4
for(const [n,id] of covers.entries()){
  const tile=image.clone().crop(Math.floor(w*(n%3))+9,Math.floor(h*Math.floor(n/3))+9,Math.floor(w)-18,Math.floor(h)-17)
  vectors[id]=await encode(tile)
}
writeFileSync(resolve(folder,'index.json'),JSON.stringify({model:modelHash,vectors}))
console.log('CLIP ·',covers.length,'× 512')
