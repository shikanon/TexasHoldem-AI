"""Reconstruct and verify generation two without MLX, a player account, or an evaluation ledger."""
import argparse
import math
import struct
from pathlib import Path
from tempfile import TemporaryDirectory

from teacher import parents, OLD, POOL, ROOT, CONFIG, SPEC, write, fingerprint, load, checked_copy, require
from weights import save, read, check
from bundle import bundle

SOURCES = ['tools/wpk9_pool/'+k+'.py' for k in ['teacher', 'response', 'condition', 'check']] + [
    'tools/wpk9_history/fit_history.py', 'tools/wpk9_history/sessions.cpp',
    'tools/wpk9_v2/teacher.cpp', 'tools/wpk9_v2/student.py', 'tools/wpk9_v2/fit.py',
    'tools/wpk9_v2/counter.py', 'tools/wpk9_v2/weights.py', 'tools/wpk9_v2/bundle.py',
    'tools/wpk9_v2/recipe.py', 'tools/wpk9_v2/deals.cpp', 'tools/wpk9_v2/actions.cpp']
STUDENT = ['distill.json', 'student2.wpk']
RESPONSE = ['value2.wpk', 'seeker2.wpk', 'actor2.wpk', 'both2.wpk', 'response.json',
            'first.json', 'first.wph', 'second.json', 'second.wph', 'histories.json']


def verify_student(source, cfg, population):
    report = load(source/'distill.json')
    gen, fit, cpu = report['generation'], report['fit'], report['cpu']
    hyper = dict(cfg['fit'])
    warm = fingerprint(population[hyper.pop('warm')])
    shards = gen['shards']
    require(report['recipe'] == fingerprint(SPEC) and report['warm'] == warm and
            report['teacher'] == fingerprint(OLD/'both.wpk') and
            report['student'] == fit['sha256'] == fingerprint(source/'student2.wpk') and
            report['parents'] == {k: fingerprint(v) for k, v in population.items()}, 'different teacher')
    require(gen['seed'] == cfg['seed'] and gen['room'] == cfg['room'] == 0 and
            len(shards) == len(report['shards']) == cfg['parts'] and gen['deals'] == cfg['parts']*cfg['per']
            and all(sum(a['street']) == a['rows'] and 0 <= a['changed'] <= a['adopted'] <= a['rows']
                    and a['limited'] >= 0 for a in shards), 'distillation coverage')
    require(fit['settings'] == dict(hyper, warm_sha256=warm) and
            fit['train'] == sum(r['rows'] for r in shards[:-2]) and fit['dev_shard'] == len(shards)-2 and
            fit['test_shard'] == len(shards)-1 and len(fit['epochs']) == hyper['epochs'] and
            min(fit['epochs'], key=lambda e: e['selection'])['epoch'] == fit['picked'], 'wrong epoch or split')
    for i, item in enumerate(fit['epochs']):
        require(item['epoch'] == i+1 and item['all']['n'] == shards[-2]['rows'] and
                item['searched']['n'] == shards[-2]['adopted'] and
                item['selection'] == (item['all']['student']['tv']+item['searched']['student']['tv'])/2,
                'wrong score')
    for k, n, tv in [('all', 'rows', 'tv'), ('searched', 'searched', 'search_tv')]:
        require(cpu[n] == fit['test'][k]['n'] == shards[-1]['rows' if k == 'all' else 'adopted'] and
                abs(cpu[tv] - fit['test'][k]['student']['tv']) < 1.e-5, 'different CPU result')
    params, networks = read(source/'student2.wpk')
    require(len(networks) == 1 and len(params) == 4 and params[0] == params[1] == params[3] == 0 and
            abs(params[2]-.032) < 1.e-5, 'different student shape')


