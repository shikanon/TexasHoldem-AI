#include "hu/solver.hpp"
#include "hu/jam_mix.hpp"
#include <random>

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

PolicyTable constant_response(const Board& board, Action a) {
    PolicyTable table(1326);
    for (int i=0; i<1326; ++i)
        if (!blocked(hand_of(i),board)) table[i] = {{a,1}};
    return table;
}

void mixture_tests() {
    using namespace hu::jam;
    // The active jam alternative changes at 1/4 and 3/4.
    std::vector<Line> rows{{0,6,-2,1./3},{0,-1,3,1./3},{0,2,1,1./3}};
    const double x=optimum(rows);
    near(x,.75);
    near(evaluate(rows,0).br,8./3);
    near(evaluate(rows,1).br,4./3);
    near(evaluate(rows,x).br,13./12);
    near(evaluate(rows,x).from_base,2./3);
    near(evaluate(rows,x).from_full,1./12);
    // Extra attack options can reverse the result. The upper bound is tight.
    rows[1].passive=3;
    near(evaluate(rows,x).br-evaluate(rows,1).br,1./12);
    near(optimum(std::array{Line{1,2,0,1}}),1.); // flat tie interval
    near(optimum(std::array{Line{0,0,2,1}}),0.);
    near(optimum(std::array{Line{0,1,1,1}}),1.);
    invalid([]{ optimum(std::array{Line{0,1,2,-1}}); });
    std::mt19937 rng(41522);
    std::uniform_real_distribution<double> draw(-8.,8.);
    for (int trial=0;trial<1000;++trial) {
        rows.resize(3+rng()%31);
        std::vector<double> points{0,1};
        for (auto& r:rows) {
            r={draw(rng),draw(rng),draw(rng),std::abs(draw(rng))};
            if (r.full!=r.base) points.push_back(std::clamp((r.passive-r.base)/(r.full-r.base),0.,1.));
        }
        const auto t=optimum(rows);
        const auto a=evaluate(rows,t);
        check(t>=0 && t<=1,"invalid mixture");
        for (auto z:points) check(a.br<=evaluate(rows,z).br+1e-9,"not a minimizer");
        check(a.from_base<=t*evaluate(rows,1).from_base+1e-9,"positive-part bound");
        for (auto& r:rows) r.passive=std::max(r.passive,draw(rng));
        const auto b=evaluate(rows,t);
        check(b.br-evaluate(rows,0).br<=a.from_base+1e-9 &&
              b.br-evaluate(rows,1).br<=a.from_full+1e-9,"missed alternative");
    }
}

void jam_defense(int button) {
    const auto river = start(true, button);
    auto folds = constant_response(river.board, {Kind::Fold});
    auto calls = constant_response(river.board, {Kind::Call});
    const int weak = combo(hole("8s3d")), strong = combo(hole("AdKc"));
    for (bool raised : {false, true}) {
        State parent = river;
        parent.act(raised ? Action{Kind::Raise,500} : Action{Kind::Check});
        Ranges ranges{};
        ranges[parent.actor][weak] = 3;
        ranges[1-parent.actor][strong] = 8;
        auto result = solve_jam_defense(parent, ranges, folds, {}, 5000);
        check(result.status == "ok", "profitable bluff not guarded");
        validate(parent, result.parent);
        near(result.baseline.fold_prob, 1);
        near(result.baseline.br_chips, raised ? 8000 : 7500);
        near(result.baseline.jam_chips, result.baseline.br_chips);
        near(result.candidate.br_chips, -7500);
        near(result.candidate.jam_chips, -10000);
        near(result.candidate.fold_prob, 0);
        near(prob(result.table[strong], {Kind::Call}), 1);
        // No invented play for absent defender hands.
        near(prob(result.table[weak], {Kind::Fold}), 1);
        auto rejected = solve_jam_defense(parent, ranges, calls, {}, 5000);
        check(rejected.status == "risk_rejected" && rejected.table.empty(),
              "equivalent defense accepted");
        auto late = solve_jam_defense(parent, ranges, folds, {}, 0);
        check(late.status == "timeout" && late.table.empty(), "late defense accepted");
        auto unfinished = solve_jam_defense(parent, ranges, folds, {}, 5000, 1, 0);
        check(unfinished.status == "iteration_limit" && unfinished.table.empty(),
              "unverified defense accepted");
        parent.act({Kind::Raise, parent.max_to()});
        invalid([&]{solve_jam_defense(parent, ranges, folds, {}, 5000);});
    }
    State prior = river;
    prior.act({Kind::Check});
    prior.act({Kind::Raise,500});
    Ranges dummy{};
    auto skip = solve_jam_defense(prior,dummy,folds,{},5000);
    check(skip.status=="prior_river_action" && skip.table.empty(),"unreliable check-raise reach");
    // A first-to-act check does not end this river. QcQd beats 8s3d but
    // loses to AdKc. Ignore the conflicting hand and aggregate hidden hands
    // before choosing a response at each publicly observed amount.
    Ranges ranges{};
    ranges[river.actor][combo(hole("QcQd"))] = 1;
    ranges[1-river.actor][strong] = 1;
    ranges[1-river.actor][weak] = 1;
    ranges[1-river.actor][combo(hole("Qc5s"))] = 8;
    auto after = constant_response(river.board, {Kind::Raise,2500});
    auto pooled = solve_jam_defense(river, ranges, calls, after, 5000);
    check(pooled.status == "risk_rejected", "spurious pooled improvement");
    near(pooled.parent.compatible_mass, .2);
    near(pooled.baseline.br_chips, 0);
    near(pooled.baseline.jam_chips, 0);
    after[strong] = {{{Kind::Raise,500},1}};
    auto split = solve_jam_defense(river, ranges, calls, after, 5000);
    near(split.baseline.br_chips, 1250); // fold for -7500, call for +10000
    after[weak] = {{{Kind::Check},1}};
    auto check_back = solve_jam_defense(river, ranges, calls, after, 5000);
    near(check_back.baseline.br_chips, 0);
    invalid([&]{solve_jam_defense(river, ranges, calls, {}, 5000);});
    invalid([&]{solve_jam_defense(river, ranges, {}, after, 5000);});
    invalid([&]{solve_jam_defense(start(false), ranges, calls, after, 5000);});
    invalid([&]{solve_jam_defense(start(true,0,7500,20000), ranges, calls, after, 5000);});
    after[strong] = {{{Kind::Fold},1}};
    invalid([&]{solve_jam_defense(river, ranges, calls, after, 5000);});
}

