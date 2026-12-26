"""Offline verification of one completed Slumbot hand per JSONL row.

Uses only stdlib. No C++ state, model, online calls or sampling. Seat indices
follow Slumbot's client_pos: 0 = BB, 1 = BTN/SB. Monetary units are chips.
Run python3 tests/slumbot_replay.py LOG.jsonl or --self-test.
"""
import argparse
from collections import Counter
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import re
import sys

RANKS = '23456789TJQKA'
CARD = re.compile(r'[23456789TJQKA][cdhs]')
MOVE = re.compile(r'b[1-9][0-9]{0,4}|[kcf]')
BB, BTN = 0, 1
STACK = 20000


def check(ok, why):
    if not ok:
        raise ValueError(why)


def five(cards):
    # Lexicographic tiebreaks for all five-card high-hand categories.
    ranks = [RANKS.index(c[0])+2 for c in cards]
    grouped = sorted(((n,r) for r,n in Counter(ranks).items()), reverse=True)
    multiplicities = tuple(n for n,_ in grouped)
    order = tuple(r for _,r in grouped)
    flush = len({c[1] for c in cards}) == 1
    straight = 0
    if len(order) == 5:
        if order[0] - order[4] == 4:
            straight = order[0]
        elif order == (14,5,4,3,2):
            straight = 5
    if flush and straight:
        return 8, (straight,)
    if multiplicities == (4,1):
        return 7, order
    if multiplicities == (3,2):
        return 6, order
    if flush:
        return 5, order
    if straight:
        return 4, (straight,)
    category = {(3,1,1):3, (2,2,1):2, (2,1,1,1):1, (1,1,1,1,1):0}
    return category[multiplicities], order


def best(cards):
    check(len(cards) == 7, 'showdown requires seven cards')
    return max(five(c) for c in combinations(cards,5))


def check_decisions(actual, expected):
    check(type(actual) is list and len(actual) == len(expected), 'wrong hero decision count')
    for logged,(event, action) in zip(actual,expected):
        check(type(logged['event']) is int and logged['event'] == event, 'wrong decision index')
        check(logged['action'] == action, 'decision differs from actual hero move')


def replay(row):
    hero = row['client_pos']
    check(type(hero) is int and hero in (BB, BTN), 'invalid client position')
    hole = row['hole_cards']
    other = row.get('bot_hole_cards')
    if other is None:
        other = []
    board = row['board']
    check(type(hole) is list and len(hole)==2 and type(other) is list and len(other) in (0,2),
          'bad hole cards')
    check(type(board) is list and len(board) in (0,3,4,5), 'bad board')
    seen = hole+other+board
    check(all(type(c) is str and CARD.fullmatch(c) for c in seen) and len(set(seen)) == len(seen),
          'unknown or repeated card')
    history = row['action']
    check(type(history) is str and 0<len(history)<=2048, 'bad betting history')
    streets = history.split('/')
    check(len(streets)<=4, 'too many streets')
    remaining = [STACK-100, STACK-50]
    folded = None
    allin = False
    closed = False
    final = -1
    events = 0
    decisions = []
    for stage,text in enumerate(streets):
        # Some dealers emit empty streets after a called all-in.
        if allin:
            check(not text, 'action after called all-in')
            continue
        check(folded is None and text and (stage==0 or closed), 'unexpected street boundary')
        final = stage
        posted = [100,50] if stage==0 else [0,0]
        actor = BTN if stage==0 else BB
        last_raise = 100
        closed = False
        offset = 0
        while offset < len(text):
            check(not closed and folded is None, 'action after close')
            match = MOVE.match(text, offset)
            check(match, 'unknown move')
            first = offset == 0
            offset = match.end()
            t = match.group(0)
            villain = 1-actor
            to_call = posted[villain]-posted[actor]
            check(remaining[actor]>0 and 0<=to_call<=remaining[actor], 'invalid amount to call')
            if t == 'f':
                check(to_call>0, 'fold without a bet')
                folded = actor
                action = 'f'
            elif t in ('k','c'):
                check(t!='k' or not to_call, 'check facing a bet')
                action = 'c' if to_call else 'x'
                remaining[actor] -= to_call
                posted[actor] += to_call
                allin = min(remaining)==0
                closed = allin or not first
            else:
                amount = int(t[1:])
                cap = min(remaining[p]+posted[p] for p in (BB,BTN))
                check(posted[villain] < amount <= cap, 'raise outside effective stack')
                increment = amount-posted[villain]
                check(increment>=last_raise or amount==cap, 'below minimum raise')
                last_raise = max(last_raise, increment)
                remaining[actor] -= amount-posted[actor]
                posted[actor] = amount
                action = 'r'+str(amount)
            if actor==hero:
                decisions.append((events,action))
            events += 1
            actor = villain
    check_decisions(row['decisions'],decisions)
    staked = STACK - max(remaining)
    if folded is not None:
        check(len(board)==(0,3,4,5)[final], 'board length at fold')
        net = -staked if folded==hero else staked
    else:
        check((allin or final==3) and closed and remaining[0]==remaining[1], 'unfinished or unmatched hand')
        check(len(other)==2 and len(board)==5, 'missing showdown cards')
        a,b = best(board+hole),best(board+other)
        net = staked*((a>b)-(a<b))
    check(type(row['winnings']) is int and row['winnings']==net, 'net payoff mismatch')
    return net,events,len(decisions),folded is None


