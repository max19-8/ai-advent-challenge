import Jimp from 'jimp-compact'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {covers,lensSide} from '@travel/shared'
import {Failure} from './failure.ts'

export const modelHash='583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299'
export const lensDir=()=>resolve(process.env.LENS_DIR||'../../.data/lens')
export function photo(raw:unknown){
  if(!Buffer.isBuffer(raw)||raw.length<4)throw new Failure(400)
  const width=raw.readUInt16BE(0),height=raw.readUInt16BE(2)
  if(!width||!height||Math.max(width,height)>lensSide||width*height*3+4!==raw.length)throw new Failure(400)
  const data=Buffer.alloc(width*height*4,255)
  for(let i=4,j=0;i<raw.length;i+=3,j+=4){
    data[j]=raw[i];data[j+1]=raw[i+1];data[j+2]=raw[i+2]
  }
  return new Jimp({width,height,data})
}

type Session={run:(x:{pixel_values:unknown})=>Promise<{image_embeds:{data:Float32Array}}>}
type Runtime={
  InferenceSession:{create:(path:string,options:object)=>Promise<Session>}
  Tensor:new (type:string,data:Float32Array,dims:number[])=>unknown
}
const mean=[0.48145466,0.4578275,0.40821073],std=[0.26862954,0.26130258,0.27577711]
export async function encoder(){
  const dir=lensDir()
  const requireRuntime=createRequire(resolve(dir,'package.json'))
  const ort:Runtime=requireRuntime('onnxruntime-node')
  const session=await ort.InferenceSession.create(resolve(dir,'clip.onnx'),{
    executionProviders:['cpu'],intraOpNumThreads:1,interOpNumThreads:1,enableCpuMemArena:false
  })
  return async(image:Jimp)=>{
    // Crop before resizing to keep memory bounded even on very wide panoramas.
    const {width:w,height:h}=image.bitmap
    const side=Math.min(w,h)
    const {data}=image.crop(Math.floor((w-side)/2),Math.floor((h-side)/2),side,side).cover(224,224).bitmap
    const area=224*224
    const pixels=new Float32Array(3*area)
    for(let i=0;i<area;i++)for(let c=0;c<3;c++)pixels[c*area+i]=(data[4*i+c]/255-mean[c])/std[c]
    const result=await session.run({pixel_values:new ort.Tensor('float32',pixels,[1,3,224,224])})
    return normalize(Array.from(result.image_embeds.data))
  }
}
function normalize(v:number[]){
  if(!Array.isArray(v)||v.length!==512||!v.every(Number.isFinite))throw Error('Invalid embedding')
  const length=Math.hypot(...v)
  if(!length||!Number.isFinite(length))throw Error('Invalid embedding norm')
  return v.map(x=>x/length)
}
export function rank(input:number[],index:{id:string,vector:number[]}[]){
  return index.map(({id,vector})=>{
    const dot=input.reduce((s,x,i)=>s+x*vector[i],0)
    return {id,score:Math.max(-1,Math.min(1,dot))}
  }).sort((a,b)=>b.score-a.score).slice(0,3)
}
async function load(){
  const index=JSON.parse(readFileSync(resolve(lensDir(),'index.json'),'utf8'))
  if(index.model!==modelHash)throw Error('CLIP index does not match model')
  const rows=covers.map(id=>({id,vector:normalize(index.vectors[id])}))
  const encode=await encoder()
  return async(image:Jimp)=>({matches:rank(await encode(image),rows)})
}
let engine:ReturnType<typeof load>|undefined
export async function search(image:Jimp){
  engine??=load().catch(e=>{engine=undefined;throw e})
  return (await engine)(image)
}
