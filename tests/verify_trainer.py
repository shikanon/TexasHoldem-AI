#!/usr/bin/env python3
"""Optional HU100 solver check against the sibling Trainer's Rust solver.

Build the native solver there first (npm run solver:build) and let it go idle.
The test uses synthetic ranges only and honors the Trainer's local solver lock.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HU = ROOT / "build/hu"
BOARD = ["2s", "3d", "4c", "Jd", "8s"]
OOP = {"AsAh": 1, "7h5h": 1}
IP = {"KcKd": 1}


def rust(trainer, posted, percent):
    q = dict(board=BOARD, oop=list(OOP.items()), ip=list(IP.items()),
             pot=posted*2/100, stack=(10000-posted)/100, bets=[[33],[60],[percent]],
             raises=[], jam=False, mode="auto", precision=.001, iterations=2000,
             estimate=False, path=[])
    cache = trainer/".solver-cache"
    cache.mkdir(exist_ok=True)
    proc = subprocess.run([str(trainer/"native/target/release/pokerlab-solver")],
                          input=json.dumps(q)+"\n", text=True, capture_output=True,
                          env=dict(os.environ, POKERLAB_LOCK_FILE=str(cache/"solver.lock")), timeout=10)
    reply = json.loads(proc.stdout.splitlines()[-1])
    if proc.returncode or reply["type"] != "result":
        raise RuntimeError(reply)
    node = reply["node"]
    assert node["player"] == "oop" and [a["kind"] for a in node["actions"]] == ["check","allin"]
    assert node["actions"][1]["amount"] == q["stack"]
    return {h["hand"]: h["strategy"][1] for h in node["hands"]}


def cpp(posted, hand, path):
    proc = subprocess.check_output([str(HU),"solve","--hand",hand,"--board","".join(BOARD),
                                    "--actions",f"r{posted},c,x,x,x,x","--range",str(path),
                                    "--target","0.001","--iterations","2000"],text=True, timeout=10)
    root = json.loads(proc)
    policy = dict(root["policy"])
    jam = "r"+str(10000-posted)
    assert set(policy) == {"x",jam} and root["state"]["actor"] == 1
    assert root["state"]["pot"] == 2*posted and root["iterations"] <= 2000
    return policy[jam], root["gap_pct"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trainer", type=Path, default=ROOT.parent/"TexasHoldem-Trainer")
    args = parser.parse_args()
    native = args.trainer/"native/target/release/pokerlab-solver"
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)/"priors.json"
        path.write_text(json.dumps([IP,OOP]))
        for posted, percent in [(6250,30), (5000,50), (4000,75)]:
            r = rust(args.trainer,posted,percent)
            for hand in OOP:
                # With equal prior mass, the caller's indifference equation is
                # b(P+B) - B = 0. The value hand jams and the air hand mixes.
                expected = 1 if hand == "AsAh" else (10000-posted)/(10000+posted)
                est, gap = cpp(posted,hand,path)
                row = dict(hand=hand,pot_bb=posted*2/100,stack_bb=(10000-posted)/100,
                           exact_jam=expected,trainer_jam=r[hand],hu100_jam=est,hu100_gap_pct=gap)
                assert max(abs(r[hand]-expected),abs(est-expected),abs(r[hand]-est)) < .005, row
                rows.append(row)
    print(json.dumps(dict(board=BOARD,oop=OOP,ip=IP,iterations_max=2000,rows=rows,
                          hu100_sha256=hashlib.sha256(HU.read_bytes()).hexdigest(),
                          trainer_sha256=hashlib.sha256(native.read_bytes()).hexdigest()),indent=2))


if __name__ == "__main__":
    main()
