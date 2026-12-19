import 'reflect-metadata'
import { Body, Controller, Headers, Query, Header, Get, HttpCode, HttpException, Ip, Module, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import {monitoring,track} from './metrics.ts'
import {authorized,period,report,scrapeStatus,startMetricsServer} from './reports.ts'
import {existsSync,readFileSync} from 'node:fs'
import { resolve } from 'node:path'
import {sessions} from './sessions.ts'
import {runAgent} from './agent.ts'
import { assess, catalog, Failure, quota } from './core.ts'

if(process.env.NODE_ENV!=='production' && existsSync('../../.env')) process.loadEnvFile('../../.env')
const reserve=quota(process.env.DATA_DIR || '.data')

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
    return report(db,window.from,window.to,await scrapeStatus())
  }
}

function httpError(e:unknown){
  return new HttpException('Request failed',e instanceof Failure ? e.status : 500)
}

@Controller('api/v1')
class TravelController {
  @Get('destinations') destinations(){return catalog}
  @Get('health') health(){return {status:'ok',version:process.env.APP_VERSION || 'local'}}
  @Post('chat')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  async chat(@Body() input:unknown,@Ip() ip:string){
    let first=true
    try{
      return await conversations.chat(input,turn=>track('chat',()=>runAgent({
        ...turn,key:process.env.POLZA_API_KEY||'',
        // Count a user turn once per IP, but charge every model call to the daily cap.
        reserve:()=>{reserve(ip,Date.now(),first); first=false}
      })))
    }catch(e){throw httpError(e)}
  }
  @Post('chat/decision')
  @Header('Cache-Control','no-store')
  @HttpCode(200)
  decide(@Body() input:unknown){
    try{return conversations.decide(input)}
    catch(e){throw httpError(e)}
  }
  @Post('assessments')
  @HttpCode(200)
  async evaluate(@Body() input:unknown,@Ip() ip:string) {
    try {
      return await track('assessment',()=>assess(input,()=>reserve(ip),process.env.POLZA_API_KEY))
    } catch(e) {
      throw httpError(e)
    }
  }
}
@Module({controllers:[TravelController,DashboardController]})
class TravelModule {}
async function start(){
  const app=await NestFactory.create<NestExpressApplication>(TravelModule)
  if(process.env.TRUST_PROXY==='1') app.set('trust proxy',1)
  app.useStaticAssets(web)
  startMetricsServer(db)
  await app.listen(Number(process.env.PORT || 3100),process.env.HOST || '127.0.0.1')
}
void start()
