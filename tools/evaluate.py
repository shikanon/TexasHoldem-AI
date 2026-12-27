#!/usr/bin/env python3
"""Assess complete HU100 arena logs. All means and intervals are in bb/100.

Each file is one opponent, each independent observation is one paired deal.
The statistical screen is exploratory. These logs alone cannot certify a
release, a blind evaluation, or independence under correlated machine load.
"""
import argparse
from array import array
from collections import Counter
from functools import lru_cache
import json
import math
from operator import itemgetter
import random
import statistics
import sys


FAMILY = {
    name: group
    for group, names in {
        "T1": "river",
        "T2": "cfr cfr-menu",
        "T3": "tag lag nit maniac station delay",
        "T4": "min odd nearjam overbet limpraise long",
        "T5": "lbr lbr-wide",
    }.items()
    for name in names.split()
}
MODES = {"base", "shadow", "river", "hybrid", "defense", "plan", "robust", "multi"}
CFR_RELEASE = "v0.5.3"
CFR_DIGEST = "c3a8edc4cc78098f07ac3e4ecbbb3dacae298a266b9fcd5fc788d0e2b6fcfc8e"
CFR_MODES = {"exact": {"positive-mass"}, "translated": {"positive-mass-witness"},
             "uniform": {"zero-mass", "missing-key"}}
STREETS = ("preflop", "flop", "turn", "river")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON key")
    return obj


def finite(x):
    return type(x) in (float, int) and math.isfinite(x)


def records(stream):
    for line_no, line in enumerate(stream, 1):
        row = json.loads(line, object_pairs_hook=unique_object)
        require(isinstance(row, dict), f"line {line_no} is not an object")
        yield row


class CfrAudit:
    """Recount lookups and any projections. Never filter hands from the result."""
    def __init__(self, projected=False):
        self.projected = projected
        self.moved = self.clipped = 0.
        self.decisions = 0
        self.counts = Counter()
        self.streets = {s: Counter() for s in STREETS}
        self.reasons = Counter()
        self.bounded = 0
        self.groups = {k: Counter() for k in ("with_fallback", "without_fallback")}

    def add(self, hand):
        trace = hand["cfr_trace"]
        require(isinstance(trace, list), "missing CFR trace")
        own = [d[0] for d in hand["decisions"] if isinstance(d, list) and d]
        # The button (seat 0) acts first preflop. A check/call closes
        # a round only after the first action, including the limp option.
        street, actor, acted = 0, 0, False
        expected, own_indices = [], []
        for idx, token in enumerate(hand["actions"]):
            require(street < 4 and (token != "f" or idx == len(hand["actions"])-1),
                    "action after terminal event")
            if actor == hand["seat"]:
                own_indices.append(idx)
            else:
                expected.append((idx, street))
            if acted and token in ("c", "x"):
                street, actor, acted = street+1, 1, False
            else:
                actor, acted = 1-actor, True
        require(len(own) == len(hand["decisions"]) and
                all(type(i) is int for i in own) and own == own_indices, "invalid decision indices")
        require(len(trace) == len(expected), "wrong number of CFR events")
        fallbacks = 0
        for (idx, expected_street), event in zip(expected, trace):
            require(isinstance(event, dict) and type(event["event"]) is int and
                    event["event"] == idx, "wrong CFR event index")
            street, mode, reason = event["street"], event["mode"], event["reason"]
            require(type(street) is int and street == expected_street, "bad CFR street")
            require(mode in CFR_MODES and reason in CFR_MODES[mode], "bad CFR lookup")
            require(type(event["translation_states"]) is int and 0 <= event["translation_states"] <= 512
                    and type(event["bound_reached"]) is bool, "invalid translation diagnostics")
            self.counts[mode] += 1
            self.streets[STREETS[street]][mode] += 1
            self.reasons[reason] += 1
            self.bounded += event["bound_reached"]
            fallbacks += mode == "uniform"
        require(type(hand["cfr_fallbacks"]) is int and hand["cfr_fallbacks"] == fallbacks,
                "wrong CFR fallback count")
        require(("menu_trace" in hand) == self.projected, "unexpected projection trace")
        if self.projected:
            trace = hand["menu_trace"]
            require(isinstance(trace, list) and len(trace) == len(own), "bad menu trace")
            for idx, (event, moved, clipped) in zip(own, trace):
                require(type(event) is int and event == idx and finite(moved) and finite(clipped)
                        and 0 <= clipped <= moved + 1e-9 and 0 <= moved <= 1 + 1e-9, "bad menu mass")
                self.decisions += 1
                self.moved += moved
                self.clipped += clipped
        group = self.groups["with_fallback" if fallbacks else "without_fallback"]
        group["hands"] += 1
        group["net_chips"] += hand["net"]

    def summary(self):
        def describe_modes(counts):
            n = sum(counts.values())
            return {**{k: counts[k] for k in CFR_MODES}, "total": n,
                    "fallback_rate": counts["uniform"]/n if n else None}
        groups = {}
        for k, row in self.groups.items():
            n = row["hands"]
            groups[k] = {"hands": n, "net_chips": row["net_chips"],
                         "bb100": row["net_chips"]/n if n else None}
        projection = {}
        if self.projected:
            projection["projection"] = {
                "decisions": self.decisions, "mean_moved": self.moved/self.decisions if self.decisions else None,
                "mean_clipped": self.clipped/self.decisions if self.decisions else None}
        return {**describe_modes(self.counts), **projection, "by_street": {s: describe_modes(c)
                for s, c in self.streets.items()}, "reasons": dict(self.reasons),
                "bound_reached": self.bounded, "descriptive_hand_groups": groups}


