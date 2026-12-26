// Independent FP64, simultaneous, full-tree CFR for two small poker games.
// Rules and external reference: OpenSpiel kuhn_poker and leduc_poker, both
// default two-player variants. See tests/verify_open_spiel.py for the audit.
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

namespace {
using json = nlohmann::json;
using Strategy = std::array<double, 3>;
using Reach = std::array<double, 2>;
using Chance = std::array<int, 3>; // seat 0, seat 1, optional public card

// The public betting tree is shared by every deal. An asterisk marks
// the public draw, so its value never appears in first-round keys.
struct Node {
    std::string history;
    int actor = -1;
    std::array<int, 3> next{-1, -1, -1};
    std::vector<int> info, payment; // indexed by complete chance outcome
};

struct Info {
    int first_deal = -1;
    Strategy sigma{}, regret{}, average{};
};

struct Game {
    bool leduc;
    std::vector<Chance> deals;
    std::vector<Node> nodes;
    std::map<std::string, int> keys;
    std::vector<Info> table;

    explicit Game(bool use_leduc) : leduc(use_leduc) {
        const int cards = leduc ? 6 : 3;
        for (int i = 0; i < cards; ++i)
            for (int j = 0; j < cards; ++j) {
                if (i == j) continue;
                if (!leduc) deals.push_back({i, j, -1});
                else for (int k = 0; k < cards; ++k)
                    if (i != k && j != k) deals.push_back({i, j, k});
            }
        build("", 0, 0, 0, false, {1, 1});
        if (table.size() != (leduc ? 936 : 12)) throw std::logic_error("wrong infoset count");
    }

    static std::string public_path(std::string history, const Chance& cards) {
        const auto pos = history.find('*');
        if (pos != std::string::npos) history[pos] = '0' + cards[2];
        return history;
    }

    int terminal(const std::string& history, int stake, int folder = -1) {
        const int id = nodes.size();
        auto& node = nodes.emplace_back();
        node.history = history;
        for (auto cards : deals) {
            auto rank = [&](int p) {
                if (!leduc) return cards[p];
                const int r = cards[p] / 2;
                return r == cards[2] / 2 ? 3 : r;
            };
            const int win = folder >= 0 ? (folder == 0 ? -1 : 1)
                          : (rank(0) > rank(1)) - (rank(0) < rank(1));
            node.payment.push_back(stake * win);
        }
        return id;
    }

    int build(const std::string& path, int round, int actor, int raises,
              bool checked, std::array<int, 2> paid) {
        const int id = nodes.size();
        nodes.emplace_back();
        nodes[id].actor = actor;
        nodes[id].history = path;
        const int other = 1 - actor;
        const bool facing = paid[other] > paid[actor];
        // OpenSpiel action IDs: Kuhn pass/bet 0/1, Leduc fold/call/raise 0/1/2.
        const int passive = leduc || facing ? 1 : 0;
        const int raise = leduc ? 2 : 1;
        if (facing) nodes[id].next[0] = terminal(path + '0', paid[actor], actor);
        if (raises < (leduc ? 2 : 1)) {
            auto raised = paid;
            raised[actor] = paid[other] + (leduc ? (round ? 4 : 2) : 1);
            nodes[id].next[raise] = build(path + std::to_string(raise), round, other,
                                          raises + 1, false, raised);
        }
        paid[actor] = paid[other];
        const auto continued = path + std::to_string(passive);
        if (!checked && !facing)
            nodes[id].next[passive] = build(continued, round, other, 0, true, paid);
        else if (leduc && !round)
            nodes[id].next[passive] = build(continued + '*', 1, 0, 0, false, paid);
        else nodes[id].next[passive] = terminal(continued, paid[actor]);

        auto& node = nodes[id];
        const int legal = 3 - std::count(node.next.begin(), node.next.end(), -1);
        for (int d = 0; d < static_cast<int>(deals.size()); ++d) {
            const auto& cards = deals[d];
            const std::string key = std::to_string(cards[actor]) + public_path(path, cards);
            auto [it, fresh] = keys.emplace(key, table.size());
            if (fresh) {
                auto& info = table.emplace_back();
                info.first_deal = d;
                for (int a = 0; a < 3; ++a)
                    if (node.next[a] >= 0) info.sigma[a] = 1.0 / legal;
            }
            node.info.push_back(it->second);
        }
        return id;
    }

    double traverse(int id, int d, Reach reach) {
        const auto& n = nodes[id];
        if (n.actor < 0) return n.payment[d];
        const int p = n.actor;
        auto& info = table[n.info[d]];
        Strategy value{};
        double ev = 0;
        for (int a = 0; a < 3; ++a) {
            if (n.next[a] < 0) continue;
            Reach next = reach;
            next[p] *= info.sigma[a];
            value[a] = traverse(n.next[a], d, next);
            ev += info.sigma[a] * value[a];
        }
        const double weight = (p ? -1.0 : 1.0) * reach[1 - p] / deals.size();
        for (int a = 0; a < 3; ++a) {
            if (n.next[a] < 0) continue;
            info.regret[a] += weight * (value[a] - ev);
            // Perfect recall makes own reach identical within an infoset.
            if (d == info.first_deal) info.average[a] += reach[p] * info.sigma[a];
        }
        return ev;
    }

