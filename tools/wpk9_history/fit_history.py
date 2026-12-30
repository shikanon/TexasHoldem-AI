"""Fit public-history conditioning while holding every pre-existing net fixed."""
from functools import partial
import json
import argparse
import math
import struct
from pathlib import Path
import sys
import time
from data import SPEC, ROOT, VERSION, fingerprint
from fit import Network
from weights import check
import numpy as np
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim


class Adapter(nn.Module):
    def __init__(self):
        super().__init__()
        self.w = mx.zeros((24, 97))

    def __call__(self, z):
        return z @ self.w


def posterior(net, x, z, prior):
    # Heads correspond to the two latent groups of the frozen actor.
    hidden = mx.maximum(0, net.layers[0](x[:, :112])+z[:, :96])
    for layer in net.layers[1:-1]:
        hidden = mx.maximum(0, layer(hidden))
    actions = net.layers[-1](hidden)[:, :12].reshape(-1, 2, 6)
    logits = mx.where(x[:, None, 118:124] > 0, actions, -1e4)
    by_group = mx.softmax(logits, axis=-1)
    p = mx.clip(mx.sigmoid(z[:, 96:]+math.log(prior/(1-prior))), .025, .975)
    prob = p*by_group[:, 0]+(1-p)*by_group[:, 1]
    return prob, by_group, p


def loss(adapter, x, net, prior):
    y = x[:, 112:118]
    f = 1-x[:, 124:125]
    z = adapter(x[:, 128:])
    prob, groups, p = posterior(net, x, z, prior)
    cond = f*groups[:, 0]+(1-f)*groups[:, 1]
    def ce(pred):
        return -mx.sum(y*mx.log(mx.maximum(pred, 1e-14)), axis=1)
    family = -mx.log(f*p+(1-f)*(1-p))[:, 0]
    scale = 1+.35*(x[:, 127] == 2)
    return mx.mean(scale*(ce(prob)+.60*ce(cond)+.20*family))+.0007*mx.mean(z[:, :-1]**2)


def read_rows(path):
    r = np.memmap(path, mode='r', dtype='<f4').reshape(-1, 152)
    if len(r) < 1 or not np.isfinite(r).all():
        raise ValueError('bad sample')
    if (not np.allclose(r[:, 112:118].sum(axis=1), 1)
            or np.any(r[:, 112:118] > r[:, 118:124]) or np.any(r[r[:, 126] == 0, 128:] != 0)):
        raise ValueError('bad move or temporal leakage')
    return r


def evaluate(adapter, net, data, prior):
    a = mx.array(data)
    adjusted, _, field = posterior(net, a, adapter(a[:, 128:]), prior)
    base, _, _ = posterior(net, a, mx.zeros((len(data), 97)), prior)
    target = data[:, 112:118]
    def nll(p):
        return -np.sum(target*np.log(np.clip(np.asarray(p), 1e-14, 1.)), axis=1)
    shaped = nll(adjusted)
    unconditioned = nll(base)
    p = np.asarray(field).ravel()
    flag = data[:, 124] == 0
    age = data[:, 126]
    two = data[:, 127] == 2
    def subset(mask):
        count = int(mask.sum())
        if not count:
            return None
        gain = unconditioned[mask]-shaped[mask]
        return dict(rows=count, after=float(shaped[mask].mean()), before=float(unconditioned[mask].mean()),
                    gain_nats=float(gain.mean()), brier_before=float(np.mean((prior-flag[mask])**2)),
                    brier_after=float(np.mean((p[mask]-flag[mask])**2)))
    if np.max(abs(shaped[age == 0]-unconditioned[age == 0])) > 1e-5:
        raise ValueError('first hand cannot change')
    if not (np.isfinite(shaped).all() and np.isfinite(p).all()):
        raise ValueError('nonfinite prediction')
    return dict(all=subset(age >= 0), heads_up=subset(two), multiway=subset(~two),
                before_20=subset(age < 20), after_60=subset(age >= 60),
                late_hu=subset(two & (age >= 60)), by_street=[subset(data[:, 125] == k) for k in range(4)])


