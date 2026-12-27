#pragma once

#include "multi/betting.hpp"

#include <algorithm>
#include <array>
#include <vector>

namespace multi {

// Root-only menu supplement for Fixed100. Model a raise to t followed by
// 1..3 calls (including short calls), all other active seats folding, and
// no more money going in. A later raise or street is priced by the real tree.
// With no calls, a raise's unmatched increment is refunded for every t.
inline std::vector<int> threshold_raises(const Betting& state) {
    constexpr int threshold = 100;
    constexpr std::size_t limit = 24;
    if (state.pot >= threshold || !state.can_raise()) return {};
    const int low = state.min_to(), high = state.max_to();

    std::array<int, max_seats> candidates{};
    int n = 0, previous_high = 0;
    for (int i = 0; i < max_seats; ++i) if (i != state.actor) {
        // Already committed chips count even if their owner folds or is all-in.
        previous_high = std::max(previous_high, state.bet[i]);
        if (state.live[i] && state.stack[i]) candidates[n++] = i;
    }

    // At most 92 caller subsets. Each contributes its first crossing and the
    // adjacent legal integer sizes. No iteration up to a player's stack size.
    std::array<int, threshold+2> hits{}, neighbors{};
    std::vector<int> result;
    auto consider = [&](int a, int b = -1, int c = -1) {
        // Matched gross = pot - previous bets of raiser and callers
        //   + min(t, largest opposing coverage) + sum_j min(t, caller_cap_j).
        // The first capped term accounts for the raiser's possible refund.
        int needed = threshold - state.pot + state.bet[state.actor];
        int coverage = previous_high;
        std::array<int, 4> caps{};
        int count = 0;
        for (int i : {a,b,c}) if (i >= 0) {
            needed += state.bet[i];
            caps[count++] = state.bet[i] + state.stack[i];
            coverage = std::max(coverage, caps[count-1]);
        }
        caps[count++] = coverage;
        std::sort(caps.begin(), caps.begin()+count);
        // needed <= threshold since the subtracted bets are already in pot.
        // A saturated term becomes constant; recompute on the next segment.
        for (int i = 0; i < count; ++i) {
            const int slope = count - i;
            const int t = (needed+slope-1)/slope;
            if (t > caps[i]) {
                needed -= caps[i];
                continue;
            }
            if (t < low || t > high) return;
            ++hits[t];
            for (int x : {t-1,t,t+1}) if (low <= x && x <= high) {
                if (++neighbors[x] == 1) result.push_back(x);
            }
            return;
        }
    };
    for (int i = 0; i < n; ++i) {
        consider(candidates[i]);
        for (int j = i+1; j < n; ++j) {
            consider(candidates[i], candidates[j]);
            for (int k = j+1; k < n; ++k)
                consider(candidates[i], candidates[j], candidates[k]);
        }
    }
    // Prefer exact crossings, then sizes covering more subsets. Counts are
    // a branching heuristic only, not estimates of opponents' call rates.
    if (result.size() > limit) {
        std::partial_sort(result.begin(), result.begin()+limit, result.end(), [&](int a, int b) {
            if (hits[a] != hits[b]) return hits[a] > hits[b];
            if (neighbors[a] != neighbors[b]) return neighbors[a] > neighbors[b];
            return a < b;
        });
        result.resize(limit);
    }
    std::sort(result.begin(), result.end());
    return result;
}

} // namespace multi
