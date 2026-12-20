import {useEffect,useState,type ReactNode} from 'react'
import {BackHandler,Image,Linking,Pressable,ScrollView,StatusBar,StyleSheet,Text,TextInput,View} from 'react-native'
import {QueryClient, QueryClientProvider, useMutation, useQuery} from '@tanstack/react-query'
import {client,kinds,prices,months,matches,coverFrame,sections,verdicts,type Destination,type Filters} from '@travel/shared'

import {useAssistant} from '../../useAssistant'
import {Chat} from './Assistant'

import {File,Paths} from 'expo-file-system'
const identity=new File(Paths.document,'travel-client')
const api=client(process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:3100',{
  read:()=>identity.exists?identity.textSync():null,save:id=>identity.write(id)
})
const cache=new QueryClient()
function Picture({d}:{d:Destination}){
  const frame=coverFrame(d.id,1.65)
  return <View style={s.picture}>{frame && <Image style={[{position:'absolute'},frame]}
    resizeMode="stretch" source={require('../../../packages/shared/assets/destinations.png')}/>}</View>
}
function Chips({title,items,current,onPick}:{title:string,items:readonly string[],current?:string,onPick:(item:string)=>void}){
  return <View><Text style={s.label}>{title}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      {items.map(item=><Pressable key={item} accessibilityRole="button" accessibilityState={{selected:item===current}}
        onPress={()=>onPick(item)} style={[s.chip,item===current&&s.selected]}>
        <Text style={{color:item===current?'white':'#174939'}}>{item}</Text>
      </Pressable>)}
    </ScrollView></View>
}
function Action({children,onPress,disabled=false}:{children:ReactNode,onPress:()=>void,disabled?:boolean}){
  return <Pressable accessibilityRole="button" disabled={disabled} style={[s.action,disabled&&{opacity:0.5}]} onPress={onPress}>
    <Text style={{fontSize:16,fontWeight:'600',color:'white'}}>{children}</Text>
  </Pressable>
}
function Details({d,initial,back,fromChat}:{fromChat:boolean,d:Destination,initial?:number,back:()=>void}){
  const [month,setMonth]=useState(initial||new Date().getMonth()+1)
  const [preferences,edit]=useState('')
  const ai=useMutation({mutationFn:api.assess,retry:false})
  const result=ai.data
  return <>
    <Pressable accessibilityRole="button" onPress={back}><Text style={s.link}>{fromChat?"← К помощнику":"← Все направления"}</Text></Pressable>
    <Picture d={d}/>
    <Text style={s.label}>{d.country} · {d.kinds.join(' / ')}</Text>
    <Text style={s.title}>{d.name}</Text><Text style={s.body}>{d.description}</Text>
    <Text style={s.label}>Когда ехать</Text><Text style={s.body}>{d.season}</Text>
    <Text style={s.body}>Уровень цен · {d.price.toLowerCase()}</Text>
    <Text style={s.link} onPress={()=>Linking.openURL(d.source)}>Путеводитель ↗</Text>
    <Text style={s.note}>Иллюстрация создана ИИ</Text>
    <View style={s.panel}>
      <Text style={s.label}>✦ Оценка с ИИ</Text><Text style={s.name}>Подойдёт ли мне?</Text>
      <Chips title="Месяц поездки" items={months} current={months[month-1]} onPick={value=>{
        if(!ai.isPending){setMonth(months.indexOf(value)+1);ai.reset()}
      }}/>
      <TextInput multiline accessibilityLabel="Пожелания" editable={!ai.isPending} style={s.input} maxLength={1000}
        placeholder="Едем с ребёнком. Хотим тихий пляж и тёплое море." placeholderTextColor="#62776e"
        value={preferences} onChangeText={text=>{edit(text);ai.reset()}}/>
      <Text style={s.note}>Пожелания получит модель через Polza. Не указывайте личные данные.</Text>
      <Action disabled={!preferences.trim()||ai.isPending} onPress={()=>ai.mutate({month,preferences,destinationId:d.id})}>
        {ai.isPending?'Оцениваем…':'Оценить направление ↗'}
      </Action>
      {ai.error && <Text accessibilityRole="alert" style={s.body}>{ai.error.message}</Text>}
      {result && <View accessibilityLiveRegion="polite">
        <Text style={s.name}>{verdicts[result.verdict]}</Text><Text style={s.body}>{result.summary}</Text>
        {sections(result).map(([title,lines])=>lines.length>0 && <View key={title}>
          <Text style={s.label}>{title}</Text>{lines.map((line,i)=><Text key={i} style={s.body}>· {line}</Text>)}
        </View>)}
      </View>}
    </View>
  </>
}
function Explorer(){
  const q=useQuery({queryKey:['catalog'],queryFn:api.catalog,staleTime:Infinity,retry:1})
  const [f,set]=useState<Filters>({})
  const [d,open]=useState<Destination>()
  const [chatting,setChatting]=useState(false)
  const chat=useAssistant(api,q.data)
  useEffect(()=>{
    if(!d&&!chatting) return
    const listener=BackHandler.addEventListener('hardwareBackPress',()=>{if(d)open(undefined);else setChatting(false);return true})
    return ()=>listener.remove()
  },[d,chatting])
  const results=q.data?.filter(item=>matches(item,f))
  return <View style={s.page}><StatusBar barStyle="dark-content"/>
    {chatting&&!d?<Chat chat={chat} open={open} back={()=>setChatting(false)}/>:<ScrollView key={d?.id||'all'} keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:18,paddingBottom:70}}>
      <View style={s.header}>
        <Text style={s.brand}>✳ Travel Explorer</Text>
        <Pressable accessibilityLabel="AI-помощник" accessibilityRole="button" onPress={()=>{open(undefined);setChatting(true)}}>
          <Text style={s.assistant}>✦ AI-помощник</Text>
        </Pressable>
      </View>
      {d?<Details d={d} initial={f.month} back={()=>open(undefined)} fromChat={chatting}/>:<>
        <Text style={s.title}>Куда <Text style={{color:'#b95026',fontStyle:'italic'}}>поехать?</Text></Text>
        <Text style={s.body}>Выберите направление и узнайте, подходит ли оно для вашей поездки.</Text>
        <Chips title="Когда" items={['Любой месяц',...months]} current={months[(f.month||0)-1]||'Любой месяц'}
          onPick={v=>set({...f,month:months.indexOf(v)+1||undefined})}/>
        <Chips title="Тип отдыха" items={['Все',...kinds]} current={f.kind||'Все'}
          onPick={v=>set({...f,kind:kinds.find(k=>k===v)})}/>
        <Chips title="Уровень цен" items={['Любой',...prices]} current={f.price||'Любой'}
          onPick={v=>set({...f,price:prices.find(k=>k===v)})}/>
        <Text style={s.link} onPress={()=>set({})}>Сбросить фильтры</Text>
        {q.isPending&&<Text style={s.body}>Загружаем каталог…</Text>}
        {q.isError&&<Action onPress={()=>q.refetch()}>Нет связи. Повторить</Action>}
        {results?.length===0&&<Text style={s.body}>Совпадений нет. Измените фильтры.</Text>}
        {results?.map(item=><Pressable accessibilityRole="button" key={item.id} style={s.card} onPress={()=>open(item)}>
          <Picture d={item}/><View style={{paddingHorizontal:16,paddingBottom:12}}>
          <Text style={s.label}>{item.country}</Text><Text style={s.name}>{item.name} ↗</Text>
          <Text style={s.body}>{item.kinds.join(' · ')}</Text></View>
        </Pressable>)}
      </>}
    </ScrollView>}</View>
}
export default function App(){
  return <QueryClientProvider client={cache}><Explorer/></QueryClientProvider>
}
const s=StyleSheet.create({
  page:{flex:1,backgroundColor:'#f8f7f1',paddingTop:StatusBar.currentHeight||28},
  header:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:6,marginBottom:18},
  brand:{fontSize:19,fontWeight:'700',color:'#174939'},
  assistant:{fontSize:14,fontWeight:'600',color:'#174939',backgroundColor:'#e6ede6',borderRadius:24,padding:13},
  title:{fontSize:40,fontFamily:'serif',color:'#174939',marginBottom:8},
  name:{fontSize:28,fontFamily:'serif',color:'#174939',marginVertical:5},
  label:{fontSize:13,fontWeight:'600',color:'#174939',marginTop:16,marginBottom:7},
  link:{fontSize:15,color:'#174939',textDecorationLine:'underline',paddingVertical:12},
  body:{fontSize:16,lineHeight:23,color:'#53655e',marginVertical:4},
  note:{fontSize:13,color:'#53655e',marginVertical:12},
  chip:{borderRadius:24,paddingVertical:13,paddingHorizontal:15,marginRight:7,backgroundColor:'#e6ede6'},
  selected:{backgroundColor:'#174939'},
  card:{backgroundColor:'white',borderRadius:20,overflow:'hidden',marginVertical:10},
  panel:{backgroundColor:'white',borderRadius:20,padding:14,marginTop:12},
  picture:{overflow:'hidden',backgroundColor:'#e6ede6',width:'100%',aspectRatio:1.65,borderRadius:16},
  input:{minHeight:110,borderWidth:1,borderColor:'#ccd6cc',borderRadius:14,padding:12,marginTop:16,fontSize:16,textAlignVertical:'top',color:'#174939'},
  action:{backgroundColor:'#174939',alignItems:'center',borderRadius:30,padding:15,marginBottom:10}
})