def load(path):
    with open(path, encoding="utf-8") as stream:
        rows = records(stream)
        header = next(rows, {})
        name = header["opponent"]
        require(name in FAMILY, f"sentinel or unknown opponent {name!r} is ineligible")
        projected = name == "cfr-menu"
        require(("menu_projection" in header) == projected, "unexpected projection")
        if projected:
            require(header["menu_projection"] == "cfr-v2-linear-v1" and header["mode"] == "base"
                    and header.get("old", "") in ("", "base"), "wrong menu configuration")
        if name in ("cfr", "cfr-menu"):
            require(header.get("opponent_release") == CFR_RELEASE and
                    header.get("opponent_sha256") == CFR_DIGEST, "wrong CFR policy identity")
        else:
            require("opponent_release" not in header, "unexpected opponent release")
        require(header["rules"] == "HU100-50-100-0-0-v1", "unsupported rules")
        require(header["mode"] in MODES and header.get("old", "") in MODES | {""}, "bad version")
        require(type(header["wide"]) is bool and type(header["limit_ms"]) is int and
                50 <= header["limit_ms"] <= 2850, "bad configuration")
        seed = header["seed"]
        require(isinstance(seed, str) and seed.isascii() and seed.isdigit() and
                str(int(seed)) == seed and int(seed) < 2**64, "invalid seed")
        n, offset = header["deals"], header["offset"]
        require(type(n) is int and n > 0 and type(offset) is int and offset >= 0, "bad deck span")
        versions = ("new", "old") if header.get("old") else ("new",)
        audits = {v: CfrAudit(projected) for v in versions} if name in ("cfr", "cfr-menu") else {}
        values = {v: array("d") for v in versions}
        seats = {v: [0, 0] for v in versions}
        count = {v: 0 for v in versions}
        for i in range(offset, offset + n):
            row = next(rows, {})
            require(type(row.get("index")) is int and row["index"] == i, f"expected deal {i}")
            require(("old" in row) == ("old" in versions), f"wrong versions for deal {i}")
            for version in versions:
                hands = row[version]
                require(isinstance(hands, list) and len(hands) == 2, f"unpaired deal {i}")
                seen = set()
                for h in hands:
                    seat, net = h["seat"], h["net"]
                    require(type(seat) is int and seat in (0, 1) and seat not in seen,
                            f"missing or repeated seat for deal {i}")
                    require(type(net) is int and abs(net) <= 10000, f"invalid net for deal {i}")
                    seen.add(seat)
                    seats[version][seat] += net
                    require(isinstance(h["decisions"], list) and isinstance(h["actions"], list)
                            and h["actions"], f"invalid hand log for deal {i}")
                    count[version] += len(h["decisions"])
                    if audits:
                        audits[version].add(h)
                    else:
                        require(not {"cfr_trace", "cfr_fallbacks", "menu_trace"}.intersection(h),
                                "unexpected CFR hand")
                # One BB = 100 chips. Averaging the two chip payoffs gives bb/100.
                values[version].append((hands[0]["net"] + hands[1]["net"]) / 2)
        footer = next(rows, {})
        require(all(footer.get(k) == v for k, v in header.items()), "missing or mismatched footer")
        require(next(rows, None) is None, "extra rows after footer")
        require(finite(footer["elapsed_s"]) and footer["elapsed_s"] >= 0, "bad elapsed time")
        stats = {}
        for version in versions:
            m = footer[version + "_stats"]
            for key in ("decisions", "scheduled", "certified_local", "adopted", "emergencies",
                        "ge_3s", "gt_10s"):
                require(type(m[key]) is int and 0 <= m[key] <= count[version], "bad counter " + key)
            multi = header["mode" if version=="new" else "old"]=="multi"
            approx = m.get("statuses",{}).get("ok_multi_approx",0)
            require(type(approx) is int and 0<=approx<=m["adopted"] and (multi or not approx),
                    "invalid approximate adoption")
            require(m["decisions"] == count[version] and m["gt_10s"] <= m["ge_3s"] and
                    m["adopted"] <= m["certified_local"]+approx <= m["scheduled"], "inconsistent counters")
            stats[version] = m
            seats[version] = {"BTN": seats[version][0] / n, "BB": seats[version][1] / n}
            key = "bb100" if version == "new" else "old_bb100"
            require(finite(footer[key]) and abs(footer[key] - statistics.fmean(values[version])) < 1e-9,
                    f"wrong {key} checksum")
        if "old" in versions:
            require(finite(footer["delta_bb100"]) and
                    abs(footer["bb100"] - footer["old_bb100"] - footer["delta_bb100"]) < 1e-9,
                    "wrong delta checksum")
        else:
            require(not {"old_stats", "old_bb100", "delta_bb100"}.intersection(footer),
                    "unexpected old version in footer")
        if audits:
            counts = sum((a.counts for a in audits.values()), Counter())
            counts["fallback"] = counts["uniform"]
            external = footer["external_actions"]
            require(isinstance(external, dict) and set(external) <= set(CFR_MODES) | {"fallback"}
                    and all(type(v) is int and v >= 0 for v in external.values()) and
                    all(external.get(k, 0) == counts[k] for k in (*CFR_MODES, "fallback")),
                    "CFR footer disagrees with trace")
            stats["external_actions"] = external
            for v in versions:
                stats[v]["cfr"] = audits[v].summary()
        # The external identity belongs to one opponent, not the shared
        # candidate configuration used to match paired files across families.
        identity = {k: header.pop(k) for k in ("opponent_release", "opponent_sha256", "menu_projection") if k in header}
        del header["opponent"]
        return header, name, values, {"by_seat": seats, "runtime": stats,
                                      "elapsed_s": footer["elapsed_s"], **identity}


