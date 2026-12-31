"""Read-only independent ledger audit. Run python3 -B tests/wpk2_recalibrated_audit.py NAME.

The existing Python replay checks the deal, stacks, fees, actions and net
chips. Hand ranking and action legality remain the native referee's checks.
The scorecard is used solely as an assertion target, never as input data.
"""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from statistics import fmean, stdev

from wpk2_hybrid_audit import BB, CHANGES, check, compact, deck, session, t95


BASE = Path(__file__).resolve().parents[1] / '.local/wpk2'
REFERENCES = ('HybridExam1', 'HybridDev2')
LABELS = ('R', *CHANGES)


def compare(expected, actual, path):
    if isinstance(expected, dict):
        check(isinstance(actual, dict) and expected.keys() <= actual.keys(), path+' missing fields')
        for k, v in expected.items():
            compare(v, actual[k], path+'.'+k)
    elif isinstance(expected, list):
        check(isinstance(actual, list) and len(actual) == len(expected), path+' length')
        for i, v in enumerate(expected):
            compare(v, actual[i], f'{path}[{i}]')
    elif isinstance(expected, float):
        check(type(actual) in (int, float) and math.isclose(expected, actual, rel_tol=1e-11, abs_tol=1e-8),
              path+' differs')
    else:
        check(type(expected) is type(actual) and expected == actual, path+' differs')


def manifest(folder):
    check((folder/'result.json').is_file() and not (folder/'.running').exists(), 'incomplete experiment')
    raw = (folder/'plan.json').read_bytes().strip()
    c = json.loads(raw)['config']
    saved = json.loads((folder/'result.json').read_bytes())
    check(sha256(raw).hexdigest() == saved['planHash'] and len(saved['digests']) == c['blocks'],
          f'{folder.name} manifest mismatch')
    return c, saved


def blocks(folder, cfg, saved, used):
    """One shared physical sequence per block, irrespective of arm or panel."""
    for b, digest in enumerate(saved['digests']):
        where = f'{folder.name} block {b}'
        raw = (folder/f'block-{b}.json').read_bytes().strip()
        # Hash the original JS bytes to avoid reformatting floating-point numbers.
        head, sep, tail = raw.partition(b',"data":')
        check(sep and tail.endswith(b'}') and head == b'{"hash":"' + digest.encode() + b'"' and
              sha256(tail[:-1]).hexdigest() == digest, where+' digest')
        block = json.loads(tail[:-1])
        check(block['index'] == b and block['plan'] == saved['planHash'] and
              [p['label'] for p in block['panels']] == cfg['lineups'], where+' metadata')
        domain = compact(['wpk9.v1', cfg['phase'], b])
        deals = [deck(cfg['seed'], domain, i+1) for i in range(cfg['hands'])]
        size = len(used)
        used.update(deals)
        check(len(used) == size + len(deals), where+' repeated physical deal')
        cards = sha256(''.join(deals).encode()).hexdigest()
        for panel in block['panels']:
            check(panel['room'] == 0 and list(panel['results']) == list(cfg['arms']), where+' arms')
            for rows in panel['results'].values():
                check(len(rows) == 1 and rows[0]['rot'] == b % 9 and rows[0]['cards'] == cards,
                      where+' rotation or deal sequence')
        yield b, block['panels'], deals, cards


def contrast(chips, hands):
    """A t interval for the paired net differences across independent blocks."""
    scale = 100/(BB*hands)
    n = len(chips)
    mean = scale*fmean(chips)
    se = scale*stdev(chips)/math.sqrt(n) if n > 1 else None
    half = t95(n-1)*se if se else None
    out = dict(mean=mean, se=se, lower=mean-half if half else None, upper=mean+half if half else None,
               diffs=[x*scale for x in chips], wins=sum(x > 0 for x in chips),
               losses=sum(x < 0 for x in chips), ties=chips.count(0), leaveOneOut=None)
    if n > 1:
        total = sum(chips)
        leave = [total-x for x in chips]
        out['leaveOneOut'] = dict(min=min(leave)*scale/(n-1), max=max(leave)*scale/(n-1),
                                  positive=sum(x > 0 for x in leave), negative=sum(x < 0 for x in leave),
                                  zero=leave.count(0), sameDirection=all(x*total > 0 for x in leave))
    return out


def arm_stats(chips, length):
    ordered = sorted(chips)
    mass = len(chips)/20
    tail = math.fsum(x*min(1, max(0, mass-i)) for i, x in enumerate(ordered))
    return dict(sessions=len(chips), hands=len(chips)*length, bb100=fmean(chips)*100/(BB*length),
                worstSessionBB=ordered[0]/BB, es5LossBB=-tail/(mass*BB))


def collect(row, totals, times):
    seat = (row['rot']+2) % 9
    observer = row['stats']['adapters'][str(seat)]
    turns = [t for entry in row['ledger'] for t in entry['turns'] if not t['fallback']]
    check(observer['seat'] == seat and observer['hands'] == len(row['ledger']) and
          observer['decisions'] == len(turns), 'observer mismatch')
    trace = observer['trace']
    for key in ('pre', 'post'):
        subset = [t for t in turns if (t['street'] == 'pre') == (key == 'pre')]
        check(trace[key] == len(subset) and
              trace[key+'Raises'] == sum(t['action'].startswith('r') for t in subset), key+' actions')
    check(trace['raises'] == trace['preRaises']+trace['postRaises'], 'raises')
    totals.update(sessions=1, hands=len(row['ledger']))
    totals.update({k: row['search'][k] for k in ('decisions', 'timeouts', 'limited', 'fallbacks')})
    for k in ('pre', 'post', 'raises', 'preRaises', 'postRaises', 'mixed', 'changed', 'weight', 'correction'):
        check(0 <= trace[k] <= len(turns)+1e-6, 'invalid trace '+k)
        totals[k] += trace[k]
    times.extend(row['times'])


