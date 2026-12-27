// Browser QA of the offline viewer. Does not launch a live PokerLab room.
// Selectors are only for this exported HTML test, never for the poker agent.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join,resolve} from 'node:path'
import {trainerDefault} from '../vision/server.mjs'
const {chromium}=createRequire(resolve(trainerDefault,'package.json'))('playwright')
const url=pathToFileURL(resolve(process.argv[2])).href
const app=await chromium.launch({headless:true})
try{
  for (const [width,height] of [[1440,940],[390,844]]){
    const page=await app.newPage({viewport:{width,height}})
    page.setDefaultTimeout(3500)
    const faults=[]
    page.on('request',r=>{if(/^https?:/.test(r.url()))faults.push('external resource')})
    page.on('pageerror',e=>faults.push(e.message))
    page.on('console',m=>{if(m.type()==='error')faults.push(m.text().slice(0,80))})
    await page.goto(url)
    const get=async k=>Number(await page.locator('#'+k).textContent())
    const loaded=async()=>page.locator('#shot').evaluate(img=>img.decode().then(()=>img.naturalWidth))
    assert.equal(await loaded(),1440)
    assert.equal(await get('current'),1)
    await page.locator('#next').click()
    assert.equal(await get('current'),2)
    await page.keyboard.press('ArrowLeft')
    assert.equal(await get('current'),1)
    await page.locator('#layer').click()
    assert.ok(await page.locator('#boxes rect').count()>10)
    await page.keyboard.press('End')
    assert.equal(await get('current'),await get('total'))
    await page.keyboard.press('Home')
    const keys=page.locator('#keys button')
    assert.ok(await keys.count()>2)
    await keys.nth(1).click()
    assert.ok(await get('current')>1)
    assert.equal(await loaded(),1440)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    assert.deepEqual(faults,[])
    if(process.argv[3]){
      await page.keyboard.press('o')
      await page.screenshot({path:join(process.argv[3],'review-'+width+'.png'),fullPage:true})
    }
    await page.close()
  }
  console.log('offline review passed at 1440 and 390, including frame stepping, regions and local-only resources')
}finally{await app.close()}
