"""Fit expected net action values from paired full-deal rollouts with MLX."""
import argparse
from functools import partial
import json
import os
import time
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np

from weights import DIMS, read, save


class Network(nn.Module):
    def __init__(self, initial=None):
        super().__init__()
        self.layers = [nn.Linear(i, j) for i, j in zip(DIMS, DIMS[1:])]
        if initial:
            data = np.frombuffer(read(initial)[1][-1], dtype='<f4')
            for layer, i, j in zip(self.layers, DIMS, DIMS[1:]):
                layer.bias = mx.array(data[:j])
                layer.weight = mx.array(data[j:j+i*j].reshape(i, j).T.copy())
                data = data[j+i*j:]

    def __call__(self, x):
        for layer in self.layers[:-1]:
            x = mx.maximum(0.0, layer(x))
        return self.layers[-1](x)

    def pack(self):
        return b''.join(np.asarray(v).astype('<f4', copy=False).tobytes()
                        for layer in self.layers for v in (layer.bias, layer.weight.T))


def objective(net, batch, repeats=False):
    # Masks are defined by the current public menu, independently of payoff.
    # True squared loss (no sign clipping) preserves the conditional mean.
    y = batch[:, 112:117]
    mask = batch[:, 117:122]
    pred = net(batch[:, :112])
    dv = y - y[:, 0:1]
    downside = batch[:, 122:127] if repeats else mx.maximum(0.0, -y)
    labels = mx.concatenate([y, dv, downside], axis=1)
    weights = mx.concatenate([mask, mask * 0.85, mask * 0.28], axis=1)
    return mx.mean(mx.square(pred[:, :15] - labels) * weights)


def actor_loss(net, batch):
    # Mixture of latent styles. Family membership is used only to supervise
    # the relevant head during training. It is unknown at decision time.
    output = net(batch[:, :112])
    logits = mx.where(batch[:, 124:125] > 0, output[:, 6:12], output[:, :6])
    logits = mx.where(batch[:, 118:124] > 0, logits, -10000.)
    return mx.mean(mx.logsumexp(logits, axis=1) - mx.sum(logits * batch[:, 112:118], axis=1))


def assess_actor(net, rows):
    b, pred = np.asarray(rows), np.asarray(net(rows[:, :112]))
    if not np.isfinite(pred).all():
        raise ValueError('nonfinite actor')
    family = b[:, 124:125]
    logits = np.where(family > 0, pred[:, 6:12], pred[:, :6])
    legal = b[:, 118:124].astype(bool)
    target = b[:, 112:118]
    if not np.allclose(target.sum(1), 1) or np.any(target[~legal] > 0):
        raise ValueError('bad target')
    logits[~legal] = -1e4
    p = np.exp(logits-logits.max(axis=1, keepdims=True))
    p /= p.sum(axis=1, keepdims=True)
    nll = -np.sum(target*np.log(np.maximum(p, 1e-25)), axis=1)
    return dict(nll=round(float(np.mean(nll)), 7),
                uniform=round(float(np.log(legal.sum(axis=1)).mean()), 7),
                by_street=[round(float(nll[b[:, 125] == i].mean()), 7)
                           if np.any(b[:, 125] == i) else None for i in range(4)])


def load(part, maxrows=None):
    data = np.memmap(part, mode='r', dtype='<f4').reshape(-1, 128)
    return mx.array(data[:maxrows])


