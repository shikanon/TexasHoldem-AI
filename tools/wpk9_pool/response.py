"""One more generation against the previous two students and internal opponents.
The only empirical inputs are the named local networks and freshly simulated deals.
"""
from pathlib import Path
import argparse
import json

from teacher import write, load, checked_copy, run, require, fingerprint, SPEC, OLD, ROOT, CONFIG, ALLOWED
from counter import fit, read, save, bundle


def train(source, out, jobs):
    cfg = load(SPEC)
    initial = load(source/'distill.json')
    require(initial['recipe'] == fingerprint(SPEC) and
            initial['teacher'] == fingerprint(OLD/'both.wpk') and
            initial['student'] == fingerprint(source/'student2.wpk'), 'inconsistent teacher')
    out.mkdir(parents=True, exist_ok=False)
    models = {k: (source/'parents' if k in ALLOWED else OLD)/(k+'.wpk') for k in initial['parents']}
    require({k: fingerprint(v) for k, v in models.items()} == initial['parents'], 'different population')
    models['student2'] = source/'student2.wpk'
    catalog = load(CONFIG)
    control = catalog['presets'][cfg['control']]
    search = catalog['resolve'][cfg['search']]['settings']
    record = dict(format='wpk9-response-two', recipe=fingerprint(SPEC),
                  distill=fingerprint(source/'distill.json'), files={})
    for name in ['value', 'actor']:
        spec = cfg[name]
        parents = [models[k] for k in spec['inputs']]
        warm = models[spec['fit']['warm']]
        path, evidence = fit(out, name, spec, parents, warm, jobs)
        dest = out/(name+'2.wpk')
        checked_copy(path, dest, evidence['epochs'][-1]['sha256'])
        record[name] = dict(training=evidence, warm=fingerprint(warm), parents=list(map(fingerprint, parents)))
        record['files'][dest.name] = fingerprint(dest)
        if name == 'value':
            models['seeker2'] = out/'seeker2.wpk'
            record['files']['seeker2.wpk'] = save(models['seeker2'], read(dest)[1], control)
    result = bundle(out/'both2.wpk', models['seeker2'], out/'actor2.wpk', search)
    record['files']['both2.wpk'] = result['sha256']
    record['schedule'] = result['settings']
    write(out/'response.json', record)
    print('PASS two new response networks', record['files'], flush=True)
    history = cfg['history']
    paths = [models[k] for k in history['inputs']]
    data = out/'sessions'
    generator = ROOT/'build'/'wpk2_sessions'
    counts = json.loads(run([generator, data, history['seed'], history['parts'], history['episodes'],
                             history['hands'], jobs, *paths], True))
    shards = [data/f'part-{i}.bin' for i in range(history['parts'])]
    require(counts['hands'] == history['parts']*history['episodes']*history['hands'] and
            sum(x.stat().st_size for x in shards) == 608*counts['rows'] and
            all(x.stat().st_size%608 == 0 for x in shards), 'incomplete histories')
    stats = dict(recipe=fingerprint(SPEC), response=fingerprint(out/'response.json'), records=counts,
                 parents=list(map(fingerprint, paths)), shards=list(map(fingerprint, shards)))
    write(out/'histories.json', stats)
    print('PASS session observations', counts, flush=True)


def condition(out):
    from condition import train
    cfg = load(SPEC)['history']
    data = load(out/'histories.json')
    shards = [out/'sessions'/f'part-{i}.bin' for i in range(cfg['parts'])]
    require(data['recipe'] == fingerprint(SPEC) and data['shards'] == list(map(fingerprint, shards)),
            'changed conditioning sample')
    for k, frozen in [('first', OLD/'actor.wpk'), ('second', out/'actor2.wpk')]:
        path = out/(k+'.wph')
        item = train(frozen, shards, path, cfg['fit'])
        write(out/(k+'.json'), item)
        print('PASS', k, item['selected'], item['test']['all'], flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('source', type=Path)
    cli.add_argument('output', type=Path)
    cli.add_argument('--jobs', type=int, choices=range(1, 13), default=1)
    cli.add_argument('--condition-only', action='store_true')
    args = cli.parse_args()
    if not args.condition_only:
        train(args.source.resolve(), args.output.resolve(), args.jobs)
    condition(args.output.resolve())