    void update_policy(bool average) {
        for (const auto& n : nodes) {
            int legal = 0;
            for (int child : n.next) legal += child >= 0;
            for (int d = 0; d < static_cast<int>(n.info.size()); ++d) {
                auto& info = table[n.info[d]];
                if (info.first_deal != d) continue;
                const auto& weights = average ? info.average : info.regret;
                double sum = 0;
                for (auto w : weights) sum += std::max(0.0, w);
                for (int a = 0; a < 3; ++a)
                    if (n.next[a] >= 0)
                        info.sigma[a] = sum > 0 ? std::max(0.0, weights[a]) / sum : 1.0 / legal;
            }
        }
    }

    void train(int iterations) {
        // Freeze sigma throughout each iteration, including both players.
        for (int t = 0; t < iterations; ++t) {
            for (int d = 0; d < static_cast<int>(deals.size()); ++d)
                traverse(0, d, {1.0, 1.0});
            update_policy(t + 1 == iterations);
        }
    }

    // Independent dynamic program. With hero=-1 it evaluates the profile.
    // Otherwise propagate opponent reach forward, then select ONE best
    // action per observable information set on the backward pass.
    double evaluate(int hero) const {
        const int count = deals.size();
        using Row = std::vector<double>;
        std::vector<Row> reach(nodes.size(), Row(count, 1.0 / count));
        std::vector<Row> value(nodes.size(), Row(count));
        for (int i = 0; i < static_cast<int>(nodes.size()); ++i) {
            const auto& n = nodes[i];
            if (n.actor < 0) continue;
            for (int a = 0; a < 3; ++a) {
                if (n.next[a] < 0) continue;
                for (int d = 0; d < count; ++d)
                    reach[n.next[a]][d] = reach[i][d] *
                        (n.actor == hero ? 1.0 : table[n.info[d]].sigma[a]);
            }
        }
        std::vector<Strategy> gain(table.size());
        for (int i = static_cast<int>(nodes.size()) - 1; i >= 0; --i) {
            const auto& n = nodes[i];
            if (n.actor < 0) {
                for (int d = 0; d < count; ++d)
                    value[i][d] = hero == 1 ? -n.payment[d] : n.payment[d];
            } else if (n.actor == hero) {
                for (int d = 0; d < count; ++d)
                    for (int a = 0; a < 3; ++a)
                        if (n.next[a] >= 0)
                            gain[n.info[d]][a] += reach[i][d] * value[n.next[a]][d];
                for (int d = 0; d < count; ++d) {
                    const auto& g = gain[n.info[d]];
                    int best = -1;
                    for (int a = 0; a < 3; ++a)
                        if (n.next[a] >= 0 && (best < 0 || g[a] > g[best])) best = a;
                    value[i][d] = value[n.next[best]][d];
                }
            } else {
                for (int d = 0; d < count; ++d)
                    for (int a = 0; a < 3; ++a)
                        if (n.next[a] >= 0)
                            value[i][d] += table[n.info[d]].sigma[a] * value[n.next[a]][d];
            }
        }
        double ev = 0;
        for (double u : value[0]) ev += u / count;
        return ev;
    }

    json result() const {
        const double ev = evaluate(-1), br0 = evaluate(0), br1 = evaluate(1);
        if (!(br0 + 1e-10 >= ev && br1 + 1e-10 >= -ev))
            throw std::logic_error("invalid unilateral deviation gains");
        return {{"ev", {ev, -ev}}, {"best_response", {br0, br1}},
                {"nash_conv", br0 + br1}, {"exploitability", (br0 + br1) / 2}};
    }

    void export_audit(json& out) const {
        for (const auto& [key, index] : keys)
            out["policy"][key] = table[index].sigma;
        for (const auto& node : nodes) {
            if (node.actor >= 0) continue;
            for (int d = 0; d < static_cast<int>(deals.size()); ++d) {
                const auto& cards = deals[d];
                const auto path = std::to_string(cards[0]) + std::to_string(cards[1])
                                  + public_path(node.history, cards);
                out["payoff0"][path] = node.payment[d];
            }
        }
    }
};
} // namespace

int main(int argc, char** argv) {
    try {
        const bool audit = argc == 2 && std::string(argv[1]) == "--audit";
        if (argc > 1 && !audit) throw std::invalid_argument("usage: small_games [--audit]");
        json report;
        for (bool leduc : {false, true}) {
            Game game(leduc);
            const int iterations = leduc ? 2000 : 10000;
            const auto initial = game.result();
            game.train(iterations);
            const auto average = game.result();
            auto& out = report[leduc ? "leduc_poker" : "kuhn_poker"];
            out = {{"iterations", iterations}, {"infosets", game.table.size()},
                   {"deals", game.deals.size()}, {"uniform", initial}, {"cfr", average}};
            if (audit) game.export_audit(out);
            if (!(average.at("nash_conv").get<double>() < (leduc ? 0.2 : 0.03)))
                throw std::logic_error("CFR failed to converge");
        }
        std::cout << report.dump() << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
