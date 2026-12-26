#pragma once
#include "hu/river.hpp"

namespace hu {
// Offline river-only local best response to a frozen River opponent. The
// caller uses its base policy on previous streets. No hidden deal is accepted.
class Lbr {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit Lbr(River&);
    ~Lbr();
    // aggressive extends the first river decision's raise menu. After the
    // opponent raises, our continuation is restricted to fold or call.
    Dist respond(const State&, Hand, bool aggressive = false);
    bool approximate() const; // Last successful call interpolated an off-menu action.
};
}
