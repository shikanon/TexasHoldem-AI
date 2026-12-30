"""Co-train the hidden-hand likelihood and its history-dependent biases.

Only previously generated synthetic sessions are inputs. The value network,
search schedule, seat counts, information projection and runtime stay fixed.
"""
from functools import partial
import argparse
import json
import math
from pathlib import Path
import sys
import time

from params import (ROOT, VERSION, SPEC, ACTOR, HISTORY, pack, adapt, sources, need,
                    verify, digest)
from weights import read, save
sys.path.insert(0, str(ROOT/'tools/wpk9_history'))
from fit_history import Network, Adapter, posterior, read_rows
import numpy as np
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim


class Joint(nn.Module):
    def __init__(self):
        super().__init__()
        self.actor = Network(ACTOR)
        self.offsets = Adapter()
        old = np.frombuffer(HISTORY.read_bytes()[24:-8], dtype='<f4')
        self.offsets.w = mx.array(old.reshape(24, 97).copy())

    def __call__(self, x, cfg, visible):
        # The second history coordinate is n/(n+13). A count of 7
        # therefore corresponds to 7/20. Chronology comes from the
        # preceding completed hand, not from the current action.
        activate = (x[:, 126:127] >= 10) & (x[:, 129:130] >= .35) & visible
        z = self.offsets(x[:, 128:]) * activate * (cfg['weight']*.001)
        return posterior(self.actor, x, z, cfg['prior'])


def objective(model, batch, cfg, visible):
    mixture, family, weight = model(batch, cfg, visible)
    y = batch[:, 112:118]
    f = 1 - batch[:, 124:125]
    conditional = f*family[:, 0]+(1-f)*family[:, 1]
    which = -mx.log(f*weight+(1-f)*(1-weight))[:, 0]
    def nll(p):
        return -mx.sum(y*mx.log(mx.maximum(1e-14, p)), axis=1)
    # A per-example auxiliary loss keeps the two latent policies
    # identifiable. Family labels are discarded before inference.
    importance = 1+.30*(batch[:, 125]>0)+.15*(batch[:, 127]==2)
    return mx.mean(importance*(nll(mixture)+.6*nll(conditional)+.2*which))


def stats(model, data, cfg):
    parts, groups = [], []
    with mx.stream(mx.cpu):
        for at in range(0,len(data),8192):
            x = mx.array(data[at:at+8192])
            mixture, _, w = model(x, cfg, True)
            parts.append(np.asarray(mixture))
            groups.append(np.asarray(w))
    pred = np.concatenate(parts)
    p = np.concatenate(groups).ravel()
    need(np.isfinite(pred).all() and np.allclose(pred.sum(axis=1),1,atol=2.e-6),
         'bad action distribution')
    nll = -(data[:, 112:118]*np.log(np.clip(pred.astype(float), 1e-14, 1.))).sum(axis=1)
    brier = ((p.astype(float)-(data[:, 124]==0))**2).mean()
    age, live = data[:,126], data[:,127]
    warmed = (age>=10) & (data[:,129]>=.35)
    def mean(m):
        return float(nll[m].mean()) if np.any(m) else None
    return {'all':float(nll.mean()),'heads':mean(live==2),'multi':mean(live>2),
            'cold':mean(~warmed),'warm':mean(warmed),'street':[mean(data[:,125]==k) for k in range(4)],
            'brier':float(brier),'rows':len(data)}


