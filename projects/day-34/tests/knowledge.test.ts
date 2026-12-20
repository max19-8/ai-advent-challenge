import {expect,test} from 'vitest'
import {catalog} from '../apps/api/src/core.ts'
import {retrieve} from '../apps/api/src/knowledge.ts'

test('каждая карточка имеет четыре тематических раздела и ссылку из каталога',()=>{
  for(const d of catalog) {
    const snippets=retrieve('сезон с ребёнком кухня что посмотреть',[d.id])
    expect(snippets).toHaveLength(4)
    for (const f of snippets) {
      expect(f).toMatchObject({destinationId:d.id,source:d.source})
      expect(f.title).toContain(d.name)
      expect(f.text.length).toBeGreaterThan(40)
    }
  }
})

test('поиск без фильтра ранжирует по редкому слову и ограничивает выдачу',()=>{
  const hits=retrieve('кухня хачапури',[])
  expect(hits).toHaveLength(4)
  expect(hits[0].destinationId).toBe('batumi')
  expect(hits[0].text).toContain('хачапури')
})

test('при сравнении выдача содержит релевантные фрагменты по обеим карточкам',()=>{
  const hits=retrieve('Песок, пляжи с детьми, климат, кухня, экскурсии',['hurghada','antalya'])
  expect(new Set(hits.slice(0,2).map(h=>h.destinationId))).toEqual(new Set(['hurghada','antalya']))
  expect(hits.every(h=>['hurghada','antalya'].includes(h.destinationId))).toBe(true)
})

test('без совпадений выдача пуста, включая неподходящие направления',()=>{
  expect(retrieve('Что нужно для визы?',['rome'])).toEqual([])
  expect(retrieve('Колизей',['sochi'])).toEqual([])
  expect(retrieve('пляж',['unknown'])).toEqual([])
  expect(retrieve('   ',[])).toEqual([])
})

test('название в запросе ограничивает поиск, но само не служит ответом',()=>{
  expect(retrieve('Что посмотреть в Риме?',[]).map(hit=>hit.destinationId)).toEqual(['rome'])
  expect(retrieve('Виза в Рим',[])).toEqual([])
})
test('падежная форма Дубая не смешивает его с другими городами',()=>{
  expect(retrieve('Что посмотреть в Дубае?',[]).map(hit=>hit.destinationId)).toEqual(['dubai'])
})
test('не подменяем отсутствующий город случайными совпадениями',()=>{
  expect(retrieve('Что посмотреть в Москве?',[])).toEqual([])
})
