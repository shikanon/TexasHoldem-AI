#!/usr/bin/env python3
"""Frozen HU100 candidate against three fixed opponents on fresh duplicated deals.

Keep these results outside the confirmation ledger. All three opponents share
one fresh deal stream. Both players see both seats; stop only for a failure.
"""
import argparse
import secrets

import scorecard as sc
from evaluate import evaluate, require
from league import save

PROTOCOL = "hu100-defense-holdout-v1"
POOL = ["river", "cfr", "maniac"]
DEALS = 5000
DEFAULT_CANDIDATE = "hu100-v1.1.0"
REFERENCE = "hu100-v1"
FILES = [*sc.BENCH, "tools/defense_holdout.py"]


def checks(plan):
    require(plan["schema"] == PROTOCOL and plan["opponents"] == POOL and
            plan["deals"] == DEALS and plan["probes"] == [] and plan["jobs"] == 1,
            "protocol mismatch")
    require(plan["bench"] == sc.hashed(sc.ROOT, FILES), "evaluation dependencies changed")
    name = plan["versions"]["new"]["name"]
    card = sc.read(sc.ROOT/"versions"/sc.label(name)/"release.json")
    require(card["id"] == name and card["rules"] == sc.RULES and card["mode"] == "defense" and
            card["engine_sha256"] == plan["versions"]["new"]["files"][sc.ENGINE] and
            card["model_sha256"] == sc.BASE, "wrong release identity")
    for side, name, mode in [("new", name, "defense"), ("old", REFERENCE, "base")]:
        v = sc.version(name)
        require(v == plan["versions"][side] and v["mode"] == mode and
                v["files"][sc.MODEL] == sc.BASE and sc.hashed(sc.ROOT, sc.SOURCES) == v["opponent_sources"],
                "candidate, opponent or rules mismatch")
    require(plan["cfr_cache"] == sc.cfr_identity(), "CFR cache changed")


def prepare(folder, candidate=DEFAULT_CANDIDATE):
    plan = dict(id=folder.name, schema=PROTOCOL, profile="holdout", rules=sc.RULES,
                versions={"new": sc.version(candidate), "old": sc.version(REFERENCE)},
                opponents=POOL, family={k: sc.FAMILY[k] for k in POOL}, probes=[], probe_deals=0,
                seed=str(secrets.randbits(62)), probe_seed=None, deals=DEALS, jobs=1, planned=sc.now(),
                budget_ms=sc.BUDGET, threads=sc.THREADS, bench=sc.hashed(sc.ROOT, FILES),
                cfr_cache=sc.cfr_identity(), bootstrap=2000, alpha=.05,
                endpoint="equal-opponent mean paired bb/100 difference over whole duplicate deals",
                policy="fresh validation, fixed count, no omissions, no promotion or claims of equivalence")
    checks(plan)
    folder.mkdir(parents=True, exist_ok=False)
    save(folder/"plan.json", plan)
    print("Locked", folder/"plan.json", flush=True)


def run(folder):
    plan = sc.read(folder/"plan.json")
    require(plan["id"] == folder.name, "wrong plan directory")
    checks(plan)
    for side in ["new", "old"]:
        (folder/side).mkdir()
    for opponent in POOL:
        sc.play(folder, plan, opponent)
    checks(plan)
    require(plan == sc.read(folder/"plan.json"), "changed plan")

    def paths(side):
        return [folder/side/(opponent+".jsonl") for opponent in POOL]

    panel = evaluate(paths("new"), reference_paths=paths("old"), draws=plan["bootstrap"])
    require(len(panel["families"]) == len(POOL), "opponents no longer equally weighted")
    result = dict(plan=plan, panel=panel, probe=None, verdict="exploratory", completed=sc.now())
    save(folder/"report.json", result)
    delta = panel["equal_family_mean"]["mean"]
    with (folder/"report.md").open("x") as f:
        f.write(f"# HU100 河牌防守新牌复测\n\n候选减永久基准为 {delta:+.3f} bb/100。"
                f"共用 {DEALS} 副牌，双方换座。仅作验证，详见 report.json。\n")
    save(folder/"checksums.json", sc.hashed(folder, sorted(p.relative_to(folder)
         for p in folder.rglob("*") if p.is_file())))
    sc.verify(folder)
    print("Verified", folder/"report.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "run"])
    parser.add_argument("name")
    parser.add_argument("--candidate", help="frozen HU100 defense release, set at prepare time")
    args = parser.parse_args()
    folder = sc.STORE/"holdout"/sc.label(args.name)
    if args.action == "prepare":
        prepare(folder, args.candidate or DEFAULT_CANDIDATE)
    else:
        require(args.candidate is None, "run uses the locked version")
        run(folder)
