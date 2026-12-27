#pragma once
#include "multi/settlement.hpp"
#include "hu/decision.hpp"

namespace multi {
// No player identifiers, private cards of other players, or future runout.
struct PublicAction {
    int seat, street, pot, call, bet, to_call;
    bool can_raise;
    hu::Action action;
    int live;
};

struct Search {
    unsigned seed, iterations;
    double stop_ms;
    bool all_classes;
    bool rollout;
    bool multiway;
    bool research=false;
    int panel=-1;
    bool fast=false;
};

// A public root can be solved without specifying any player's actual cards.
// A decision selects a row for the acting seat only AFTER solving the root.
hu::Json search(const Betting& root, Fees fees, const std::vector<PublicAction>& history,
                const hu::Board& board, hu::Hand hero, Search params);
} // namespace multi
