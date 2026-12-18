// Loaded only by Playwright's server process. No real secrets, quota or calls.
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const dir=mkdtempSync(join(tmpdir(),'travel-browser-'))
process.env.DATA_DIR=dir
process.env.POLZA_API_KEY='test-only'
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}))
globalThis.fetch=async(url,options)=>{
  if(url!=='https://polza.ai/api/v1/chat/completions') throw Error('Unexpected request')
  const body=JSON.parse(options.body)
  const input=JSON.parse(body.messages[1].content)
  if(input.destination.id!=='hurghada'||input.month!==11||input.preferences!=='Песчаный пляж'){
    return new Response(null,{status:400})
  }
  const content=JSON.stringify({verdict:'conditional',summary:'Проверьте заход в воду.',advantages:[],limitations:[],unknowns:[]})
  return Response.json({choices:[{message:{content}}]})
}
