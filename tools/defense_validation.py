#!/usr/bin/env python3
"""Audit a completed HU100 scorecard or defense holdout without playing hands.

    python3 -B tools/defense_validation.py .local/bench/runs/RUN_ID

Write the JSON output *outside* the checksummed run directory. Log files store
the deck seed and index, not cards. Reproduce each deal in Python, check all
bets and settlements, and compare the observed actions and selected-action
probabilities. The last-action expectation is secondary, conditional on the
actual cards, preceding history and solver adoption. It does not integrate
over hidden cards, earlier actions or runtime variability.
"""
import argparse
from array import array
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from hashlib import sha256
import json
from pathlib import Path
import re
import statistics
import sys

import scorecard as sc
from evaluate import FAMILY, describe, finite, load, records, require

sys.path.insert(0, str(sc.ROOT / 'tests'))
from slumbot_replay import best  # pure Python seven-card rank, no game or network state

MASK = (1 << 64) - 1
STACK = 10000
BB = 100
CARDS = tuple(r+s for s in 'cdhs' for r in '23456789TJQKA')


def derive(seed, stream):
    """Match the arena's unsigned 64-bit substream numbering."""
    z = (seed + (stream+1) * 0x9E3779B97F4A7C15) & MASK
    z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK
    z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK
    return z ^ (z >> 31)


def mt19937_64(seed):
    state = [seed]
    for i in range(1, 312):
        prev = state[-1]
        state.append((6364136223846793005 * (prev ^ (prev >> 62)) + i) & MASK)
    i = 0
    while True:
        word = (state[i] & 0xFFFFFFFF80000000) | (state[(i+1) % 312] & 0x7FFFFFFF)
        x = state[(i+156) % 312] ^ (word >> 1)
        if word & 1:
            x ^= 0xB5026F5AA96619E9
        state[i] = x
        i = (i+1) % 312
        x ^= (x >> 29) & 0x5555555555555555
        x ^= (x << 17) & 0x71D67FFFEDA60000
        x ^= (x << 37) & 0xFFF7EEE000000000
        yield x ^ (x >> 43)


def deal(seed, index):
    rng = mt19937_64(derive(derive(seed, index), 0))
    deck = list(CARDS)
    for i in range(9):
        n = 52-i
        x = next(rng)
        while x < (1 << 64) % n:
            x = next(rng)
        j = i + x % n
        deck[i], deck[j] = deck[j], deck[i]
    return deck[:9]


def showdown(deck):
    """Return seat 0's payoff sign. Hole cards alternate, then come five board cards."""
    a, b = (best(deck[p:4:2] + deck[4:]) for p in (0, 1))
    return (a > b) - (a < b)


def replay(hand, seat, sign):
    """Check every event. Return (fold, call) net chips iff hero faced a river jam."""
    require(type(hand['seat']) is int and hand['seat'] == seat in (0, 1), 'wrong hero seat')
    acts, trace = hand['actions'], hand['decisions']
    require(isinstance(acts, list) and 0 < len(acts) <= 256 and isinstance(trace, list),
            'invalid hand log')
    street = actor = decision = 0
    first = True
    bets = [50, BB]
    stack = [STACK-50, STACK-BB]
    minimum = BB
    jam = net = None
    result = sign if seat == 0 else -sign
    for k, action in enumerate(acts):
        require(net is None, 'action after game ended')
        other = 1-actor
        owed = bets[other] - bets[actor]
        require(stack[actor] > 0 and 0 <= owed <= stack[actor], 'invalid stack')
        if actor == seat:
            require(decision < len(trace), 'missing hero decision')
            t = trace[decision]
            require(isinstance(t, list) and len(t) == 5 and type(t[0]) is int and t[0] == k
                    and isinstance(t[2], str) and t[2] and finite(t[3]) and t[3] >= 0
                    and finite(t[4]) and 0 < t[4] <= 1+1e-9, 'invalid decision trace')
            decision += 1
            if street == 3 and owed > 0 and stack[other] == 0:
                require(k == len(acts)-1 and action in ('c', 'f'), 'nonterminal jam response')
                jam = (stack[actor]-STACK, result * STACK)
        if action == 'f':
            require(owed > 0, 'fold for free')
            net = (STACK-stack[actor]) * (-1 if actor == seat else 1)
        elif action in ('x', 'c'):
            require((action == 'c') == (owed > 0), 'invalid call or check')
            stack[actor] -= owed
            bets[actor] += owed
            if min(stack) == 0 or (street == 3 and not first):
                require(stack[0] == stack[1], 'unmatched showdown')
                net = result * (STACK-stack[actor])
            elif first:
                first, actor = False, other
            else:
                street += 1
                first, actor, bets, minimum = True, 1, [0, 0], BB
        else:
            require(isinstance(action, str) and re.fullmatch(r'r[1-9][0-9]{0,4}', action),
                    'invalid action')
            target = int(action[1:])
            cap = min(a+b for a, b in zip(bets, stack))
            raise_by = target-bets[other]
            require(0 < raise_by and target <= cap and (raise_by >= minimum or target == cap),
                    'invalid raise')
            minimum = max(raise_by, minimum)
            stack[actor] -= target-bets[actor]
            bets[actor] = target
            first, actor = False, other
    require(decision == len(trace), 'extra decision')
    require(type(hand['net']) is int and net == hand['net'], 'invalid or incomplete settlement')
    return jam


