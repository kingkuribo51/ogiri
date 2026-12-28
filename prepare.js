const fs = require('node:fs')
const cheerio = require('cheerio')

const HEADERS = {'User-Agent':'Mozilla/5.0 (compatible; daregiri-corpus-builder/1.0)'}

async function fetchText(url,timeoutMs=25000){
  const res = await fetch(url,{signal:AbortSignal.timeout(timeoutMs),headers:HEADERS})
  if(!res.ok) throw Error('HTTP '+res.status)
  return res.text()
}

function cleanLine(s){
  return String(s || '').replace(/\s+/g,' ').trim()
}

function isValidPair(q,a){
  if(!q || !a) return false
  if(q.length>120 || a.length>60) return false
  if(/画像|写真|イラスト/.test(q)) return false
  return true
}

async function fetchChinsukou(){
  const source = 'https://chinsukoustudy.com/og-top/og-highpoint/'
  const html = await fetchText(source,45000)
  const $ = cheerio.load(html)
  const deckMap = new Map()
  const pairs = []
  $('a.childPage_list_box').each((_,el)=>{
    const link = $(el)
    const q = cleanLine(link.find('h3').text().replace(/^【お題】\d+本目\s*/,''))
    const best = cleanLine(link.find('b').text())
    const body = link.find('.childPage_list_body').text()
    const author = body.match(/\(回答者：(.+?)\)偏差値/)?.[1]?.trim()
    const score = Number(body.match(/偏差値[:：]\s*([0-9.]+)/)?.[1] || 0)
    const href = link.attr('href')
    if(!isValidPair(q,best)) return

    pairs.push({q,a:best,score,source:'chinsukou'})

    if(!author || q.length>70 || !/^\/og-top\/og-result\?id=\d+$/.test(href)) return
    const prev = deckMap.get(q)
    if(!prev || score>prev.score){
      deckMap.set(q,{q,best,author,url:new URL(href,source).href,score})
    }
  })
  const deck = [...deckMap.values()].map(({q,best,author,url})=>({q,best,author,url}))
  return {deck,pairs}
}

async function fetchOogiriTaro(){
  const html = await fetchText('https://oogiri-taro.com/bestanswers',20000)
  const $ = cheerio.load(html)
  const raw = $('questionsandanswers-component').attr(':answers-data')
  if(!raw) return []
  const arr = JSON.parse(raw)
  const pairs = []
  for(const item of arr){
    const qObj = item?.question
    if(!qObj || qObj.question_type !== 1 || !qObj.content) continue
    const q = cleanLine([qObj.preface,qObj.content].filter(Boolean).join(' '))
    const a = cleanLine(item.content)
    const score = Number(item.n_of_votes_obtained || 0)
    if(!isValidPair(q,a)) continue
    pairs.push({q,a,score,source:'oogiri-taro'})
  }
  return pairs
}

async function fetchBokelife(maxRounds=30,topPerRound=5){
  const topHtml = await fetchText('https://bokelife.revinx.net/',20000)
  const $top = cheerio.load(topHtml)
  const ids = [...new Set(
    $top('a[href^="/result/"]').map((_,el)=>{
      const m = ($top(el).attr('href')||'').match(/^\/result\/(\d+)$/)
      return m ? Number(m[1]) : 0
    }).get().filter(Boolean)
  )].sort((a,b)=>b-a)
  if(!ids.length) return []

  const latest = ids[0]
  const targets = []
  for(let i=0;i<maxRounds && latest-i>0;i++) targets.push(latest-i)

  const pairs = []
  const concurrency = 4
  let idx = 0
  async function worker(){
    while(idx < targets.length){
      const id = targets[idx++]
      try{
        const html = await fetchText('https://bokelife.revinx.net/result/'+id,15000)
        const $ = cheerio.load(html)
        if($('.odai_content img').length > 0) continue
        const q = cleanLine($('.odai_text').first().text())
        if(!q || /画像|写真|イラスト/.test(q)) continue
        let taken = 0
        $('.content_right').each((_,el)=>{
          if(taken >= topPerRound) return false
          const a = cleanLine($(el).text())
          if(!isValidPair(q,a)) return
          const ptsText = $(el).closest('.boke_content, .content, div').parent().find('.point span').first().text()
          const score = Number(ptsText || (topPerRound - taken))
          pairs.push({q,a,score,source:'bokelife'})
          taken++
        })
      }catch{}
    }
  }
  await Promise.all(Array.from({length:concurrency},worker))
  return pairs
}