def timing(totals, times, budget):
    times.sort()
    n = len(times)
    check(n == totals['decisions'], 'decision count')
    result = dict(totals, overBudget=sum(x > budget*1000 for x in times),
                  atLeast3000Ms=sum(x >= 3000000 for x in times))
    for field, percent in [('p50Ms', 50), ('p95Ms', 95), ('p99Ms', 99), ('maxMs', 100)]:
        result[field] = times[(percent*n-1)//100]/1000 if n else None
    for field, num, den in [('meanWeight', 'weight', 'decisions'), ('meanWeightWhenMixed', 'weight', 'mixed'),
                            ('meanCorrection', 'correction', 'decisions'), ('mixedRate', 'mixed', 'decisions'),
                            ('changedRate', 'changed', 'decisions'), ('raiseRate', 'raises', 'decisions'),
                            ('preRaiseRate', 'preRaises', 'pre'), ('postRaiseRate', 'postRaises', 'post')]:
        result[field] = totals[num]/totals[den] if totals[den] else None
    return result


def audit(folder, pair=None, references=REFERENCES):
    c, saved = manifest(folder)
    cut, length, arms = c['switch_at'], c['hands'], list(c['arms'])
    if pair is None:
        # The four-arm pilot has both candidates. Check both against active,
        # and fix direct (before any selection) for the extra paired readout.
        pair = ('direct' if c['phase'] == 'pilot' and 'direct' in arms else 'calibrated', 'hybrid')
    check(c['room_ids'] == [0] and c['rotations'] == 1 and c['history'] == 'ledger' and
          c['balance'] == 'carry' and c['baseline'] == 'active' and set(c['lineups']) == set(LABELS)
          and len(c['lineups']) == 4 and {'active', *pair} <= set(arms) and 0 < cut <= length-50,
          'unexpected design')
    if c['phase'] == 'holdout':
        check((c['blocks'], length) == (54, 500), 'unexpected holdout size')
    used, prior = set(), {}
    for name in references:
        other = BASE/name
        cfg, archive = manifest(other)
        size = len(used)
        for _ in blocks(other, cfg, archive, used):
            pass
        prior[name] = len(used)-size

    ranges = dict(all=(0, length), before=(0, cut), post=(cut, length), first20=(cut, cut+20),
                  first50=(cut, cut+50), next30=(cut+20, cut+50))
    results, times, counters = defaultdict(list), defaultdict(list), defaultdict(Counter)
    verified = 0
    for b, panels, deals, cards in blocks(folder, c, saved, used):
        for p in panels:
            for arm, (row,) in p['results'].items():
                try:
                    net = session(row, p, c, b % 9, deals, cards)
                    collect(row, counters[arm], times[arm])
                except ValueError as error:
                    raise ValueError(f"{b} {p['label']} {arm}: {error}") from error
                verified += len(net)
                for key, (lo, hi) in ranges.items():
                    results[p['label'], arm, key].append(sum(net[lo:hi]))
    check(verified == saved['verified'], 'verified hand count')
    scores = saved['scores']
    check(set(scores['timing']) == set(arms) and set(scores['panels']) == set(LABELS), 'missing summary')
    for arm in arms:
        compare(timing(counters[arm], times[arm], c['budget_ms']), scores['timing'][arm], 'timing.'+arm)

    def scope(labels, key, expected=None):
        lo, hi = ranges[key]
        count = len(labels)*(hi-lo)
        runs = {a: [results[g, a, key] for g in labels] for a in arms}
        pooled = {a: [sum(x) for x in zip(*runs[a])] for a in arms}

        def difference(a, b):
            return contrast([x-y for x, y in zip(pooled[a], pooled[b])], count)

        if expected is not None:
            check(set(expected['arms']) == set(arms) and set(expected['delta']) == set(arms)-{'active'},
                  'incomplete comparisons')
            stats = {a: arm_stats([x for row in runs[a] for x in row], hi-lo) for a in arms}
            delta = {a: difference(a, 'active') for a in arms if a != 'active'}
            compare(dict(arms=stats, delta=delta), expected, '+'.join(labels)+'.'+key)
        pairwise = difference(*pair)
        return dict(handsPerArm=count*c['blocks'], **{k: v for k, v in pairwise.items()
                                                      if k not in ('diffs', 'leaveOneOut')})

    panels = {}
    for g in LABELS:
        panels[g] = {}
        for key in ranges:
            expected = scores['panels'][g][key] if key != 'next30' else None
            contrast_result = scope([g], key, expected)
            if key in ('all', 'post', 'next30'):
                panels[g][key] = contrast_result
    return dict(verified=verified, distinctDeals=len(used)-sum(prior.values()), disjointFrom=prior,
                blocks=c['blocks'], checkedAgainstActive=[a for a in arms if a != 'active'],
                deltaBB100=' - '.join(pair), switchAfter=cut, panels=panels,
                all=scope(LABELS, 'all', scores['all']), post=scope(CHANGES, 'post', scores['post']),
                next30=scope(CHANGES, 'next30'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name', metavar='NAME')
    name = parser.parse_args().name
    check(re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_-]{0,39}', name), 'expected a local experiment name')
    print(compact(audit(BASE/name)))
