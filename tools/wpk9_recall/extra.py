"""New PHH files from the same cached HandHQ archive. CC BY 4.0, Juho Kim,
https://doi.org/10.5281/zenodo.24632964. Additional extraction, public replays
and summary statistics only. No input hand or identifier is persisted here.
"""
import argparse
from collections import defaultdict, Counter
import json
from pathlib import Path
import re
import subprocess
import sys
from data import check, save, root, folder
sys.path.insert(0, str(root/'tools/wpk9_phh'))
from extract import CATALOG, members, project

FIELDS = re.compile(rb'^(time|table|seats|players|hand) = (.*)$', re.M)
NUMBER = re.compile(rb'^hand = ([0-9]+)$',re.M)

def load(cache, fetch=False):
    base=json.loads(CATALOG.read_bytes())
    extra=json.loads((folder/'segments.json').read_bytes())
    batches=defaultdict(list)
    originals=set()
    added=set()
    inputs=Counter()
    for key in ('ps2','ps4','ftp'):
        item=base['sources'][key]
        check(len(item['members'])==400 and len(item['sha256'])==3)
        item['members'].extend(extra[key]['members'])
        item['sha256'].append(extra[key]['digest'])
        platform=key[:2]
        for index,blob in enumerate(members(base,cache,key,fetch)):
            if index<400:
                originals.update((platform,int(n)) for n in NUMBER.findall(blob))
                continue
            inputs['files']+=1
            for item_raw in blob.split(b'\n['):
                if not item_raw.strip():
                    continue
                inputs['raw']+=1
                try:
                    day,public=project(item_raw,key)
                except (ValueError,KeyError):
                    inputs['filtered']+=1
                    continue
                attrs=dict(FIELDS.findall(item_raw))
                check(len(attrs)==5,'missing continuity markers')
                bucket,line=public.split(' ',1)
                group=bucket.split('_')[0]
                seats=tuple(int(x)-1 for x in attrs[b'seats'][1:-1].split(b', '))
                aliases=attrs[b'players'][2:-2].split(b"', '")
                h,m,s=map(int,attrs[b'time'].split(b':'))
                check(0<=h<24 and 0<=m<60 and 0<=s<60 and seats==tuple((seats[0]+i)%9 for i in range(9))
                      and len(aliases)==len(set(aliases))==9 and all(0<len(k)<256 for k in aliases),
                      'unusable seating order')
                occupant=tuple(aliases[seats.index(i)] for i in range(9))
                number=int(attrs[b'hand'])
                check((platform,number) not in added,'duplicate held-out deal')
                added.add((platform,number))
                batches[(group,day,attrs[b'table'])].append((3600*h+60*m+s,number,seats[0],occupant,line))
    check(len(originals)>1000000 and not originals.intersection(added),'overlapping PHH source hands')
    inputs['overlap']=0
    inputs['public']=len(added)
    inputs['original_keys']=len(originals)
    return batches,dict(inputs)

def stream(batches):
    groups=sorted({(group,day) for group,day,_ in batches})
    mapping={k:i for i,k in enumerate(groups)}
    text=[]
    for (group,day,_),rows in sorted(batches.items()):
        ix=mapping[(group,day)]
        prior=None
        for t,serial,sb,users,content in sorted(rows):
            mask=0
            if (prior and 0<t-prior[0]<=180 and serial>prior[1] and (sb-prior[2])%9==1):
                mask=sum(1<<i for i in range(9) if prior[3][i]==users[i])
            text.append(f'{ix} {mask} {sb} {content}')
            prior=t,serial,sb,users
    return groups,''.join(text)

def run(cache,out,fetch):
    tables,counts=load(cache,fetch)
    groups,public=stream(tables)
    result=subprocess.run([root/'build/wpk2_recall_public',folder/'mixture.wpm'],input=public.encode(),
                          cwd=root,check=True,stdout=subprocess.PIPE)
    rows=[json.loads(row) for row in result.stdout.splitlines()]
    check(len(rows)==len(groups)>0)
    check(counts['public']==sum(r['ok']+r['rejected'] for r in rows))
    for i,(r,(source,day)) in enumerate(zip(rows,groups)):
        check(r['group']==i)
        r.update(source=source,day=day)
    save(out,dict(format='wpk2-recall-phh-1',counts=counts,rows=rows))
    print('PASS',len(rows),'source days',counts['public'],'public replays submitted')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('cache',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--fetch',action='store_true')
    a=p.parse_args()
    run(a.cache,a.output,a.fetch)
