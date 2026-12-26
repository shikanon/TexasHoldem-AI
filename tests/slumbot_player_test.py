"""Offline adapter checks. Run .local/graph/bin/python tests/slumbot_player_test.py."""
from hashlib import sha256
import itertools
import json
from pathlib import Path
import random
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from benchmark import cases
from verify_onnx import BOARD, reference, ort

FROZEN=ROOT/'.local/bench/versions/hu100-v1'
MODEL=FROZEN/'candidate/river-compact.onnx'
ADAPTER=ROOT/'build/slumbot_player'
SEED='212612261705'
MODEL_ARGS=['--model',str(MODEL),'--seed',SEED]


def require(ok, msg):
    if not ok:
        raise AssertionError(msg)


def run(engine, queries):
    payload=''.join(json.dumps(x)+'\n' for x in queries)
    p=subprocess.run(engine,text=True,input=payload,capture_output=True,check=True,timeout=90)
    results=[json.loads(x) for x in p.stdout.splitlines()]
    require(len(queries)==len(results),'reply count')
    return results


def check_frozen():
    meta=json.loads((FROZEN/'version.json').read_text())
    require(meta==json.loads((ROOT/'reports/hu100-v1-manifest.json').read_text()),'manifest changed')
    for path,digest in meta['files'].items():
        require(sha256((FROZEN/path).read_bytes()).hexdigest()==digest,'snapshot changed: '+path)
    for path in ('game','river','common'):
        filename='build/'+path+'.o'
        require(sha256((ROOT/filename).read_bytes()).hexdigest()==meta['opponent_sources'][filename],filename)
    require(sha256((ROOT/'.local/onnx/lib/libonnxruntime.1.dylib').read_bytes()).hexdigest()==
            meta['files']['.local/onnx/lib/libonnxruntime.1.dylib'],'ORT library mismatch')
    queries=[q for _,_,q in cases(32781)]
    expected=run([FROZEN/'build/hu','batch','--mode','base',*MODEL_ARGS],queries)
    actual=run([ADAPTER,*MODEL_ARGS,'--stack','10000'],queries)
    for i,(a,b) in enumerate(zip(actual,expected)):
        for k in ('action','source','policy'):
            require(a[k]==b[k],f'100BB row {i}: {k}')
        for k in ('pot','event','stack','actor','bet','call','street'):
            require(a[k]==b['state'][k],f'100BB row {i}: {k}')
    return len(queries)


# Direct 200 BB observations, including a 200 BB jam and an 83%-pot off-menu bet.
# Scalars and tokens follow River's training contract. See verify_onnx.py.
def check_reference():
    pre=['r250','c','r415']
    turn=pre+['c']
    river=turn+['r500','c','r2700']
    fixtures=[
        ([],([0,.9975,.995,1/3,2/3,.00375,50/19950,0,.005,0,0,0,0,0,0,.005,.995],
             '',0,150,100,100,19900)),
        (['c'],([1,.995,.995,.5,.5,.005,0,0,.005,0,0,1/15,.75,0,.0025,.005,.995],
                '1311',0,200,100,100,19900)),
        (pre,([0,.9875,.96675,0,415/915,.022875,415/19750,.2,.02075,.25,.5,1/15,1,1,.02075,.005,.96675],
              '144123112432',3,915,415,415,19335)),
        (turn,([1,.96675,.96675,0,0,.03325,0,.4,0,0,0,0,0,0,0,.005,.96675],
               '1441231124321312',4,1330,0,100,19335)),
        (river,([0,.94175,.80675,0,2700/5030,.12575,2700/18835,.6,.135,.25,.5,1/15,1,1,.135,.005,.80675],
                '1441231124321312242313132444',5,5030,2700,2700,16135)),
        (['r20000'],([1,.995,0,100/20100,20000/20100,.5025,1,0,.995,.25,.5,1/15,1,1,.9975,.005,0],
                     '1471',0,20100,20000,19900,0))
    ]
    def cards(ids):
        return ''.join('23456789TJQKA'[i%13]+'cdhs'[i//13] for i in ids)
    cfg=ort.SessionOptions()
    cfg.intra_op_num_threads=2
    cfg.inter_op_num_threads=1
    sess=ort.InferenceSession(str(MODEL),cfg,providers=['CPUExecutionProvider'])
    rng=random.Random(32781)
    queries=[]
    targets=[]
    for acts,fx in fixtures:
        board=BOARD[:fx[2]]
        holes=rng.sample(list(itertools.combinations(sorted(set(range(52))-set(board)),2)),48)
        expected=reference(sess,fx,holes)
        for i,hole in enumerate(holes):
            queries.append(dict(hand=cards(hole),board=cards(board),actions=acts,button=i%2))
            targets.append({('fxc'[k] if k<3 else f'r{k}'):float(v[i]) for k,v in expected.items()})
    actual=run([ADAPTER,*MODEL_ARGS],queries)
    errors=[]
    for row,target in zip(actual,targets):
        dist=dict(row['policy'])
        require(row['initial']==20000 and dist.keys()==target.keys() and dist[row['action']]>0,'bad 200BB action')
        errors.extend(abs(prob-target[k]) for k,prob in dist.items())
    require(max(errors)<=1e-4,f'200BB max error {max(errors)}')
    return dict(fixtures=len(fixtures),hands=len(queries),probabilities=len(errors),max_abs_error=max(errors))


def check_reject():
    q=dict(hand='AcAd',actions=[])
    invalid=[dict(q,board='7s8s9s'),dict(q,actions=['r20001']),dict(q,actions=['f']),
             dict(q,hand='AcAc'),dict(q,actions=['r250','c'],board='AcJs7d'),dict(q,hidden='JcJs'),
             dict(q,actions=['r300','c']),dict(q,button=2)]
    require(all('error' in item for item in run([ADAPTER,*MODEL_ARGS],invalid)),'invalid view accepted')
    return len(invalid)


if __name__=='__main__':
    print(json.dumps(dict(frozen_hu100_decisions=check_frozen(),reference_hu200=check_reference(),
            invalid_rejected=check_reject(),adapter_sha256=sha256(ADAPTER.read_bytes()).hexdigest(),
            model_sha256=sha256(MODEL.read_bytes()).hexdigest()),indent=2))