def strict_object(items):
    result = dict(items)
    check(len(result)==len(items), 'duplicate JSON key')
    return result


def verify(path):
    digest = sha256()
    counts = Counter()
    seats = {'BB':Counter(),'BTN':Counter()}
    first = None
    with path.open('rb') as data:
        for line,raw in enumerate(data,1):
            digest.update(raw)
            try:
                row = json.loads(raw,object_pairs_hook=strict_object)
                index = row['index']
                check(type(index) is int and index>=0,'bad index')
                if first is None:
                    first=index
                check(index==first+line-1,'missing or duplicate hand index')
                net,events,hero,showdown = replay(row)
                counts.update(hands=1, net_chips=net, actions=events, decisions=hero)
                counts['showdowns' if showdown else 'folds'] += 1
                counts['wins' if net>0 else 'losses' if net<0 else 'ties'] += 1
                seats[('BB','BTN')[row['client_pos']]].update(hands=1,net_chips=net)
            except (ValueError,KeyError,TypeError,IndexError) as exc:
                raise ValueError(f'line {line}: {exc}') from exc
    check(first is not None,'empty log')
    return dict(verified=True, log_sha256=digest.hexdigest(), engine='independent-python-high-seven-v1',
                first_index=first, rules='HU200-50-100', net_bb=counts['net_chips']/100,
                bb100=counts['net_chips']/counts['hands'], by_seat=seats,
                **{k:counts[k] for k in ('hands','net_chips','actions','decisions','showdowns',
                                        'folds','wins','losses','ties')})


def self_test():
    def case(pos, history, net, events, board='', other=''):
        return dict(client_pos=pos, action=history, winnings=net, hole_cards=['Ac','Ad'],
                    bot_hole_cards=other.split(),board=board.split(),
                    decisions=[dict(event=i,action=t) for i,t in events])
    cases = [
        case(1,'f',-50,[(0,'f')]), case(0,'f',50,[]),
        case(1,'b275b1400f',-275,[(0,'r275'),(2,'f')]),
        case(0,'b300c/kb800b15900f',1100,[(1,'c'),(2,'x'),(4,'r15900')],'2c 4s 7c'),
        case(0,'b19800b20000c///',20000,[(1,'r20000')],'3c 7s 5c Ah 2s','Kc Kh'),
        case(1,'ck/kk/kk/kk',0,[(0,'c'),(3,'x'),(5,'x'),(7,'x')],'Ts Js Qs Ks As','5d 3d'),
        case(0,'b300c/b19700c//',-20000,[(1,'c'),(2,'r19700')],'3c 7s 5c Kd 2s','Kc Kh')]
    for row in cases:
        replay(row)
    bad = [dict(cases[0],winnings=+50),dict(cases[1],client_pos=1),
           dict(cases[2],action='b275b350f'),dict(cases[3],board=[]),
           dict(cases[4],bot_hole_cards=[]),dict(cases[5],decisions=[]),
           dict(cases[6],action='b300c/b19701c//'),dict(cases[6],board=['Ac']*5)]
    for row in bad:
        try:
            replay(row)
        except ValueError:
            continue
        raise ValueError('invalid hand accepted')
    check(best('As 2d 3c 4c 5s 7s Qh'.split())==(4,(5,)), 'wheel')
    return dict(passed=True, accepted=len(cases), rejected=len(bad))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log',type=Path,nargs='?')
    parser.add_argument('--self-test',action='store_true')
    args=parser.parse_args()
    if not args.self_test and args.log is None:
        parser.error('expected a log path')
    try:
        print(json.dumps(self_test() if args.self_test else verify(args.log),indent=2))
    except (ValueError,OSError) as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(1)
