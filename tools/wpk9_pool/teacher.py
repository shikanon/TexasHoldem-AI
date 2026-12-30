"""Distil a frozen counter-strategy using only fresh synthetic games."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'wpk9_v2'))
from counter import load, require, run, checked_copy, CONFIG, VERSION, DIR, ROOT, fingerprint

POOL = VERSION/'pool'
OLD = VERSION/'sparring'
SPEC = POOL/'training.json'
ALLOWED = {'s7p', 's47p', 's7res', 'mix7r', 's7duo', 's6', 's5', 'sh47', 's7'}


def write(path, data):
    with path.open('x') as f:
        json.dump(data, f, indent=2, allow_nan=False)
        f.write('\n')


def parents(out):
    spec, catalog = load(SPEC), load(CONFIG)
    cfg = spec['teacher']
    known = load(OLD/'counter.json')
    require(known['student'] == fingerprint(OLD/'student.wpk') and
            known['files']['both.wpk'] == fingerprint(OLD/'both.wpk') and cfg['name'] == 'both',
            'different frozen teacher')
    pop = {k: OLD/(k+'.wpk') for k in ['student', 'seeker', 'actor', 'value', 'both']}
    for k in ['actor', 'value']:
        require(fingerprint(pop[k]) == known['training'][k]['epochs'][-1]['sha256'], 'different warm start')
    require(fingerprint(pop['seeker']) == known['files']['seeker.wpk'], 'changed response')
    for k in ALLOWED:
        require(k in catalog['models'] and
                not set(catalog['models'][k]['inputs']) & {'red', 'warden'}, 'unexpected teacher rival')
    run([sys.executable, '-B', DIR/'recipe.py', out, '--frozen', *sorted(ALLOWED)], True)
    pop.update({k: out/(k+'.wpk') for k in ALLOWED})
    return pop


def distill(out, jobs):
    out.mkdir(parents=True, exist_ok=False)
    cfg = load(SPEC)['teacher']
    roster = parents(out/'parents')
    population = [roster[k] for k in cfg['population']]
    teacher = roster[cfg['name']]
    worker = ROOT/'build'/'wpk2_teacher'
    data, fit = out/'examples', out/'fit'
    gen = json.loads(run([worker, data, cfg['seed'], cfg['per'], cfg['parts'], jobs,
                          cfg['room'], teacher, *population], True))
    require(gen['deals'] == cfg['per']*cfg['parts'] and gen['room'] == 0 and
            len(gen['shards']) == cfg['parts'], 'incomplete population distillation')
    shards = [data/f'part-{i}.bin' for i in range(cfg['parts'])]
    require(all(p.stat().st_size == 560*x['rows'] for p, x in zip(shards, gen['shards'])),
            'wrong distillation row count')
    hyper = cfg['fit']
    warm = roster[hyper['warm']]
    run([sys.executable, '-B', DIR/'student.py', data, fit, '--warm', warm,
         '--seed', hyper['seed'], '--batch', hyper['batch'], '--epochs', hyper['epochs'], '--lr', hyper['lr']])
    trained = load(fit/'metrics.json')
    net = out/'student2.wpk'
    checked_copy(fit/'student.wpk', net, trained['sha256'])
    audit = json.loads(run([worker, '--audit', net, shards[-1]], True))
    test = trained['test']
    require(audit['rows'] == test['all']['n'] and audit['searched'] == test['searched']['n'] and
            abs(audit['tv'] - test['all']['student']['tv']) < 1.e-5 and
            abs(audit['search_tv'] - test['searched']['student']['tv']) < 1.e-5, 'export mismatch')
    result = dict(recipe=fingerprint(SPEC), teacher=fingerprint(teacher), warm=fingerprint(warm),
                  student=fingerprint(net), parents={k: fingerprint(p) for k, p in roster.items()},
                  shards=list(map(fingerprint, shards)), generation=gen, fit=trained, cpu=audit)
    write(out/'distill.json', result)
    print('PASS counter teacher', gen['deals'], audit, flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('out', type=Path)
    cli.add_argument('--jobs', type=int, choices=range(1, 13), default=1)
    args = cli.parse_args()
    distill(args.out.resolve(), args.jobs)
