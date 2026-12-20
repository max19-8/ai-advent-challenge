// Mounted only in a disposable Compose project. No fault routes in the production server.
const original=globalThis.fetch
globalThis.fetch=async(url,init)=>{
  if(String(url)==='https://polza.ai/api/v1/chat/completions'){
    return new Response(null,{status:503})
  }
  return original(url,init)
}
