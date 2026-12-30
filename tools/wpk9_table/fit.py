"""Shared seat encoder + action value, loss and response heads (MLX)."""
import argparse
from functools import partial
import json
import math
from pathlib import Path
import struct
import time
import sys

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np

from data import ROOT, digest, need, write, validate, progress
sys.path.insert(0,str(ROOT/'tools/wpk9_v2'))
from weights import check as checksum

DIMS=[(20,16),(16,16),(160,128),(128,96),(96,64),(64,32)]
WIDTH=sum((m+1)*n for m,n in DIMS)
MAGIC=0x31544257


class Table(nn.Module):
    def __init__(self, raw=None):
        super().__init__()
        self.layers=[nn.Linear(m,n) for m,n in DIMS]
        if raw:
            values=np.frombuffer(raw,dtype='<f4')
            need(len(values)==WIDTH,'network width')
            for layer,(m,n) in zip(self.layers,DIMS):
                layer.bias=mx.array(values[:n])
                layer.weight=mx.array(values[n:(m+1)*n].reshape(m,n).T.copy())
                values=values[(m+1)*n:]

    def __call__(self, batch):
        seat=batch[:,112:272].reshape(-1,8,20)
        x=seat.reshape(-1,20)
        for layer in self.layers[:2]:
            x=mx.maximum(layer(x),0.)
        x=x.reshape(-1,8,16)
        live=x*seat[:,:,19:20]
        groups=[batch[:,:112],mx.mean(live,axis=1),mx.max(live,axis=1),
                mx.sum(x*seat[:,:,18:19],axis=1)]
        value=mx.concatenate(groups,axis=1)
        for layer in self.layers[2:-1]:
            value=mx.maximum(layer(value),0.)
        return self.layers[-1](value)

    def pack(self):
        return b''.join(np.asarray(v).astype('<f4',copy=False).tobytes()
                        for layer in self.layers for v in (layer.bias,layer.weight.T))


def objective(model,b):
    """Unclipped L2 for the conditional mean and paired differences.
    Other heads predict the downside and binary frequencies rather than
    conditioning on which of the sampled alternatives ultimately won."""
    y,down,events,valid=b[:,272:277],b[:,277:282],b[:,282:292],b[:,292:297]
    p=model(b[:,:272])
    risk=mx.square(p[:,10:15]-down)
    mean=mx.square(p[:,:5]-y)
    relative=mx.square(p[:,5:10]-(y-y[:,0:1]))
    logits=p[:,15:25]
    ce=mx.logaddexp(logits,0.)-logits*events
    return mx.mean((mean+.75*relative+.36*risk+.105*(ce[:,:5]+ce[:,5:]))*valid)


def part(path):
    return np.memmap(path,mode='r',dtype='<f4').reshape(-1,320)


