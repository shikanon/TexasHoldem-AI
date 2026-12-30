"""Use whole sessions, including three random seat probes per simulated hand."""
import argparse
import itertools
import json
import math
from pathlib import Path
import subprocess
from data import ROOT, V, digest, validate, need, write, progress

EXE=ROOT/'build/wpk2_table_score'


def grid(s):
    return [list(k) for k in itertools.product(s['risks'],s['spread_penalties'],s['temperatures'],s['prior_weights'])]


def stats(values):
    total=math.fsum(values)
    n=len(values)
    avg=total/n
    var=math.fsum((v-avg)**2 for v in values)/(n-1)
    se=math.sqrt(var/n)
    return dict(n=n,avg=avg,se=se,lower=avg-se*1.96,upper=avg+se*1.96)


def rank(rows,cfg,params,k,offset=None):
    cost=cfg['decision_cost']
    sums=[0.,0.,0.]
    gains,down,score=[],[],[]
    groups=[[] for _ in range(4)]
    count=0
    for mode,n,visible,v in rows:
        need(0<=mode<8 and 0<=visible<=n and n>0,'wrong session')
        r=v[k]
        if offset is not None:r=[x-y for x,y in zip(r,v[offset])]
        g,d,*other=r
        gains.append(g)
        down.append(d)
        z=g-cost*d
        score.append(z)
        groups[mode//2].append(z)
        sums=[x+y for x,y in zip(sums,other)]
        count+=n
    group_means=[math.fsum(a)/len(a) for a in groups if a]
    risk=stats(score)
    criterion=.8*risk['avg']+.2*min(group_means)-1.96*risk['se']
    return dict(pricing=params,selection=criterion,gain=stats(gains),down=stats(down),
                risk=risk,by_pool=group_means,tv=sums[0]/count,raise_change=sums[1]/count,
                entered_change=sums[2]/count,eligible=count)


def compare(rows,cfg,pricing):
    return dict(observed=rank(rows,cfg,pricing,0),blind=rank(rows,cfg,pricing,1),
                marginal=rank(rows,cfg,pricing,0,1))


def check_report(data,fit,out,file):
    cfg=data['spec']
    need(fit['sha256']==digest(file)==out['sha256'] and len(fit['models'])==len(cfg['seeds'])
         and len(fit['models'])==3 and 0<=out['max_error']<.00025,'different fit')
    for i,m in enumerate(fit['models']):
        interest=[j for j in range(cfg['train']) if j%8!=2*i]
        best=min(m['scores'],key=lambda r:r['validation'])['epoch']
        need(m['selected']==best and len(m['scores'])==cfg['epochs'] and m['seed']==cfg['seeds'][i]
             and m['train']==interest and m['batch_rows']==sum(
             data['parts'][j]['rows']//cfg['batch']*cfg['batch'] for j in interest),'invalid fit')
    a,b=cfg['train'],cfg['train']+cfg['validation']
    order=out['validation']
    need([r['pricing'] for r in order]==grid(cfg) and all(r['eligible']==sum(
         v['rows'] for v in data['parts'][a:b]) for r in order),'different development sample')
    need(all(abs(.8*r['risk']['avg']+.2*min(r['by_pool'])-1.96*r['risk']['se']-r['selection'])<1e-8
             for r in order),'invalid selection')
    pick=max(order,key=lambda r:r['selection'])['pricing']
    test=out['sessions']
    need(pick==out['pricing'] and len(test)==(cfg['parts']-b)*cfg['episodes'] and
         sum(r[1] for r in test)==sum(p['rows'] for p in data['parts'][b:]) and
         out['test']==compare(test,cfg,pick),'invalid test results')
    print('PASS',len(test),'held-out sessions',pick,'max difference',out['max_error'])
    for name,r in out['test'].items():
        print(name,*(round(r['gain'][k],4) for k in ('avg','lower','upper')))


def verify():
    source=V/'table'
    files=[source/f'{n}.json' for n in ('data','fit','paired')]
    data,fit,paired=(json.loads(p.read_text()) for p in files)
    validate(data)
    need(fit['data']==digest(files[0]) and fit['code']==digest(Path(__file__).with_name('fit.py')),
         'unmatched fit')
    check_report(data,fit,paired,source/'table.wpt')


def evaluate(folder,out):
    data=json.loads((folder/'data.json').read_text())
    fit=json.loads((out/'fit.json').read_text())
    cfg=data['spec']
    if cfg['parts']!=6:validate(data)
    table=out/'table.wpt'
    need(fit['data']==digest(folder/'data.json') and digest(table)==fit['sha256'] and
         digest(out/'mlx.bin')==fit['reference'],'unmatched archive')
    maxdiff=0
    def collect(a,b,settings,check_blank):
        nonlocal maxdiff
        games=[]
        for i in range(a,b):
            path=folder/f'{i}.bin'
            need(digest(path)==data['parts'][i]['sha256'],'changed sample')
            q=dict(weights=str(table),reference=str(out/'mlx.bin'),data=str(path),
                   ref_rows=fit['parity_rows'] if i==cfg['parts']-1 else 0,
                   ablation=check_blank,sessions=cfg['episodes'],policies=settings)
            result=json.loads(subprocess.check_output([EXE],input=json.dumps(q).encode()))
            maxdiff=max(maxdiff,result['error'])
            games.extend(result['games'])
            progress('test' if check_blank else 'validation',f'{i-a+1}/{b-a}')
        return games
    v=cfg['train']+cfg['validation']
    policies=grid(cfg)
    vals=collect(cfg['train'],v,policies,False)
    ranking=[rank(vals,cfg,p,i) for i,p in enumerate(policies)]
    chosen=max(ranking,key=lambda r:r['selection'])['pricing']
    if (out/'pricing.json').exists():
        need(json.loads((out/'pricing.json').read_text())==chosen,'development choice changed')
    else:write(out/'pricing.json',chosen)
    tests=collect(v,cfg['parts'],[chosen],True)
    report={'format':'wpk2-table-1','sha256':fit['sha256'],'validation':ranking,'pricing':chosen,
            'max_error':maxdiff,'sessions':tests,'test':compare(tests,cfg,chosen)}
    check_report(data,fit,report,table)
    write(out/'paired.json',report)


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('data',type=Path,nargs='?')
    ap.add_argument('out',type=Path,nargs='?')
    ap.add_argument('--verify',action='store_true')
    args=ap.parse_args()
    if args.verify:verify()
    else:evaluate(args.data.resolve(),args.out.resolve())
