import assert from 'node:assert/strict'
import {permit} from '../vision/driver/permit.mjs'
const observation={frame:{actor:0,hand:1,call:15,stacks:[594],bets:[3],canRaise:true},actions:Array(7)}
const request=action=>permit({action,hand:1,turn:7},observation,{hero:0})
const open={op:'click',hand:1,turn:8,amount:87,role:'openRaise',x:784,y:779,final:false}
const focus={...open,role:'focusAmount',amount:0,x:1230,y:573}
const fill={...focus,op:'fill',amount:87}
const confirm={...open,role:'confirmRaise',x:723,final:true}
const call={...open,role:'call',x:540,amount:15,final:true}
const one=request('c')
one(call)
assert.throws(()=>one(call))
assert.throws(()=>request('x'))
assert.throws(()=>request('r597'))
assert.throws(()=>request('r18'))
assert.throws(()=>request('r87')(call))
assert.throws(()=>request('r87')(confirm))
assert.throws(()=>request('c')({...call,turn:7}))
assert.throws(()=>request('c')({...call,amount:18}))
assert.throws(()=>request('c')({...call,op:'fill'}))
const ok=request('r87')
for(const c of [open,focus,fill,confirm])ok(c)
assert.throws(()=>ok(confirm))
const changed=request('r87')
changed(open);changed(focus)
assert.throws(()=>changed({...fill,amount:84}))
console.log('vision permit: role, table, amount, sequence, repeated dispatch and all-in cap passed')
