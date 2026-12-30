"""Fit the same small temporal input layer with each response actor held fixed."""
from functools import partial
from pathlib import Path
import math
import struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'wpk9_history'))
from fit_history import Adapter, Network, evaluate, loss, read_rows, check, mx, nn, np, optim
from recipe import fingerprint


def objective(dev):
    return (.5*dev['all']['gain_nats'] + .25*dev['heads_up']['gain_nats'] +
            .25*dev['multiway']['gain_nats'])


def train(frozen, shards, output, cfg):
    b, prior, seed = cfg['batch'], cfg['field'], cfg['seed']
    mx.random.seed(seed)
    rng = np.random.default_rng(seed)
    net = Network(frozen)
    adapter = Adapter()
    opt = optim.AdamW(learning_rate=cfg['lr'], weight_decay=.0005)
    gradient = nn.value_and_grad(adapter, lambda m, x: loss(m, x, net, prior))
    state = [adapter.state, opt.state]
    mx.eval(net.parameters(), state)

    @partial(mx.compile, inputs=state, outputs=state)
    def step(x):
        value, grad = gradient(adapter, x)
        opt.update(adapter, grad)
        return value

    train_files = list(shards[:-2])
    dev = read_rows(shards[-2])
    epoch_rows = sum(p.stat().st_size//608//b*b for p in train_files)
    items, best, selected = [], None, None
    for epoch in range(1, cfg['epochs']+1):
        opt.learning_rate = cfg['lr']*(.08+.92*(1+math.cos((epoch-1)*math.pi/cfg['epochs']))/2)
        rng.shuffle(train_files)
        losses = []
        for f in train_files:
            x = mx.array(read_rows(f))
            perm = mx.array(rng.permutation(len(x)).astype(np.int32))
            mx.eval(x, perm)
            for j in range(0, len(x)-b+1, b):
                value = step(x[perm[j:j+b]])
                mx.async_eval(value, state)
                losses.append(value)
            mx.eval(state)
        if len(losses)*b != epoch_rows:
            raise ValueError('missing conditioning examples')
        report = evaluate(adapter, net, dev, prior)
        record = dict(epoch=epoch, loss=float(mx.mean(mx.stack(losses)).item()), dev=report,
                      quality=objective(report))
        items.append(record)
        if best is None or record['quality'] > selected['quality']:
            best = np.asarray(adapter.w).astype('<f4', copy=True)
            selected = record
        print(output.name, 'epoch', epoch, 'validation', round(record['quality'], 6), flush=True)
    if best is None or not np.isfinite(best).all() or np.max(abs(best)) > 24:
        raise ValueError('invalid conditioning parameters')
    adapter.w = mx.array(best)
    with mx.stream(mx.cpu):
        test = evaluate(adapter, net, read_rows(shards[-1]), prior)
    payload = best.tobytes()
    with output.open('xb') as f:
        f.write(struct.pack('<4I', 0x31485057, 1, 24, 97) + frozen.read_bytes()[-8:] +
                payload + check(payload))
    return dict(frozen=fingerprint(frozen), model=fingerprint(output), epoch_rows=epoch_rows,
                selected=selected['epoch'], epochs=items, test=test, mlx=mx.__version__, numpy=np.__version__)
