import {useEffect,useRef,useState} from 'react'
import type {Origin,Report,Totals} from '@travel/shared'
import {Button} from './components/ui/button'
import './monitor.css'

const periods=[['1 час',1],['24 часа',24],['7 дней',168],['30 дней',720]] as const
const origins:Record<Origin,string>={chat:'Чат',assessment:'Оценка курорта',lens:'Распознавание фото',observer:'Наблюдатель'}
const timeZone='Europe/Ulyanovsk'
const stamp=(at:number)=>new Date(at).toLocaleString('ru-RU',{timeZone,day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})
const num=(x:number,precision=0)=>x.toLocaleString('ru-RU',{maximumFractionDigits:precision})
const rub=(x:number)=>num(x,6)+' ₽'
const latency=(ms:number)=>ms<1000?num(ms)+' мс':num(ms/1000,2)+' с'
const cost=(t:Totals)=>t.calls && t.calls===t.unknownCosts?'—':(t.estimatedCosts?'≈ ':'')+rub(t.knownRub)
const tokens=(t:Totals)=>t.calls && t.calls===t.unknownTokens?'—':num(t.input+t.output)
const percent=(n:number,total:number)=>total?num(n/total*100,1)+'%':'—'

const metrics={
  calls:{label:'Вызовы',value:(t:Totals)=>t.calls,format:num},
  knownRub:{label:'Расход',value:(t:Totals)=>t.calls && t.calls===t.unknownCosts?null:t.knownRub,format:rub},
  tokens:{label:'Токены',value:(t:Totals)=>t.calls && t.calls===t.unknownTokens?null:t.input+t.output,format:num},
  p95Ms:{label:'Время p95',value:(t:Totals)=>t.calls?t.p95Ms:null,format:latency},
  failures:{label:'Ошибки',value:(t:Totals)=>t.failures,format:num},
  retries:{label:'Повторы',value:(t:Totals)=>t.retries,format:num}
}
type Metric=keyof typeof metrics

function Timeline({report}:{report:Report}){
  const [metric,setMetric]=useState<Metric>('calls')
  const [focus,select]=useState<number>()
  const {series}=report
  const {label,value,format}=metrics[metric]
  const samples=series.map(value)
  const max=Math.max(0,...samples.map(n=>n??0))||1
  const width=600/Math.max(series.length,1)
  const index=Math.min(focus??series.length-1,series.length-1)
  const selected=series[index]
  const detail=selected && (
    stamp(selected.at)+' — '+stamp(series[index+1]?.at??report.to)+' · '+
    (metric==='knownRub'?cost(selected):samples[index]===null?'нет данных':format(samples[index]!))
  )
  function selectAt(x:number,svg:SVGSVGElement){
    const rect=svg.getBoundingClientRect()
    select(Math.max(0,Math.floor((x-rect.left)/rect.width*series.length)))
  }
  return <section className="panel trend">
    <h2>Динамика</h2>
    <div className="metric-picker">
      {(Object.keys(metrics) as Metric[]).map(k=><button key={k} aria-pressed={metric===k} onClick={()=>setMetric(k)}>{metrics[k].label}</button>)}
    </div>
    {!report.calls||!selected?<p className="quiet">За период нет вызовов модели.</p>:<>
      <p className="bucket">{detail}</p>
      <div className="plot">
        <div className="scale"><span>{format(max)}</span><span>0</span></div>
        <svg viewBox="0 0 600 158" preserveAspectRatio="none" role="slider" tabIndex={0}
          aria-label={label+' по времени'} aria-valuemin={0} aria-valuemax={series.length-1}
          aria-valuenow={index} aria-valuetext={detail}
          onPointerMove={e=>selectAt(e.clientX,e.currentTarget)}
          onPointerDown={e=>selectAt(e.clientX,e.currentTarget)}
          onKeyDown={event=>{
            if(!['ArrowRight','ArrowLeft','Home','End'].includes(event.key))return
            event.preventDefault()
            select(event.key==='Home'?0:event.key==='End'?series.length-1:
              Math.max(0,Math.min(series.length-1,index+(event.key==='ArrowRight'?1:-1))))
          }}>
          {[2,40,78,116,154].map(y=><path key={y} d={'M0 '+y+'h600'} stroke="#dce5de" strokeDasharray={y===154?'none':'4 5'}/>)}
          <rect x={width*index} y="0" width={width} height="154" fill="#fbecde"/>
          {samples.map((sample,i)=>{
            const height=sample===null?0:Math.max(sample>0?2:0,sample/max*152)
            return <rect key={i} x={width*(i+0.12)} y={154-height} rx="2" width={width*0.76} height={height}
              fill={index===i?'#cc5828':'#23755d'}/>
          })}
        </svg>
      </div>
      <div className="axis"><span>{stamp(report.from)}</span><span>{stamp(report.to)}</span></div>
      <p className="note">{metric==='p95Ms'?'95% вызовов завершаются за указанное время или быстрее. ':''}Выберите интервал на графике или используйте клавиши ← и →.</p>
    </>}
  </section>
}

