#!/usr/bin/env python3
"""Paired offline stress test of HU100 plans against extra sizes.

Use an unused directory, or --resume with the same directory, code, assets,
and candidate. Each checkpoint covers two complete roots, never part of one.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import secrets
import statistics
import subprocess

from evaluate import describe, load, require
from mix_study import compare
import scorecard as sc

COUNT, CHUNK = 48, 2
SUITE = 'hu100-expanded-audit-v1'
CANDIDATE = 'hu100-v1.4.0'
AUDIT = 'build/expanded_audit'
FILES = ['tools/'+x for x in ('expanded_audit.cpp','mix_audit.cpp','river_audit.cpp','river_sample.cpp',
         'expanded_study.py','mix_study.py','evaluate.py','scorecard.py','mine.cpp')]
FILES += ['include/hu/'+x+'.hpp' for x in ('solver','game','range','jam_mix','policy','river_strategy','river','opening_guard')]
FILES += ['src/'+x+'.cpp' for x in ('solver','decision','game','common','river')]
FILES += ['build/river_sample','build/mine',AUDIT,sc.ENGINE,sc.ORT]


def design(candidate):
    names = dict(model='hu100-v1',old='hu100-v1.3.1',new=candidate)
    mode=sc.version(candidate)['mode']
    if mode=='robust':
        names['old']='hu100-v1.4.0'
    snapshots = {k:sc.version(name) for k,name in names.items()}
    assets = sc.hashed(sc.ROOT,FILES)
    require(all(v['files'][sc.MODEL]==sc.BASE for v in snapshots.values()) and
            snapshots['new']['files'][sc.ENGINE]==assets[sc.ENGINE] and
            [snapshots[k]['mode'] for k in names]in (['base','defense','plan'],['base','plan','robust']),'wrong snapshot')
    return dict(schema='hu100-expanded-study-v1',versions=names,assets=assets,mode=mode,
                engines={k:v['files'][sc.ENGINE] for k,v in snapshots.items()},
                rules=sc.RULES,model_sha256=sc.BASE,deals=1024,sample=COUNT,chunk=CHUNK,
                selection='First 48 live rivers from seat zero orientation of base vs River. One per deal.',
                endpoint='Restricted BR sum / (2 x river pot). Paired candidate minus old, static and model.',
                attack='Add 125% opening and 30% raise, legal minimum and maximum clamps, two nonjam sizes.',
                static='Same initial plan, then projected River for the entire subtree after an extra size.',
                inference='Bonferroni simultaneous 95% t intervals for the three paired percentage-point means. '
                          'Secondary intervals are pointwise. Equal public roots. No full-game claim.')


def seal(folder,name,value):
    """Atomic local commit. Existing completed checkpoints are immutable."""
    path=folder/name
    if path.exists():
        require(sc.read(path)==value,'changed checkpoint: '+name)
    else:
        scratch=folder/(name+'.part')
        with scratch.open('w') as out:
            json.dump(value,out,allow_nan=False,indent=2)
            out.write('\n')
        os.replace(scratch,path)


def cohort(folder,plan):
    root=sc.VERSIONS/plan['versions']['model']
    log=folder/'river.jsonl'
    if not log.exists():
        # Do not let an interrupted write become an input on resume.
        require(not (folder/'selection.json').exists(),'lost original deck log')
        part=folder/'river.part'
        if part.exists():
            part.unlink()
        sc.command([root/sc.ENGINE,'arena','--mode','base','--model',root/sc.MODEL,'--opponent','river',
                    '--threads','2','--seed',plan['seed'],'--deals',plan['deals'],'--output',part],
                   stdout=subprocess.DEVNULL)
        os.replace(part,log)
    sc.command([sc.ROOT/'build/mine',log],stdout=subprocess.DEVNULL)
    config,opponent,_,info=load(log)
    require(config['seed']==plan['seed'] and config['mode']=='base' and opponent=='river' and
            config['model_sha256']==info['opponent_sha256']==sc.BASE and not info['runtime']['new']['emergencies'],
            'unexpected base run')
    sample=json.loads(subprocess.check_output([sc.ROOT/'build/river_sample',log,'--public-only']))
    selection=sample['selected'][:COUNT]
    require(len(selection)==COUNT and all(q['native_reach'] and q['button']==0 and
            set(q)=={'id','board','actions','button','native_reach'} for q in selection),'wrong panel')
    seal(folder,'selection.json',dict(log_sha256=sc.digest(log),eligible=sample['eligible'],selected=selection))
    return selection,sample['eligible']


def validate(row,fixture):
    require(row['id']==fixture['id'] and row['public']=={k:fixture[k] for k in ('board','button','actions')},
            'different public history')
    c=row['counts']
    require(c['scheduled']+c['unreachable']==row['public_decisions'] and
            c['scheduled']==sum(c['statuses'].values())==c['adopted']+c['fallback'] and
            c['adopted']==c['statuses'].get('ok',0) and c['fallback']==len(row['exceptions']) and
            0<=c['extension_solves']<=c['extended']<=c['adopted'] and
            0<=row['root_tv']<=1+1e-8,'bad plan counters')
    if 'opening' in row:
        j=row['opening']
        require(0<=j['frequency']<=1 and 0<=j['mix']<=1 and
                0<=j['bound_pct']<=.01 and j['bound_pct']<=j['stress_pct']<=.10 and
                all(0<=j[v+'_bb_per_root']<=200*j['frequency']+1e-7 for v in ('new','old')),
                'invalid opening response')
    for k in ('old','static','model','new'):
        b=row[k]['br_bb']
        f=row[k]['self_play_bb']
        require(len(b)==len(f)==2 and abs(sum(f))<1e-7 and
                all(-100<=v+1e-7 and v<=100+1e-7 and v+1e-7>=w for v,w in zip(b,f)) and
                abs(sum(b)*50/row['pot_bb']-row[k]['exploitability_pct'])<1e-7,'bad BR')


def summary(rows):
    require(len(rows)==COUNT and len({r['id'] for r in rows})==COUNT,'missing or duplicate public roots')
    labels=('old','static','model')
    result=dict(n=len(rows),means_pct={k:statistics.fmean(r[k]['exploitability_pct'] for r in rows)
                                      for k in (*labels,'new')})
    for k in labels:
        contrast=compare(rows,k)
        delta=[r['new']['exploitability_pct']-r[k]['exploitability_pct'] for r in rows]
        contrast['delta_pp']['simultaneous95']=describe(delta,comparisons=len(labels))['simultaneous95']
        result['vs_'+k]=contrast
    statuses=Counter()
    totals=Counter()
    for row in rows:
        statuses.update(row['counts']['statuses'])
        totals.update({k:v for k,v in row['counts'].items() if k!='statuses'})
    return dict(result,counts=dict(totals,statuses=statuses),changed_roots=sum(r['root_tv']>1e-8 for r in rows),
                mean_root_tv=statistics.fmean(r['root_tv'] for r in rows),
                roots_with_extension=sum(r['counts']['extended']>0 for r in rows),
                roots_with_fallback=sum(r['counts']['fallback']>0 for r in rows))


def run(folder,candidate,resume,jobs=1):
    require(1<=jobs<=4,"offline jobs must be 1..4")
    locked=design(candidate)
    if resume:
        plan=sc.read(folder/'plan.json')
        require(plan==dict(locked,id=folder.name,seed=plan['seed'],created=plan['created']),'plan drift on resume')
        if (folder/'checksums.json').exists():
            return sc.verify(folder)['summary']
    else:
        folder.mkdir(parents=True,exist_ok=False)
        plan=dict(locked,id=folder.name,seed=str(secrets.randbits(62)),created=sc.now())
        sc.save(folder/'plan.json',plan)
    selected,eligible=cohort(folder,plan)
    model=sc.VERSIONS/plan['versions']['new']/sc.MODEL
    mode=plan.get('mode','plan')
    def chunk(start):
        name=f'audit-{start:02d}'
        fixtures=selected[start:start+CHUNK]
        seal(folder,name+'.inputs.json',fixtures)
        inputs=folder/(name+'.inputs.json')
        output=folder/(name+'.json')
        if not output.exists():
            require(not (folder/(name+'.sha256')).exists(),'missing sealed results')
            require(sc.digest(sc.ROOT/AUDIT)==plan['assets'][AUDIT],'audit binary changed')
            tested=json.loads(subprocess.check_output([sc.ROOT/AUDIT,'--model',model,'--mode',mode,'--ranges',inputs]))
            seal(folder,output.name,tested)
        seal(folder,name+'.sha256',dict(plan=sc.digest(folder/'plan.json'),inputs=sc.digest(inputs),
                                          output=sc.digest(output)))
        result=sc.read(output)
        require(result['suite']==SUITE and result['self_test'] and len(result['cases'])==len(fixtures),
                'bad checkpoint')
        require(result.get('mode','plan')==mode,'audit mode mismatch')
        if mode=='robust':
            require(result['old']==plan['versions']['old'] and
                    all('opening' in row for row in result['cases']),'wrong robust comparison')
        for r,q in zip(result['cases'],fixtures):
            validate(r,q)
        return result['cases']
    rows=[]
    with ThreadPoolExecutor(jobs) as pool:
        starts=range(0,COUNT,CHUNK)
        for batch in (map(chunk,starts) if jobs==1 else pool.map(chunk,starts)):
            rows.extend(batch)
            print(f'Completed {len(rows)}/{COUNT}',flush=True)
    require(locked==design(candidate) and sc.read(folder/'plan.json')==plan and
            sc.digest(folder/'river.jsonl')==sc.read(folder/'selection.json')['log_sha256'],'changed inputs')
    report=dict(plan=plan,eligible=eligible,summary=summary(rows),cases=rows)
    seal(folder,'report.json',report)
    md=folder/'report.md'
    body=('# HU100 expanded river audit\n\n'
          f'{candidate}, {COUNT} paired public roots. See report.json for results and limitations.\n')
    if not md.exists():
        md.write_text(body)
    require(md.read_text()==body,'report drift')
    seal(folder,'checksums.json',sc.hashed(folder,sorted(p.relative_to(folder)
         for p in folder.iterdir() if p.is_file())))
    return sc.verify(folder)['summary']


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('--candidate',default=CANDIDATE)
    parser.add_argument('--jobs',type=int,default=1)
    parser.add_argument('--resume',action='store_true')
    args=parser.parse_args()
    print(json.dumps(run(args.folder.resolve(),args.candidate,args.resume,args.jobs)))
