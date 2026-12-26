#!/usr/bin/env python3
"""Post-match conditional EV on every observed jam in a fully deferred HU100 panel."""
import argparse
from collections import Counter
import json
from pathlib import Path
import statistics
import subprocess
import sys

import defense_recheck as recheck
import defense_validation as dv
from evaluate import describe, require
import scorecard as sc

FILES=['tools/defense_offline.py','tools/defense_offline.cpp','build/defense_offline',
       'tools/defense_recheck.py','tools/defense_validation.py','src/solver.cpp',
       'src/river.cpp','include/hu/range.hpp','include/hu/solver.hpp',sc.ORT]


def summarize(rows, n, opponents):
    """Sum the two orientations before averaging across opponents and independent deals."""
    columns={name:[0.0]*n for name in opponents}
    seen=set()
    for r in rows:
        key=(r['opponent'], r['index'], r['seat'])
        require(key not in seen and 0<=key[1]<n and key[2] in (0,1),'bad duplicate-deal index')
        seen.add(key)
        columns[key[0]][key[1]]+=r['delta_chips']/2
    points=[statistics.fmean(deal) for deal in zip(*columns.values())]
    return dict(paired=describe(points),
                opponents={name:describe(series) for name,series in columns.items()},
                statuses=dict(Counter(r['status'] for r in rows)))


def run(folder):
    before=sc.digest(folder/'checksums.json')
    evidence=dv.audit(folder)
    plan,selected=recheck.blocked(folder)
    total=evidence['panel']['overall']
    require(plan['profile']=='holdout' and not plan['probes'] and
            len(selected)==total['scheduled']>0 and not total['adopted'] and
            not total['changed_hands'],'expected all jam decisions to have fallen back')
    pinned=sc.hashed(sc.ROOT,FILES)
    archive=sc.read(sc.ROOT/'versions/hu100-v1.1.0/archive.json')['files']
    require(all(archive[k]['sha256']==v for k,v in pinned.items() if k in archive),
            'changed reference source or library')
    model=sc.VERSIONS/'hu100-v1.1.0'/sc.MODEL
    rows=[]
    with subprocess.Popen([sc.ROOT/'build/defense_offline',model],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as child:
        for q,info,p0,(fold,call) in selected:
            require(set(q)=={'hand','button','board','actions'}, 'unexpected information')
            child.stdin.write(json.dumps(q)+'\n')
            child.stdin.flush()
            r=json.loads(child.stdout.readline())
            require(abs(r['before']-p0)<1e-8 and 0<=r['after']<=1
                    and (r['status']=='ok' or r['after']==r['before']),'invalid response')
            rows.append(dict(**info,**r,delta_chips=(r['after']-r['before'])*(call-fold)))
            if len(rows)%50==0:
                print(len(rows), 'of', len(selected), file=sys.stderr, flush=True)
        child.stdin.close()
        require(child.wait(timeout=10)==0,'incomplete solver run')
    require(before==sc.digest(folder/'checksums.json') and sc.verify(folder)['plan']==plan
            and pinned==sc.hashed(sc.ROOT,FILES),'input drift')
    return dict(run=plan['id'],checksums_sha256=before,deals=plan['deals'],jams=len(rows),
                inputs=pinned,unit='bb/100',scope='Offline completed solves on previously observed hands. '
                'No new hands, latency or promotion claims. Both seats per deal. Terminal action integrated.',
                **summarize(rows,plan['deals'],plan['opponents']), rows=rows)


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory',type=Path)
    print(json.dumps(run(cli.parse_args().directory),indent=2,allow_nan=False))
