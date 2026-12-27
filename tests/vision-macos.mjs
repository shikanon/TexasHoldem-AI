import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {decode} from '../vision/perception/png.mjs'
const binary='build/vision/holdem-mac', sample='build/vision/mac-ocr-sample.png'
const run=(args,input,expected=0)=>{
  const p=spawnSync(binary,args,{input,encoding:'utf8',timeout:25000})
  assert.equal(p.status,expected,p.stderr+p.stdout)
  return p.stdout.trim().split('\n').map(line=>JSON.parse(line))
}
const [permissions]=run(['permissions'])
assert.deepEqual(Object.keys(permissions).sort(),['accessibility','capture','post'])
assert.ok(Object.values(permissions).every(v=>typeof v==='boolean'))
assert.equal(run(['permissions','--prompt'],undefined,1)[0].error,'usage')
// Verify the actual Swift/Core Image output against the production PNG reader.
const image=decode(readFileSync('build/vision/mac-native-sample.png'))
for (const [x,rgb] of [[200,0x2b3d4c],[440,0x096451],[680,0x805316]]) {
  const start=image.pitch*779+1+x*image.n
  for(let c=0;c<3;c++)assert.ok(Math.abs(image.data[start+c]-(rgb>>>(16-8*c)&255))<=6)
}
console.log('Core Image PNG OK: 2x Retina crop to 1440x900, sRGB controls verified by Node')
// No screen permission check or window creation on these rejected requests.
const prefix='http://127.0.0.1:4183/training/0123456789abcdef0123456789abcdef/'
assert.equal(run(['host',prefix+'#calibration','--allow-training-input'],undefined,1)[0].error,'calibration_read_only')
assert.equal(run(['host','https://example.org/'],undefined,1)[0].error,'untrusted_url')
assert.equal(run(['host','-','--allow-training-input'],prefix+'#calibration\n{"id":1,"op":"frame"}\n',1)[0].error,'calibration_read_only')
assert.equal(run(['host','-'],'http://localhost:4000/\n',1)[0].error,'untrusted_url')
assert.equal(run(['local-window-regression','-'],undefined,1)[0].error,'usage')
assert.equal(run(['host',prefix+'#/friends','--single-step=x'],undefined,1)[0].error,'usage')
assert.equal(run(['host',prefix+'#/friends','--allow-training-input','--single-step=r601'],undefined,1)[0].error,'invalid_step')
const [full]=run(['ocr',sample])
assert.equal(full.ok,true)
assert.equal(full.width,820)
assert.equal(full.height,220)
assert.ok(full.lines.some(v=>v.text.includes('87')&&v.box.y<100))
assert.ok(full.lines.some(v=>v.text.includes('138')&&v.box.y>100))
const png=readFileSync(sample).toString('base64')
const queries=[{id:1,png,roi:{x:0,y:100,width:600,height:120}},{id:2,png,roi:{x:-1,y:0,width:20,height:20}},
               {id:3,png:'not-base64'},{id:4,png,roi:{x:0,y:0,width:600,height:100}}]
const [pot,invalid,bad,bet]=run(['ocr-stdio'],queries.map(q=>JSON.stringify(q)+'\n').join(''))
assert.equal(pot.id,1)
assert.ok(pot.lines.some(v=>v.text.includes('138')&&v.box.y>=100&&v.confidence>0))
assert.ok(pot.lines.every(v=>!v.text.includes('87')))
assert.equal(invalid.error,'invalid_roi')
assert.equal(bad.error,'invalid_base64')
assert.equal(bet.id,4)
assert.ok(bet.lines.some(v=>v.text.includes('87')))
assert.ok(bet.lines.every(v=>!v.text.includes('138')))
console.log('Vision CLI OK: synthetic text boxes, absolute ROI offsets, failed requests isolated',full.lines.map(v=>v.text))

// Optional 1440x900 Trainer snapshots of the synthetic r87 test only.
if (process.argv.length > 2) {
  const [turn,filled]=process.argv.slice(2).map(path=>readFileSync(path).toString('base64'))
  const rois=[[turn,424,750,232,58,'跟注15'],[turn,668,750,232,58,'加注'],
    [filled,1090,540,290,80,'87'],[filled,546,750,354,58,'加注至87']]
  const input=rois.map(([png,x,y,width,height],id)=>JSON.stringify({id,png,roi:{x,y,width,height}})+'\n').join('')
  const replies=run(['ocr-stdio'],input)
  assert.equal(replies.length,rois.length)
  for(const [i,item] of replies.entries()) {
    assert.equal(item.ok,true)
    assert.equal(item.id,i)
    assert.equal(item.lines.map(l=>l.text).join('').replace(/\s/g,''),rois[i][5])
  }
  console.log('Trainer synthetic r87 PNGs OK: call price, raise control, input and confirmation')
}
