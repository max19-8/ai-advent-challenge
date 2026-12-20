import {useRef,useState} from 'react'
import {lensSide,mapLink,packPhoto,coverFrame,type Destination} from '@travel/shared'
import type {useLens,Photo} from '../../useLens'
import {Button} from './components/ui/button'
import atlas from '../../../packages/shared/assets/destinations.png'
import './lens.css'

type Lens=ReturnType<typeof useLens>
async function decode(file:File):Promise<Photo>{
  if(!/^image\/(jpeg|png|webp)$/i.test(file.type)||file.size>15*1024*1024)
    throw Error('Выберите JPG, PNG или WebP до 15 МБ.')
  const url=URL.createObjectURL(file)
  try{
    const image=new Image()
    image.src=url
    await image.decode()
    const k=Math.min(1,lensSide/Math.max(image.naturalWidth,image.naturalHeight))
    const canvas=document.createElement('canvas')
    const w=canvas.width=Math.max(1,Math.round(image.naturalWidth*k))
    const h=canvas.height=Math.max(1,Math.round(image.naturalHeight*k))
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='white';ctx.fillRect(0,0,w,h)
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(image,0,0,w,h)
    return {preview:canvas.toDataURL('image/jpeg',0.94),bytes:packPhoto(w,h,ctx.getImageData(0,0,w,h).data)}
  }catch{throw Error('Не удалось открыть снимок. Попробуйте другой файл.')}
  finally{URL.revokeObjectURL(url)}
}

function Camera(){
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <path d="M3 6.5h4l2-3h6l2 3h4a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1Z"/>
    <circle cx="12" cy="13" r="4.2"/>
  </svg>
}
export function LensEntry({onClick}:{onClick:()=>void}){
  return <button className="lens-entry" onClick={onClick}><Camera/>Найти по фото</button>
}

export function LensView({lens,items,back,open}:{lens:Lens,items:Destination[],back:()=>void,open:(d:Destination)=>void}){
  const picker=useRef<HTMLInputElement>(null)
  const [over,drag]=useState(false)
  const {frame,place,result,busy,error}=lens
  function choose(file?:File){
    if(file&&!busy)void lens.select(()=>decode(file))
  }
  return <section className="lens">
    <div className="lens-bar"><button className="back" onClick={back}>← Каталог</button><small>Travel Lens</small></div>
    <input type="file" ref={picker} hidden aria-label="Файл фотографии" accept="image/jpeg,image/png,image/webp"
      onChange={e=>{choose(e.target.files?.[0]);e.target.value=''}}/>
    <div className={'lens-stage'+(over?' over':'')+(frame?' filled':'')}
      onDragOver={e=>{e.preventDefault();drag(true)}} onDragLeave={()=>drag(false)}
      onDrop={e=>{e.preventDefault();drag(false);choose(e.dataTransfer.files[0])}}>
      {!frame?<><div>
        <h1>Хочу <em>сюда</em></h1>
        <p>Покажите фото места, которое вам нравится. Подберём похожие пейзажи из каталога.</p>
        <Button disabled={!!busy} onClick={()=>picker.current?.click()}><Camera/>Выбрать фото</Button>
        <div className="lens-hint">Или перетащите сюда JPG, PNG или WebP до 15 МБ</div>
        <div className="lens-hint">Сервис получит уменьшенную копию без геометок. Снимок не сохраняется.</div>
      </div><div className="prints" aria-hidden="true">
        {['rome','phuket'].map(id=><div key={id}><div className="picture"><img src={atlas} alt="" style={coverFrame(id,1.08)??undefined}/></div></div>)}
      </div></>:<>
        <div className="lens-shot"><img src={frame.preview} alt="Ваш снимок"/>{busy&&<i/>}</div>
        <div aria-live="polite">
          <small>{place?.place?'Предположение ИИ':'Ваш снимок'}</small>
          <h2>{place?place.place??'Точное место неизвестно':'Где это снято?'}</h2>
          {place?<><p>{place.evidence}</p>
            {place.place&&<a target="_blank" rel="noreferrer" href={mapLink(place.place)}>Посмотреть на карте ↗</a>}</>:
            <><p>ИИ попробует узнать место по ориентирам, даже если его нет в каталоге.</p>
              <Button disabled={!!busy} onClick={lens.identify}>{busy==='vision'?'Распознаём…':'Узнать место ↗'}</Button>
              <div className="lens-hint">По этой кнопке копия фото отправится в Polza. Не загружайте личные данные.</div></>}
          <button className="lens-change" disabled={!!busy} onClick={()=>picker.current?.click()}>Другое фото</button>
          <button className="lens-change" onClick={lens.reset}>Убрать фото</button>
        </div>
      </>}
    </div>
    {busy==='search'&&<p role="status">Сравниваем пейзажи…</p>}
    {error&&<p role="alert">{error}</p>}
    {result&&<><h2 className="lens-results">Похожие направления</h2>
      <p className="note">Три ближайшие обложки каталога по версии CLIP. Сходство не подтверждает место съёмки.</p>
      <div className="cards">{result.matches.map(({id},i)=>{
        const d=items.find(item=>item.id===id)
        return d&&<button key={id} onClick={()=>open(d)}>
          <div className="picture"><div className="zoom"><img src={atlas} alt="" style={coverFrame(id,1.55)??undefined}/></div></div>
          <div className="caption"><small>0{i+1} · {d.country}</small><h2>{d.name} <span>↗</span></h2><p>{d.kinds.join(' · ')}</p></div>
        </button>
      })}</div></>}
  </section>
}
