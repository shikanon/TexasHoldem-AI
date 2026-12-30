"""Both revision tests are new. No simulated or PHH score from either
test is available during fitting. CC BY 4.0 HandHQ sources as in extra.py.
"""
import argparse
from collections import defaultdict, Counter
import json
import subprocess
from pathlib import Path
from data import check, digest, save, folder, root, v
from extra import CATALOG, FIELDS, NUMBER, members, project, stream

def simulated(out):
    c=json.loads((folder/'revision.json').read_bytes())['holdout']
    files=[v/(k+'.wpk') for k in c['players']]
    paths=[root/'build/wpk2_recall_data',folder/'revision.json',*files]
    inputs={str(k.relative_to(root)):digest(k) for k in paths}
    check(not out.exists())
    subprocess.run([paths[0],out,*[str(c[k]) for k in ('seed','chunks','episodes','hands')],
                    '1',*files],cwd=root,check=True)
    n=2*(c['hands']-10)*c['episodes']
    hashes={}
    for i in range(c['chunks']):
        p=out/f'part-{i}.bin'
        check(p.stat().st_size==n*256)
        hashes[p.name]=digest(p)
    save(out/'shards.json',dict(settings=c,inputs=inputs,parts=hashes,
        rows=c['chunks']*n,hands=c['chunks']*c['hands']*c['episodes']))

def samples(cache,fetch):
    # Re-decode the complete prefix. Check each new full-ring deal against
    # *every* source hand number previously read, including filtered-out rows.
    catalog=json.loads(CATALOG.read_bytes())
    suffix=[json.loads((folder/f).read_bytes()) for f in ['segments.json','next.json']]
    old=set()
    fresh=set()
    count=Counter()
    tables=defaultdict(list)
    for key in ['ps2','ps4','ftp']:
        entry=catalog['sources'][key]
        for part in suffix:
            entry['members'].extend(part[key]['members'])
            entry['sha256'].append(part[key]['digest'])
        boundary=len(entry['members'])-len(suffix[-1][key]['members'])
        for index,blob in enumerate(members(catalog,cache,key,fetch)):
            if index<boundary:
                old.update((key[:2],int(number)) for number in NUMBER.findall(blob))
                continue
            count['files']+=1
            for raw in blob.split(b'\n['):
                if not raw.strip():
                    continue
                count['raw']+=1
                try:
                    day,line=project(raw,key)
                except (ValueError,KeyError):
                    count['filtered']+=1
                    continue
                marker=dict(FIELDS.findall(raw))
                check(len(marker)==5,'missing temporal marker')
                label,history=line.split(' ',1)
                sb_id=tuple(int(x)-1 for x in marker[b'seats'][1:-1].split(b', '))
                ids=marker[b'players'][2:-2].split(b"', '")
                check(len(ids)==9==len(set(ids)) and all(0<len(x)<256 for x in ids) and
                      sb_id==tuple((sb_id[0]+i)%9 for i in range(9)),'unexpected seat record')
                names=tuple(ids[sb_id.index(i)] for i in range(9))
                hh,mm,ss=map(int,marker[b'time'].split(b':'))
                check(0<=hh<24 and 0<=mm<60 and 0<=ss<60)
                num=int(marker[b'hand'])
                check((key[:2],num) not in fresh,'duplicate deal')
                fresh.add((key[:2],num))
                tables[(label.split('_')[0],day,marker[b'table'])].append(
                    (3600*hh+60*mm+ss,num,sb_id[0],names,history))
    check(not fresh.intersection(old) and len(old)>1900000,'unexpected overlap')
    return tables,dict(count,overlap=0,public=len(fresh),previous=len(old))

def additional(cache,out,fetch):
    tables,stats=samples(cache,fetch)
    days,text=stream(tables)
    p=subprocess.run([root/'build/wpk2_recall_public',folder/'calibrated.wpm'],input=text.encode(),
                     stdout=subprocess.PIPE,cwd=root,check=True)
    rows=[json.loads(x) for x in p.stdout.splitlines()]
    check(len(rows)==len(days)>0 and sum(x['ok']+x['rejected'] for x in rows)==stats['public'])
    for i,(r,(source,day)) in enumerate(zip(rows,days)):
        check(r['group']==i)
        r.update(source=source,day=day)
    save(out,dict(counts=stats,rows=rows))
    print('Verified',stats['files'],'source files and',stats['public'],'new replays')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('cache',type=Path)
    p.add_argument('--fetch',action='store_true')
    a=p.parse_args()
    a.work.mkdir(exist_ok=True)
    simulated((a.work/'simulated').resolve())
    additional(a.cache,a.work/'public.json',a.fetch)
