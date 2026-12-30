"""One further response iteration against an independently distilled peer.

The value target and action likelihood are learned in separate experiments.
Only internal snapshots and newly generated synthetic cards are inputs. Neither
the main study opponents nor the final study results are read by this script.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
from recipe import ROOT, VERSION, DIR, CONFIG, fingerprint, shard_cmd
from weights import read, save
from bundle import bundle


CONF = VERSION/'config'/'counter.json'
STORE = VERSION/'sparring'


def load(path):
    return json.loads(path.read_text())


def run(cmd, capture=False):
    return subprocess.run(list(map(str, cmd)), cwd=ROOT, check=True,
                          stdout=subprocess.PIPE if capture else None, text=True).stdout


def require(ok, label):
    if not ok:
        raise ValueError(label)


def fit(out, name, spec, parents, warm, jobs):
    data, model = out/('samples-'+name), out/('network-'+name)
    record = json.loads(run(shard_cmd(name, spec, parents, data, jobs), True))
    shards = [data/f'part-{i}.bin' for i in range(spec['parts'])]
    rows = [p.stat().st_size//512 for p in shards]
    require(sum(rows) == record['rows'] and record['hands'] == spec['parts']*spec['per']
            and all(n*512 == p.stat().st_size for p, n in zip(shards, rows)),
            'incomplete synthetic data')
    cfg = spec['fit']
    args = ['--actor'] if name == 'actor' else []
    for option in spec['flags']:
        if option.startswith('--repeat='):
            args += ['--repeats', option.split('=')[1]]
    run([sys.executable, '-B', DIR/'fit.py', data, model, '--warm', warm,
         '--seed', cfg['seed'], '--batch', cfg['batch'], '--epochs', cfg['epochs'],
         '--lr', cfg['lr'], *args])
    results = load(model/'metrics.json')
    results.pop('args')
    net = model/('epoch-%02d.wpk' % cfg['epochs'])
    require(len(results['epochs']) == cfg['epochs'] and
            results['train_examples'] == sum(rows[:-1]) and
            results['epochs'][-1]['sha256'] == fingerprint(net), 'bad fitted model')
    stats = dict(**record, shard0_sha256=fingerprint(shards[0]), validation_sha256=fingerprint(shards[-1]),
                 epoch_examples=sum(n//cfg['batch']*cfg['batch'] for n in rows[:-1]), **results)
    return net, stats


def checked_copy(src, dest, expected):
    require(fingerprint(src) == expected, 'hash mismatch for '+src.name)
    with src.open('rb') as f, dest.open('xb') as g:
        shutil.copyfileobj(f, g)


def main(out, source, jobs=2, frozen=False, replay=False):
    spec, catalog = load(CONF), load(CONFIG)
    room = load(VERSION/'release.json')['rooms'][0]
    mentor = room['file'][:-4]
    teacher = VERSION/'models'/room['file']
    student = source/'student.wpk'
    evidence = load(source/'student.json')
    require(fingerprint(teacher) == room['sha256'] == evidence['teacher']
            and fingerprint(student) == evidence['fit']['sha256'] == evidence['student']
            and evidence['config_sha256'] == fingerprint(VERSION/'config'/'teacher.json'),
            'unknown mentor or student')
    require(spec['mode'] == 'room0' and room['id'] == 0, 'unsupported room')
    release = catalog['resolve'][mentor]
    internal = set(load(VERSION/'config'/'teacher.json')['population'])
    names = {release['value']}
    for group in ['value', 'actor']:
        for key in spec[group]['inputs']:
            if key not in (['student', 'seeker'] if group == 'actor' else ['student']):
                require(key in internal and key in catalog['models'], 'unexpected parent '+key)
                names.add(key)
    out.mkdir(parents=True, exist_ok=False)
    prepared = out/'parents'
    run([sys.executable, '-B', DIR/'recipe.py', prepared, '--frozen', *sorted(names)], True)
    index = {k: prepared/(k+'.wpk') for k in names}
    index['student'] = student
    files = {}
    control = catalog['presets'][spec['control']]
    snapshot = load(VERSION/'training.json')
    saved = load(source/'counter.json') if frozen else None
    stats = {}
    for k in ['value', 'actor']:
        cfg = spec[k]
        init = cfg['fit']['warm']
        warm = VERSION/'snapshots'/(init+'.wpk')
        require(init in ('n7', 'actor3') and
                fingerprint(warm) == snapshot[init]['sha256'], 'unexpected initialization')
        parents = [index[x] for x in cfg['inputs']]
        name = k+'.wpk'
        if frozen:
            item = saved['training'][k]
            net = source/name
            if replay:
                tmp = out/('audit-'+k)
                run(shard_cmd(k, cfg, parents, tmp, jobs, True), True)
                require(fingerprint(tmp/'part-0.bin') == item['shard0_sha256'], 'dataset mismatch')
        else:
            net, item = fit(out, k, cfg, parents, warm, jobs)
        stat = {**item, 'parents': list(map(fingerprint, parents)), 'warm': fingerprint(warm)}
        require(stat['hands'] == cfg['parts']*cfg['per'] and stat['seed'] == cfg['seed']
                and len(stat['epochs']) == cfg['fit']['epochs'], 'changed recipe')
        stats[k] = stat
        checked_copy(net, out/name, stat['epochs'][-1]['sha256'])
        if k == 'value':
            path = out/'seeker.wpk'
            files[path.name] = save(path, read(out/name)[1], control)
            index['seeker'] = path
    base = index[release['value']]
    checked_copy(base, out/'base.wpk', fingerprint(base))
    files['base.wpk'] = fingerprint(base)
    prior = VERSION/'snapshots'/(release['actor']+'.wpk')
    require(fingerprint(prior) == snapshot[release['actor']]['sha256'], 'changed action model')
    # Factorial contrast. All four share the same search schedule.
    for k, value, actor in [('teacher', base, prior), ('reader', base, out/'actor.wpk'),
                             ('response', index['seeker'], prior),
                             ('both', index['seeker'], out/'actor.wpk')]:
        digest = bundle(out/(k+'.wpk'), value, actor, release['settings'])['sha256']
        if k == 'teacher':
            require(digest == room['sha256'], 'teacher regeneration failed')
        else:
            files[k+'.wpk'] = digest
    summary = dict(format='wpk2-counter-1', recipe=fingerprint(CONF), teacher=room['sha256'],
                   student=fingerprint(student), files=files, training=stats)
    if frozen:
        require(summary == saved, 'counter evidence mismatch')
        for name, digest in files.items():
            require(digest == fingerprint(source/name), 'stored artifact mismatch '+name)
    with (out/'counter.json').open('x') as f:
        json.dump(summary, f, indent=2, allow_nan=False)
        f.write('\n')
    print('PASS', 'repacked' if frozen else 'trained', sorted(files))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('output', type=Path)
    cli.add_argument('--source', type=Path, default=STORE)
    cli.add_argument('--jobs', type=int, choices=range(1, 13), default=2)
    cli.add_argument('--frozen', action='store_true', help='rebuild with recorded snapshots without MLX')
    cli.add_argument('--check-data', action='store_true', help='also replay first synthetic shards')
    args = cli.parse_args()
    main(args.output.resolve(), args.source.resolve(), args.jobs, args.frozen or args.check_data, args.check_data)

