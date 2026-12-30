"""Bind a calibrated value net, action model and bounded inference schedule."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import struct

from weights import read, check

DEFAULTS = dict(pre=0., post=.65, closing=.89, field=.62, tempering=.89,
                uncertainty=.38, risk=.026, temperature=.014, samples=384,
                opponents=3, pre_min=110, post_min=60, pre_raises=2,
                gate=0., prior_samples=48, offgrid=.38)


def bundle(out, value, likelihood, settings):
    v, a = read(value), read(likelihood)
    if len(v[0]) != 16 or len(a[1]) != 1 or len(a[0]) != 4:
        raise ValueError('expected calibrated value and single action likelihood network')
    if set(settings)-set(DEFAULTS) or any(not math.isfinite(x) for x in settings.values()):
        raise ValueError('invalid search schedule')
    hp = {**DEFAULTS, **settings}
    vs = Path(value).read_bytes()
    act = Path(likelihood).read_bytes()
    payload = struct.pack('<16f', *hp.values()) + vs + act
    data = struct.pack('<4I', 0x524b5057, 1, len(vs), len(act)) + payload + check(payload)
    with Path(out).open('xb') as f:
        f.write(data)
    return dict(settings=hp, sha256=hashlib.sha256(data).hexdigest())


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('out')
    cli.add_argument('value')
    cli.add_argument('likelihood')
    cli.add_argument('--settings', type=json.loads, default={})
    args = cli.parse_args()
    print(json.dumps(bundle(args.out, args.value, args.likelihood, args.settings)))
