// Pixel-only reader for the calibrated Trainer large-print layout.
// Coordinates are in CSS screenshot pixels, never browser selectors.
import {decode} from './png.mjs'
import {glyphs,deck,symbolX,symbolY,cardX,cardY,feeText} from '../ui/type.mjs'
import {createHash} from 'node:crypto'
const slots=[[50,87],[15,79],[11,55],[12,31],[32,11],[68,11],[88,31],[89,55],[85,79]]
export const chairs=slots.map(([x,y])=>[40+10*x,140+Math.round(5.6*y)])
const ranks=['D','SB','BB','UTG','UTG+1','MP','LJ','HJ','CO']
const roads=['翻前','翻牌','转牌','河牌']
const ensure=(ok,info)=>{if(!ok)throw Error('Vision: '+info)}
const digits='0123456789'
const num=s=>{
  ensure(typeof s==='string' && /^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:,\d{3})+)$/.test(s),'bad amount')
  const value=Number(s.replaceAll(',',''))
  ensure(value<=2147483647,'amount overflow')
  return value
}
function pixel(img,x,y) {
  const j=img.pitch*y+x*img.n+1
  return img.data[j]*65536+img.data[j+1]*256+img.data[j+2]
}
function near(img,x,y,color,t=6) {
  const c=pixel(img,x,y)
  return Math.abs((c>>16)-(color>>16))<=t && Math.abs(((c>>8)&255)-((color>>8)&255))<=t &&
    Math.abs((c&255)-(color&255))<=t
}
function count(n) {
  n=n-((n>>>1)&0x55555555)
  n=(n&0x33333333)+((n>>>2)&0x33333333)
  return (((n+(n>>>4))&0x0f0f0f0f)*0x01010101)>>>24
}
function cols(pic,x,y,w,h,threshold,channel=0) {
  const v=new Uint32Array(w)
  for(let k=0;k<h;k++){
    let j=(y+k)*pic.pitch+1+x*pic.n+channel
    const bit=1<<k
    for(let i=0;i<w;i++,j+=pic.n) if(pic.data[j]>threshold) v[i]|=bit
  }
  return v
}
function compact(v) {
  let begin=0,end=v.length
  while(!v[begin]&&begin<end)begin++
  while(end>begin&&!v[end-1])end--
  const a=v.slice(begin,end)
  let bits=0,total=0
  for(const n of a){bits|=n;total+=count(n)}
  const shift=31-Math.clz32(bits&-bits)
  for(let i=0;i<a.length;i++)a[i]>>>=shift
  return {a,total}
}
function distance(v,start,template){
  const {a,total}=template
  let bits=0,seen=0
  for(let i=0;i<a.length;i++){bits|=v[start+i];seen+=count(v[start+i])}
  if(!bits||!total)return 1
  const shift=31-Math.clz32(bits&-bits)
  let error=0
  for(let i=0;i<a.length;i++) error+=count(a[i]^(v[start+i]>>>shift))
  return error/(seen+total)
}
const textMask=(pic,x,y,w,h,threshold)=>cols(pic,x,y,w,h,threshold,0)
function card(pic,x,y) {
  const out=new Uint32Array(60)
  for(let j=0;j<60;j++){
    let offset=pic.pitch*(y+2+j)+(x+7)*pic.n+1
    for(let i=0;i<32;i++,offset+=pic.n) if(pic.data[offset+1]<164)out[j]|=1<<i
  }
  for(const base of [0,30]) {
    let shift=0
    while(shift<30&&!out[base+shift])shift++
    ensure(shift<17,'incomplete card')
    out.copyWithin(base,base+shift,base+30)
    out.fill(0,base+30-shift,base+30)
  }
  return out
}
export function calibrate(png) {
  const pic=decode(png)
  const levels=[90,105,120,127,133,136,140,145,151,162,175]
  const half=glyphs.every((_,i)=>compact(textMask(pic,symbolX(i),symbolY(i)+640,30,28,140)).total>0)
  const letters=glyphs.map((letter,i)=>{
    const variants=(half?[0,640]:[0]).flatMap(dy=>levels.map(level=>compact(textMask(pic,symbolX(i),symbolY(i)+dy,30,28,level))))
    const t=variants[6]
    ensure(t.total>0,'missing glyph '+letter)
    return {letter,variants}
  })
  const cards=deck.map((code,i)=>({code,bits:card(pic,cardX(i),cardY(i))}))
  ensure(new Set(cards.map(c=>c.bits.join())).size===52,'calibration must separate 52 cards')
  return {letters,cards,version:createHash('sha256').update(png).digest('hex')}
}
export class Reader {
  #cache=new Map()
  constructor(cal,room){
    this.cal=cal
    this.cfg=room
    ensure(Object.hasOwn(feeText,room.mode)&&[3,6].includes(room.ante)&&Number.isInteger(room.hero)&&
      room.hero>=0&&room.hero<=8,'room profile')
  }
  text(pic,label,x,y,w,allowed,threshold=140,h=26) {
    const view=cols(pic,x,y,w,h,threshold,label.startsWith('status')?2:label==='raise'?2:0)
    const k=label+':'+Buffer.from(view.buffer).toString('base64')
    const cached=this.#cache.get(k)
    if(cached!==undefined)return cached
    let result=''
    for(let i=0;i<w;) {
      if(!view[i]){i++;continue}
      let best,score=1,next=1
      for(const t of this.cal.letters){
        if(!allowed.includes(t.letter))continue
        let item,d=1
        for(const a of t.variants) {
          if(a.a.length+i>w)continue
          if(t.letter==='·'&&view[i+a.a.length])continue
          const v=distance(view,i,a)
          if(v<d){item=a;d=v}
        }
        if(d<score){next=score;score=d;best={letter:t.letter,...item}}
        else if(d<next)next=d
      }
      ensure(best&&score<.16&&next-score>.024,
        label+' unreadable after '+result+' at '+i+' ('+best?.letter+' '+score.toFixed(3)+'/'+next.toFixed(3)+')')
      i+=best.a.length
      result+=best.letter
    }
    if(this.#cache.size>=768)this.#cache.delete(this.#cache.keys().next().value)
    this.#cache.set(k,result)
    return result
  }
  identify(pic,x,y) {
    ensure(near(pic,x+5,y+12,0xfafafa,20)&&near(pic,x+40,y+20,0xf4f5f7,24),'no face-up card')
    const bits=card(pic,x,y)
    let best,score=1e6,next=1e6
    for(const obj of this.cal.cards) {
      let err=0
      for(let i=0;i<bits.length;i++)err+=count(bits[i]^obj.bits[i])
      if(err<score){next=score;score=err;best=obj.code}
      else if(err<next)next=err
    }
    ensure(score<=34&&next-score>22,'uncertain card '+best+' '+score+'/'+next)
    return best
  }
  read(png) {
    const pic=decode(png),{mode,hero,ante}=this.cfg
    const str=(...a)=>this.text(pic,...a)
    const banner=str('profile',360,17,246,'训练模拟免收主座固每手抽翻牌后'+digits)
    ensure(banner===feeText[mode]+'主座'+(hero+1),'window profile '+banner)
    const info=str('hand',54,112,246,'第手·前注'+digits)
    const start=/^第(\d+)手·前注(\d+)$/.exec(info)
    ensure(start&&num(start[2])===ante,'wrong hand banner '+info)
    const hand=num(start[1])
    // The room ID badge and the table border are independent anchors.
    ensure(near(pic,920,74,0x152728,20)&&near(pic,540,59,0x26343c,5),'lost table anchor')
    if(this.cfg.badge) {
      const code=str('room',922,77,88,digits)
      ensure(/^[1-9]\d{5}$/.test(code)&&(!this.bound||this.bound===code),'unbound room')
      this.bound=code
    }
    const center=str('board',320,357,440,'翻前牌转河·底池本手结束'+digits,140)
    const m=/^(翻前|翻牌|转牌|河牌|本手结束)·底池(\d+)$/.exec(center)
    ensure(m,'unreadable board caption '+center)
    const street=roads.indexOf(m[1]),pot=num(m[2])
    const ack=str('receipt',680,17,432,'翻前牌转河·训练席弃过加注至跟下筹码（全）'+digits)
    const ordinal=str('ordinal',608,17,62,digits)
    const ackSeq=ordinal?num(ordinal):ack?undefined:0
    if(street===-1) {
      const stacks=[]
      for (const [i,[x,y]] of chairs.entries())
        stacks[(i+hero)%9]=num(str('stack'+i,x-70,y-5,140,digits+',',140,24))
      return {hand,closed:true,pot,ack,ackSeq,stacks}
    }
    const stacks=[],bets=[],folded=[],positions=[],labels=[]
    let actor=-1,button=-1
    for(let slot=0;slot<9;slot++){
      const seat=(slot+hero)%9, [x,y]=chairs[slot]
      const moving=near(pic,x+45,y-29,0x68f9bd)
      if(moving){ensure(actor===-1,'multiple actors');actor=seat}
      const isBtn=near(pic,x-80,y-34,0xffca72)
      if(isBtn){ensure(button===-1,'multiple buttons');button=seat}
      positions[seat]=isBtn?'D':str('position'+seat,x-82,y-34,69,'SBUTG+1MPLJHCO',140,14)
      stacks[seat]=num(str('stack'+seat,x-70,y-5,140,digits+',',140,24))
      const label=str('status'+seat,x-80,y+30,160,'小大盲加注至下注跟弃牌过全前行动中待'+digits,140)
      const parsed=/^(小盲|大盲|加注至|下注|跟注|弃牌|过牌|全下|前注|行动中|待行动)?(\d+)?$/.exec(label)
      ensure(parsed,'unknown status '+label)
      folded[seat]=parsed[1]==='弃牌'
      bets[seat]=folded[seat]?null:parsed[2]?num(parsed[2]):0
      labels[seat]=parsed[1]??''
    }
    ensure(actor!==-1&&button!==-1,'missing actor or dealer '+actor+' '+button)
    for(let i=0;i<9;i++)ensure(positions[(button+i)%9]===ranks[i],'position mismatch '+positions.join('/'))
    let board=''
    for(let i=0;i<5;i++){
      const x=413+52*i
      if(i<[0,3,4,5][street])board+=this.identify(pic,x,394)
      else ensure(!near(pic,x+8,411,0xfafafa,25),'unexpected board card')
    }
    const hole=this.identify(pic,491,520)+this.identify(pic,543,520)
    const frame={hand,street,actor,button,hole,board,pot,stacks,bets,folded,ante,bb:6,call:null,canRaise:null}
    const controls={stage:'other'}
    if(actor===hero) {
      const time=str('clock',340,714,400,'轮到你·秒'+digits)
      const left=/^轮到你·(\d+)秒$/.exec(time)
      ensure(left,'no verified hero timer '+time)
      controls.seconds=num(left[1])
      if(near(pic,440,779,0x2b3d4c)){
        ensure(str('cancel',210,766,290,'取消')==='取消','no cancel')
        const limits=str('limits',1074,507,312,'加注至下–'+digits)
        const pair=/^(加注至|下注)(\d+)–(\d+)$/.exec(limits)
        ensure(pair,'bad raise bounds '+limits)
        const amount=num(str('amount',1110,560,240,digits))
        const confirm=str('confirm',556,766,334,'加注至下全'+digits)
        ensure(near(pic,568,779,0x096451),'confirm disabled')
        const parsed=/^(加注至|下注|全下)(\d+)$/.exec(confirm)
        ensure(parsed&&num(parsed[2])===amount,'amount disagrees with confirm')
        Object.assign(controls,{stage:'edit',min:num(pair[2]),max:num(pair[3]),amount,
          focus:near(pic,1100,573,0x68f9bd),allIn:parsed[1]==='全下'})
      } else {
        ensure(near(pic,440,779,0x096451),'passive button unavailable')
        const caption=str('passive',431,766,218,'过牌跟注全下'+digits)
        const match=/^(跟注|全下)(\d+)$/.exec(caption)
        ensure(caption==='过牌'||match,'unknown call '+caption)
        frame.call=match?num(match[2]):0
        frame.canRaise=near(pic,680,779,0x805316)
        ensure(frame.canRaise||near(pic,680,779,0x222833),'unknown raise state')
        ensure(near(pic,200,779,frame.call?0x2b3d4c:0x222833),'unknown fold state')
        if(frame.call)ensure(str('fold',200,766,192,'弃牌')==='弃牌','wrong fold target')
        if(frame.canRaise)ensure(['加注','下注'].includes(str('raise',690,766,198,'加下注')),'wrong raise target')
        controls.stage='choice'
        controls.allIn=match?.[1]==='全下'
        ensure(controls.allIn===(frame.call===stacks[hero]),'passive all-in mismatch')
      }
    }
    return {frame,labels,controls,ack,ackSeq}
  }
}
