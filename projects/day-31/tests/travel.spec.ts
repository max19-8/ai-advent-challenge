import {test,expect} from '@playwright/test'
test('каталог и оценка',async({page})=>{
  await page.route('https://**/*',route=>route.abort())
  await page.goto('/')
  const images=page.locator('.picture img')
  await expect(images).toHaveCount(12)
  await expect.poll(()=>images.evaluateAll(nodes=>nodes.every(node=>
    node instanceof HTMLImageElement && node.naturalWidth>0 && node.clientHeight>0 &&
    new URL(node.src).origin===location.origin
  ))).toBe(true)
  await page.getByLabel('Когда').selectOption({label:'Ноябрь'})
  await page.getByRole('button',{name:/Хургада/}).click()
  await expect(page.getByLabel('Месяц поездки')).toHaveValue('Ноябрь')
  await page.getByLabel('Ваши пожелания').fill('Песчаный пляж')
  await page.getByRole('button',{name:/Оценить направление/}).click()
  await expect(page.getByText('Есть нюансы')).toBeVisible()
  await page.getByLabel('Ваши пожелания').fill('Прогулки')
  await expect(page.getByText('Есть нюансы')).toHaveCount(0)
  await page.getByText('← Все направления').click()
  await expect(page.getByLabel('Когда')).toHaveValue('Ноябрь')
})
