#!/usr/bin/env python3
"""Anonymous, serial Slumbot HU200 pilot for robust vs multi. Different server-dealt hands.

Only --run contacts Slumbot. --prepare locks a new directory for a later --run.
--verify only reads completed evidence, checks the receipt, replays all settlements
and recomputes the round contrasts. Interrupted moves are never resubmitted.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import http.client
import json
import math
import os
from pathlib import Path
import random
import re
import secrets
import select
from statistics import fmean
import subprocess
import sys
import time

from evaluate import describe, quantile, require
from league import save
from scorecard import ROOT, ENGINE, BASE, OPPONENT, ORT, digest
from slumbot_match import actions, post, HOST, API, KEEP

sys.path.insert(0, str(ROOT / 'tests'))
import slumbot_replay as replay
from slumbot_policy_replay import queries

PLAYER = 'build/slumbot_multi'
FILES = (PLAYER, ENGINE, OPPONENT, ORT, 'tools/slumbot_pair16.py', 'tools/slumbot_match.py',
         'tools/evaluate.py', 'tests/slumbot_replay.py', 'tests/slumbot_policy_replay.py')
MODES = ('robust', 'multi')
HANDS = 16
ROUNDS = 8
TOTAL = HANDS * ROUNDS * 2
LOGS = ('plan.json', 'hands.jsonl', 'errors.jsonl')


def hashes(folder, files):
    return {k: digest(folder / k) for k in files}


def read(path):
    return json.loads(path.read_bytes(), object_pairs_hook=replay.strict_object)


def design(seed):
    rng = random.Random(int(seed))
    first = list(MODES) * (ROUNDS//2)
    rng.shuffle(first)
    blocks = []
    for number, start in enumerate(first, 1):
        for mode in (start, MODES[1 - MODES.index(start)]):
            blocks.append(dict(round=number, mode=mode, seed=str(rng.getrandbits(60))))
    return dict(schema='slumbot-hu200-two-mode-pilot-01', initial=20000, blinds=[50,100],
                endpoint='https://'+HOST+API, hands_per_block=HANDS, count=TOTAL,
                seed=seed, blocks=blocks, concurrent_requests=1, anonymous=True,
                protocol='Eight rounds, randomly permuted balanced starting modes. '
                         'Each block uses a new anonymous session with independent local RNG. '
                         'Complete 16 hands per block. Never retry uncertain moves. Start a fresh '
                         'session on a network interruption, record every interruption. Stop on '
                         '401/403/429 or 8 interruptions. No score-based stopping.',
                estimand='Actual multi minus robust bb/100. Exploratory t interval over eight '
                         'round-level contrasts (different deals, independent rounds assumed). '
                         'Slumbot baseline_winnings is a secondary client-minus-self-play contrast.')


def prepare(folder):
    assets = hashes(ROOT, FILES)
    require(assets[OPPONENT] == BASE, 'wrong compact model')
    plan = design(str(secrets.randbits(62)))
    plan.update(assets=assets, created=datetime.now(timezone.utc).isoformat())
    folder.mkdir(parents=True, exist_ok=False)
    save(folder/'plan.json', plan)
    print('plan_sha256', digest(folder/'plan.json'), flush=True)


def validate_plan(plan):
    expected = design(plan['seed'])
    require(all(plan[k] == v for k,v in expected.items()) and set(plan['assets']) == set(FILES)
            and plan['assets'][OPPONENT] == BASE, 'invalid match plan')


class NetworkError(Exception):
    pass


def send(conn, route, token, incr=None):
    try:
        return post(conn, route, token, incr)
    except (OSError, http.client.HTTPException, json.JSONDecodeError) as error:
        kind = str(error) if type(error) is ConnectionError and re.fullmatch(
            r'HTTP [0-9]{3}|API error', str(error)) else type(error).__name__
        raise NetworkError(kind) from None


def verify_decision(d, street, mode):
    require(0 <= d['ms'] <= 10000 and d['street'] == street and
            isinstance(d['status'],str) and isinstance(d['source'],str) and
            type(d['multi_used']) is bool and type(d['approximate']) is bool,
            'invalid decision diagnostics')
    policy = dict(d['policy'])
    require(len(policy) == len(d['policy']) and all(math.isfinite(p) and p >= 0 for p in policy.values())
            and abs(sum(policy.values())-1) <= 1e-6 and policy.get(d['action'],0)>0, 'bad sampling policy')
    require(not d['multi_used'] or (mode == 'multi' and street == 3 and d['source']=='experimental_dcfr'),
            'unexpected multi adoption')


def hand(conn, token, player, mode, hand_id, trace):
    data = send(conn, 'new_hand', token)
    start = data['hole_cards'], data['client_pos']
    require(start[1] in (0,1) and len(start[0])==2, 'bad seat or hand')
    history = []
    while True:
        token = data.get('token') or token
        require(token and start == (data['hole_cards'],data['client_pos']), 'changed seat or hand')
        line = actions(data['action'])
        require(line[:len(history)] == history, 'server and local histories disagree')
        if data.get('winnings') is not None:
            row = {k:data[k] for k in KEEP if k in data}
            row.update(decisions=trace, hand_id=hand_id)
            replay.replay(row)
            return token, row
        query = dict(hand_id=hand_id, button=0, hand=''.join(start[0]), board=''.join(data['board']),
                     actions=line)
        t = time.monotonic()
        player.stdin.write(json.dumps(query)+'\n')
        player.stdin.flush()
        require(select.select([player.stdout], [], [], 10)[0], 'local timeout')
        d = json.loads(player.stdout.readline())
        ms = (time.monotonic()-t)*1000
        require('error' not in d and d['initial']==20000 and d['actor']==1-start[1]
                and d['event']==len(line), 'wrong local state')
        item = {k:d[k] for k in ('event','action','policy','source','street','status')}
        item.update(ms=ms, multi_used=d.get('multi_used',False), approximate=d.get('approximate',False))
        verify_decision(item, (0,3,4,5).index(len(data['board'])), mode)
        trace.append(item)
        history = line+[item['action']]
        token_move = item['action'].replace('x','k').replace('r','b')
        data = send(conn, 'act', token, token_move)


def append(stream, row):
    print(json.dumps(row, separators=(',',':'), allow_nan=False), file=stream, flush=True)


def run(folder):
    plan = read(folder/'plan.json')
    validate_plan(plan)
    require(hashes(ROOT, FILES) == plan['assets'], 'inputs changed')
    start = time.monotonic()
    errors = completed = sessions = 0
    with (folder/'hands.jsonl').open('x') as log, (folder/'errors.jsonl').open('x') as failures:
        for idx, block in enumerate(plan['blocks']):
            mode = block['mode']
            conn = None
            cmd = [ROOT/PLAYER, mode, ROOT/OPPONENT, block['seed']]
            with subprocess.Popen(cmd, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as player:
                try:
                    while completed < (idx+1)*HANDS:
                        if conn is None:
                            sessions += 1
                            token = ''
                            conn = http.client.HTTPSConnection(HOST, timeout=18)
                        trace = []
                        try:
                            token, row = hand(conn, token, player, mode, completed+errors+1, trace)
                        except BaseException as error:
                            errors += 1
                            kind = str(error) if isinstance(error, NetworkError) else type(error).__name__
                            append(failures, dict(after=completed, block=idx, session=sessions, mode=mode,
                                                  kind=kind, actions=len(trace)))
                            print('interrupted', completed, mode, kind, flush=True)
                            conn.close()
                            conn = None
                            if not isinstance(error, NetworkError):
                                raise
                            if errors >= 8 or kind in ('HTTP 401','HTTP 403','HTTP 429'):
                                raise RuntimeError('server limit or error ceiling') from None
                            time.sleep(min(60, 2**(errors+1)))
                            continue
                        row.update(index=completed, session=sessions, block=idx, mode=mode)
                        append(log, row)
                        completed += 1
                    player.stdin.close()
                    require(player.wait(timeout=10)==0, 'player failed')
                finally:
                    if conn:
                        conn.close()
                    if player.poll() is None:
                        player.kill()
            print('completed', completed, 'of', TOTAL, 'elapsed_s', round(time.monotonic()-start,1), flush=True)
    require(hashes(ROOT, FILES)==plan['assets'] and read(folder/'plan.json')==plan, 'inputs drifted')
    save(folder/'receipt.json', dict(hands=completed, interrupted_requests=errors, sessions=sessions,
                                    wall_s=time.monotonic()-start, sha256=hashes(folder, LOGS)))


def validate_rows(plan, receipt, rows, errors):
    validate_plan(plan)
    require(len(rows) == TOTAL == receipt['hands'] and len(errors) == receipt['interrupted_requests'] < 8,
            'incomplete or invalid sample size')
    require(not errors or (0 <= errors[0]['after'] and errors[-1]['after'] < TOTAL and
            [e['after'] for e in errors] == sorted(e['after'] for e in errors)), 'invalid interruption order')
    offset = session = 0
    baseline = all(type(r.get('baseline_winnings')) is int for r in rows)
    for n,r in enumerate(rows):
        block = n//HANDS
        mode = plan['blocks'][block]['mode']
        if n%HANDS == 0:
            session += 1
            count = net = relative = 0
        while offset<len(errors) and errors[offset]['after']==n:
            e = errors[offset]
            require(e['session']==session and e['block']==block and e['mode']==mode
                    and e['kind'] not in ('HTTP 401','HTTP 403','HTTP 429'), 'interruption mismatch')
            offset += 1
            session += 1
            count = net = relative = 0
        require((r['index'],r['session'],r['mode'],r['block'],r['hand_id']) == (n,session,mode,block,n+offset+1),
                'mismatched schedule')
        count += 1
        net += r['winnings']
        require((count,net)==(r['session_num_hands'],r['session_total']), 'API cash total mismatch')
        if baseline:
            require(abs(r['baseline_winnings'])<=40000, 'invalid baseline')
            relative += r['baseline_winnings']
            require(relative==r['session_baseline_total'], 'API baseline total mismatch')
        for q,d in queries(r):
            verify_decision(d,(0,3,4,5).index(len(q['board'])//2),mode)
    require(session == receipt['sessions'] and offset==len(errors), 'wrong session count')
    return baseline


def summarize(plan, receipt, rows, errors):
    baseline = validate_rows(plan, receipt, rows, errors)
    result = dict(plan=plan, receipt=receipt, interruptions=errors, by_mode={},
                  unit='bb/100 except *_bb and *_ms', contrast={}, duplicate_deals=False,
                  coverage='Adopted solver and multi counts over all client river decisions including fallbacks')
    fields = ['winnings'] + (['baseline_winnings'] if baseline else [])
    for mode in MODES:
        arm = [r for r in rows if r['mode']==mode]
        decisions = [d for r in arm for d in r['decisions']]
        river = [d for d in decisions if d['street']==3]
        times = sorted(d['ms'] for d in decisions)
        k = sum(e['mode']==mode for e in errors)
        n = len(arm)
        total = sum(r['winnings'] for r in arm)
        out = dict(hands=n, net_bb=total/100, interruptions=k,
                   missing_sensitivity_bb100=[(total+s*20000*k)/(n+k) for s in (-1,1)],
                   local_ms=dict(n=len(times), maximum=max(times,default=None),
                                 p95=quantile(times,.95) if times else None),
                   river=dict(requests=len(river), adopted=sum(d['source']=='experimental_dcfr' for d in river),
                              multi=sum(d['multi_used'] for d in river), statuses=dict(Counter(d['status'] for d in river)),
                              approximate=sum(d['approximate'] for d in river)),
                   emergencies=sum(d['source']=='emergency' for d in decisions), seats={})
        for field in fields:
            out[field] = describe([r[field] for r in arm])
        for p,key in enumerate(('BB','BTN')):
            seat = [r for r in arm if r['client_pos']==p]
            out['seats'][key] = dict(hands=len(seat), **{f:fmean(r[f] for r in seat) if seat else None for f in fields})
        result['by_mode'][mode] = out
    for field in fields:
        values = [fmean(r[field] for r in rows if r['block']==i) for i in range(ROUNDS*2)]
        diffs = [(values[i+1]-values[i])*(1 if plan['blocks'][i]['mode']=='robust' else -1)
                 for i in range(0,len(values),2)]
        stats = describe(diffs)
        require(abs(stats['mean'] - (result['by_mode']['multi'][field]['mean'] -
                                    result['by_mode']['robust'][field]['mean']))<1e-8, 'bad contrast')
        result['contrast'][field] = dict(block_means=values, multi_minus_robust=diffs,
                                         mean=stats['mean'], round_t95=stats['t95'])
    return result


def verify(folder):
    receipt = read(folder/'receipt.json')
    require(receipt['sha256']==hashes(folder,LOGS), 'changed evidence')
    settlement = replay.verify(folder/'hands.jsonl')
    def lines(name):
        return [json.loads(s,object_pairs_hook=replay.strict_object) for s in (folder/name).read_text().splitlines()]
    result = summarize(read(folder/'plan.json'), receipt, lines('hands.jsonl'), lines('errors.jsonl'))
    require(receipt['sha256']==hashes(folder,LOGS), 'changed evidence')
    result['settlement'] = settlement
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    g = parser.add_mutually_exclusive_group(required=True)
    for action in ('prepare','run','verify'):
        g.add_argument('--'+action, action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    folder = args.directory
    if args.prepare:
        prepare(folder)
    else:
        if args.run:
            if not folder.exists():
                prepare(folder)
            run(folder)
        report = verify(folder)
        if args.run:
            save(folder/'report.json',report)
        print(json.dumps(report, indent=2, allow_nan=False))