function Breakdown({title,items,empty}:{title:string,items:Record<string,number>,empty:string}){
  const rows=Object.entries(items).sort((a,b)=>b[1]-a[1])
  return <section className="panel">
    <h2>{title}</h2>
    {!rows.length&&<p className="quiet">{empty}</p>}
    {rows.map(([key,n])=><div key={key} className="measure">
      <div><span>{key}</span><strong>{num(n)}</strong></div>
      <meter aria-label={key} value={n} max={rows[0][1]||1}/>
    </div>)}
  </section>
}

function Ranking({report}:{report:Report}){
  const [sort,setSort]=useState<'expensive'|'slow'>('expensive')
  return <section className="panel ranking">
    <div className="m-row"><h2>Вызовы модели</h2>
      <div className="switch">
        <button aria-pressed={sort==='expensive'} onClick={()=>setSort('expensive')}>Самые дорогие</button>
        <button aria-pressed={sort==='slow'} onClick={()=>setSort('slow')}>Самые долгие</button>
      </div>
    </div>
    {report[sort].length===0?<p className="quiet">Нет данных для сравнения.</p>:
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Рейтинг вызовов">
        <table>
          <thead><tr>{['Время','Источник и модель','ID вызова','Токены ↓ / ↑','Время ответа','Расход','Результат'].map(label=><th key={label}>{label}</th>)}</tr></thead>
          <tbody>{report[sort].map(row=><tr key={row.id}>
            <td>{stamp(row.at)}</td>
            <td>{origins[row.origin]}<p>{row.model}</p></td>
            <td><code title={row.id}>{row.id.slice(0,8)}</code><p>Шаг {row.step} · попытка {row.attempt}</p></td>
            <td>{row.input??'—'} / {row.output??'—'}</td>
            <td>{latency(row.ms)}</td>
            <td>{row.rub===null?'—':(row.estimated?'≈ ':'')+rub(row.rub)}</td>
            <td className={row.error?'bad':''}>{row.error||row.status||'—'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>
}

function Overview({report:r}:{report:Report}){
  return <>
    <div className="summary">
      <div><span>Вызовы модели</span><strong>{num(r.calls)}</strong><p>Повторы · {num(r.retries)}</p></div>
      <div><span>Известный расход</span><strong>{cost(r)}</strong><p>Без цены · {r.unknownCosts}</p></div>
      <div><span>Токены</span><strong>{tokens(r)}</strong><p>Вход {num(r.input)} · выход {num(r.output)}</p></div>
      <div><span>Время ответа p95</span><strong>{r.calls?latency(r.p95Ms):'—'}</strong><p>Среднее · {r.calls?latency(r.avgMs):'—'}</p></div>
      <div><span>Доля ошибок</span><strong className={r.failures?'bad':''}>{percent(r.failures,r.calls)}</strong><p>{num(r.failures)} из {num(r.calls)}</p></div>
    </div>
    {!!r.unknownTokens&&<p className="note">Вызовов с неполными данными о токенах · {r.unknownTokens}</p>}
    <div className="m-grid">
      <Timeline report={r}/>
      <section className="panel budget">
        <h2>Бюджет сегодня</h2>
        <strong>{rub(r.todayRub)}</strong> из {rub(r.budgetRub)}
        {r.budgetRub>0&&<progress aria-label="Расход бюджета за сегодня" value={Math.min(r.todayRub,r.budgetRub)} max={r.budgetRub}/>}
        <p>Учтено с полуночи в Ульяновске · {percent(r.todayRub,r.budgetRub)}</p>
        {!!r.todayUnknownCosts&&<p>Вызовов без цены · {r.todayUnknownCosts}</p>}
        {r.runtime&&<p>С учётом резервов · {rub(r.runtime.committed)}</p>}
        <h3>За выбранный период</h3>
        {(Object.keys(origins) as Origin[]).map(k=><div key={k} className="m-row">
          <span>{origins[k]} · {r.byOrigin[k].calls}</span><b>{cost(r.byOrigin[k])}</b>
        </div>)}
      </section>
    </div>
    <div className="m-grid distributions">
      <Breakdown title="Инструменты" items={r.tools} empty="Инструменты не вызывались."/>
      <Breakdown title="Ошибки" items={r.errors} empty="Ошибок за период нет."/>
    </div>
    {r.runtime&&<section className="panel">
      <h2>Нагрузка на API</h2>
      <p className="note">Текущая очередь и счётчики с последнего запуска API</p>
      <div className="m-row"><span>Занято мест · ждут</span><b>{r.runtime.active} из 3 · {r.runtime.waiting} из 12</b></div>
      <div className="m-row"><span>Успешные ответы · отказы</span><b>{num(r.runtime.success)} · {num(r.runtime.failed)}</b></div>
      <div className="m-row"><span>Оценки из кэша · объединённые</span><b>{num(r.runtime.hit)} · {num(r.runtime.joined)}</b></div>
      <div className="m-row"><span>Отказы по лимиту · очереди · бюджету</span><b>{num(r.runtime.limited)} · {num(r.runtime.overload)} · {num(r.runtime.budget)}</b></div>
    </section>}
    <Ranking report={r}/>
  </>
}

export default function Monitor(){
  const [token,authorize]=useState('')
  const [hours,choose]=useState<number>(24)
  const [report,show]=useState<Report>()
  const [error,notify]=useState('')
  const [busy,loading]=useState(false)
  const current=useRef<AbortController|null>(null)

  function logout(){
    current.current?.abort()
    current.current=null
    authorize('')
    show(undefined)
    notify('')
    loading(false)
  }
  async function refresh(password:string,range:number){
    current.current?.abort()
    const controller=new AbortController()
    current.current=controller
    const timeout=setTimeout(()=>controller.abort(),15000)
    loading(true)
    notify('')
    const to=Date.now()
    const params=new URLSearchParams({from:String(to-range*3600000),to:String(to)})
    try{
      const result=await fetch('/api/v1/monitor?'+params,{
        signal:controller.signal,cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+password}
      })
      if(current.current!==controller)return
      if(result.status===401||result.status===403){
        logout()
        notify('Проверьте пароль для доступа к мониторингу.')
        return
      }
      if(!result.ok)throw Error()
      const data:Report=await result.json()
      if(current.current!==controller)return
      authorize(password)
      show(data)
    }catch{
      if(current.current===controller)notify('Не удалось загрузить метрики. Повторите запрос.')
    }finally{
      clearTimeout(timeout)
      if(current.current===controller){
        loading(false)
        current.current=null
      }
    }
  }
  useEffect(()=>{
    if(!token)return
    const timer=setInterval(()=>{
      if(!document.hidden&&!current.current)void refresh(token,hours)
    },60000)
    return ()=>clearInterval(timer)
  },[token,hours])
  useEffect(()=>()=>current.current?.abort(),[])

  return <main className="monitor">
    <header>
      <a href="/"><span>✳</span> Travel Explorer</a>
      {token?<button onClick={logout}>Выйти</button>:<a href="/">К каталогу ↗</a>}
    </header>
    {!token?<form className="panel sign-in" onSubmit={event=>{
      event.preventDefault()
      const field=event.currentTarget.elements.namedItem('password') as HTMLInputElement
      void refresh(field.value.trim(),hours)
      field.value=''
    }}>
      <small>Панель владельца</small>
      <h1>Мониторинг <em>ИИ</em></h1>
      <p>Расходы, скорость ответов и ошибки Travel Explorer</p>
      <label>Пароль<input name="password" type="password" autoComplete="off" required disabled={busy}/></label>
      {error&&<p role="alert">{error}</p>}
      <Button disabled={busy}>{busy?'Загрузка…':'Войти'}</Button>
    </form>:<>
      <div className="m-row intro">
        <h1>Мониторинг <em>ИИ</em></h1>
        <div className="switch">{periods.map(([name,h])=>
          <button key={h} aria-pressed={hours===h} onClick={()=>{
            if(h!==hours)show(undefined)
            choose(h)
            void refresh(token,h)
          }}>{name}</button>)}</div>
      </div>
      <div className="m-row freshness">
        {report&&<>
          <span className={'health '+(report.prometheusUp===false?'bad':report.prometheusUp?'ok':'')}>
            {report.prometheusUp===null?'Prometheus · статус неизвестен':report.prometheusUp?'Сервис доступен':'Сервис недоступен'}
          </span>
          <span>Ульяновск · {stamp(report.to)} · обновление раз в минуту</span>
        </>}
        <button disabled={busy} onClick={()=>refresh(token,hours)}>{busy?'Обновляем…':'Обновить ↻'}</button>
      </div>
      {error&&<p role="alert">{error} {report&&'Показан последний доступный отчёт.'}</p>}
      {report&&<Overview report={report}/>}
    </>}
  </main>
}
