#!/usr/bin/env python3
"""Pool the absolute HU100 v1.2.0 scores from distinct completed CFR runs.

Pass at least two checksummed run directories. Redirect stdout outside them.
No candidate deltas are pooled. This retrospective report is descriptive.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

from cfr_cache import CACHE
import defense_validation as dv
from evaluate import CFR_DIGEST, CFR_RELEASE, load, records, require
import scorecard as sc
from strength_review import GROUPS, cfr_group, group_summary

VERSION = 'hu100-v1.2.0'


def cache_identity():
    # Check the manifest without loading the policy table or importing NumPy.
    prep = sc.read(CACHE/'prepared.json')
    digest = prep['cache_manifest_sha256']
    require(prep['model_sha256'] == CFR_DIGEST and
            any(sc.digest(p) == digest for p in CACHE.glob(CFR_DIGEST+'-*/manifest.json')),
            'wrong CFR cache manifest')
    return digest


def locked_run(folder, snapshot, cache):
    report = sc.verify(folder)
    plan = report['plan']
    require(report.get('completed') and plan['rules'] == sc.RULES and
            plan['budget_ms'] == sc.BUDGET and plan['threads'] == sc.THREADS and
            plan['cfr_cache'] == cache and 'cfr' in plan['opponents'] and
            'cfr' not in plan['probes'], 'incompatible or incomplete run')
    if plan['schema'] == 'hu100-defense-holdout-v1':
        require(plan['profile'] == 'holdout', 'unexpected holdout')
        side = 'new'
    else:
        require(plan['schema'] == 'hu100-cfr-paired-defense-v1' and report['verified'] and
                plan['cfr_release'] == CFR_RELEASE and plan['cfr_sha256'] == CFR_DIGEST,
                'unverified paired run')
        side = 'old'
    require(plan['versions'][side] == snapshot, 'different frozen snapshot')
    return plan, side


def status(hand, sign):
    jam = dv.replay(hand, hand['seat'], sign) is not None
    decisions = hand['decisions']
    require(all(d[1:3] == ['river_v3', 'not_requested']
                for d in (decisions[:-1] if jam else decisions)), 'unexpected pre-jam policy')
    if jam:
        source, reason = decisions[-1][1:3]
        require((source == 'experimental_dcfr' and reason == 'ok') or
                (source == 'river_v3' and reason not in ('ok', 'not_requested')),
                'invalid jam response')
        return reason
    return None


def pool(folders):
    require(len(folders) >= 2, 'at least two runs required')
    snapshot = sc.version(VERSION)
    require(snapshot['mode'] == 'defense' and snapshot['files'][sc.MODEL] == sc.BASE,
            'unexpected model')
    cache = cache_identity()
    runs, seeds = [], set()
    columns = {key: ([], [], Counter(live_river=0, faced_jam=0, adopted=0))
               for key in ('overall', *GROUPS)}
    for folder in folders:
        plan, side = locked_run(folder, snapshot, cache)
        seed = plan['seed']
        require(seed not in seeds, 'duplicate deal stream')
        seeds.add(seed)
        path = folder/side/'cfr.jsonl'
        config, opponent, _, info = load(path)
        require(opponent == 'cfr' and config['mode'] == 'defense' and
                config['seed'] == seed and config['deals'] == plan['deals'] and
                config['model_sha256'] == sc.BASE and config['limit_ms'] == sc.BUDGET and
                config['threads'] == sc.THREADS and not config['old'] and
                not config['wide'] and not config['offset'], 'match configuration mismatch')
        statuses = Counter()
        with path.open() as stream:
            rows = records(stream)
            next(rows)
            for i in range(plan['deals']):
                # Each group gets one (hands, chips) row per deal, including (0, 0).
                for counts, net, _ in columns.values():
                    counts.append(0)
                    net.append(0)
                sign = dv.showdown(dv.deal(int(seed), i))
                for hand in next(rows)['new']:
                    reason = status(hand, sign)
                    if reason:
                        statuses[reason] += 1
                    # Every live river in HU has a decision by each seat.
                    live = any(e['street'] == 3 for e in hand['cfr_trace'])
                    for key in ('overall', cfr_group(hand['cfr_trace'])):
                        counts, net, coverage = columns[key]
                        counts[-1] += 1
                        net[-1] += hand['net']
                        coverage['live_river'] += live
                        coverage['faced_jam'] += reason is not None
                        coverage['adopted'] += reason == 'ok'
        stats = info['runtime']['new']
        require(not stats['emergencies'] and stats['scheduled'] == sum(statuses.values()) and
                stats['adopted'] == statuses['ok'] and stats['statuses'] == dict(statuses),
                'defense footer mismatch')
        runs.append(dict(seed=seed, side=side, deals=plan['deals'], statuses=statuses,
                         log_sha256=sc.digest(path), checksums_sha256=sc.digest(folder/'checksums.json')))
    summaries = {key: dict(group_summary(counts, net), **coverage)
                 for key, (counts, net, coverage) in columns.items()}
    overall = summaries.pop('overall')
    require(all(sum(row[k] for row in summaries.values()) == overall[k]
                for k in ('hands', 'net_chips', 'live_river', 'faced_jam', 'adopted')),
            'group reconciliation failed')
    return dict(schema='hu100-cfr-pooled-v1', version=VERSION, rules=sc.RULES,
                engine_sha256=snapshot['files'][sc.ENGINE], model_sha256=sc.BASE,
                cfr_release=CFR_RELEASE, cfr_sha256=CFR_DIGEST, cfr_cache=cache,
                runs=runs, deals=overall['hands']//2, overall=overall, groups=summaries,
                scope='Absolute bb/100. Pointwise t95 by whole deal with ratio linearization. '
                      'Lookup groups are post-play selections. No evidence of version changes.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folders', nargs='+', type=Path)
    print(json.dumps(pool([p.resolve() for p in parser.parse_args().folders]), indent=2))
