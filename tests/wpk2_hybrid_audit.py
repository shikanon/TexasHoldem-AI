"""Independent, read-only audit of a WPK9 paired match.

Run python3 tests/wpk2_hybrid_audit.py .local/wpk2/NAME. Reads only the
frozen plan and raw blocks. Rebuilds deals, balances and paired statistics.
Action legality and showdown hand ranking remain the C++ referee's checks.
"""
import argparse
from collections import Counter, defaultdict
from functools import lru_cache
from hashlib import sha256
import json
import math
from pathlib import Path
from statistics import fmean, stdev
import struct


SEATS = range(9)
POS = ('BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO')
CHANGES = ('Swaps', 'Reverse', 'Wave')
BB = 6


def check(ok, why):
    if not ok:
        raise ValueError(why)


def compact(obj):
    return json.dumps(obj, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def deck(seed, domain, hand):
    prefix = compact([domain, seed, 'deck', hand]).encode()

    def words():
        counter = 0
        while True:
            yield from struct.unpack('<8I', sha256(prefix + str(counter).encode()).digest())
            counter += 1

    rng = words()
    cards = [rank + suit for rank in '23456789TJQKA' for suit in 'shdc']
    for n in range(52, 1, -1):
        word = next(rng)
        while word >= (2**32 // n) * n:
            word = next(rng)
        j = word % n
        cards[n-1], cards[j] = cards[j], cards[n-1]
    return ''.join(cards[:23])


def session(row, panel, cfg, rotation, deals, digest):
    hero = (rotation + 2) % 9
    check(row['rot'] == rotation and row['cards'] == digest, 'rotation or deck')
    check(len(row['ledger']) == len(row['history']) == len(deals), 'session length')
    depths = panel['roster']['depths'] or [cfg['depth_bb']] * 9
    start = [BB * depths[(s-rotation) % 9] for s in SEATS]
    stack = start
    gains, actions = [], sha256()
    fees = topups = decisions = limited = 0
    fallbacks = Counter()
    for i, (entry, history) in enumerate(zip(row['ledger'], row['history'])):
        q, net, fee = entry['request'], entry['net'], entry['fee']
        sb, button = i % 9, (i-1) % 9
        check(q['button'] == button and q['bb'] == BB and q['sb'] == 3 and
              q['profile'] == 'wpk9-each-1sb' and q['op'] == 'settle' and
              (q['mode'], q['rounding'], q['allocation']) == ('flop_only', 'floor', 'proportional'),
              'room or button')
        cards, board = deals[i], q['board']
        check(len(board) in (0, 6, 8, 10) and board == cards[36:36+len(board)], 'board')
        folded = {s for s, move in q['actions'] if move == 'f'}
        show = [cards[4*s:4*s+4] if s not in folded and len(folded) < 8 else None for s in SEATS]
        check(q['show'] == show and (len(folded) == 8 or len(board) == 10), 'showdown')
        turns = entry['turns']
        check([move for s, move in q['actions'] if s == hero] == [t['action'] for t in turns],
              'hero actions')
        actions.update(compact([q['actions'], net, fee]).encode())
        decisions += len(turns)
        limited += sum(t['limited'] for t in turns)
        fallbacks.update(t['fallback'] for t in turns if t['fallback'])

        if cfg['balance'] == 'reset':
            stack = start
        required = [3] * 9
        required[sb], required[(sb+1) % 9] = 6, 9
        adds = [start[s]-stack[s] if stack[s] < required[s] else 0 for s in SEATS]
        opening = [stack[s]+adds[s] for s in SEATS]
        check(adds == entry['adjustments'] and opening == q['stack'], 'top-up or opening balance')
        check(len(net) == 9 and all(type(v) is int for v in net) and sum(net) == -fee and
              fee == (min(18, 3*history[3]//100) if board else 0), 'net conservation or fee')
        check(history[:2] == [net[hero], fee] and history[4] == POS[(hero-button) % 9] and
              history[8] == adds[hero] and history[10] == opening[hero], 'hero history')
        stack = [opening[s]+net[s] for s in SEATS]
        check(min(stack) >= 0, 'negative closing balance')
        gains.append(net[hero])
        fees += fee
        topups += sum(v > 0 for v in adds)

    search = row['search']
    check(actions.hexdigest() == row['actions'] and
          (sum(gains), fees, topups) == (row['chips'], row['fees'], row['topups']), 'settlement totals')
    check(decisions == search['decisions'] == len(row['times']) and
          all(type(t) is int and t >= 0 for t in row['times']) and limited == search['limited'] and
          dict(fallbacks) == search['reasons'] and fallbacks['timeout'] == search['timeouts'] and
          sum(fallbacks.values()) == search['fallbacks'], 'timing or fallback totals')
    return gains


@lru_cache(None)
def t95(df):
    # Under t = sqrt(df) * tan(x), Student's density is proportional to
    # cos(x) ** (df-1). Integrate by parts for integer degrees of freedom.
    def mass(x):
        sine, cosine = math.sin(x), math.cos(x)
        a, b = x, sine
        for k in range(2, df):
            a, b = b, ((k-1)*a + sine*cosine**(k-1))/k
        return a if df == 1 else b

    lo, hi = 0, math.pi/2
    target = .95 * mass(hi)
    for _ in range(55):
        mid = (lo+hi)/2
        if mass(mid) < target:
            lo = mid
        else:
            hi = mid
    return math.sqrt(df)*math.tan(hi)


def audit(folder, challenger='hybrid'):
    raw_plan = (folder/'plan.json').read_bytes().strip()
    plan_hash = sha256(raw_plan).hexdigest()
    cfg = json.loads(raw_plan)['config']
    arms, labels = list(cfg['arms']), cfg['lineups']
    blocks, rotations, hands, switch = (cfg[k] for k in ('blocks', 'rotations', 'hands', 'switch_at'))
    check(cfg['room_ids'] == [0] and cfg['history'] == 'ledger' and cfg['balance'] in ('carry', 'reset')
          and 0 < switch < hands and blocks > 0 and 1 <= rotations <= 9 and
          {'active', challenger} <= set(arms) and len(set(labels)) == len(labels), 'unexpected plan')
    windows = {'all': (0, hands), 'before': (0, switch), 'post': (switch, hands),
               'first20': (switch, min(hands, switch+20)), 'first50': (switch, min(hands, switch+50))}
    chips = defaultdict(list)
    timings, counters = defaultdict(list), defaultdict(Counter)
    seen = set()
    distinct = set()
    for b in range(blocks):
        raw = (folder/f'block-{b}.json').read_bytes().strip()
        # Hash the original JSON bytes to preserve JS number formatting.
        head, sep, tail = raw.partition(b',"data":')
        check(sep and tail.endswith(b'}') and
              head == b'{"hash":"' + sha256(tail[:-1]).hexdigest().encode() + b'"', f'block {b} digest')
        block = json.loads(tail[:-1])
        check(block['index'] == b and block['plan'] == plan_hash and
              [p['label'] for p in block['panels']] == labels, f'block {b} plan or panels')
        domain = compact(['wpk9.v1', cfg['phase'], b])
        deals = [deck(cfg['seed'], domain, i+1) for i in range(hands)]
        distinct.update(deals)
        check(len(distinct) == (b+1)*hands, 'duplicate physical deal')
        digest = sha256(''.join(deals).encode()).hexdigest()
        check(digest not in seen, 'repeated deal block')
        seen.add(digest)
        for panel in block['panels']:
            label = panel['label']
            check(panel['room'] == 0 and list(panel['results']) == arms, 'panel or arm mismatch')
            for arm, rows in panel['results'].items():
                check(len(rows) == rotations, 'missing rotation')
                for j, row in enumerate(rows):
                    try:
                        gains = session(row, panel, cfg, (b+j) % 9, deals, digest)
                    except ValueError as error:
                        raise ValueError(f'{b} {label} {arm} rotation {j}: {error}') from error
                    for name, (start, stop) in windows.items():
                        chips[label, arm, name].append(sum(gains[start:stop]))
                    timings[arm].extend(row['times'])
                    for key in ('fallbacks', 'timeouts', 'limited'):
                        counters[arm][key] += row['search'][key]

    def paired(groups, name):
        start, stop = windows[name]
        count = (stop-start)*rotations*len(groups)
        factor = 100/(BB*count)
        # Pool within each deck block first. Seats and lineups share cards.
        totals, stats = {}, {}
        for arm in arms:
            seats = [sum(v) for v in zip(*(chips[g, arm, name] for g in groups))]
            totals[arm] = [sum(seats[i:i+rotations]) for i in range(0, len(seats), rotations)]
            # Fractional empirical 5% tail of the individual sessions.
            ordered = sorted(x for g in groups for x in chips[g, arm, name])
            mass = len(ordered)/20
            tail = sum(x * min(1, max(0, mass-i)) for i, x in enumerate(ordered))
            stats[arm] = dict(bb100=factor*fmean(totals[arm]), worstSessionBB=ordered[0]/BB,
                              es5LossBB=-tail/(mass*BB))
        diffs = [x-y for x, y in zip(totals[challenger], totals['active'])]
        delta = factor*fmean(diffs)
        interval = None
        if len(set(diffs)) > 1:
            half = factor*stdev(diffs)*t95(blocks-1)/math.sqrt(blocks)
            interval = [delta-half, delta+half]
        return dict(handsPerArm=count*blocks, arms=stats, delta=delta, t95=interval)

    timing = {}
    for arm, times in timings.items():
        times.sort()
        timing[arm] = dict(decisions=len(times), p99Ms=times[math.ceil(.99*len(times))-1]/1000,
                           maxMs=times[-1]/1000, overBudget=sum(t > 1000*cfg['budget_ms'] for t in times),
                           **counters[arm])
    result = dict(verified=hands*blocks*rotations*len(arms)*len(labels), blocks=blocks,
                  switchAfter=switch, deltaBB100=f'{challenger} - active',
                  panels={g: {k: paired([g], k) for k in windows} for g in labels},
                  all=paired(labels, 'all'), timing=timing)
    if set(CHANGES) <= set(labels):
        result['post'] = paired(CHANGES, 'post')
    return result


def compare(folder):
    """Recalculate the complete scorecard, including the matched-start check."""
    saved = json.loads((folder/'result.json').read_bytes())
    scores = saved.get('scores')
    close = lambda x, y: math.isclose(x, y, abs_tol=1e-7)
    for candidate in scores['post']['delta'] if scores else ['hybrid']:
        result = audit(folder, candidate)
        check(result['verified'] == saved['verified'], 'hand count')
        if scores:
            for k, timing in result['timing'].items():
                check(all(close(val, scores['timing'][k][name]) for name, val in timing.items()),
                      'timing '+k)
            pairs = [(result[x], scores[x]) for x in ['all','post']]
            pairs.extend((w, scores['panels'][g][k])
                         for g,p in result['panels'].items() for k,w in p.items())
            for x,y in pairs:
                d = y['delta'][candidate]
                check(all(close(val, y['arms'][arm][name]) for arm,metrics in x['arms'].items()
                          for name,val in metrics.items()), 'unpaired statistic')
                check(close(x['delta'], d['mean']) and
                      (not x['t95'] or all(close(a,b) for a,b in zip(x['t95'], [d['lower'],d['upper']]))),
                      'paired contrast')
        else:
            for label, data in result['panels'].items():
                check(data['before']['delta'] == 0, 'changed prefix')
                for k in ('post', 'first20', 'first50'):
                    x,y = data[k], saved['panels'][label][k]
                    check(close(x['delta'],y['mean']) and close(x['t95'][0],y['lower'])
                          and close(x['t95'][1],y['upper']), 'matched-start contrast')
        print('PASS independently audited', result['verified'], 'hands for', candidate)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--compare', action='store_true')
    args = parser.parse_args()
    if args.compare:
        compare(args.folder)
    else:
        print(compact(audit(args.folder)))
