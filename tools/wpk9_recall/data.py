"""Build disjoint synthetic sessions and keep digests of every generated shard."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time

root = Path(__file__).resolve().parents[2]
v = root/'versions/wpk9-v2'
folder = v/'recall'
recipe = json.loads((folder/'recipe.json').read_bytes())
def check(ok, msg='invalid gate experiment'):
    if not ok:
        raise ValueError(msg)

def digest(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def save(path, data):
    with path.open('x') as f:
        f.write(json.dumps(data, allow_nan=False, indent=2)+'\n')

def inputs(split):
    c = recipe[split]
    return [v/(k+'.wpk') for k in c['players']]

def manifest(split):
    path = 'build/wpk2_recall_data'
    files = [root/path, folder/'recipe.json', *inputs(split)]
    files.extend(root/k for k in [
        'include/wpk9_recall/retention.hpp','include/wpk9_fusion/memory.hpp',
        'include/wpk9_history/style.hpp','include/wpk9_drift/filter.hpp',
        'include/wpk9_drift/guard.hpp','include/wpk9_v2/simulation.hpp',
        'tools/wpk9_recall/collect.cpp','tools/wpk9_recall/data.py'])
    return {str(k.relative_to(root)):digest(k) for k in files}

def read(directory, split):
    c = recipe[split]
    check(split in ('training','test') and recipe['training']['seed'] != recipe['test']['seed'])
    d = json.loads((directory/'shards.json').read_bytes())
    check(d['sources']==manifest(split) and d['split']==split and d['settings']==c)
    check(d['hands']==c['chunks']*c['episodes']*c['hands'] and
        d['rows']==2*c['chunks']*c['episodes']*(c['hands']-10))
    check(list(d['parts'])==[f'part-{i}.bin' for i in range(c['chunks'])])
    for f,sha in d['parts'].items():
        check(digest(directory/f)==sha and (directory/f).stat().st_size==d['rows']//c['chunks']*256)
    return d

def collect(directory, split):
    start = time.monotonic()
    c = recipe[split]
    paths = inputs(split)
    src = manifest(split)
    check(not directory.exists(), 'provide a fresh directory')
    cmd = [root/'build/wpk2_recall_data', directory, *[str(c[k]) for k in ('seed','chunks','episodes','hands')],
           '1' if split=='test' else '0', *paths]
    subprocess.run(cmd, cwd=root, check=True)
    hands = c['chunks']*c['episodes']*c['hands']
    rows = 2*c['chunks']*c['episodes']*(c['hands']-10)
    parts = {f'part-{i}.bin':digest(directory/f'part-{i}.bin') for i in range(c['chunks'])}
    save(directory/'shards.json', dict(sources=src,split=split,settings=c,hands=hands,rows=rows,
        parts=parts,seconds=time.monotonic()-start))
    read(directory, split)
    print('PASS', split, hands, 'deals', rows, 'public observations')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('split',choices=('training','test'))
    p.add_argument('out',type=Path)
    a=p.parse_args()
    collect(a.out.resolve(), a.split)
