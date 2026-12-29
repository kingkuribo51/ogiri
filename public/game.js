const $=id=>document.getElementById(id)
const socket=io()
const form=$('join')
const code=form.elements.code
const nickname=form.elements.nickname
const spectate=form.elements.spectate
const urlCode=new URLSearchParams(location.search).get('room')
let joining=false,state,deadline,noticeTimer,audioCtx,warned=false
function unlockAudio(){
  const AC=window.AudioContext||window.webkitAudioContext
  if(!AC) return
  if(!audioCtx) audioCtx=new AC()
  if(audioCtx.state==='suspended') audioCtx.resume().catch(()=>{})
}
document.addEventListener('pointerdown',unlockAudio,{passive:true})
document.addEventListener('keydown',unlockAudio,{passive:true})
function warnSound(){
  try{
    unlockAudio()
    if(!audioCtx) return
    const now=audioCtx.currentTime
    for(const offset of [0,0.22,0.44]){
      const osc=audioCtx.createOscillator()
      const gain=audioCtx.createGain()
      osc.type='triangle'
      osc.frequency.setValueAtTime(880,now+offset)
      gain.gain.setValueAtTime(0.001,now+offset)
      gain.gain.exponentialRampToValueAtTime(0.18,now+offset+0.02)
      gain.gain.exponentialRampToValueAtTime(0.001,now+offset+0.16)
      osc.connect(gain)
      gain.connect(audioCtx.destination)
      osc.start(now+offset)
      osc.stop(now+offset+0.17)
    }
  }catch{}
}
function syncJoin(){
  const spec=joining && spectate.checked
  nickname.required=!spec
  $('primary').textContent=joining?(spec?'この部屋を観戦する':'この部屋に入る'):'部屋をつくる'
}
function mode(value){
  joining=value
  $('codeBox').hidden=!value
  code.disabled=!value
  code.required=value
  spectate.disabled=!value
  if(!value) spectate.checked=false
  $('switch').textContent=value?'新しく部屋をつくる':'部屋番号で参加する'
  syncJoin()
}
code.value=urlCode||''
mode(!!urlCode)
spectate.onchange=syncJoin
$('switch').onclick=()=>mode(!joining)
$('rules').onclick=()=>document.querySelector('dialog').showModal()
function notice(text){
  $('notice').textContent=text
  clearTimeout(noticeTimer)
  noticeTimer=setTimeout(()=>$('notice').textContent='',4200)
}
socket.on('connect',()=>{
  const ticket=JSON.parse(sessionStorage.ticket||'null')
  if(ticket && ticket.code===urlCode) socket.emit('enter',ticket)
  else if(state && ticket) socket.emit('enter',ticket)
})
socket.on('expired',()=>{sessionStorage.removeItem('ticket');if(state) location.reload();else notice('入室し直してください')})
socket.on('disconnect',reason=>{
  if(reason==='io server disconnect'){sessionStorage.removeItem('ticket');location.href='/'}
  else notice('接続が切れました。再接続中です')
})
socket.on('notice',notice)
socket.on('ticket',ticket=>{
  sessionStorage.ticket=JSON.stringify(ticket)
  history.replaceState(null,'','/?room='+ticket.code)
})
form.onsubmit=e=>{
  e.preventDefault()
  socket.emit('enter',{create:!joining,name:nickname.value,code:code.value,spectate:joining&&spectate.checked})
}
function play(extra={}){
  const {phase,round,index}=state
  socket.emit('play',{phase,round,index,...extra})
}
function tick(){
  const sec=deadline?Math.max(0,Math.ceil((deadline-Date.now())/1000)):0
  $('clock').textContent=deadline?'残り '+sec+' 秒':''
  if(state?.phase==='guess' && !state.myDone && !warned && sec>0 && sec<=30){
    warned=true
    warnSound()
  }
}
setInterval(tick,250)
function esc(text){
  const span=document.createElement('span')
  span.textContent=text
  return span.innerHTML
}
socket.on('state',s=>{
  const {me,host,phase,players,round,total,spectator,spectators=[],extras=[]}=s
  const name=id=>id==='ai'?'AI':id==='best'?'秀逸回答':esc(players.find(p=>p.id===id)?.name||extras.find(x=>x.id===id)?.name||'未提出')
  const guessLine=(rowId,[n,id,isSpec],cls)=>
    '<div class="'+cls+'">'+esc(n)+' → '+name(id)+(isSpec?(id===rowId?'　◎ 正解':''):(id===rowId?'　◎ +100点':id==='best'&&players.some(p=>p.id===rowId)?'　作者に+100点':''))+'</div>'
  const old=state
  if(phase!=='guess' || !old || old.phase!=='guess' || old.round!==round) warned=false
  state=s
  $('entry').hidden=true
  $('game').hidden=false
  deadline=['guess','show'].includes(phase)?Date.now()+s.left:0
  tick()
  $('room').textContent='部屋 '+s.code+(round?'　 第 '+round+' / '+total+' 席':'')+(round&&s.skipAi?'　【AIなし】':'')+(spectator?'　【観戦中】':'')
  $('progress').innerHTML=players.map(p=>'<span>'+(!p.online?'離席 ':p.done?'✓ ':'')+name(p.id)+(p.id===me?'（自分）':'')+'　'+p.score+'点</span>').join('')+
    (spectators.length?'<span class="spec">観戦 '+spectators.length+'人'+(s.specBusy?'（入力中）':'')+'</span>':'')
  const alertEl=$('aiAlert')
  if(phase==='write' && s.aiError && ['quota','auth'].includes(s.aiError.code)){
    alertEl.hidden=false
    alertEl.innerHTML='<b>'+esc(s.aiError.title)+'</b><br>'+esc(s.aiError.detail)
  }else{
    alertEl.hidden=true
    alertEl.textContent=''
  }
  if(old && old.phase===phase && old.round===round && ['write','guess'].includes(phase) &&
    old.myDone===s.myDone) return
  const board=$('board')
  const button=label=>!spectator && host===me?'<button id="next">'+label+'</button>':'<p>席亭の進行をお待ちください</p>'
  const question='<div class="tag">お 題</div><h2>'+esc(s.q)+'</h2>'
  if(phase==='lobby'){
    const count=players.filter(p=>p.online).length
    const chosen=$('total')?.value||total
    const chosenAi=$('aiMode')?.value||(s.useAi===false?'0':'1')
    board.innerHTML='<div class="tag">'+(spectator?'観 戦 中':'開 演 前')+'</div><h2>部屋番号　'+s.code+'</h2><input readonly aria-label="招待リンク" id="link"><button class="outline" id="copy">招待リンクをコピー</button><h3>参加者　'+count+' / 8人</h3>'+
      players.map(p=>'<div class="line">'+name(p.id)+(p.id===host?'　席亭':'')+(p.online?'':'　離席中')+'</div>').join('')+
      (spectators.length?'<h3>観戦者　'+spectators.length+'人</h3><div class="line">'+spectators.map(esc).join('、')+'</div>':'')+
      (!spectator && host===me?'<label>お題の数<select id="total"><option>1</option><option>3</option><option>5</option></select></label><label>モード<select id="aiMode"><option value="1">AIあり（模範解答＋AI＋みんな）</option><option value="0">AIなし（模範解答＋みんなのみ）</option></select></label>':'')+button(count<2?'2人から開演できます':'開演する')
    $('link').value=s.invite||location.href
    $('copy').onclick=async()=>{
      try{await navigator.clipboard.writeText($('link').value);notice('コピーしました')}
      catch{$('link').select();notice('選択したリンクをコピーしてください')}
    }
    if(!spectator && host===me){
      $('total').value=chosen
      $('aiMode').value=chosenAi
      $('next').disabled=count<2
      $('next').onclick=()=>play({total:Number($('total').value),useAi:$('aiMode').value==='1'})
    }
    return
  }
  if(phase==='waiting'){
    board.innerHTML=question+'<h3>AIが答えを考えています…</h3><p>答えがそろうと、120秒の予想タイムが始まります。</p>'
  }else if(phase==='retry'){
    const errTitle=s.aiError?.title||'AIの答えを用意できませんでした'
    const errDetail=s.aiError?.detail||'回答の重複または生成エラーがありました。皆さんの回答はそのままです。'
    board.innerHTML=question+'<div class="alert"><h3>'+esc(errTitle)+'</h3><p>'+esc(errDetail)+'</p></div>'+
      (!spectator && host===me?'<button id="next">AIにもう一度考えてもらう</button><button id="skipAi" class="outline">AIなしでこのまま予想へ進む</button>':'<p>席亭の選択をお待ちください</p>')
    if($('skipAi')) $('skipAi').onclick=()=>play({skipAi:true})
  }else if(phase==='write'){
    board.innerHTML=question+(s.myDone?'<h3>提出しました</h3><p>ほかの参加者を待っています（待機中は回答を修正できます）</p>':spectator?'<p>観戦中：思いついたら任意で回答できます（未回答でも進行します）</p>':'')+
      '<textarea id="answer" maxlength="60" placeholder="ここに一言（60文字まで）"></textarea><button id="submit">'+(s.myDone?'回答を修正する':'回答を出す')+'</button>'
    const area=$('answer')
    area.value=s.myAnswer||''
    if(spectator && !s.myDone){
      let busySent=false
      area.oninput=()=>{
        const active=area.value.trim().length>0
        if(active!==busySent){busySent=active;socket.emit('busy',{phase:'write',round,active})}
      }
    }
    $('submit').onclick=()=>play({answer:area.value})
  }else if(phase==='guess'&&s.myDone){
    board.innerHTML=question+'<h3>予想を提出しました</h3><p>ほかの参加者を待っています</p>'
  }else if(phase==='guess'){
    board.innerHTML=question+'<h3>誰の答え？</h3>'+s.answers.map((a,i)=>
      '<div class="line"><b>'+String.fromCharCode(65+i)+'　'+esc(a)+'</b><select aria-label="回答者 '+(i+1)+'" '+(i===s.mine?'disabled><option value="'+me+'">自分</option>':'><option value="">回答者を選ぶ</option>'+s.authors.filter(id=>id!==me).map(id=>'<option value="'+id+'">'+name(id)+'</option>').join(''))+'</select></div>').join('')+'<button id="submit">予想を確定する</button>'
    const selects=[...board.querySelectorAll('select')]
    let busySent=false
    for(const select of selects) select.onchange=()=>{
      for(const other of selects) if(other!==select && other.value===select.value) other.value=''
      if(spectator){
        const active=selects.some(el=>!el.disabled && el.value!=='')
        if(active!==busySent){busySent=active;socket.emit('busy',{phase:'guess',round,active})}
      }
    }
    $('submit').onclick=()=>play({vote:selects.map(el=>el.value)})
  }else if(phase==='show'){
    board.innerHTML=question+'<p>正解発表　'+(s.index+1)+' / '+s.count+'</p><h2 class="flip">'+esc(s.row.text)+'</h2><h3>正解　'+name(s.row.id)+'</h3>'+
      (s.credit?'<a target="_blank" rel="noopener" href="'+s.credit.url+'">ちんすこう大喜利 ／ '+esc(s.credit.author)+' さん</a>':'')+
      s.guesses.map(g=>guessLine(s.row.id,g,'line')).join('')+
      '<p>まもなく'+(s.index+1<s.count?'次の答え':'一覧表示')+'に進みます</p>'
  }else if(phase==='summary'){
    board.innerHTML=question+'<h3>正解発表（一覧）</h3>'+s.results.map((r,i)=>
      '<div class="result"><div class="result-head"><span class="badge">'+String.fromCharCode(65+i)+'</span><b>'+esc(r.text)+'</b></div>'+
      '<div class="result-author">正解　<b>'+name(r.id)+'</b>'+
      (r.credit?' <a target="_blank" rel="noopener" href="'+r.credit.url+'">ちんすこう大喜利 ／ '+esc(r.credit.author)+' さん</a>':'')+'</div>'+
      r.guesses.map(g=>guessLine(r.id,g,'guess-line')).join('')+
      '</div>').join('')+button(round===total?'最終結果を見る':'次のお題へ')
  }else{
    const ranking=[...players].sort((a,b)=>b.score-a.score)
    board.innerHTML='<div class="tag">千秋楽</div><h2>最終結果</h2>'+ranking.map(p=>'<div class="line"><b>'+ (ranking.findIndex(x=>x.score===p.score)+1)+'位　'+name(p.id)+'　'+p.score+'点</b><br>正解 '+(p.score-p.bonus)+'点 ／ 秀逸ボーナス '+p.bonus+'点</div>').join('')+button('もう一度遊ぶ')
  }
  if($('next')) $('next').onclick=()=>play()
  window.scrollTo(0,0)
})
