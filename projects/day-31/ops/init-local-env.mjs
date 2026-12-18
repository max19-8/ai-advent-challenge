// Only copy the course key on first setup. Never overwrite local settings.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { homedir } from 'node:os'
import { join } from 'node:path'

const target = new URL('../.env', import.meta.url)
const source = join(homedir(), 'Projects', 'ai-advent-challenge', '.env')
if (!existsSync(target) && !process.env.POLZA_API_KEY && existsSync(source)) {
  const key = parseEnv(readFileSync(source, 'utf8')).POLZA_API_KEY
  if (key && !/[\r\n']/.test(key)) {
    writeFileSync(target, "POLZA_API_KEY='" + key + "'\n", { mode: 0o600, flag: 'wx' })
  }
}
if (!process.env.POLZA_API_KEY && !(existsSync(target) && parseEnv(readFileSync(target,'utf8')).POLZA_API_KEY)) {
  console.warn('Добавьте POLZA_API_KEY в projects/day-31/.env для работы AI-оценки.')
}
