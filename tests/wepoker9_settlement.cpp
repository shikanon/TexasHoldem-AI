#include "multi/settlement.hpp"

#include <cstdint>
#include <iostream>
#include <limits>
#include <numeric>
#include <stdexcept>

namespace {
using namespace multi;
using hu::Kind;

constexpr Fees fixed{FeeMode::Fixed100, Rounding::Floor, Allocation::Proportional};
constexpr Fees main_first{FeeMode::Fixed100, Rounding::Floor, Allocation::MainFirst};
constexpr Fees flop_only{FeeMode::FlopOnly, Rounding::Nearest, Allocation::Proportional};
constexpr Fees every{FeeMode::EveryHand, Rounding::Nearest, Allocation::Proportional};

void check(bool ok, const char* name) {
    if (!ok) throw std::runtime_error(name);
}

void reject(auto test) {
    try { test(); }
    catch (const std::invalid_argument&) { return; }
    throw std::runtime_error("invalid settlement was accepted");
}

std::int64_t sum(const Chips& chips) {
    return std::accumulate(chips.begin(), chips.end(), std::int64_t{});
}

// Independent conservation audit, including multiple winners and zero awards.
Settlement checked(const Betting& state, Fees fees, const Chips& scores = {}) {
    const auto result = settle(state, state.button(), state.big_blind(), fees, scores);
    std::int64_t gross = 0, charge = 0;
    Chips won{};
    for (const auto& p : result.pots) {
        check(p.winners.any() && (p.winners & ~p.eligible).none(), "eligible winners");
        check(p.fee >= 0 && sum(p.awards) + p.fee == p.gross, "layer balance");
        gross += p.gross;
        charge += p.fee;
        for (int i = 0; i < max_seats; ++i) {
            check(p.awards[i] >= 0 && (p.winners[i] || !p.awards[i]), "ineligible award");
            won[i] += p.awards[i];
        }
    }
    check(gross == state.pot && charge == result.fee, "total charges");
    check(won == result.won && sum(result.net) == -result.fee, "total winnings");
    for (int i = 0; i < max_seats; ++i) {
        check(result.net[i] + state.paid[i] == won[i], "net");
        check(result.next_stack[i] == state.stack[i] + won[i], "carry");
    }
    return result;
}

Start full(int ante = 3) {
    Start start{{}, {}, 8, 3, 6, ante};
    start.dealt.set();
    start.stack.fill(600);
    return start;
}

// SB folds. BTN opens to 12 or calls a short UTG's 12. BB calls.
// The river begins with 54 (ABA), 81 (ABB), or 66 (short UTG, ABA).
Betting river(int ante, int bet, bool fold = false, bool short_utg = false) {
    auto start = full(ante);
    if (short_utg) start.stack[2] = 12 + ante;
    Betting g(start);
    if (short_utg) g.act(2, {Kind::Raise, 12});
    for (int i = short_utg ? 3 : 2; i <= 7; ++i) g.act(i, {Kind::Fold});
    if (short_utg) g.act(8, {Kind::Call});
    else g.act(8, {Kind::Raise, 12});
    g.act(0, {Kind::Fold});
    g.act(1, {Kind::Call});
    for (int i : {1, 8, 1, 8, 1}) g.act(i, {Kind::Check});
    g.act(8, {Kind::Raise, bet});
    g.act(1, {fold ? Kind::Fold : Kind::Call});
    return g;
}

void boundaries() {
    for (int pot = 0; pot <= 900; ++pot) {
        check(fee_chips(pot, 6, false, flop_only) == 0, "unseen flop");
        check(fee_chips(pot, 6, true, fixed) == (pot < 100 ? 0 : 100), "fixed fee");
        check(fee_chips(pot, 6, false, fixed) == fee_chips(pot, 6, true, fixed), "fixed trigger");
        const int units = pot * 3 / 100, rest = pot * 3 % 100;
        for (auto rounding : {Rounding::Floor, Rounding::Nearest, Rounding::Ceil}) {
            const bool extra = rounding == Rounding::Ceil ? rest > 0 :
                               rounding == Rounding::Nearest && rest >= 50;
            const int expected = std::min(units + extra, 18);
            Fees f = every;
            f.rounding = rounding;
            check(fee_chips(pot, 6, false, f) == expected, "percentage rounding");
            f.mode = FeeMode::FlopOnly;
            check(fee_chips(pot, 6, true, f) == expected, "flop rounding");
        }
    }
    check(sum(checked(river(6, 9), fixed).won) == 99, "below threshold");
    const auto exactly = river(3, 23);
    const auto zero = checked(exactly, fixed);
    check(zero.fee == 100 && zero.won == Chips{} && zero.pots[0].winners == exactly.live,
          "zero award still records tied winners");
    check(zero.next_stack == exactly.stack, "zero award preserves remaining chips");
    Start following = full();
    following.stack = zero.next_stack;
    following.button = 0;
    const Betting next(following);
    check(sum(next.stack) + next.pot == 5300, "carry fee only once");
    const auto above = checked(river(6, 10), fixed);
    check(above.fee == 100 && above.won[1] == 1 && above.won[8] == 0, "odd chip left of BTN");
    const auto refund = river(6, 19, true);
    const auto walk = checked(refund, fixed);
    check(refund.returned[8] == 19 && walk.fee == 0 && walk.won[8] == 81, "refund before fee");
    check(checked(refund, flop_only).fee == 2, "flop seen, no showdown");
}

void preflop() {
    Betting g(full());
    for (int i = 2; i < 8; ++i) g.act(i, {Kind::Fold});
    g.act(8, {Kind::Raise, 18});
    g.act(0, {Kind::Fold});
    g.act(1, {Kind::Fold});
    check(g.returned[8] == 12 && checked(g, flop_only).won[8] == 42, "preflop walk");
    check(checked(g, every).won[8] == 41 && checked(g, fixed).won[8] == 42, "trigger separation");
    Betting h(full(6));
    for (int i = 2; i <= 8; ++i) h.act(i, {Kind::Call});
    h.act(0, {Kind::Raise, 30});
    for (int i = 1; i <= 8; ++i) h.act(i, {Kind::Fold});
    check(h.returned[0] == 24 && checked(h, fixed).won[0] == 8, "preflop threshold");
    check(checked(h, flop_only).fee == 0, "flop-only walk");
}

void side_pots() {
    Chips scores{};
    scores[0] = 500; // folded
    scores[2] = 20;  // all-in UTG
    scores[1] = 10;  // BB
    for (int b : {16,17,18}) {
        const auto g = river(3, b, false, true);
        const auto p = checked(g, fixed, scores);
        check(p.pots.size() == 2 && p.pots[0].gross == 66 && p.pots[1].gross == b*2, "gross layers");
        check(p.won[2] == (b == 16 ? 66 : b == 17 ? 0 : 1), "main award");
        check(p.won[1] == (b == 16 ? 32 : b == 17 ? 0 : 1), "side award");
        check(p.pots[0].winners.to_ulong() == 4 && p.pots[1].winners.to_ulong() == 2, "eligibility");
        const auto m = checked(g, main_first, scores);
        if (b == 18) check(m.won[2] == 0 && m.won[1] == 2, "main-first split");
        check(checked(g, fixed, scores).next_stack == p.next_stack, "stateless repeat");
    }
    const auto half = checked(river(3,55,false,true), fixed, scores);
    check(half.pots[0].fee == 38 && half.pots[1].fee == 62, "equal remainders favor main");
    const auto capped = checked(river(3,300,false,true), flop_only, scores);
    check(capped.fee == 18 && capped.pots[0].fee == 2 && capped.pots[1].fee == 16, "shared cap");

    auto start = full();
    start.stack[2] = 15;
    start.stack[3] = 21;
    start.stack[4] = 33;
    Betting g(start);
    g.act(2, {Kind::Raise,12});
    g.act(3, {Kind::Raise,18});
    g.act(4, {Kind::Raise,30});
    g.act(5, {Kind::Call});
    for (int i : {6,7,8,0,1}) g.act(i, {Kind::Fold});
    scores[3] = 15;
    const auto p = checked(g, fixed, scores);
    check(g.street == 0 && g.pot == 126 && p.pots.size() == 3, "preflop multiway all-in");
    check(p.pots[0].fee == 67 && p.pots[1].fee == 14 && p.pots[2].fee == 19, "three layers");
    check(p.won[2] == 17 && p.won[3] == 4 && p.won[4] == 3 && p.won[5] == 2, "tied side pot");
    check(checked(g, flop_only, scores).fee == 4, "all-in runout sees flop");
}

void extremes() {
    constexpr int max = std::numeric_limits<int>::max();
    check(fee_chips(max, max, true, every) == 64424509, "wide multiplication");
    Start start{{}, {}, 8, 1, max/2, 0};
    start.dealt.set(8).set(0);
    start.stack[8] = start.stack[0] = max/2;
    start.stack[5] = 1; // sitting out
    Betting g(start);
    g.act(8, {Kind::Call});
    const auto result = checked(g, every);
    check(result.next_stack[5] == 1 && result.won[0] == result.won[8]+1, "wraparound odd chip");
    check(result.fee == 64424509, "wide settlement fee");
    g.stack[5] = 2;
    reject([&] { checked(g, fixed); });
    reject([] { checked(Betting(full()), every); });
    reject([] { fee_chips(-1, 6, false, fixed); });
    reject([] { fee_chips(10, 0, false, every); });
    reject([] { fee_chips(100, 6, true, {FeeMode(9), Rounding::Ceil, Allocation::MainFirst}); });
    auto hand = river(3, 23);
    reject([&] { settle(hand, 7, 6, every, {}); });
    reject([&] { settle(hand, 8, 5, every, {}); });
    reject([&] { checked(hand, every, Chips{0,-1}); });
    ++hand.pot;
    reject([&] { checked(hand, fixed); });
}
} // namespace

int main() {
    boundaries();
    preflop();
    side_pots();
    extremes();
    std::cout << "WPK9 settlement OK — thresholds, rounding, side pots, ties, carry and bounds\n";
}
