import {expect,test} from 'vitest'
import {shortlist} from './model-selection.ts'
test('ranks catalog alternatives by representative token mix and excludes more expensive routes',()=>{
  const model=(id:string,prompt:number,completion:number)=>({id,pricing:{prompt,completion}})
  expect(shortlist([model('base',1,2),model('qwen/qwen3-4b',.5,1),model('qwen/qwen3-8b',.1,5),
    {id:'qwen/qwen-2.5-7b-instruct'},model('other',.1,.1)],'base')).toEqual([
    {id:'qwen/qwen3-4b',ratio:.5},{id:'qwen/qwen-2.5-7b-instruct',ratio:undefined}])
})

import {alternatives,qualityWarning} from './model-selection.ts'
test('does not pay again for previously tested alternatives or treat unverified wishes as facts',()=>{
  const data=['qwen/qwen3-30b-a3b-instruct-2507','qwen/qwen3.5-flash-02-23','openai/gpt-oss-20b','openai/gpt-4.1-nano','qwen/qwen3-14b'].map(id=>({id}))
  expect(alternatives(data,'base').map(m=>m.id)).toEqual(['qwen/qwen3-14b'])
  expect(qualityWarning('Тихий пляж','suitable','Тихий пляж')).toBeTruthy()
  expect(qualityWarning('Пляж без кораллов','suitable','Пляжи и тепло')).toBeTruthy()
  expect(qualityWarning('Пляж без кораллов','conditional','Уточните наличие рифов у отеля')).toBeFalsy()
})