def beta_fraction(a, b, x):
    """Continued fraction for the regularized incomplete beta, modified Lentz."""
    def safe(v):
        return v if abs(v) > 1e-290 else 1e-290

    c = 1.0
    d = 1 / safe(1 - (a+b) * x / (a+1))
    result = d
    for k in range(1, 501):
        t = a + 2*k
        for f in (k * (b-k) * x / ((t-1)*t), -(a+k) * (a+b+k) * x / (t*(t+1))):
            c = safe(1 + f/c)
            d = 1 / safe(1 + f*d)
            factor = c*d
            result *= factor
        if abs(factor - 1) < 2e-14:
            return result
    raise ArithmeticError("incomplete beta did not converge")


@lru_cache(maxsize=128)
def t_critical(df, comparisons=1):
    """Student t two-sided family-wise 95% critical value."""
    require(df >= 1 and comparisons >= 1, "bad degrees of freedom or comparison count")
    a, b = df / 2, .5
    log_norm = math.lgamma(a+b) - math.lgamma(a) - math.lgamma(b)

    def two_sided(t):
        # P(|T| >= t) = I_x(df/2, 1/2), x = df/(df + t^2).
        x = df / (df + t*t)
        y = t*t / (df + t*t)
        scale = math.exp(log_norm + a * math.log1p(-y) + b * math.log(y))
        if x < (a+1) / (a+b+2):
            return scale * beta_fraction(a, b, x) / a
        return 1 - scale * beta_fraction(b, a, y) / b

    tail = .05 / comparisons
    lo, hi = 0., 1.
    while two_sided(hi) > tail:
        hi *= 2
    for _ in range(60):
        mid = (lo + hi) / 2
        if two_sided(mid) > tail:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def describe(x, comparisons=None):
    n = len(x)
    mean = statistics.fmean(x)
    sd = math.sqrt(math.fsum((v - mean)**2 for v in x) / (n-1)) if n > 1 else None

    def interval(k):
        if sd is None:
            return None
        margin = t_critical(n-1, k) * sd / math.sqrt(n)
        return [mean - margin, mean + margin]

    result = {"mean": mean, "sample_sd_bb": sd / 100 if sd is not None else None,
              "t95": interval(1), "bootstrap95": None}
    if comparisons:
        result["simultaneous95"] = interval(comparisons)
    return result


