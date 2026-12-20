import {useRef,useState} from 'react'
import {SessionExpired,type ChatResponse,type Destination,type client} from '../packages/shared/src/index'

export const suggestions = [
  'В ноябре хочу на пляж. Найди и сравни два курорта с бюджетом до среднего',
  'Хочу в отпуск',
  'Добавь Хургаду в избранное'
]
export const privacy = 'Сообщения получает модель через Polza. Не указывайте личные данные.'
export const lifetime = 'Чат и избранное действуют в этой сессии. Через час бездействия начнётся новая.'

type Turn = {question:string, answer?:ChatResponse, error?:string}
export type Assistant = ReturnType<typeof useAssistant>

export function useAssistant(api:ReturnType<typeof client>, catalog:Destination[] = []) {
  const [turns,setTurns]=useState<Turn[]>([])
  const [draft,edit]=useState('')
  const [favorites,setFavorites]=useState<string[]>([])
  const [uncertain,markUncertain]=useState(false)
  const [pending,setPending]=useState(false)
  const lock=useRef(false)
  const proposal=turns.at(-1)?.answer?.proposal
  const target=catalog.find(d=>d.id===proposal?.destinationId)

  async function send(confirm?:boolean) {
    const message=draft.trim()
    if(lock.current || (proposal ? confirm===undefined : confirm!==undefined || !message)) return
    lock.current=true
    setPending(true)
    const question=proposal ? (confirm?'Подтвердить':'Отмена') : message
    const previous=turns.slice(-39)
    if(!proposal) edit('')
    setTurns([...previous,{question}])
    try {
      const answer=proposal ? await api.decide(proposal.id,confirm===true) : await api.chat(message)
      markUncertain(false)
      setFavorites(answer.favorites)
      setTurns([...previous,{question,answer}])
    } catch(error) {
      const expired=error instanceof SessionExpired
      if(expired || (proposal && confirm)){
        markUncertain(!expired)
        setFavorites([])
      }
      if(!proposal) edit(message)
      setTurns([...(expired?[]:previous),{question,error:error instanceof Error ? error.message : 'Не удалось получить ответ.'}])
    } finally {
      lock.current=false
      setPending(false)
    }
  }

  return {
    turns,draft,edit,pending,send,
    savedWarning:uncertain?'Не удалось проверить список. Он обновится со следующим ответом помощника.':undefined,
    favorites:catalog.filter(d=>favorites.includes(d.id)),
    confirmation:proposal && {
      text:target ? (proposal.action==='add' ? 'Добавить в избранное' : 'Удалить из избранного')+' — '+target.name+'?' : 'Не удалось проверить направление. Отмените действие.',
      canConfirm:!!target
    }
  }
}

const steps:Record<string,string> = {
  search:'Поиск', compare:'Сравнение', knowledge:'Путеводитель', proposeFavorite:'Запрос подтверждения'
}
export function describeTools(tools:string[]) {
  return tools.map(name=>steps[name]||name).join(' → ')
}
