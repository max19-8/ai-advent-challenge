import {useEffect,useRef} from 'react'
import type {Destination} from '@travel/shared'
import {describeTools,lifetime,privacy,suggestions,type Assistant} from '../../useAssistant'
import {Button} from './components/ui/button'

export function Chat({chat,open}:{chat:Assistant,open:(d:Destination)=>void}){
  const feed=useRef<HTMLDivElement>(null)
  const input=useRef<HTMLTextAreaElement>(null)
  const {turns,confirmation,draft,edit,pending,send,favorites}=chat
  useEffect(()=>{
    if(feed.current) feed.current.scrollTop=feed.current.scrollHeight
  },[turns])

  return <div className="chat-layout">
    <section className="panel chat-panel" aria-label="Чат с помощником">
      <div ref={feed} role="log" aria-label="Диалог" className="conversation">
        {!turns.length && <div className="welcome">
          <small>✦ AI-помощник</small>
          <h1>Спланируем <em>поездку?</em></h1>
          <p>Подберу курорт по сезону и бюджету, сравню варианты и расскажу, что стоит уточнить до поездки.</p>
          <div className="prompts">{suggestions.map(text=><button key={text} onClick={()=>{
            edit(text)
            input.current?.focus()
          }}>{text} ↘</button>)}</div>
        </div>}
        {turns.map(({question,answer,error},i)=><div key={i} className="exchange">
          <p className="question">{question}</p>
          {error && <p role="alert">{error}</p>}
          {answer && <>
            <small>✦ Помощник</small>
            <p className="answer">{answer.reply}</p>
            {answer.tools.length>0 && <p className="steps">{describeTools(answer.tools)}</p>}
            {answer.sources.map(({title,url},index)=><a className="source" key={index} href={url} target="_blank" rel="noreferrer">{title} ↗</a>)}
          </>}
        </div>)}
        {pending && <p className="steps">Обрабатываю запрос…</p>}
      </div>
      {confirmation?<section className="approval">
        <h3>{confirmation.text}</h3>
        <Button disabled={!confirmation.canConfirm} onClick={()=>send(true)}>Подтвердить</Button>
        <button className="cancel" onClick={()=>send(false)}>Отмена</button>
      </section>:<form className="composer" onSubmit={e=>{e.preventDefault();void send()}}>
        <textarea aria-label="Сообщение" rows={2} maxLength={1000} placeholder="Расскажите, какой отдых вы ищете"
          ref={input} value={draft} disabled={pending} onChange={e=>edit(e.target.value)}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send()}
          }}/>
        <Button disabled={!draft.trim()||pending}>Отправить</Button>
        <p className="note">{privacy}</p>
      </form>}
    </section>
    <aside className="panel saved">
      <h2>Избранное</h2>
      {chat.savedWarning?<p role="alert">{chat.savedWarning}</p>:favorites.length===0 && <p>Попросите помощника добавить сюда понравившийся курорт.</p>}
      {favorites.map(d=><div className="place" key={d.id}>
        <button onClick={()=>open(d)}>{d.name} ↗</button>
        <button disabled={pending||!!confirmation} aria-label={'Убрать из избранного — '+d.name}
          onClick={()=>{edit('Удали из избранного курорт '+d.name);input.current?.focus()}}>Убрать</button>
      </div>)}
      <p className="note">{lifetime}</p>
    </aside>
  </div>
}