void river_plan_tests() {
    const State s = start(true, 1, 250);
    const Ranges ranges = inputs(s.actor);
    for (bool wide : {false, true}) {
        auto plan = solve_river_plan(s, ranges, 5000, 2, 0, wide);
        auto direct = solve(s, ranges, 5000, 2, 0, wide);
        validate(s, plan.root);
        check(plan.root.status == "iteration_limit", "missing fixed-iteration plan");
        for (int seat : {0, 1}) near(plan.root.br_ev[seat], direct.br_ev[seat]);
        for (int i = 0; i < 1326; ++i)
            for (auto q : direct.table[i])
                near(prob(plan.tables.at({})[i], q.action), q.prob);

        // Replay every branch, including actions with zero probability.
        std::size_t visited = 0;
        auto visit = [&](auto& self, const State& state, std::vector<int> path) -> void {
            ++visited;
            const auto& table = plan.tables.at(path);
            check(table.size() == 1326, "missing river hands");
            const auto& menu = table.at(combo(hole("AdKc")));
            check(menu.size() >= 2, "missing actions");
            for (int i = 0; i < 1326; ++i) {
                if (blocked(hand_of(i), state.board)) {
                    check(table[i].empty(), "river plan board collision");
                    continue;
                }
                check(table[i].size() == menu.size(), "private action menu");
                double sum = 0;
                for (auto q : table[i]) {
                    check(q.prob >= 0 && state.legal(q.action), "illegal river plan choice");
                    sum += q.prob;
                }
                near(sum, 1., 1e-12);
                if (!ranges[state.actor][i]) near(table[i].front().prob, 1.);
            }
            for (auto q : menu) {
                auto child = state;
                child.act(q.action);
                if (child.terminal) continue;
                path.push_back(q.action.kind == Kind::Check ? 0 : q.action.to);
                self(self, child, path);
                path.pop_back();
            }
        };
        visit(visit, s, {});
        check(visited == plan.tables.size() && visited == (wide ? 20u : 12u), "incomplete river tree");
    }

    // The weak second player never raises to 5850 after the first regret
    // update. Its response to a subsequent jam still needs a defined policy.
    auto deep = start(true, 0, 1300);
    Ranges r{};
    auto weak = combo(hole("7s6s"));
    r[deep.actor][combo(hole("AdKc"))] = r[1-deep.actor][weak] = 1;
    auto plan = solve_river_plan(deep, r, 5000, 1, 0);
    near(prob(plan.tables.at({1950})[weak], {Kind::Raise, 5850}), 0);
    near(prob(plan.tables.at({1950, 5850, 8700})[weak], {Kind::Call}), .5);

    auto expired = solve_river_plan(s, ranges, 0);
    check(expired.root.status == "timeout" && expired.tables.empty() && expired.root.table.empty(),
          "timeout exposed a river plan");
    invalid([&] { solve_river_plan(start(false), ranges, 5000); });
    State acted = s;
    acted.act({Kind::Check});
    invalid([&] { solve_river_plan(acted, ranges, 5000); });
    acted.act({Kind::Check});
    invalid([&] { solve_river_plan(acted, ranges, 5000); });
}

