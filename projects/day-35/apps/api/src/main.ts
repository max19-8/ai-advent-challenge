import 'reflect-metadata'
import {randomUUID,randomBytes,createHmac} from 'node:crypto'
import {lensMaxBytes} from '@travel/shared'
import {photo,search} from './clip.ts'
import {identifyPlace} from './vision.ts'
import {counters,gateway,Ledger,Queue} from './limits.ts'
import {assessments} from './assessments.ts'
import { Body, Res, Controller, Headers, Query, Header, Get, HttpCode, HttpException, Ip, Module, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import {monitoring,track} from './metrics.ts'
import {authorized,period,report,scrapeStatus,startMetricsServer} from './reports.ts'
import {existsSync,readFileSync} from 'node:fs'
import { resolve } from 'node:path'
import {sessions} from './sessions.ts'
import {runAgent} from './agent.ts'
import { catalog, Failure, quota } from './core.ts'

if(process.env.NODE_ENV!=='production' && existsSync('../../.env')) process.loadEnvFile('../../.env')
const dir=process.env.DATA_DIR || '.data'
const reserve=quota(dir)
const ledger=new Ledger(dir)
const call=gateway(ledger,undefined,12000,()=>{reserve('',Date.now(),false);return true})
const clipQueue=new Queue(1,5)
const evaluate=assessments(ledger,call)
ledger.db.exec('CREATE TABLE IF NOT EXISTS identity(id INTEGER PRIMARY KEY,secret TEXT)')
ledger.db.prepare('INSERT OR IGNORE INTO identity VALUES(1,?)').run(randomBytes(32).toString('hex'))
const secret=String(ledger.db.prepare('SELECT secret FROM identity WHERE id=1').get()!.secret)
type Reply={setHeader:(name:string,value:string)=>void}
function identify(header:string|undefined,res:Reply){
  const sign=(id:string)=>id+'.'+createHmac('sha256',secret).update(id).digest('hex')
  if(header && header.length===101 && sign(header.slice(0,36))===header)return header
  res.setHeader('X-Travel-Client',sign(randomUUID()))
  res.setHeader('Cache-Control','private, no-store')
  return null
}

const conversations=sessions()
const db=monitoring()
const web=resolve(process.env.WEB_DIR || '../web/dist')

@Controller()
class DashboardController {
  @Get('monitor')
  @Header('Cache-Control','no-store')
  @Header('Content-Type','text/html; charset=utf-8')
  page(){return readFileSync(resolve(web,'index.html'),'utf8')}

  @Get('api/v1/monitor')
  @Header('Cache-Control','no-store')
  async metrics(@Headers('authorization') auth:string,@Query('from') from:string,@Query('to') to:string){
    if(!authorized(auth,process.env.MONITOR_TOKEN,process.env.OBSERVER_TOKEN)){
      throw new HttpException('Unauthorized',401)
    }
    const window=period(from,to)
    if(!window) throw new HttpException('Invalid period',400)
    return {...report(db,window.from,window.to,await scrapeStatus()),
      runtime:{...counters,committed:ledger.committed()}}
  }
}

function httpError(e:unknown,res?:Reply){
  if(e instanceof Failure && e.retryAfter)res?.setHeader('Retry-After',String(e.retryAfter))
  return new HttpException('Request failed',e instanceof Failure ? e.status : 500)
}

@Controller('api/v1')
class TravelController {
  @Get('destinations') destinations(@Headers('x-travel-client') id:string,@Res({passthrough:true}) res:Reply){
    identify(id,res)
    return catalog
  }
  @Get('health') health(){return {status:'ok',version:process.env.APP_VERSION || 'local'}}
  @Post('chat')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  async chat(@Body() input:unknown,@Ip() ip:string,@Headers('x-travel-client') id:string,@Res({passthrough:true}) res:Reply){
    try{
      const client=identify(id,res)
      const result=await conversations.chat(input,turn=>{
        ledger.limit(client??ip,ip)
        return track('chat',()=>runAgent({
          ...turn,key:process.env.POLZA_API_KEY||'',call,reserve:()=>{}
        }))
      })
      counters.success++
      return result
    }catch(e){counters.failed++;throw httpError(e,res)}
  }
  @Post('chat/decision')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  decide(@Body() input:unknown){
    try{return conversations.decide(input)}
    catch(e){throw httpError(e)}
  }
  @Post('lens/search')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  async lens(@Body() raw:unknown,@Ip() ip:string,@Headers('x-travel-client') id:string,@Res({passthrough:true}) res:Reply){
    try{
      ledger.limit(identify(id,res)??ip,ip)
      const result=await clipQueue.run(()=>search(photo(raw)))
      counters.success++
      return result
    }catch(e){counters.failed++;throw httpError(e,res)}
  }

  @Post('lens/identify')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  async identifyPhoto(@Body() raw:unknown,@Ip() ip:string,@Headers('x-travel-client') id:string,@Res({passthrough:true}) res:Reply){
    try{
      ledger.limit(identify(id,res)??ip,ip)
      const result=await track('lens',()=>identifyPlace(photo(raw),call,process.env.POLZA_API_KEY))
      counters.success++
      return result
    }catch(e){counters.failed++;throw httpError(e,res)}
  }

  @Post('assessments')
  @HttpCode(200)
  async evaluate(@Body() input:unknown,@Ip() ip:string,@Headers('x-travel-client') id:string,@Res({passthrough:true}) res:Reply) {
    try {
      const client=identify(id,res)
      ledger.limit(client??ip,ip)
      const result=await track('assessment',()=>evaluate(input,client,process.env.POLZA_API_KEY))
      counters.success++
      return result
    } catch(e) {
      counters.failed++
      throw httpError(e,res)
    }
  }
}
@Module({controllers:[TravelController,DashboardController]})
class TravelModule {}
async function start(){
  const app=await NestFactory.create<NestExpressApplication>(TravelModule)
  if(process.env.TRUST_PROXY==='1') app.set('trust proxy',1)
  app.useBodyParser('raw',{type:'application/octet-stream',limit:lensMaxBytes,inflate:false})
  app.useStaticAssets(web)
  startMetricsServer(db)
  await app.listen(Number(process.env.PORT || 3100),process.env.HOST || '127.0.0.1')
}
void start()
