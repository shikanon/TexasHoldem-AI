"""Describe hands by CFR lookup history, keeping every hand in the denominator.

These are post-play categories. Contributions add to the measured match result.
They cannot predict the effect of disabling translation or replacing fallback.
"""
from argparse import ArgumentParser
from collections import Counter
import json
from pathlib import Path

from cfr_download import digest
from evaluate import CFR_DIGEST, CFR_RELEASE, quantile, records, require


def breakdown(folder):
    path = folder / "cfr.jsonl"
    match = json.loads((folder / "report.json").read_text())
    replay = json.loads((folder / "rust-replay.json").read_text())
    require(match["log_sha256"] == replay["log_sha256"] == digest(path)
            and match["payoffs_replayed"] and replay["verified"] and not replay["fixture_only"],
            "need the same completed, replayed match")
    groups = {k: Counter() for k in ("no_action", "exact_only", "translated_no_uniform", "any_uniform")}
    elapsed = []
    sources = Counter()
    with path.open() as data:
        stream = records(data)
        header = next(stream)
        require(header["opponent"] == "cfr" and header["opponent_release"] == CFR_RELEASE
                and header["opponent_sha256"] == CFR_DIGEST and not header["old"]
                and header["rules"] == "HU100-50-100-0-0-v1", "unexpected arena settings")
        for _ in range(header["deals"]):
            for hand in next(stream)["new"]:
                modes = {event["mode"] for event in hand["cfr_trace"]}
                require(modes <= {"exact", "translated", "uniform"}, "unknown lookup")
                if "uniform" in modes:
                    key = "any_uniform"
                elif "translated" in modes:
                    key = "translated_no_uniform"
                else:
                    key = "exact_only" if modes else "no_action"
                net = hand["net"]
                groups[key].update(hands=1, net_chips=net, abs_chips=abs(net))
                for _, source, _, ms, _ in hand["decisions"]:
                    sources[source] += 1
                    elapsed.append(ms)
        footer = next(stream)
        require(next(stream, None) is None, "trailing rows")
    n = match["hands"]
    require(sum(g["hands"] for g in groups.values()) == n == replay["hands"]
            and sum(g["net_chips"] for g in groups.values()) == match["totals"]["net_chips"]
            == replay["net_chips"], "result mismatch")
    require(len(elapsed) == footer["new_stats"]["decisions"] == replay["hero_actions"],
            "unexpected decision count")
    elapsed.sort()
    for g in groups.values():
        g["net_bb"] = g["net_chips"] / 100
        g["contribution_bb100"] = g["net_chips"] / n
        g["mean_abs_net_bb"] = g["abs_chips"] / (100*g["hands"]) if g["hands"] else None
    return dict(log_sha256=match["log_sha256"], hands=n, groups=groups,
                decision_sources=sources, latency_ms={f"p{q}": quantile(elapsed, q/100)
                for q in (50, 95, 99, 100)}, denominator="all hands",
                scope="post-play description only, no causal or counterfactual interpretation")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(json.dumps(breakdown(parser.parse_args().folder), indent=2, allow_nan=False))
