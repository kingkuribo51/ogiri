const express = require('express')
const {Server} = require('socket.io')
const {randomInt,randomUUID} = require('node:crypto')
const {shuffle} = require('./shuffle')
const deck = require('./ai/deck.json')
const ai = require('./ai')
const fs = require('node:fs')
const originFile = require('node:path').join(__dirname,'public-origin.txt')
const publicOrigin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || (fs.existsSync(originFile) ? fs.readFileSync(originFile,'utf8').trim() : '')
const app = express()
app.set('trust proxy',1)
app.set('view engine','ejs')
app.use(express.static('public'))
app.get('/healthz',(_,res)=>res.status(200).send('ok'))
app.get('/',(_,res)=>res.render('index'))
const server = require('node:http').createServer(app)
const io = new Server(server,{maxHttpBufferSize:8192})
const rooms = new Map()
const online = p=>!!p.socket
function rowGuesses(r,row,i){
  return [
    ...r.players.filter(x=>x.id!==row.id).map(x=>[x.name,x.vote?.[i],false]),
    ...r.spectators.filter(x=>x.vote && x.id!==row.id).map(x=>[x.name+'（観戦）',x.vote[i],true])
  ]
}
function send(r){
  const {code,phase,host,round,total,end,card,rows,index}=r
  const players=r.players.map(p=>({id:p.id,name:p.name,score:p.score,bonus:p.bonus,online:online(p),
    done:phase==='write'?!!p.answer:phase==='guess'?!!p.vote:false}))
  const spectators=r.spectators.filter(online).map(x=>x.name)
  const specBusy=r.spectators.some(x=>online(x)&&x.busy)
  const extras=r.spectators.filter(x=>x.answer).map(x=>({id:x.id,name:x.name}))
  const recipients=[...r.players.map(p=>({p,spectator:false})),...r.spectators.map(p=>({p,spectator:true}))]
  for(const {p,spectator} of recipients){
    if(!p.socket) continue
    const myDone=phase==='write'?!!p.answer:phase==='guess'?!!p.vote:false
    const state={code,phase,host,round,total,useAi:r.useAi,skipAi:!!r.skipAi,aiError:r.aiError||null,players,spectators,specBusy,extras,spectator,me:p.id,myDone,q:card?.q,left:end?end-Date.now():0}
    if(phase==='lobby' && publicOrigin) state.invite=new URL('/?room='+code,publicOrigin).href
    if(phase==='write') state.myAnswer=p.answer||''
    if(phase==='guess'){
      state.answers=rows.map(row=>row.text)
      state.authors=r.authors
      state.mine=rows.findIndex(row=>row.id===p.id)
    }
    if(phase==='show'){
      const row=rows[index]
      Object.assign(state,{index,row,count:rows.length,guesses:rowGuesses(r,row,index)})
      if(row.id==='best') state.credit={url:card.url,author:card.author}
    }
    if(phase==='summary'){
      state.results=rows.map((row,i)=>({
        id:row.id,
        text:row.text,
        guesses:rowGuesses(r,row,i),
        ...(row.id==='best'?{credit:{url:card.url,author:card.author}}:{})
      }))
    }
    p.socket.emit('state',state)
  }
}
function notifyRoom(r,msg){
  for(const x of [...r.players,...r.spectators]) x.socket?.emit('notice',msg)
}
function timed(r,phase,seconds,fn){
  clearTimeout(r.timer)
  r.phase=phase
  r.end=Date.now()+seconds*1000
  r.timer=setTimeout(()=>{fn(r);send(r)},seconds*1000).unref()
}
function start(r){
  r.card=r.cards[r.round++]
  r.ai=null
  r.failed=false
  r.aiError=null
  r.skipAi=!r.useAi
  for(const p of r.players){p.answer=null;p.vote=null}
  for(const s of r.spectators){s.answer=null;s.vote=null;s.busy=false}
  clearTimeout(r.timer)
  r.phase='write'
  r.end=0
  if(r.useAi) think(r)
}
function answersReady(r){
  return r.players.some(online) &&
    r.players.every(p=>p.answer || (!online(p) && !p.reconnectTimer)) &&
    !r.spectators.some(s=>online(s) && s.busy)
}
function votesReady(r){
  return r.players.every(x=>x.vote) && !r.spectators.some(s=>online(s) && s.busy)
}
let running=0
async function think(r){
  r.ai=null
  r.failed=false
  r.aiError=null
  if(running>=3){
    r.failed=true
    r.aiError=ai.classifyError(Error('同時生成上限'))
    if(r.phase==='waiting') r.phase='retry'
    send(r)
    return
  }
  running++
  try{
    const answer=await ai.generate(r.card.q)
    if(answer===r.card.best) throw Error('秀逸回答と重複')
    r.ai=answer
  }catch(error){
    console.error('AI回答の生成失敗:',error.message)
    r.failed=true
    r.aiError=ai.classifyError(error)
    if(['quota','auth'].includes(r.aiError.code) && r.phase==='write'){
      notifyRoom(r,r.aiError.title+'（提出後にAIなしで続行できます）')
    }
  }finally{
    running--
  }
  if(r.phase==='waiting'){
    guess(r)
    send(r)
  }else if(r.failed && r.phase==='write'){
    send(r)
  }
}
function guess(r){
  clearTimeout(r.timer)
  r.end=0
  const answeredSpecs=r.spectators.filter(s=>s.answer)
  if(!r.skipAi){
    const dup=r.ai && (r.players.some(p=>p.answer===r.ai) || answeredSpecs.some(s=>s.answer===r.ai))
    if(!r.ai || dup){
      if(dup) r.aiError=ai.classifyError(Error('回答重複'))
      r.phase=r.failed||r.ai?'retry':'waiting'
      return
    }
  }
  for(const s of r.spectators){s.busy=false}
  const entrants=[...r.players.filter(p=>p.answer),...answeredSpecs]
  const base=r.skipAi?[{id:'best',text:r.card.best}]:[{id:'ai',text:r.ai},{id:'best',text:r.card.best}]
  r.rows=shuffle([...base,...entrants.map(p=>({id:p.id,text:p.answer}))])
  r.authors=[...(r.skipAi?[]:['ai']),'best',...entrants.map(p=>p.id)]
  timed(r,'guess',120,show)
}
function show(r){
  for(const s of r.spectators){s.busy=false}
  r.index=0
  reveal(r)
}
function advance(r){
  if(++r.index<r.rows.length) return reveal(r)
  clearTimeout(r.timer)
  r.end=0
  r.phase='summary'
}
function reveal(r){
  timed(r,'show',8,advance)
  const {id}=r.rows[r.index]
  const author=r.players.find(p=>p.id===id)
  for(const p of r.players){
    if(p.id===id || !p.vote) continue
    if(p.vote[r.index]===id) p.score+=100
    if(author && p.vote[r.index]==='best'){author.score+=100;author.bonus+=100}
  }
}
function lobby(r){
  r.phase='lobby'
  r.card=null
  r.round=0
  r.aiError=null
  r.skipAi=false
  r.players=r.players.filter(online)
  r.spectators=r.spectators.filter(online)
  for(const p of r.players){p.score=0;p.bonus=0;p.answer=null;p.vote=null}
  for(const s of r.spectators){s.answer=null;s.vote=null;s.busy=false}
}
io.on('connection',s=>{
  let r,p,isSpectator=false
  const fail=msg=>s.emit('notice',msg)
  s.on('enter',data=>{
    if(p || !data) return
    let room=rooms.get(data.code)
    let player
    let spectating=false
    if(data.token){
      player=room?.players.find(x=>x.token===data.token)
      if(!player){
        player=room?.spectators.find(x=>x.token===data.token)
        if(player) spectating=true
      }
      if(!player) return s.emit('expired')
      player.socket?.disconnect(true)
    }else if(data.spectate){
      if(!room) return fail('部屋番号を確認してください')
      if(room.spectators.length>=20) return fail('観戦席が満席です')
      const raw=typeof data.name==='string'?data.name.trim():''
      if(raw.length>12 || ['AI','秀逸回答'].includes(raw)) return fail('別の名前を入力してください')
      const taken=n=>room.players.some(x=>x.name===n)||room.spectators.some(x=>x.name===n)
      let name=raw
      if(name){
        if(taken(name)) return fail('その名前は使用中です')
      }else{
        name='観戦者'
        for(let n=2;taken(name);n++) name='観戦者'+n
      }
      player={name,id:randomUUID(),token:randomUUID(),answer:null,vote:null,busy:false}
      room.spectators.push(player)
      spectating=true
    }else{
      const name=typeof data.name==='string'?data.name.trim():''
      if(!name || name.length>12 || ['AI','秀逸回答'].includes(name)) return fail('別の名前を入力してください')
      if(data.create){
        if(rooms.size>=100) return fail('ただいま満席です')
        let code
        do{code=String(randomInt(100000,1000000))}while(rooms.has(code))
        room={code,players:[],spectators:[],total:3,useAi:true}
        lobby(room)
        rooms.set(code,room)
      }
      if(!room) return fail('部屋番号を確認してください')
      if(room.phase!=='lobby'||room.players.length>=8) return fail('開演中または満席です')
      if(room.players.some(x=>x.name===name)) return fail('その名前は使用中です')
      player={name,id:randomUUID(),token:randomUUID(),score:0,bonus:0}
      room.players.push(player)
      room.host??=player.id
    }
    r=room;p=player;isSpectator=spectating
    if(!isSpectator && !r.players.some(online)) r.host=p.id
    clearTimeout(p.reconnectTimer)
    p.reconnectTimer=null
    p.socket=s
    clearTimeout(r.expiry)
    s.emit('ticket',{code:r.code,token:p.token})
    send(r)
  })
  s.on('busy',data=>{
    if(!p || !isSpectator || !data || data.phase!==r.phase || data.round!==r.round) return
    if(!['write','guess'].includes(r.phase)) return
    const next=!!data.active && (r.phase==='write'?!p.answer:!p.vote)
    if(p.busy===next) return
    p.busy=next
    if(!p.busy){
      if(r.phase==='write' && answersReady(r)) guess(r)
      else if(r.phase==='guess' && votesReady(r)) show(r)
    }
    send(r)
  })
  s.on('play',data=>{
    if(!p || !data || data.phase!==r.phase || data.round!==r.round) return
    if(isSpectator){
      if(r.phase==='write' && typeof data.answer==='string'){
        const a=data.answer.trim()
        if(!a || a.length>60) return fail('1〜60文字で回答してください')
        const edited=!!p.answer
        p.answer=a
        p.busy=false
        if(answersReady(r)) guess(r)
        else if(edited) s.emit('notice','回答を修正しました')
        send(r)
        return
      }
      if(r.phase==='guess' && !p.vote){
        const v=data.vote
        const mine=r.rows.findIndex(row=>row.id===p.id)
        if(!Array.isArray(v)||v.length!==r.rows.length||new Set(v).size!==v.length||
          !v.every(id=>r.authors.includes(id))||(mine>=0&&v[mine]!==p.id)) return fail('全員を一度ずつ選んでください')
        p.vote=v
        p.busy=false
        if(votesReady(r)) show(r)
        send(r)
      }
      return
    }
    const host=p.id===r.host
    if(r.phase==='lobby' && host && [1,3,5].includes(data.total)){
      if(r.players.filter(online).length<2) return fail('2人以上で開演できます')
      lobby(r)
      r.total=data.total
      r.useAi=data.useAi!==false
      r.cards=shuffle(deck).slice(0,r.total)
      start(r)
    }else if(r.phase==='write' && typeof data.answer==='string'){
      const a=data.answer.trim()
      if(!a || a.length>60) return fail('1〜60文字で回答してください')
      const edited=!!p.answer
      p.answer=a
      if(answersReady(r)) guess(r)
      else if(edited) s.emit('notice','回答を修正しました')
    }else if(r.phase==='retry' && host){
      if(data.skipAi){
        r.skipAi=true
        r.aiError=null
        guess(r)
      }else{
        r.skipAi=false
        r.phase='waiting'
        think(r)
      }
    }else if(r.phase==='guess' && !p.vote){
      const v=data.vote
      const mine=r.rows.findIndex(row=>row.id===p.id)
      if(!Array.isArray(v)||v.length!==r.rows.length||new Set(v).size!==v.length||
        !v.every(id=>r.authors.includes(id))||(mine>=0&&v[mine]!==p.id)) return fail('全員を一度ずつ選んでください')
      p.vote=v
      if(votesReady(r)) show(r)
    }else if(host && r.phase==='summary'){
      if(r.round<r.total) start(r)
      else{r.end=0;r.phase='end'}
    }else if(host && r.phase==='end') lobby(r)
    else return
    send(r)
  })
  s.on('disconnect',()=>{
    if(!p||p.socket!==s) return
    p.socket=null
    if(isSpectator){
      p.busy=false
      if(r.phase==='write' && answersReady(r)) guess(r)
      else if(r.phase==='guess' && votesReady(r)) show(r)
      setTimeout(()=>{
        if(!p.socket){
          r.spectators=r.spectators.filter(x=>x!==p)
          send(r)
        }
      },15000).unref()
      if(!r.players.some(online) && !r.spectators.some(online))
        r.expiry=setTimeout(()=>{clearTimeout(r.timer);rooms.delete(r.code)},600000).unref()
      send(r)
      return
    }
    if(r.phase==='write'){
      p.reconnectTimer=setTimeout(()=>{
        p.reconnectTimer=null
        if(r.phase==='write' && answersReady(r)){
          guess(r)
          send(r)
        }
      },30000).unref()
    }
    if(r.phase==='lobby') setTimeout(()=>{
      if(!p.socket && r.phase==='lobby' && r.players.some(online)){
        r.players=r.players.filter(x=>x!==p)
        send(r)
      }
    },15000).unref()
    const next=r.players.find(online)
    if(!next && !r.spectators.some(online)) r.expiry=setTimeout(()=>{clearTimeout(r.timer);rooms.delete(r.code)},600000).unref()
    else if(next && p.id===r.host) r.host=next.id
    send(r)
  })
})
if(require.main===module){
  const stats=ai.getCorpusStats()
  server.listen(process.env.PORT||3189,process.env.HOST||'0.0.0.0',()=>
    console.log('開演準備完了',server.address(),deck.length+'問','模範解答'+stats.answers+'件',ai.getMode()))
  process.on('SIGTERM',()=>server.close(()=>process.exit(0)))
}
module.exports=io
