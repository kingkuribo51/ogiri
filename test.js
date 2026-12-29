const assert=require('node:assert/strict')
const io=require('./server')
const {io:client}=require('socket.io-client')
const {once}=require('node:events')
const sockets=[]
const ai=require('./ai')
const real=process.argv.includes('--live')
let generated,release,forceError=null,aiCalls=0
const generate=ai.generate
ai.generate=async q=>{
  aiCalls++
  if(forceError){
    const err=forceError
    forceError=null
    throw err
  }
  if(real) return generated=await generate(q)
  await new Promise(resolve=>{release=resolve})
  return generated='今回の新しい回答'
}
const timeout=setTimeout(()=>{throw Error('timeout')},real?150000:65000)
async function run(){
  io.httpServer.listen(0,'127.0.0.1')
  await once(io.httpServer,'listening')
  const url='http://127.0.0.1:'+io.httpServer.address().port
  const html=await (await fetch(url)).text()
  assert(html.includes('誰喜利'))
  assert.equal((await fetch(url+'/healthz')).status,200)
  assert.equal((await fetch(url+'/ai/deck.json')).status,404)
  const deckData=require('./ai/deck.json')
  const stats=ai.getCorpusStats()
  assert(stats.answers>=1000,'模範解答コーパスが読み込まれていません')
  assert(Object.keys(stats.sources).length>=2,'複数サイトの模範解答が読み込まれていません')
  const sysPrompt=ai.buildSystemInstruction(deckData[0].q)
  assert(!sysPrompt.includes('お題: '+deckData[0].q+' =>'),'出題中のお題が参考データに含まれています')
  assert(sysPrompt.includes('お題: '+deckData[1].q+' =>'),'他の模範解答が参考データに含まれていません')
  const compactPrompt=ai.buildSystemInstruction(deckData[0].q,50)
  assert(compactPrompt.includes('参考データ 50件'))
  async function enter(data){
    const s=client(url)
    sockets.push(s)
    s.on('ticket',t=>s.ticket=t)
    s.on('state',x=>s.view=x)
    s.emit('enter',data)
    await once(s,'state')
    return s
  }
  const a=await enter({name:'A',create:true})
  const code=a.ticket.code
  const wait=async(s,match)=>{
    while(!match(s.view)) await once(s,'state')
  }
  const soloNotice=once(a,'notice')
  a.emit('play',{round:0,phase:'lobby',total:1})
  assert.equal((await soloNotice)[0],'2人以上で開演できます')
  const spec=await enter({name:'観戦太郎',code,spectate:true})
  assert.equal(spec.view.spectator,true)
  assert.deepEqual(spec.view.spectators,['観戦太郎'])
  const soloWithSpec=once(a,'notice')
  a.emit('play',{round:0,phase:'lobby',total:1})
  assert.equal((await soloWithSpec)[0],'2人以上で開演できます')
  let b=await enter({name:'B',code})
  if(!real){
    const callsBefore=aiCalls
    const d=await enter({name:'D',create:true})
    const e=await enter({name:'E',code:d.ticket.code})
    d.emit('play',{round:0,phase:'lobby',total:1,useAi:false})
    await wait(e,x=>x.phase==='write')
    assert.equal(aiCalls,callsBefore,'AIなしモードではAPIを呼ばない')
    d.emit('play',{round:1,phase:'write',answer:'Dのボケ'})
    e.emit('play',{round:1,phase:'write',answer:'Eのボケ'})
    await Promise.all([d,e].map(s=>wait(s,x=>x.phase==='guess')))
    assert.equal(d.view.answers.length,3)
    assert(!d.view.authors.includes('ai'))
    assert.equal(d.view.skipAi,true)
    d.disconnect();e.disconnect()

    const f=await enter({name:'F',create:true})
    const g=await enter({name:'G',code:f.ticket.code})
    forceError=Object.assign(Error('429 RESOURCE_EXHAUSTED quota exceeded'),{status:429})
    const quotaNotice=once(f,'notice')
    f.emit('play',{round:0,phase:'lobby',total:1,useAi:true})
    await wait(g,x=>x.phase==='write')
    assert((await quotaNotice)[0].includes('利用上限'))
    f.emit('play',{round:1,phase:'write',answer:'Fのボケ'})
    g.emit('play',{round:1,phase:'write',answer:'Gのボケ'})
    await wait(f,x=>x.phase==='retry')
    assert.equal(f.view.aiError?.code,'quota')
    f.emit('play',{round:1,phase:'retry',skipAi:true})
    await Promise.all([f,g].map(s=>wait(s,x=>x.phase==='guess')))
    assert.equal(f.view.answers.length,3)
    assert(!f.view.authors.includes('ai'))
    assert(f.view.answers.includes('Fのボケ') && f.view.answers.includes('Gのボケ'))
    f.disconnect();g.disconnect()
  }
  const c=await enter({name:'C',code})
  a.emit('play',{round:0,phase:'lobby',total:1})
  await Promise.all([c,spec].map(s=>wait(s,x=>x.phase==='write')))
  assert.equal(c.view.left,0)
  const lateSpec=await enter({name:'',code,spectate:true})
  assert.equal(lateSpec.view.phase,'write')
  assert.equal(lateSpec.view.spectator,true)
  assert.deepEqual(lateSpec.view.spectators,['観戦太郎','観戦者'])
  b.disconnect()
  b=await enter(b.ticket)
  const group=[a,b,c]
  a.emit('play',{round:1,phase:'write',answer:'回答0の仮'})
  await wait(a,x=>x.myDone && x.myAnswer==='回答0の仮')
  const editNotice=once(a,'notice')
  a.emit('play',{round:1,phase:'write',answer:'回答0'})
  assert.equal((await editNotice)[0],'回答を修正しました')
  await wait(a,x=>x.myAnswer==='回答0')
  spec.emit('busy',{phase:'write',round:1,active:true})
  await wait(a,x=>x.specBusy===true)
  b.emit('play',{round:1,phase:'write',answer:'回答1'})
  c.emit('play',{round:1,phase:'write',answer:'回答2'})
  await wait(a,x=>x.players.every(p=>p.done))
  assert.equal(a.view.phase,'write')
  spec.emit('play',{round:1,phase:'write',answer:'観戦ボケ'})
  if(!real){
    await wait(a,x=>x.phase==='waiting')
    assert.equal(a.view.left,0)
    assert(!a.view.answers)
    release()
  }
  await Promise.all([...group,spec,lateSpec].map(s=>wait(s,x=>x.phase==='guess')))
  assert(a.view.left>115000 && a.view.left<=120000)
  assert.deepEqual(spec.view.answers,a.view.answers)
  assert.deepEqual(spec.view.authors,a.view.authors)
  assert.equal(a.view.answers.length,6)
  assert.equal(spec.view.answers[spec.view.mine],'観戦ボケ')
  assert.equal(lateSpec.view.mine,-1)
  assert(!spec.view.results)
  const card=require('./ai/deck.json').find(y=>y.q===a.view.q)
  spec.emit('busy',{phase:'guess',round:1,active:true})
  await wait(a,x=>x.specBusy===true)
  for(const s of group){
    const x=s.view
    assert.deepEqual(x.answers,a.view.answers)
    assert.equal(x.answers.length,6)
    assert(!x.rows&&!x.card&&!x.credit)
    assert.equal(x.answers[x.mine],'回答'+group.indexOf(s))
    assert(x.answers.includes(generated))
    assert(x.answers.includes('観戦ボケ'))
    const vote=x.answers.map(t=>t===card.best?'best':t===generated?'ai':t==='観戦ボケ'?spec.view.me:group[Number(t.at(-1))].view.me)
    if(s===b){
      const k=vote.indexOf('best'),j=vote.indexOf(a.view.me)
      vote[k]=a.view.me;vote[j]='best'
    }
    s.emit('play',{round:1,phase:'guess',vote})
  }
  await wait(a,x=>x.players.every(p=>p.done))
  assert.equal(a.view.phase,'guess')
  const specVote=spec.view.answers.map(t=>t===card.best?'best':t===generated?'ai':t==='観戦ボケ'?spec.view.me:group[Number(t.at(-1))].view.me)
  spec.emit('play',{round:1,phase:'guess',vote:specVote})
  const began=Date.now()
  for(let i=0;i<6;i++){
    await Promise.all([...group,spec].map(s=>wait(s,x=>x.phase==='show'&&x.index===i)))
    assert(a.view.left>0 && a.view.left<=8000)
    assert(group.every(s=>s.view.row.id===a.view.row.id))
    if(a.view.row.id!==spec.view.me) assert(a.view.guesses.some(([n,,isSpec])=>n==='観戦太郎（観戦）'&&isSpec===true))
  }
  await Promise.all([...group,spec,lateSpec].map(s=>wait(s,x=>x.phase==='summary')))
  assert(Date.now()-began>=47500)
  assert.equal(a.view.left,0)
  assert.equal(a.view.results.length,6)
  assert.deepEqual(spec.view.results,a.view.results)
  assert.deepEqual(a.view.players.map(x=>x.score),[600,300,500])
  spec.emit('play',{round:1,phase:'summary'})
  a.emit('play',{round:1,phase:'summary'})
  await Promise.all([a,c,spec].map(s=>wait(s,x=>x.phase==='end')))
  a.disconnect()
  await wait(b,x=>x.host===b.view.me)
  b.emit('play',{round:1,phase:'end'})
  await Promise.all([c,spec].map(s=>wait(s,x=>x.phase==='lobby')))
  console.log('OK: 2+ players, edit-while-waiting, optional spectator answer & busy-hold, slideshow -> summary list, scoring, host transfer, replay')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  clearTimeout(timeout)
  sockets.forEach(s=>s.disconnect())
  io.close()
})
