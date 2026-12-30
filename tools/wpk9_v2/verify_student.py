"""Check the distillation split, independent holdout and export.

The optional sample directory remains local. The small versioned evidence
alone is sufficient for checking selection, population, and score consistency.
"""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from recipe import CONFIG, DIR, ROOT, VERSION, fingerprint
from weights import read


def load(p):
    return json.loads(p.read_text())


def require(x, message):
    if not x:
        raise ValueError(message)


def close(a,b):
    return abs(a-b)<1.e-5


def assess(data, students):
    conf=VERSION/'config'/'teacher.json'
    design=load(conf)
    model=students/'student.wpk'
    v=load(students/'student.json')
    room=load(VERSION/'release.json')['rooms'][design['room']]
    teacher=VERSION/'models'/room['file']
    require(v['format']=='wpk2-student-1' and v['config_sha256']==fingerprint(conf)
            and v['teacher']==room['sha256']==fingerprint(teacher)
            and v['student']==fingerprint(model)==v['fit']['sha256'],'different student or teacher')
    t,nets=read(model)
    require(len(nets)==1 and len(t)==4 and t[0]==t[1]==t[3]==0 and close(t[2],.032),
            'unexpected distillation runtime')
    spec=load(CONFIG)
    population=design['population']
    inputs=[k for k in population if k in spec['models']]
    with TemporaryDirectory() as path:
        parents=Path(path)/'pool'
        subprocess.run([sys.executable,'-B',DIR/'recipe.py',parents,'--frozen',*inputs],
                       check=True,cwd=ROOT,stdout=subprocess.DEVNULL)
        for name in population:
            f=(parents if name in inputs else VERSION/'snapshots')/(name+'.wpk')
            require(v['population'][name]==fingerprint(f),'changed population '+name)
    gen=v['generation']
    shards=gen['shards']
    require(gen['seed']==design['seed'] and gen['room']==design['room']==0
            and len(shards)==design['parts'] and gen['deals']==len(shards)*design['per']
            and all(sum(s['street'])==s['rows'] and 0<=s['changed']<=s['adopted']<=s['rows']
                    and s['limited']>=0 for s in shards),'teacher coverage changed')
    cfg=dict(design['fit'])
    warm=VERSION/'snapshots'/(cfg.pop('warm')+'.wpk')
    fit=v['fit']
    require(fit['settings']==dict(cfg,warm_sha256=fingerprint(warm))
            and fit['dev_shard']==len(shards)-2 and fit['test_shard']==len(shards)-1
            and fit['train']==sum(z['rows'] for z in shards[:-2])
            and len(fit['epochs'])==cfg['epochs'],'incorrect train/selection/test split')
    for i,epoch in enumerate(fit['epochs']):
        scores=[epoch[k]['student']['tv'] for k in ('all','searched')]
        require(epoch['epoch']==i+1 and epoch['all']['n']==shards[-2]['rows'] and
                epoch['searched']['n']==shards[-2]['adopted'] and epoch['selection']==sum(scores)/2,
                'invalid validation score')
    require(min(fit['epochs'],key=lambda e:e['selection'])['epoch']==fit['picked'],'wrong epoch')
    test=fit['test']
    cpu=v['cpu']
    require(test['all']['n']==shards[-1]['rows']==cpu['rows']
            and test['searched']['n']==shards[-1]['adopted']==cpu['searched']
            and [e['n'] for e in test['streets']]==shards[-1]['street']
            and test['skipped']['n']+cpu['searched']==cpu['rows']
            and close(cpu['tv'],test['all']['student']['tv'])
            and close(cpu['search_tv'],test['searched']['student']['tv'])
            and close(cpu['matches']/cpu['rows'],test['all']['student']['agreement'])
            and test['skipped']['base']==dict(agreement=1,tv=0,kl=0),'CPU parity or coverage failure')
    for slices in [test['streets'],[test['searched'],test['skipped']]]:
        for k in ['student','base']:
            for metric in ['agreement','tv','kl']:
                value=sum(e['n']*e[k][metric] for e in slices)/cpu['rows']
                require(math.isfinite(value) and close(value,test['all'][k][metric]),'bad aggregation')
    if data:
        require(fingerprint(data/'part-0.bin')==v['shard0_sha256'],'wrong first shard')
        for i,s in enumerate(shards):
            require((data/f'part-{i}.bin').stat().st_size==s['rows']*560,'missing data')
        held=data/('part-%d.bin'%fit['test_shard'])
        require(fingerprint(held)==v['test_sha256'],'changed holdout')
        check=json.loads(subprocess.check_output([ROOT/'build'/'wpk2_teacher','--audit',model,held]))
        require(all(close(cpu[k],check[k]) for k in cpu),'independent holdout audit failed')
    print('PASS student',gen['deals'],'deals',fit['picked'],'selected epoch',cpu['rows'],'test examples',
          'with CPU replay' if data else 'archived CPU summary')


if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--data',type=Path,help='optional raw sample directory')
    opts=ap.parse_args()
    assess(opts.data,VERSION/'sparring')
