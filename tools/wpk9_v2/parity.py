"""Compare development and release engine replies, ignoring wall time only.

Uses no deal logs. A matching build can also be checked against the archived
numeric reply digests without retaining the development executables.
"""
import argparse
import hashlib
import json
from pathlib import Path
import random
import subprocess
from probe import combos, request, SPOTS
from recipe import ROOT, VERSION, fingerprint

DECK = [rank+suit for rank in '23456789TJQKA' for suit in 'cdhs']


def requests(room):
    rng = random.Random(889137 + room)
    for key in SPOTS:
        q = request(key, room)
        for index, (_, hole, _) in enumerate(combos()):
            yield dict(q, hole=hole, seed=719+index*63329)
    for raw in (VERSION/'examples/public.jsonl').read_text().splitlines()[1:5]:
        spot = json.loads(raw)
        panel = request('UTG', room)
        spot.update(profile=panel['profile'], mode=panel['mode'])
        if room >= 3:
            spot['actions'] = [[i, {'r537':'r534','r597':'r594'}.get(s,s)] for i,s in spot['actions']]
        for _ in range(36):
            cards = rng.sample(DECK, k=2+len(spot['board'])//2)
            yield dict(spot, seed=rng.randrange(1<<31), hole=''.join(cards[:2]), board=''.join(cards[2:]))


def evaluate(worker, path, data):
    raw = ''.join(json.dumps(q)+'\n' for q in data)
    rows = subprocess.check_output([worker, path], input=raw, text=True).splitlines()
    if len(rows) != len(data):
        raise ValueError('truncated replies')
    digest = hashlib.sha256()
    for q, s in zip(data, rows):
        result = json.loads(s)
        result.pop('elapsed_ms', None)
        if result.get('error') or result['limited'] or result['action'] not in result['actions']:
            raise ValueError((q, result))
        digest.update((json.dumps(result, sort_keys=True, separators=(',', ':'))+'\n').encode())
    return digest.hexdigest()


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--labels', nargs=6)
    cli.add_argument('--model-dir', type=Path)
    cli.add_argument('--old', type=Path)
    cli.add_argument('--out', type=Path)
    cli.add_argument('--check', type=Path)
    args = cli.parse_args()
    if bool(args.labels) != bool(args.model_dir):
        cli.error('use --labels and --model-dir together')
    labels = args.labels or [r['file'][:-4] for r in json.loads((VERSION/'release.json').read_text())['rooms']]
    results = []
    for panel, label in enumerate(labels):
        path = (args.model_dir or VERSION/'models')/(label+'.wpk')
        engine = ROOT/'build/wpk2e'
        data = list(requests(panel))
        digest = evaluate(engine, path, data)
        if args.old and evaluate(args.old, path, data) != digest:
            raise ValueError('development binary differs')
        results.append(dict(room=panel, model=label, weights=fingerprint(path), n=len(data), replies=digest))
        print(panel, label, digest[:16], len(data), flush=True)
    if args.check and json.loads(args.check.read_text())['rooms'] != results:
        raise ValueError('numerical identity differs')
    if args.out:
        result = dict(format='wpk2-equivalence-1', binary=fingerprint(engine),
                      prior=fingerprint(args.old) if args.old else None, rooms=results)
        with args.out.open('x') as f:
            json.dump(result, f, indent=2)
            f.write('\n')