def assess(net, rows):
    v = np.asarray(net(rows[:, :112]))
    b = np.asarray(rows)
    y = b[:, 112:117]
    legal = b[:, 117:122] > 0
    legal[:, 0] &= b[:, 111] == 0
    utility = v[:, :5].copy()
    utility[:, 1:] = 0.45*v[:, 1:5] + 0.55*(v[:, :1]+v[:, 6:10])
    utility -= 0.02*np.maximum(0, v[:, 10:15])
    utility[:, 1:] -= 0.01*b[:, 88:92]
    utility[~legal] = -1e8
    utility = np.column_stack((utility, np.where(b[:, 39], 0, -1e8)))
    idx = np.argmax(utility, axis=1)
    target = np.column_stack((y, np.zeros(len(y))))[np.arange(len(y)), idx]
    if not np.isfinite(v).all():
        raise ValueError('nonfinite model')
    return dict(mse=round(float(np.mean(((v[:, :5]-y)**2)[legal])), 7),
                paired_value=round(float(np.mean(target-y[:, 0])), 7),
                action_freq=np.round(np.bincount(idx, minlength=6)/len(idx), 4).tolist())


def fit(args):
    if args.batch < 128 or args.epochs < 1 or not 0 < args.lr <= .03:
        raise ValueError('bad training settings')
    mx.random.seed(args.seed)
    rng = np.random.default_rng(args.seed)
    net = Network(args.warm)
    opt = optim.AdamW(learning_rate=args.lr, weight_decay=1e-4)
    loss_fn = actor_loss if args.actor else partial(objective, repeats=args.repeats)
    grad = nn.value_and_grad(net, loss_fn)
    state = [net.state, opt.state]

    @partial(mx.compile, inputs=state, outputs=state)
    def train_step(batch):
        loss, g = grad(net, batch)
        opt.update(net, g)
        return loss

    parts = sorted(Path(args.data).glob('part-*.bin'), key=lambda p: int(p.stem[5:]))
    if len(parts) < 2:
        raise ValueError('need at least two shards, the last is validation only')
    val = load(parts.pop(), 100000)
    if args.repeats and (args.actor or not np.all(np.asarray(val)[:, 127] == args.repeats)):
        raise ValueError('repeat count does not match data')
    total = sum(p.stat().st_size//512 for p in parts)
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=False)
    info = dict(args=vars(args), train_examples=total, validation_examples=len(val),
                mlx=mx.__version__, numpy=np.__version__, epochs=[])
    start = time.monotonic()
    mx.eval(state, val)
    for epoch in range(args.epochs):
        lr = args.lr*(.10 + .90*(1+np.cos(np.pi*epoch/args.epochs))/2)
        opt.learning_rate = float(lr)
        rng.shuffle(parts)
        losses = []
        for part in parts:
            b = load(part)
            n = len(b)//args.batch
            if n == 0:
                raise ValueError('shard smaller than batch')
            ix = mx.array(rng.permutation(len(b)).astype(np.int32))
            mx.eval(b, ix)
            for j in range(n):
                batch = b[ix[j*args.batch:(j+1)*args.batch]]
                loss = train_step(batch)
                mx.async_eval(loss, state)
                losses.append(loss)
            mx.eval(state)
            del b, ix
        train = float(mx.mean(mx.stack(losses)).item())
        result = (assess_actor if args.actor else assess)(net, val)
        path = out/f'epoch-{epoch+1:02d}.wpk'
        digest = save(path, [net.pack()])
        result.update(epoch=epoch+1, loss=round(train, 7), lr=round(lr, 7),
                      seconds=round(time.monotonic()-start, 2), sha256=digest)
        info['epochs'].append(result)
        print(json.dumps(result), flush=True)
        tmp = out/'metrics.tmp'
        tmp.write_text(json.dumps(info, indent=2)+'\n')
        os.replace(tmp, out/'metrics.json')
    print('peak MLX allocator MiB', mx.get_peak_memory()//1048576, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('data')
    parser.add_argument('output')
    parser.add_argument('--seed', type=int, required=True)
    parser.add_argument('--epochs', type=int, default=9)
    parser.add_argument('--batch', type=int, default=4096)
    parser.add_argument('--warm')
    parser.add_argument('--lr', type=float, default=.003)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--actor', action='store_true', help='fit action likelihoods from wpk2_actions')
    mode.add_argument('--repeats', type=int, choices=range(2, 17), help='wpk2_deals --repeat count')
    fit(parser.parse_args())
