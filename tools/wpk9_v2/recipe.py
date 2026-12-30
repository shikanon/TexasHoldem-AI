"""Rebuild a selected WPK9 model without using an evaluation run as input.

Use --frozen for fast packaging from the supplied, checksummed snapshots.
Otherwise training runs in topological order with the local MLX interpreter.
The existing model store and evaluation directories are never overwritten.
"""
import argparse
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys

from bundle import bundle
from weights import read, save

ROOT = Path(__file__).resolve().parents[2]
VERSION = ROOT/'versions'/'wpk9-v2'
CONFIG = VERSION/'config'/'training.json'
DIR = Path(__file__).resolve().parent


def fingerprint(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda: f.read(1024*1024), b''):
            digest.update(block)
    return digest.hexdigest()


def shard_cmd(name, spec, inputs, dest, jobs, check=False):
    count = 2 if check and spec['share'] is None else 1 if check else spec['parts']
    binary = 'wpk2_deals' if spec['share'] is not None else 'wpk2_actions'
    return [ROOT/'build'/binary, dest, spec['seed'], spec['per'], count, jobs or spec['jobs'],
            *([] if spec['share'] is None else [spec['share']]), *spec['flags'], *inputs]


def execute(args):
    catalog = json.loads(CONFIG.read_text())
    out = args.output.resolve()
    if not args.plan:
        out.mkdir(parents=True, exist_ok=False)
    def run(cmd):
        cmd = list(map(str, cmd))
        print(shlex.join(cmd), flush=True)
        if not args.plan:
            subprocess.run(cmd, check=True, cwd=ROOT)

    def source(name):
        path = VERSION/'snapshots'/(name+'.wpk')
        if not args.plan:
            scores = json.loads((VERSION/'training.json').read_text())
            if fingerprint(path) != scores[name]['sha256']:
                raise ValueError('changed snapshot '+name)
        return path

    @lru_cache(None)
    def create(name):
        path = out/(name+'.wpk')
        if name in catalog['data']:
            spec = catalog['data'][name]
            if args.frozen:
                return source(name)
            fit = spec['fit']
            parents = [create(k) for k in spec['inputs']]
            warm = create(fit['warm']) if fit['warm'] else None
            data = out/('data-'+name)
            train = out/('train-'+name)
            run(shard_cmd(name, spec, parents, data, args.jobs))
            flags = ['--actor'] if spec['share'] is None else []
            for f in spec['flags']:
                if f.startswith('--repeat='):
                    flags += ['--repeats', f.split('=')[1]]
            run([sys.executable, '-B', DIR/'fit.py', data, train, '--seed', fit['seed'],
                 '--epochs', fit['epochs'], '--lr', fit['lr'], '--batch', fit['batch'], *flags,
                 *(['--warm', warm] if warm else [])])
            path = train/('epoch-%02d.wpk' % fit['epochs'])
            if not args.plan and not args.keep_data:
                # This private scratch directory was created by the call above.
                for i in range(spec['parts']):
                    (data/f'part-{i}.bin').unlink()
                data.rmdir()
        elif name in catalog['models']:
            spec = catalog['models'][name]
            values = [create(k) for k in spec['inputs']]
            if args.plan:
                print('package', name, *values)
                return path
            coeff = spec['tuning'] if 'tuning' in spec else catalog['presets'][spec['preset']]
            save(path, [v for k in values for v in read(k)[1]], coeff, spec.get('split', 0))
        elif name in catalog['resolve']:
            spec = catalog['resolve'][name]
            value = create(spec['value'])
            actor = create(spec['actor'])
            if args.plan:
                print('resolve', name, value, actor, spec['settings'])
                return path
            bundle(path, value, actor, spec['settings'])
        elif name in catalog['evolve']:
            spec = catalog['evolve'][name]
            options = list(spec['args'])
            if args.jobs:
                options[options.index('--jobs')+1] = args.jobs
            run([sys.executable, '-B', DIR/'breed.py', out/name,
                 *[create(k) for k in spec['inputs']], *options])
            return out/name
        else:
            raise ValueError('unknown recipe target '+name)
        if not args.plan:
            print(name, path, fingerprint(path), flush=True)
        return path

    for name in args.targets:
        if args.check_data:
            spec = catalog['data'][name]
            dest = out/('audit-'+name)
            run(shard_cmd(name, spec, [create(k) for k in spec['inputs']], dest, 1, True))
            if not args.plan:
                record = json.loads((VERSION/'training.json').read_text())[name]
                if fingerprint(dest/'part-0.bin') != record['shard0_sha256']:
                    raise ValueError('shard digest differs '+name)
                print('verified', name)
                if not args.keep_data:
                    shutil.rmtree(dest)
        else:
            create(name)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('targets', nargs='+')
    parser.add_argument('--plan', action='store_true')
    parser.add_argument('--jobs', type=int, choices=range(1, 13))
    parser.add_argument('--frozen', action='store_true')
    parser.add_argument('--keep-data', action='store_true')
    parser.add_argument('--check-data', action='store_true', help='audit the first shard from recorded parents')
    opts = parser.parse_args()
    if opts.check_data:
        opts.frozen = True
    execute(opts)
