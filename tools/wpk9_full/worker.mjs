// One cold worker per immutable cutoff. Reading and feature unpacking
// also run here, so the foreground never has to clone the full archive.
import {workerData,parentPort} from 'node:worker_threads'
import {readSnapshot} from './archive.mjs'
import {fit} from './model.mjs'

const {file,through}=workerData,start=performance.now()
const frames=readSnapshot(file,through),loaded=performance.now()
const result=fit(frames)
parentPort.postMessage({...result,through,readMs:loaded-start,fitMs:performance.now()-loaded})
