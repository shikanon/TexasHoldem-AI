#pragma once
#include "hu/policy.hpp"
#include <map>

namespace hu {
struct SolveResult {
    PolicyTable table; // Acting seat, indexed by combo. Board collisions are empty.
    double error_pct = -1; // 100 * (br_ev[0] + br_ev[1]) / (2 * root pot)
    int iterations = 0;   // completed pairs of alternating updates
    std::string status;   // ok, iteration_limit, timeout
    Ranges br_cfv{};      // Net chips times normalized opponent reach, before removal renormalization.
    std::array<double, 2> br_ev{}; // Net chips after conditioning both ranges on compatible deals.
    double compatible_mass = 0;
};

// Public turn/river only. Each seat's weights are normalized after board masking.
// A zero target disables early stopping. A timeout before the first pair gives
// an empty table and error_pct == -1. The caller enforces the hard deadline.
SolveResult solve(const State&, const Ranges&, int budget_ms, int iterations = 300,
                  double target_pct = 0.3, bool wide = false);

// At a fresh river, export both players' average policies from one solve.
// Prefix keys begin at the river. Check = 0, raise = positive raise-to.
// Calls (-1) and folds (-2) are terminal, so these keys are never stored.
// The empty key repeats root.table. An iteration limit still yields a complete
// experimental plan, while a timeout exposes no policies.
struct RiverPlan {
    SolveResult root;
    std::map<std::vector<int>, PolicyTable> tables;
    State origin; // Unacted public state, for checking subsequent locks.
};
RiverPlan solve_river_plan(const State&, const Ranges&, int budget_ms, int iterations = 1600,
                           double target_pct = .3, bool wide = false);

// Respond to a non-all-in opponent bet missing from the wide river tree.
// Use the original pre-river-action ranges. Every earlier decision by the
// current actor on this path is fixed to its prior public policy. The prior
// may be empty if that player has not yet acted. Opponent choices stay free.
// The gap is measured at the river root with these constraints, not for a
// splice of separate solves. At most three non-all-in bets are supported.
RiverPlan extend_river_plan(const State& root, const Ranges& ranges, const State& current,
                            const RiverPlan& prior, int budget_ms, int iterations = 1600,
                            double target_pct = .3);

// Attacker's net payoff from the start of the hand under the same pre-jam
// public ranges. BR here is restricted to jam or the passive alternatives.
struct DefenseRisk {
    double br_chips = 0, jam_chips = 0, fold_prob = 0;
};
struct DefenseResult {
    SolveResult parent; // All convergence diagnostics refer to the pre-jam tree.
    PolicyTable table;  // Response to the jam, populated only on acceptance.
    DefenseRisk baseline, candidate;
    double worst_br_increase_chips = 0;
    // mix=1 is the complete v1.2 proposal. Bounds apply at this parent only.
    double mix = 1, raw_br_chips = 0, raw_bound_chips = 0, bound_chips = 0;
    double from_full_bound_chips = 0;
    std::string status; // ok, risk_rejected, prior_river_action, timeout, iteration_limit
};

// A check is also an action. Conditioning on a prior river action by the
// attacker can hide changes to its optimal strategy earlier on this street.
inline bool first_river_decision(const State& parent) {
    for (auto e : parent.history) if (e.street == 3 && e.seat == parent.actor) return false;
    return true;
}

// Keep both earlier policies available for side-by-side offline audits.
// Only OpenJam is used by the live controller.
enum class JamPolicy { Full, MixAll, OpenJam };

// HU100 river only. Supply the unmodified policy after jam. If the attacker
// opens the river, also supply the unmodified policy after its nonterminal
// check. Otherwise pass {}. The guard is not an unrestricted safety proof.
DefenseResult solve_jam_defense(const State& parent, const Ranges& ranges,
                                const PolicyTable& baseline, const PolicyTable& after_check,
                                int budget_ms, int iterations = 1600,
                                double target_pct = .3, bool wide = false, JamPolicy policy = JamPolicy::OpenJam);
}
