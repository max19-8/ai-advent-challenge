const hosts=new Set(['thumb.wikimedia.org','upload.wikimedia.org'])
export function photoURL(value){
  if(!value)throw Error('нет ссылки на изображение')
  const u=new URL(value,'https://en.wikipedia.org')
  if(u.protocol!=='https:'||!hosts.has(u.host)||u.username||u.password)
    throw Error('неподдерживаемый адрес: '+u.hostname)
  const path=decodeURIComponent(u.pathname)
  if(/\.svg(?:[./]|$)|(?:^|[/_-])(?:flag|map|locator|coat_of_arms|logo)(?:[ _./-]|$)/i.test(path))
    throw Error('флаг, карта или иллюстрация вместо фото')
  if(!/\.(jpe?g|png|webp)$/i.test(path))throw Error('неподдерживаемый формат')
  return u.href
}
export function sources(meta){
  const found=new Set(),errors=[]
  for(const key of ['thumbnail','originalimage']){
    try{
      const image=meta[key]
      if(key==='originalimage'&&image?.width*image?.height>16000000)throw Error('слишком большой оригинал')
      const link=photoURL(image?.source)
      found.add(link)
      if(new URL(link).hostname==='thumb.wikimedia.org')
        found.add(link.replace('https://thumb.wikimedia.org/','https://upload.wikimedia.org/'))
    }catch(e){errors.push(key+': '+e.message)}
  }
  if(!found.size)throw Error(errors.join(', '))
  return [...found]
}
