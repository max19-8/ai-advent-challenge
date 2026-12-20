import {test,expect} from '@playwright/test'
import type {Call,Report,Totals} from '../packages/shared/src/monitor.ts'

const password='monitor-e2e-test-token-1234567890'
const empty:Totals={
  calls:0,failures:0,retries:0,knownRub:0,unknownCosts:0,estimatedCosts:0,
  input:0,output:0,unknownTokens:0,avgMs:0,p95Ms:0
}
function fixture(from:number,to:number):Report{
  const totals={...empty,calls:2,failures:1,input:960,output:112,unknownCosts:1,unknownTokens:1,knownRub:0.31,avgMs:800,p95Ms:1400}
  const row:Call={
    id:'expensive',turnId:'one',step:1,attempt:1,at:from,origin:'chat',model:'example-model',
    ms:200,status:200,error:null,input:960,output:112,rub:0.31,estimated:false,tools:['search']
  }
  return {
    ...totals,from,to,budgetRub:20,todayRub:0.31,todayUnknownCosts:1,
    byOrigin:{chat:totals,assessment:empty,lens:empty,observer:empty},
    tools:{search:1},errors:{HTTP_503:1},prometheusUp:true,
    expensive:[row],slow:[{...row,id:'slowest',ms:1400,status:503,rub:null,input:null,output:null,error:'HTTP_503'}],
    series:Array.from({length:24},(_,i)=>({...(i?empty:totals),at:from+(to-from)*i/24}))
  }
}

test('панель проверяет пароль через API, выход очищает экран',async({page})=>{
  await page.goto('/monitor')
  const field=page.getByLabel('Пароль')
  const login=page.getByRole('button',{name:'Войти'})
  await field.fill('wrong')
  await login.click()
  await expect(page.getByRole('alert')).toContainText('Проверьте пароль')
  await field.fill(password)
  await login.click()
  await expect(page.getByRole('heading',{name:'Динамика'})).toBeVisible()
  await page.getByRole('button',{name:'Выйти'}).click()
  await expect(field).toHaveValue('')
  await expect(page.getByRole('heading',{name:'Динамика'})).toHaveCount(0)
})

test('график, период и рейтинг работают на узком экране',async({page})=>{
  await page.setViewportSize({width:375,height:820})
  const spans:number[]=[]
  await page.route('**/api/v1/monitor?*',async route=>{
    const req=route.request()
    const params=new URL(req.url()).searchParams
    expect(req.headers()['authorization']).toBe('Bearer '+password)
    expect(req.url()).not.toContain(password)
    const from=Number(params.get('from'))
    const to=Number(params.get('to'))
    spans.push((to-from)/3600000)
    await route.fulfill({json:fixture(from,to)})
  })
  await page.goto('/monitor')
  await page.getByLabel('Пароль').fill(password)
  await page.getByRole('button',{name:'Войти'}).click()
  await expect(page.getByText('Сервис доступен')).toBeVisible()
  await page.getByRole('button',{name:'7 дней'}).click()
  await expect.poll(()=>spans).toEqual([24,168])
  await page.getByRole('button',{name:'Расход',exact:true}).click()
  const plot=page.getByRole('slider',{name:'Расход по времени'})
  await plot.press('Home')
  await expect(plot).toHaveAttribute('aria-valuetext',/0,31.*₽/)
  await page.getByRole('button',{name:'Самые долгие'}).click()
  await expect(page.getByRole('table').getByText('slowest')).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
  await page.reload()
  await expect(page.getByLabel('Пароль')).toHaveValue('')
})
