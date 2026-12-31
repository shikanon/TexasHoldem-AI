"""Read-only check of the frozen historical model experiment.

python3 -B tests/wpk2_full_audit.py FullExam1 HybridDev2 CalDev1 > .local/wpk2/FullExam1/audit.json

Reconstruct the dealt sequences, settlements, version boundaries and paired
estimates. Gate tests check reported losses against the decision criteria.
Rollback logs contain dates and versions only, not the underlying losses.
"""
from hashlib import sha256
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


from wpk2_offline_audit import TABLES, EPOCH, FUTURE, check_loss, passed, prefix_check

ARMS = ['active', 'trained', 'full']
HANDS = 400
SOURCES = ('HybridDev2', 'CalDev1')


@lru_cache(None)
def family_critical(df):
    """Two-sided 95% simultaneous Student t cutoff for four pooled comparisons."""
    # With t = sqrt(df) tan(theta), density is proportional to cos(theta)^(df-1).
    def integral(theta):
        sine, cosine = math.sin(theta), math.cos(theta)
        a, b = theta, sine
        for k in range(2, df):
            a, b = b, ((k-1)*a + sine*cosine**(k-1))/k
        return a if df == 1 else b

    lo, hi = 0., math.pi/2
    target = (1-.05/4)*integral(hi)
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


def frozen_review(log, samples, through):
    events = log['events']
    check(len(events) in (1, 2), 'expected one frozen review and at most one rollback')
    job = events[0]
    check_loss(job['anchor'], samples[:FUTURE])
    won = passed(job['anchor'])
    compare(dict(through=through, at=FUTURE, against=0, previous=job['anchor'],
                 result='accepted' if won else 'future'), job, 'frozen review')
    reversals = {}
    if len(events) == 2:
        end = events[1]['at']
        check(won and type(end) is int and FUTURE < end <= HANDS and end % FUTURE == 0
              and events[1] == dict(at=end, reverted=through), 'frozen rollback')
        reversals[end] = through
    compare(dict(accepted=int(won), rejected=int(not won), rolledBack=len(reversals),
                 trained=1, trainedThrough=through, activeSince=FUTURE if won and not reversals else 0,
                 opportunities=sum(samples), attempted=0, training=False, late=0, failures=0,
                 trainingThrough=0, queuedThrough=0, pendingThrough=0, trainedRows=0, lastMs=None),
            log, 'frozen model totals')
    return {FUTURE: job}, reversals


def local_reviews(log, samples):
    events = log['events']
    schedule = list(range(EPOCH, HANDS+1, EPOCH))
    check([e['through'] for e in events] == schedule, 'incorrect training schedule')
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
    return reviews, reversals


def learning(row, arm, totals, through):
    hero = (row['rot']+2) % 9
    observer = row['stats']['adapters'][str(hero)]
    log = observer['learning']
    versions, events = observer['modelThrough'], log['events']
    check(len(versions) == log['hands'] == HANDS and log['interval'] == EPOCH, 'model trace length')
    # A seat acting on a later street must also have had a preflop turn.
    # The learner excludes the hero and takes only one label per opponent.
    samples = [len({s for s, move in e['request']['actions'] if s != hero}) for e in row['ledger']]
    if arm == 'full':
        reviews, reversals = frozen_review(log, samples, through)
    else:
        reviews, reversals = local_reviews(log, samples)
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
    totals.update(sessions=1, launches=0 if arm == 'full' else len(events),
                  accepted=log['accepted'], rejected=log['rejected'], rolledBack=log['rolledBack'],
                  failed=log['failures'], activeHands=q['handsActive'], activeDecisions=active_turns,
                  opportunities=q['samples'], used=q['used'])


