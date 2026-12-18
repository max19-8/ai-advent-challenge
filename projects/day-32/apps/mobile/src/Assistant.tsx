import {useRef,useState,type ComponentRef} from 'react'
import {Keyboard,Linking,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native'
import type {Destination} from '@travel/shared'
import {describeTools,lifetime,privacy,suggestions,type Assistant} from '../../useAssistant'

export function Chat({chat,open,back}:{chat:Assistant,open:(d:Destination)=>void,back:()=>void}){
  const scroll=useRef<ComponentRef<typeof ScrollView>>(null)
  const input=useRef<ComponentRef<typeof TextInput>>(null)
  const [saved,showSaved]=useState(false)
  const {favorites,turns,draft,edit,send,pending,confirmation}=chat
  function prepare(text:string){
    edit(text)
    showSaved(false)
    requestAnimationFrame(()=>input.current?.focus())
  }
  function submit(confirm?:boolean){
    Keyboard.dismiss()
    void send(confirm)
  }

  return <View style={s.chat}>
    <View style={s.nav}>
      <Pressable accessibilityRole="button" onPress={back}><Text style={s.link}>← Каталог</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={()=>{Keyboard.dismiss();showSaved(!saved)}}>
        <Text style={s.pill}>{saved?'✦ В чат':chat.savedWarning?'Избранное · ?':'Избранное · '+favorites.length}</Text>
      </Pressable>
    </View>
    {saved?<ScrollView>
      <Text style={s.heading}>Избранное</Text>
      {chat.savedWarning?<Text style={s.error}>{chat.savedWarning}</Text>:!favorites.length&&<Text style={s.body}>Попросите помощника добавить сюда понравившийся курорт.</Text>}
      {favorites.map(d=><View style={s.place} key={d.id}>
        <Pressable accessibilityRole="button" onPress={()=>open(d)}><Text style={s.link}>{d.name} ↗</Text></Pressable>
        {!pending&&!confirmation&&<Pressable accessibilityRole="button" accessibilityLabel={'Убрать из избранного — '+d.name}
          onPress={()=>prepare('Удали из избранного курорт '+d.name)}><Text style={s.link}>Убрать</Text></Pressable>}
      </View>)}
      <Text style={s.note}>{lifetime}</Text>
    </ScrollView>:<>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled"
        onContentSizeChange={()=>{if(turns.length)scroll.current?.scrollToEnd({animated:false})}}
        onLayout={()=>{if(turns.length)scroll.current?.scrollToEnd({animated:false})}}>
        {!turns.length&&<>
          <Text style={s.tag}>✦ AI-помощник</Text>
          <Text style={s.heading}>Спланируем <Text style={s.accent}>поездку?</Text></Text>
          <Text style={s.body}>Подберу курорт по сезону и бюджету, сравню варианты и расскажу, что стоит уточнить до поездки.</Text>
          {suggestions.map(text=><Pressable accessibilityRole="button" key={text} onPress={()=>prepare(text)}>
            <Text style={s.pill}>{text} ↘</Text>
          </Pressable>)}
          <Text style={s.note}>{lifetime}</Text>
        </>}
        {turns.map(({question,answer,error},i)=><View key={i} style={s.exchange}>
          <Text selectable style={s.question}>{question}</Text>
          {error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          {answer&&<View style={s.answer} accessibilityLiveRegion="polite">
            <Text style={s.tag}>✦ Помощник</Text>
            <Text selectable style={s.body}>{answer.reply}</Text>
            {answer.tools.length>0&&<Text style={s.steps}>{describeTools(answer.tools)}</Text>}
            {answer.sources.map(({title,url},index)=><Text key={index} accessibilityRole="link"
              onPress={()=>Linking.openURL(url)} style={s.link}>{title} ↗</Text>)}
          </View>}
        </View>)}
        {pending&&<Text accessibilityLiveRegion="polite" style={s.steps}>Обрабатываю запрос…</Text>}
      </ScrollView>
      {confirmation?<View>
        <Text style={s.tag}>{confirmation.text}</Text>
        <View style={s.nav}>
          <Pressable accessibilityRole="button" disabled={!confirmation.canConfirm} onPress={()=>submit(true)}>
            <Text style={[s.send,!confirmation.canConfirm&&s.dim]}>Подтвердить</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={()=>submit(false)}><Text style={s.link}>Отмена</Text></Pressable>
        </View>
      </View>:<View>
        <Text style={s.note}>{privacy}</Text>
        <View style={s.nav}>
          <TextInput ref={input} accessibilityLabel="Сообщение" value={draft} onChangeText={edit} style={s.input}
            maxLength={1000} multiline editable={!pending} placeholder="Ваш вопрос" placeholderTextColor="#53655e"/>
          <Pressable accessibilityRole="button" disabled={pending||!draft.trim()} onPress={()=>submit()}>
            <Text style={[s.send,(pending||!draft.trim())&&s.dim]}>Отправить</Text>
          </Pressable>
        </View>
      </View>}
    </>}
  </View>
}

const s=StyleSheet.create({
  chat:{flex:1,paddingHorizontal:18,paddingBottom:42},
  nav:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10,paddingVertical:6},
  heading:{fontSize:38,fontFamily:'serif',color:'#174939',marginVertical:10},
  accent:{fontStyle:'italic',color:'#b95026'},
  body:{fontSize:16,lineHeight:23,color:'#153f33',marginVertical:4},
  tag:{fontSize:15,fontWeight:'600',color:'#174939',marginVertical:5},
  note:{fontSize:13,color:'#53655e',marginTop:10},
  pill:{fontSize:15,color:'#174939',backgroundColor:'#e6ede6',borderRadius:20,padding:13,marginVertical:5},
  link:{fontSize:15,color:'#174939',textDecorationLine:'underline',paddingVertical:13},
  place:{flexDirection:'row',justifyContent:'space-between',backgroundColor:'white',borderRadius:18,paddingHorizontal:16,marginTop:8},
  exchange:{marginVertical:10},
  question:{alignSelf:'flex-end',maxWidth:'90%',fontSize:16,lineHeight:23,color:'white',backgroundColor:'#174939',padding:14,borderRadius:18,borderBottomRightRadius:4,marginBottom:12},
  answer:{backgroundColor:'white',borderRadius:18,padding:14},
  error:{color:'#9a3119',fontSize:16},
  steps:{color:'#9e4521',fontSize:14,marginTop:6},
  input:{flex:1,padding:12,borderRadius:18,backgroundColor:'white',borderColor:'#ccd6cc',borderWidth:1,color:'#153f33',fontSize:16,minHeight:50,maxHeight:100},
  send:{color:'white',fontWeight:'600',backgroundColor:'#174939',fontSize:15,borderRadius:24,padding:15},
  dim:{opacity:.5}
})
