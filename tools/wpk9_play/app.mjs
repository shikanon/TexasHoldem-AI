const $=k=>document.getElementById(k)
const assign=(k,s)=>{$(k).innerHTML=s}
const say=(k,s)=>{$(k).textContent=s}
const fmt=x=>new Intl.NumberFormat('zh-Hans',{maximumFractionDigits:2}).format(x)
const signed=(x,scale=1)=>x===0?'0':(x<0?'−':'+')+fmt(Math.abs(x)/scale)
const tone=x=>x>0?'plus':x<0?'loss':''
const rounds=['翻前','翻牌','转牌','河牌']
const pos=['BTN','SB','BB','UTG','UTG+1','MP','LJ','HJ','CO']
const categories=['高牌','一对','两对','三条','顺子','同花','葫芦','四条','同花顺']
const profiles=['见翻牌收费','每手收费','满 100 收 100']
const contextNames={context1:'V1 局面先验',context2:'V2 动态修正',context3:'V3 多人推演',
  guard4:'V4 变招应对',response5:'V5 翻前应对',focus6:'V6 重点复核',selective7:'V7 选择性应对'}
const contextInfo={
  context1:'根据位置、跟注代价和前面的跟注与加注，估计相似局面下的常见应对。',
  context2:'在 V1 的局面预测上，根据各人的公开历史和变招迹象修正行动概率。',
  context3:'在 V2 基础上，翻后多人底池还会推演对手偏弃、偏跟或偏加注时的风险。',
  guard4:'沿用原渐进组合。翻后至少三人仍在局时，结合变招迹象、个人预测和独立推演的净增益决定是否混入 V2。',
  response5:'翻前按每人的实际行动机会保留变招信号，根据仍在局的对手及预测可信度混入 V2。翻后沿用 V4。',
  focus6:'翻前对照稳定桌的历史分布，结合加注、跟注和筹码筛选最值得关注的对手。另做推演，扣除估计误差后仍有增益才调整。翻后沿用 V4。',
  selective7:'翻前逐席对照稳定桌的历史分布。仍在局的对手中有人出现明显变招迹象时，根据最强信号直接调整 V2 的混合比例。翻后沿用 V4。'}
const profileNames={bayes:'贝叶斯观察',adaptive:'动态贝叶斯',hybrid:'渐进贝叶斯',recalibrated:'概率校准',
  trained:'后台学习',offline:'后台学习＋动作限制',fulltrain:'全量后台学习',...contextNames}
const personal=style=>Object.hasOwn(profileNames,style)
const lineups={static:'静态桌',heads:'单挑观察桌',field:'全桌观察桌',fusion:'渐进组合桌',balance:'河牌防守组合桌',mixed:'混合桌',round:'九种策略同桌',population:'自博弈组合桌',guarded:'自博弈防守桌',generations:'三代对抗桌',calibrated:'分街记忆防守桌',envelope:'稳健防守桌',selector:'按桌调整',
  ...Object.fromEntries(Object.entries(profileNames).map(([k,name])=>[k,name+'桌']))}
const generations=Object.fromEntries(['初版','第一代','第二代'].flatMap((label,i)=>
  [['fixed','静态'],['memory','逐席学习'],['river','学习与河牌防守']].map(([id,mode])=>[id+i,label+' · '+mode])))
const method={plain:'静态',heads:'单挑观察',field:'全桌观察',full:'全桌加翻前',fusion:'渐进组合',balance:'河牌防守组合',
  joint:'联合训练',jointFull:'联合加翻前',aggressive:'激进版',deep:'加深搜索',counter:'针对性训练',
  population:'自博弈组合',guarded:'自博弈防守',calibrated:'分街记忆与防守',envelope:'稳健防守',selector:'按桌调整',...profileNames,...generations}
const glyph={c:'♣',d:'♦',h:'♥',s:'♠'}
const seatName=i=>i===0?'你':'AI '+i
const position=(i,b)=>pos[(i+9-b)%9]
const wager=a=>({x:'过牌',f:'弃牌',c:'跟注'}[a]??('加到 '+a.slice(1)))
const who=(i,b)=>seatName(i)+' · '+position(i,b)
const action=e=>e.allin?'全押 '+(e.action==='c'?e.call:e.action.slice(1)):e.action==='c'?'跟注 '+e.call:wager(e.action)
const markers=[
  [50,86,50,86],[21,81,20,79],[7,58,10,58],[10.2,28,11,31],[33,11,31,11],
  [67,11,69,11],[89.8,28,89,31],[93,58,90,58],[79,81,80,79]]
