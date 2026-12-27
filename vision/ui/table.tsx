// Trainer renders the actual nine-seat Room and its original Actions. The
// controller receives PNGs, never this component's props or request channel.
import React, {useEffect, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Room} from '@trainer/friends/Room'
import {PlayingCard} from '@trainer/shared'
import '@trainer/base.css'
import '@trainer/shell.css'
import '@trainer/friends/friends.css'
import './lab.css'
import {glyphs, deck, symbolX, symbolY, cardX, cardY, feeText} from './type.mjs'

function Palette() {
  return <main className="palette">
    {glyphs.map((g,i)=><span className="glyph" key={g} style={{position:'absolute',left:symbolX(i),top:symbolY(i)}}>{g}</span>)}
    {deck.map((c,i)=><div key={c} style={{position:'absolute',left:cardX(i),top:cardY(i)}}><PlayingCard card={c}/></div>)}
    {document.documentElement.dataset.mac && glyphs.map((g,i)=><span className="glyph" key={'half'+g}
      style={{position:'absolute',left:symbolX(i)+0.5,top:symbolY(i)+640}}>{g}</span>)}
  </main>
}

function Training() {
  const [packet, update]=useState<any>(null)
  const [fault,fail]=useState('')
  const [busy,block]=useState(false)
  const [now,time]=useState(Date.now())
  useEffect(()=>{
    const stream=new EventSource('./events')
    stream.onmessage=e=>{update(JSON.parse(e.data));time(Date.now())}
    stream.onerror=()=>{fail('连接中断');stream.close()}
    const timer=setInterval(()=>time(Date.now()),250)
    return ()=>{stream.close();clearInterval(timer)}
  },[])
  useEffect(()=>{
    if(!packet)return
    const id=requestAnimationFrame(()=>fetch('./paint',{method:'POST',body:String(packet.paint)}).catch(()=>fail('连接中断')))
    return ()=>cancelAnimationFrame(id)
  },[packet])
  if(!packet || fault)return <div role="alert">{fault||'加载中'}</div>
  const {r,mode}=packet
  const actions=r.log.filter((s:string)=>/训练席 (跟注|过牌|加注至|下注|弃牌)/.test(s))
  async function request(command:any) {
    if(busy || command.op!=='play')return
    block(true)
    try {
      const response=await fetch('./play',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)})
      if(!response.ok)fail('操作未确认')
    } catch {fail('连接中断')} finally {block(false)}
  }
  const s={now,request,busy,alert:''} as any
  return <main className="lab">
    <div className="mast"><b>POKERLAB　/　视觉训练</b>
      <span className="rules">{feeText[mode]}　主座 {r.players[r.me].seat+1}</span>
      {actions.length>0&&<span className="ordinal">{actions.length}</span>}
      <span className="ack">{actions.at(-1)}</span>
      <span>本地模拟 · 无价值筹码　　ESC 停止</span>
    </div>
    <div className="friends"><Room key={r.code} s={s} r={r}/></div>
  </main>
}
const palette=location.hash==='#calibration'
if(!palette) {
  const stop=()=>{document.getElementById('root')!.inert=true
    navigator.sendBeacon('./stop','stop')}
  window.addEventListener('keydown',e=>{if(e.key==='Escape')stop()})
  window.addEventListener('blur',stop)
  window.addEventListener('hashchange',stop)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
}
createRoot(document.getElementById('root')!).render(palette?<Palette/>:<Training/>)
