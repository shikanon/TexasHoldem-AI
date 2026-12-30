"""Generate independent history-conditioned observations or replay one shard."""
import argparse
import json
from pathlib import Path
import sys
import subprocess
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'wpk9_v2'))
from recipe import ROOT, VERSION, DIR, CONFIG, fingerprint

SPEC = VERSION/'config'/'history.json'


def generate(dest, jobs, check):
    c = json.loads(SPEC.read_text())
    catalog = json.loads(CONFIG.read_text())
    dest.mkdir(parents=True, exist_ok=False)
    parents = dest/'parents'
    names = c['population']
    if not all(k in catalog['models'] and not set(catalog['models'][k]['inputs']) & {'red', 'warden'}
               for k in names):
        raise ValueError('unexpected history training population')
    subprocess.run([sys.executable, '-B', DIR/'recipe.py', parents, '--frozen', *names],
                   stdout=subprocess.PIPE, cwd=ROOT, check=True)
    paths = [parents/(k+'.wpk') for k in names]
    data = dest/'samples'
    n = 1 if check else c['parts']
    values = [ROOT/'build'/'wpk2_sessions', data, c['seed'], n, c['episodes'], c['hands'], jobs, *paths]
    gen = json.loads(subprocess.check_output([str(k) for k in values], cwd=ROOT))
    shards = [data/f'part-{i}.bin' for i in range(n)]
    sizes = [p.stat().st_size for p in shards]
    if (any(not x or x % 608 for x in sizes) or sum(sizes) != gen['rows']*608 or
            n*c['episodes']*c['hands'] != gen['hands']):
        raise ValueError('missing observations')
    gen.update(spec=fingerprint(SPEC), parents=dict(zip(names, map(fingerprint, paths))),
               first=fingerprint(shards[0]), last=fingerprint(shards[-1]),
               shards=n, train_rows=sum(sizes[:-2])//608)
    if check:
        record = json.loads((VERSION/'history'/'training.json').read_text())['generator']
        if any(record[k] != gen[k] for k in ('spec', 'parents', 'first')):
            raise ValueError('generation mismatch')
        print('PASS session replay')
    with (dest/'generator.json').open('x') as f:
        json.dump(gen, f, indent=2)
        f.write('\n')
    print(gen['hands'], 'deals', gen['rows'], 'observations', gen['switches'], 'switches')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output', type=Path)
    cli.add_argument('--jobs', type=int, choices=range(1, 13), default=2)
    cli.add_argument('--check-data', action='store_true')
    args = cli.parse_args()
    generate(args.output.resolve(), args.jobs, args.check_data)