def run(src, output, tiny):
    cfg = json.loads(SPEC.read_text())
    gen = json.loads((src/'generator.json').read_text())
    prior = json.loads((VERSION/'history/training.json').read_text())
    need(gen == prior['generator'] and digest(ACTOR)==prior['actor'] and digest(HISTORY)==prior['sha256'],
         'invalid parent')
    files = [src/'samples'/('part-%d.bin'%i) for i in range(gen['shards'])]
    need(digest(files[0])==gen['first'] and digest(files[-1])==gen['last'], 'different generator')
    test, validation = files.pop(), files.pop()
    output.mkdir(parents=True,exist_ok=False)
    # Leave room for the independent, single-core matches on this 16 GiB Mac.
    mx.set_cache_limit(96 * 1024**2)
    mx.set_memory_limit(1024**3)
    rng = np.random.default_rng(cfg['seed'])
    mx.random.seed(cfg['seed'])
    net = Joint()
    opt = optim.AdamW(learning_rate=cfg['lr'],weight_decay=.0005)
    fn = nn.value_and_grad(net,lambda m,x,seen: objective(m,x,cfg,seen))
    state = [net.state,opt.state]
    mx.eval(state)

    @partial(mx.compile, inputs=state, outputs=state)
    def step(x, seen):
        value, gradient = fn(net,x,seen)
        opt.update(net,gradient)
        return value

    batch = cfg['batch']
    rows = sum((f.stat().st_size//608//batch)*batch for f in files)
    need(rows==prior['epoch_rows'],'different optimizer rows')
    need(sum(f.stat().st_size//608 for f in files)==gen['train_rows'],'different fitting split')
    n = cfg['epochs']
    if tiny:
        # The smoke test never consults the original test shard.
        files, n, test = [files[0]], 1, files[1]
    dev = read_rows(validation)[:8192 if tiny else None]
    initial = stats(net,dev,cfg)
    best, selected, winner = None, None, math.inf
    started = time.monotonic()
    epochs = []
    for epoch in range(1,n+1):
        opt.learning_rate = cfg['lr']*(.06+.94*(1+math.cos((epoch-1)*math.pi/n))/2)
        rng.shuffle(files)
        values=[]
        for f in files:
            raw = read_rows(f)
            x = mx.array(raw)
            order = mx.array(rng.permutation(len(x)).astype(np.int32))
            visible = mx.array(rng.random((len(x),1),dtype=np.float32)>=cfg['maskProbability'])
            mx.eval(x, order, visible)
            for i in range(0,len(x)-batch+1,batch):
                value=step(x[order[i:i+batch]],visible[i:i+batch])
                mx.async_eval(value,state)
                values.append(value)
                if len(values)%6==0:
                    mx.eval(state)
            mx.eval(state)
            del x, raw, order, visible
        need(tiny or len(values)*batch==rows,'bad update count')
        stat=stats(net,dev,cfg)
        cost=.5*stat['all']+.25*stat['heads']+.25*stat['multi']
        epochs.append(dict(n=epoch,criterion=cost,loss=float(mx.mean(mx.stack(values)).item()),dev=stat))
        print(epoch,n,'dev',round(cost,7),'seconds',round(time.monotonic()-started,2),flush=True)
        if cost<winner:
            selected,winner=epoch,cost
            best=net.actor.pack(),np.asarray(net.offsets.w).astype('<f4').tobytes()
    save(output/'actor.wpk',[best[0]],read(ACTOR)[0])
    actor=(output/'actor.wpk').read_bytes()
    (output/'joint.wpk').write_bytes(pack(actor))
    (output/'history.wph').write_bytes(adapt(actor,best[1]))
    held=read_rows(test)[:8192 if tiny else None]
    net=Joint()
    original=stats(net,held,cfg)
    net.actor=Network(output/'actor.wpk')
    net.offsets.w=mx.array(np.frombuffer(best[1],dtype='<f4').reshape(24,97).copy())
    measured=stats(net,held,cfg)
    obj=dict(format='joint-smoke' if tiny else 'wpk2-joint-1',source=sources(),data=gen,
             epochRows=rows,initial=initial,epochs=epochs,selected=selected,
             test=measured,original=original,mlx=mx.__version__,numpy=np.__version__,
             artifacts={k:digest(output/k) for k in ('actor.wpk','joint.wpk','history.wph')},
             seconds=time.monotonic()-started,peakMLXBytes=mx.get_peak_memory())
    with (output/'fit.json').open('x') as f:
        json.dump(obj,f,indent=2,allow_nan=False)
        f.write('\n')
    if not tiny:
        verify(output)
    else:
        print('PASS joint smoke',original['all'],measured['all'])


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('samples',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--smoke',action='store_true')
    args=parser.parse_args()
    run(args.samples.resolve(),args.output.resolve(),args.smoke)
