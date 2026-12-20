import {z} from 'zod'

// No original file, path, EXIF or GPS. Two big-endian dimensions followed by RGB8.
export const lensSide=384
export const lensMaxBytes=4+3*lensSide*lensSide
export function packPhoto(width:number,height:number,rgba:ArrayLike<number>){
  if(![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=lensSide)||rgba.length!==width*height*4)
    throw Error('Некорректный размер снимка.')
  const data=new Uint8Array(4+width*height*3)
  const view=new DataView(data.buffer)
  view.setUint16(0,width)
  view.setUint16(2,height)
  for(let src=0,dst=4;src<rgba.length;src+=4){
    data[dst++]=rgba[src];data[dst++]=rgba[src+1];data[dst++]=rgba[src+2]
  }
  return data
}
export const LensResult=z.object({
  matches:z.array(z.object({id:z.string(),score:z.number().min(-1).max(1)})).max(3)
})
export const PlaceResult=z.object({
  place:z.string().trim().min(1).max(130).nullable(),
  evidence:z.string().trim().min(1).max(420)
})
export type LensResult=z.infer<typeof LensResult>
export type PlaceResult=z.infer<typeof PlaceResult>
export function mapLink(place:string){
  return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(place)
}
