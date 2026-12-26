#!/usr/bin/env python3
"""Compare C++ distributions to Python ONNX Runtime on raw, ungrouped cards.

Usage: python tests/verify_onnx.py build/river_test [model] [--reference original.onnx]
Requires numpy and onnxruntime. No network, upstream code or training dependencies.
"""
import argparse
from itertools import combinations
from pathlib import Path
import subprocess

import numpy as np
import onnxruntime as ort


# Independent fixtures obtained with protortyp/river@0d437f1
# train/slumbot_eval.py (HUNLState, replay_history, encode_obs and
# OnnxPolicy.set_transformer_history), stack=10000, button=0. As in the
# local engine, fold is disabled if check is free. The 4-digit groups code
# player, action, bucket, street, all one-based. Columns after the scalars
# are history, visible board count, pot, opponent's street total, min/max deltas.
BOARD = [51, 18, 1, 47, 0]  # As 7d 3c Ts 2c
FIXTURES = [
    ([0, .995, .99, 1/3, 2/3, .0075, 50/9950, 0, .01, 0, 0, 0, 0, 0, 0, .01, .495],
     "", 0, 150, 100, 100, 9900),
    ([1, .99, .99, .5, .5, .01, 0, 0, .01, 0, 0, 1/15, .75, 0, .005, .01, .495],
     "1311", 0, 200, 100, 100, 9900),
    ([0, .975, .9335, 0, 415/915, .04575, 415/9750, .2, .0415, .25, .5, 1/15, 1, 1, .0415, .01, .46675],
     "144123112432", 3, 915, 415, 415, 9335),
    ([1, .9335, .9335, 0, 0, .0665, 0, .4, 0, 0, 0, 0, 0, 0, 0, .01, .46675],
     "1441231124321312", 4, 1330, 0, 100, 9335),
    ([0, .8835, .6135, 0, 2700/5030, .2515, 2700/8835, .6, .27, .25, .5, 1/15, 1, 1, .27, .01, .30675],
     "1441231124321312242313132444", 5, 5030, 2700, 2700, 6135),
    ([1, .99, .02, 100/9900, 9800/9900, .495, 9700/9900, 0, .97, .25, .5, 1/15, 1, 1, .975, .01, .01],
     "1471", 0, 9900, 9800, 9700, 200),
    ([0, .02, 0, 9800/19800, 10000/19800, .99, 1, 0, .97, .25, 1, 2/15, 1, 1, .99, .01, 0],
     "14712411", 0, 19800, 10000, 9700, 0),
    ([0, .465, .45, 5350/10850, 5500/10850, .5425, 150/4650, 0, .015, 9, .5, 1, 1, 1, .03, .01, .225],
     "14412411" + "14112411"*15, 0, 10850, 5500, 150, 4500),
    ([0, .975, .975, 0, 0, .025, 0, .6, 0, 0, 0, 1/15, .5, 0, 0, .01, .4875],
     "1441231122121212221312132214", 5, 500, 0, 100, 9750),
]


def softmax(logits):
    x = logits.astype(np.float64)
    e = np.exp(x - x.max(axis=1, keepdims=True))
    return e / e.sum(axis=1, keepdims=True)


def reference(session, fixture, hands):
    scalars, tokens, visible, pot, bet, minimum, maximum = fixture
    mask = [scalars[6] > 0, scalars[6] == 0, scalars[6] > 0, maximum > 0]
    n = len(hands)
    h = np.zeros((1, n, 129), np.float32)
    h[0, :, :len(tokens)] = list(map(int, tokens))
    h[0, :, -1] = len(tokens) // 4
    cards = np.full((n, 7), -1, np.int64)
    cards[:, :2] = hands
    cards[:, 2:2+visible] = BOARD[:visible]
    actions, sizes = session.run(["action_logits", "raise_logits"], {
        "cards": cards, "scalars": np.tile(np.array(scalars, np.float32), (n, 1)),
        "action_mask": np.tile(mask, (n, 1)), "h": h, "c": np.zeros_like(h),
    })
    actions, sizes = softmax(actions), softmax(sizes)
    result = {i: actions[:, i] for i in range(3) if mask[i]}
    if maximum:
        targets = [minimum, *(round(pot*f) for f in (.5, .75, 1, 1.5, 2.5)), maximum]
        for j, chips in enumerate(targets):
            amount = bet + min(maximum, max(minimum, chips))
            result[amount] = result.get(amount, 0) + actions[:, 3] * sizes[:, j]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("model", type=Path, nargs="?", default=Path(".local/models/river.onnx"))
    parser.add_argument("--reference", type=Path, help="original model when testing a transformed graph")
    parser.add_argument("--all", action="store_true", help="all legal hands in every fixture")
    args = parser.parse_args()
    mode = "--dump-all" if args.all else "--dump"
    text = subprocess.check_output([args.binary.resolve(), args.model, mode], text=True)
    tables = [{} for _ in FIXTURES]
    for line in text.splitlines():
        idx, a, b, *pairs = line.split()
        table = tables[int(idx)]
        hand = (int(a), int(b))
        if hand in table or len(pairs) % 2:
            raise ValueError(f"invalid row {line}")
        table[hand] = dict(zip(map(int, pairs[::2]), map(float, pairs[1::2])))

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(args.reference or args.model), opts,
                                   providers=["CPUExecutionProvider"])
    worst = 0.0
    checked = 0
    for idx, (fixture, table) in enumerate(zip(FIXTURES, tables)):
        expected = {(38, 25), (37, 36), (46, 3)}
        if args.all or idx in (0, 2):
            visible = set(BOARD[:fixture[2]])
            expected = set(combinations(sorted(set(range(52)) - visible), 2))
        if table.keys() != expected:
            raise ValueError(f"fixture {idx} combo set mismatch")
        hands = sorted(table)
        for start in range(0, len(hands), 47):  # intentionally different from C++ batch size
            chunk = hands[start:start+47]
            ref = reference(session, fixture, chunk)
            for j, hand in enumerate(chunk):
                d = table[hand]
                if d.keys() != ref.keys():
                    raise ValueError(f"fixture {idx} hand {hand} action set mismatch")
                for k, actual in d.items():
                    diff = abs(ref[k][j] - actual)
                    if not diff <= 1e-4:
                        raise ValueError(f"fixture {idx} hand {hand}, action {k}: {diff}")
                    worst = max(worst, diff)
                    checked += 1
    print(f"fixtures={len(tables)} hands={sum(map(len, tables))} probabilities={checked} max_abs_diff={worst:.9g}")


if __name__ == "__main__":
    main()
