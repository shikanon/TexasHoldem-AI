"""Keep the features and weights interface fixed. Stress rare changes during
synthetic fitting and shrink young histories toward the middle time scale.
The schedule and change labels assign training importance only.
"""
import argparse
from pathlib import Path
from functools import partial
import json
import math
import time
from data import digest, folder, read, recipe, save, check
from learn import mx, np, nn, optim, Gate, nll, matrix

cfg = json.loads((folder/'revision.json').read_bytes())['training']

def loss(model,x,factor):
    w=model(x)
    logs=x[:,48:54].reshape(-1,2,3)
    cost=-mx.logsumexp(mx.log(w)+logs,axis=2).sum(axis=1)
    near=(x[:,60]>0)&(x[:,61]>=0)&(x[:,61]<20)
    scale=mx.where(near,float(factor),1.)
    shrink=mx.clip((cfg['end']-x[:,63])/(cfg['end']-cfg['start']),0.,1.)
    penalty=-cfg['regularizer']*shrink*mx.log(w[:,:,1]).mean(axis=1)
    return mx.mean(cost*scale+penalty)

def score(model,x):
    with mx.stream(mx.cpu):
        diff=np.asarray(-x[:,58]-nll(model,x),dtype='float64')
        v=np.asarray(x)
        result=[diff.mean(), diff[(v[:,60]>0)&(v[:,61]>=0)&(v[:,61]<20)].mean(),
                diff[(v[:,60]==0)&(v[:,59]>=100)].mean()]
    return [float(x) for x in result]

def fit(path,dev,index):
    params=recipe['fit']
    factor=cfg['factors'][index]
    batch=params['batch']
    seed=cfg['seed']+index
    mx.random.seed(seed)
    rng=np.random.default_rng(seed)
    net=Gate()
    optimizer=optim.AdamW(learning_rate=params['lr'],weight_decay=.0003)
    value_grad=nn.value_and_grad(net,lambda model,x:loss(model,x,factor))
    state=[net.state,optimizer.state]
    mx.eval(state)
    @partial(mx.compile,inputs=state,outputs=state)
    def step(x):
        value,grads=value_grad(net,x)
        optimizer.update(net,grads)
        return value
    progress=[]
    best=None
    selected=None
    for epoch in range(cfg['epochs']):
        batches=[]
        for k in rng.permutation(params['train']):
            x=matrix(path/f'part-{k}.bin')
            indices=mx.array(rng.permutation(len(x)).astype('int32'))
            mx.eval(x,indices)
            for j in range(0,len(x)-batch+1,batch):
                metric=step(x[indices[j:j+batch]])
                mx.async_eval(metric,state)
                batches.append(metric)
            mx.eval(state,batches)
        devGain=score(net,dev)
        quality=sum(w*gain for w,gain in zip(cfg['choice'],devGain))
        check(math.isfinite(quality) and batch*len(batches)==3563520)
        row=dict(seed=seed,factor=factor,epoch=epoch+1,rows=batch*len(batches),
            weighted=float(mx.mean(mx.stack(batches)).item()),gains=devGain,quality=quality)
        progress.append(row)
        if best is None or quality>best['quality']:
            best=row
            selected=net.pack()
        print('synthetic',factor,epoch+1,*map(lambda x:round(x,6),devGain),flush=True)
    return dict(progress=progress,best=best,weights=selected)

def train(samples,out):
    start=time.monotonic()
    ledger=read(samples,'training')
    check(ledger==json.loads((folder/'fit.json').read_bytes())['samples'])
    out.mkdir()
    dev=matrix(samples/'part-30.bin')
    mx.eval(dev)
    trials=[fit(samples,dev,k) for k in range(len(cfg['factors']))]
    choice=max(trials,key=lambda r:r['best']['quality'])
    data=choice['weights']
    gate=out/'calibrated.wpm'
    with gate.open('xb') as f:
        f.write(data)
    buf=np.frombuffer(data,dtype='<f4',offset=24)
    net=Gate()
    pos=0
    for layer in net.layers:
        for name in ('weight','bias'):
            shape=getattr(layer,name).shape
            n=math.prod(shape)
            setattr(layer,name,mx.array(buf[pos:pos+n].reshape(shape)))
            pos+=n
    check(pos==len(buf))
    observations=matrix(samples/'part-31.bin')
    mx.eval(net.state,observations)
    with mx.stream(mx.cpu):
        weights=np.asarray(net(observations),dtype='<f4')
        weights.tofile(out/'expected.bin')
        validation=float(mx.mean(nll(net,observations)).item())
    report=dict(format='wpk2-recall-revised-fit-1',source=digest(Path(__file__)),
        parent=digest(folder/'fit.json'),policy=cfg,history=sum([r['progress'] for r in trials],[]),
        selected=choice['best'],weights=digest(gate),validation=validation,
        predictions=digest(out/'expected.bin'),seconds=time.monotonic()-start)
    save(out/'revised.json',report)
    print('PASS',choice['best'])

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('samples',type=Path)
    p.add_argument('out',type=Path)
    a=p.parse_args()
    train(a.samples,a.out)
