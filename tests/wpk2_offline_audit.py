"""Read-only independent five-arm trial checks.

python3 -B tests/wpk2_offline_audit.py OfflineExam1 HybridDev2 HybridExam1 CalDev1 CalExam1 TransferCal1 OnlineCal1

The native referee checks action legality and hand strength. This audit rebuilds
physical deals, balances, eligibility counts, version chronology, timing and
paired results from the ledger. It checks recorded loss summaries for internal
consistency, without treating them as a separate refit of the learner.
"""
from collections import Counter, defaultdict
from functools import lru_cache
import json
import math
from pathlib import Path
import sys

from wpk2_recalibrated_audit import (
    BASE, manifest, blocks, check, session, contrast, collect, timing,
    arm_stats, compare, compact,
)


ARMS = ['active', 'online', 'guarded', 'trained', 'offline']
TABLES = ['Transfer', 'Novel']
EPOCH, FUTURE, HANDS = 100, 50, 500


@lru_cache(None)
def family_critical(df):
    """Two-sided 95% simultaneous Student t cutoff for ten comparisons."""
    # With t = sqrt(df) tan(theta), density is proportional to cos(theta)^(df-1).
    def integral(theta):
        sine, cosine = math.sin(theta), math.cos(theta)
        a, b = theta, sine
        for k in range(2, df):
            a, b = b, ((k-1)*a + sine*cosine**(k-1))/k
        return a if df == 1 else b

    lo, hi = 0., math.pi/2
    target = (1-.05/10)*integral(hi)
    for _ in range(55):
        mid = (lo+hi)/2
        if integral(mid) > target:
            hi = mid
        else:
            lo = mid
    return math.sqrt(df)*math.tan(hi)


def paired(left, right, length):
    d = contrast([x-y for x, y in zip(left, right)], length)
    mean, se = d['mean'], d['se']
    half = family_critical(len(left)-1)*se
    d['simultaneous95'] = dict(mean=mean, se=se, lower=mean-half if half else None,
                               upper=mean+half if half else None)
    return d


def check_loss(stats, opportunities):
    groups = sum(any(opportunities[i:i+5]) for i in range(0, len(opportunities), 5))
    compare(dict(n=sum(opportunities), blocks=groups,
                 gain=stats['baseline']-stats['candidate']), stats, 'training loss')
    check(all(math.isfinite(stats[k]) for k in ('gain', 'mean', 'logGain')) and
          all(0 <= stats[k] <= 2 for k in ('baseline', 'candidate')) and
          (stats['se'] is None if groups < 2 else 0 <= stats['se'] < math.inf),
          'invalid validation metrics')


def passed(stats):
    return (stats['blocks'] >= 5 and stats['se'] is not None and stats['mean'] > stats['se']
            and stats['gain'] > 0 and stats['logGain'] > 0)


