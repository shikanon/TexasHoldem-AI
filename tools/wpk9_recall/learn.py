"""Fit preflop and postflop time-mixture weights using only the synthetic training split."""
from functools import partial
from pathlib import Path
import argparse
import math
import struct
import time
import numpy as np
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from data import read, check, recipe, save, digest

class Gate(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers=[nn.Linear(i,j) for i,j in zip(recipe['arch'],recipe['arch'][1:])]

    def __call__(self,x):
        y=x[:,:48]
        for layer in self.layers[:-1]:
            y=mx.tanh(layer(y))
        z=self.layers[-1](y).reshape(-1,2,3)
        return .02+.94*mx.softmax(z,axis=-1)

    def pack(self):
        parts=[struct.pack('<6I',0x314d5057,1,*recipe['arch'])]
        for layer in self.layers:
            for x in (layer.weight,layer.bias):
                a=np.asarray(x,dtype='<f4')
                check(np.isfinite(a).all() and np.max(np.abs(a))<32)
                parts.append(a.tobytes())
        return b''.join(parts)

def nll(net,x):
    logs=x[:,48:54].reshape(-1,2,3)
    return -mx.logsumexp(mx.log(net(x))+logs,axis=2).sum(axis=1)

def loss(net,x):
    return nll(net,x).mean()

def matrix(path):
    return mx.array(np.memmap(path,mode='r',dtype='<f4').reshape(-1,64))

def train(directory,out):
    started=time.monotonic()
    profile=read(directory,'training')
    fit=recipe['fit']
    check(fit['train']==fit['dev']==fit['parity']-1==len(profile['parts'])-2)
    check(recipe['weights']==dict(uniform=.06,objectives=[1,1]))
    check(recipe['arch']==[48,32,16,6])
    out.mkdir()
    mx.random.seed(fit['seed'])
    rng=np.random.default_rng(fit['seed'])
    model=Gate()
    optimizer=optim.AdamW(learning_rate=fit['lr'],weight_decay=.0003)
    grad=nn.value_and_grad(model,loss)
    state=[model.state,optimizer.state]
    mx.eval(state)

    @partial(mx.compile,inputs=state,outputs=state)
    def step(batch):
        value,g=grad(model,batch)
        optimizer.update(model,g)
        return value

    dev=matrix(directory/f"part-{fit['dev']}.bin")
    mx.eval(dev)
    logs=[]
    best=math.inf
    data=None
    batch=fit['batch']
    reference=float((-dev[:,58]).mean().item())
    for i in range(fit['epochs']):
        metrics=[]
        for k in rng.permutation(fit['train']):
            x=matrix(directory/f'part-{k}.bin')
            indices=mx.array(rng.permutation(len(x)).astype('int32'))
            mx.eval(x,indices)
            for j in range(0,len(x)-batch+1,batch):
                value=step(x[indices[j:j+batch]])
                mx.async_eval(value,state)
                metrics.append(value)
            mx.eval(state,metrics)
        # Choose on the CPU used for inference. The local accelerator can
        # round matrix products differently even for float32 inputs.
        with mx.stream(mx.cpu):
            value=float(loss(model,dev).item())
        epoch=i+1
        check(math.isfinite(value))
        row=dict(epoch=epoch,rows=batch*len(metrics),training=float(mx.mean(mx.stack(metrics)).item()),
                 development=value,reference=reference)
        logs.append(row)
        print('epoch', epoch, round(value,7), round(reference-value,7),flush=True)
        if value<best:
            best=value
            chosen=epoch
            data=model.pack()
    gate=out/'mixture.wpm'
    with gate.open('xb') as f:
        f.write(data)
    # Parity samples are never used to select an epoch.
    buf=np.frombuffer(data,dtype='<f4',offset=24)
    pos=0
    for layer in model.layers:
        for name in ('weight','bias'):
            shape=getattr(layer,name).shape
            count=math.prod(shape)
            setattr(layer,name,mx.array(buf[pos:pos+count].reshape(shape)))
            pos+=count
    check(pos==len(buf))
    test=matrix(directory/f"part-{fit['parity']}.bin")
    accelerated=np.asarray(model(test),dtype='<f4')
    with mx.stream(mx.cpu):
        outputs=np.asarray(model(test),dtype='<f4')
        cost=float(loss(model,test).item())
    drift=np.abs(accelerated-outputs)
    outputs.tofile(out/'expected.bin')
    manifest=dict(format='wpk2-recall-fit-1',settings=fit,architecture=recipe['arch'],
        samples=profile,script=digest(Path(__file__)),history=logs,chosen=chosen,
        parameters=len(buf),weights=digest(gate),seconds=time.monotonic()-started,
        validation=dict(n=len(test),nll=cost,trainingDeviceNLL=float(loss(model,test).item()),
                        trainingDeviceMaxDelta=float(drift.max()),trainingDeviceMeanDelta=float(drift.mean()),
                        reference=float((-test[:,58]).mean().item()),expected=digest(out/'expected.bin')))
    save(out/'fit.json',manifest)
    print('PASS temporal gate',chosen,len(buf),manifest['validation'])

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('samples',type=Path)
    p.add_argument('out',type=Path)
    a=p.parse_args()
    train(a.samples,a.out)
