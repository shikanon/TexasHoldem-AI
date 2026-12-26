"""Reanalyse the exact-lookup subset of a replayed HU100 arena match.

Each row is one independent deal. Keep its two seats together even if the
eligibility rule selects only one of them. No resimulation or model changes.
"""
import argparse
import json
import math
from pathlib import Path
from statistics import NormalDist

import numpy as np

from cfr_breakdown import breakdown
from evaluate import require


def bernstein_lower(x, alpha=0.05):
    # Maurer & Pontil (2009), Theorem 4, on (10000 - x) / 20000.
    # A seat-averaged payoff in chips is numerically equal to bb/100.
    n = len(x)
    require(n > 1 and np.max(np.abs(x)) <= 10000, "expected 100 BB payoffs")
    log = math.log(2 / alpha)
    return float(x.mean() - math.sqrt(2*x.var(ddof=1)*log/n) - 7*20000*log/(3*(n-1)))


def bootstrap(y, count, draws, seed):
    rng = np.random.default_rng(seed)
    values = np.empty(draws)
    for start in range(0, draws, 16):
        stop = min(start + 16, draws)
        ix = rng.integers(0, len(y), (stop-start, len(y)), dtype=np.int32)
        denominator = count[ix].sum(axis=1)
        require(np.all(denominator > 0), "bootstrap sample has no eligible hands")
        values[start:stop] = y[ix].sum(axis=1) / denominator
    return dict(draws=draws, seed=seed, unit="whole deal, recompute ratio",
                ci95=np.quantile(values, [.025, .975]).tolist(),
                ci90=np.quantile(values, [.05, .95]).tolist())


def analyse(net, exact, draws=10000, seed=202612261641):
    n = len(net)
    require(net.shape == exact.shape == (n, 2) and exact.dtype == np.bool_,
            "expected two seats and a Boolean mask per deal")
    require(exact.any() and np.max(np.abs(net)) <= 10000, "bad data")
    count = exact.sum(axis=1)
    y = (net * exact).sum(axis=1)
    mean = float(y.sum() / count.sum())
    se = float((y - mean * count).std(ddof=1) / (math.sqrt(n)*count.mean()))

    def interval(p):
        width = NormalDist().inv_cdf((1+p)/2) * se
        return [mean-width, mean+width]

    def totals(mask):
        n_hands = int(mask.sum())
        chips = int(net[mask].sum())
        return dict(hands=n_hands, net_bb=chips/100,
                    bb100=chips/n_hands if n_hands else None)

    both = count == 2
    single = count == 1
    balanced = single & (net.sum(axis=1) == 0)
    whole = net.mean(axis=1)
    ci90 = interval(.90)
    return dict(
        full_match=dict(deals=n, bb100=float(whole.mean()), sd_bb=float(whole.std(ddof=1)/100),
                        one_sided_95_bernstein_lower_bb100=bernstein_lower(whole)),
        exact_only=dict(**totals(exact), cluster_se_bb100=se, wald95=interval(.95), wald90=ci90,
                        bootstrap=bootstrap(y, count, draws, seed),
                        illustrative_margins_bb100={str(d):dict(
                            noninferior=ci90[0] > -d, equivalent=(-d < ci90[0] and ci90[1] < d))
                            for d in (2, 5)}),
        split=dict(neither_deals=int((count == 0).sum()), both_deals=int(both.sum()),
                   both=totals(exact & both[:, None]), single_deals=int(single.sum()),
                   single_kept=totals(exact & single[:, None]),
                   single_excluded=totals(~exact & single[:, None]),
                   zero_net_single_deals=int(balanced.sum()),
                   zero_net_single_kept=totals(exact & balanced[:, None])),
        scope="Post-hoc exact subgroup. Fixed strategies, iid deals, no causal interpretation.")


def audit(folder):
    checked = breakdown(folder)
    n = checked["hands"] // 2
    net = np.empty((n, 2), dtype=np.int64)
    mask = np.empty((n, 2), dtype=bool)
    with (folder / "cfr.jsonl").open() as f:
        header = json.loads(next(f))
        require(header["deals"] == n and header["offset"] == 0, "expected a merged log")
        for i in range(n):
            row = json.loads(next(f))
            require(row["index"] == i and [h["seat"] for h in row["new"]] == [0, 1],
                    "mismatched pair")
            for j, hand in enumerate(row["new"]):
                net[i, j] = hand["net"]
                mask[i, j] = {e["mode"] for e in hand["cfr_trace"]} == {"exact"}
    ref = checked["groups"]["exact_only"]
    require(mask.sum() == ref["hands"] and net[mask].sum() == ref["net_chips"], "group mismatch")
    return dict(log_sha256=checked["log_sha256"], **analyse(net, mask))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(json.dumps(audit(parser.parse_args().folder), indent=2, allow_nan=False))