const ink=['','#eab49a','#bcb3e0','#8dd2e2','#cbd58f','#deacae','#efca80','#95ced1','#d8b9f1']
function cards(s,n=0){
  const a=(s?.match(/../g)??[]).map(([r,f])=>`<span class="card ${f}">${r==='T'?'10':r}<em>${glyph[f]}</em></span>`)
  while(a.length<n)a.push('<span class="card empty"></span>')
  return a.join('')
}
const tiny=s=>`<div class="miniCards">${cards(s)}</div>`
let current,tab='timeline',busy=false
async function query(path,data){
  const headers={'X-WPK9-Practice':'1'}
  const opts={headers}
  if(data){
    headers['Content-Type']='application/json'
    opts.body=JSON.stringify(data)
    opts.method='POST'
  }
  const response=await fetch(path,opts)
  if(!response.ok)throw Error('当前手牌状态已改变，请刷新。')
  return response.json()
}
function notify(message,warn=false){
  $('message').className=warn?'warn':''
  say('message',message)
}
function unavailable(){
  notify('本机连接中断或行动已过期。请刷新，若已关闭练习，请重新启动。',true)
}
function table(s){
  const {button:b,final}=s
  const end=final?.actual
  const last=Array(9).fill(null)
  for(const e of s.events)last[e.seat]=e
  assign('board',cards(s.board,5))
  say('hand','第 '+s.hand+' 手')
  say('street',s.done?(s.live.length>1?'摊牌':'结算'):rounds[s.street])
  say('room','3 / 6　前注 '+(s.room<3?3:6)+' · '+profiles[s.room%3])
  say('pot',fmt(s.pot))
  say('potBB',fmt(s.pot/6)+' BB')
  const extra=s.done?(end.fee?'费用 '+end.fee:'无费用'):
    s.live.length+' 人在局  ·  '+(s.legal.call?'跟注 '+s.legal.call:'可过牌')
  say('note',s.done?'已结算  ·  '+extra:extra)
  assign('seats',markers.map(([x,y,u,v],i)=>{
    const p=position(i,b)
    const shown=i===0?s.hole:end?.show[i]
    const out=!s.live.includes(i)
    const win=end?.won[i]>0
    const e=last[i]
    const status=out?'已弃牌':win?'分得 '+fmt(end.won[i]):s.done?'净值 '+signed(end.net[i]):
      s.actor===i?'等你行动':e?.allin?'全押':e?.street===s.street?action(e):
      s.bets[i]?(p==='BB'?'大盲 ':'小盲 ')+s.bets[i]:''
    const style=['seat',i===0?'you':'',p==='BTN'?'btn':'',out?'out':'',s.actor===i?'current':'',
      win?'win':'',e?.action[0]==='r'&&e.street===s.street?'bet':''].join(' ')
    const back=out||s.done?'<div class="back" hidden></div>':'<div class="back"></div>'
    return `<div class="${style}" id="seat${i}" title="${i?'AI '+i:'替打'} · ${method[s.lineup[i]]}">
      ${shown?'<div class="pocket">'+cards(shown)+'</div>':back}
      <div class="tag">${i?'<span class="avatar">0'+i+'</span>':''}
        <div><span class="name">${i?'AI '+i:'你'}</span><strong>${fmt(end?.next[i]??s.stack[i])}</strong></div>
        <b class="sit">${p}</b></div><div class="last">${status}</div></div>`
  }).join(''))
  markers.forEach((a,i)=>{
    const st=$('seat'+i).style
    a.forEach((n,j)=>st.setProperty(['--x','--y','--u','--v'][j],n+'%'))
    st.setProperty('--hue',ink[i]||'#a6eccb')
  })
}
function learningPhase(l){
  if(l.training)return '本机后台训练中'
  if(l.pendingThrough)return '验证中 · '+(l.validationHands??l.hands-l.pendingThrough)+' / '+l.prospective+' 手'
  if(l.queuedThrough)return '等待后台训练'
  return '距下次训练 '+(l.interval-l.hands%l.interval)+' 手'
}
function elapsedTraining(ms){
  if(ms<1000)return fmt(ms)+' ms'
  if(ms<60000)return fmt(ms/1000)+' 秒'
  return Math.floor(ms/60000)+' 分 '+Math.floor(ms%60000/1000)+' 秒'
}
function fullProgress(l,observed){
  const model=l.modelType==='gbdt'?'梯度提升树':'全量模型'
  const active=l.activeThrough?'当前使用'+model+'，已学习累计前 '+fmt(l.activeThrough)+' 手。':'当前使用在线组合。'
  return `<p>本桌已结算 <b>${fmt(observed)}</b> 手 · 本机累计 <b>${fmt(l.hands)}</b> 手，含 ${fmt(l.opportunities)} 次有效行动。</p>
    <p>${active}
    ${l.trainedThrough?'上次训练覆盖累计前 '+fmt(l.trainedThrough)+' 手，共 '+fmt(l.trainedRows)+' 条样本。':''}
    ${l.trainingThrough?'正在训练累计前 '+fmt(l.trainingThrough)+' 手。':''}
    ${l.queuedThrough?'已合并待训练记录至第 '+fmt(l.queuedThrough)+' 手。':''}
    ${l.pendingThrough?'候选模型覆盖累计前 '+fmt(l.pendingThrough)+' 手。训练完成后已验证 '+l.validationHands+' / '+l.prospective+' 手。':''}</p>`
}
function learningDetails({learning:l,style,observed}){
  const full=style==='fulltrain'
  return `<h3>${profileNames[style]} · ${learningPhase(l)}</h3>
    ${full?fullProgress(l,observed):`<p>${l.activeThrough?'当前模型在第 '+l.activeThrough+' 手结算后启动训练。':'当前使用在线组合。'}
    ${l.pendingThrough?'候选模型在第 '+l.pendingThrough+' 手结算后启动训练，验证到第 '+(l.pendingThrough+l.prospective)+' 手。':''}</p>`}
    <p>已训练 <b>${l.trained}</b> 次 · 通过 ${l.accepted} 次 · 未通过 ${l.rejected} 次 · 回退 ${l.rolledBack} 次
    ${l.failures?'<br>运行失败 '+l.failures+' 次。'+(l.late?'其中 '+l.late+' 次未在验证结束前完成。':''):''}
    ${l.lastMs==null?'':'<br>上次训练耗时 <b>'+elapsedTraining(l.lastMs)+'</b>'}</p>
    <p>${full?`每新增 ${l.interval} 手，在本机用全部匿名训练记录按时间验证，再从头拟合该批次的全部样本。忙时合并排队任务，同时只训练一个模型。训练返回后再用 ${l.prospective} 手新记录验证，通过后下一手启用，否则沿用现有模型。`:
      `本桌共用一个后台训练任务。每 ${l.interval} 手触发一次，最多使用最近 5,000 手的公开行动。按时间顺序取前 80% 训练，后 20% 测试，再用后续 ${l.prospective} 手验证。通过后只在两手之间切换，预测表现变差时可回退到在线组合。`}训练期间可以照常打牌。</p>`
}
function learningNote(l){
  return learningPhase(l)+' · '+(l.lastMs==null?'在线组合':'上次 '+elapsedTraining(l.lastMs))
}
// Refresh only the progress text. A late reply cannot restore a prior
// table, reset a wager or interrupt an open hand review.
function pollTraining(s,attempt=0){
  const full=s.style==='fulltrain'
  if(!s.learning.training||(!full&&attempt>=14))return
  setTimeout(async()=>{
    if(current!==s||busy||document.querySelector('main').hidden)return
    if(full&&document.hidden)return pollTraining(s,attempt+1)
    try{
      const state=await query('state')
      if(current!==s||busy||s.revision!==state.revision||!state.learning)return
      s.learning=state.learning
      say('learningNote',learningNote(s.learning))
      if($('learningDetails'))assign('learningDetails',learningDetails(s))
      pollTraining(s,attempt+1)
    }catch{/* The next action or refresh obtains a new snapshot. */}
  },Math.min(300*2**Math.min(attempt,6),full?10000:3000))
}
function balance(s){
  const m=s.summary
  say('compared',m.compared+' 手有效对照')
  const box=(label,n)=>`<div><span>${label}</span><b class="${tone(n)}">${signed(n,6)}<small>BB</small></b></div>`
  assign('numbers',box('你',m.human)+box('AI 替打',m.shadow))
  const length=m.compared
  const hint=length?'分歧 '+m.different+' 手 · 差额 '+signed(m.human-m.shadow,6)+' BB':'亲自行动后，对照同牌重打的结果'
  say('stat',hint)
  const label=s.style==='static'?s.model.slice(0,-4):lineups[s.style]
  const history=s.style==='fulltrain'?'本桌 '+fmt(s.observed)+' 手 · 累计 '+fmt(s.learning.hands)+' 手':
    s.style==='static'?'8 个 AI 席':'已观察 '+s.observed+' 手'+
    (s.carried?'（含续练 '+s.carried+'）':'')
  assign('model',`WPK9 v2　·　${label}　·　${s.status==='research'?'研究版':'通过离线验收'}<br>${s.depth} BB 起始 · ${history} · 无资金`)
  if(s.learning){
    const note=document.createElement('div')
    note.id='learningNote'
    note.setAttribute('role','status')
    note.textContent=learningNote(s.learning)
    $('model').append(note)
    pollTraining(s)
  }
  if(personal(s.style)){
    const open=document.createElement('button')
    open.id='opponents'
    open.className='ghost'
    open.textContent=s.learning?'查看八席画像与训练进度':'查看八席画像'
    open.onclick=()=>opponentProfiles(s)
    if(!s.learning)$('model').append(document.createElement('br'))
    $('model').append(open)
  }
}
function opponentProfiles(s){
  const dynamic=s.style!=='bayes'
  const speeds={stable:'稳定',slow:'缓慢变化',fast:'快速变化'}
  const types={TAG:'紧凶',NIT:'超紧',LAG:'松凶',LoosePassive:'松弱',Maniac:'极端激进'}
  const labels={vpip:'主动入池',pfr:'翻前加注',gap:'入池加注差',threeBet:'3-Bet',af:'激进因子',
    wtsd:'进入摊牌',foldCbet:'对持续下注弃牌',fold3bet:'对 3-Bet 弃牌'}
  const pct=x=>(100*x).toFixed(1)+'%'
  const odds=x=>x>=1?'∞':fmt(x/(1-x))
  const bars=(legend,values)=>Object.entries(legend).map(([k,label])=>
    `<div class="vote"><strong>${label}</strong><div class="track"><span data-fill="${100*values[k]}"></span></div><span>${pct(values[k])}</span></div>`).join('')
  const detail=(p,seat)=>{
    if(!seat)return ''
    const history=dynamic?
      `<h4>主动入池率（VPIP）· 变化速度${p.metrics.vpip.observations?'后验':'先验'}概率</h4>${bars(speeds,p.speeds)}
       <p>累计观察 ${p.metrics.vpip.observations} 次。最近两次有效观察之间的变招概率　<b>${p.metrics.vpip.observations>=2?pct(p.change):'等待两次有效观察'}</b></p>`:
      `<p>本阶段 ${p.age} 手，已重置 ${p.resets} 次。${p.warning?'检测到可能变招，暂时降低信任。':''}</p>`
    const rows=Object.entries(labels).map(([k,label])=>{
      const x=p.metrics[k],display=k==='af'?odds:pct
      const interval=x.n?`<br><small>${display(x.low)}–${display(x.high)}</small>`:'<br><small>先验</small>'
      return `<tr><th scope="row">${label}</th><td>${display(x.mean)}${interval}</td><td>${fmt(x.n)}</td><td>${pct(x.weight)}</td></tr>`
    }).join('')
    return `<details class="fusion"><summary>AI ${seat} · ${p.hands} 手 · ${dynamic?'综合证据':'信任'} ${pct(p.trust)}</summary>
      ${history}
      <h4>牌风概率</h4>${bars(types,p.types)}
      <table><thead><tr><th>行为</th><th>估计与区间</th><th>有效机会</th><th>信号强度</th></tr></thead>
      <tbody>${rows}</tbody></table></details>`
  }
  dialog('八席画像 · 已结算 '+s.observed+' 手',`<p>从你的座位观察八个模拟对手。只读已结算的公开行动，替打重放不重复计入。换桌后清空个人画像。${s.style==='fulltrain'?'匿名训练特征保存在本机，换桌或重启后仍可用于训练。':''}</p>
    ${s.learning?'<div id="learningDetails">'+learningDetails(s)+'</div>':''}
    <p>有效机会按行为分别计算，旧记录和变招会降低权重。没有机会时显示先验。${dynamic?'区间为离散近似得到的 95% 等尾后验可信区间。':'区间是模型给出的 95% 可信区间。'}</p>
    ${dynamic?`<p>综合证据汇总七项行为的信号强度，入池加注差只供参考。${contextInfo[s.style]??(s.learning?
      '训练周期只决定何时更新预测模型，个人证据从第一手开始积累。':s.style==='recalibrated'?
      '画像记录整手的主动入池率和翻前加注率。策略决策另用每人翻前首次行动的联合分布校准入池与加注概率，两种统计口径会有差异。':s.style==='hybrid'?
      '渐进组合提出针对性打法，动态贝叶斯根据个人证据和变招迹象修正估计。最终调整受风险预算限制。':
      '策略按证据强弱调整，没有固定手数门槛。')}本手实际调整比例请看复盘。</p>
      <p>每种行为分别估计变化速度和变招概率。这里用主动入池率举例，三种速度的概率表示截至最近一次有效观察，记录对各模型的支持程度。变招概率只描述最近两次有效观察之间的入池倾向变化。</p>`:
      '<p>前 30 手只观察。信任取各项信号强度的最大值，入池加注差除外。本手实际调整比例请看复盘。</p>'}
    ${s.profiles.map(detail).join('')}
    <p>入池加注差只比较有相同选择机会的手牌。激进因子按翻后下注和加注相对跟注的比值显示。牌风概率会随新行动更新。</p>`)
  for(const el of $('content').querySelectorAll('[data-fill]'))el.style.width=el.dataset.fill+'%'
}
function events(list,button,board,model=false){
  let round=-1
  const whoTag=i=>model&&i===0?'AI 替打':seatName(i)
  return list.map(e=>{
    let head=''
    if(e.street!==round){
      round=e.street
      head=`<div class="phase">${rounds[round]} ${round?tiny(board.slice(0,2*(round+2))):''}</div>`
    }
    const issue=e.fallback||e.limited?'*':''
    return head+`<div class="ledger${e.seat?'':' mine'}"><span class="who">${whoTag(e.seat)}<small>${position(e.seat,button)}</small></span>
      <b>${action(e)}${issue}</b></div>`
  }).join('')
}
function records(s){
  for(const id of ['timeline','recents'])$(id).setAttribute('aria-pressed',String(id===tab))
  if(tab==='recents'){
    assign('records',s.last.map(r=>`<button class="games" data-id="${r.hand}"><small>#${r.hand}</small>
      ${tiny(r.hole)}<small>${r.auto?'代打':r.invalid?'受限':position(0,r.button)}</small>
      <strong class="${tone(r.net)}">${signed(r.net,6)} BB</strong> ›</button>`).join('')||
      '<p class="record">结算后可在这里查看最近 100 手。</p>')
    for(const b of $('records').querySelectorAll('[data-id]'))b.onclick=()=>review(+b.dataset.id)
    $('records').scrollTop=0
  }else{
    let html=`<div class="phase">每人前注 ${s.room<3?3:6} · 盲注 3 / 6</div>`
    if(s.refill.some(Boolean))html+='<div class="record">补码 '+s.refill.flatMap((n,i)=>n?[seatName(i)+' +'+n]:[]).join('、')+'</div>'
    html+=events(s.events,s.button,s.board)
    if(!s.done)html+=`<p class="record mine">轮到你 · ${position(0,s.button)}</p>`
    else{
      const a=s.final.actual
      html+=`<p class="record">派彩 ${s.pot-a.fee} · 费用 ${a.fee}</p>`
      for(let i=0;i<9;i++)if(a.show[i])html+=`<div class="ledger"><b>${seatName(i)}</b>${tiny(a.show[i])}<span>${categories[a.classes[i]]}</span></div>`
    }
    assign('records',html)
    $('records').scrollTop=$('records').scrollHeight
  }
}
function amount(n){
  const {min,max}=current.legal
  const valid=Number.isInteger(n)&&n>=min&&n<=max
  $('raise').disabled=!valid||busy
  if(valid){
    $('range').value=n
    $('amount').value=n
    say('raise',(n===max?'全押 ':current.legal.call?'加到 ':'下注 ')+fmt(n))
  }else say('raise','需为 '+min+'–'+max)
}
function controls(s){
  $('watch').hidden=!s.canWatch
  $('payout').hidden=!s.done
  $('actions').hidden=s.done
  $('sizes').hidden=s.done||!s.legal?.raise
  if(s.done){
    const {actual:a,shadow:r,auto,first,invalid,timing:m}=s.final
    const pair=(k,x)=>`<span>${k} <b class="${tone(x)}">${signed(x,6)} BB</b></span>`
    const verdict=invalid?'计算受限，未计入':auto?'代打演示 · 未计入对照':
      first?rounds[first.street]+'首次分歧 · AI '+wager(first.model):'两条路径相同'
    assign('outcome',pair(auto?'AI 代打':'你',a.net[0])+pair('AI 替打',r.net)+`<small>${verdict}</small>`)
    notify('本手共 '+m.decisions+' 次模型决策 · 最慢 '+fmt(m.longest)+' ms · '+m.fallbacks+' 次回退 · '+m.limited+' 次受限',invalid)
    return
  }
  const l=s.legal
  $('fold').disabled=!l.call
  say('match',l.call?((l.call===s.stack[0]?'全押跟 ':'跟注 ')+l.call):'过牌')
  $('raise').hidden=!l.raise
  if(l.raise){
    const target=s.bets[0]+l.call
    const size=f=>Math.min(l.max,Math.max(l.min,Math.round(target+f*(s.pot+l.call))))
    for(const el of [$('range'),$('amount')]){el.min=l.min;el.max=l.max}
    const opts=[['最小',l.min],['⅓ 池',size(1/3)],['⅔ 池',size(2/3)],['满池',size(1)],['全押',l.max]]
    $('quick').replaceChildren(...opts.map(([label,n])=>{
      const b=document.createElement('button')
      b.textContent=label;b.title='本街加到 '+n;b.onclick=()=>amount(n)
      return b
    }))
    amount(size(1/3))
  }
  const fee=s.room%3===2?'可结算总池满 100 收 100':(s.room%3?'每手':'见翻牌')+'收 3%，封顶 18'
  notify(fee+' · '+(l.raise?'加到为本街累计额':'本轮不可再加注'))
}
function paint(s){current=s;table(s);balance(s);controls(s);records(s)}
async function move(op,args={}){
  if(busy||!current)return
  busy=true
  document.querySelector('main').inert=true
  notify('本机计算中…')
  try{
    const s=await query('move',{op,revision:current.revision,...args})
    if(op==='stop'){
      document.querySelector('main').hidden=true
      document.querySelector('nav').hidden=true
      const p=document.createElement('p')
      p.textContent='练习已结束。本桌复盘已清空。'+(current.style==='fulltrain'?'匿名训练特征保留在本机。':'可以关闭页面。')
      document.body.append(p)
      return
    }
    if(op==='start')tab='timeline'
    busy=false
    paint(s)
  }catch{unavailable()}
  finally{busy=false;document.querySelector('main').inert=false}
}
function dialog(title,html){
  say('title',title)
  assign('content',html)
  $('dialog').showModal()
  $('dialog').scrollTop=0
}
function download(raw,filename){
  const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}))
  const link=document.createElement('a')
  link.href=url
  link.download=filename
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
async function saveNotebook(){
  if(!current?.remembered||busy)return
  const revision=current.revision
  try{
    const book=await query('notebook')
    if(revision!==current.revision)return
    download(JSON.stringify(book),'WPK9-续练-'+book.rows.length+'手.json')
  }catch{say('memoStatus','下载失败，请刷新后重试。')}
}
function attachNotebook(){
  const input=$('memoFile'),resume=$('memoResume')
  let file
  $('memoSave').onclick=saveNotebook
  input.onchange=async()=>{
    file=undefined
    resume.disabled=true
    const chosen=input.files?.[0]
    if(!chosen)return
    try{
      if(chosen.size>2*1024*1024)throw Error()
      const raw=await chosen.text()
      if(chosen!==input.files?.[0])return
      const data=JSON.parse(raw)
      if(data.format!=='wpk9-practice-public-1'||data.room!==0||
        ![25,100,250].includes(data.depth)||!Array.isArray(data.rows)||
        data.rows.length<1||data.rows.length>1024||typeof data.digest!=='string')throw Error()
      file=data
      say('memoStatus','将载入 '+data.rows.length+' 手公开记录，重新发牌，从 '+data.depth+' BB 开始。当前桌成绩和复盘将清空。')
      resume.disabled=false
    }catch{say('memoStatus','请选择本机导出的续练 JSON 文件，单手复盘不能用来续练。')}
  }
  resume.onclick=async()=>{
    if(busy||!file)return
    busy=true
    input.disabled=resume.disabled=$('new').disabled=true
    $('close').disabled=true
    $('dialog').oncancel=e=>e.preventDefault()
    say('memoStatus','正在本机校验已结算的公开行动…')
    try{
      const s=await query('resume',{op:'resume',revision:current.revision,notebook:file})
      $('dialog').close()
      tab='timeline'
      busy=false
      paint(s)
    }catch{
      say('memoStatus','无法载入。请确认模型版本、文件完整性和行动顺序，或刷新页面检查本桌。')
    }finally{
      busy=false
      input.disabled=resume.disabled=$('new').disabled=false
      $('close').disabled=false
      $('dialog').oncancel=null
    }
  }
}
$('close').onclick=()=>$('dialog').close()
function selectionText({style,accepted,verdicts,challenge,third}){
  if(!verdicts)return '此预览版没有附上完整成绩，默认打开静态研究桌。'
  const names={main:'静态对旧版搜索',room0:'静态对旧版轻量策略',session:'单挑观察对静态',
    plain:'全桌观察对静态',heads:'全桌观察对单挑观察'}
  const marks={pass:'通过',insufficient:'证据不足',reject:'未通过'}
  const later=challenge?'<br><b>渐进组合的独立比较</b><br>'+
    Object.entries({normal:'旧版搜索',current:'旧版轻量策略',plain:'静态',heads:'单挑观察',combined:'全桌观察'})
      .map(([k,v])=>'对'+v+(challenge.required.includes(k)?'（必过）':'')+'　'+marks[challenge.decisions[k].result]+
        (challenge.decisions[k].clean?'':' · 运行检查未通过')).join('<br>'):''
  const extra=third?'<br><b>'+lineups[third.style]+'的第三轮比较</b><br>'+
    Object.entries({normal:'旧版搜索',current:'旧版轻量策略',plain:'静态',fusion:'渐进组合'})
      .map(([k,v])=>'对'+v+'　'+marks[third.results[k].result]+
        (third.results[k].valid?'':' · 运行检查未通过')+
        (third.results[k].positive?'':' · 尚未证实各桌净收益都为正')).join('<br>')+
    '<br>四项均需通过，每桌扣费后净收益的校正下界也要为正。':''
  return (accepted.length?'按独立验收结果选择'+lineups[style]+'。':'没有策略通过全部条件，默认打开静态研究桌。')+
    '比较使用房规 0、100 BB，包含收益、差场损失和响应时间。九种策略同桌的排名不参与选择。<br>'+
    Object.keys(names).map(k=>names[k]+'　'+marks[verdicts[k]]).join('<br>')+later+extra
}
$('guide').onclick=()=>dialog('怎么打同牌挑战',`<h3>一副牌，重打两遍</h3>
<p>你坐在下方，八名对手各自运行 WPK9 v2。每席只能看自己的手牌和已经公开的行动、公共牌。所有筹码仅供模拟。</p>
<h3>本桌对手 · ${lineups[current.style]}</h3>
<p>${['round','generations'].includes(current.style)?current.lineup.map((k,i)=>(i?'AI '+i:'替打席')+' · '+method[k]).join('<br>'):
  current.style==='mixed'?'AI 1、4、7 用静态策略，AI 2、5、8 在单挑时使用历史，AI 3、6 和替打席可在多人局面使用历史。':'本桌各席使用同一套参数。替打策略为'+method[current.lineup[0]]+'。'}</p>
<p>房规 0 可在换桌时开启观察。每手结算以后，只把实际路线的公开行动计入下一手。换桌清空个人画像。</p>
<h3>贝叶斯观察</h3>
<p>从第一手结算起逐人学习。证据稀少时偏向基础策略，证据积累后才增大调整，变招后会降权。在成绩栏下方点「查看八席画像」可展开行为估计与牌风概率。此模式只在本桌有效，不提供跨桌续练。</p>
<h3>动态贝叶斯</h3>
<p>每项行为单独积累证据，随证据强弱调整策略，不设固定观察手数。「查看八席画像」以主动入池率为例，展示稳定、缓慢变化和快速变化三种模型的概率，以及最近两次有效观察之间的变招概率。换桌时清空记录，不支持续练。</p>
<h3>渐进贝叶斯</h3>
<p>先由渐进组合提出针对性打法，再结合每个人的行为证据和变招迹象，用动态贝叶斯概率修正估计。风险预算限制最终动作概率能偏离基础策略多远。复盘分别显示平均动态修正比例和实际采用的针对性策略权重。换桌时清空记录，不支持续练。</p>
<h3>局面预测与变招应对研究桌</h3>
${Object.entries(contextNames).map(([id,name])=>`<p><b>${name}</b>　${contextInfo[id]}</p>`).join('')}
<p>局面先验来自历史九人牌谱。复盘时可查看这次决策用到了多少次局面预测。推演次数不计入个人画像，换桌后重新观察。</p>
<h3>概率校准</h3>
<p>决策时用每人翻前首次行动的联合分布，同时校准入池和加注概率。八席画像仍按整手统计。启用风险调整时，底池大小、跟注代价和估计的不确定性会影响动作概率偏离基础策略的幅度。复盘分别展示风险调整前的各席信任、保留的风险预算比例和最终策略权重。换桌清空，不支持续练。</p>
<h3>后台学习</h3>
<p>先按人逐手更新预测。每 100 手启动一次后台训练，按时间留出一部分历史做测试，再用新牌局验证候选模型。通过后才在两手之间替换预测模型。在成绩栏点击「查看八席画像与训练进度」可查看耗时和当前版本。换桌清空，不支持续练。</p>
<p>「后台学习」沿用在线组合的风险控制。「后台学习＋动作限制」还会根据候选动作的估计增益、估值误差和底池风险，进一步限制偏离基础打法的幅度。两桌的训练与验证规则相同。</p>
<h3>全量后台学习</h3>
<p>本机保存从公开行动提取的匿名训练特征，换桌或重启后继续累计。每新增 100 手，后台使用全部历史训练。任务繁忙时合并新记录。通过历史测试并用训练完成后的 50 手新记录验证后，下一手才启用新模型。沿用在线组合的风险控制。本桌个人画像和成绩仍在换桌时清空。</p>
<h3>渐进组合怎么学习</h3>
<p>前十手沿用静态策略。随后对每席分别比较短期、中期、长期记录预测下一次行动的表现。稳定的习惯对决策影响更大。确认打法变化后，该席重新积累证据。模型限制动作概率的改变量，给基础打法保留一定比例。复盘里可看每次混合的依据。信任程度不等同于胜率。</p>
<h3>河牌防守组合</h3>
<p>这张研究桌只在河牌剩两人且还有下注空间时另算一次。先按所有可能手牌做防守，再用对手的公开习惯寻找更有利的打法。前十手也会计算防守，针对性调整要等观察够十手。仅在所用范围和有限下注档位内核对最坏收益。复盘可看保留多少防守，以及哪些局面回到渐进组合。该桌没有参加默认版本选拔。</p>
${current.pool?`<h3>自博弈组合和自博弈防守</h3>
<p>先训练能应对早期版本的策略，再让下一代和它一起训练。两代分别重学对手习惯如何影响决策。组合桌采用第 ${current.pool.population.at(-1)} 代，防守桌采用第 ${current.pool.guarded.at(-1)} 代并在适用的单挑河牌做局部求解。两桌都增加了多人争用相同底牌时的重抽次数，总时限不变。各自的续练记录只能在同一版上使用。</p>
<h3>分街记忆防守</h3>
<p>在自博弈防守的基础上，分开估计翻前与翻后应参考多长的历史。先用中期记录，后来根据每席的习惯增加长期或近期记录的权重。在复盘中展开「各席记忆权重」查看两组比例。这个版本只供手动研究。</p>
<h3>按桌调整</h3>
<p>起初采用渐进组合。观察八家至少十手后，分别从近期和中期公开习惯估计整桌打法与自博弈陪练的相似度。连续两手达到切换条件，下一手起使用第一代自博弈组合。相似度下降后也要连续两手确认才切回。每手只选择一次，每席仍独立学习。相似度不能判断对手的真实身份或水平。</p>
<h3>稳健防守</h3>
<p>在分街记忆防守基础上，检验对手进入河牌的手牌分布估错时要承担的损失。同时考虑原先及按历史更新的估计，允许任一组合的概率升至该估计的两倍。必要时降低针对性权重。仅限剩两人、可继续下注的河牌局部模型。复盘中的「范围变化」给出同一局面调整前后的风险。</p>`:''}
<h3>默认策略怎么选</h3>
<p>${selectionText(current.selection)}</p>
<h3>你的选择和 AI 的选择</h3>
<p>你先打完这一手。AI 再坐你的位置，从相同余额开始，使用相同手牌、公共牌顺序和按位置索引的随机数重打。选择不同，后续下注和亮牌可能不同。复盘中还可查看 AI 在你真实遇到的每个决定上给出的动作概率。</p>
<p>你打出的结果决定下一手余额。低于应付强制注时才补回初始深度，重打不会改变下一手余额。每手庄位轮换。全押只有一份公共牌，未计保险。1 BB 等于 6 筹码。带颜色的牌面分别标出四种花色。</p>
<h3>读成绩时留意</h3>
<p>只统计你亲自打完且两边均无回退或算力受限的手牌。遇到计算限制的对局会作标记，并保留实际结果。代打和影子重打在没有限制的情况下应完全相同。一手牌的输赢无法判断正误。</p>
<p>浏览器只连接这台机器。刷新可保留当前局面，换桌或终止进程会清空内存记录。闲置一小时后进程关闭。组合与防守桌可在「换桌」里下载本人练习的公开历史，日后载入继续练习。这里的结果独立于正式离线验收。</p>`)
$('settings').onclick=()=>{
  if(!current||busy)return
  const roomOpt=Array.from({length:6},(_,i)=>`<option value="${i}">${i}　前注 ${i<3?3:6} · ${profiles[i%3]}</option>`)
  dialog('开始新桌',`<p>九人桌，小盲 3、大盲 6。收费按可结算总池计算。比例收费向下取整，封顶 18。</p>
    <label>房规<select id="rules">${roomOpt.join('')}</select></label>
    <label>对手与替打策略<select id="lineup">
      <option value="static">静态 · 只看当前手牌</option>
      <option value="heads">单挑观察 · 只剩一名对手时调整</option>
      <option value="field">全桌观察 · 多人仍在局时也调整</option>
      <option value="fusion">渐进组合 · 逐席学习和变招保护</option>
      <option value="bayes">贝叶斯观察 · 逐人评估行为可信度</option>
      <option value="adaptive">动态贝叶斯 · 按行为证据和变招概率调整</option>
      <option value="hybrid">渐进贝叶斯 · 用动态概率修正渐进组合</option>
      ${Object.entries(contextNames).map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}
      <option value="recalibrated">概率校准 · 联合估计入池与加注</option>
      <option value="trained">后台学习 · 边打边训练，验证后切换</option>
      <option value="fulltrain">全量后台学习 · 本机保存，跨桌训练</option>
      <option value="offline">后台学习＋动作限制 · 额外检查动作价值</option>
      <option value="balance">河牌防守组合 · 单挑时计算防守底线</option>
      ${current.pool?`<option value="population">自博弈组合 · 第 ${current.pool.population.at(-1)} 代应对策略</option>
      <option value="guarded">自博弈防守 · 第 ${current.pool.guarded.at(-1)} 代加河牌求解</option>
      <option value="calibrated">分街记忆防守 · 翻前与翻后分别学习</option>
      <option value="selector">按桌调整 · 根据公开习惯切换组合</option>
      <option value="envelope">稳健防守 · 检查对手范围变化</option>
      <option value="generations">三代对抗桌 · 三套模型各用三种打法</option>`:''}
      <option value="mixed">混合桌 · 静态 3 席、单挑 3 席、全桌 2 席</option>
      <option value="round">九种策略同桌 · 自选替打席</option>
    </select></label>
    <div id="subBox" hidden><label>让谁替打<select id="substitute"></select></label></div>
    <p id="lineupInfo"></p>
    <label>初始深度<select id="depth"><option value="25">25 BB · 150 筹码</option>
    <option value="100">100 BB · 600 筹码</option><option value="250">250 BB · 1,500 筹码</option></select></label>
    <p>换桌会结束当前手牌，清除本桌的成绩和复盘。模型的主要考试以 100 BB 开局。</p>
    <button class="primary" id="new">清空并换桌</button>
    <div class="section" id="memoBox">
      <h3>让组合桌记住你的打法</h3>
      <p>保存你亲自打完的公开行动、各席起始筹码与按钮位。最多保留最近 1,024 手，不含代打、底牌或结算。只在你下载时写入本机。</p>
      <button id="memoSave" ${current.remembered?'':'disabled'}>下载续练记录 · ${current.remembered} 手</button>
      <label>载入自己的续练记录<input type="file" id="memoFile" accept=".json,application/json"></label>
      <p id="memoStatus" role="status">组合与防守桌支持续练。载入时按文件里的策略与深度重新开桌，继续观察同一组模拟对手。</p>
      <button class="primary" id="memoResume" disabled>载入记录并重新开桌</button>
    </div>`)
  attachNotebook()
  $('rules').value=current.room;$('depth').value=current.depth
  $('lineup').value=current.style
  $('lineup').querySelector('[value="'+current.selection.style+'"]').textContent+='（默认）'
  const old=Object.keys(method).filter(k=>!Object.hasOwn(generations,k)&&!personal(k)&&
    !['fusion','balance','population','guarded','calibrated','envelope','selector'].includes(k))
  const previous={round:'field',generations:current.selection.third?.id??current.pool?.guarded??'river2'}
  if(Object.hasOwn(previous,current.style))previous[current.style]=current.lineup[0]
  $('substitute').onchange=()=>{previous[$('lineup').value]=$('substitute').value}
  $('lineup').onchange=$('rules').onchange=()=>{
    const locked=+$('rules').value!==0
    if(locked)$('lineup').value='static'
    $('lineup').disabled=locked
    const style=$('lineup').value
    $('memoBox').hidden=personal(style)||personal(current.style)
    const nine=Object.hasOwn(previous,style)
    $('subBox').hidden=!nine
    if(nine){
      const available=style==='round'?old:Object.keys(generations)
      $('substitute').replaceChildren(...available.map(id=>new Option(method[id],id)))
      $('substitute').value=previous[style]
    }
    say('lineupInfo',locked?'观察模式仅支持房规 0。':
      style==='generations'?'初版和两代自博弈模型各有三席。每代都用静态、逐席学习、学习加河牌防守。你坐所选版本的位置，另八种策略各占一席。':nine?
      '你坐在所选策略的位置，其他八种各占一席。对局结束后可比较你和它的选择。这一桌用于研究。':
      style==='mixed'?'混合桌由全桌观察版替打。该组合供练习。':
      style==='bayes'?'每手结算后按人更新牌风和各行为的有效机会。可查看八席画像，换桌清空，不支持续练。研究版。':
      style==='adaptive'?'根据各项行为证据调整，不设固定手数门槛。画像以主动入池率为例展示变化速度和变招概率。换桌清空，不支持续练。研究版。':
      style==='hybrid'?'渐进组合提出针对性打法，再根据个人证据和变招迹象动态修正。最终调整受风险预算限制。换桌清空，不支持续练。研究版。':
      contextInfo[style]?contextInfo[style]+'换桌清空个人画像，不支持续练。研究版。':
      style==='recalibrated'?'根据翻前首次行动联合校准入池与加注概率。复盘可查看风险预算与实际策略权重。换桌清空，不支持续练。研究版。':
      style==='trained'?'每 100 手在本机后台训练一次。新模型通过历史测试和后续牌局验证后才参与对战，沿用在线组合的风险控制。换桌清空，不支持续练。研究版。':
      style==='fulltrain'?'选择此桌会在本机保存公开行动的匿名训练特征，换桌或重启后仍保留。每新增 100 手进行全量后台训练，验证后才切换模型。个人画像仅限本桌。研究版。':
      style==='offline'?'每 100 手在本机后台训练一次，验证通过后才切换模型。额外检查动作价值和底池风险，限制偏离基础打法的幅度。换桌清空，不支持续练。研究版。':
      style==='balance'?'在渐进组合上增加单挑河牌防守。仍在研究，不参与默认选择。':
      current.selection.accepted.includes(style)?'此策略在房规 0、100 BB 通过离线验收。':
      style==='population'?'用前几代的打法训练对手，再学习如何应对。每席有独立记忆。研究版。':
      style==='guarded'?'逐席记忆、变招检测与单挑河牌求解一起使用。防守只覆盖局部下注树。研究版。':
      style==='selector'?'按已结算记录在渐进和自博弈组合间切换，手内保持同一套。可查看切换依据并续练。研究版。':
      style==='envelope'?'分街记忆加河牌风险检查。在对手范围有偏差时减少针对性，可能放弃部分收益。支持续练。研究版。':
      style==='calibrated'?'沿用自博弈防守，分别为翻前、翻后选择短中长期记忆的比例。支持续练。研究版。':
      '此策略供研究。打开帮助可查看选择依据。')
  }
  $('rules').onchange()
  $('new').onclick=()=>{
    $('dialog').close()
    const style=$('lineup').value
    move('start',{room:+$('rules').value,depth:+$('depth').value,style,
      ...(['round','generations'].includes(style)?{substitute:$('substitute').value}:{})})
  }
}
$('stop').onclick=()=>{
  if(!current||busy)return
  dialog('结束练习',`<p>关闭本机牌桌并清除本桌复盘和画像。${current.style==='fulltrain'?'已保存的匿名训练特征会保留在本机。':''}可先返回牌桌查看或下载需要的复盘。</p><button id="confirm">确认结束</button>`)
  $('confirm').onclick=()=>{$('dialog').close();move('stop')}
}
$('range').oninput=e=>amount(+e.target.value)
$('amount').oninput=e=>{
  const value=e.target.value
  amount(+value)
  if(value!==String(+value))e.target.value=value
}
$('match').onclick=()=>move('play',{action:current.legal.call?'c':'x'})
$('fold').onclick=()=>move('play',{action:'f'})
$('raise').onclick=()=>move('play',{action:'r'+Number($('amount').value)})
$('next').onclick=()=>move('next')
$('watch').onclick=()=>move('watch')
for(const id of ['timeline','recents'])$(id).onclick=()=>{if(current){tab=id;records(current)}}

