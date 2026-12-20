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

test('чат, два инструмента, источники, согласие и отказ инструмента',async({page})=>{
  await page.goto('/')
  await page.getByRole('button',{name:'AI-помощник'}).click()
  const send=async(text:string)=>{
    await page.getByLabel('Сообщение').fill(text)
    await page.getByRole('button',{name:'Отправить'}).click()
  }
  await send('Хочу в отпуск')
  await expect(page.getByText('Когда и какой отдых планируете?')).toBeVisible()
  await send('В ноябре хочу на пляж. Найди и сравни два курорта с бюджетом до среднего')
  await expect(page.getByText('Хургада дешевле Пхукета.')).toBeVisible()
  await expect(page.getByText('Поиск → Сравнение')).toBeVisible()
  await expect(page.getByRole('log').getByRole('link').first()).toBeVisible()
  await send('Добавь Хургаду в избранное')
  const saved=page.getByRole('button',{name:'Хургада ↗'})
  const confirm=page.getByRole('button',{name:'Подтвердить'})
  await expect(confirm).toBeVisible()
  await expect(saved).toHaveCount(0)
  await confirm.click()
  await expect(saved).toBeVisible()
  await send('Сравни недоступные курорты')
  await expect(page.getByText(/Не удалось выполнить операцию/)).toBeVisible()
  await expect(saved).toBeVisible()
})

test('при отказе модели интерфейс объясняет ошибку и сохраняет каталог',async({page})=>{
  await page.route('**/api/v1/assessments',route=>route.fulfill({status:502,json:{}}))
  await page.goto('/')
  await page.getByRole('button',{name:/Хургада/}).click()
  await page.getByLabel('Месяц поездки').selectOption({label:'Ноябрь'})
  await page.getByLabel('Ваши пожелания').fill('Песчаный пляж')
  await page.getByRole('button',{name:/Оценить направление/}).click()
  await expect(page.getByRole('alert')).toContainText('Модель не смогла ответить')
  await page.getByText('← Все направления').click()
  await expect(page.getByRole('button',{name:/Хургада/})).toBeVisible()
})

test('поиск по фото, возврат из карточки и независимый отказ Vision',async({page})=>{
  let vision=0
  await page.route('**/lens/search',route=>{
    const bytes=route.request().postDataBuffer()!
    expect(bytes.readUInt16BE(0)).toBe(384)
    expect(bytes.length).toBe(384*384*3+4)
    return route.fulfill({json:{matches:['rome','tokyo','male'].map(id=>({id,score:0.7}))}})
  })
  await page.route('**/lens/identify',route=>++vision===1?
    route.fulfill({status:502}):route.fulfill({json:{place:'Лиссабон',evidence:'Башня Белен'}}))
  await page.goto('/')
  await page.getByText('Найти по фото').click()
  await page.getByLabel('Файл фотографии').setInputFiles('packages/shared/assets/destinations.png')
  await expect(page.locator('.lens .cards button')).toHaveCount(3)
  expect(vision).toBe(0)
  await page.getByRole('button',{name:/Рим/}).click()
  await page.getByText('← К результатам').click()
  await page.getByText(/Узнать место/).click()
  await expect(page.getByRole('alert')).toContainText('недоступно')
  await expect(page.locator('.lens .cards button')).toHaveCount(3)
  await page.getByText(/Узнать место/).click()
  await expect(page.getByText('Лиссабон')).toBeVisible()
  await page.getByText('Убрать фото').click()
  await expect(page.locator('.lens .cards')).toHaveCount(0)
})
