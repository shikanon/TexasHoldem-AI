"""Recheck the new arm's projection probabilities using unprojected hu batch.

Run after the full game replay. The verifier uses the release's own betting
menu and a separate Python implementation of the interpolation. One sample
unit is a whole duplicate deal. It does not re-draw random actions.
"""
import argparse
from bisect import bisect_left
import json
import math
from pathlib import Path
import re
import subprocess

from verify_cfr_match import ROOT, PACK, TABLE, Hand, decode, file_hash, native_menu, require
from cfr_bridge import token


def project(policy, menu):
    weights = dict.fromkeys(menu, 0.)
    raises = sorted(int(a[1:]) for a in menu if a.startswith("r"))
    moved = clipped = 0.
    for action, p in policy:
        if action in weights:
            weights[action] += p
            continue
        moved += p
        target = int(action.removeprefix("r"))
        i = bisect_left(raises, target)
        require(i > 0, "no lower bracket")
        if i == len(raises):
            weights[f"r{raises[-1]}"] += p
            clipped += p
        else:
            a, b = raises[i - 1:i + 1]
            weights[f"r{a}"] += p * (b-target) / (b-a)
            weights[f"r{b}"] += p * (target-a) / (b-a)
    return weights, moved, clipped


def verify(args):
    require(args.every > 0, "sample interval must be positive")
    path = args.log / "cfr.jsonl" if args.log.is_dir() else args.log
    checks = total = 0
    peak = 0.
    with path.open() as data:
        header = json.loads(next(data))
        require(header["mode"] == "base" and header["opponent"] == "cfr-menu"
                and header["menu_projection"] == "cfr-v2-linear-v1", "wrong experiment")
        require(file_hash(args.model) == header["model_sha256"], "wrong base model")
        number = header["deals"]
        offset = header["offset"]
        exporter = [ROOT/"build/cfr_deals", header["seed"], str(offset), str(number)]
        engine = [args.binary, "batch", "--mode", "base", "--threads", str(header["threads"]),
                  "--model", args.model]
        with subprocess.Popen(exporter, text=True, stdout=subprocess.PIPE) as cards, \
                subprocess.Popen(engine, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as hu:
            for i in range(number):
                line = next(data)
                index, a, b, board = cards.stdout.readline().split()
                require(int(index) == i + offset, "bad dealer index")
                if i % args.every:
                    continue
                row = json.loads(line)
                require(row["index"] == int(index) and len(row["new"]) == 2, "missing seat pair")
                total += 1
                prefix = tuple(re.findall("..", b[:2]+a[:2]+b[2:]+a[2:]+board))
                start = Hand.from_deck(TABLE, hand_id="arena",
                                       deck=prefix + tuple(c for c in PACK if c not in prefix))
                for seat, hand in enumerate(row["new"]):
                    game = start
                    k = 0
                    for event, action in enumerate(hand["actions"]):
                        if game.actor == seat:
                            view = game.observe(seat)
                            request = dict(hand="".join(view.hole_cards), board="".join(view.board),
                                           button=0, actions=hand["actions"][:event])
                            print(json.dumps(request), file=hu.stdin, flush=True)
                            raw = json.loads(hu.stdout.readline())
                            d = hand["decisions"][k]
                            m = hand["menu_trace"][k]
                            require(raw["source"] == d[1] == "river_v3" and event == d[0] == m[0],
                                    "unexpected source or decision index")
                            weights, moved, clipped = project(raw["policy"],
                                                               [token(c.action) for c in native_menu(view)])
                            for x, y in ((weights[action], d[4]), (moved, m[1]), (clipped, m[2])):
                                require(math.isclose(x, y, abs_tol=1e-12, rel_tol=1e-10),
                                        f"probability mismatch at deal {index}, seat {seat}, event {event}")
                                peak = max(peak, abs(x-y))
                            k += 1
                            checks += 1
                        game = game.apply(decode(action))
                    require(game.finished and len(hand["menu_trace"]) == len(hand["decisions"]) == k,
                            "incomplete hand")
            hu.stdin.close()
            require(cards.wait() == hu.wait() == 0, "replay process failed")
        require("new_stats" in json.loads(next(data)) and next(data, None) is None, "missing footer")
    return dict(log_sha256=file_hash(path), model_sha256=header["model_sha256"], arm="new",
                every=args.every, deals=total, decisions=checks, max_abs_error=peak, verified=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--model", type=Path, default=ROOT / ".local/models/river-compact.onnx")
    parser.add_argument("--binary", type=Path, default=ROOT / "build/hu")
    parser.add_argument("--every", type=int, default=100)
    print(json.dumps(verify(parser.parse_args()), indent=2))
