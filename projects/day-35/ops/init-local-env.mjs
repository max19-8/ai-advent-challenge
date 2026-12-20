// Local credentials only. VPS credentials are generated independently on the server.
import {existsSync, readFileSync, chmodSync, appendFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {parseEnv} from 'node:util'
import {homedir} from 'node:os'
import {join} from 'node:path'

const target = new URL('../.env', import.meta.url)
const source = join(homedir(), 'Projects', 'ai-advent-challenge', '.env')
const exists=existsSync(target)
const config=exists?parseEnv(readFileSync(target,'utf8')):{}
const lines=[]
if (!exists && !process.env.POLZA_API_KEY && existsSync(source)) {
  const key = parseEnv(readFileSync(source,'utf8')).POLZA_API_KEY
  if (key && !/[\r\n']/.test(key)) lines.push("POLZA_API_KEY='"+key+"'")
}
if (!process.env.POLZA_API_KEY && !config.POLZA_API_KEY && !lines.length) {
  console.warn('Добавьте POLZA_API_KEY в projects/day-35/.env для работы ИИ.')
}
for(const name of ['MONITOR_TOKEN','OBSERVER_TOKEN']){
  if(!config[name] && !process.env[name]) lines.push(name+'='+randomBytes(32).toString('hex'))
}
if(exists) chmodSync(target,0o600)
if(lines.length) appendFileSync(target,(exists?'\n':'')+lines.join('\n')+'\n',{mode:0o600})
