import {lazy, Suspense, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider, useMutation, useQuery} from '@tanstack/react-query'
import {coverFrame,client,kinds,prices,months,matches,sections,verdicts,type Destination,type Filters} from '@travel/shared'
import {Button} from './components/ui/button'
import atlas from '../../../packages/shared/assets/destinations.png'
import {useAssistant} from '../../useAssistant'
import {Chat} from './Assistant'
import './style.css'
import {useLens} from '../../useLens'
import {LensEntry,LensView} from './Lens'

const api=client('',{read:()=>localStorage.getItem('travel-client'),save:id=>localStorage.setItem('travel-client',id)})
const cache=new QueryClient()
function Picture({d}:{d:Destination}) {
  const frame=coverFrame(d.id,1.55)
  return <div className="picture">{frame && <div className="zoom">
    <img src={atlas} style={frame} alt="" />
  </div>}</div>
}
function Select({label,options,value,change,all}:{label:string,options:readonly string[],value?:string,change:(s:string)=>void,all?:string}){
  return <label>{label}<select value={value||''} onChange={e=>change(e.target.value)}>
    {all && <option value="">{all}</option>}{options.map(s=><option key={s}>{s}</option>)}
  </select></label>
}
function Details({d,initial,close,fromChat,fromLens}:{fromLens:boolean,fromChat:boolean,d:Destination,initial?:number,close:()=>void}){
  const [month,setMonth]=useState(initial||new Date().getMonth()+1)
  const [text,setText]=useState('')
  const ai=useMutation({mutationFn:api.assess,retry:false})
  const a=ai.data
  return <>
    <button className="back" onClick={close}>{fromLens?"← К результатам":fromChat?"← К помощнику":"← Все направления"}</button>
    <div className="details"><section><Picture d={d}/>
      <small>{d.country} · {d.kinds.join(' / ')}</small><h1>{d.name}</h1>
      <p>{d.description}</p><h3>Когда ехать</h3><p>{d.season}</p>
      <p>Уровень цен · {d.price.toLowerCase()}</p>
      <a href={d.source} target="_blank" rel="noreferrer">Путеводитель ↗</a> · <span className="note">Иллюстрация создана ИИ</span>
    </section>
    <section className="panel"><small>✦ Оценка с ИИ</small><h2>Подойдёт ли мне?</h2>
    <form onSubmit={e=>{e.preventDefault(); if(!ai.isPending && text.trim()) ai.mutate({destinationId:d.id,month,preferences:text})}}>
      <fieldset disabled={ai.isPending}>
        <Select label="Месяц поездки" options={months} value={months[month-1]} change={s=>{ai.reset();setMonth(months.indexOf(s)+1)}}/>
        <label>Ваши пожелания<textarea rows={4} maxLength={1000} placeholder="Едем с ребёнком. Хотим тихий пляж и тёплое море." value={text} onChange={e=>{ai.reset();setText(e.target.value)}}/></label>
      </fieldset>
      <p className="note">Пожелания получит модель через Polza. Не указывайте личные данные.</p>
      <Button disabled={ai.isPending||!text.trim()}>{ai.isPending?'Оцениваем…':'Оценить направление ↗'}</Button>
    </form>
    <div aria-live="polite">
      {ai.error && <p role="alert">{ai.error.message}</p>}
      {a && <article><h3>{verdicts[a.verdict]}</h3><p>{a.summary}</p>{sections(a).map(([title,items])=>items.length>0 && <div key={title}><h3>{title}</h3>{items.map((s,i)=><p key={i}>· {s}</p>)}</div>)}</article>}
    </div></section></div></>
}
function App(){
  const q=useQuery({queryKey:['catalog'],queryFn:api.catalog,staleTime:Infinity,retry:1})
  const [f,set]=useState<Filters>({})
  const [active,open]=useState<Destination>()
  const [chatting,setChatting]=useState(false)
  const [lensOpen,setLensOpen]=useState(false)
  const lens=useLens(api)
  const chat=useAssistant(api,q.data)
  const results=q.data?.filter(d=>matches(d,f))
  const show=(d?:Destination)=>{open(d);window.scrollTo(0,0)}
  const navigate=(assistant:boolean)=>{show();setChatting(assistant);setLensOpen(false);lens.reset()}
  return <main><header><button onClick={()=>navigate(false)}><span>✳</span> Travel Explorer</button>
    {chatting&&!active?<button className="chat-link" onClick={()=>navigate(false)}>← Каталог</button>:
      <button className="chat-link" aria-label="AI-помощник" onClick={()=>navigate(true)}>✦ AI-помощник</button>}
    </header>
    {active?<Details d={active} initial={lensOpen?undefined:f.month} close={()=>show()} fromChat={chatting} fromLens={lensOpen}/>:lensOpen?
      <LensView lens={lens} back={()=>navigate(false)} items={q.data??[]} open={show}/>:chatting?<Chat chat={chat} open={show}/>:<>
      <h1>Куда <em>поехать?</em></h1>
      <div className="catalog-intro"><p>Выберите направление и узнайте, подходит ли оно для вашей поездки.</p>
        {q.data&&<LensEntry onClick={()=>{setLensOpen(true);show()}}/>}</div>
      <div className="filters">
        <Select label="Когда" options={months} all="Любой месяц" value={months[(f.month||0)-1]} change={s=>set({...f,month:months.indexOf(s)+1||undefined})}/>
        <Select label="Тип отдыха" options={kinds} all="Все варианты" value={f.kind} change={s=>set({...f,kind:(s||undefined) as Filters['kind']})}/>
        <Select label="Уровень цен" options={prices} all="Любой" value={f.price} change={s=>set({...f,price:(s||undefined) as Filters['price']})}/>
        <button onClick={()=>set({})}>Сбросить</button>
      </div>
      {q.isPending && <p>Загружаем каталог…</p>}
      {q.isError && <p role="alert">Не удалось открыть каталог. <button onClick={()=>q.refetch()}>Повторить</button></p>}
      {results && <small>Направлений · {results.length}</small>}
      {results?.length===0 && <p>Совпадений нет. Попробуйте изменить фильтры.</p>}
      <div className="cards">{results?.map(d=><button key={d.id} onClick={()=>show(d)}>
        <Picture d={d}/><div className="caption"><small>{d.country}</small><h2>{d.name} <span>↗</span></h2><p>{d.kinds.join(' · ')}</p></div>
      </button>)}</div></>}
    </main>
}
const monitor=location.pathname==='/monitor'||location.pathname==='/monitor/'
const Monitor=lazy(()=>import('./Monitor'))
if(monitor) document.title='Travel Explorer · Мониторинг ИИ'
createRoot(document.getElementById('root')!).render(monitor
  ? <Suspense fallback={<main>Загрузка панели…</main>}><Monitor/></Suspense>
  : <QueryClientProvider client={cache}><App/></QueryClientProvider>)
