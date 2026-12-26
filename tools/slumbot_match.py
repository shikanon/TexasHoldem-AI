#!/usr/bin/env python3
"""One serial anonymous session against the official Slumbot 200BB API.

No login, no HTTP retries of ambiguous moves, no token in persisted output.
An interruption is reported even when a later session succeeds.
"""
from pathlib import Path
import argparse
from datetime import datetime, timezone
import http.client
import json
import os
import re
import subprocess
import time

from scorecard import ROOT, VERSIONS, MODEL, ORT, digest, version
from league import save
from evaluate import require

HOST='slumbot.com'
API='/slumbot/api/'
PLAYER=ROOT/'build/slumbot_player'
KEEP=('action','board','client_pos','hole_cards','bot_hole_cards','winnings','baseline_winnings',
      'session_num_hands','session_total','session_baseline_total')


def actions(line):
    require(isinstance(line,str) and re.fullmatch(r'(?:[fkc/]|b[1-9][0-9]{0,4})*',line)
            and line.count('/')<=3, 'bad action string')
    return [t.replace('k','x').replace('b','r') for t in re.findall(r'[fkc]|b[0-9]+',line)]


def post(c, route, token, incr=None):
    data={'token':token} if token else {}
    if incr is not None:
        data['incr']=incr
    c.request('POST',API+route,json.dumps(data),{'Content-Type':'application/json',
               'User-Agent':'HU100-offline-research/1.0'})
    response=c.getresponse()
    raw=response.read()
    if response.status!=200:
        raise ConnectionError('HTTP '+str(response.status))
    obj=json.loads(raw)
    if not isinstance(obj,dict) or obj.get('error_msg') or obj.get('error'):
        raise ConnectionError('API error')
    return obj


def hand(c, token, child, trace):
    data=post(c,'new_hand',token)
    start=data['hole_cards'],data['client_pos']
    require(start[1] in (0,1) and len(start[0])==2,'seat or hole cards')
    history=[]
    while True:
        token=data.get('token') or token
        require(token and start==(data['hole_cards'],data['client_pos']), 'changed hand')
        line=actions(data['action'])
        require(line[:len(history)]==history,'server action differs from submission')
        if data.get('winnings') is not None:
            require(type(data['winnings']) is int and abs(data['winnings'])<=20000,'invalid net')
            return token,{k:data[k] for k in KEEP if k in data}
        query=dict(button=0,hand=''.join(start[0]),board=''.join(data['board']),actions=line)
        begin=time.monotonic()
        child.stdin.write(json.dumps(query)+'\n')
        child.stdin.flush()
        d=json.loads(child.stdout.readline())
        ms=1000*(time.monotonic()-begin)
        require('error' not in d and d['initial']==20000 and d['actor']==1-start[1]
                and d['event']==len(line) and d['source']=='river_v3','wrong local state')
        move=d['action']
        require(dict(d['policy']).get(move,0)>0,'invalid sampled action')
        trace.append(dict(event=len(line), action=move, ms=ms, policy=d['policy']))
        history=line+[move]
        data=post(c,'act',token,move.replace('x','k').replace('r','b'))


def run(folder, n, seed):
    require(1<=n<=100000 and 0<=seed<2**64,'invalid sample or seed')
    snap=version('hu100-v1')
    frozen=VERSIONS/snap['name']
    require(snap==json.loads((ROOT/'reports/hu100-v1-manifest.json').read_text()), 'unknown snapshot')
    for path in ('build/common.o','build/game.o','build/river.o'):
        require(digest(ROOT/path)==snap['opponent_sources'][path],'unmatched object')
    require(snap['files'][ORT]==digest(ROOT/ORT),'ORT mismatch')
    inputs=[PLAYER,ROOT/'tools/slumbot_player.cpp',Path(__file__).resolve(),frozen/MODEL]
    def hashes():
        return {str(p.relative_to(ROOT)):digest(p) for p in inputs}
    plan=dict(version=snap['name'],mode='base',initial=20000,blinds=[50,100],
              endpoint='https://'+HOST+API, count=n, action_seed=str(seed), digests=hashes(),
              created=datetime.now(timezone.utc).isoformat(), concurrent_requests=1,
              protocol='fixed completed hands; no optional stopping; no action retries; record interruptions')
    folder.mkdir(parents=True,exist_ok=False)
    save(folder/'plan.json',plan)
    session=errors=finished=0
    start=time.monotonic()
    c=None
    with (folder/'hands.jsonl').open('x') as log, (folder/'errors.jsonl').open('x') as failures, \
            subprocess.Popen([PLAYER,'--model',frozen/MODEL,'--seed',str(seed)],text=True,
                             stdin=subprocess.PIPE,stdout=subprocess.PIPE) as child:
        while finished<n:
            if c is None:
                c=http.client.HTTPSConnection(HOST,timeout=18)
                token=''
                session+=1
            trace=[]
            try:
                token,row=hand(c,token,child,trace)
            except (OSError,http.client.HTTPException,json.JSONDecodeError) as error:
                errors+=1
                kind=str(error) if type(error) is ConnectionError and re.fullmatch(r'HTTP [0-9]{3}|API error',str(error)) else type(error).__name__
                print(json.dumps(dict(after=finished,session=session,kind=kind,actions=len(trace))),file=failures,flush=True)
                print('interruption',finished,kind,flush=True)
                c.close()
                c=None
                if errors>=8 or kind in ('HTTP 401','HTTP 403','HTTP 429'):
                    raise RuntimeError('stopping on repeated errors or server limit') from None
                time.sleep(min(60,2**(errors+1)))
                continue
            row.update(index=finished,session=session,decisions=trace)
            print(json.dumps(row,separators=(',',':'),allow_nan=False),file=log,flush=True)
            finished+=1
            if finished<=3 or finished%10==0:
                print('completed',finished,'of',n,'elapsed_s',round(time.monotonic()-start,1),flush=True)
        c.close()
        child.stdin.close()
        require(child.wait(timeout=10)==0,'player failed')
    require(hashes()==plan['digests'],'player drift')
    save(folder/'receipt.json',dict(hands=finished,interrupted_requests=errors,sessions=session,
         wall_s=time.monotonic()-start,sha256={name:digest(folder/name) for name in
                                             ['plan.json','hands.jsonl','errors.jsonl']}))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--hands',type=int,default=256)
    parser.add_argument('--seed',type=int,default=202612261705)
    args=parser.parse_args()
    os.umask(0o077)
    run(args.directory,args.hands,args.seed)