def call_probability(hand):
    # With two legal actions only, the sampled action's logged mass identifies both.
    p = min(1., hand['decisions'][-1][4])
    return p if hand['actions'][-1] == 'c' else 1-p


@dataclass
class Ledger:
    hands: int = 0
    adopted: Counter = field(default_factory=Counter)
    fallback: Counter = field(default_factory=Counter)
    changes: Counter = field(default_factory=Counter)
    changed_deals: set = field(default_factory=set)

    def compare(self, new, old, seat, sign, index):
        """Return sampled and Rao–Blackwellized chip differences for one paired hand."""
        a, b = new['actions'], old['actions']
        require(len(a) == len(b) and a[:-1] == b[:-1], 'different preceding actions')
        for key in ('lbr_interpolations', 'cfr_trace', 'cfr_fallbacks'):
            require(new.get(key) == old.get(key), 'opponent trace mismatch')
        jam = replay(old, seat, sign)
        require(jam == replay(new, seat, sign), 'different jam context')
        require(len(new['decisions']) == len(old['decisions']), 'decision count mismatch')
        for x, y in zip(new['decisions'], old['decisions']):
            require(y[1:3] == ['river_v3', 'not_requested'], 'unexpected reference policy')
            if jam is None or x[0] != len(a)-1:
                require(x[:3] == y[:3] and x[4] == y[4], 'pre-jam decision drift')
        self.hands += 1
        delta = new['net'] - old['net']
        if jam is None:
            require(a == b and delta == 0, 'change outside hero river jam')
            return 0, 0.
        _, source, status, _, prob = new['decisions'][-1]
        if source == 'experimental_dcfr':
            require(status == 'ok', 'uncertified adoption')
            self.adopted[status] += 1
        else:
            require(source == 'river_v3' and status != 'not_requested' and a == b
                    and prob == old['decisions'][-1][4], 'fallback differs from base')
            self.fallback[status] += 1
        if a != b:
            self.changed_deals.add(index)
            self.changes[b[-1] + '_to_' + a[-1]] += 1
        fold, call = jam
        rb = (call_probability(new) - call_probability(old)) * (call-fold)
        return delta, rb

    def add(self, other):
        self.hands += other.hands
        self.adopted.update(other.adopted)
        self.fallback.update(other.fallback)
        self.changes.update(other.changes)
        self.changed_deals.update(other.changed_deals)

    def summary(self):
        adoption, fallback = sum(self.adopted.values()), sum(self.fallback.values())
        return dict(paired_hands=self.hands, scheduled=adoption+fallback,
                    adopted=adoption, adoption_reasons=dict(self.adopted),
                    fallbacks=fallback, fallback_reasons=dict(self.fallback),
                    changed_hands=sum(self.changes.values()), changed_deals=len(self.changed_deals),
                    changes=dict(self.changes))


def series(folder, plan, opponent, seed, signs):
    """One column per estimate, one observation per deal (both seats included)."""
    paths = [folder/side/(opponent+'.jsonl') for side in ('new', 'old')]
    runtime = []
    for side, path in zip(('new', 'old'), paths):
        config, name, _, info = load(path)
        v = plan['versions'][side]
        pinned = sc.CFR_DIGEST if name == 'cfr' else sc.BASE if name in ('river','lbr','lbr-wide') else None
        require(opponent == name and config['rules'] == sc.RULES and config['mode'] == v['mode']
                and config['model_sha256'] == v['files'][sc.MODEL] and config['seed'] == seed
                and config['deals'] == len(signs) and config['offset'] == 0 and not config['old']
                and not config['wide'] and config['limit_ms'] == plan['budget_ms']
                and config['threads'] == plan['threads'] and info.get('opponent_sha256') == pinned,
                'wrong version, deck stream, opponent or runtime')
        runtime.append(info['runtime']['new'])
    ledger = Ledger()
    columns = (array('d'), array('d'))
    with paths[0].open() as left, paths[1].open() as right:
        logs = (records(left), records(right))
        for rows in logs:
            next(rows)
        for index, sign in enumerate(signs):
            pair = [next(rows) for rows in logs]
            require(all(set(row) == {'index', 'new'} and row['index'] == index for row in pair),
                    'unpaired deal index')
            diffs = []
            for seat in (0, 1):
                try:
                    x, y = (row['new'][seat] for row in pair)
                    diffs.append(ledger.compare(x, y, seat, sign, index))
                except (ValueError, TypeError, KeyError, IndexError) as error:
                    raise ValueError(f'{opponent} deal {index} seat {seat}: {error}') from error
            for out, values in zip(columns, zip(*diffs)):
                out.append(statistics.fmean(values))
    candidate, reference = runtime
    counters = ledger.summary()
    require(reference['scheduled'] == reference['adopted'] == 0 and
            all(counters[k] == candidate[k] for k in ('scheduled', 'adopted')) and
            candidate['statuses'] == dict(ledger.adopted + ledger.fallback),
            'adoption counters disagree with decisions')
    return ledger, columns


