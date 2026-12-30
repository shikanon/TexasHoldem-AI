"""Fast policy approximation used only for self-play and pressure tests.

The teacher generated both the distributions and its post-search scores with
only the current player's information. A compact student loses some public
history. Its output is a policy proxy and must not be treated as chip EV.
"""
import argparse
import hashlib
from functools import partial
import json
import math
from pathlib import Path
import time

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np

from fit import Network
from weights import save

TEMPERATURE = .032


def samples(file):
    a = np.fromfile(file, dtype='<f4').reshape(-1, 140)
    if not np.all(np.isfinite(a)) or len(a) == 0:
        raise ValueError('empty or invalid teacher file')
    p, legal = a[:, 112:118], a[:, 118:124]
    if not (np.allclose(p.sum(axis=1), 1) and np.all(p >= 0) and np.all(p[legal == 0] == 0)):
        raise ValueError('bad probability mask')
    return a


def policy(net, a):
    # Keep the exact head combination of the scalar C++ runtime. Risk,
    # size and pressure are zero since the teacher already included them.
    y = net(a[:, :112])
    bets = .45*y[:, 1:5]+.55*(y[:, :1]+y[:, 6:10])
    q = mx.concatenate([y[:, :1], bets, mx.zeros_like(y[:, :1])], axis=1)
    logits = mx.where(a[:, 118:124] > 0, q/TEMPERATURE, -10000.)
    return q, logits


def objective(net, a):
    q, z = policy(net, a)
    ce = mx.logsumexp(z, axis=1)-mx.sum(a[:, 112:118]*z, axis=1)
    # A small robust score penalty stabilizes low-mass actions and the
    # always-zero fold anchor. It does not supply missing dealer information.
    error = mx.abs(q-a[:, 130:136])
    score = mx.sum(a[:, 118:124]*mx.minimum(error, 2.), axis=1)
    return mx.mean((ce+.13*score)*(1+.65*a[:, 138]))


def metrics(net, rows):
    # Validate on CPU like the exported policy. Small differences in the GPU
    # matrix products can change the modal action of a close mixed decision.
    with mx.stream(mx.cpu):
        _, z = policy(net, mx.array(rows))
        prod = np.asarray(mx.softmax(z, axis=1))
    if not np.isfinite(prod).all():
        raise ValueError('nonfinite student')
    ref, prior = rows[:, 112:118], rows[:, 124:130]
    def subset(mask):
        if not np.any(mask):
            return None
        t = ref[mask]
        def evaluate(prob):
            pred = prob[mask]
            kl = t*(np.log(t.clip(min=1e-25))-np.log(pred.clip(min=1e-25)))
            return {'agreement': float(np.mean(t.argmax(axis=1) == pred.argmax(axis=1))),
                    'tv': float(np.abs(pred-t).sum(axis=1).mean()/2),
                    'kl': float(kl.sum(axis=1).mean())}
        return {'n': len(t), 'student': evaluate(prod), 'base': evaluate(prior)}
    return dict(all=subset(np.ones(len(rows), dtype=bool)),
                searched=subset(rows[:, 138] > 0), skipped=subset(rows[:, 138] == 0),
                streets=[subset(rows[:, 136] == i) for i in range(4)])


def teach(args):
    mx.random.seed(args.seed)
    rng = np.random.default_rng(args.seed)
    shards = sorted(args.data.glob('part-*.bin'), key=lambda f: int(f.stem[5:]))
    if len(shards) < 3 or args.batch < 128 or not 0 < args.lr < .05 or args.epochs < 1:
        raise ValueError('invalid training configuration')
    if [x.name for x in shards] != [f'part-{i}.bin' for i in range(len(shards))]:
        raise ValueError('nonconsecutive shards')
    args.out.mkdir(parents=True, exist_ok=False)
    # Two independent shards. Only the first can influence epoch selection.
    test, dev = shards.pop(), samples(shards.pop())
    student = Network(args.warm)
    opt = optim.AdamW(learning_rate=args.lr, weight_decay=.0001)
    grad = nn.value_and_grad(student, objective)
    state = [student.state, opt.state]

    @partial(mx.compile, inputs=state, outputs=state)
    def step(batch):
        loss, g = grad(student, batch)
        opt.update(student, g)
        return loss

    mx.eval(state)
    start = time.monotonic()
    best, picked, best_epoch = math.inf, None, 0
    epochs = []
    for i in range(args.epochs):
        opt.learning_rate = args.lr*(.08+.92*(1+math.cos(math.pi*i/args.epochs))/2)
        rng.shuffle(shards)
        losses = []
        for part in shards:
            b = mx.array(samples(part))
            if len(b) < args.batch:
                raise ValueError('batch exceeds shard size')
            ix = mx.array(rng.permutation(len(b)).astype(np.int32))
            mx.eval(b, ix)
            for j in range(0, len(b)-args.batch+1, args.batch):
                value = step(b[ix[j:j+args.batch]])
                mx.async_eval(value, state)
                losses.append(value)
            mx.eval(state)
        average = float(mx.mean(mx.stack(losses)).item())
        report = metrics(student, dev)
        score = report['all']['student']['tv']
        if report['searched']:
            score = .5*(score+report['searched']['student']['tv'])
        if score < best:
            best, picked, best_epoch = score, student.pack(), i+1
        epochs.append({'epoch': i+1, 'loss': average, 'selection': score, **report})
        print(i+1, round(average, 6), round(score, 6), flush=True)
    dst = args.out/'student.wpk'
    digest = save(dst, [picked], [0., 0., TEMPERATURE, 0.])
    final = metrics(Network(dst), samples(test))
    settings = {'seed': args.seed, 'epochs': args.epochs, 'batch': args.batch, 'lr': args.lr,
                'warm_sha256': hashlib.sha256(args.warm.read_bytes()).hexdigest() if args.warm else None}
    record = {'settings': settings, 'mlx': mx.__version__, 'numpy': np.__version__,
              'train': sum(f.stat().st_size//560 for f in shards), 'dev_shard': len(shards),
              'test_shard': len(shards)+1, 'epochs': epochs, 'picked': best_epoch,
              'sha256': digest, 'test': final, 'seconds': time.monotonic()-start}
    with (args.out/'metrics.json').open('x') as f:
        json.dump(record, f, indent=2, allow_nan=False)
        f.write('\n')
    print('selected', best_epoch, digest, final['all'], flush=True)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('data', type=Path)
    ap.add_argument('out', type=Path)
    ap.add_argument('--seed', required=True, type=int)
    ap.add_argument('--warm', type=Path)
    ap.add_argument('--epochs', type=int, default=32)
    ap.add_argument('--lr', type=float, default=.0018)
    ap.add_argument('--batch', type=int, default=2048)
    teach(ap.parse_args())
