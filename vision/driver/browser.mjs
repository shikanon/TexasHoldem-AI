// A single, isolated, ephemeral viewport for the local Trainer test rig.
// No selectors, accessibility tree, DOM, injected code or page evaluation.
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {calibrate} from '../perception/reader.mjs'

const allowed=/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/training\/[0-9a-f]{32}\/#\/friends$/
const targets={check:[540,779],call:[540,779],fold:[296,779],openRaise:[784,779],
  confirmRaise:[723,779],focusAmount:[1230,573]}
export async function browser(url,{trainerDir,allowInput=false,visible=false,scale=1}={}) {
  if (!allowed.test(url)||![1,2].includes(scale)) throw Error('invalid training window')
  const {chromium}=createRequire(join(trainerDir,'package.json'))('playwright')
  const app=await chromium.launch({headless:!visible,args:['--disable-background-networking']})
  const close=()=>app.close()
  try {
    const prefix=url.split('#')[0],chart=prefix+'?palette#calibration'
    const context=await app.newContext({viewport:{width:1440,height:900},deviceScaleFactor:scale,
      locale:'zh-CN',serviceWorkers:'block',acceptDownloads:false,permissions:[]})
    let stopped=false,issued=0,used=true,ready=false
    const abort=()=>{stopped=true}
    // Only intercept denials. A catch-all route retains a Playwright request,
    // response and dispatcher per paint, even after every successful POST.
    const outside=new RegExp('^(?!'+RegExp.escape(prefix)+')')
    await context.route(outside,r=>{abort();return r.abort()})
    const page=await context.newPage()
    context.on('page',abort)
    for(const e of ['dialog','popup','download','crash','close','pageerror'])page.on(e,abort)
    page.on('framenavigated',f=>{if(ready||f!==page.mainFrame()||![chart,url].includes(f.url()))abort()})
    page.setDefaultTimeout(3000)
    const session=await context.newCDPSession(page)
    const capture=async()=>scale===1?
      Buffer.from((await session.send('Page.captureScreenshot',{format:'png',optimizeForSpeed:true})).data,'base64'):
      page.screenshot({scale:'css'})
    const live=()=>{
      if(stopped||page.isClosed()||page.url()!==url||context.pages().length!==1||
        page.frames().length!==1)throw Error('training surface lost')
    }
    await page.goto(chart)
    let palette
    for(let i=0;i<8;i++){
      palette=await capture()
      try{calibrate(palette);break}catch(e){if(i===7)throw e;await sleep(30)}
    }
    await page.goto(url)
    ready=true
    live()
    return {
      palette,close,
      async shot(){
        live()
        used=true
        const frame=await capture()
        live()
        issued=performance.now()
        used=false
        return frame
      },
      async perform({op,role,x,y,amount,hand,turn}) {
        live()
        if(!allowInput||used||!issued||performance.now()-issued>150)throw Error('no fresh input grant')
        used=true
        if(![hand,turn].every(n=>Number.isSafeInteger(n)&&n>0)||
            !Object.hasOwn(targets,role)||x!==targets[role][0]||y!==targets[role][1]||
            !Number.isSafeInteger(amount)||amount<0||amount>2147483647)throw Error('invalid target')
        if(op==='click')await page.mouse.click(x,y)
        else if(op==='fill'&&role==='focusAmount'&&amount>0) {
          await page.keyboard.press(process.platform==='darwin'?'Meta+a':'Control+a')
          live()
          await page.keyboard.type(String(amount))
        }else throw Error('input denied')
        live()
      }
    }
  } catch(e){await close();throw e}
}