function memoryReview(f){
  if(!f.seats?.some(s=>s?.postWeights))return ''
  const bar=values=>{
    const label=values.map(x=>Math.round(100*x)+'%').join(' / ')
    return `<svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${values.map((x,j)=>
      `<rect x="${100*values.slice(0,j).reduce((s,t)=>s+t,0)}" width="${100*x}" y="0" height="4" fill="${['#8ff0cb','#75aff4','#f2cf87'][j]}"/>`).join('')}</svg><span>${label}</span>`
  }
  const seats=f.seats.map((s,i)=>i?
    `<tr><th>AI ${i}</th><td>${bar(s.weights)}</td><td>${bar(s.postWeights)}</td></tr>`:'').join('')
  return `<details class="clocks"><summary>各席记忆权重</summary>
    <p>每组数字按长期、中期、近期排列。三组记录的权重分别约每 346、29、7 手减半。这里展示的是记忆的配比，实际针对力度还要看信任程度。</p>
    <table><thead><tr><th>座位</th><th>翻前</th><th>翻后</th></tr></thead><tbody>${seats}</tbody></table></details>`
}
function contextReview(f,street){
  const id=f.selective7?'selective7':f.focus6?'focus6':f.response5?'response5':f.guard4?'guard4':null
  if(id){
    const g=f[id]
    const pre=street===0
    const direct=pre&&(id==='response5'||id==='selective7')
    const why=g.error?(direct?'未完成策略调整，保留原动作。':'复核未完成，保留原动作。'):!g.attempted?'本次沿用原渐进组合。':
      g.accepted?'混入 V2 的比例为 '+fmt(100*g.mix)+'%。'+(g.moved?'本次抽到的动作有变化。':'本次抽到的动作相同。'):
      !g.samples?'两版分布一致。':'收益证据不足，沿用原渐进组合。'
    const detail=g.error?'':pre&&id==='selective7'?
      (Number.isFinite(g.strength)?'筛选后的信号强度为 '+fmt(100*g.strength)+'%。':'')+
      '翻前直接按信号调整，未额外推演收益。':direct?'本次翻前调整只使用行为证据。':
      g.samples?'另用 '+fmt(g.samples)+' 组发牌估值。'+
        (g.priced&&pre?'估计增益 '+g.gain.toFixed(5)+'，误差余量 '+g.margin.toFixed(5)+'。':'')+
        '扣除误差后的增益为 '+g.edge.toFixed(5)+' 个模型分值。':''
    return '<p><b>'+contextNames[id]+'</b>　原渐进组合会选择'+wager(g.original)+'。'+why+'</p>'+
      (g.attempted?'<p>变招信号 '+fmt(100*g.signal)+'%，'+(pre?'翻前':'翻后')+'预测可信度 '+fmt(100*g.quality)+'%。'+detail+'</p>':'')
  }
  if(!f.contextVersion)return ''
  const name=contextNames['context'+f.contextVersion]
  const applied=f.context?`按当前局面估计了 ${fmt(f.context)} 次对手应对。`:'本次没有额外的局面预测。'
  const correction=f.contextVersion>=2&&f.context?
    `结合个人历史后，行动概率分布相对局面先验平均变化 ${fmt(100*f.personal/f.context)}%。`:''
  const stress=f.contextVersion!==3?'':!f.worlds?'本次未触发多人推演。':
    `用 ${fmt(f.worlds)} 组发牌比较候选动作，共模拟 ${fmt(f.replies)} 次对手应对，其中再加注 ${fmt(f.reraises)} 次。`+
    (f.penalty>0?`最大风险折减为 ${f.penalty.toFixed(4)} 个模型分值。`:'本次没有额外风险折减。')
  return `<p><b>${name}</b>　${applied}${correction}${stress}</p>`
}
function fusionReview(r){
  if(r.balance){
    const t=r.balance
    const pct=x=>(100*x).toFixed(1)+'%'
    const bb=x=>(x/6).toFixed(3)+' BB'
    const rows=r.actions.map((a,i)=>`<tr><th>${wager(a)}</th><td>${pct(t.anchor[i])}</td><td>${pct(t.target[i])}</td><td>${pct(r.prob[i])}</td></tr>`).join('')
    return `<details class="fusion"><summary>防守 ${pct(1-t.posterior)}　针对 ${pct(t.posterior)}</summary>
      <p>对 AI ${t.rival} 已有 ${t.observed} 手同桌记录，信任程度 ${pct(t.trust)}。河牌首次决策时，针对性权重从上限 ${pct(t.proposed)} 确定为 ${pct(t.weight)}。${t.priorActions?'本次权重还考虑了自己在河牌的前序行动。':''}</p>
      <table><thead><tr><th>动作</th><th>防守</th><th>针对</th><th>最终</th></tr></thead><tbody>${rows}</tbody></table>
      <p>从河牌第一次单挑决策起，固定估计范围和下注档位。面对专门克制自己的策略，纯防守方案可保住 ${bb(t.lower)}，组合可保住 ${bb(t.worst)}。这次允许最多让出 ${bb(t.budget)}。均按全部可能手牌加权，不能当作这副牌的收益。</p>
      ${t.envelope?`<p><b>范围变化</b>　允许对手任一手牌的概率至多翻倍。按对手最佳应对估算，相对纯防守的最大额外损失从 ${bb(t.envelope.before.bound)} 变为 ${bb(t.envelope.after.bound)}。针对性初始权重${t.envelope.extra?'由 '+pct(t.envelope.before.weight)+' 下调到 '+pct(t.weight):'保持 '+pct(t.weight)}。更大偏差可能越过限制。</p>`:''}
      <p>仅用渐进组合时会抽中${wager(r.priorAction)}。</p>
    </details>`
  }
  const f=r.fusion
  if(!f)return ''
  const learning=f.fulltrain?'fulltrain':f.trained?'trained':f.offline?'offline':null
  const dynamic=f.adaptive||f.hybrid||f.recalibrated||f.contextVersion||f.guard4||f.response5||f.focus6||f.selective7||learning
  const trustLabel=f.recalibrated||f.offline?'风险调整前的各席信任':dynamic?'决策前各席的证据权重':'决策前各席通过证据检查的权重'
  const pct=x=>(100*x).toFixed(1)+'%'
  const why=f.considered?'基础策略 '+pct(1-f.weight)+'　针对性策略 '+pct(f.weight)+
      (f.protected?' · 已限制偏离幅度':''):
      dynamic?'已观察 '+f.observed+' 手，本次沿用基础策略':
      f.bayes?(f.observed<=30?'个人证据积累中，已观察 '+f.observed+' 手，本次沿用基础策略':'本次沿用基础策略'):
      f.observed<10?'积累公开记录中，前十手使用基础策略':'本次沿用基础策略'
  const rows=r.actions.map((a,i)=>`<tr><th>${wager(a)}</th><td>${pct(f.reference[i])}</td><td>${pct(f.response[i])}</td><td>${pct(r.prob[i])}</td></tr>`).join('')
  const seats=f.seats?.map((s,i)=>!i?'':`<tr><th>AI ${i}</th><td>${s.age}</td><td>${pct(f.trust[i])}</td><td>${s.resets}</td></tr>`).join('')
  return `<details class="fusion"><summary>${why}</summary>
    ${contextReview(f,r.street)}
    ${f.selector?`<p class="tableChoice"><b>本手采用${f.selector.expert==='origin'?'渐进组合':'第一代自博弈组合'}</b>　此前已完成 ${f.selector.hands} 手，累计切换 ${f.selector.switches} 次。${f.selector.hands<10?'仍在观察。':'与自博弈陪练的相似度为 '+pct(f.selector.score)+'，近期 '+pct(f.selector.short)+'，中期 '+pct(f.selector.long)+'。'+(f.selector.streak?'等待下一手确认。':'')}</p>`:''}
    ${f.adaptive?`<p>预计收益的可信权重约为 <b>${pct(f.support)}</b>。候选策略相对基础策略的估计收益增量不为正时，权重归零。这个近似值不代表胜率。</p>`:''}
    ${f.hybrid?`<p>八席平均动态修正比例 <b>${pct(f.correction)}</b>。短期和长期观察出现分歧且旧证据减弱时，渐进组合更看重近期行为。结合每席的动态贝叶斯估计和风险预算，最终采用的针对性策略权重为 <b>${pct(f.weight)}</b>。</p>`:''}
    ${f.recalibrated?`<p>八席平均动态修正比例 <b>${pct(f.correction)}</b>。${f.riskScale<1?'考虑底池大小、跟注代价和估计的不确定性后，':'风险预算未下调，'}本次保留了 <b>${pct(f.riskScale)}</b> 的针对性风险预算。最终针对性策略权重为 <b>${pct(f.weight)}</b>。</p>`:''}
    ${learning?`<p><b>${profileNames[learning]}</b>　${!f.modelThrough?'本手使用在线组合。':f.fulltrain?
      '本手使用通过验证的全量模型，覆盖本机累计前 '+fmt(f.modelThrough)+' 手。':'本手使用第 '+f.modelThrough+' 手结算后训练并通过验证的模型。'}
      ${!f.offline?'本手沿用在线组合的风险控制。':f.valueEdge==null?'本次未比较动作价值。':`候选打法相对基础打法的估计增益为 ${f.valueEdge.toFixed(3)} BB，
        ${r.route==='table'?'三个网络的估值标准差':'采样标准误上界'}为 ${f.valueSpread.toFixed(3)} BB。以上仅供模型比较。
        动作价值检查后保留 ${pct(f.valueScale)}，结合其他风险限制后共保留 ${pct(f.riskScale)} 的风险预算。`}
      最终针对性策略权重为 <b>${pct(f.weight)}</b>。</p>`:''}
    <p>局面置信度 ${pct(f.confidence)} · 概率分布变化 ${pct(f.tv)}。只用当前手牌时会抽中${wager(f.base)}。</p>
    <table><thead><tr><th>动作</th><th>基础</th><th>针对</th><th>最终</th></tr></thead><tbody>${rows}</tbody></table>
    ${seats?'<h4>各席观察记录 · 出手之前</h4><table><thead><tr><th>座位</th><th>连续手数</th><th>信任程度</th><th>重置次数</th></tr></thead><tbody>'+seats+'</tbody></table>':''}
    ${f.bayes?'<p>'+trustLabel+'<br>'+f.trust.slice(1).map((v,i)=>'AI '+(i+1)+'　'+pct(v)).join(' · ')+'</p>':''}
    ${memoryReview(f)}
    <p>只统计此前已结算的公开行动。${dynamic?'按行为证据的强弱调整。':'连续手数从最近一次确认变招后重新计数。'}置信度反映历史对决策的影响，不等于持牌胜率。</p>
  </details>`
}
function votes(r,auto){
  const extra=!r.actions.includes(r.played)
  const source={heads:'按单挑对手调整',multi:'按仍在局的 '+r.known+' 名对手调整',
    balance:'河牌单挑防守',static:'按本手行动推演',base:'基础网络',table:'多人翻前网络',limited:'未完成搜索'}
  const badge=r.fallback?'发生回退':r.limited?'计算受限':r.balance?'河牌求解 '+r.balance.steps+' 轮':r.searched?'搜索 '+r.iterations+' 组':'直接估值'
  const skip={off_tree:'下注额超出求解树',closed:'已无加注空间',iterations:'计算轮次不足',timeout:'预算受限',error:'局部求解失败'}
  const bars=r.actions.map((a,i)=>`<div class="vote">
    <strong class="${a===r.action?'picked':''}">${wager(a)}${a===r.action?' ◆':''}</strong>
    <div class="track"><span data-fill="${r.prob[i]*100}"></span></div>
    <span>${(r.prob[i]*100).toFixed(1)}%</span></div>`).join('')
  return `<section class="group">
    <div class="row"><h3>${rounds[r.street]} · 第 ${r.step+1} 次行动</h3><span class="badge">${badge}</span></div>
    ${r.board?tiny(r.board):''}
    <p>底池 ${r.pot} · 需跟 ${r.call} · 后手 ${r.stack}</p>
    ${r.route?'<p>'+source[r.route]+' · 此前已结算 '+r.historyHands+' 手</p>':''}
    ${r.balanceSkip?'<p>'+skip[r.balanceSkip]+'，本次沿用渐进组合。</p>':''}
    ${fusionReview(r)}
    <p><b>${auto?'代打':'你'} ${wager(r.played)}</b>　AI 抽中 ${wager(r.action)}　·　${fmt(r.elapsed)} ms</p>
    ${bars}${extra&&!r.fallback?'<p>所选金额在本次模型考虑的档位之外，不能据此判断该金额的收益。</p>':''}
  </section>`
}
async function review(n){
  if(busy)return
  try{
    const r=await query('history/'+n)
    const {actual:a,shadow:b,first:f,invalid,auto,reviews}=r.final
    const verdict=invalid?'该手计算受限，不计入比较。':auto?'代打演示，已验证重打结果相同。':
      f?rounds[f.street]+'首次分歧。你选择'+wager(f.human)+'，AI 选择'+wager(f.model)+'。':'两条行动路径相同。'
    const show=a.show.map((h,i)=>h?`<tr><td>${seatName(i)}</td><td>${tiny(h)}</td>
      <td>${categories[a.classes[i]]}</td><td class="${tone(a.net[i])}">${signed(a.net[i])}</td></tr>`:'').join('')
    const pots=a.pots.map((p,i)=>`<p>${i?'边池 '+i:'主池'} · ${p.gross}，费用 ${p.fee}。${p.winners.map(k=>seatName(k)+' 分得 '+p.awards[k]).join('、')}。</p>`).join('')
    const samePath=f===null
    const report=`<div class="fact"><div>${who(0,r.button)} · 开局 ${fmt(r.stack[0])}${tiny(r.hole)}</div>
      <div>${r.board?'实际公共牌':'翻前结束'}${tiny(r.board)}</div></div>
      <h3>${auto?'代打':'你'} ${signed(a.net[0],6)} BB　AI 替打 ${signed(b.net,6)} BB</h3>
      <p>${verdict} 单手净值包含发牌运气。</p>
      <button id="save">下载本手记录</button>
      <div class="section"><h3>你遇到的决策</h3>
      <p>◆ 表示这次混合策略抽中的动作，右侧是选择概率。首次分歧后的这些概率仍按你走过的路线计算。加到指本街累计筹码。</p>
      ${reviews.map(v=>votes(v,auto)).join('')||'<p>这手没有可选择的行动。</p>'}</div>
      <h3>本手结算</h3>${pots}
      ${show?'<table><thead><tr><th>座位</th><th>亮牌</th><th>牌型</th><th>净筹码</th></tr></thead><tbody>'+show+'</tbody></table>':''}
      <div class="split"><div><h3>实际路线 · ${signed(a.net[0])}</h3>${events(r.events,r.button,r.board)}</div>
        <div><h3>替打路线 · ${signed(b.net)}</h3><p>底池 ${b.pot} · 费用 ${b.fee}</p>${tiny(b.board)}
          ${samePath?'与实际行动相同':events(b.events,r.button,b.board,true)}</div></div>`
    dialog('第 '+r.hand+' 手 · 同牌复盘',report)
    document.querySelectorAll('[data-fill]').forEach(el=>{el.style.width=el.dataset.fill+'%'})
    $('save').onclick=()=>{
      const raw=JSON.stringify({format:'wpk9-practice-1',room:current.room,model:current.model,
        style:current.style,lineup:current.lineup,initialDepth:current.depth,...r},null,2)
      download(raw,'WPK9-第'+r.hand+'手.json')
    }
  }catch{unavailable()}
}
$('review').onclick=()=>review(current.hand)
try{paint(await query('state'))}catch{unavailable()}

