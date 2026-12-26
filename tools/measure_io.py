#!/usr/bin/env python3
"""Alternate three paths on the same single-table corpus. No search and no UI."""
from benchmark import cases, ROOT, EXE
from hashlib import sha256
from pathlib import Path
import json
import math
import statistics
import subprocess
import sys
import time

MODEL = Path(sys.argv[1]).resolve()
MEASURE = ROOT/"build/measure_core"
WARM = 12
SEED = 731
ROUNDS = 6
queries = [q for _,_,q in cases(32781)]
queries = queries[:WARM]+queries
lines = [json.dumps(q,separators=(',',':')).encode()+b'\n' for q in queries]


def trial(path):
    if path!="jsonl":
        result=subprocess.run([str(MEASURE),path,str(MODEL)],input=b"".join(lines),
                              stdout=subprocess.PIPE,check=True)
        return [json.loads(x) for x in result.stdout.splitlines()]
    data=[]
    cmd = [str(EXE),"batch","--seed",str(SEED),"--threads","2","--model",str(MODEL)]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as p:
        for q in queries:
            start=time.perf_counter_ns()
            p.stdin.write(json.dumps(q,separators=(',',':')).encode()+b'\n')
            p.stdin.flush()
            r=json.loads(p.stdout.readline())
            elapsed=(time.perf_counter_ns()-start)/1e6
            if r["source"]!="river_v3": raise ValueError("invalid reply")
            data.append([elapsed,r["action"],r["policy"]])
        p.stdin.close()
        if p.wait()!=0: raise ValueError("failure")
    return data


def stats(values):
    v=sorted(values)
    def p(q): return round(v[math.ceil(q*len(v))-1],5)
    return dict(n=len(v),p50_ms=p(.5),p95_ms=p(.95),p99_ms=p(.99),max_ms=p(1),
                mean_ms=round(statistics.fmean(values),5))


def main():
    paths=["model","controller","jsonl"]
    totals={k:[] for k in paths}
    rounds=[]
    reference=None
    worst=0.
    for i in range(ROUNDS):
        order=paths[i%3:]+paths[:i%3]
        if i>=3: order.reverse()
        run={}
        for name in order:
            samples=trial(name)
            if len(samples)!=len(queries): raise ValueError("missing data")
            if reference is None: reference=samples
            for (_,a,p),(_,b,q) in zip(samples,reference):
                if a!=b or [x[0] for x in p]!=[x[0] for x in q]: raise ValueError("policy/action mismatch")
                worst=max(worst,max(abs(x[1]-y[1]) for x,y in zip(p,q)))
            if worst>1e-6: raise ValueError("probability drift")
            values=[x[0] for x in samples[WARM:]]
            run[name]=stats(values)
            totals[name].extend(values)
        rounds.append(run)
    print(json.dumps(dict(model_sha256=sha256(MODEL.read_bytes()).hexdigest(), seed=SEED,
          corpus_seed=32781,threads=2,distinct_cases=300,warmup_per_process=WARM,
          probabilities_max_abs_diff=worst,action_mismatches=0,summary={k:stats(v) for k,v in totals.items()},
          rounds=rounds),indent=2))


if __name__=="__main__":
    main()