def project(metrics, fn):
    """Project simultaneous intervals through a coordinatewise monotone function."""
    return {"estimate": fn(m["mean"] for m in metrics),
            "simultaneous95": [fn(m["simultaneous95"][i] for m in metrics) for i in (0, 1)]
            if metrics[0]["simultaneous95"] is not None else None,
            "bootstrap95": None}


def risk(attacks):
    return max(0., max(attacks))


def quantile(sorted_values, p):
    h = (len(sorted_values)-1)*p
    lo = int(h)
    return sorted_values[lo] + (h-lo)*(sorted_values[math.ceil(h)] - sorted_values[lo])


def bootstrap(columns, versions, groups, metrics, draws, seed):
    """Percentile check only. Preserve all cross-opponent and version covariances."""
    n = len(next(iter(columns.values())))
    if n == 1:
        return
    samples = {k: array("d") for k in metrics}
    rng = random.Random(seed)
    for _ in range(draws):
        # Every column uses exactly these same whole-deal indices.
        take = itemgetter(*rng.choices(range(n), k=n))
        means = {k: statistics.fmean(take(x)) for k, x in columns.items()}
        by_opponent = {}
        for name in groups["all"]:
            by_opponent[name] = means[name, "new"]
            if "old" in versions:
                by_opponent[name] -= means[name, "old"]
                means[name, "delta"] = by_opponent[name]
        for v in versions:
            means["risk", v] = risk(-means[j, v] for j in groups["all"])
        if "old" in versions:
            means["risk", "delta"] = means["risk", "new"] - means["risk", "old"]
        family = []
        for group, names in groups.items():
            if group != "all":
                means[group] = statistics.fmean(by_opponent[j] for j in names)
                family.append(means[group])
        means["overall"] = statistics.fmean(family)
        means["worst"] = min(family)
        for key, x in samples.items():
            x.append(means[key])
    for key, x in samples.items():
        ordered = sorted(x)
        metrics[key]["bootstrap95"] = [quantile(ordered, p) for p in (.025, .975)]


def screen(delta_risk, families):
    """Strict, not inclusive, margins in bb/100. No performance claims here."""
    if delta_risk is None:
        return "inconclusive"
    if delta_risk[0] > 1 or any(hi < -2 for lo, hi in families):
        return "reject"
    if all(lo > -2 for lo, hi in families):
        if delta_risk[1] < 0:
            return "risk_improvement"
        if delta_risk[1] < 1:
            return "noninferior_pending_performance"
    return "inconclusive"


