#include "hu/lbr.hpp"

#include <algorithm>
#include <iostream>
#include <map>
#include <set>

using namespace hu;
namespace {
void check(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

template<class F>
void rejects(F f) {
    try { f(); } catch (const std::invalid_argument&) { return; }
    throw std::runtime_error("invalid input accepted");
}

struct Line {
    Action action;
    State child;
    PolicyTable replies;
};

// A single fixed public line. Multiply the likelihoods directly, without
// using the range helper. Every leaf is paid by the game implementation.
struct Reference {
    State river = State::start(0);
    Range likelihoods{};
    std::vector<Line> lines;

    explicit Reference(River& net) {
        likelihoods.fill(1);
        auto observe = [&](Action a) {
            const auto table = net.predict_all(river, 32);
            for (int i = 0; i < 1326; ++i) likelihoods[i] *= prob(table[i], a);
            river.act(a);
        };
        observe({Kind::Call});
        river.act({Kind::Check});
        Board board{card("Kh"), card("9h"), card("4c"), card("2s"), card("As")};
        for (int size : {3, 4}) {
            river.reveal(Board(board.begin(), board.begin() + size));
            river.act({Kind::Check});
            observe({Kind::Check});
        }
        river.reveal(board);
        for (int to : {0, 100, 150, 300, 9900}) {
            Action a = to ? Action{Kind::Raise, to} : Action{Kind::Check};
            State child = river;
            child.act(a);
            lines.push_back({a, child, net.predict_all(child, 32)});
        }
    }

    double evaluate(const Line& line, Hand hero) const {
        std::map<int, std::array<double, 2>> bets;
        double value = 0;
        int legal = 0;
        for (int i = 0; i < 1326; ++i) {
            const auto opponent = hand_of(i);
            if (blocked(opponent, river.board) || opponent[0] == hero[0] || opponent[0] == hero[1] ||
                opponent[1] == hero[0] || opponent[1] == hero[1]) continue;
            ++legal;
            const std::array<Hand, 2> hands{opponent, hero};
            for (const auto& reply : line.replies[i]) {
                State response = line.child;
                response.act(reply.action);
                double weight = likelihoods[i] * reply.prob;
                if (response.terminal) value += weight * response.payoff(1, hands);
                else {
                    for (int call : {0, 1}) {
                        State terminal = response;
                        terminal.act({call ? Kind::Call : Kind::Fold});
                        bets[reply.action.to][call] += weight * terminal.payoff(1, hands);
                    }
                }
            }
        }
        check(legal == 990, "expected C(45,2) hidden hands");
        for (const auto& [amount, values] : bets) value += std::max(values[0], values[1]);
        return value; // same positive normalization for all actions
    }
};

Action decision(const Dist& d, const State& s) {
    check(d.size() == 1 && d.front().prob == 1 && s.legal(d.front().action), "illegal LBR");
    return d.front().action;
}
} // namespace

int main(int argc, char** argv) try {
    River model(argc > 1 ? argv[1] : ".local/models/river.onnx");
    Lbr attacker(model);
    Reference ref(model);
    std::set<int> selected;
    for (Hand h : {Hand{card("3h"), card("5h")}, Hand{card("9s"), card("9c")},
                   Hand{card("Ah"), card("Kc")}, Hand{card("Qs"), card("Qd")},
                   Hand{card("7c"), card("8d")}, Hand{card("3s"), card("2c")}}) {
        std::vector<double> values;
        for (auto& line : ref.lines) values.push_back(ref.evaluate(line, h));
        for (bool wide : {false, true}) {
            auto a = decision(attacker.respond(ref.river, h, wide), ref.river);
            double best = -INFINITY, actual = -INFINITY;
            for (std::size_t i = 0; i < values.size(); ++i) {
                auto candidate = ref.lines[i].action;
                if (!wide && (candidate.to == 100 || candidate.to == 300)) continue;
                best = std::max(best, values[i]);
                if (candidate == a) actual = values[i];
            }
            check(!attacker.approximate() && std::abs(actual - best) < 1e-7,
                  "LBR disagrees with hidden-hand enumeration");
            selected.insert(a.to);
        }
    }
    check(selected.size() >= 2, "fixture failed to distinguish different private hands");
    State checked = ref.river;
    checked.act({Kind::Check});
    checked.act({Kind::Raise, 177});
    const auto nuts = Hand{card("3c"), card("5s")};
    check(decision(attacker.respond(checked, nuts, true), checked) == Action{Kind::Call} &&
          attacker.approximate(), "off-tree interpolation or continuation");
    State shove = ref.river;
    shove.act({Kind::Check});
    shove.act({Kind::Raise, shove.max_to()});
    check(decision(attacker.respond(shove, nuts), shove) == Action{Kind::Call} &&
          !attacker.approximate(), "call with nuts");
    rejects([&] { attacker.respond(State::start(), nuts); });
    rejects([&] { attacker.respond(ref.river, {card("Kh"), card("Jd")}); });
    std::cout << "LBR: enumerated 990 opponent hands, both size menus and continuations passed\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << "LBR test failed: " << e.what() << '\n';
    return 1;
}
