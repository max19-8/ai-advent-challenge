import {expect,test} from 'vitest'
import {mapLink,packPhoto} from '../packages/shared/src/lens.ts'
import {photo,rank} from '../apps/api/src/clip.ts'
import {identifyPlace} from '../apps/api/src/vision.ts'
import {modelCall} from '../apps/api/src/metrics.ts'

const frame=()=>photo(Buffer.from(packPhoto(1,1,[120,125,37,10])))
test('RGB frame has only dimensions and color',()=>{
  expect([...frame().bitmap.data]).toEqual([120,125,37,255])
  expect(()=>packPhoto(385,1,new Uint8Array(385*4))).toThrow()
  expect(()=>packPhoto(1,1,[])).toThrow()
  for(const input of [null,Buffer.alloc(4),Buffer.from([0,1,0,1,0,0,0,0])])
    expect(()=>photo(input)).toThrow()
})
test('top three come from similarity, independent of input order',()=>{
  const rows=[-1,0.2,1,0.9].map((x,i)=>({id:String(i),vector:[x,Math.sqrt(1-x*x)]}))
  expect(rank([1,0],rows).map(x=>x.id)).toEqual(['2','3','1'])
  expect(rank([-1,0],rows)[0].id).toBe('0')
})
test('no landmark is a valid response',async()=>{
  const unknown={place:null,evidence:'Только волны и небо.'}
  const result=await identifyPlace(frame(),modelCall,'test',async()=>Response.json({
    choices:[{message:{content:JSON.stringify(unknown)}}]
  }))
  expect(result).toEqual(unknown)
  expect(new URL(mapLink('A & B#1')).searchParams.get('query')).toBe('A & B#1')
})
test('Vision fails closed without credentials or a valid result',async()=>{
  await expect(identifyPlace(frame(),modelCall,undefined)).rejects.toMatchObject({status:503})
  for(const res of [new Response(null,{status:503}),Response.json({choices:[{message:{content:'{}'}}]})])
    await expect(identifyPlace(frame(),modelCall,'test',async()=>res)).rejects.toMatchObject({status:502})
})