def evaluate(paths, draws=2000, seed=20261226, *, reference_paths=None, alpha=.05):
    require(draws >= 100, "at least 100 bootstrap draws required")
    require(0 < alpha <= .05, "invalid familywise alpha")
    if reference_paths is not None:
        require(len(reference_paths) == len(paths), "unmatched reference files")
    ref_config = None
    config, opponents, columns = None, {}, {}
    for i, path in enumerate(paths):
        try:
            header, name, values, metadata = load(path)
        except (KeyError, TypeError, ValueError, OverflowError) as e:
            raise ValueError(f"{path}: invalid arena log ({e})") from e
        require(config is None or header == config, f"{path}: different deal set or configuration")
        require(name not in opponents, f"{path}: repeated opponent {name}")
        config = header
        opponents[name] = {"family": FAMILY[name], **metadata}
        for version, col in values.items():
            columns[name, version] = col
        if reference_paths is not None:
            ref, other, prior, info = load(reference_paths[i])
            require(not header.get("old") and not ref.get("old") and name == other,
                    "requires two single-version logs against the same opponent")
            require(ref_config is None or ref_config == ref, "reference configuration drift")
            ref_config = ref
            require(all(ref.get(k) == header.get(k) for k in
                        ("seed", "offset", "deals", "rules", "limit_ms", "threads")),
                    "reference deal stream or budget differs")
            require(all(info.get(k) == metadata.get(k) for k in
                        ("opponent_sha256", "opponent_release", "menu_projection")), "opponent drift")
            columns[name, "old"] = prior["new"]
            opponents[name]["runtime"]["old"] = info["runtime"]["new"]
            opponents[name]["by_seat"]["old"] = info["by_seat"]["new"]
            opponents[name]["reference_elapsed_s"] = info["elapsed_s"]
    require(config is not None, "no arena files")
    names = sorted(opponents)
    groups = {}
    for name in names:
        groups.setdefault(FAMILY[name], []).append(name)
    paired = bool(config.get("old")) or ref_config is not None
    versions = ("new", "old") if paired else ("new",)
    n = config["deals"]
    # Confirmatory endpoints: attacker means for every version, each family
    # and the equally weighted aggregate. Individual deltas are descriptive.
    hypotheses = len(names) * len(versions) + len(groups) + 1
    comparisons = hypotheses * (.05 / alpha)
    metrics, auxiliary, worst_risk = {}, {}, {}
    for name in names:
        for v in versions:
            m = describe(columns[name, v], comparisons)
            opponents[name][v] = metrics[name, v] = m
            ci = m["simultaneous95"]
            m["attacker"] = {"mean": -m["mean"], "simultaneous95": [-ci[1], -ci[0]] if ci else None}
        if paired:
            auxiliary[name] = array("d", (a-b for a, b in zip(columns[name, "new"], columns[name, "old"])))
            opponents[name]["delta"] = metrics[name, "delta"] = describe(auxiliary[name])
        else:
            auxiliary[name] = columns[name, "new"]
    for v in versions:
        worst_risk[v] = metrics["risk", v] = project([opponents[j][v]["attacker"] for j in names], risk)
    if paired:
        new, old = worst_risk["new"], worst_risk["old"]
        a, b = new["simultaneous95"], old["simultaneous95"]
        worst_risk["delta"] = metrics["risk", "delta"] = {
            "estimate": new["estimate"] - old["estimate"],
            "simultaneous95": [a[0]-b[1], a[1]-b[0]] if a else None, "bootstrap95": None}

    def combine(series):
        return array("d", map(statistics.fmean, zip(*series)))

    families, vectors = {}, []
    for group, members in groups.items():
        x = combine([auxiliary[j] for j in members])
        vectors.append(x)
        families[group] = metrics[group] = {"members": members, **describe(x, comparisons)}
    metrics["overall"] = describe(combine(vectors), comparisons)
    metrics["worst"] = project(list(families.values()), min)
    bootstrap(columns, versions, dict(groups, all=names), metrics, draws, seed)

    signal = "baseline_only"
    if paired:
        signal = screen(worst_risk["delta"]["simultaneous95"],
                        [m["simultaneous95"] for m in families.values()])
    warnings = ["Development pool only. No blind evaluation or release certification.",
                "Requires independent deals. Correlated load would require block resampling."]
    if "cfr" in opponents or "cfr-menu" in opponents:
        warnings.append("Fallback hand groups are descriptive. Their difference is not a causal effect.")
    if n < 2000:
        warnings.append("Below the suggested 2000-deal pilot. Interpret intervals as descriptive.")
    if n == 1:
        warnings.append("One deal cannot estimate sampling variance or intervals.")
    elif any(m.get("sample_sd_bb") == 0 for m in metrics.values()):
        warnings.append("Zero sample variance gives a point interval, not evidence of exact equality.")
    if signal == "noninferior_pending_performance":
        warnings.append("Still requires independent evidence of at least 20% lower complex P95 or peak memory.")
    failures = [j for j in names if any(opponents[j]["runtime"]["new"][k]
                                        for k in ("emergencies", "ge_3s", "gt_10s"))]
    return {
        "config": config, "reference_config": ref_config,
        "units": "bb/100 unless marked", "independent_deals": n,
        "hands": 2*n*len(names)*len(versions), "opponents": opponents,
        "risk": worst_risk, "risk_scope": "maximum attacker gain over supplied opponents, clipped below at zero",
        "secondary_metric": "new_minus_old" if paired else "new",
        "families": families, "worst_family": metrics["worst"],
        "equal_family_mean": metrics["overall"],
        "bonferroni": {"comparisons": hypotheses, "familywise_alpha": alpha},
        "bootstrap": {"method": "paired_deal_percentile", "draws": draws if n > 1 else 0, "seed": seed},
        "margin_screen": signal, "runtime_failures_new": failures,
        "decision": "reject" if failures or (n >= 2000 and signal == "reject") else
                    ("inconclusive" if paired else "baseline_only"),
        "warnings": warnings,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+")
    parser.add_argument("--bootstrap", default=2000, type=int, help="number of paired bootstrap draws")
    parser.add_argument("--seed", default=20261226, type=int, help="resampling seed")
    args = parser.parse_args()
    try:
        result = evaluate(args.files, args.bootstrap, args.seed)
        print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
    except (ArithmeticError, OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
