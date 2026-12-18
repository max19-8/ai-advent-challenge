export const provider=async(url,options)=>{
  if(url!=='https://polza.ai/api/v1/chat/completions') throw Error('Unexpected request')
  const body=JSON.parse(options.body)
  if(body.tools){
    const last=body.messages.at(-1)
    const respond=message=>Response.json({choices:[{message}]})
    const call=(name,args)=>respond({content:null,tool_calls:[{
      id:'step-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}
    }]})
    if(last.role==='tool'){
      const result=JSON.parse(last.content)
      if(last.tool_call_id==='step-search'){
        return call('compare',{destinationIds:result.map(row=>row.id)})
      }
      if(result.destinations?.length===2 && result.passages?.length){
        return respond({content:'Хургада дешевле Пхукета.'})
      }
      throw Error('Missing comparison data')
    }
    if(last.content.startsWith('Добавь')) return call('proposeFavorite',{action:'add',destinationId:'hurghada'})
    if(last.content==='Хочу в отпуск') return respond({content:'Когда и какой отдых планируете?'})
    if(last.content==='Сравни недоступные курорты') return call('compare',{destinationIds:['rome','missing']})
    return call('search',{month:11,kind:'Пляж',price:'Средний'})
  }
  const input=JSON.parse(body.messages[1].content)
  if(input.destination.id!=='hurghada'||input.month!==11||input.preferences!=='Песчаный пляж'){
    return new Response(null,{status:400})
  }
  const content=JSON.stringify({verdict:'conditional',summary:'Проверьте заход в воду.',advantages:[],limitations:[],unknowns:[]})
  return Response.json({choices:[{message:{content}}]})
}