def combined(columns):
    """Align common deal indices across opponents before computing any interval."""
    require(columns and all(len(pair) == 2 for pair in columns) and
            len({len(values) for pair in columns for values in pair}) == 1, 'unpaired columns')
    return tuple(array('d', map(statistics.fmean, zip(*values))) for values in zip(*columns))


def metrics(columns):
    return {key: describe(values) for key, values in zip(('delta', 'rb_delta'), columns)}


def summary(ledger, columns):
    require(ledger.hands > 0, 'no paired hands')
    return {**ledger.summary(), **metrics(columns),
            'total_delta_chips': int(round(statistics.fmean(columns[0])*ledger.hands)),
            'total_rb_delta_chips': statistics.fmean(columns[1])*ledger.hands}


def panel(folder, plan, report, probe=False):
    names = plan['probes' if probe else 'opponents']
    n, seed = (plan[('probe_' if probe else '') + key] for key in ('deals', 'seed'))
    require(type(n) is int and 1 <= n <= 1000000 and set(report['opponents']) == set(names)
            and report['independent_deals'] == n and report['hands'] == 4*n*len(names),
            'incomplete panel')
    signs, deck_hash = array('b'), sha256()
    for index in range(n):
        cards = deal(int(seed), index)
        deck_hash.update(''.join(cards).encode('ascii'))
        signs.append(showdown(cards))
    total, opponents, columns, groups = Ledger(), {}, [], defaultdict(list)
    for name in names:
        ledger, pair = series(folder, plan, name, seed, signs)
        opponents[name] = summary(ledger, pair)
        require(opponents[name]['delta']['mean'] == report['opponents'][name]['delta']['mean'],
                'scorecard delta disagrees with replay')
        total.add(ledger)
        columns.append(pair)
        groups[FAMILY[name]].append(pair)
    families = [combined(group) for group in groups.values()]
    family_metrics = metrics(combined(families))
    require(abs(family_metrics['delta']['mean'] - report['equal_family_mean']['mean']) < 1e-9,
            'scorecard equal-family mean disagrees with replay')
    return dict(deals=n, seed=seed, deck_sha256=deck_hash.hexdigest(), opponents=opponents,
                overall=summary(total, combined(columns)), equal_family=family_metrics)


def audit(folder):
    require((folder/'checksums.json').is_file(), 'expected a completed scorecard directory')
    index = sc.digest(folder/'checksums.json')
    report = sc.verify(folder)
    plan = report['plan']
    require(report['completed'] and plan['rules'] == sc.RULES and
            set(plan['versions']) == {'old', 'new'}, 'wrong protocol')
    names = plan['opponents'] + plan['probes']
    require(plan['opponents'] and len(set(names)) == len(names) and set(names) <= set(FAMILY),
            'unknown or repeated opponent')
    require({p.relative_to(folder) for p in folder.rglob('*.jsonl')} ==
            {Path(side)/(name+'.jsonl') for name in names for side in ('new','old')},
            'unexpected or missing opponent logs')
    for side, name, mode in [('new', 'hu100-v1.1.0', 'defense'), ('old', 'hu100-v1', 'base')]:
        v = plan['versions'][side]
        require(v['name'] == name and v['mode'] == mode and v['files'][sc.MODEL] == sc.BASE
                and v == sc.version(name), 'snapshot mismatch')
    require(plan['versions']['old'] == sc.read(sc.ROOT/'reports/hu100-v1-manifest.json') and
            plan['versions']['old']['opponent_sources'] == plan['versions']['new']['opponent_sources'],
            'golden snapshot or fixed opponents changed')
    main = panel(folder, plan, report['panel'])
    probe = panel(folder, plan, report['probe'], True) if plan['probes'] else None
    require(sc.verify(folder) == report and index == sc.digest(folder/'checksums.json'),
            'run changed during validation')
    return dict(verified=True, run_id=plan['id'], profile=plan['profile'], checksums_sha256=index,
                candidate='hu100-v1.1.0', reference='hu100-v1', panel=main, probe=probe,
                units='means and t95 in bb/100, sample_sd_bb per duplicate deal, totals in chips',
                pairing='candidate minus reference, all hands, both seats per deal, common indices across opponents',
                overall_weighting='equal opponents, separate equal-family mean, probes excluded',
                rb_scope='conditional expectation over final hero call/fold only, using logged action mass',
                scope='sampled actions and selected-action probabilities, no full policy equivalence claim',
                intervals='descriptive pointwise paired t intervals, no correction or promotion decision',
                caveat='no or rare changes can produce misleadingly narrow intervals')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(audit(args.folder), indent=2, allow_nan=False))
    except (ArithmeticError, OSError, ValueError, TypeError, IndexError, KeyError) as error:
        parser.error(str(error))
