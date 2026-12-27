#include "multi/threshold.hpp"

#include <iostream>
#include <limits>
#include <set>
#include <stdexcept>

namespace {
using namespace multi;
using hu::Kind;

void check(bool value, const char* why) {
    if (!value) throw std::runtime_error(why);
}

Start full(int ante = 3) {
    Start s{{}, {}, 8, 3, 6, ante};
    s.dealt.set();
    s.stack.fill(70);
    return s;
}

// Tiny independent oracle. Exhaustively replay every legal integer raise
// against each subset of up to three callers, including the engine's refund.
int matched(const Betting& state, int to, Seats callers) {
    Betting g = state;
    g.act(g.actor,{Kind::Raise,to});
    while (!g.done() && g.street == state.street) {
        check(g.call() > 0, "responder facing no wager");
        g.act(g.actor,{callers[g.actor] ? Kind::Call : Kind::Fold});
    }
    return g.pot;
}

void compare(const Betting& state, bool truncated = false) {
    const auto result = threshold_raises(state);
    check(std::is_sorted(result.begin(),result.end()) &&
          std::adjacent_find(result.begin(),result.end()) == result.end(), "duplicates or order");
    const int low = state.min_to(), high = state.max_to();
    check(0 < low && low <= high && high <= 100, "use small reference games only");
    std::set<int> crossings, expected;
    for (int mask = 1; mask < (1<<max_seats); ++mask) {
        const Seats callers(mask);
        if (callers.count() > 3 || callers[state.actor] || (callers & ~state.live).any()) continue;
        bool valid = true;
        for (int i = 0; i < max_seats; ++i) if (callers[i] && !state.stack[i]) valid = false;
        if (!valid) continue;
        for (int t = low; t <= high; ++t) {
            if (matched(state,t,callers) < 100) continue;
            // These full-table fixtures also have a crossing at low whenever
            // another caller subset already crosses below the legal minimum.
            crossings.insert(t);
            for (int x : {t-1,t,t+1}) if (x>=low && x<=high) expected.insert(x);
            break;
        }
    }
    if (!truncated) {
        check(result == std::vector<int>(expected.begin(),expected.end()), "menu disagrees with replay");
    } else {
        check(expected.size()>24 && result.size()==24, "branch cap");
        check(std::includes(expected.begin(),expected.end(),result.begin(),result.end()), "extra sizes");
        check(std::includes(result.begin(),result.end(),crossings.begin(),crossings.end()), "lost crossings");
    }
}

Betting river(int remaining_bb, int remaining_btn) {
    auto start = full();
    start.stack[1] = 15 + remaining_bb;
    start.stack[8] = 15 + remaining_btn;
    Betting g(start);
    for (int i = 2; i < 8; ++i) g.act(i,{Kind::Fold});
    g.act(8,{Kind::Raise,12});
    g.act(0,{Kind::Fold});
    g.act(1,{Kind::Call});
    for (int i : {1,8,1,8,1}) g.act(i,{Kind::Check});
    check(g.street==3 && g.actor==8 && g.pot==54, "unexpected river");
    return g;
}
} // namespace

int main() {
    Betting aba(full());
    compare(aba);
    check(threshold_raises(aba) == std::vector<int>({15,16,17,18,19,20,21,22,23,
                                                    24,25,26,31,32,33,34,35,36}),
          "ABA early position thresholds");
    compare(Betting(full(6)));

    // Previous raise and call produce different responder deficits.
    aba.act(2,{Kind::Raise,12});
    aba.act(3,{Kind::Call});
    compare(aba);
    aba.act(4,{Kind::Raise,48});
    check(aba.pot >= 100 && threshold_raises(aba).empty(), "already past threshold");

    auto mixed = full();
    mixed.stack[3] = 11; // 8 after posting the ante
    mixed.stack[4] = 43;
    mixed.stack[5] = 3;  // already all-in
    const Betting partial(mixed);
    compare(partial);
    const auto menu = threshold_raises(partial);
    check(std::binary_search(menu.begin(),menu.end(),28), "short call plus fresh full caller");

    // If BB can only call 22, even a shove is refunded to 22 and pays no fee.
    const auto short_bb = river(22,50);
    check(matched(short_bb,50,Seats(2)) == 98 && threshold_raises(short_bb).empty(),
          "uncalled excess treated as matched chips");
    compare(short_bb);
    const auto exact_bb = river(23,50);
    check(threshold_raises(exact_bb) == std::vector<int>({22,23,24}), "coverage ends on threshold");
    compare(exact_bb);
    auto short_btn = river(50,23);
    check(threshold_raises(short_btn) == std::vector<int>({22,23}), "actor capped at threshold");
    short_btn.act(8,{Kind::Raise,23});
    check(!short_btn.can_raise() && threshold_raises(short_btn).empty(), "no legal raise");
    short_btn.act(1,{Kind::Call});
    check(short_btn.done() && threshold_raises(short_btn).empty(), "closed hand");

    // A rich mix of short stacks yields >24 distinct crossing neighbors.
    Start spread{{4,7,71,13,16,21,37,46,61}, {}, 8, 1, 2, 1};
    spread.dealt.set();
    compare(Betting(spread),true);
    const auto expected = threshold_raises(Betting(spread));
    for (int i = 0; i < 9; ++i) {
        std::rotate(spread.stack.begin(),spread.stack.begin()+1,spread.stack.end());
        spread.button = (spread.button+8)%9;
        check(threshold_raises(Betting(spread)) == expected, "branch cap depends on seat numbering");
    }
    auto giant = full();
    giant.stack[2] = std::numeric_limits<int>::max() - 8*70;
    check(threshold_raises(Betting(giant)) == threshold_raises(Betting(full())), "stack scale");
    std::cout << "WPK9 threshold menu OK — caller deficits, refunds, caps and rotations\n";
}