def fit(src, out):
    spec = json.loads(SPEC.read_text())
    cfg = spec['fit']
    gen = json.loads((src/'generator.json').read_text())
    if gen['spec'] != fingerprint(SPEC) or gen['shards'] != spec['parts']:
        raise ValueError('wrong generator settings')
    shards = [src/'samples'/f'part-{i}.bin' for i in range(gen['shards'])]
    if gen['first'] != fingerprint(shards[0]) or gen['last'] != fingerprint(shards[-1]):
        raise ValueError('changed data')
    model = VERSION/'snapshots'/(cfg['source']+'.wpk')
    if json.loads((VERSION/'training.json').read_text())[cfg['source']]['sha256'] != fingerprint(model):
        raise ValueError('unrecognized actor')
    out.mkdir(parents=True, exist_ok=False)
    mx.random.seed(cfg['seed'])
    rng = np.random.default_rng(cfg['seed'])
    frozen = Network(model)
    adapter = Adapter()
    lr, b, n, prior = cfg['lr'], cfg['batch'], cfg['epochs'], cfg['field']
    opt = optim.AdamW(learning_rate=lr, weight_decay=.0005)
    objective = nn.value_and_grad(adapter, lambda m, x: loss(m, x, frozen, prior))
    state = [adapter.state, opt.state]
    mx.eval(frozen.parameters(), state)
    test, dev = shards.pop(), read_rows(shards.pop())

    @partial(mx.compile, inputs=state, outputs=state)
    def step(x):
        value, grad = objective(adapter, x)
        opt.update(adapter, grad)
        return value

    best, selected, score = None, 0, -math.inf
    start = time.monotonic()
    history = []
    rows = sum((f.stat().st_size//608//b)*b for f in shards)
    for epoch in range(1, n+1):
        opt.learning_rate = lr*(.08+.92*(1+math.cos((epoch-1)*math.pi/n))/2)
        rng.shuffle(shards)
        losses = []
        for path in shards:
            x = mx.array(read_rows(path))
            perm = mx.array(rng.permutation(len(x)).astype(np.int32))
            mx.eval(x, perm)
            for j in range(0, len(x)-b+1, b):
                value = step(x[perm[j:j+b]])
                mx.async_eval(value, state)
                losses.append(value)
            mx.eval(state)
        if len(losses)*b != rows:
            raise ValueError('wrong batch count')
        val = evaluate(adapter, frozen, dev, prior)
        v = val['heads_up']['gain_nats']
        item = dict(epoch=epoch, loss=float(mx.mean(mx.stack(losses)).item()), dev=val)
        print(epoch, round(item['loss'], 6), 'dev gain', round(v, 6), flush=True)
        history.append(item)
        if v > score:
            best = np.asarray(adapter.w).astype('<f4', copy=True)
            selected, score = epoch, v
    adapter.w = mx.array(best)
    # The exported policy uses CPU float arithmetic. MLX's fast Metal
    # reductions can differ on long action batches. Select on the GPU
    # development data, and score the untouched test once on the CPU.
    with mx.stream(mx.cpu):
        report = evaluate(adapter, frozen, read_rows(test), prior)
    payload = best.tobytes()
    path = out/'history.wph'
    with path.open('xb') as g:
        g.write(struct.pack('<4I', 0x31485057, 1, 24, 97)+model.read_bytes()[-8:]+payload+check(payload))
    summary = dict(format='wpk2-history-1', actor=fingerprint(model), generator=gen,
                   sha256=fingerprint(path), epoch_rows=rows, epochs=history, selected=selected,
                   evaluation=report, mlx=mx.__version__, numpy=np.__version__, seconds=time.monotonic()-start)
    with (out/'training.json').open('x') as f:
        json.dump(summary, f, indent=2, allow_nan=False)
        f.write('\n')
    print('test', report['heads_up'], 'selected', selected, flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('samples', type=Path)
    cli.add_argument('output', type=Path)
    args = cli.parse_args()
    fit(args.samples.resolve(), args.output.resolve())