def learning(row, arm, totals):
    hero = (row['rot']+2) % 9
    observer = row['stats']['adapters'][str(hero)]
    log = observer['learning']
    versions, events = observer['modelThrough'], log['events']
    check(len(versions) == log['hands'] == HANDS and log['interval'] == EPOCH, 'model trace length')
    schedule = [] if arm == 'guarded' else list(range(EPOCH, HANDS+1, EPOCH))
    check([e['through'] for e in events] == schedule, 'incorrect training schedule')
    # A seat acting on a later street must also have had a preflop turn.
    # The learner excludes the hero and takes only one label per opponent.
    samples = [len({s for s, move in e['request']['actions'] if s != hero}) for e in row['ledger']]
    reviews, reversals = {}, {}
    results = Counter()
    last_ms = None
    for job in events:
        h, status = job['through'], job['result']
        check(status in ('training', 'failed', 'pending', 'accepted', 'holdout', 'future'),
              'unknown training result')
        results[status] += 1
        if status in ('training', 'pending'):
            check(h+FUTURE > HANDS, 'unreviewed old candidate')
        if status in ('training', 'failed'):
            check('revertedAt' not in job, 'rollback of unfinished job')
            continue
        split = h*4//5
        check(job['split'] == split and job['seen'] == sum(samples[:split]), 'training sample count')
        check(0 <= job['fitMs'] <= job['computeMs'] < math.inf and
              0 <= job['enqueueMs'] <= job['wallMs'] < math.inf, 'invalid training times')
        last_ms = job['wallMs']
        hold = job['hold']
        check_loss(hold, samples[split:h])
        eligible = job['seen'] >= 40 and hold['blocks'] >= 2 and hold['logGain'] > 0 and hold['gain'] > 0
        check(eligible == (status != 'holdout'), 'holdout decision mismatch')
        if status in ('accepted', 'future'):
            end = h+FUTURE
            check(end <= HANDS, 'incomplete prospective window')
            for key in ('anchor', 'incumbent'):
                check_loss(job[key], samples[h:end])
            check((passed(job['anchor']) and passed(job['incumbent'])) == (status == 'accepted'),
                  'prospective decision mismatch')
            if job['against'] == 0:
                check(job['anchor'] == job['incumbent'], 'wrong incumbent loss')
            reviews[end] = job
        if 'revertedAt' in job:
            end = job['revertedAt']
            check(status == 'accepted' and h+FUTURE < end <= HANDS and
                  end % FUTURE == 0 and end not in reversals, 'invalid rollback date')
            reversals[end] = h

    check(0 <= log['late'] <= results['failed'], 'invalid late count')
    compare(dict(accepted=results['accepted'], rejected=results['future']+results['holdout'],
                 failures=results['failed'], rolledBack=len(reversals), lastMs=last_ms,
                 trained=len(events)-results['training']-results['failed'],
                 training=bool(results['training']), pendingThrough=HANDS if results['pending'] else 0),
            log, 'learning totals')
    # A successful review at the end of H+50 first changes hand H+51.
    # A recovery and a new activation may occur on the same settlement.
    current = active_turns = 0
    timeline = []
    for h, (version, entry) in enumerate(zip(versions, row['ledger']), 1):
        turns = len(entry['turns'])
        check((type(version) is int and version == current) if turns else version is None,
              f'{arm} wrong decision version at hand {h}')
        timeline.append(current)
        if current:
            active_turns += turns
        if h in reversals:
            check(current == reversals[h], 'rollback of inactive model')
            current = 0
        if h in reviews:
            job = reviews[h]
            check(job['against'] == current, 'incorrect prospective incumbent')
            if job['result'] == 'accepted':
                current = job['through']
    check(current == log['activeThrough'] and active_turns == log['signals']['active'],
          'wrong active version or decision count')
    q = log['quality']
    check(len(q['post']) == HANDS//EPOCH, 'incomplete quality windows')
    for b, w in enumerate(q['post']):
        span = range(b*EPOCH, (b+1)*EPOCH)
        count = sum(samples[i] for i in span)
        used = sum(samples[i] for i in span if timeline[i])
        check(w['samples'] == count and w['used'] == used and
              all(0 <= w[k] <= 2*count for k in ('baseline', 'model')) and
              (used or w['baseline'] == w['model']), 'quality window')
    compare({k: sum(w[k] for w in q['post']) for k in ('samples', 'used', 'baseline', 'model')},
            q, 'prediction counts')
    check(sum(bool(t) for t in timeline) == q['handsActive'], 'active hand count')
    totals.update(sessions=1, launches=len(events), trained=log['trained'], accepted=log['accepted'],
                  rejected=log['rejected'], rolledBack=log['rolledBack'], failed=log['failures'],
                  inFlight=results['training'], pending=results['pending'], activeHands=q['handsActive'],
                  activeDecisions=active_turns, opportunities=q['samples'], used=q['used'])
    return next((i for i, t in enumerate(timeline) if t), HANDS)


def prefix_check(dst, base, learner, length, block, label):
    """Report divergence, never terminate the ledger audit just for a mismatch."""
    dst['sessions'] += 1
    dst['hands'] += length
    dst['noActivation'] += int(length == HANDS)
    changed = False
    for i in range(length):
        a, b = base['ledger'][i], learner['ledger'][i]
        differences = dict(history=base['history'][i] != learner['history'][i],
                           publicActions=a['request']['actions'] != b['request']['actions'],
                           heroActions=[x['action'] for x in a['turns']] != [x['action'] for x in b['turns']],
                           net=a['net'] != b['net'], stack=a['request']['stack'] != b['request']['stack'])
        if any(differences.values()):
            changed = True
            dst['differentHands'] += 1
            for k, flag in differences.items():
                dst[k] += int(flag)
            if dst['firstDifference'] is None:
                dst['firstDifference'] = dict(block=block, panel=label, hand=i+1,
                                              fields=[k for k, flag in differences.items() if flag])
    dst['differentSessions'] += int(changed)


def audit(folder, references):
    used, prior = set(), {}
    for previous in references:
        cfg, saved = manifest(previous)
        size = len(used)
        for _ in blocks(previous, cfg, saved, used):
            pass
        prior[previous.name] = len(used)-size
    size = len(used)
    c, result = manifest(folder)
    check(c['lineups'] == TABLES and list(c['arms']) == ARMS and c['blocks'] == 27 and
          c['rotations'] == 1 and c['balance'] == 'carry' and c['seed'] == 628395041 and
          c['hands'] == HANDS and c['switch_at'] == 300 and c['room_ids'] == [0] and
          c['history'] == 'ledger' and c['phase'] == 'holdout' and c['budget_ms'] == 2400,
          'unexpected offline design')
    metadata = json.loads((folder/'plan.json').read_bytes())['extension']
    check(metadata['training'] == dict(epoch=EPOCH, prospective=FUTURE) and
          metadata['eligibleForPromotion'] is False, 'different training protocol')
    scores = result['scores']
    ranges = {'all': 0, 'post': c['switch_at']}
    earnings, times, counters = defaultdict(list), defaultdict(list), defaultdict(Counter)
    learning_totals = defaultdict(Counter)
    pairs = {'offline': 'guarded', 'trained': 'online'}
    prefix = {k: dict(comparator=v, sessions=0, hands=0, noActivation=0, differentSessions=0,
                      differentHands=0, history=0, publicActions=0, heroActions=0, net=0, stack=0,
                      firstDifference=None) for k, v in pairs.items()}
    verified = 0
    for b, panels, deals, cards in blocks(folder, c, result, used):
        for p in panels:
            rows = {k: r[0] for k, r in p['results'].items()}
            for arm, row in rows.items():
                net = session(row, p, c, b % 9, deals, cards)
                collect(row, counters[arm], times[arm])
                obs = row['stats']['adapters'][str((b+2) % 9)]
                scale = obs['trace']['riskScale']
                check(0 <= scale <= len(row['times'])+1e-6, 'invalid risk scale')
                counters[arm]['riskScale'] += scale
                verified += len(net)
                for key, cut in ranges.items():
                    earnings[arm, p['label'], key].append(sum(net[cut:]))
                if arm in ('guarded', 'trained', 'offline'):
                    length = learning(row, arm, learning_totals[arm])
                    if arm in pairs:
                        prefix_check(prefix[arm], rows[pairs[arm]], row, length, b, p['label'])
    check(result['verified'] == verified == 135000, 'missing replays')
    for arm in ARMS:
        metrics = timing(counters[arm], times[arm], c['budget_ms'])
        metrics['meanRiskScale'] = metrics['riskScale']/metrics['decisions']
        observed = scores['timing'][arm]
        check({'decisions', 'timeouts', 'fallbacks', 'limited', 'overBudget', 'p50Ms', 'p95Ms',
               'p99Ms', 'maxMs'} <= observed.keys() <= metrics.keys(), 'missing timing metrics')
        compare({k: metrics[k] for k in observed}, observed, 'timing.'+arm)
    contrasts = 0
    for label in ['both', *TABLES]:
        tables = TABLES if label == 'both' else [label]
        for key, cut in ranges.items():
            w = (scores if label == 'both' else scores['panels'][label])[key]
            length = len(tables)*(HANDS-cut)
            rows = {a: list(map(sum, zip(*(earnings[a, g, key] for g in tables)))) for a in ARMS}
            path = label+'.'+key
            for arm in ARMS:
                compare(arm_stats(rows[arm], length), w['arms'][arm], path+'.'+arm)
                if arm != 'offline':
                    compare(paired(rows['offline'], rows[arm], length), w['delta'][arm], path+'.delta.'+arm)
                    contrasts += 1
            compare(paired(rows['trained'], rows['online'], length), w['trainingOnly'], path+'.trainingOnly')
            contrasts += 1
    return dict(verified=verified, distinctDeals=len(used)-size, disjointFrom=prior,
                planHash=result['planHash'], pairedChecks=contrasts, learning=learning_totals,
                prefix=prefix, allPrefixesIdentical=not any(v['differentHands'] for v in prefix.values()))


if __name__ == '__main__':
    names = sys.argv[1:]
    check(names and all(Path(n).name == n and n not in ('', '.', '..') for n in names),
          'expected OFFLINE [PRIOR ...]')
    print(compact(audit(BASE/names[0], [BASE/name for name in names[1:]])))
