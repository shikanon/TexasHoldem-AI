#pragma once
#include "hu/policy.hpp"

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
}
