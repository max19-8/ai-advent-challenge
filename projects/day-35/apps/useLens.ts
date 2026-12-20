import {useRef,useState} from 'react'
import type {client,LensResult,PlaceResult} from '../packages/shared/src/index.ts'

export type Photo={preview:string,bytes:Uint8Array}
export function useLens(api:ReturnType<typeof client>){
  const revision=useRef(0)
  const [frame,setFrame]=useState<Photo>()
  const [result,setResult]=useState<LensResult>()
  const [place,setPlace]=useState<PlaceResult>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState<'search'|'vision'>()
  function reset(){
    revision.current++
    setBusy(undefined);setFrame(undefined);setResult(undefined);setPlace(undefined);setError('')
  }
  async function select(load:()=>Promise<Photo|null>){
    const id=++revision.current
    setBusy('search');setError('')
    try{
      const next=await load()
      if(!next||id!==revision.current)return
      setFrame(next);setResult(undefined);setPlace(undefined)
      const found=await api.lens(next.bytes)
      if(id===revision.current)setResult(found)
    }catch(e){
      if(id===revision.current)setError(e instanceof Error?e.message:'Не удалось обработать фото.')
    }finally{if(id===revision.current)setBusy(undefined)}
  }
  async function identify(){
    if(!frame||busy)return
    const id=++revision.current
    setBusy('vision');setError('')
    try{
      const found=await api.identify(frame.bytes)
      if(id===revision.current)setPlace(found)
    }catch(e){
      if(id===revision.current)setError(e instanceof Error?e.message:'Распознавание недоступно.')
    }finally{if(id===revision.current)setBusy(undefined)}
  }
  return {frame,place,result,busy,error,reset,select,identify}
}