// Independent constrained BR on small sparse ranges. Sum all compatible
// hidden hands before maximizing and keep every earlier hero policy fixed.
double plan_br(const State& s, const State& current, const RiverPlan& plan,
               int responder, Hand own, const Support& others) {
    if (s.terminal) {
        double value = 0;
        std::array<Hand, 2> cards;
        cards[responder] = own;
        for (auto [h, w] : others) {
            cards[1-responder] = h;
            value += w * s.payoff(responder, cards);
        }
        return value;
    }
    std::vector<int> key;
    for (const auto& e : s.history) if (e.street == 3) key.push_back(e.action.to);
    const auto& t = plan.tables.at(key);
    const bool locked = s.actor == current.actor && s.history.size() < current.history.size() &&
                        std::equal(s.history.begin(), s.history.end(), current.history.begin());
    double value = (s.actor == responder && !locked) ? -INFINITY : 0.;
    for (auto [a, p] : t[combo(own)]) {
        auto child = s;
        child.act(a);
        auto next = others;
        if (s.actor != responder)
            for (auto& [h, w] : next) w *= prob(t[combo(h)], a);
        const double v = plan_br(child, current, plan, responder, own, next);
        if (s.actor != responder) value += v;
        else if (locked) value += p * v;
        else value = std::max(value, v);
    }
    return value;
}

void extension_tests(int button) {
    const auto s = start(true, button, 250);
    const auto r = inputs(s.actor);
    auto extend = [&](const State& current, const RiverPlan& prior) {
        auto plan = extend_river_plan(s, r, current, prior, 5000, 3, 0);
        validate(s, plan.root);
        check(plan.origin == s, "river origin changed");
        std::vector<int> prefix;
        for (std::size_t i = s.history.size(); i < current.history.size(); ++i) {
            const auto& e = current.history[i];
            const auto& t = plan.tables.at(prefix);
            if (e.seat == current.actor) {
                const auto& frozen = prior.tables.at(prefix);
                for (int j = 0; j < 1326; ++j) {
                    check(t[j].size() == frozen[j].size(), "altered locked menu");
                    for (std::size_t k = 0; k < t[j].size(); ++k)
                        check(t[j][k].action == frozen[j][k].action &&
                              t[j][k].prob == frozen[j][k].prob, "altered locked policy");
                }
            }
            prefix.push_back(e.action.to);
        }
        check(plan.tables.contains(prefix), "missing actual response");
        for (int p : {0, 1}) {
            double ev = 0;
            for (auto [h, w] : (p == s.actor ? hero : villain)) {
                Support compatible;
                for (auto [o, v] : (p == s.actor ? villain : hero))
                    if (!collision(h, o)) compatible.emplace_back(o, v);
                double cfv = plan_br(s, current, plan, p, h, compatible);
                near(plan.root.br_cfv[p][combo(h)], cfv);
                ev += w * cfv;
            }
            near(plan.root.br_ev[p], ev / plan.root.compatible_mass);
        }
        return plan;
    };
    auto open = s;
    open.act({Kind::Raise, 413});
    auto first = extend(open, {});
    check(first.tables.size() == 24, "missing added first bet or original continuation");
    const auto prior = solve_river_plan(s, r, 5000, 3, 0, true);
    auto lead = s;
    lead.act({Kind::Raise, 375});
    lead.act({Kind::Raise, 926});
    extend(lead, prior);
    auto checked = s;
    checked.act({Kind::Check});
    checked.act({Kind::Raise, 413});
    auto after_check = extend(checked, prior);
    auto third = checked;
    third.act({Kind::Raise, 1209});
    third.act({Kind::Raise, 2250});
    auto nested = extend(third, after_check);
    check(nested.tables.contains({0, 413, 1209, 2250, 9750}), "missing nested jam response");

    auto expired = extend_river_plan(s, r, checked, prior, 0);
    check(expired.root.status == "timeout" && expired.tables.empty(), "late extension published");
    invalid([&] { extend(checked, {}); });
    invalid([&] { extend(third, prior); }); // Wrong plan for the first extra size.
    invalid([&] { extend(s, prior); });
    auto ordinary = s;
    ordinary.act({Kind::Raise, 375});
    invalid([&] { extend(ordinary, prior); });
    auto jam = s;
    jam.act({Kind::Raise, jam.max_to()});
    invalid([&] { extend(jam, prior); });
    third.act({Kind::Raise, 4000});
    invalid([&] { extend(third, nested); });
    auto& locked = after_check.tables.at({})[combo(hole("AdKc"))];
    locked[0].prob = std::numeric_limits<double>::quiet_NaN();
    invalid([&] { extend(lead, after_check); });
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
        river_plan_tests();
        for (int button : {0, 1}) extension_tests(button);
        mixture_tests();
        for (int button : {0, 1}) jam_defense(button);
        std::cout << "Solver: range BR, 44-card runouts, DCFR weights, legal roots and limits passed\n";
    } catch (const std::exception& e) {
        std::cerr << "Solver test failed: " << e.what() << '\n';
        return 1;
    }
}