def fit(folder,out,record,j,seed):
    s=record['spec']
    rng=np.random.default_rng(seed)
    mx.random.seed(seed)
    model=Table()
    # Disjoint under-samples of the training shards are omitted for
    # diversity. The held-out validation and test sets are never resampled.
    train=[k for k in range(s['train']) if k%8!=2*j]
    need(train,'no training shards')
    opt=optim.AdamW(learning_rate=s['lr'],weight_decay=.00025)
    grad=nn.value_and_grad(model,objective)
    state=[model.state,opt.state]
    @partial(mx.compile,inputs=state,outputs=state)
    def step(b):
        loss,g=grad(model,b)
        opt.update(model,g)
        return loss
    mx.eval(state)
    batch=s['batch']
    n=sum(record['parts'][k]['rows']//batch*batch for k in train)
    dev=list(range(s['train'],s['train']+s['validation']))
    # Predeclare a static subset for epoch choice. Hyperparameter ranking
    # uses all the development sessions, never the test sessions.
    valid=mx.array(np.concatenate([part(folder/f'{i}.bin')[:24576] for i in dev]))
    mx.eval(valid)
    best,chosen,selected=math.inf,None,0
    runs=[]
    start=time.monotonic()
    for epoch in range(1,s['epochs']+1):
        opt.learning_rate=s['lr']*(.06+.94*(1+math.cos(math.pi*(epoch-1)/s['epochs']))/2)
        rng.shuffle(train)
        total=0
        for k in train:
            x=mx.array(part(folder/f'{k}.bin'))
            ix=mx.array(rng.permutation(len(x)).astype(np.int32))
            mx.eval(x,ix)
            values=[]
            for i in range(0,len(x)-batch+1,batch):
                values.append(step(x[ix[i:i+batch]]))
            mx.eval(values,state)
            total+=sum(float(v)*batch for v in values)
        # Use the reference CPU path for checkpoint selection and export.
        # Accelerated training kernels can round operations differently.
        with mx.stream(mx.cpu):
            score=float(objective(model,valid))
        need(math.isfinite(score) and math.isfinite(total),'non-finite loss')
        if score<best:best,chosen,selected=score,model.pack(),epoch
        runs.append(dict(epoch=epoch,training=total/n,validation=score))
        progress('member'+str(j),f"{epoch}/{s['epochs']}")
    test=Table(chosen)
    with mx.stream(mx.cpu):
        need(test.pack()==chosen and abs(float(objective(test,valid))-best)<1e-5,'bad packed parameters')
    path=out/f'{j}.raw'
    path.write_bytes(chosen)
    meta=dict(seed=seed,train=sorted(train),batch_rows=n,selection_rows=len(valid),selected=selected,
              scores=runs,sha256=digest(path),seconds=time.monotonic()-start)
    write(out/f'{j}.json',meta)
    return meta


def run(folder,out):
    record=json.loads((folder/'data.json').read_text())
    s=record['spec']
    if s['parts']!=6:validate(record)
    for row in record['parts']:
        p=folder/(str(row['shard'])+'.bin')
        need(digest(p)==row['sha256'],'shard changed')
    out.mkdir(parents=True,exist_ok=True)
    setup={'data':digest(folder/'data.json'),'code':digest(Path(__file__)),
           'mlx':mx.__version__,'numpy':np.__version__}
    if (out/'plan.json').exists():need(json.loads((out/'plan.json').read_text())==setup,'different fit')
    else:write(out/'plan.json',setup)
    members=[]
    payload=[]
    for i,seed in enumerate(s['seeds']):
        info=out/f'{i}.json'
        member=json.loads(info.read_text()) if info.exists() else fit(folder,out,record,i,seed)
        raw=out/f'{i}.raw'
        need(digest(raw)==member['sha256'] and member['seed']==seed and raw.stat().st_size==WIDTH*4,
             'bad member')
        payload.append(raw.read_bytes())
        members.append(member)
    body=b''.join(payload)
    snapshot=out/'table.wpt'
    snapshot.write_bytes(struct.pack('<4I',MAGIC,1,len(payload),WIDTH)+body+checksum(body))
    # Exported C++ inference is tested independently on these held-out rows.
    p=part(folder/f"{s['parts']-1}.bin")[:2048]
    def infer(dev):
        with mx.stream(dev):
            return np.stack([np.array(Table(v)(mx.array(p[:,:272]))) for v in payload],axis=1)
    predict=infer(mx.cpu)
    train_difference=np.abs(predict-infer(mx.gpu))
    predict.astype('<f4').tofile(out/'mlx.bin')
    write(out/'fit.json',dict(setup,models=members,width=WIDTH,sha256=digest(snapshot),
                             reference=digest(out/'mlx.bin'),parity_rows=len(p),validation='CPU',
                             gpu_cpu_max=float(train_difference.max()),gpu_cpu_mean=float(train_difference.mean())))


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('data',type=Path)
    ap.add_argument('out',type=Path)
    opts=ap.parse_args()
    run(opts.data.resolve(),opts.out.resolve())
