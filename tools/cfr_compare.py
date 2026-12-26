"""Compare full and shared-menu arms on identical deals, without filtering either."""
import argparse
from array import array
import json
from pathlib import Path
import random
import statistics

from cfr_download import digest
from evaluate import describe, load, quantile, require


def arm(folder, menu):
    path = folder/'cfr.jsonl'
    replay = json.loads((folder/'rust-replay.json').read_text())
    report = json.loads((folder/'report.json').read_text())
    require(replay['verified'] and not replay['fixture_only'] and report['payoffs_replayed'] and
            replay.get('shared_menu',False)==menu and replay['sample_every']==1 and
            replay['log_sha256']==report['log_sha256']==digest(path), 'need matching complete replay')
    cfg, name, data, meta = load(path)
    require(name==('cfr-menu' if menu else 'cfr') and cfg['mode']=='base' and not cfg['old']
            and replay['hands']==cfg['deals']*2, 'wrong cohort')
    cfr = meta['runtime']['new']['cfr']
    require(not menu or cfr['translated']==0, 'unexpected menu translation')
    metrics = describe(data['new'])
    require(abs(metrics['mean'] - replay['bb100']) < 1e-9, 'replay payoff mismatch')
    return cfg, data['new'], dict(log_sha256=replay['log_sha256'], **metrics, lookup=cfr)


def compare(full, menu, draws=2000, seed=202612261650):
    config, x, normal = arm(full, False)
    config2, y, projected = arm(menu, True)
    require(config==config2 and config['model_sha256'], 'deal or configuration mismatch')
    diffs = array('d', (b-a for a,b in zip(x,y)))
    stats = describe(diffs)
    rng = random.Random(seed)
    values = sorted(statistics.fmean(rng.choices(diffs,k=len(diffs))) for _ in range(draws))
    stats['bootstrap95'] = [quantile(values,q) for q in (.025,.975)]
    return dict(config=config, independent_deals=len(diffs), full=normal, menu=projected,
                menu_minus_full_bb100=stats, bootstrap=dict(seed=seed,draws=draws),
                scope='paired exploratory contrast of two complete policies, no dropped hands')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('full',type=Path)
    parser.add_argument('menu',type=Path)
    args=parser.parse_args()
    print(json.dumps(compare(args.full,args.menu),allow_nan=False,indent=2))
