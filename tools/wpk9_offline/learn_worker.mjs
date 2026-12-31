// Dedicated CPU worker. No file system, native engine, or account data.
import {parentPort} from 'node:worker_threads'
import {train} from './train.mjs'

parentPort.on('message',({through,frames})=>{
  const start=performance.now()
  try{
    const fitted=train(frames)
    parentPort.postMessage({through,...fitted,computeMs:performance.now()-start})
  }catch{
    parentPort.postMessage({through,error:'training failed'})
  }
})
