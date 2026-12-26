#!/usr/bin/env python3
"""Stratified local benchmark, independent public requests sent to the actual engine."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import platform
import random
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "build/hu"


def cases(seed):
    rng = random.Random(seed)
    deck = [r+s for s in "cdhs" for r in "23456789TJQKA"]
    # Preflop exact menu and adversarial off-menu bets. All prefixes are distinct.
    pre = [[], ["c"], ["r200"], ["r212"], ["r250"], ["r325"], ["r475"], ["r10000"],
           ["c", "r300"], ["r250", "r600"], ["r250", "r600", "r1450"],
           ["r9999"], ["r9800", "r10000"], ["r"+str(i) for i in range(200, 3900, 100)]]
    pre += [["r"+str(n)] for n in rng.sample(sorted(set(range(201, 9700))-{212,250,325,475}), 75-len(pre))]
    starts = [("limp", ["c", "x"], 200),
              ("srp", ["r250","c"], 500),
              ("3bet", ["r250","r600","c"], 1200),
              ("4bet", ["r250","r600","r1450","c"], 2900),
              ("odd", ["r237","c"], 474)]
    textures = ["As7d3c", "8h7h6h", "QdQh2s", "Kh9h4c", "Td9s8d"]
    for street, size in enumerate([0,3,4,5]):
        seen = set()
        for i in range(75):
            if street == 0:
                label, actions = "pre", pre[i]
                board = []
            else:
                label, opening, pot = starts[i % len(starts)]
                actions = opening.copy()
                fixed = textures[(i//5)%5] if i < 25 else ""
                while True:
                    board = [fixed[n:n+2] for n in range(0,len(fixed),2)]
                    board += rng.sample([c for c in deck if c not in board], size-len(board))
                    if (tuple(board),tuple(actions)) not in seen:
                        break
                    fixed = ""
                path = (i//5)%5
                for k in range(1,street):
                    if (path == 2 and k == 1) or (path == 3 and k == 2):
                        actions += ["r"+str(pot//2), "c"]
                        pot *= 2
                    else:
                        actions += ["x", "x"]
                if path == 1: actions += ["x"]
                if path == 2: actions += ["r"+str(pot//2)]
                if path == 3: actions += ["x","r"+str(round(.75*pot))]
                if path == 4: actions += ["r"+str(max(100,round(pot*.83)))]
                label += ["_oop","_ip","_facing","_xr","_off"][path]
            key = tuple(board),tuple(actions)
            assert key not in seen
            seen.add(key)
            hand = rng.sample([c for c in deck if c not in board], 2)
            yield street, label, {"button": i%2, "hand": "".join(hand), "board": "".join(board),
                                    "actions": actions}


def stats(rows):
    times = sorted(x["wall_ms"] for x in rows)
    def p(q):
        return round(times[math.ceil(q*len(times))-1], 3)
    return {"n":len(rows), "p50_ms":p(.5), "p95_ms":p(.95), "p99_ms":p(.99), "max_ms":p(1),
            "ge_3000":sum(t>=3000 for t in times), "gt_10000":sum(t>10000 for t in times),
            "sampled_peak_mib":max(x["footprint_mib"] for x in rows),
            "sources":dict(Counter(x["source"] for x in rows)), "status":dict(Counter(x["status"] for x in rows)),
            "scheduled":sum(x["scheduled"] for x in rows),
            "local_pass":sum(x.get("gap_pct",-1)>=0 and x.get("gap_pct",1)<=.3 for x in rows),
            "eligible":sum(x.get("eligible",False) for x in rows),
            "approximate":sum(x.get("approximate",False) for x in rows)}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--mode", choices=["base","shadow","river","hybrid","defense","plan","robust"], default="base")
    ap.add_argument("--seed", type=int, default=211720)
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--limit-ms", type=int, default=2850)
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--wide", action="store_true")
    ap.add_argument("--river-only",action="store_true")
    ap.add_argument("--model")
    args = ap.parse_args()
    cmd = [str(EXE), "batch", "--mode", args.mode, "--seed", str(args.seed), "--limit-ms", str(args.limit_ms)]
    if args.wide: cmd.append("--wide")
    if args.model: cmd.extend(["--model",args.model])
    binary_hash=hashlib.sha256(EXE.read_bytes()).hexdigest()
    rows = []
    with args.output.open("x") as f:
        start = time.perf_counter()
        with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            def request(q):
                proc.stdin.write(json.dumps(q).encode()+b"\n")
                proc.stdin.flush()
                x = json.loads(proc.stdout.readline())
                if "error" in x and "policy" not in x:
                    raise RuntimeError((q,x))
                return x
            request({"hand":"AsAh"})
            startup = 1000*(time.perf_counter()-start)
            for rep in range(args.repeat):
                for street, label, q in cases(args.seed):
                    if args.river_only and street!=3: continue
                    start = time.perf_counter()
                    d = request(q)
                    wall = 1000*(time.perf_counter()-start)
                    assert d["state"]["street"]==street
                    assert abs(sum(p for a,p in d["policy"])-1)<1e-6
                    assert any(a==d["action"] and p>0 for a,p in d["policy"])
                    r = {k:d[k] for k in ["source","status","base_ms","range_ms","solve_ms","gap_pct",
                         "scheduled","approximate","error","iterations","hits","footprint_mib"] if k in d}
                    r.update(street=street, group=label, rep=rep, request=q, wall_ms=round(wall,3),
                             eligible="candidate" in d and not d["approximate"])
                    rows.append(r)
                    f.write(json.dumps(r, separators=(",",":"))+"\n")
                    if len(rows)%25==0: f.flush()
            proc.stdin.close()
            if proc.wait()!=0: raise RuntimeError("engine failed")
    report = {"mode":args.mode,"budget":args.limit_ms,"seed":args.seed,"wide":args.wide,
              "repeat":args.repeat,"startup_including_warmup_ms":round(startup,3),
              "platform":platform.platform(),"binary_sha256":binary_hash,
              "all":stats(rows)}
    for i, name in enumerate(["preflop","flop","turn","river"]):
        part=[r for r in rows if r["street"]==i]
        if part: report[name]=stats(part)
    print(json.dumps(report,indent=2))


if __name__=="__main__":
    main()