async function fetchHitoboke(maxPages=5){
  const pairs = []
  for(let page=1;page<=maxPages;page++){
    const url = `https://hitoboke.com/discover?odaiType=text&authorKind=human&sort=likes&page=${page}`
    const html = await fetchText(url,20000)
    const $ = cheerio.load(html)
    const cards = $('a[href^="/boke/"]')
    if(!cards.length) break
    cards.each((_,el)=>{
      const q = cleanLine($(el).find('h3').first().text())
      const a = cleanLine($(el).find('p').first().text())
      if(!isValidPair(q,a)) return
      pairs.push({q,a,score:maxPages-page+1,source:'hitoboke'})
    })
  }
  return pairs
}

async function safeCollect(name,fn){
  try{
    const pairs = await fn()
    console.log(`[${name}] 取得: ${pairs.length}件`)
    return pairs
  }catch(err){
    console.warn(`[${name}] 取得スキップ:`,err.message)
    return []
  }
}

function groupByQuestion(pairs){
  const map = new Map()
  for(const {q,a,score,source} of pairs){
    let entry = map.get(q)
    if(!entry){
      entry = {q,source,items:[],maxScore:0}
      map.set(q,entry)
    }
    if(!entry.items.some(x=>x.text===a)){
      entry.items.push({text:a,score})
      if(score>entry.maxScore) entry.maxScore=score
    }
  }
  return [...map.values()]
    .sort((a,b)=>b.maxScore-a.maxScore)
    .map(({q,source,items,maxScore})=>({
      q,
      source,
      maxScore,
      answers:items.sort((a,b)=>b.score-a.score).map(x=>x.text)
    }))
}

async function prepare(){
  fs.mkdirSync('ai',{recursive:true})

  const [chinsukou, taroPairs, bokelifePairs, hitobokePairs] = await Promise.all([
    fetchChinsukou(),
    safeCollect('大喜利たろう',fetchOogiriTaro),
    safeCollect('ネタボケライフ',()=>fetchBokelife(30,5)),
    safeCollect('ヒトボケ',()=>fetchHitoboke(5))
  ])

  console.log(`[ちんすこう大喜利] お題: ${chinsukou.deck.length}問 / 優秀回答: ${chinsukou.pairs.length}件`)
  if(chinsukou.deck.length<12) throw Error('掲載形式を確認してください')

  // 外部サイトの模範解答を先頭に配置（出題デッキと重複しないため、Gemini暗黙キャッシュの先頭ヒット率が安定する）
  const externalCorpus = [
    ...groupByQuestion(taroPairs),
    ...groupByQuestion(bokelifePairs),
    ...groupByQuestion(hitobokePairs)
  ]
  const chinsukouCorpus = groupByQuestion(chinsukou.pairs)

  // お題の重複を避けて結合
  const seen = new Set()
  const corpus = []
  for(const entry of [...externalCorpus,...chinsukouCorpus]){
    if(seen.has(entry.q)) continue
    seen.add(entry.q)
    corpus.push(entry)
  }

  const totalAnswers = corpus.reduce((sum,x)=>sum+x.answers.length,0)
  fs.writeFileSync('ai/deck.new.json',JSON.stringify(chinsukou.deck,null,2))
  fs.renameSync('ai/deck.new.json','ai/deck.json')
  fs.writeFileSync('ai/corpus.new.json',JSON.stringify(corpus,null,2))
  fs.renameSync('ai/corpus.new.json','ai/corpus.json')
  console.log(`準備完了: 出題${chinsukou.deck.length}問 / 模範解答${totalAnswers}件（${corpus.length}お題）`)
}

prepare().catch(e=>{console.error(e.message);process.exitCode=1})
