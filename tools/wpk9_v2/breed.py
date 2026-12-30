"""Offline population search. Only synthetic training panels; no test score input."""
import argparse
import json
import math
import random
from pathlib import Path
import statistics
import subprocess
import time

from weights import read, save

# risk, pre size, temperature, pressure, anchor weights, assumed range width,
# entry, raise, size adjustment, postflop defense, attack, sizing, risk,
# temperature and reliability of out-of-distribution extrapolation.
INITIAL = [.055, .012, .019, 0, .60, .58, 1.05, .006, .004, .012, -.008, .005, .01, .08, .021, 1.82]
MIN = [0, 0, .005, -.04, .10, .22, .51, -.055, -.04, -.04, -.110, -.055, -.045, 0, .005, 1.15]
MAX = [.29, .090, .047, .05, .94, .96, 1.75, .053, .07, .085, .055, .082, .068, .32, .062, 2]
STD = [.052, .017, .008, .015, .185, .19, .27, .018, .025, .018, .039, .031, .021, .088, .014, .29]


def evolve(source, n, rng, scale):
    new = [max(lo, min(hi, v+rng.gauss(0, sd*scale))) if rng.random() < .7 else v
           for v, lo, hi, sd in zip(source['tuning'], MIN, MAX, STD)]
    ids = list(source['ids'])
    if rng.random() < .35:
        i = rng.randrange(n)
        if len(ids) > 1 and rng.random() < .33:
            ids.pop(rng.randrange(len(ids)))
        elif len(ids) < 3 and rng.random() < .68:
            ids.append(i)
        else:
            ids[rng.randrange(len(ids))] = i
    return dict(ids=sorted(ids), tuning=[round(v, 5) for v in new])


def metrics(rows):
    net = sorted(x[0]/6 for x in rows)
    # Recalculate each policy's tail in 100-hand windows.
    worst = statistics.mean(net[:math.ceil(len(net)*.05)])
    return [round(x, 4) for x in (statistics.mean(net), statistics.stdev(net),
                                  worst, statistics.mean(r[2] for r in rows))]


def fitness(panels, arm, risk):
    stats = [metrics(p['arms'][arm]) for p in panels]
    values = []
    for ev, sd, worst, _ in stats:
        # Limit the leverage of any one exploitable population. ES shortfall
        # and variance are costs in the objective, never extra winnings.
        values.append(170 * math.tanh(ev/170) - risk*(.30*sd+.095*(-worst)))
    score = .78*statistics.mean(values) + .22*min(values)
    return round(score, 4), stats


def run(args):
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=False)
    rng = random.Random(args.seed)
    t = time.monotonic()
    models = [read(f)[1][0] for f in args.files]
    if len(models)<3 or args.population<max(8, len(models)) or args.blocks<3:
        raise ValueError('need a real population and at least three blocks')
    n = len(models)
    initial = [dict(ids=[i], tuning=INITIAL) for i in range(n)]
    elite = initial + [dict(ids=[n-1,n-2], tuning=INITIAL)]
    teachers = {f'm{i}': path for i, path in enumerate(args.files)}
    for i in range(n):
        name = out/f'fixed-{i}.wpk'
        save(name, [models[i]], INITIAL)
        teachers[f's{i}'] = str(name)
    start = dict(args=vars(args), initial=INITIAL, generations=[])
    for g in range(args.generations):
        field = elite.copy()
        while len(field)<args.population:
            p = rng.choice(initial if rng.random()<.14 else elite)
            field.append(evolve(p, n, rng, max(.38, 1.13-g/args.generations)))
        paths = {}
        for i, p in enumerate(field):
            key = f'g{g:02d}a{i:02d}'
            name = out/(key+'.wpk')
            save(name, [models[k] for k in p['ids']], p['tuning'])
            paths[key] = str(name)
        # A changing training mixture and a panel of previous champions.
        tables = dict(styles=['random']*8, old=['v4']*8,
                      shifts=['loose','tight','sticky','polar','v4','random','random','sticky'])
        snapshots = list(teachers)
        for j in range(2):
            tables[f'history{j}'] = rng.choices(snapshots, k=8)
        tables['pressure'] = [f'm{g%n}']*8
        tables['recent'] = rng.choices(snapshots[-min(len(snapshots),5):], k=8)
        if g:
            tables['champion'] = [f't{g-1}']*8
        tables['match'] = [f's{(g+1)%n}', 'random', 'v4', 'tight', 'polar', 'v4', f'm{n-1}', 'random']
        room = args.rooms[g % len(args.rooms)]
        cfg = dict(seed=args.seed+g*9973, arms=list(paths), models={**teachers, **paths},
                   tables=tables, jobs=args.jobs, blocks=args.blocks, rooms=[room])
        config_path = out/f'gen-{g:02}.json'
        config_path.write_text(json.dumps(cfg, indent=2)+'\n')
        with (out/f'gen-{g:02}.log').open('w') as log:
            raw = subprocess.check_output([args.binary, config_path], stderr=log)
        data = json.loads(raw)
        rank = []
        for key, p in zip(paths, field):
            fit, results = fitness(data['panels'], key, args.risk)
            rank.append(dict(key=key, fitness=fit, results=results, policy=p))
        rank.sort(key=lambda a:-a['fitness'])
        teachers[f't{g}'] = paths[rank[0]['key']]
        elite = [k['policy'] for k in rank[:max(3,args.population//5)]]
        start['generations'].append(dict(room=room,tables=list(tables),rank=rank))
        (out/'summary.json').write_text(json.dumps(start, separators=(',',':'))+'\n')
        print(g, room, rank[0]['key'], rank[0]['fitness'], rank[0]['policy'],
              [round(k[0]) for k in rank[0]['results']], round(time.monotonic()-t, 1), flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('output')
    cli.add_argument('files', nargs='+')
    cli.add_argument('--binary',default='build/wpk2_arena')
    cli.add_argument('--seed',type=int,required=True)
    cli.add_argument('--blocks',type=int,default=12)
    cli.add_argument('--population',type=int,default=18)
    cli.add_argument('--generations',type=int,default=12)
    cli.add_argument('--jobs',type=int,default=6)
    cli.add_argument('--risk',type=float,default=.65)
    cli.add_argument('--rooms',type=int,nargs='+',default=[0,0,3,1])
    run(cli.parse_args())
