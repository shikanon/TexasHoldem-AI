#include "hu/solver.hpp"

#include <algorithm>
#include <iostream>
#include <limits>
#include <numeric>
#include <stdexcept>

using namespace hu;
namespace {
void check(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

void near(double x, double y, double tolerance = 1e-7) {
    if (!(std::abs(x - y) <= tolerance)) {
        std::cerr << "actual " << x << ", expected " << y << '\n';
        throw std::runtime_error("numeric mismatch");
    }
}

template<class F>
void invalid(F f) {
    try { f(); } catch (const std::invalid_argument&) { return; }
    throw std::runtime_error("invalid input accepted");
}

Hand hole(std::string_view s) { return {card(s.substr(0, 2)), card(s.substr(2))}; }

State start(bool river, int button = 0, int invested = 7500, int chips = 10000) {
    State s = State::start(button, chips);
    if (invested == 100) {
        s.act({Kind::Call});
        s.act({Kind::Check});
    } else {
        s.act({Kind::Raise, invested});
        s.act({Kind::Call});
    }
    Board b{card("Kh"), card("9h"), card("4c")};
    s.reveal(b);
    for (Card c : {card("2s"), card("As")}) {
        s.act({Kind::Check});
        s.act({Kind::Check});
        b.push_back(c);
        s.reveal(b);
        if (!river) break;
    }
    return s;
}

void validate(const State& s, const SolveResult& result) {
    check(result.table.size() == 1326, "incomplete root");
    for (int i = 0; i < 1326; ++i) {
        const auto& d = result.table[i];
        if (blocked(hand_of(i), s.board)) {
            check(d.empty(), "board conflict");
            continue;
        }
        double sum = 0;
        for (auto choice : d) {
            check(choice.prob >= 0 && s.legal(choice.action), "invalid choice");
            sum += choice.prob;
            check(std::count_if(d.begin(), d.end(), [&](auto c) {
                return c.action == choice.action;
            }) == 1, "duplicate bet size");
        }
        near(sum, 1., 1e-12);
    }
    check(result.iterations > 0 && result.error_pct >= 0, "missing BR diagnostic");
}

using Support = std::vector<std::pair<Hand, double>>;
const Support hero = {{hole("AdKc"), .12}, {hole("QcQd"), .13}, {hole("7s6s"), .4},
                      {hole("9d9c"), .25}, {hole("3c5d"), .1}};
const Support villain = {{hole("AhKd"), .31}, {hole("QcQd"), .1}, {hole("KdQs"), .11},
                         {hole("3c5c"), .42}, {hole("8d7c"), .06}};

bool collision(Hand a, Hand b) {
    return a[0] == b[0] || a[0] == b[1] || a[1] == b[0] || a[1] == b[1];
}

Ranges inputs(int actor) {
    Ranges r{};
    for (auto [h, w] : hero) r[actor][combo(h)] = w;
    for (auto [h, w] : villain) r[1-actor][combo(h)] = w;
    return r;
}

int outcome(Hand a, Hand b, const Board& board) {
    const int x = rank7(a, board), y = rank7(b, board);
    return (x > y) - (x < y);
}

double equity(Hand a, Hand b, Board board) {
    if (board.size() == 5) return outcome(a, b, board);
    int total = 0, cards = 0;
    for (Card c = 0; c < 52; ++c) {
        if (std::find(board.begin(), board.end(), c) != board.end() ||
            a[0] == c || a[1] == c || b[0] == c || b[1] == c) continue;
        board.push_back(c);
        total += outcome(a, b, board);
        board.pop_back();
        ++cards;
    }
    check(cards == 44, "invalid runout denominator");
    return double(total) / cards;
}

// FP64 pair enumeration, independent of the solver's sorted rank sweeps,
// blocker arithmetic, batching, and traversal. The maximization must follow
// summing the hidden hands and all as-yet unobserved runouts.
void all_in_response(bool river, int button) {
    State s = start(river, button);
    s.act({Kind::Raise, 2500});
    const int actor = s.actor;
    auto result = solve(s, inputs(actor), 5000, 2, 0);
    validate(s, result);
    check(result.iterations == 2, "fixed iteration count");
    double z = 0, br_a = 0, br_b = 0, clairvoyant = 0;
    Range other{};
    for (auto [a, wa] : hero) {
        double fold = 0, call = 0;
        const double p = prob(result.table[combo(a)], {Kind::Call});
        for (auto [b, wb] : villain) {
            if (collision(a, b)) continue;
            const double show = 10000 * equity(a, b, s.board);
            fold -= wb * 7500;
            call += wb * show;
            z += wa * wb;
            other[combo(b)] += wa * ((1-p) * 7500 - p * show);
            clairvoyant += wa * wb * std::max(-7500., show);
        }
        br_a += wa * std::max(call, fold);
        near(result.br_cfv[actor][combo(a)], std::max(call, fold));
        // t=1 uniform, t=2 pure best action, weights 1:4.
        if (std::abs(call - fold) > 1e-8) near(p, call > fold ? .9 : .1);
    }
    for (auto [b, wb] : villain) {
        near(result.br_cfv[1-actor][combo(b)], other[combo(b)]);
        br_b += wb * other[combo(b)];
    }
    check(clairvoyant > br_a + 1, "test misses a hidden-hand leak");
    near(result.compatible_mass, z);
    near(result.br_ev[actor], br_a / z);
    near(result.br_ev[1-actor], br_b / z);
    near(result.error_pct, 50 * (br_a + br_b) / z / s.pot());
}

// With only 50 chips left, each player may check or jam, then call or fold.
// During the first pair of updates all root-player decisions are uniform.
// A closed-form BR against this strategy must include future river betting.
void short_turn() {
    State s = start(false, 0, 100, 150);
    auto result = solve(s, inputs(s.actor), 5000, 1, 0);
    validate(s, result);
    for (auto [b, wb] : villain) {
        double river_ev = 0, all_in = 0, stake = 0;
        for (Card c = 0; c < 52; ++c) {
            Board board = s.board;
            if (std::find(board.begin(), board.end(), c) != board.end() || b[0] == c || b[1] == c)
                continue;
            board.push_back(c);
            double mass = 0, wins = 0;
            for (auto [a, wa] : hero) {
                if (collision(a, b) || a[0] == c || a[1] == c) continue;
                mass += wa;
                wins += wa * outcome(b, a, board);
            }
            const double facing_jam = std::max(-100 * mass, 150 * wins);
            const double checked_to = std::max(100 * wins, .5 * (100 * mass + 150 * wins));
            river_ev += .5 * (facing_jam + checked_to);
            all_in += 150 * wins;
            stake += 100 * mass;
        }
        const double ev = .5 * (std::max(-stake, all_in) +
                                  std::max(river_ev, .5 * (stake + all_in))) / 44;
        near(result.br_cfv[1-s.actor][combo(b)], ev);
    }
}

void near_conflicting_ranges() {
    State s = start(true, 0, 100);
    s.board = {card("2c"), card("3d"), card("4h"), card("8s"), card("Tc")};
    s.act({Kind::Raise, 9900});
    Ranges r{};
    r[0][combo(hole("AsAd"))] = r[1][combo(hole("AsAc"))] = 1;
    auto tiny = [&](double x) {
        // Only As5d vs AdAc is compatible. As5d always wins.
        r[0][combo(hole("As5d"))] = r[1][combo(hole("AdAc"))] = x;
        return solve(s, r, 5000, 1, 0);
    };
    invalid([&] { tiny(1e-18); });
    invalid([&] { tiny(1e-4); });
    auto supported = tiny(.01);
    near(supported.compatible_mass, 1. / (101*101), 1e-15);
    near(supported.br_ev[0], 10000);
    near(supported.br_ev[1], -4950);
    near(supported.error_pct, 25);
    // An extremely rare hand inside an otherwise compatible range must
    // still receive its own valid mixed strategy instead of disappearing.
    r={};
    r[0][combo(hole("9c9h"))]=r[1][combo(hole("AdAc"))]=1;
    r[0][combo(hole("As5d"))]=1e-88;
    auto rare=solve(s,r,5000,2,0);
    near(prob(rare.table[combo(hole("As5d"))],{Kind::Call}),.9,1e-6);
}

void tree_and_limits() {
    State s = start(true, 1, 250);
    s.act({Kind::Check}); // IP acts first in the requested subtree
    Ranges r{};
    for (auto& w : r) w.fill(1);
    auto wide = solve(s, r, 5000, 1, 0, true);
    validate(s, wide);
    auto d = wide.table[combo(hole("AdKc"))];
    for (int amount : {167, 375, 9750}) near(prob(d, {Kind::Raise, amount}), .25);
    near(prob(d, {Kind::Check}), .25);
    auto converged = solve(s, r, 5000, 600, .3);
    validate(s, converged);
    check(converged.status == "ok" && converged.error_pct <= .3, "failed river convergence");

    s.act({Kind::Raise, 413}); // preserve an off-grid action
    auto response = solve(s, r, 5000, 1, 0);
    validate(s, response);
    d = response.table[combo(hole("AdKc"))];
    near(prob(d, {Kind::Raise, 1209}), .25); // 413 + round(.6 * (500 + 2*413))
    auto expired = solve(s, r, 0);
    check(expired.table.empty() && expired.iterations == 0 && expired.error_pct < 0 &&
          expired.status == "timeout", "missing timeout");
    invalid([&] { solve(State::start(), r, 10); });
    invalid([&] { solve(s, {}, 10); });
    r = {};
    r[0][combo(hole("AdKc"))] = 1;
    r[1][combo(hole("Ad7d"))] = 1;
    invalid([&] { solve(s, r, 10); });
    r[1][combo(hole("QcQd"))] = std::numeric_limits<double>::quiet_NaN();
    invalid([&] { solve(s, r, 10); });
}
} // namespace

int main() {
    try {
        for (bool river : {true, false})
            for (int button : {0, 1}) all_in_response(river, button);
        short_turn();
        near_conflicting_ranges();
        tree_and_limits();
        std::cout << "Solver: range BR, 44-card runouts, DCFR weights, legal roots and limits passed\n";
    } catch (const std::exception& e) {
        std::cerr << "Solver test failed: " << e.what() << '\n';
        return 1;
    }
}
