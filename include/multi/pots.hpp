#pragma once

#include <algorithm>
#include <array>
#include <bitset>
#include <cstdint>
#include <span>
#include <stdexcept>
#include <vector>

namespace multi {

inline constexpr int max_seats = 9;

// Seats stay in deal order, including folds and players already all-in.
// Amounts are integer chips after uncalled bets have been returned.
struct Contribution {
    int paid;
    bool folded;
};

struct Pot {
    std::int64_t chips;
    std::bitset<max_seats> eligible;
};

// Gross, matched wagers only. Room fees, shared dead money (e.g. a BBA),
// and odd-chip rules belong to the caller. No private cards are needed.
inline std::vector<Pot> pots(std::span<const Contribution> seats) {
    if (seats.size() < 2 || seats.size() > max_seats)
        throw std::invalid_argument("invalid seat count");
    std::array<int, max_seats> levels{};
    int n = 0;
    for (const auto& s : seats) {
        if (s.paid < 0) throw std::invalid_argument("negative commitment");
        if (s.paid) levels[n++] = s.paid;
    }
    std::sort(levels.begin(), levels.begin() + n);
    if (n < 2 || levels[n - 1] != levels[n - 2])
        throw std::invalid_argument("expected matched wagers after refunds");

    std::vector<Pot> result;
    int lower = 0;
    for (int i = 0; i < n; ++i) {
        const int upper = levels[i];
        if (upper == lower) continue;
        const auto chips = std::int64_t(upper - lower) * (n - i);
        std::bitset<max_seats> eligible;
        for (std::size_t j = 0; j < seats.size(); ++j)
            if (seats[j].paid >= upper && !seats[j].folded) eligible.set(j);
        if (eligible.none()) throw std::invalid_argument("pot without eligible seat");
        // Crossing a folded contribution changes the amount but must not
        // create a fresh pot with another odd-chip split.
        if (!result.empty() && result.back().eligible == eligible)
            result.back().chips += chips;
        else
            result.push_back({chips, eligible});
        lower = upper;
    }
    return result;
}

} // namespace multi
