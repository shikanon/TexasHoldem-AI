"""Evaluate every preflop class using its physical combination count."""
from pathlib import Path
import argparse
import json
import subprocess

RANK = '23456789TJQKA'
START = {"op":"decide","profile":"wpk9-each-1sb","button":8,"sb":3,"bb":6,"stack":[600,600,600,600,600,600,600,600,600],"mode":"flop_only","rounding":"floor","allocation":"proportional","actions":[],"board":"","seat":2,"hole":"AcAh","continuation":"blueprint","iterations":5408,"budget_ms":2400,"seed":17}
SPOTS = {
    'UTG': [],
    'CO': ['f'] * 5,
    'BTN': ['f'] * 6,
    'SB': ['f'] * 7,
    'vsEP': ['r18'] + ['f'] * 5,
    'BBvsEP': ['r18'] + ['f'] * 7,
    'BBvsBTN': ['f'] * 6 + ['r18', 'f'],
    'BBvsUTG+2': ['r18','c','f','f','c','f','f','f'],
    'vs3bet': ['r18'] + ['f'] * 5 + ['r60','f','f'],
    'vs4bet': ['r18'] + ['f'] * 5 + ['r60','f','f','r150'],
    'vsJam': ['r18'] + ['f'] * 5 + ['r60','f','f','r597'],
    'vsColdJam': ['r597'] + ['f'] * 5,
    'vsDeepJam': ['r18','r54','r597','f','f','f','f','f','f','f'],
    'blindWar': ['f'] * 7 + ['r18','r72'],
}


def combos():
    for i, a in enumerate(RANK):
        for j, b in enumerate(RANK):
            name = a+b if i == j else a+b+'s' if i > j else b+a+'o'
            yield name, a+'s'+b+('s' if i > j else 'd'), (6 if i == j else 4 if i > j else 12)


def request(key, room):
    actions = []
    folded = set()
    actor = 2
    for move in SPOTS[key]:
        actions.append([actor, 'r594' if room >= 3 and move == 'r597' else move])
        if move == 'f':
            folded.add(actor)
        actor = (actor+1) % 9
        while actor in folded:
            actor = (actor+1) % 9
    return dict(START, actions=actions, seat=actor, profile='wpk9-each-1bb' if room >= 3 else 'wpk9-each-1sb',
                mode=['flop_only','every_hand','fixed100'][room % 3])


def probe(binary, model, room):
    reqs = [(key, hand, mass, dict(request(key, room), hole=h)) for key in SPOTS for hand, h, mass in combos()]
    proc = subprocess.run([binary, model], input=''.join(json.dumps(q)+'\n' for *_, q in reqs), check=True,
                          text=True, stdout=subprocess.PIPE)
    data = {}
    lines = proc.stdout.splitlines()
    if len(reqs) != len(lines):
        raise ValueError('incomplete response')
    for (key, hand, mass, q), line in zip(reqs, lines):
        r = json.loads(line)
        if 'error' in r:
            raise ValueError((key, r, q))
        prob = dict(zip(r['actions'], r['prob']))
        item = data.setdefault(key, {'call': 0., 'raise': 0., 'avg_to': 0., 'hands': {}})
        item['hands'][hand] = prob
        item['call'] += prob.get('c', 0.) * mass / 1326
        item['raise'] += sum(p for k, p in prob.items() if k.startswith('r')) * mass / 1326
        item['avg_to'] += sum(p * int(k[1:]) for k, p in prob.items() if k.startswith('r')) * mass / 1326
    for item in data.values():
        item['avg_to'] /= max(item['raise'], 1e-9)
    return data


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('models', nargs='+')
    ap.add_argument('--room', type=int, choices=range(6), default=0)
    ap.add_argument('--binary', default='build/wpk2')
    ap.add_argument('--output')
    args = ap.parse_args()
    all_data = {}
    for path in args.models:
        data = probe(args.binary, path, args.room)
        all_data[path] = data
        print(path, 'call/raise %, average raise to, AA KK QQ JJ TT AKs AQs A5s 88 55 72o')
        for key, d in data.items():
            picks = [max(d['hands'][h], key=d['hands'][h].get) for h in 'AA KK QQ JJ TT AKs AQs A5s 88 55 72o'.split()]
            print('%12s %5.1f %5.1f %4.0f' % (key, 100*d['call'], 100*d['raise'], d['avg_to']), *picks)
    if args.output:
        with Path(args.output).open('x') as f:
            json.dump(all_data, f, separators=(',', ':'))
