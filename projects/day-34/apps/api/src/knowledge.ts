import {months} from '@travel/shared'
import {catalog} from './core.ts'
import guides from './guides.json' with {type:'json'}

// Editorial notes. The catalogue link is further reading, not a quotation.
type Fragment = {destinationId:string,title:string,text:string,source:string}
const notes: Record<string,{family:string,sights:string,food:string}> = guides

// Short roots cover common Russian inflections in this small corpus.
const ignore = new Set('что как где мне для или какие какой каких лучше можно есть нужно куда стоит расскажи отдых поездка отдыхать хочу узнать будет'.split(' '))
function terms(text:string) {
  const words=text.toLowerCase().replaceAll('ё','е').match(/[а-яa-z]{3,}/g) ?? []
  return new Set(words.filter(w=>!ignore.has(w)).map(word=>{
    if (/^(ребен|ребят|дет[ьяисе]|семейн|семь[яе]|малыш)/.test(word)) return 'дети'
    if (/^рим(а|у|е|ом)?$/.test(word)) return 'рим'
    if (/^дуба[йеяю]/.test(word)) return 'дубай'
    if (word==='когда') return 'сезон'
    if (/^(песчан|песок|песк)/.test(word)) return 'песок'
    if (/^(галеч|гальк)/.test(word)) return 'галька'
    if (/^(кухн|блюд|еда$|поесть|попробов|готовят|питани)/.test(word)) return 'кухня'
    if (/^(достопримеч|посмотр|посетит|увидет|сходить|экскурс)/.test(word)) return 'осмотр'
    return word.slice(0,5)
  }))
}

const index=catalog.flatMap(({id,name,source,season,months:best,kinds})=>{
  const guide=notes[id]
  function section(topic:string,text:string,tags='') {
    const fragment:Fragment={destinationId:id,title:name+' · '+topic,text,source}
    return {fragment,keywords:terms(topic+' '+tags+' '+text)}
  }
  return [
    section('Сезон',season+' Рекомендуемые месяцы — '+best.map(m=>months[m-1]).join(', ')+'.','климат погода'),
    section(kinds.includes('Пляж')?'Пляж и отдых с детьми':'С детьми',guide.family),
    section('Что посмотреть',guide.sights,'достопримечательности маршрут'),
    section('Кухня',guide.food)
  ]
})

// Binary term frequency × inverse document frequency. Rare details like
// «понтоны» outweigh topics shared by all twelve destinations.
const df=new Map<string,number>()
for (const {keywords} of index) {
  for(const word of keywords) df.set(word,(df.get(word)??0)+1)
}

export function retrieve(query:string,destinationIds:string[]):Fragment[] {
  const requested=terms(query)
  // If the model supplies the place only in prose, an exact word stem
  // narrows the scope. Place names alone do not count as topical evidence.
  const ids=destinationIds.length ? destinationIds : catalog
    .filter(d=>[...terms(d.name+' '+d.country)].some(word=>requested.has(word)))
    .map(d=>d.id)
  // A named place outside the catalogue must not fall back to unrelated guides.
  if(!ids.length && /(?:^|\s)(?:[Вв]|[Вв]о|[Нн]а|[Пп]ро)\s+[А-ЯЁ][а-яё]+/u.test(query)) return []
  const ranked=index
    .filter(({fragment})=>!ids.length || ids.includes(fragment.destinationId))
    .map(({fragment,keywords})=>{
      let score=0
      for(const word of requested) {
        if(keywords.has(word)) score+=Math.log((index.length+1)/(1+df.get(word)!))
      }
      return {fragment,score}
    })
    .filter(({score})=>score>0)
    .sort((a,b)=>b.score-a.score)

  // In a comparison, give each requested destination one relevant slot first.
  const best = new Map<string,Fragment>()
  const rest:Fragment[]=[]
  for(const {fragment} of ranked) {
    if(ids.length && !best.has(fragment.destinationId)) best.set(fragment.destinationId,fragment)
    else rest.push(fragment)
  }
  return [...best.values(),...rest].slice(0,4)
}
