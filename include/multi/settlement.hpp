#pragma once

#include "multi/betting.hpp"

namespace multi {

enum class FeeMode { FlopOnly, EveryHand, Fixed100 };
enum class Rounding { Floor, Nearest, Ceil };
enum class Allocation { Proportional, MainFirst };

struct Fees {
    FeeMode mode;
    Rounding rounding;
    Allocation allocation;
};

struct PotAward {
    int gross = 0, fee = 0;
    Seats eligible, winners;
    Chips awards{};
};

struct Settlement {
    int fee = 0;
    Chips won{}, net{}, next_stack{};
    std::vector<PotAward> pots;
};

// Take the fee once on the matched, post-refund pot. Nearest rounds half up.
int fee_chips(int pot, int bb, bool flop, Fees fees);

// Dealer-only settlement for one runout. Higher nonnegative scores win, ties
// split. Callers supply ranks for all live players if more than one remains.
// net is the change from the pre-posting stack, excluding insurance and rebuys.
Settlement settle(const Betting& state, int button, int bb, Fees fees, const Chips& scores);

} // namespace multi
