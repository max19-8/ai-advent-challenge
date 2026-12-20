import {test} from 'node:test'
import assert from 'node:assert/strict'
import {photoURL,sources} from './sources.mjs'
const sample='https://thumb.wikimedia.org/wikipedia/commons/thumb/d/de/Colosseo_2020.jpg/330px-Colosseo_2020.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail'
test('Wikimedia thumbnail with query parameters and fallback',()=>{
  assert.deepEqual(sources({thumbnail:{source:sample}}),[sample,sample.replace('thumb.wikimedia','upload.wikimedia')])
  assert.equal(photoURL('//upload.wikimedia.org/file.JPG'),'https://upload.wikimedia.org/file.JPG')
})
test('reject unrelated hosts and non-photographic assets',()=>{
  for(const url of ['https://upload.wikimedia.org.example.org/a.jpg','http://thumb.wikimedia.org/a.png','https://thumb.wikimedia.org/Flag.svg.png','https://upload.wikimedia.org/Island_locator_map.jpg'])assert.throws(()=>photoURL(url))
  assert.throws(()=>sources({}),/thumbnail.*originalimage/)
})
test('use an original when the thumbnail is missing',()=>{
  const source='https://upload.wikimedia.org/photo.jpeg'
  assert.deepEqual(sources({originalimage:{source}}),[source])
})
