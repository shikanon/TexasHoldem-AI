#pragma once
#include "multi/settlement.hpp"
#include "hu/decision.hpp"

namespace multi {
namespace fine { struct Model; }
enum class ContinuationStyle { Normal, Fold, Call, Raise, Mixed };
inline constexpr std::array<const char*,5> style_names{"normal","fold","call","raise","mixed"};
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
    const fine::Model* model=nullptr;
    ContinuationStyle style=ContinuationStyle::Normal;
    bool selective=false, audit=false;
};

// A public root can be solved without specifying any player's actual cards.
// A decision selects a row for the acting seat only AFTER solving the root.
hu::Json search(const Betting& root, Fees fees, const std::vector<PublicAction>& history,
                const hu::Board& board, hu::Hand hero, Search params);
} // namespace multi
