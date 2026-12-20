// Only text models suitable for short Russian answers. Never send data to a URL from the catalog.
const candidates=[
  'qwen/qwen-2.5-7b-instruct','qwen/qwen3-8b','qwen/qwen3-4b',
  'qwen/qwen3-30b-a3b-instruct-2507','qwen/qwen3.5-flash-02-23',
  'openai/gpt-oss-20b','google/gemini-2.5-flash-lite','openai/gpt-4.1-nano',
  'google/gemini-2.0-flash-lite-001','google/gemma-3-12b-it','google/gemma-3-27b-it',
  'meta-llama/llama-3.1-8b-instruct','mistralai/ministral-8b-2512','qwen/qwen3-14b',
  'mistralai/mistral-small-3.1-24b-instruct','mistralai/mistral-small-3.2-24b-instruct'
]
type Model={id:string,pricing?:{prompt?:string|number,completion?:string|number}}
function rate(model?:Model){
  const input=Number(model?.pricing?.prompt),output=Number(model?.pricing?.completion)
  // Same units for both models. We only use these values to rank, never to report RUB.
  const estimate=input*338+output*192
  return input>0&&output>0&&Number.isFinite(estimate)?estimate:undefined
}
export function shortlist(models:Model[],baseline:string){
  const index=new Map(models.map(m=>[m.id,m]))
  const base=rate(index.get(baseline))
  return candidates.filter(id=>id!==baseline&&index.has(id)).map(id=>{
    const price=rate(index.get(id))
    return {id,ratio:price&&base?price/base:undefined}
  }).filter(m=>m.ratio===undefined||m.ratio<1)
    .sort((a,b)=>(a.ratio??Infinity)-(b.ratio??Infinity)).slice(0,3)
}

export function alternatives(models:Model[],baseline:string){
  const tried=new Set(['qwen/qwen3-30b-a3b-instruct-2507','qwen/qwen3.5-flash-02-23','openai/gpt-oss-20b',
    'openai/gpt-4.1-nano','google/gemma-3-12b-it','google/gemma-3-27b-it'])
  return shortlist(models.filter(m=>!tried.has(m.id)),baseline)
}

// Two regression checks for the Hurghada fixture only. Human review still matters.
export function qualityWarning(preference:string,verdict:string,text:string){
  if(preference==='Тихий пляж'&&(verdict==='suitable'||!/тишин|тих|шум/iu.test(text)))
    return 'Карточка не подтверждает тишину.'
  if(preference==='Пляж без кораллов'&&(verdict==='suitable'||!/коралл|риф/iu.test(text)))
    return 'Нужно учесть риск коралловых рифов.'
}
