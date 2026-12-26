#pragma once
#include "hu/decision.hpp"
#include <algorithm>

namespace hu {
// Mirror v0.5.3 src/blueprint/abstraction.py schema_choices() for HU100
// equity menu v2. Targets are street totals. Checked against the upstream
// Python implementation in tests/cfr_menu_test.py.
inline std::vector<Action> cfr_menu(const State& s) {
    if (s.initial!=10000 || s.terminal || s.board_size()!=int(s.board.size()))
        throw std::invalid_argument("CFR menu needs a live HU100 node");
    std::vector<Action> menu;
    for (auto kind:{Kind::Fold,Kind::Check,Kind::Call})
        if (s.legal({kind})) menu.push_back({kind});
    const int low=s.min_to(), high=s.max_to();
    if (!s.legal({Kind::Raise,high})) return menu;
    const int pot=s.pot()+s.call(), matched=s.bet[s.actor]+s.call();
    auto offer=[&](int target) {
        Action a{Kind::Raise,std::clamp(target,low,high)};
        if (menu.empty() || menu.back()!=a) menu.push_back(a);
    };
    offer(low);
    for (int multiple:{1,2,3,4}) offer(matched+multiple*pot/2);
    if (high==low || high-matched<=2*pot) offer(high);
    return menu;
}

struct MenuProjection {
    Dist policy;
    double moved=0, clipped=0;
};
MenuProjection project_cfr_menu(const State&,const Dist&);

// Optional, offline opponent. No dealer information, evaluation RNG, or
// learning state enters the adapter. One resident process per evaluation.
class CfrBridge {
    int fd=-1;
    int pid=-1;
    bool fixture;
    bool first=true;
    Json exchange(const Json&);
public:
    Json counts=Json::object();
    Json identity, last;
    CfrBridge(const Config&, std::string python, bool fixture_only);
    ~CfrBridge();
    CfrBridge(const CfrBridge&)=delete;
    void warmup();
    Dist query(const State&,Hand);
};
}
