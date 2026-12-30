"""Distil an immutable room agent for the next development pool.

All examples are local synthetic states, independent of the study ledgers.
An additional CPU check uses the same action probabilities as the C++ agent.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
from recipe import ROOT, VERSION, DIR, fingerprint

config = VERSION/'config'/'teacher.json'


def run(job):
    args = [str(x) for x in job]
    subprocess.run(args, check=True, cwd=ROOT)


def main(out, jobs):
    spec = json.loads(config.read_text())
    room = spec['room']
    released = json.loads((VERSION/'release.json').read_text())['rooms'][room]
    teacher = VERSION/'models'/released['file']
    if (released['id'] != room or released['engine'] != 'wpk2e'
            or fingerprint(teacher) != released['sha256']):
        raise ValueError('incompatible teacher')
    out.mkdir(parents=True, exist_ok=False)
    population, raw, model = out/'parents', out/'samples', out/'fitted'
    # No previous opponents with access to study cards are admitted.
    names = spec['population']
    catalog = json.loads((VERSION/'config'/'training.json').read_text())
    inputs = [k for k in names if k in catalog['models']]
    run([sys.executable, '-B', DIR/'recipe.py', population, '--frozen', *inputs])
    paths = [(population if k in inputs else VERSION/'snapshots')/(k+'.wpk') for k in names]
    trainer = ROOT/'build'/'wpk2_teacher'
    with (out/'generator.json').open('x') as f:
        subprocess.run([str(a) for a in (trainer, raw, spec['seed'], spec['per'], spec['parts'],
                                         jobs, room, teacher, *paths)], stdout=f, check=True, cwd=ROOT)
    generated = json.loads((out/'generator.json').read_text())
    if (generated['deals'] != spec['per']*spec['parts'] or generated['room'] != room
            or len(generated['shards']) != spec['parts']):
        raise ValueError('incomplete teacher run')
    for i, record in enumerate(generated['shards']):
        if (raw/f'part-{i}.bin').stat().st_size != record['rows']*560:
            raise ValueError('incorrect row count')
    settings = spec['fit']
    warm = VERSION/'snapshots'/(settings['warm']+'.wpk')
    if fingerprint(warm) != json.loads((VERSION/'training.json').read_text())[settings['warm']]['sha256']:
        raise ValueError('wrong initialization')
    run([sys.executable, '-B', DIR/'student.py', raw, model, '--warm', warm, '--seed', settings['seed'],
         '--batch', settings['batch'], '--epochs', settings['epochs'], '--lr', settings['lr']])
    metrics = json.loads((model/'metrics.json').read_text())
    checkpoint = model/'student.wpk'
    if fingerprint(checkpoint) != metrics['sha256']:
        raise ValueError('bad export digest')
    holdout = raw/f"part-{spec['parts']-1}.bin"
    audit = json.loads(subprocess.check_output([trainer, '--audit', checkpoint, holdout]))
    test = metrics['test']
    if (audit['rows'] != test['all']['n'] or audit['searched'] != test['searched']['n']
            or abs(audit['tv']-test['all']['student']['tv']) > .00001
            or abs(audit['search_tv']-test['searched']['student']['tv']) > .00001):
        raise ValueError('exported probabilities disagree')
    result = {'format': 'wpk2-student-1', 'config_sha256': fingerprint(config),
              'teacher': released['sha256'], 'student': metrics['sha256'],
              'population': dict(zip(names, map(fingerprint, paths))),
              'shard0_sha256': fingerprint(raw/'part-0.bin'), 'test_sha256': fingerprint(holdout),
              'generation': generated, 'fit': metrics, 'cpu': audit}
    with (out/'summary.json').open('x') as f:
        json.dump(result, f, indent=2, allow_nan=False)
        f.write('\n')
    print('PASS CPU audit', audit)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--jobs', type=int, choices=range(1, 13), default=3)
    cli = parser.parse_args()
    main(cli.output.resolve(), cli.jobs)
