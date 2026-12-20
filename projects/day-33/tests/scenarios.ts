import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assess,catalog,quota} from '../apps/api/src/core.ts'
import {coverFrame,matches,RequestSchema,AssessmentSchema,client} from '../packages/shared/src/index.ts'

const input={destinationId:'hurghada',month:11,preferences:'Едем с ребёнком, нужен песчаный пляж'}
const answer={verdict:'conditional',summary:'Уточните заход в воду.',advantages:[],limitations:[],unknowns:['Пляж отеля']}
const reply=(content:string)=>Response.json({choices:[{message:{content}}]})
export const scenarios:Record<string,()=>unknown>={
  '12 уникальных карточек, валидные месяцы и ссылки'(){
    assert.equal(catalog.length,12)
    assert.equal(new Set(catalog.map(d=>d.id)).size,12)
    for(const d of catalog){
      assert.equal(new Set(d.months).size,d.months.length)
      assert.ok(d.source.startsWith('https://'))
    }
  },
  'для каждого курорта есть отдельная обложка в обеих сборках'(){
    for(const ratio of [1.55,1.65]){
      const frames=catalog.map(d=>coverFrame(d.id,ratio))
      assert.ok(frames.every(Boolean))
      assert.equal(new Set(frames.map(f=>JSON.stringify(f))).size,12)
    }
  },
  'месяц, тип и бюджет применяются одновременно'(){
    const d=catalog.find(d=>d.id===input.destinationId)!
    assert.ok(matches(d,{month:11,kind:'Пляж',price:'Ниже среднего'}))
    assert.ok(!matches(d,{month:11,kind:'Город'}))
    assert.ok(!matches(d,{month:11,price:'Высокий'}))
    assert.ok(!matches(d,{month:1}))
    assert.ok(catalog.every(d=>matches(d,{})))
  },
  'отклоняем пустой текст, лишние поля и неверный месяц'(){
    for(const patch of [{preferences:'  '},{preferences:'я'.repeat(1001)},{month:0},{month:13},{key:'x'}])
      assert.equal(RequestSchema.safeParse({...input,...patch}).success,false)
    assert.equal(AssessmentSchema.safeParse({...answer,verdict:'ok'}).success,false)
  },
  async 'плохой ввод не расходует лимит'(){
    const fail=()=>assert.fail()
    await assert.rejects(assess({},fail,'k'),{status:400})
    await assert.rejects(assess({...input,destinationId:'missing'},fail,'k'),{status:404})
    await assert.rejects(assess(input,fail,undefined),{status:503})
  },
  async 'один вызов модели только для выбранной карточки'(){
    let calls=0
    const result=await assess(input,()=>{},'test',async(_,opts)=>{
      calls++
      const body=JSON.parse(String(opts?.body))
      assert.equal(body.tools,undefined)
      const content=JSON.parse(body.messages[1].content)
      assert.equal(content.destination.name,'Хургада')
      assert.equal(content.preferences,input.preferences)
      assert.equal(content.month,11)
      return reply(JSON.stringify(answer))
    })
    assert.equal(calls,1)
    assert.deepEqual(result,answer)
  },
  async 'сбой модели и битый JSON не превращаются в рекомендации'(){
    for(const res of [reply('oops'),reply('{}'),new Response(null,{status:500})])
      await assert.rejects(assess(input,()=>{},'key',async()=>res),{status:502})
    await assert.rejects(assess(input,()=>{},'key',async()=>new Response(null,{status:429})),{status:429})
  },
  'лимит на IP, восстановление счётчика и смена дня'(){
    const path=mkdtempSync(join(tmpdir(),'travel-test-'))
    try{
      const hit=quota(path)
      for(let i=0;i<5;i++) hit('a',0)
      assert.throws(()=>hit('a',1),{status:429})
      hit('a',60001)
      for(let i=0;i<94;i++) hit(String(i),60001)
      const restart=quota(path)
      assert.throws(()=>restart('b',60002),{status:429})
      restart('b',86400000)
    }finally{rmSync(path,{recursive:true,force:true})}
  },
  'повреждённый счётчик блокирует расход до восстановления'(){
    const dir=mkdtempSync(join(tmpdir(),'travel-corrupt-'))
    const path=join(dir,'usage.json')
    try {
      for(const bad of ['{', 'null', '{"day":"1970-01-01","count":-1}']){
        writeFileSync(path,bad)
        assert.throws(()=>quota(dir)('client',0),{status:503})
        assert.equal(readFileSync(path,'utf8'),bad)
      }
      writeFileSync(path,JSON.stringify({day:'1970-01-01',count:17}))
      writeFileSync(path+'.tmp','{')
      quota(dir)('client',0)
      assert.equal(JSON.parse(readFileSync(path,'utf8')).count,18)
    } finally {rmSync(dir,{recursive:true,force:true})}
  },
  async 'общий клиент скрывает технические ошибки JSON и схемы'(){
    const original=globalThis.fetch
    try {
      for(const invalid of ['<html>', '{}']){
        globalThis.fetch=async()=>new Response(invalid)
        await assert.rejects(client('').assess(input),/формат ответа/)
        await assert.rejects(client('').catalog(),/формат ответа/)
      }
    } finally {globalThis.fetch=original}
  },
  async 'относительный и абсолютный адреса API получают одинаковый JSON, 504 обрабатывается'(){
    const original=globalThis.fetch
    const calls:string[]=[]
    try{
      globalThis.fetch=async(url,init)=>{
        assert.ok(String(url).endsWith('/api/v1/assessments'))
        calls.push(String(init?.body))
        return Response.json(answer)
      }
      for(const base of ['','https://travel.example.org']) assert.deepEqual(await client(base).assess(input),answer)
      assert.deepEqual(calls,[JSON.stringify(input),JSON.stringify(input)])
      globalThis.fetch=async()=>new Response(null,{status:504})
      await assert.rejects(client('').assess(input),/не успела/)
    }finally{globalThis.fetch=original}
  }
}
