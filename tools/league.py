#!/usr/bin/env python3
"""Freeze, run, replay and evaluate a repeatable local opponent matrix."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

from evaluate import FAMILY, MODES, evaluate

ROOT = Path(__file__).resolve().parents[1]
ENGINE, MINE = [ROOT/"build"/n for n in ("hu","mine")]
SEEDS = {"train":1258007, "validation":93230111}
DEFAULT = "river tag lag nit station maniac delay min overbet nearjam odd limpraise long".split()


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def save(path, value):
    with path.open("x") as f:
        json.dump(value, f, indent=2, ensure_ascii=False, allow_nan=False)
        f.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="new run directory")
    parser.add_argument("--split", choices=SEEDS, default="train")
    parser.add_argument("--deals", type=int, default=2000)
    parser.add_argument("--offset", type=int, default=0)
    parser.add_argument("--mode", choices=sorted(MODES), default="base")
    parser.add_argument("--old", choices=sorted(MODES))
    parser.add_argument("--wide", action="store_true")
    parser.add_argument("--opponents", nargs="+", choices=sorted(FAMILY), default=DEFAULT)
    parser.add_argument("--cfr-python")
    args = parser.parse_args()
    if len(set(args.opponents)) != len(args.opponents):
        parser.error("duplicate opponents")
    if args.deals<2 or args.offset<0:
        parser.error("at least two deals and nonnegative offset required")
    if any(name in ("cfr","cfr-menu") for name in args.opponents) and not args.cfr_python:
        parser.error("T2 requires --cfr-python and the verified bundle in docs/cfr-opponent.md")
    args.directory.mkdir(parents=True,exist_ok=False)
    common=[str(ENGINE),"arena","--mode",args.mode,"--seed",str(SEEDS[args.split]),
            "--deals",str(args.deals),"--offset",str(args.offset)]
    if args.old: common.extend(["--old",args.old])
    if args.wide: common.append("--wide")
    sources=[ENGINE, MINE, Path(__file__), Path(__file__).with_name("evaluate.py")]
    sources+=sorted((ROOT/".local/models").glob("river*.onnx"))
    hashes={str(p.relative_to(ROOT)):digest(p) for p in sources}
    plan={"schema":1, "split":args.split, "is_blind":False, "deals_per_opponent":args.deals,
          "arguments":common[1:],"family_by_opponent":{n:FAMILY[n] for n in args.opponents},
          "digests":hashes, "protocol":"HU100-50-100-0-0-v1"}
    save(args.directory/"plan.json",plan)
    logs=[]
    for i, name in enumerate(args.opponents):
        path=args.directory/(name+".jsonl")
        print(f"[{i+1}/{len(args.opponents)}] {name}",file=sys.stderr,flush=True)
        cmd=common+["--opponent",name,"--output",str(path)]
        if name in ("cfr","cfr-menu"): cmd.extend(["--cfr-python",args.cfr_python])
        subprocess.run(cmd,check=True,stdout=subprocess.DEVNULL)
        logs.append(path)
    if any(digest(ROOT/n)!=h for n,h in hashes.items()):
        raise SystemExit("frozen binaries or models changed; result rejected")
    if args.split=="train":
        with (args.directory/"review.jsonl").open("x") as f:
            subprocess.run([str(MINE),*logs],check=True,stdout=f)
    report=evaluate(logs)
    report["split"]=args.split
    report["log_sha256"]={p.name:digest(p) for p in logs}
    save(args.directory/"report.json", report)
    print(args.directory/"report.json", report["decision"])


if __name__=="__main__":
    main()