def verify_actor(out, name, actor, cfg):
    item, path = load(out/(name+'.json')), out/(name+'.wph')
    raw, target = path.read_bytes(), actor.read_bytes()
    require(item['model'] == fingerprint(path) and item['frozen'] == fingerprint(actor) and
            raw[:16] == struct.pack('<4I', 0x31485057, 1, 24, 97) and raw[16:24] == target[-8:] and
            raw[-8:] == check(raw[24:-8]) and
            all(math.isfinite(x) and abs(x) <= 24 for x in struct.unpack('<2328f', raw[24:-8])),
            'conditioning file mismatch')
    scores = item['epochs']
    require(len(scores) == cfg['fit']['epochs'] and item['epoch_rows'] > 0 and
            max(scores, key=lambda x: x['quality'])['epoch'] == item['selected'], 'invalid temporal fit')
    for i, item_i in enumerate(scores):
        dev = item_i['dev']
        v = sum(w*dev[k]['gain_nats'] for k, w in [('all', .5), ('heads_up', .25), ('multiway', .25)])
        require(abs(v-item_i['quality']) < 1e-12 and item_i['epoch'] == i+1, 'wrong conditioning score')
    for split in [r['dev'] for r in scores]+[item['test']]:
        require(split['heads_up']['rows']+split['multiway']['rows'] == split['all']['rows'] and
                split['all']['rows'] == sum(z['rows'] for z in split['by_street']), 'missing streets')
        for row in [split[k] for k in ['all', 'heads_up', 'multiway']]:
            require(abs(row['before']-row['after']-row['gain_nats']) < 1e-5, 'different loss')


def assemble(source, out, tmp):
    cfg, catalog = load(SPEC), load(CONFIG)
    index = parents(tmp/'parents')
    verify_student(source, cfg['teacher'], index)
    index.update(student2=source/'student2.wpk', seeker2=out/'seeker2.wpk')
    r = load(out/'response.json')
    require(r['format'] == 'wpk9-response-two' and r['recipe'] == fingerprint(SPEC) and
            r['distill'] == fingerprint(source/'distill.json'), 'changed student')
    for k in ['value', 'actor']:
        c = cfg[k]
        train = r[k]['training']
        require(r[k]['warm'] == fingerprint(index[c['fit']['warm']]) and
                r[k]['parents'] == [fingerprint(index[v]) for v in c['inputs']] and
                train['hands'] == c['parts']*c['per'] and train['seed'] == c['seed'] and
                len(train['epochs']) == c['fit']['epochs'] and
                train['epochs'][-1]['sha256'] == fingerprint(out/(k+'2.wpk')), 'wrong response parents')
    tuned = tmp/'seeker2.wpk'
    require(save(tuned, read(out/'value2.wpk')[1], catalog['presets'][cfg['control']]) ==
            fingerprint(index['seeker2']), 'different search calibration')
    spec = bundle(tmp/'both2.wpk', tuned, out/'actor2.wpk', catalog['resolve'][cfg['search']]['settings'])
    require(r['schedule'] == spec['settings'] and spec['sha256'] == fingerprint(out/'both2.wpk') and
            r['files'] == {k: fingerprint(out/k) for k in RESPONSE[:4]}, 'bundle mismatch')
    h, c = load(out/'histories.json'), cfg['history']
    require(h['recipe'] == fingerprint(SPEC) and h['response'] == fingerprint(out/'response.json')
            and h['parents'] == [fingerprint(index[k]) for k in c['inputs']] and
            h['records']['hands'] == c['parts']*c['episodes']*c['hands'] and
            len(h['shards']) == c['parts'] and len(set(h['shards'])) == c['parts'], 'wrong histories')
    verify_actor(out, 'first', index['actor'], c)
    verify_actor(out, 'second', out/'actor2.wpk', c)
    return dict(format='wpk9-pool-snapshots-1', recipe=fingerprint(SPEC),
                sources={k: fingerprint(ROOT/k) for k in SOURCES},
                files={**{k: fingerprint(source/k) for k in STUDENT}, **{k: fingerprint(out/k) for k in RESPONSE}})


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--archive', type=Path, nargs=2, metavar=('TEACHER', 'OUTPUT'))
    args = cli.parse_args()
    manifest = POOL/'snapshots.json'
    if args.archive:
        first, second = [x.resolve() for x in args.archive]
        with TemporaryDirectory() as tmp:
            evidence = assemble(first, second, Path(tmp))
        for k, digest in evidence['files'].items():
            src = (first if k in STUDENT else second)/k
            if (POOL/k).exists():
                require(fingerprint(POOL/k) == digest, 'previous model differs')
            else:
                checked_copy(src, POOL/k, digest)
        if not manifest.exists():
            write(manifest, evidence)
    with TemporaryDirectory() as tmp:
        require(assemble(POOL, POOL, Path(tmp)) == load(manifest), 'different population manifest')
    print('PASS population, response and two independent history layers')
