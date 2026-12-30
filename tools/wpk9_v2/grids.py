"""Record all preflop action distributions from the checksummed local models."""
from pathlib import Path
import argparse
import json
import math

from probe import probe, SPOTS
from recipe import ROOT, VERSION, fingerprint


def generate(spec):
    room = spec['id']
    engine = spec['engine']
    model = VERSION/'models'/spec['file']
    if engine not in ('wpk2', 'wpk2r', 'wpk2e') or model.parent.resolve() != (VERSION/'models').resolve():
        raise ValueError('invalid manifest')
    if spec['sha256'] != fingerprint(model):
        raise ValueError('changed model')
    data = probe(ROOT/'build'/engine, model, room)
    if set(data) != set(SPOTS):
        raise ValueError('missing public path')
    for spot, entry in data.items():
        hands = entry['hands']
        if len(hands) != 169:
            raise ValueError('incomplete grid')
        for label, p in hands.items():
            if not math.isclose(sum(p.values()), 1, abs_tol=1e-5) or not all(0 <= v <= 1 for v in p.values()):
                raise ValueError((room, spot, label))
    print(room, spec['file'], len(data)*169, flush=True)
    return {'id': room, 'sha256': spec['sha256'], 'data': data}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dest', type=Path)
    args = parser.parse_args()
    if args.dest.exists():
        parser.error('use a new output file')
    manifest = json.loads((VERSION/'release.json').read_text())
    if [s['id'] for s in manifest['rooms']] != list(range(6)):
        raise ValueError('incomplete room list')
    results = [generate(s) for s in manifest['rooms']]
    with args.dest.open('x') as f:
        json.dump(results, f, separators=(',', ':'), allow_nan=False)
        f.write('\n')
