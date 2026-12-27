#pragma once

#include "hu/game.hpp"
#include "multi/pots.hpp"

namespace multi {

using Chips = std::array<int, max_seats>;
using Seats = std::bitset<max_seats>;

// Physical seat numbers are clockwise and stable across hands. A sitting-out
// seat may have a nonzero balance. The caller supplies this hand's button.
struct Start {
    Chips stack;
    Seats dealt;
    int button, small, big, ante_each;
};

// Public, single-board NLHE betting. No private hands or model ownership.
class Betting {
    int button_, big_, target_, increment_;
    std::array<std::int64_t, max_seats> reopen_{};
    Seats acted_;
    int next(int from, Seats seats) const;
    void pay(int seat, int chips);
    void advance(int from);
public:
    const Seats dealt;
    Seats live;
    Chips stack, bet{}, paid{}, returned{};
    int actor = -1, street = 0, pot = 0;
    explicit Betting(const Start&);
    int button() const { return button_; }
    int big_blind() const { return big_; }
    bool done() const { return actor == -1; }
    int call() const;
    int max_to() const;
    int min_to() const;
    bool can_raise() const;
    void act(int seat, hu::Action);
    std::vector<Pot> matched_pots() const;
};
} // namespace multi
