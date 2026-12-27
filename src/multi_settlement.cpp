#include "multi/settlement.hpp"

#include <algorithm>
#include <cstdint>
#include <limits>
#include <stdexcept>

namespace multi {

int fee_chips(int pot, int bb, bool flop, Fees fees) {
    if (pot < 0 || bb <= 0) throw std::invalid_argument("invalid pot or big blind");
    if (fees.allocation != Allocation::Proportional && fees.allocation != Allocation::MainFirst)
        throw std::invalid_argument("invalid allocation");
    int bias;
    switch (fees.rounding) {
        case Rounding::Floor: bias = 0; break;
        case Rounding::Nearest: bias = 50; break;
        case Rounding::Ceil: bias = 99; break;
        default: throw std::invalid_argument("invalid rounding");
    }
    switch (fees.mode) {
        case FeeMode::Fixed100: return pot < 100 ? 0 : 100;
        case FeeMode::FlopOnly:
            if (!flop) return 0;
            [[fallthrough]];
        case FeeMode::EveryHand:
            return static_cast<int>((std::min(3LL * pot, 300LL * bb) + bias) / 100);
        default: throw std::invalid_argument("invalid fee mode");
    }
}

namespace {
void allocate(Settlement& result, int gross, Allocation allocation) {
    if (!result.fee) return;
    int remaining = result.fee;
    std::array<std::int64_t, max_seats> residues{};
    for (std::size_t i = 0; i < result.pots.size(); ++i) {
        auto& pot = result.pots[i];
        if (allocation == Allocation::MainFirst) {
            pot.fee = std::min(pot.gross, remaining);
        } else {
            // Both factors are bounded by the checked int chip inventory.
            const std::int64_t product = std::int64_t(result.fee) * pot.gross;
            pot.fee = static_cast<int>(product / gross);
            residues[i] = product % gross;
        }
        remaining -= pot.fee;
    }
    // Fewer than nine residual chips. In a tie, prefer the first (lower) pot.
    while (remaining > 0) {
        const auto best = std::max_element(residues.begin(), residues.end());
        if (*best <= 0) throw std::logic_error("inconsistent pot remainders");
        ++result.pots[best - residues.begin()].fee;
        *best = 0;
        --remaining;
    }
}
} // namespace

Settlement settle(const Betting& state, int button, int bb, Fees fees, const Chips& scores) {
    if (!state.done() || state.street < 0 || state.street > 3 ||
        state.live.none() || (state.live & ~state.dealt).any())
        throw std::invalid_argument("expected a closed hand");
    if (state.button() != button || state.big_blind() != bb)
        throw std::invalid_argument("button or blind does not match hand");
    std::int64_t paid = 0, behind = 0;
    for (int i = 0; i < max_seats; ++i) {
        if (state.stack[i] < 0 || state.paid[i] < 0 || (!state.dealt[i] && state.paid[i]))
            throw std::invalid_argument("invalid settlement balance");
        if (state.live[i] && scores[i] < 0) throw std::invalid_argument("invalid live score");
        paid += state.paid[i];
        behind += state.stack[i];
    }
    // Bounding the whole inventory also bounds each award and next stack.
    if (state.pot != paid || paid + behind > std::numeric_limits<int>::max())
        throw std::invalid_argument("inconsistent settlement inventory");

    Settlement result;
    // Closed preflop with multiple contenders implies a called all-in runout.
    const bool flop = state.street > 0 || state.live.count() > 1;
    result.fee = fee_chips(state.pot, bb, flop, fees);
    const auto layers = state.matched_pots();
    result.pots.reserve(layers.size());
    for (const auto& layer : layers) {
        auto& p = result.pots.emplace_back();
        p.gross = static_cast<int>(layer.chips);
        p.eligible = layer.eligible;
        int best = -1;
        for (int i = 0; i < max_seats; ++i) {
            if (!p.eligible[i] || scores[i] < best) continue;
            if (scores[i] > best) p.winners.reset();
            best = scores[i];
            p.winners.set(i);
        }
    }
    allocate(result, state.pot, fees.allocation);
    std::int64_t distributed = 0;
    for (auto& p : result.pots) {
        const int pool = p.gross - p.fee;
        const int count = static_cast<int>(p.winners.count());
        if (pool < 0 || !count) throw std::logic_error("invalid net pot");
        int extra = pool % count;
        for (int k = 1; k <= max_seats; ++k) {
            const int i = (button + k) % max_seats;
            if (!p.winners[i]) continue;
            p.awards[i] = pool / count + (extra > 0);
            if (extra > 0) --extra;
            result.won[i] += p.awards[i];
            distributed += p.awards[i];
        }
    }
    if (distributed + result.fee != paid) throw std::logic_error("unbalanced settlement");
    for (int i = 0; i < max_seats; ++i) {
        result.net[i] = result.won[i] - state.paid[i];
        result.next_stack[i] = state.stack[i] + result.won[i];
    }
    return result;
}

} // namespace multi
