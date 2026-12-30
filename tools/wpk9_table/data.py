"""Produce paired counterfactual actions against unlabelled synthetic populations."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[2]
V=ROOT/'versions/wpk9-v2'
CONFIG=V/'config/table.json'
GEN=ROOT/'build/wpk2_table_data'
SPEC=json.loads(CONFIG.read_text())


def write(path, data):
    with path.open('x',encoding='utf-8') as f:
        json.dump(data,f,ensure_ascii=False,allow_nan=False,indent=2)
        f.write('\n')


def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1048576),b''):h.update(chunk)
    return h.hexdigest()


def need(x,msg):
    if not x:raise ValueError(msg)


def progress(*v):
    print(datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z'),
          *v,flush=True)


def inputs(s):
    files=[V/s[k] for k in ['bundle','continuation']]+[V/x for x in s['field']]
    need(not any(x.stem.startswith(('red','warden','exam')) for x in files),'examiner not allowed')
    return files


def catalogue(s):
    files=inputs(s)+[CONFIG,ROOT/'tools/wpk9_table/generate.cpp',ROOT/'include/wpk9_table/context.hpp',
                    ROOT/'include/wpk9_v2/simulation.hpp',ROOT/'include/wpk9_history/style.hpp']
    return {str(x.relative_to(ROOT)):digest(x) for x in files}


def validate(summary):
    s=summary['spec']
    need(s==SPEC and catalogue(s)==summary['inputs'],'input mismatch')
    shards=summary['parts']
    need(len(shards)==s['parts'] and [k['shard'] for k in shards]==list(range(s['parts'])),'wrong parts')
    for r in shards:
        need(r['hands']==s['episodes']*s['hands'] and r['sessions']==s['episodes']
             and r['rows']<=3*r['hands'] and 0<r['raised']<r['rows']
             and 2*r['rows']<=r['continuations']<=10*r['rows'],'implausible counts')
    need(totals(shards)==summary['totals'],'cached counts changed')
    return summary


def totals(parts):
    return {k:sum(r[k] for r in parts) for k in ('hands','sessions','rows','swaps','raised','cold','continuations')}


def generate(directory, jobs, check, small):
    spec=SPEC.copy()
    if small:
        spec.update(seed=336546655,parts=6,train=3,validation=1,epochs=2,batch=512,episodes=18,
                    continuation='sparring/base.wpk',field=['snapshots/n7.wpk','sparring/base.wpk'])
    directory.mkdir(parents=True,exist_ok=True)
    source=catalogue(spec)
    meta=dict(spec=spec,inputs=source,binary=digest(GEN))
    stamp=directory/'plan.json'
    if stamp.exists():need(json.loads(stamp.read_text())==meta,'cannot change inputs')
    else:write(stamp,meta)
    def run(i):
        path=directory/f'{i}.bin'
        note=directory/f'{i}.json'
        cmd=[GEN,path,*map(str,(spec['seed'],i,spec['episodes'],spec['hands'])),*inputs(spec)]
        if note.exists():
            rec=json.loads(note.read_text())
            need(rec['sha256']==digest(path),'changed shard')
        else:
            need(not path.exists(),'unrecorded partial shard')
            rec=json.loads(subprocess.check_output(cmd))
            rec['sha256']=digest(path)
            write(note,rec)
        need(path.stat().st_size==rec['rows']*1280,'bad rows')
        return rec
    if check:
        truth=validate(json.loads((V/'table/data.json').read_text()))
        for i in (0,spec['train'],spec['parts']-1):
            need(run(i)==truth['parts'][i],'dataset replay failure')
        print('PASS train, validation, test shards')
        return
    parts=[]
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for job in as_completed(pool.submit(run,i) for i in range(spec['parts'])):
            parts.append(job.result())
            progress('data',f"{len(parts)}/{spec['parts']}")
    need(catalogue(spec)==source and meta['binary']==digest(GEN),'changed source')
    parts.sort(key=lambda r:r['shard'])
    report=dict(meta,parts=parts,totals=totals(parts))
    if not small:validate(report)
    write(directory/'data.json',report)
    print(report['totals'])


if __name__=='__main__':
    a=argparse.ArgumentParser()
    a.add_argument('out',type=Path)
    a.add_argument('--jobs',default=2,type=int,choices=range(1,9))
    g=a.add_mutually_exclusive_group()
    g.add_argument('--small',action='store_true')
    g.add_argument('--check',action='store_true')
    opts=a.parse_args()
    generate(opts.out.resolve(),opts.jobs,opts.check,opts.small)
