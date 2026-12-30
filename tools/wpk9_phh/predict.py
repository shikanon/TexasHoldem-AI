"""Offline test on the pinned PHH cache. No action labels enter training.

A table, a date and each source alias are compared only in RAM to tell
whether the same occupant returned to the same seat for the very next
button. No player list, table identifier, card, or payout is written.
"""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

from extract import ROOT, CATALOG, members, project, require

folder = ROOT/'versions/wpk9-v2/phh'
meta = re.compile(rb'^(time|table|seats|players|hand) = (.*)$', re.M)
plan = folder/'predict.plan.json'
files = ['tools/wpk9_phh/'+f for f in ['extract.py','predict.cpp','predict.py','forecast.mjs']] + [
    'include/wpk9_fusion/memory.hpp','include/wpk9_drift/filter.hpp','include/wpk9_drift/guard.hpp',
    'include/wpk9_history/style.hpp','include/multi/betting.hpp','src/multi_betting.cpp',
    'versions/wpk9-v2/phh/catalog.json','versions/wpk9-v2/phh/counts.json']
def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def design():
    return dict(format='wpk2-public-prediction-1',train=['ps2_early','ps4_early'],
        target=['ps2_late','ps4_late','ftp25','ftp400'],reset_seconds=180,history_min=10,
        split=25,primary='matched minus real first-action log loss, pooled by seat-hand',
        pair='same table, hand and number of prior deals, all other eligible seats',
        source={k:checksum(ROOT/k) for k in files})

def chronological(cache):
    groups = defaultdict(list)
    seen=set()
    cat=json.loads(CATALOG.read_bytes())
    for key in ('ps2','ps4','ftp'):
        for blob in members(cat,cache,key,False):
            for raw in blob.split(b'\n['):
                if not raw.strip():
                    continue
                try:
                    day,z = project(raw,key)
                except (KeyError, ValueError):
                    continue
                f=dict(meta.findall(raw))
                code,public=z.split(' ',1)
                num=int(f[b'hand'])
                require((key,num) not in seen,'duplicate source hand')
                seen.add((key,num))
                if code.endswith('_early'):
                    groups[(code,0,b'')].append(public)
                    continue
                seats=tuple(int(x)-1 for x in f[b'seats'][1:-1].split(b', '))
                tokens=f[b'players'][2:-2].split(b"', '")
                h,m,s=map(int,f[b'time'].split(b':'))
                require(0<=h<24 and 0<=m<60 and 0<=s<60 and len(tokens)==len(set(tokens))==9 and
                        all(p and len(p)<256 for p in tokens) and
                        seats==tuple((seats[0]+i)%9 for i in range(9)),'bad seat order or clock')
                occupant=tuple(tokens[seats.index(i)] for i in range(9))
                groups[(code,day,f[b'table'])].append((3600*h+60*m+s,num,seats[0],occupant,public))
    specs=[]
    for (code,day,_),values in groups.items():
        if not day:
            specs.append((code,day,['1 0 0 '+p for p in values]))
            continue
        prev=None
        stream=[]
        for t,number,sb,seated,z in sorted(values):
            stable=0
            if prev is not None and 0<t-prev[0]<=180 and number>prev[1] and (sb-prev[2])%9==1:
                stable=sum(1<<i for i in range(9) if prev[3][i]==seated[i])
            stream.append('0 %s %s %s'%(stable,sb,z))
            prev=t,number,sb,seated
        specs.append((code,day,stream))
    return sorted(specs,key=lambda r:(bool(r[1]),r[0],r[1]))

def run(cache):
    source=design()
    require(source==json.loads(plan.read_bytes()),'changed plan')
    rows=chronological(cache)
    results=[]
    binary=ROOT/'build/wpk2_predict'
    with tempfile.TemporaryFile(mode='w+') as out:
        with subprocess.Popen([binary],text=True,stdin=subprocess.PIPE,stdout=out) as proc:
            for i,(_,_,lines) in enumerate(rows):
                for row in lines:
                    proc.stdin.write(str(i)+' '+row)
        require(proc.returncode==0,'failed to replay observations')
        out.seek(0)
        for l in out:
            f=l.split()
            i,ok,bad,eligible=map(int,f[:4])
            require(len(f)==28 and i==len(results),'unexpected row')
            cohort,day,lines=rows[i]
            require(ok+bad==len(lines),'hand count changed')
            bins=[dict(n=int(f[s]),trust=float(f[s+1]),pre=list(map(float,f[s+2:s+7])),
                       whole=list(map(float,f[s+7:s+12]))) for s in (4,16)]
            results.append(dict(cohort=cohort,day=day,valid=ok,rejected=bad,eligible=eligible,bins=bins))
    require(len(results)==len(rows),'incomplete file')
    return dict(plan=checksum(plan),engine=checksum(binary),tables=results)

def write(path,value):
    with path.open('x') as target:
        target.write(json.dumps(value,separators=(',',':'))+'\n')
if __name__=='__main__':
    a=argparse.ArgumentParser(description=__doc__)
    a.add_argument('command',choices=('plan','run','verify'))
    a.add_argument('cache',type=Path,nargs='?')
    a.add_argument('output',type=Path,nargs='?')
    args=a.parse_args()
    if args.command=='plan':
        write(plan,design())
    elif args.command=='verify':
        require(json.loads(plan.read_bytes())==design(),'unexpected prediction parameters')
        print('PASS public log prediction plan',checksum(plan))
    else:
        write(args.output,run(args.cache))

