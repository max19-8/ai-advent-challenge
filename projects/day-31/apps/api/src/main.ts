import 'reflect-metadata'
import { Body, Controller, Get, HttpCode, HttpException, Ip, Module, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import {existsSync} from 'node:fs'
import { resolve } from 'node:path'
import { assess, catalog, Failure, quota } from './core.ts'

if(process.env.NODE_ENV!=='production' && existsSync('../../.env')) process.loadEnvFile('../../.env')
const reserve=quota(process.env.DATA_DIR || '.data')

@Controller('api/v1')
class TravelController {
  @Get('destinations') destinations(){return catalog}
  @Get('health') health(){return {status:'ok',version:process.env.APP_VERSION || 'local'}}
  @Post('assessments')
  @HttpCode(200)
  async evaluate(@Body() input:unknown,@Ip() ip:string) {
    try {
      return await assess(input,()=>reserve(ip),process.env.POLZA_API_KEY)
    } catch(e) {
      throw new HttpException('Assessment unavailable',e instanceof Failure ? e.status : 500)
    }
  }
}
@Module({controllers:[TravelController]})
class TravelModule {}
async function start(){
  const app=await NestFactory.create<NestExpressApplication>(TravelModule)
  if(process.env.TRUST_PROXY==='1') app.set('trust proxy',1)
  app.useStaticAssets(resolve(process.env.WEB_DIR || '../web/dist'))
  await app.listen(Number(process.env.PORT || 3100),process.env.HOST || '127.0.0.1')
}
void start()
