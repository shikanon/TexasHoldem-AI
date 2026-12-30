"""Build matched inference schedules. All networks must be byte identical."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from bundle import bundle, DEFAULTS
from recipe import CONFIG, VERSION, fingerprint

STORE = VERSION / 'sparring'


def assemble(out):
    room = json.loads((VERSION/'release.json').read_text())['rooms'][0]
    policy = json.loads(CONFIG.read_text())['resolve'][room['file'][:-4]]
    if room['engine'] != 'wpk2e' or room['id'] != 0:
        raise ValueError('expected room 0 with endgame evaluation')
    base = STORE/'base.wpk'
    actor = VERSION/'snapshots'/(policy['actor']+'.wpk')
    schedules = {}
    cfg = {**DEFAULTS, **policy['settings']}
    out.mkdir(parents=True, exist_ok=False)
    for label, ratio in [('mentor', 1.), ('quick', .25), ('deep', 4.), ('broader', 1.)]:
        params = dict(cfg)
        for key in ['samples', 'prior_samples']:
            if not float(cfg[key]*ratio).is_integer():
                raise ValueError('nonintegral sample count')
            params[key] = int(cfg[key]*ratio)
        if label == 'broader':
            params.update(opponents=6, pre_min=30, post_min=20)
        item = bundle(out/(label+'.wpk'), base, actor, params)
        if label == 'mentor' and item['sha256'] != room['sha256']:
            raise ValueError('search teacher mismatch')
        schedules[label] = item
    summary = dict(format='wpk2-compute-1', value=fingerprint(base), actor=fingerprint(actor),
                   schedules=schedules)
    with (out/'budgets.json').open('x') as f:
        json.dump(summary, f, indent=2, allow_nan=False)
        f.write('\n')
    return summary


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output', type=Path, nargs='?')
    args = ap.parse_args()
    if args.output is not None:
        print(assemble(args.output)['value'])
    else:
        with TemporaryDirectory() as d:
            report = assemble(Path(d)/'rebuild')
            if json.loads((STORE/'budgets.json').read_text()) != report:
                raise ValueError('changed schedules')
            for name, row in report['schedules'].items():
                if name != 'mentor' and fingerprint(STORE/(name+'.wpk')) != row['sha256']:
                    raise ValueError('changed '+name)
        print('PASS inference budgets and model identity')