def audit(folder, references):
    check(tuple(p.name for p in references) == SOURCES, 'expected both development sources')
    used, prior, through = set(), {}, 0
    for previous in references:
        cfg, saved = manifest(previous)
        check(cfg['phase'] == 'pilot' and cfg['hands'] == 200, 'expected development ledgers')
        size = len(used)
        for _, panels, _, _ in blocks(previous, cfg, saved, used):
            # Match dataset.mjs: only active trajectories, omitting the first pilot's Wave table.
            for panel in panels:
                if previous.name != 'HybridDev2' or panel['label'] != 'Wave':
                    through += len(panel['results']['active'][0]['ledger'])
        prior[previous.name] = len(used)-size
    size = len(used)
    c, result = manifest(folder)
    check(c['lineups'] == TABLES and list(c['arms']) == ARMS and c['blocks'] == 18 and
          c['rotations'] == 1 and c['balance'] == 'carry' and c['seed'] == 156874093 and
          c['hands'] == HANDS and c['switch_at'] == FUTURE and c['room_ids'] == [0] and
          c['history'] == 'ledger' and c['phase'] == 'holdout' and c['budget_ms'] == 2400,
          'unexpected frozen model design')
    metadata = json.loads((folder/'plan.json').read_bytes())['extension']
    raw = (folder/'seed.json').read_bytes().strip()
    check(sha256(raw).hexdigest() == metadata['seedHash'] and
          json.loads(raw)['through'] == metadata['seedThrough'] == through == 11800, 'frozen snapshot')
    check(metadata['stage'] == 'full' and metadata['training'] == dict(epoch=EPOCH, prospective=FUTURE)
          and metadata['eligibleForPromotion'] is False, 'different training protocol')
    scores = result['scores']
    ranges = {'all': 0, 'post': FUTURE}
    earnings, times, counters = defaultdict(list), defaultdict(list), defaultdict(Counter)
    learning_totals = defaultdict(Counter)
    prefix = dict(comparator='trained', sessions=0, hands=0, noActivation=0, differentSessions=0,
                  differentHands=0, history=0, publicActions=0, heroActions=0, net=0, stack=0,
                  firstDifference=None)
    verified = 0
    for b, panels, deals, cards in blocks(folder, c, result, used):
        for p in panels:
            rows = {k: r[0] for k, r in p['results'].items()}
            for arm, row in rows.items():
                net = session(row, p, c, b % 9, deals, cards)
                collect(row, counters[arm], times[arm, p['label'], 'all'])
                skip = sum(len(e['turns']) for e in row['ledger'][:FUTURE])
                times[arm, p['label'], 'post'].extend(row['times'][skip:])
                obs = row['stats']['adapters'][str((b+2) % 9)]
                scale = obs['trace']['riskScale']
                check(0 <= scale <= len(row['times'])+1e-6, 'invalid risk scale')
                counters[arm]['riskScale'] += scale
                verified += len(net)
                for key, cut in ranges.items():
                    earnings[arm, p['label'], key].append(sum(net[cut:]))
                if arm != 'active':
                    learning(row, arm, learning_totals[arm], through)
            prefix_check(prefix, rows['trained'], rows['full'], FUTURE, b, p['label'])
    del prefix['noActivation']  # Always compare exactly the first 50 hands.
    check(result['verified'] == verified == 43200 and len(used)-size == 7200, 'missing replays')
    contrasts = 0
    for label in ['both', *TABLES]:
        tables = TABLES if label == 'both' else [label]
        panel = scores if label == 'both' else scores['panels'][label]
        for key, cut in ranges.items():
            w = panel[key]
            length = len(tables)*(HANDS-cut)
            rows = {a: list(map(sum, zip(*(earnings[a, g, key] for g in tables)))) for a in ARMS}
            path = label+'.'+key
            for arm in ARMS:
                compare(arm_stats(rows[arm], length), w['arms'][arm], path+'.'+arm)
                if arm != 'full':
                    compare(paired(rows['full'], rows[arm], length), w['delta'][arm], path+'.delta.'+arm)
                    contrasts += 1
                xs = [x for g in tables for x in times[arm, g, key]]
                pooled = label == 'both' and key == 'all'
                totals = counters[arm] if pooled else Counter(decisions=len(xs))
                metrics = timing(totals, xs, c['budget_ms'])
                required = {'decisions', 'overBudget', 'atLeast3000Ms', 'p50Ms', 'p95Ms', 'p99Ms', 'maxMs'}
                if pooled:
                    metrics['meanRiskScale'] = metrics['riskScale']/metrics['decisions']
                    required.update(['timeouts', 'fallbacks', 'limited', 'meanRiskScale'])
                observed = panel['postTiming' if cut else 'timing'][arm]
                check(required <= observed.keys() <= metrics.keys(), 'missing timing metrics')
                compare({k: metrics[k] for k in observed}, observed, path+'.timing.'+arm)
    return dict(verified=verified, distinctDeals=len(used)-size, disjointFrom=prior, blocks=c['blocks'],
                planHash=result['planHash'], pairedChecks=contrasts, learning=learning_totals,
                prefix=prefix, allPrefixesIdentical=prefix['differentHands'] == 0)


if __name__ == '__main__':
    names = sys.argv[1:]
    check(names and Path(names[0]).name == names[0] and names[0] not in ('', '.', '..'),
          'expected FULL [HybridDev2 CalDev1]')
    print(compact(audit(BASE/names[0], [BASE/name for name in names[1:] or SOURCES])))
